import { expect, test, type Page, type Request } from '@playwright/test';

/**
 * Task 68: switching /editor/A to /editor/B in the app (EditorPage stays mounted). With `flushBeforeSwitch` first, A's change
 * is saved to A; B shows its own scene and is never written with A's scene; nothing of A (sheet, banner) stays open on B.
 */
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Runs `fn` with the editor store and the design-switch helper. */
async function inPage<T, A = undefined>(page: Page, fn: string, arg?: A): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const storeUrl = resources.find((n) => n.includes('/src/editor/editor.store.ts'))!;
      const { useEditorStore } = await import(/* @vite-ignore */ storeUrl);
      // Nothing in the app imports the helper yet: load it from the same dev server, next to the store module.
      const switchModule = await import(/* @vite-ignore */ storeUrl.replace('editor.store.ts', 'designSwitch.ts'));
      return new (Object.getPrototypeOf(async function () {}).constructor)('store', 'switcher', 'arg', fn)(useEditorStore, switchModule, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

test('switching designs: A is flushed, B keeps its own scene and nothing of A leaks into it', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Switch', email: `switch-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const chair = await page.request.get('/api/v1/products/ince-ahsap-sandalye');
  expect(chair.ok()).toBeTruthy();
  const { id: chairId } = (await chair.json()) as { id: string };
  const chairAt = (id: string, x: number, z: number) => ({
    id, productId: chairId, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
  });
  const makeDesign = async (name: string, items: ReturnType<typeof chairAt>[]) => {
    const room = await page.request.post('/api/v1/rooms/rect', {
      headers, data: { name: `${name} room`, ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
    });
    expect(room.ok()).toBeTruthy();
    const { id: roomId } = (await room.json()) as { id: string };
    const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name } });
    expect(design.ok()).toBeTruthy();
    const { id, version } = (await design.json()) as { id: string; version: number };
    const save = await page.request.put(`/api/v1/designs/${id}`, {
      headers, data: { baseVersion: version, scene: { schemaVersion: 1, roomId, items } },
    });
    expect(save.ok()).toBeTruthy();
    return id;
  };
  const a = await makeDesign('Switch A', [chairAt('a-chair-1', 1, 1), chairAt('a-chair-2', 3, 2.5)]);
  const b = await makeDesign('Switch B', [chairAt('b-chair-1', 2, 2)]);

  const puts: { url: string; body: string }[] = [];
  page.on('request', (request: Request) => {
    if (request.method() === 'PUT' && /\/designs\//.test(request.url())) puts.push({ url: request.url(), body: request.postData() ?? '' });
  });

  await page.goto('/');
  await page.evaluate(
    (token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })),
    accessToken,
  );
  await page.goto(`/editor/${a}`);
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect.poll(() => inPage<string | null>(page, 'return store.getState().scene ? store.getState().designId : null;'), { timeout: 20_000 }).toBe(a);

  // Edit A (a plain scene commit) and open a room sheet.
  await inPage(page, `store.getState().commit((scene) => ({ ...scene, items: scene.items.map((i) =>
    i.id === 'a-chair-1' ? { ...i, position: { ...i.position, x: 2.5, z: 0.8 } } : i) }));
    store.getState().openSheet('room');`);
  expect(await inPage<boolean>(page, 'return store.getState().dirty;')).toBe(true);
  expect(await inPage<string | null>(page, 'return store.getState().sheet;')).toBe('room');

  const result = await inPage<{ ok: boolean }>(page, 'return switcher.flushBeforeSwitch(arg);', a);
  expect(result).toEqual({ ok: true });
  // In-app navigation (history push), no reload: EditorPage stays mounted.
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, `/editor/${b}`);
  await expect.poll(() => inPage<string | null>(page, 'return store.getState().scene ? store.getState().designId : null;'), { timeout: 20_000 }).toBe(b);

  // A's change reached the server.
  const serverA = await page.request.get(`/api/v1/designs/${a}`, { headers });
  const sceneA = ((await serverA.json()) as { scene: { items: { id: string; position: { x: number; z: number } }[] } }).scene;
  expect(sceneA.items.find((i) => i.id === 'a-chair-1')!.position).toMatchObject({ x: 2.5, z: 0.8 });
  // B shows its own scene; the sheet of A is closed; no stale banner.
  expect(await inPage<string[]>(page, 'return store.getState().scene.items.map((i) => i.id);')).toEqual(['b-chair-1']);
  expect(await inPage<string | null>(page, 'return store.getState().sheet;')).toBeNull();
  expect(await inPage<boolean>(page, 'return store.getState().dirty;')).toBe(false);
  await expect(page.getByRole('alert')).toHaveCount(0);
  // No request wrote A's scene to B, and B on the server is unchanged.
  await page.waitForTimeout(500);
  expect(puts.filter((p) => p.url.includes(`/designs/${b}`) && p.body.includes('a-chair'))).toEqual([]);
  expect(puts.some((p) => p.url.includes(`/designs/${a}`))).toBe(true);
  const serverB = await page.request.get(`/api/v1/designs/${b}`, { headers });
  const sceneB = ((await serverB.json()) as { scene: { items: { id: string }[] } }).scene;
  expect(sceneB.items.map((i) => i.id)).toEqual(['b-chair-1']);
});
