import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { SceneDocument } from '@keyif/scene-schema';
import { expect, test, type Page } from '@playwright/test';
import type { useEditorStore } from '../src/editor/editor.store';
import type { sceneCapabilityHeaders as capabilityHeaders } from '../src/editor/editor.api';

type Login = { email: string; password: string };
type Saved = { name: string; version: number; scene: SceneDocument };
type Design = { designId: string; scene: SceneDocument };
type Fixture = { owner: Login; other: Login; designs: Record<'living' | 'dense', Design> };
type Candidate = { candidateId: string; scene: SceneDocument; applicable: boolean; hard: { status: string };
  verification: { verified: boolean; failed: string[] }; suggestion: { kind: string } };
type View = { proposalId: string | null; baseVersion: number; applicable: boolean; reference: { applicable: boolean }; alternatives: Candidate[];
  profile?: { id: string } };
const fixturePath = process.env.S51_FIXTURE;
const out = process.env.S51_OUT;
const enabled = process.env.S51_ALTERNATIVES;
const prompt = 'Suggest layout alternatives for this room.';
const preferred = `${prompt} Keep the sofa where it is. I prefer a symmetric layout.`;
const targeted = 'Move the coffee table 10 cm north.';
const coordinated = 'Move the coffee table 10 cm north and move the TV stand 10 cm north.';

test.use({ channel: 'chrome', launchOptions: { args: ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  viewport: { width: 1440, height: 960 }, locale: 'en-US' });
test.skip(!fixturePath || !out || !enabled);

function setup(page: Page) {
  const fixture = JSON.parse(readFileSync(fixturePath!, 'utf8')) as Fixture;
  mkdirSync(out!, { recursive: true });
  const input = page.locator('#assistant-input');
  const pathOf = (id: string) => `/api/v1/designs/${id}`;
  const altPath = (id: string) => `${pathOf(id)}/ai/layout-alternatives`;
  const login = async (user: Login) => {
    const res = await page.request.post('/api/v1/auth/login', { data: { email: user.email, password: user.password } });
    expect(res.status()).toBe(200);
    return (await res.json() as { accessToken: string }).accessToken;
  };
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const design = async (id: string, token: string) => {
    const response = await page.request.get(pathOf(id), { headers: auth(token) });
    expect(response.ok()).toBe(true);
    const { name, version, scene } = await response.json() as Saved;
    return { name, version, scene };
  };
  const post = (url: string, token: string, data: unknown) => page.request.post(url, { headers: auth(token), data });
  const openChat = async (id: string, token: string) => {
    await page.addInitScript((value) => {
      if (!localStorage.getItem('keyif.auth')) localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: value }, version: 0 }));
      localStorage.setItem('i18nextLng', 'en');
    }, token);
    await page.goto(`/editor/${id}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    const camera = page.getByRole('button', { name: /^(Camera|Kamera)$/i });
    await camera.click();
    await page.getByRole('menuitemradio', { name: /^Plan$/i }).click();

    if (!(await input.isVisible())) await page.getByTestId('ai-fab').click();
    if (!(await input.isVisible())) await page.getByRole('button', { name: /Find products \/ ask|Ürün bul \/ sor/ }).first().click();
    await expect(input).toBeVisible();
  };
  const send = async (text: string) => {
    const start = performance.now();
    const waiting = page.waitForResponse((res) => res.request().method() === 'POST' && /\/chat\/conversations\/[^/]+\/messages$/.test(new URL(res.url()).pathname));
    await input.fill(text);
    await input.press('Enter');
    const res = await waiting;
    expect(res.status()).toBe(200);
    await res.finished();
    return { elapsed: Math.round(performance.now() - start), text: await res.text() };
  };
  const preview = () => page.evaluate(async () => {
    const path = '/src/editor/editor.store.ts';
    const mod = await import(/* @vite-ignore */ path) as { useEditorStore: typeof useEditorStore };
    const { scene, aiPreview, dirty } = mod.useEditorStore.getState();
    return { scene, aiPreview, dirty };
  });
  const save = (name: string, value: unknown) => writeFileSync(`${out}/${name}.json`, JSON.stringify(value, null, 2));
  const shot = (name: string) => page.screenshot({ path: `${out}/${name}.png` });
  return { fixture, login, auth, design, altPath, post, openChat, send, preview, save, shot };
}

test('chat grouping, consent, exact preview and application, reload, undo, protection, and rejection', async ({ page, baseURL }) => {
  test.skip(enabled !== 'on');
  test.setTimeout(160_000);
  expect(new URL(baseURL!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  const h = setup(page), id = h.fixture.designs.living.designId;
  const token = await h.login(h.fixture.owner), other = await h.login(h.fixture.other);
  const baseline = await h.design(id, token);
  await h.openChat(id, token);
  const room = page.locator('[data-testid="alt-panel"][data-request-id]').last();
  const generate = async (text: string, label: string) => {
    const turn = await h.send(text);
    const consent = room.getByTestId('alt-chat-confirm');
    await expect(consent).toBeEnabled();
    const requestId = (await room.getAttribute('data-request-id'))!;
    const confirm = { chatRequestId: requestId, confirmedScope: 'whole-room' };
    expect((await h.post(h.altPath(id), other, confirm)).status()).toBe(404);
    expect((await h.post(h.altPath(h.fixture.designs.dense.designId), token, confirm)).status()).toBe(404);
    expect((await h.post(h.altPath(id), token, { ...confirm, protectedItemIds: [] })).status()).toBe(400);
    if (text === preferred) await room.getByTestId('alt-chat-balance').check();
    await h.shot(`${label}-consent`);
    const waiting = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === h.altPath(id));
    const start = performance.now();
    await consent.click();
    const response = await waiting;
    const body = await response.json() as View;
    const generationMs = Math.round(performance.now() - start);
    h.save(`${label}-generated`, { status: response.status(), chatMs: turn.elapsed, generationMs, post: response.request().postDataJSON(), body });
    expect(response.status()).toBe(200);
    return body;
  };
  const view = await generate(prompt, 'living');
  expect(view.alternatives.length).toBeGreaterThanOrEqual(2);
  expect(view.alternatives.length).toBeLessThanOrEqual(3);
  expect(view.reference.applicable).toBe(false);
  for (const [i, a] of view.alternatives.entries()) {
    expect(a.verification.verified).toBe(true);
    expect(a.verification.failed).toEqual([]);
    expect(a.hard.status).toBe('pass');
    await room.getByTestId(`alt-option-${i}`).check();
    await expect.poll(() => h.preview()).toMatchObject({ aiPreview: a.scene, scene: baseline.scene, dirty: false });
    expect(await h.design(id, token)).toEqual(baseline);
    await h.shot(`living-preview-${i}`);
  }
  expect(view.alternatives.some((a) => a.suggestion.kind === 'no_measured_gain')).toBe(true);
  await room.getByTestId('alt-chat-reference').click();
  expect((await h.preview()).aiPreview).toBeNull();
  const index = view.alternatives.findIndex((a) => a.applicable);
  expect(index).toBeGreaterThanOrEqual(0);
  const candidate = view.alternatives[index]!;
  await room.getByTestId(`alt-option-${index}`).check();
  await room.getByTestId('alt-approve').click();
  await expect(room.getByTestId('alt-undo')).toBeEnabled();
  const applied = await h.design(id, token);
  expect(applied.version).toBe(baseline.version + 1);
  expect(applied.scene).toEqual(candidate.scene);
  const duplicate = await h.post(`${h.altPath(id)}/${view.proposalId}/approve`, token, { candidateId: view.alternatives[(index + 1) % view.alternatives.length]!.candidateId });
  expect(duplicate.status()).toBe(409);
  expect((await duplicate.json()).code).toBe('ALT_NOT_OPEN');
  const observer = await page.context().newPage();
  await observer.goto(`/editor/${id}`);
  await expect(observer.getByTestId('editor')).toBeVisible();
  await observer.reload();
  const readReload = () => observer.evaluate(async () => {
    const p = '/src/editor/editor.store.ts';
    return (await import(/* @vite-ignore */ p) as { useEditorStore: typeof useEditorStore }).useEditorStore.getState().scene;
  });
  await expect.poll(readReload).toEqual(applied.scene);
  await observer.close();
  await h.shot('living-applied');
  await room.getByTestId('alt-undo').click();
  await expect.poll(async () => (await h.design(id, token)).scene).toEqual(baseline.scene);
  const undone = await h.design(id, token);
  expect(undone.version).toBe(applied.version + 1);
  h.save('living-transaction', { baseline, selected: candidate, applied, undone, duplicate: duplicate.status() });
  await h.shot('living-undone');

  const pref = await generate(preferred, 'protected-preference');
  expect(pref.profile).toBeDefined();
  await expect(room.getByTestId('alt-chat-protected')).toContainText('sofa');
  const sofa = baseline.scene.items.find(({ id: itemId }) => itemId === 'sofa');
  expect(pref.alternatives.length).toBeGreaterThan(0);
  for (const a of pref.alternatives) expect(a.scene.items.find(({ id: itemId }) => itemId === 'sofa')).toEqual(sofa);
  await room.getByTestId('alt-reject').click();
  await expect(room.getByTestId('alt-status')).toContainText(/reject/i);
  expect(await h.design(id, token)).toEqual(undone);
  await h.shot('protected-preference-rejected');

  const tampered = await generate(prompt, 'tamper-fixture');
  const tamperId = tampered.proposalId!;
  const tamperTarget = tampered.alternatives.find((a) => a.applicable)!;
  const localHelper = fileURLToPath(new URL('./support/s45-tamper.mjs', import.meta.url));
  execFileSync(process.execPath, [localHelper, 'digest-break', tamperId], { env: { ...process.env, S51_SEED: '1' }, stdio: 'pipe' });
  const tamperResponse = await h.post(`${h.altPath(id)}/${tamperId}/approve`, token, { candidateId: tamperTarget.candidateId });
  expect(tamperResponse.status()).toBe(422);
  expect((await tamperResponse.json()).code).toBe('ALT_TAMPERED');
  expect(await h.design(id, token)).toEqual(undone);

  const stale = await generate(prompt, 'stale-fixture');
  const staleTarget = stale.alternatives.find((a) => a.applicable)!;
  const indexToBump = undone.scene.items.findIndex((item) => item.id === 'arm-a');
  const bumped = structuredClone(undone.scene);
  bumped.items[indexToBump]!.position.x += 0.01;
  const write = await page.evaluate(async ({ id, token, version, scene }) => {
    const path = '/src/editor/editor.api.ts';
    const { sceneCapabilityHeaders } = await import(/* @vite-ignore */ path) as { sceneCapabilityHeaders: typeof capabilityHeaders };
    const response = await fetch(`/api/v1/designs/${id}`, { method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...sceneCapabilityHeaders() },
      body: JSON.stringify({ scene, baseVersion: version }) });
    return response.status;
  }, { id, token, version: undone.version, scene: bumped });
  expect(write).toBe(200);
  const staleResponse = await h.post(`${h.altPath(id)}/${stale.proposalId}/approve`, token, { candidateId: staleTarget.candidateId });
  expect(staleResponse.status()).toBe(409);
  expect((await staleResponse.json()).code).toBe('ALT_STALE');
  const afterStale = await h.design(id, token);
  expect(afterStale.version).toBe(undone.version + 1);
  expect(afterStale.scene).toEqual(bumped);
  h.save('security', { stale: staleResponse.status(), tamper: tamperResponse.status(), afterStale });

});

test('dense room reports no applicable result and the off stack has no general tool', async ({ page }) => {
  test.setTimeout(65_000);
  const h = setup(page), id = h.fixture.designs.dense.designId;
  const token = await h.login(h.fixture.owner), before = await h.design(id, token);
  await h.openChat(id, token);
  const room = page.locator('[data-testid="alt-panel"][data-request-id]').last();
  const turn = await h.send(prompt);
  if (enabled === 'off') {
    await expect(room).toHaveCount(0);
    expect(turn.text).not.toContain('layout_alternatives_request');
    expect((await h.post(h.altPath(id), token, { preset: 'free' })).status()).toBe(404);
  } else {
    const waiting = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === h.altPath(id));
    await room.getByTestId('alt-chat-confirm').click();
    const response = await waiting;
    const view = await response.json() as View;
    h.save('dense-generated', { status: response.status(), view });
    expect(response.status()).toBe(200);
    expect(view.alternatives).toHaveLength(0);
    await expect(room.getByTestId('alt-approve')).toHaveCount(0);
    await expect(room.getByTestId('alt-status')).toBeVisible();
    await h.shot('dense-no-alternatives');
  }
  expect(await h.design(id, token)).toEqual(before);
});

test('targeted and coordinated commands remain in the existing chat execution lane', async ({ page }) => {
  test.setTimeout(95_000);
  const h = setup(page), id = h.fixture.designs.living.designId;
  const token = await h.login(h.fixture.owner);
  await h.openChat(id, token);
  for (const [command, ids] of [[targeted, ['coffee']], [coordinated, ['coffee', 'tv']]] as const) {
    const before = await h.design(id, token);
    await h.send(command);
    const action = page.getByRole('button', { name: /Arrange existing items|Move existing items|Düzenle/i }).last();
    await action.click();
    const result = page.getByTestId('proposal-result').last();
    const approval = page.getByTestId('proposal-approve').last();
    await expect(result.or(approval).or(page.getByTestId('proposal-failed').last())).toBeVisible({ timeout: 25_000 });
    if (await approval.isVisible()) await approval.click();
    await h.shot(`move-${ids.length}`);
    await expect(result).toBeVisible();
    await expect.poll(async () => (await h.design(id, token)).version, { timeout: 15_000 }).toBeGreaterThan(before.version);
    const after = await h.design(id, token);
    h.save(`move-${ids.length}`, { before, after });
    const moved = after.scene.items.filter((item) => JSON.stringify(item) !== JSON.stringify(before.scene.items.find((p) => p.id === item.id)));
    expect(moved.map((i) => i.id).sort()).toEqual([...ids].sort());
    for (const item of moved) {
      const start = before.scene.items.find((p) => p.id === item.id)!;
      // Keep the existing directional destination tolerance (graph/intent.ts).
      expect(Math.abs(item.position.z - start.position.z + 0.1)).toBeLessThanOrEqual(0.015);
      expect(Math.abs(item.position.x - start.position.x)).toBeLessThanOrEqual(0.015);
    }
    await expect(page.locator('[data-testid="alt-panel"][data-request-id]')).toHaveCount(0);
  }
});
