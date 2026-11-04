import { expect, test } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';

test.beforeEach(keepModuleEntries);

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

test('editor move stops a tall bookcase at the window ledge and permits a bed foot below it', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop editor move integration');
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Opening Snap Test', email: `opening-snap-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = await registration.json() as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Snap room', width: 4, depth: 4, ceilingHeight: 2.7,
      openings: [{ wallIndex: 3, type: 'WINDOW', width: 1.6, height: 1.3, sillHeight: 0.9, offset: 1 }],
    },
  });
  expect(room.ok()).toBeTruthy();
  const { id: roomId } = await room.json() as { id: string };
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Snap design' } });
  expect(design.ok()).toBeTruthy();
  const { id: designId } = await design.json() as { id: string };
  const [bedDetail, bookcaseDetail] = await Promise.all([
    page.request.get('/api/v1/products/yalin-cift-kisilik-yatak'),
    page.request.get('/api/v1/products/rota-acik-kitaplik'),
  ]);
  const bedId = (await bedDetail.json() as { id: string }).id;
  const bookcaseId = (await bookcaseDetail.json() as { id: string }).id;
  const batch = await page.request.get(`/api/v1/products/batch?ids=${bedId},${bookcaseId}`);
  expect(batch.ok()).toBeTruthy();
  const products = await batch.json() as { id: string; asset: { heightMap?: { n: number } } | null }[];
  expect(products.every((p) => p.asset?.heightMap?.n === 16)).toBe(true);

  await page.goto('/');
  await page.evaluate((token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })), accessToken);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const modulePath = performance.getEntriesByType('resource').map((entry) => entry.name)
      .find((name) => name.includes('/src/editor/editor.store.ts')) ?? '/src/editor/editor.store.ts';
    const { useEditorStore } = await import(/* @vite-ignore */ modulePath);
    return useEditorStore.getState().scene !== null;
  })).toBe(true);
  const result = await page.evaluate(async ({ products, bookcaseId, bedId }) => {
    // The canvas drag handler calls this same store action with snap=true. Invoke it directly because
    // synthetic Playwright pointer input does not reliably reach react-three-fiber's item raycaster.
    const modulePath = performance.getEntriesByType('resource').map((entry) => entry.name)
      .find((name) => name.includes('/src/editor/editor.store.ts')) ?? '/src/editor/editor.store.ts';
    const { useEditorStore } = await import(/* @vite-ignore */ modulePath);
    const store = useEditorStore;
    store.getState().addProducts(products);
    const bookcase = products.find((p) => p.id === bookcaseId)!;
    const bed = products.find((p) => p.id === bedId)!;
    const shelf = store.getState().addItem(bookcase);
    if (!shelf.ok) throw new Error(shelf.reason);
    const shelfId = shelf.value;
    store.getState().setRotation(shelfId, Math.PI / 2);
    store.getState().moveItem(shelfId, { x: 0.24, y: 0, z: 2 }, undefined, { snap: true });
    const shelfX = store.getState().scene.items.find((item: { id: string }) => item.id === shelfId)!.position.x;
    const shelfIssues = store.getState().validation.issues.map((issue: { code: string }) => issue.code);
    store.getState().removeItem(shelfId);
    const bedItem = store.getState().addItem(bed);
    if (!bedItem.ok) throw new Error(bedItem.reason);
    const bedItemId = bedItem.value;
    store.getState().setRotation(bedItemId, Math.PI);
    store.getState().moveItem(bedItemId, { x: 0.86, y: 0, z: 1.07 }, undefined, { snap: true });
    const bedX = store.getState().scene.items.find((item: { id: string }) => item.id === bedItemId)!.position.x;
    const bedIssues = store.getState().validation.issues.map((issue: { code: string }) => issue.code);
    return { shelfX, shelfIssues, bedX, bedIssues };
  }, { products, bookcaseId, bedId });
  expect(result.shelfX).toBeCloseTo(0.2905, 3);
  expect(result.shelfIssues).not.toContain('OPENING_FRAME_COLLISION');
  expect(result.bedX).toBeCloseTo(0.8705, 3);
  expect(result.bedIssues).not.toContain('OPENING_FRAME_COLLISION');
});
