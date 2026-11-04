import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { type SurfaceCostLine } from '@keyif/scene-engine';

/**
 * CV2-16b1a §9.5: the imported paints in the editor (web 5274 → API 3101 on the runner's scratch database). Runs ONLY from
 * apps/worker/test/run-catalog-surface.cjs, in two phases around the importer's kill switch:
 *   CV216B_PHASE=apply     catalogue default list shows no paint; the wall picker's Catalog tab lists paints with swatch, "/L", "Tahmini";
 *                          an applied paint is priced ⌈area × 2 / 10, 0.1⌉ × price and saved; the quote button shows (inquiry on); screenshot.
 *   CV216B_PHASE=fallback  after `deactivate --kind surface --wave`, the saved design reloads with the wall back on its library preset.
 * The state between the phases is a JSON file in CV216B_STATE_DIR (design id and token).
 */
const phase = process.env.CV216B_PHASE;
const stateDir = process.env.CV216B_STATE_DIR ?? '';
test.skip(!phase || !stateDir, 'runs only from run-catalog-surface.cjs');
const stateFile = (project: string) => join(stateDir, `state-${project}.json`);
const PAINT = 'İç Cephe Boyası – Kar Beyazı';

async function openWall(page: Page, wallName = 'Duvar 1') {
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Duvar', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Duvar', exact: true });
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: wallName, exact: true }).click();
  return panel;
}
async function closePanel(page: Page) {
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Vazgeç', exact: true })
    .last()
    .click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}
async function login(page: Page, token: string) {
  await page.goto('/');
  await page.evaluate(
    (t) =>
      localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: t }, version: 0 })),
    token,
  );
}

test('apply: paints are listed, priced "tahmini" per litre, applied and saved', async ({
  page,
}, info) => {
  test.skip(phase !== 'apply');
  test.setTimeout(240_000);
  // Default catalogue grid: objects only (the client sends kind=OBJECT without category and search).
  const listRequest = page.waitForRequest((r) => r.url().includes('/api/v1/products?'));
  await page.goto('/');
  expect(new URL((await listRequest).url()).searchParams.get('kind')).toBe('OBJECT');
  await expect(page.locator('a[href^="/p/"]').first()).toBeVisible();
  await expect(page.locator('a[href^="/p/"]', { hasText: 'İç Cephe Boyası' })).toHaveCount(0);
  // Reachable through search and kind=SURFACE.
  const surfaces = await page.request.get('/api/v1/products?kind=SURFACE&pageSize=60');
  expect(surfaces.ok()).toBeTruthy();
  const all = (await surfaces.json()) as {
    items: { id: string; slug: string; name: string; price: number; priceIndicative?: boolean }[];
  };
  const paint = all.items.find((p) => p.name === PAINT)!;
  expect(paint).toBeDefined();
  expect(paint.priceIndicative).toBe(true);
  expect((await surfaces.json()).total).toBe(60);

  const stamp = `${Date.now().toString(36)}-${info.project.name}`;
  const registered = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Paint test',
      email: `paint-${stamp}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registered.ok()).toBeTruthy();
  const { accessToken } = (await registered.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Boya odası', width: 3.2, depth: 3.6, ceilingHeight: 2.5 },
  });
  expect(room.ok()).toBeTruthy();
  const design = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId: ((await room.json()) as { id: string }).id, name: 'Boya tasarımı' },
  });
  expect(design.ok()).toBeTruthy();
  const designId = ((await design.json()) as { id: string }).id;
  await login(page, accessToken);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.screenshot({ path: join(stateDir, `before-${info.project.name}.png`) });

  const wall = await openWall(page);
  await wall.getByRole('tab', { name: 'Katalog', exact: true }).click();
  await wall.getByRole('searchbox', { name: 'Yüzey malzemesi ara' }).fill('Kar Beyazı');
  const card = wall.getByRole('button', { name: new RegExp(PAINT.replace('–', '.')) });
  await expect(card).toBeVisible();
  await expect(card.getByTestId('surface-paint-swatch')).toBeVisible();
  await expect(card.getByTestId('surface-card-price')).toContainText('/L');
  await expect(card.getByTestId('price-indicative')).toContainText('Tahmini');
  await card.click();
  await expect(card).toHaveAttribute('aria-pressed', 'true');
  await closePanel(page);
  await page.waitForTimeout(1500); // let the relief maps load before the screenshot
  await page.screenshot({ path: join(stateDir, `after-${info.project.name}.png`) });
  await page.getByTestId('running-total').click();
  const cost = page.getByRole('dialog', { name: 'Maliyet özeti' });
  const line = cost.getByTestId('surface-cost-line').first();
  await expect(line).toContainText('1,6 L');
  await expect(line.getByTestId('price-indicative')).toBeVisible();
  await closePanel(page);
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Kaydet', exact: true })).toBeDisabled();
  await page.getByTestId('running-total').click();
  await expect(page.getByTestId('cost-ask-vendors')).toBeVisible();
  await closePanel(page);

  const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  const wallLine = (
    (await saved.json()) as { cost: { surfaceLines: SurfaceCostLine[] } }
  ).cost.surfaceLines.find((l) => l.target === 'WALL');
  // Wall 1: 3.2 m × 2.5 m = 8 m², 2 coats, 10 m²/L → ⌈1.6, 0.1⌉ = 1.6 L.
  expect(wallLine).toMatchObject({
    productId: paint.id,
    unit: 'LITRE',
    quantity: 1.6,
    total: Math.round(1.6 * paint.price * 100) / 100,
  });

  // The product page: "/L", "Tahmini" and the quote button (inquiry switched on by the runner, as the owner will).
  await page.goto(`/p/${paint.slug}`);
  await expect(page.getByTestId('product-price')).toContainText('/L');
  await expect(page.getByTestId('product-price')).toContainText('Tahmini');
  await expect(page.getByRole('button', { name: 'Satıcıya sor' })).toBeVisible();
  writeFileSync(
    stateFile(info.project.name),
    JSON.stringify({ designId, accessToken, paintId: paint.id }),
  );
});

test('fallback: after deactivate the saved design returns to its library preset', async ({
  page,
}, info) => {
  test.skip(phase !== 'fallback');
  test.setTimeout(180_000);
  const state = JSON.parse(readFileSync(stateFile(info.project.name), 'utf8')) as {
    designId: string;
    accessToken: string;
    paintId: string;
  };
  const gone = await page.request.get(`/api/v1/products/batch?ids=${state.paintId}`);
  expect(gone.ok()).toBeTruthy();
  await login(page, state.accessToken);
  await page.goto(`/editor/${state.designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  const wall = await openWall(page);
  await expect(wall.getByRole('tab', { name: 'Kütüphane' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await closePanel(page);
  await page.getByTestId('running-total').click();
  await expect(page.getByRole('dialog', { name: 'Maliyet özeti' })).not.toContainText('Kar Beyazı');
  await closePanel(page);
});

/**
 * CV2-16b1a §8 evidence (desktop only): the same room, the same wall, relief OFF (the shared maps blocked: the paint falls back to its
 * plain colour) and ON; for an imported paint and for a vendor-owned (non-importer) paint the runner inserted (`CV216B_VENDOR_PAINT`).
 * The vendor paint carries no "Tahmini". Screenshots go to CV216B_STATE_DIR.
 */
test('evidence: relief off vs on, imported and vendor-owned paint', async ({ page }, info) => {
  test.skip(phase !== 'evidence' || info.project.name !== 'desktop');
  test.setTimeout(240_000);
  const stamp = `${Date.now().toString(36)}-ev`;
  const registered = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Relief evidence',
      email: `relief-${stamp}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  const { accessToken } = (await registered.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Kabartma odası', width: 3.2, depth: 3.6, ceilingHeight: 2.5 },
  });
  const design = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId: ((await room.json()) as { id: string }).id, name: 'Kabartma' },
  });
  const designId = ((await design.json()) as { id: string }).id;
  await login(page, accessToken);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const crops: Record<string, Buffer> = {};
  const shoot = async (label: string, paintName: string, relief: boolean, indicative: boolean) => {
    await page.unrouteAll();
    if (!relief)
      await page.route('**/textures/paint/*.png', (route) =>
        route.fulfill({ status: 404, body: '' }),
      );
    await page.goto(`/editor/${designId}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    const wall = await openWall(page, 'Tüm duvarlar');
    await wall.getByRole('tab', { name: 'Katalog', exact: true }).click();
    await wall.getByRole('searchbox', { name: 'Yüzey malzemesi ara' }).fill(paintName);
    const card = wall.getByRole('button', { name: new RegExp(paintName) }).first();
    await expect(card).toBeVisible();
    await expect(card.getByTestId('price-indicative')).toHaveCount(indicative ? 1 : 0);
    await card.click();
    await closePanel(page);
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(stateDir, `relief-${label}-${relief ? 'on' : 'off'}.png`) });
    crops[`${label}-${relief ? 'on' : 'off'}`] = await page.screenshot({
      path: join(stateDir, `relief-${label}-${relief ? 'on' : 'off'}-crop.png`),
      clip: { x: 230, y: 180, width: 360, height: 300 },
    });
  };
  await shoot('imported', 'Deniz Mavisi', false, true);
  await shoot('imported', 'Deniz Mavisi', true, true);
  const vendorPaint = process.env.CV216B_VENDOR_PAINT ?? '';
  expect(vendorPaint).not.toBe('');
  await shoot('vendor', vendorPaint, false, false);
  await shoot('vendor', vendorPaint, true, false);
  // Same scene, same wall: the relief must change the rendered pixels (plain colour with the maps blocked vs with them).
  expect(crops['imported-on']!.equals(crops['imported-off']!)).toBe(false);
  expect(crops['vendor-on']!.equals(crops['vendor-off']!)).toBe(false);
});
