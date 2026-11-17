import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { captureRoom, collectErrors, premiumCustomer, rectPolygon, seedTwoLevelHome, signIn, type Customer } from './homeSeed';

const SHOT_DIR = '/private/tmp/claude-501/-Users-ulasctmac-projects-renoda-roomplan/20edcab4-09fa-464e-a7fc-011b4a810820/scratchpad/building-shots';
/** Optional evidence screenshots (SHOTS=1 only). */
async function shot(page: Page, project: string, name: string): Promise<void> {
  if (process.env.SHOTS !== '1') return;
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOT_DIR}/${project}-${name}.png` });
}

/**
 * P3-8e S5: the building exterior behind `?exterior=1` (docs/tasks/mobile/P3-8e-building-exterior.md). WRITTEN, NOT RUN (no browser was available when it
 * was written). It needs an API that reports `building-exterior@1` on /health (`BUILDING_EXTERIOR_CAPABILITY_PUBLISHED`, flipped with this slice: restart
 * the e2e API so the new constant is in it, or the card and the skin stay hidden).
 *
 * Seed (through the API, as its own fresh user, like homeSeed.ts): a building with one level and TWO flats side by side (each one 5 x 4 m room with a
 * window and a door on wall 0, placed at bx 0 and bx 5.2). The facade body is then 10.2 x 4 m; the canvas centre of the first frame looks at the middle of the
 * roof, which is 2 m from the long walls, so the entrance click lands inside the engine's 3 m snap distance of the ground-floor facade.
 * The skin group is WebGL (no DOM node), so the view mirrors its state on the `building-3d` container: `data-exterior` (off / loading / on / fallback),
 * `data-exterior-shown`, `data-exterior-triangles`, `data-road`, `data-entrance`, `data-marking`.
 */
const API = '/api/v1';
const WINDOW = { type: 'WINDOW', wallIndex: 0, width: 1.2, height: 1.3, sillHeight: 0.9, offset: 1.5 };
const DOOR = { type: 'DOOR', wallIndex: 0, width: 0.9, height: 2.1, offset: 3.3 };

async function seedBuilding(request: APIRequestContext, customer: Customer): Promise<{ buildingId: string }> {
  const created = await request.post(`${API}/buildings`, {
    headers: customer.headers,
    data: { name: 'E2E Apt', levels: [{ name: 'Zemin', kind: 'GROUND', elevation: 0 }, { name: '1. Kat', kind: 'NORMAL', elevation: 2.8 }] },
  });
  expect(created.status(), await created.text()).toBe(201);
  const building = (await created.json()) as { building: { id: string }; levels: { id: string }[] };
  const levelId = building.levels[0]!.id;
  let bx = 0;
  for (const name of ['Daire 1', 'Daire 2']) {
    const room = await captureRoom(request, customer, { name: 'Salon', polygon: rectPolygon(0, 0, 5, 4), homeName: name, openings: [WINDOW, DOOR] });
    const unit = await request.post(`${API}/buildings/${building.building.id}/units`, {
      headers: customer.headers,
      data: { homeId: room.homeId, unitNo: name.slice(-1), placement: { bx, bz: 0, bRotationY: 0 }, by: 0, mappings: [{ homeLevelId: room.levelId, buildingLevelId: levelId }] },
    });
    expect(unit.status(), await unit.text()).toBe(201);
    bx += 5.2;
  }
  return { buildingId: building.building.id };
}

test.describe('building exterior (?exterior=1)', () => {
  test('the skin and surroundings show, the card saves the roof type, marking the entrance adds the road', async ({ page, request }, testInfo) => {
    const customer = await premiumCustomer(request, 'e2e-building-exterior');
    const { buildingId } = await seedBuilding(request, customer);
    await signIn(page, customer);
    const errors = collectErrors(page);

    await page.goto(`/buildings/${buildingId}?exterior=1`);
    await page.locator('#building-tab-3d').click();
    const view = page.getByTestId('building-3d');
    await expect(view.locator('canvas')).toBeVisible();

    // The skin is drawn (the container mirrors the state of the WebGL group); nothing is marked yet, so there is no entrance and no road.
    await expect(view).toHaveAttribute('data-exterior', 'on', { timeout: 20_000 });
    await expect(view).toHaveAttribute('data-exterior-shown', '1');
    expect(Number(await view.getAttribute('data-exterior-triangles'))).toBeGreaterThan(0);
    await expect(view).toHaveAttribute('data-road', '0');
    await expect(view).toHaveAttribute('data-entrance', '0');
    await expect(page.getByTestId('building-exterior-card')).toBeVisible();
    await expect(page.getByTestId('building-exterior-approx')).toBeVisible();
    await view.scrollIntoViewIfNeeded();
    await shot(page, testInfo.project.name, '1-skin-roof');
    await page.getByTestId('building-exterior-card').scrollIntoViewIfNeeded();
    await shot(page, testInfo.project.name, '2-exterior-card');

    // The card saves the roof type: Beşik is chosen (Kırma is the default), saved in one PATCH, and survives a reload.
    const gable = page.getByTestId('building-roof-GABLE');
    await expect(page.getByTestId('building-roof-HIP')).toHaveAttribute('aria-checked', 'true');
    await gable.click();
    await expect(gable).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('building-exterior-save').click();
    await expect(page.getByTestId('building-exterior-saved')).toBeVisible();
    await expect(view).toHaveAttribute('data-exterior', 'on');
    await page.reload();
    await page.locator('#building-tab-3d').click();
    await expect(page.getByTestId('building-roof-GABLE')).toHaveAttribute('aria-checked', 'true', { timeout: 20_000 });

    // Marking the entrance: the card button turns marking on, a tap on the building sets it, the road appears, and a save keeps it.
    await expect(view).toHaveAttribute('data-exterior', 'on', { timeout: 20_000 });
    await page.getByTestId('building-exterior-mark').click();
    await expect(view).toHaveAttribute('data-marking', '1');
    // The card sits below the canvas and the mark button click scrolled it into view: bring the canvas back so the click lands on it.
    await view.scrollIntoViewIfNeeded();
    const box = (await view.boundingBox())!;
    // Hover first, as a person does: a click that is also the first pointer event over the canvas (after the scroll) is lost about 1 in 3 times.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
    await page.waitForTimeout(300);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(view).toHaveAttribute('data-entrance', '1');
    await expect(view).toHaveAttribute('data-road', '1');
    await expect(view).toHaveAttribute('data-marking', '0');
    await expect(page.getByTestId('building-exterior-entrance-state')).toContainText('Giriş işaretlendi');
    await shot(page, testInfo.project.name, '3-entrance-road');
    await page.getByTestId('building-exterior-save').click();
    await expect(page.getByTestId('building-exterior-saved')).toBeVisible();

    // Isolating a level hides the skin and the road (today's prisms); all levels bring them back.
    await page.getByRole('button', { name: 'Zemin', exact: true }).click();
    await expect(view).toHaveAttribute('data-exterior-shown', '0');
    await expect(view).toHaveAttribute('data-road', '0');
    await view.scrollIntoViewIfNeeded();
    await shot(page, testInfo.project.name, '4-level-isolated');
    await page.getByRole('button', { name: 'Tüm katlar' }).click();
    await expect(view).toHaveAttribute('data-exterior-shown', '1');
    await expect(view).toHaveAttribute('data-road', '1');

    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('without the flag the building page is today\'s: no exterior attributes and no card', async ({ page, request }) => {
    const customer = await premiumCustomer(request, 'e2e-building-exterior-off');
    const { buildingId } = await seedBuilding(request, customer);
    await signIn(page, customer);
    await page.goto(`/buildings/${buildingId}`);
    await page.locator('#building-tab-3d').click();
    const view = page.getByTestId('building-3d');
    await expect(view.locator('canvas')).toBeVisible();
    await expect(view).not.toHaveAttribute('data-exterior', /.*/);
    await expect(page.getByTestId('building-exterior-card')).toHaveCount(0);
  });

  /**
   * P3-8e S6: the phone's building screen loads `/embed/building/:id` in a WebView; the same page is loaded here with what the app injects before any
   * script runs (`ReactNativeWebView`, `__KEYIF_HOST__`). Flag on through `?exterior=1` (the phone does not pass it by default). Read-only: no card.
   * WRITTEN, NOT RUN. Mobile project only.
   */
  test('phone embed: ?exterior=1 draws the skin read-only; without the flag it is today\'s embed', async ({ page, request }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'the phone embed case runs on the touch (mobile) project');
    const customer = await premiumCustomer(request, 'e2e-building-exterior-embed');
    const { buildingId } = await seedBuilding(request, customer);
    const errors = collectErrors(page);
    await page.addInitScript((accessToken) => {
      window.ReactNativeWebView = { postMessage: () => {} };
      window.__KEYIF_HOST__ = { accessToken, locale: 'tr' };
    }, customer.accessToken);

    await page.goto(`/embed/building/${buildingId}?exterior=1`);
    const view = page.getByTestId('building-3d');
    await expect(view.locator('canvas')).toBeVisible();
    await expect(view).toHaveAttribute('data-exterior', 'on', { timeout: 20_000 });
    await expect(view).toHaveAttribute('data-exterior-shown', '1');
    expect(Number(await view.getAttribute('data-exterior-triangles'))).toBeGreaterThan(0);
    await expect(view).toHaveAttribute('data-marking', '0');
    await expect(page.getByTestId('building-exterior-card')).toHaveCount(0);
    await shot(page, testInfo.project.name, '7-embed-skin');

    await page.goto(`/embed/building/${buildingId}`);
    const plain = page.getByTestId('building-3d');
    await expect(plain.locator('canvas')).toBeVisible();
    await expect(plain).not.toHaveAttribute('data-exterior', /.*/);
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('home page with ?exterior=1 still renders (evidence shot)', async ({ page, request }, testInfo) => {
    test.skip(process.env.SHOTS !== '1', 'evidence shot only');
    const customer = await premiumCustomer(request, 'e2e-home-exterior-shot');
    const home = await seedTwoLevelHome(request, customer);
    await signIn(page, customer);
    const errors = collectErrors(page);
    await page.goto(`/homes/${home.homeId}?exterior=1`);
    await expect(page.getByRole('heading', { name: 'E2E Ev' })).toBeVisible();
    await expect(page.getByTestId('home-overview').locator('canvas')).toBeVisible();
    await shot(page, testInfo.project.name, '5-home-exterior-overview');
    await page.getByRole('tab', { name: '3B' }).click();
    await expect(page.getByTestId('home-dollhouse')).toBeVisible();
    await shot(page, testInfo.project.name, '6-home-exterior-3d');
    expect(errors, errors.join('\n')).toEqual([]);
  });
});
