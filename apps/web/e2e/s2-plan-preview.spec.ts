import { readFileSync, writeFileSync } from 'node:fs';
import type { SceneDocument } from '@keyif/scene-schema';
import { expect, test } from '@playwright/test';
import type * as EditorStoreModule from '../src/editor/editor.store';
import type * as AiStoreModule from '../src/editor/ai/ai.store';

// S2.3 browser gate. Real: login, editor, catalogue, design saves, `ai/propose` (the plan path makes NO provider call) and `ai/accept`.
// Scripted: only the chat message SSE (one provider turn that emits the plan card). Every other provider POST is blocked.
const fixturePath = process.env.S2_BROWSER_FIXTURE;
const origin = process.env.E2E_BASE_URL;

type Fixture = { email: string; password: string; designId: string; movedId: string; sofaId: string; scene: SceneDocument };
type Draft = { version: number; scene: SceneDocument };

test.use({
  channel: 'chrome',
  launchOptions: { args: ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  viewport: { width: 1440, height: 960 },
  reducedMotion: 'reduce',
});

const TV_UNIT = 'ai-c4b2ce1e5b-p1';
const TABLE = 'ai-c4b2ce1e5b-p3';
const disp = (direction: string, distanceM: number) => ({ kind: 'displacement', direction, frame: 'world', distanceM });

test('S2.3 plan card: per-action preview, partial approval, apply, undo, reject, stale', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop' || !fixturePath || !origin, 'Opt-in desktop run requires E2E_BASE_URL and S2_BROWSER_FIXTURE');
  test.setTimeout(240_000);
  const { email, password, designId, scene } = JSON.parse(readFileSync(fixturePath!, 'utf8')) as Fixture;
  expect(new URL(origin!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  const designPath = `/api/v1/designs/${designId}`;
  const turns = {
    satisfied: 'Sehpayı 30 cm kuzeye al ve TV ünitesini 30 cm güneye al.',
    partial: 'Sehpayı 30 cm kuzeye al ve TV ünitesini sehpadan 12 m uzağa koy.',
    stale: 'Sehpayı 30 cm kuzeye al ve TV ünitesini 30 cm güneye al, tekrar.',
  } as const;
  const planOf = (kind: keyof typeof turns, version: number) => ({
    designId, designVersion: version, userRequest: turns[kind],
    actions: [
      { id: 'a1', targetId: TABLE, mode: 'move', destination: [disp('north', 0.3)] },
      kind === 'partial'
        ? { id: 'a2', targetId: TV_UNIT, mode: 'achieve', dependsOn: ['a1'], destination: [{ kind: 'distance', referenceId: TABLE, distanceM: 12 }] }
        : { id: 'a2', targetId: TV_UNIT, mode: 'move', destination: [disp('south', 0.3)] },
    ],
  });
  const chat: Array<{ text: string }> = [];
  const proposeBodies: Array<Record<string, unknown>> = [];
  const proposeStatuses: number[] = [];
  const proposeResponses: unknown[] = [];
  const accepts: number[] = [];
  const blocked: string[] = [];
  const saves: number[] = [];
  let nextKind: keyof typeof turns = 'satisfied';

  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'POST') return route.continue();
    if (path === `${designPath}/ai/propose`) { proposeBodies.push(request.postDataJSON() as Record<string, unknown>); return route.continue(); }
    if (path === `${designPath}/ai/accept`) return route.continue();
    if (/^\/api\/v1\/chat\/conversations\/[^/]+\/messages$/.test(path)) {
      const turn = request.postDataJSON() as { text: string };
      chat.push(turn);
      const saved = await readDesign();
      const event = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
      return route.fulfill({ contentType: 'text/event-stream', body:
        event('delta', { text: 'Plan önerisi.' }) +
        event('placement', { designId, designVersion: saved.version, kind: 'rearrange', products: [], note: turn.text.slice(0, 190), planProposal: planOf(nextKind, saved.version) }) +
        event('done', {}),
      });
    }
    if (path.includes('/ai/') || path.endsWith('/messages') || path.includes('/detector/')) { blocked.push(path); return route.abort(); }
    return route.continue();
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.pathname === designPath && response.request().method() === 'PUT') saves.push(response.status());
    if (url.pathname === `${designPath}/ai/propose`) {
      proposeStatuses.push(response.status());
      void response.json().then((body: { plan?: unknown; intentOutcome?: unknown; code?: unknown; details?: unknown; warnings?: unknown }) => proposeResponses.push({ status: response.status(), plan: body.plan, intent: body.intentOutcome, warnings: body.warnings, code: body.code, details: body.details }), () => undefined);
    }
    if (url.pathname === `${designPath}/ai/accept`) accepts.push(response.status());
  });

  const login = await page.request.post('/api/v1/auth/login', { data: { email, password } });
  expect(login.status(), 'authenticated fixture login').toBe(200);
  const { accessToken } = await login.json() as { accessToken: string };
  const auth = { Authorization: `Bearer ${accessToken}` };
  async function readDesign(): Promise<Draft> {
    const response = await page.request.get(designPath, { headers: auth });
    expect(response.status(), 'real design read').toBe(200);
    const { version, scene: persisted } = await response.json() as Draft;
    return { version, scene: persisted };
  }
  const pose = (s: SceneDocument, id: string) => s.items.find((i) => i.id === id)!;
  async function clientScenes() {
    return page.evaluate(async () => {
      const editorModule = '/src/editor/editor.store.ts';
      const aiModule = '/src/editor/ai/ai.store.ts';
      const { useEditorStore } = await import(/* @vite-ignore */ editorModule) as typeof EditorStoreModule;
      const { useAiStore } = await import(/* @vite-ignore */ aiModule) as typeof AiStoreModule;
      return { editor: useEditorStore.getState().scene, preview: useAiStore.getState().previewScene };
    });
  }

  const baseline = await readDesign();
  expect(baseline.version, 'fresh harness design').toBe(1);
  expect(baseline.scene).toEqual(scene);
  await page.context().setStorageState({
    cookies: await page.context().cookies(),
    origins: [{ origin: new URL(login.url()).origin, localStorage: [
      { name: 'keyif.auth', value: JSON.stringify({ state: { accessToken }, version: 0 }) },
      { name: 'i18nextLng', value: 'tr' },
    ] }],
  });
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByTestId('ai-fab').click();
  const input = page.locator('#assistant-input');
  if (!await input.isVisible()) await page.getByRole('button', { name: /Ürün bul \/ sor|Find products \/ ask/i }).first().click();

  const planCards = page.getByTestId('plan-card');
  const rows = planCards.last().getByTestId('plan-action-row');
  async function send(kind: keyof typeof turns) {
    nextKind = kind;
    const count = await planCards.count();
    await input.fill(turns[kind]);
    await input.press('Enter');
    await expect(planCards).toHaveCount(count + 1);
    return planCards.last().getByRole('button').first();
  }
    const fail = page.getByTestId('proposal-failed');

  // expected poses, computed independently of the server: table 0.3 m north (-z), TV unit 0.3 m south (+z)
  const expected = structuredClone(baseline.scene);
  pose(expected, TABLE).position.z -= 0.3;
  pose(expected, TV_UNIT).position.z += 0.3;
  // the TV on the unit travels with it
  for (const item of expected.items) if (item.parentItemId === TV_UNIT) item.position.z += 0.3;
  const sameScene = (a: SceneDocument, b: SceneDocument) => {
    for (const x of b.items) {
      const y = a.items.find((i) => i.id === x.id)!;
      expect(y.position.x, `${x.id}.x`).toBeCloseTo(x.position.x, 2);
      expect(y.position.z, `${x.id}.z`).toBeCloseTo(x.position.z, 2);
      expect(y.rotationY, `${x.id}.rot`).toBeCloseTo(x.rotationY, 3);
    }
    expect(a.items.length).toBe(b.items.length);
  };

  await test.step('Partial plan: preview shows per-action rows and needs explicit approval; Reject leaves the saved scene unchanged', async () => {
    const card = await send('partial');
    await card.click();
    await page.waitForTimeout(4000); writeFileSync('/tmp/renoda-s2-3/w4-propose-responses.json', JSON.stringify(proposeResponses, null, 1));
    await expect(page.getByTestId('proposal-preview')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('proposal-partial')).toBeVisible();
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute('data-status', 'satisfied');
    await expect(rows.nth(1)).toHaveAttribute('data-status', 'unmet');
    await expect(page.getByTestId('plan-summary')).toHaveAttribute('data-outcome', 'partial');
    await expect(page.getByTestId('proposal-approve')).toBeVisible();
    const current = await clientScenes();
    expect(current.editor).toEqual(baseline.scene);
    expect(current.preview).not.toBeNull();
    sameScene(current.preview!, (() => { const p = structuredClone(baseline.scene); pose(p, TABLE).position.z -= 0.3; return p; })());
    expect(await readDesign()).toEqual(baseline);
    expect(accepts).toEqual([]); expect(saves).toEqual([]);
    await page.screenshot({ path: info.outputPath('plan-partial-preview.png') });
    await page.getByTestId('proposal-reject').click();
    await expect(page.getByTestId('proposal-preview')).toHaveCount(0);
    expect(await clientScenes()).toEqual({ editor: baseline.scene, preview: null });
    expect(await readDesign()).toEqual(baseline);
    expect(accepts).toEqual([]); expect(saves).toEqual([]);
  });

  await test.step('Partial plan approved explicitly: only the satisfiable move is saved (version +1, exact pose), one undo restores it', async () => {
    const card = await send('partial');
    await card.click();
    await expect(page.getByTestId('proposal-partial')).toBeVisible({ timeout: 30_000 });
    await expect(rows).toHaveCount(2);
    await page.getByTestId('proposal-approve').click();
    await expect(page.getByTestId('proposal-result')).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await readDesign()).version, { timeout: 25_000 }).toBe(baseline.version + 1);
    const onlyTable = structuredClone(baseline.scene);
    pose(onlyTable, TABLE).position.z -= 0.3;
    sameScene((await readDesign()).scene, onlyTable);
    await page.screenshot({ path: info.outputPath('plan-partial-approved.png') });
    await page.getByTestId('proposal-result').last().getByRole('button', { name: /Geri al|Undo/ }).click();
    await expect.poll(async () => (await readDesign()).scene, { timeout: 25_000 }).toEqual(baseline.scene);
    expect((await readDesign()).version).toBe(baseline.version + 2);
  });

  await test.step('Satisfied plan: per-action rows, apply -> saved version +1 with the exact moved poses', async () => {
    const card = await send('satisfied');
    await card.click();
    await expect(page.getByTestId('plan-summary').last()).toHaveAttribute('data-outcome', 'satisfied', { timeout: 30_000 });
    await expect(rows.last()).toBeVisible();
    await page.screenshot({ path: info.outputPath('plan-satisfied.png') });
    // satisfied plans either apply directly or show the preview with an approve action; accept either, but a result must follow
    const approve = page.getByTestId('proposal-approve');
    if (await approve.isVisible()) await approve.click();
    await expect(page.getByTestId('proposal-result')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => accepts.length).toBe(2);
    expect(accepts.every((a) => a >= 200 && a < 300)).toBe(true);
    await expect.poll(async () => (await readDesign()).version, { timeout: 25_000 }).toBe(baseline.version + 3);
    const applied = await readDesign();
    sameScene(applied.scene, expected);
    await page.screenshot({ path: info.outputPath('plan-applied.png') });
  });

  await test.step('One undo restores the exact original scene', async () => {
    const applied = await readDesign();
    await page.getByTestId('proposal-result').last().getByRole('button', { name: /Geri al|Undo/ }).click();
    await expect.poll(async () => (await readDesign()).scene, { timeout: 25_000 }).toEqual(baseline.scene);
    expect((await readDesign()).version).toBe(applied.version + 1);
  });

  await test.step('A manual edit makes the already-issued card stale: refused client-side, and the SERVER refuses the same plan (409)', async () => {
    const staleCard = await send('stale');
    const staleVersion = (await readDesign()).version;
    const stalePlan = planOf('stale', staleVersion);
    await page.evaluate(async (id) => {
      const editorModule = '/src/editor/editor.store.ts';
      const { useEditorStore } = await import(/* @vite-ignore */ editorModule) as typeof EditorStoreModule;
      useEditorStore.getState().select(id);
      (document.activeElement as HTMLElement | null)?.blur();
    }, TABLE);
    await page.keyboard.press('r');
    await expect.poll(async () => (await readDesign()).version, { timeout: 25_000 }).toBeGreaterThan(staleVersion);
    const edited = await readDesign();
    const proposesBefore = proposeBodies.length;
    await staleCard.click();
    await expect(fail).toBeVisible();
    await page.screenshot({ path: info.outputPath('plan-stale-card.png') });
    expect(proposeBodies.length, 'stale card is refused before any propose request').toBe(proposesBefore);
    expect(await readDesign()).toEqual(edited);
    // server side: the same stale plan against the newer design
    const response = await page.request.post(`${designPath}/ai/propose`, { headers: auth, data: {
      requestKey: `stale-${Date.now()}`, baseVersion: edited.version, brief: 'plan', mode: 'PLACE_ONLY', allowMoveManual: true, plan: stalePlan,
    } });
    expect(response.status()).toBe(409);
    expect(JSON.stringify(await response.json())).toMatch(/PLAN_STALE/);
    expect(await readDesign()).toEqual(edited);
  });

  expect(blocked).toEqual([]);
  expect(proposeStatuses.every((s) => s === 200 || s === 201 || s === 409)).toBe(true);
  expect(saves.every((status) => status >= 200 && status < 300)).toBe(true);
  writeFileSync('/tmp/renoda-s2-3/w4-propose-responses.json', JSON.stringify(proposeResponses, null, 1));
  await info.attach('request-counts', { body: JSON.stringify({ chat: chat.length, proposes: proposeBodies.length, proposeStatuses, accepts, saves, blocked }), contentType: 'application/json' });
});
