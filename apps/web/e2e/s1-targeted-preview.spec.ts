import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { SceneDocument } from '@keyif/scene-schema';
import { expect, test } from '@playwright/test';
import type * as EditorStoreModule from '../src/editor/editor.store';
import type * as AiStoreModule from '../src/editor/ai/ai.store';

// Seed a fresh, disposable design with the S1 authenticated harness (ui-seed.mjs).
// Mock the chat message SSE, proposal response and accept receipt. Other provider
// POSTs are blocked. Login, chat metadata, catalogue, editor and design saves are real.
const fixturePath = process.env.S1_BROWSER_FIXTURE;
const s1Origin = process.env.E2E_BASE_URL;

type Fixture = {
  email: string; password: string; designId: string; movedId: string; referenceId: string;
  sofaId: string; scene: SceneDocument;
};
type Draft = { version: number; scene: SceneDocument };
type Propose = { baseVersion: number; scene: SceneDocument; moveItemIds: string[] };

test.use({
  channel: 'chrome',
  launchOptions: { args: ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  viewport: { width: 1440, height: 960 },
  reducedMotion: 'reduce',
});

test('S1 targeted partial preview, rejection follow-up, approval, undo and stale card', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop' || !fixturePath || !s1Origin,
    'Opt-in desktop run requires E2E_BASE_URL and S1_BROWSER_FIXTURE for a fresh authenticated fixture');
  test.setTimeout(150_000);
  const { email, password, designId, movedId, referenceId, sofaId, scene } = JSON.parse(
    readFileSync(fixturePath!, 'utf8'),
  ) as Fixture;
  expect(new URL(s1Origin!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  expect(typeof password === 'string' && password.length > 0, 'private fixture has login credentials').toBe(true);
  const designPath = `/api/v1/designs/${designId}`;
  const editorPath = `/editor/${designId}`;
  const canon = [
    { kind: 'between', referenceId: sofaId, otherReferenceId: referenceId },
    { kind: 'displacement', distanceM: 0.1 },
  ];
  const turns = [
    'Sehpayı tam 10 cm kaydır ve koltukla TV ünitesi arasında tut.',
    'Onaylamadığım sehpa hareketini tekrar önizle.',
    'Sehpa için aynı hareketi tekrar öner.',
  ] as const;
  const chat: Array<{ text: string; interaction?: { operations: unknown[] } }> = [];
  const proposals: Propose[] = [];
  const blocked: string[] = [];
  const saves: number[] = [];
  let accepts = 0;

  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'POST') return route.continue();
    if (path === `${designPath}/ai/accept`) {
      accepts += 1;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === `${designPath}/ai/propose`) {
      const body = request.postDataJSON() as Propose;
      proposals.push(body);
      const preview = structuredClone(body.scene);
      preview.items.find((item) => item.id === movedId)!.position.x += 0.025;
      return route.fulfill({ json: {
        proposalId: randomUUID(), designId, baseVersion: body.baseVersion,
        mode: 'PLACE_ONLY', summary: {}, scene: preview, aiItemIds: [movedId], band: null, slots: [], allowance: { remaining: 299 },
        warnings: [{ code: 'LAYOUT_INTENT_PARTIAL', itemIds: [movedId] }],
        intentOutcome: {
          status: 'partial',
          requirements: [
            { id: 'between', itemId: movedId, source: 'canonical', predicate: 'between', status: 'satisfied' },
            { id: 'displacement', itemId: movedId, source: 'canonical', predicate: 'displacement', status: 'partial' },
          ],
          items: [{ itemId: movedId, operation: 'displacement', requestedM: 0.1, achievedM: 0.025 }],
        },
      } });
    }
    if (/^\/api\/v1\/chat\/conversations\/[^/]+\/messages$/.test(path)) {
      const turn = request.postDataJSON() as (typeof chat)[number];
      chat.push(turn);
      const saved = await readDesign();
      const event = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
      return route.fulfill({ contentType: 'text/event-stream', body:
        event('delta', { text: 'Sehpa için yerleşim önerisi.' }) +
        event('placement', {
          designId, designVersion: saved.version, kind: 'rearrange', products: [],
          moveItemIds: [movedId], moveReferenceItemIds: [sofaId, referenceId],
          canonicalDestination: canon, userRequest: turn.text,
        }) + event('done', {}),
      });
    }
    if (path.includes('/ai/') || path.endsWith('/messages') || path.includes('/detector/')) {
      blocked.push(path);
      return route.abort();
    }
    return route.continue();
  });

  page.on('response', (response) => {
    if (new URL(response.url()).pathname === designPath && response.request().method() === 'PUT') {
      saves.push(response.status());
    }
  });
  const login = await page.request.post('/api/v1/auth/login', { data: { email, password } });
  expect(login.status(), 'authenticated S1 fixture login').toBe(200);
  const { accessToken } = await login.json() as { accessToken: string };

  async function readDesign(): Promise<Draft> {
    const response = await page.request.get(designPath, { headers: { Authorization: `Bearer ${accessToken}` } });
    expect(response.status(), 'real design read').toBe(200);
    const { version, scene: persisted } = await response.json() as Draft;
    return { version, scene: persisted };
  }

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
  // Storage and WebGL setup follows the prior authenticated ui-verify.mjs harness.
  await page.context().setStorageState({
    cookies: await page.context().cookies(),
    origins: [{ origin: new URL(login.url()).origin, localStorage: [
      { name: 'keyif.auth', value: JSON.stringify({ state: { accessToken }, version: 0 }) },
      { name: 'i18nextLng', value: 'tr' },
    ] }],
  });
  await page.goto(editorPath);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByTestId('ai-fab').click();
  const input = page.locator('#assistant-input');
  if (!await input.isVisible()) {
    await page.getByRole('button', { name: /Ürün bul \/ sor|Find products \/ ask/i }).first().click();
  }
  const cards = page.getByRole('button', { name: /^Yerleşimi düzenle$|^Arrange existing items$/i });
  const preview = page.getByTestId('proposal-preview');
  const result = page.getByTestId('proposal-result');
  const fail = page.getByTestId('proposal-failed');

  async function send(turn: string) {
    const count = await cards.count();
    await input.fill(turn);
    await input.press('Enter');
    await expect(cards).toHaveCount(count + 1);
    return cards.last();
  }

  const expected = structuredClone(baseline.scene);
  expected.items.find((item) => item.id === movedId)!.position.x += 0.025;

  async function seeUncommittedPreview() {
    await expect(preview).toBeVisible({ timeout: 30_000 });
    const current = await clientScenes();
    expect(current.editor).toEqual(baseline.scene);
    expect(current.preview?.items).toEqual(expected.items);
    expect(await readDesign()).toEqual(baseline);
    expect(accepts).toBe(0);
    expect(saves).toEqual([]);
  }

  await test.step('Partial preview really moves the table in the preview; Reject discards it', async () => {
    await (await send(turns[0])).click();
    await seeUncommittedPreview();
    await page.screenshot({ path: info.outputPath('partial-preview.png') });
    await page.getByTestId('proposal-reject').click();
    await expect(preview).toHaveCount(0);
    expect(await clientScenes()).toEqual({ editor: baseline.scene, preview: null });
    expect(await readDesign()).toEqual(baseline);
    expect(saves).toEqual([]);
  });

  await test.step('Follow-up carries the rejection and explicit Approval persists the move', async () => {
    await (await send(turns[1])).click();
    await seeUncommittedPreview();
    expect(chat[1]!.interaction?.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'rejected', targetIds: [movedId], canonicalDestination: canon }),
    ]));
    expect(proposals).toHaveLength(2);
    for (const proposal of proposals) {
      expect(proposal).toMatchObject({ baseVersion: baseline.version, moveItemIds: [movedId], canonicalDestination: canon });
      expect(proposal.scene.items).toEqual(baseline.scene.items);
    }
    await page.getByTestId('proposal-approve').click();
    await expect(result).toBeVisible();
    await expect.poll(() => accepts).toBe(1);
    await expect.poll(async () => (await readDesign()).scene, { timeout: 25_000 }).toEqual(expected);
  });

  await test.step('One card undo persists the original scene', async () => {
    const applied = await readDesign();
    expect(applied.version).toBeGreaterThan(baseline.version);
    await result.getByRole('button', { name: /Geri al|Undo/ }).click();
    await expect.poll(async () => (await readDesign()).scene, { timeout: 25_000 }).toEqual(baseline.scene);
    expect((await readDesign()).version).toBeGreaterThan(applied.version);
  });

  await test.step('A manual edit makes the already-issued targeted card stale', async () => {
    const staleCard = await send(turns[2]);
    const beforeEdit = await readDesign();
    // Choose the item by ID through the real editor store to avoid a WebGL hit-test
    // dependency, then perform the edit with the editor's normal keyboard shortcut.
    await page.evaluate(async (id) => {
      const editorModule = '/src/editor/editor.store.ts';
      const { useEditorStore } = await import(/* @vite-ignore */ editorModule) as typeof EditorStoreModule;
      useEditorStore.getState().select(id);
      (document.activeElement as HTMLElement | null)?.blur();
    }, movedId);
    await page.keyboard.press('r');
    await expect.poll(async () => (await readDesign()).version, { timeout: 25_000 }).toBeGreaterThan(beforeEdit.version);
    const edited = await readDesign();
    const rotation = (draft: Draft) => draft.scene.items.find((item) => item.id === movedId)!.rotationY;
    expect(rotation(edited)).not.toEqual(rotation(beforeEdit));
    await staleCard.click();
    await expect(fail).toContainText(/Bu taşıma önerildikten sonra tasarım değişti|design changed since/i);
    expect(proposals).toHaveLength(2);
    expect(accepts).toBe(1);
    expect(await readDesign()).toEqual(edited);
    await page.screenshot({ path: info.outputPath('stale-card.png') });

    await page.reload();
    await expect(page.getByTestId('editor')).toBeVisible();
    await expect.poll(async () => (await clientScenes()).editor).toEqual(edited.scene);
    expect(blocked).toEqual([]);
    expect(saves).toHaveLength(3);
    expect(saves.every((status) => status >= 200 && status < 300)).toBe(true);
    await info.attach('request-counts', {
      body: JSON.stringify({ chatTurns: chat.length, proposals: proposals.length, accepts, saves, blocked }),
      contentType: 'application/json',
    });
  });
});
