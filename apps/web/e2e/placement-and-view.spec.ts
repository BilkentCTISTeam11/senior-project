import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A room (with the given structures) and an empty design on it, opened in the editor. */
async function setup(page: Page, room: { openings?: unknown[]; structures?: unknown[]; structureOpenings?: unknown[] }) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Opening Products Test', email: `opening-products-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const created = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Opening products room', ceilingHeight: 2.7, width: 4.2, depth: 3.6 },
  });
  expect(created.ok()).toBeTruthy();
  const { id: roomId } = (await created.json()) as { id: string };
  const patched = await page.request.patch(`/api/v1/rooms/${roomId}`, { headers, data: room });
  expect(patched.ok()).toBeTruthy();
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Opening products design' } });
  expect(design.ok()).toBeTruthy();
  const { id: designId } = (await design.json()) as { id: string };
  await page.context().addInitScript((token) => {
    if (!localStorage.getItem('keyif.auth'))
      localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
  }, accessToken);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  return { roomId, designId, headers };
}

async function r3f(page: Page) {
  return page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
    return !!_roots.get(document.querySelector('canvas'))?.store.getState().scene;
  });
}

async function store(page: Page, fn: string, arg?: unknown) {
  return page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      return new Function('s', 'arg', fn)(useEditorStore, arg);
    },
    { fn, arg },
  );
}

test('a spot is recessed into the ceiling from its toolbar, saved and reloaded (54-B)', async ({ page }) => {
  test.setTimeout(120_000);
  const spots = await page.request.get('/api/v1/products?category=spot&has3d=true&pageSize=10');
  const spot = ((await spots.json()) as { items: { id: string; name: string; height: number }[] }).items.find((p) => p.name === 'Gömme LED Spot')!;
  const { designId, headers } = await setup(page, {});
  await expect.poll(() => r3f(page)).toBe(true);
  // Place the spot and select it through the store (the toolbar is what is under test).
  await store(
    page,
    `const p = arg; return fetch('/api/v1/products/batch?ids=' + p.id).then((r) => r.json()).then(([full]) => {
       s.getState().addProducts([full]);
       const id = s.getState().addItem(full);
       s.getState().select(id);
       return id;
     });`,
    spot,
  );
  const field = page.getByLabel('Tavana gömme (cm)');
  await expect(field).toBeVisible();
  await field.fill('4');
  await field.press('Enter');
  await page.getByRole('button', { name: 'Kaydet' }).click();
  const read = async () => {
    const body = (await (await page.request.get(`/api/v1/designs/${designId}`, { headers })).json()) as {
      scene: { items: { id: string; position: { y: number } }[]; lighting: { fixtures?: { itemId: string; recess?: number }[] } };
    };
    return { recess: body.scene.lighting.fixtures?.[0]?.recess, y: body.scene.items[0]?.position.y };
  };
  await expect.poll(async () => (await read()).recess).toBe(0.04);
  // 2.7 m ceiling - 6 cm spot + 4 cm recess.
  expect((await read()).y).toBeCloseTo(2.68, 3);
  await page.reload();
  await expect.poll(() => r3f(page)).toBe(true);
  expect(await store(page, 'return s.getState().scene.items[0].position.y')).toBeCloseTo(2.68, 3);
});
