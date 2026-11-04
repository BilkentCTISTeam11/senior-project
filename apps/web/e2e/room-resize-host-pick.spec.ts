import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * CV2-12b/12c: (1) resizing the room keeps a wall mirror in the middle of its wall; (2) tapping the BODY of a TV unit
 * (not its top) picks that unit as the host and the TV ends up on top of it, on a desktop and a phone viewport.
 *
 * Uses the seeded catalogue (Kemer Boy Aynası, the Westly TV unit, "Tv 40 Stand"), so it skips where those products
 * are absent (e.g. a bare keyif_catalog_e2e). Account: E2E_EMAIL / E2E_PASSWORD when set (its throwaway rooms and
 * designs are deleted afterwards), otherwise a freshly registered user. Run against a stack of your choice with
 * E2E_BASE_URL, e.g. the isolated API 3101 / web 5274 stack. NOT yet run against the isolated e2e stack (it holds no
 * catalogue); run once against the local dev web (E2E_BASE_URL=http://localhost:5273), see CV2-12-validation.md.
 */

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
type Created = { designId: string; roomId: string };
const created: Created[] = [];
let headers: Record<string, string> = {};

async function session(page: Page) {
  const email = process.env.E2E_EMAIL;
  const password = process.env.E2E_PASSWORD;
  const response =
    email && password
      ? await page.request.post('/api/v1/auth/login', { data: { email, password } })
      : await page.request.post('/api/v1/auth/register', {
          data: {
            name: 'Resize Host Pick',
            email: `resize-pick-${stamp()}@test.local`,
            password: 'password123',
            privacyConsent: true,
          },
        });
  expect(response.ok()).toBeTruthy();
  const { accessToken } = (await response.json()) as { accessToken: string };
  headers = { Authorization: `Bearer ${accessToken}` };
  await page.goto('/');
  await page.evaluate(
    (token) =>
      localStorage.setItem(
        'keyif.auth',
        JSON.stringify({ state: { accessToken: token }, version: 0 }),
      ),
    accessToken,
  );
}

async function productId(request: APIRequestContext, query: string, name: string) {
  const response = await request.get(`/api/v1/products?q=${encodeURIComponent(query)}`);
  if (!response.ok()) return null;
  const { items } = (await response.json()) as { items: { id: string; name: string }[] };
  return items.find((p) => p.name.startsWith(name))?.id ?? null;
}

async function design(
  request: APIRequestContext,
  name: string,
  width: number,
  depth: number,
  items: object[],
) {
  const room = await request.post('/api/v1/rooms/rect', {
    headers,
    data: { name, ceilingHeight: 2.7, width, depth, openings: [] },
  });
  expect(room.ok()).toBeTruthy();
  const { id: roomId } = (await room.json()) as { id: string };
  const made = await request.post('/api/v1/designs', { headers, data: { roomId, name } });
  expect(made.ok()).toBeTruthy();
  const { id: designId } = (await made.json()) as { id: string };
  created.push({ designId, roomId });
  const loaded = (await (await request.get(`/api/v1/designs/${designId}`, { headers })).json()) as {
    scene: object;
    version: number;
  };
  const saved = await request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: { scene: { ...loaded.scene, items }, baseVersion: loaded.version },
  });
  expect(saved.ok()).toBeTruthy();
  return designId;
}

const placed = (id: string, productId: string, extra: object) => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  origin: 'MANUAL',
  rotationY: 0,
  anchor: 'FLOOR',
  position: { x: 0, y: 0, z: 0 },
  ...extra,
});

test.afterEach(async ({ request }) => {
  for (const c of created.splice(0)) {
    await request.delete(`/api/v1/designs/${c.designId}`, { headers });
    await request.delete(`/api/v1/rooms/${c.roomId}`, { headers });
  }
});

test('growing the room keeps a wall mirror in the middle of its wall', async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  await session(page);
  const mirror = await productId(request, 'Kemer', 'Kemer Boy Aynası');
  test.skip(!mirror, 'seed catalogue not present');
  // 5 x 4 m, mirror centred on wall 2 (z = 4, facing -z).
  const id = await design(request, `ZZ resize ${stamp()}`, 5, 4, [
    placed('mirror', mirror!, {
      anchor: 'WALL',
      wallIndex: 2,
      rotationY: Math.PI,
      position: { x: 2.5, y: 0.65, z: 3.975 },
    }),
  ]);
  await page.goto(`/editor/${id}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: /Odayı özelleştir/ }).click();
  // 60-F: the room sheet is titled like its menu item.
  await expect(page.getByRole('dialog', { name: 'Odayı özelleştir' })).toBeVisible();
  await page.getByLabel('Genişlik (cm)').fill('800');
  await page.getByLabel('Derinlik (cm)').fill('600');
  await page.getByRole('button', { name: 'Ölçüleri kaydet' }).click();
  await expect(page.getByRole('button', { name: /^Kaydet/ }).first()).toBeEnabled();
  await page.keyboard.press('Escape');
  await page
    .getByRole('button', { name: /^Kaydet/ })
    .first()
    .click();
  await expect(page.getByRole('button', { name: /^Kaydet/ }).first()).toBeDisabled();
  const saved = (await (await request.get(`/api/v1/designs/${id}`, { headers })).json()) as {
    scene: { items: { position: { x: number; y: number; z: number }; wallIndex: number }[] };
    validation: { ok: boolean; issues: { code: string }[] };
  };
  const item = saved.scene.items[0]!;
  expect(item.wallIndex).toBe(2);
  expect(item.position.x).toBeCloseTo(4, 2); // the middle of the new 8 m wall
  expect(item.position.z).toBeCloseTo(6 - 0.025, 2); // flush on the new wall z = 6
  expect(saved.validation.ok).toBe(true);
  expect(saved.validation.issues.map((i) => i.code)).not.toContain('WALL_ITEM_DETACHED');
});

test('tapping the body of a TV unit puts the TV on top of that unit', async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(90_000);
  await session(page);
  const unit = await productId(request, 'Westly', 'Westly Corner Glass Storage');
  const tv = await productId(request, 'Tv 40', 'Tv 40 Stand');
  test.skip(!unit || !tv, 'seed catalogue not present');
  const id = await design(request, `ZZ hostpick ${stamp()}`, 5, 4, [
    placed('unit', unit!, { position: { x: 2.5, y: 0, z: 2 } }),
  ]);
  await page.goto(`/editor/${id}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.waitForTimeout(2000);
  await page.getByRole('button', { name: 'Ürün ekle', exact: true }).click();
  const catalog = page.getByRole('dialog', { name: 'Katalog', exact: true });
  await catalog.getByRole('searchbox').fill('Tv 40');
  await catalog.getByText('Tv 40 Stand').first().click();
  const banner = page.getByTestId('surface-picker');
  await expect(banner).toContainText('Vazgeç');
  // The banner never covers the tool rail, and Vazgeç is reachable (390 px phone viewport and desktop alike).
  const bannerBox = (await banner.boundingBox())!;
  const rail =
    (await page
      .getByRole('group', { name: /Araç/ })
      .first()
      .boundingBox()
      .catch(() => null)) ?? null;
  if (rail)
    expect(
      bannerBox.x + bannerBox.width <= rail.x ||
        rail.x + rail.width <= bannerBox.x ||
        bannerBox.y + bannerBox.height <= rail.y,
    ).toBe(true);
  await expect(page.getByTestId('surface-cancel')).toBeVisible();
  // Sweep the screen below the viewport centre: the first points hit the top edge, the lower ones the unit's front.
  const canvas = (await page.locator('canvas').boundingBox())!;
  const x = canvas.x + canvas.width / 2;
  const phone = testInfo.project.name === 'mobile';
  const place = page.getByRole('button', { name: 'Yerleştir', exact: true });
  let ready = false;
  for (const dy of [10, 25, 40, 55, 70, 90, 110]) {
    const y = canvas.y + canvas.height / 2 + dy;
    if (phone) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
    await page.waitForTimeout(300);
    if (await place.isEnabled()) {
      ready = true;
      break;
    }
  }
  expect(ready).toBe(true);
  await place.click();
  await page
    .getByRole('button', { name: /^Kaydet/ })
    .first()
    .click();
  await expect(page.getByRole('button', { name: /^Kaydet/ }).first()).toBeDisabled();
  const saved = (await (await request.get(`/api/v1/designs/${id}`, { headers })).json()) as {
    scene: {
      items: { id: string; anchor: string; parentItemId?: string; position: { y: number } }[];
    };
    validation: { ok: boolean };
  };
  const guest = saved.scene.items.find((i) => i.id !== 'unit')!;
  expect(guest.anchor).toBe('SURFACE');
  expect(guest.parentItemId).toBe('unit');
  expect(guest.position.y).toBeGreaterThan(0.3); // on the unit's top, not on the floor
  expect(saved.validation.ok).toBe(true);
});
