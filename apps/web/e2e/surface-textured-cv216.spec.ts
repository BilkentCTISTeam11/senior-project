import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { type SurfaceCostLine } from '@keyif/scene-engine';

/**
 * CV2-16b1b §9.5: the textured surfaces (the W1b FIXTURE set the runner imported) in the editor, web 5274 → API 3101 on the runner's scratch
 * database. Runs ONLY from apps/worker/test/run-catalog-surface.cjs `--set w1b`, desktop and mobile, in two phases around the fixture wave's
 * kill switch:
 *   CV216B1B_PHASE=apply     the floor picker shows thumbnail cards (never the 1K colour map); the probe parquet (repeat 0.5 m, one dark and one light
 *                            half per tile) shows 8 ± 1 dark planks across a 4 m floor; a variant chip changes the colour and keeps the shared
 *                            normal map (no new request for it); cost = ⌈area, 0.01⌉ × price; saved.
 *   CV216B1B_PHASE=fallback  after `deactivate --wave` the saved design reloads with the floor back on its library preset.
 */
const phase = process.env.CV216B1B_PHASE;
const stateDir = process.env.CV216B_STATE_DIR ?? '';
/** The fixture objects (`objects/<sha256>.webp` under this directory), written by the runner: served in place of the CDN, see `serveObjects`. */
const objectsDir = process.env.CV216B1B_OBJECTS_DIR ?? '';
test.skip(!phase || !stateDir || !objectsDir, 'runs only from run-catalog-surface.cjs --set w1b');
const stateFile = (project: string) => join(stateDir, `state-w1b-${project}.json`);
const PROBE = 'Meşe Parke Plank – Doğal';

async function openPanel(page: Page, name: string) {
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
  const panel = page.getByRole('dialog', { name, exact: true });
  await expect(panel).toBeVisible();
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
/**
 * The local dev bucket's public policy publishes only `products/*` and `proxy-meshes/*`, so `catalog/surfaces/*` answers 403 to a browser
 * here (live R2 serves the whole content-addressed bucket). The spec serves exactly those keys from the runner's copy of the fixture objects
 * (`<sha256>.webp`, the last path segment), byte-identical to what the importer uploaded; any other key is passed through.
 */
async function serveObjects(page: Page) {
  await page.route('**/keyif-catalog/catalog/surfaces/**', async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop() ?? '';
    const path = join(objectsDir, 'objects', name);
    if (/^[a-f0-9]{64}\.webp$/.test(name) && existsSync(path))
      await route.fulfill({
        path,
        contentType: 'image/webp',
        headers: { 'access-control-allow-origin': '*' },
      });
    else await route.continue();
  });
}
/** Picks a view from the camera menu (menu items are checkable). */
async function cameraView(page: Page, name: string) {
  await page.getByRole('button', { name: 'Kamera', exact: true }).click();
  await page
    .getByRole('menuitemradio', { name, exact: true })
    .or(page.getByRole('menuitemcheckbox', { name, exact: true }))
    .or(page.getByRole('menuitem', { name, exact: true }))
    .first()
    .click();
  await page.waitForTimeout(2500);
}
async function login(page: Page, token: string) {
  await page.goto('/');
  await page.evaluate(
    (t) =>
      localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: t }, version: 0 })),
    token,
  );
}
/**
 * The plank pattern along one screen row of the canvas (decoded from Playwright's own screenshot, see lighting.spec.ts), at `at` of the height,
 * in the orthographic 2D top view. The dark/light threshold comes from the central 30 % of the row (always on the floor); from the centre the
 * floor span extends while pixels stay within either plank cluster (the wall frame and background are outside both). The scale reference is
 * the floor DEPTH (3 m) along the centre column, always fully visible (a portrait phone crops the 4 m width): plank period in metres =
 * 2 × median run px / depth px × 3. Also returns the dark runs and whether the whole width is visible.
 */
async function plankProbe(page: Page, canvas: Locator, at: number) {
  const buffer = await canvas.screenshot();
  return page.evaluate(
    async ({ base64, at }) => {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('plankProbe: image failed to load'));
        img.src = `data:image/png;base64,${base64}`;
      });
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const y = Math.round(c.height * at);
      const { data } = ctx.getImageData(0, y, c.width, 1);
      const lum: number[] = [];
      for (let i = 0; i < data.length; i += 4)
        lum.push(0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!);
      const w = lum.length;
      const centre = lum.slice(Math.round(w * 0.35), Math.round(w * 0.65));
      const lo = Math.min(...centre);
      const hi = Math.max(...centre);
      const mid = (lo + hi) / 2;
      const tol = Math.max(12, (hi - lo) * 0.3);
      const onFloor = (v: number) =>
        Math.abs(v - lo) <= tol || Math.abs(v - hi) <= tol || (v > lo && v < hi);
      // Extend from the centre while the pixels stay floor (allowing 2 px of anti-aliasing).
      const edge = (step: 1 | -1) => {
        let x = Math.round(w / 2);
        let miss = 0;
        while (x + step >= 0 && x + step < w) {
          if (onFloor(lum[x + step]!)) miss = 0;
          else if (++miss > 2) break;
          x += step;
        }
        return x - step * miss;
      };
      const left = edge(-1);
      const right = edge(1);
      const runs: number[] = [];
      let len = 0;
      let dark = 0;
      for (let x = left; x <= right + 1; x++) {
        const v = x <= right ? lum[x]! : Infinity;
        if (v < mid) len++;
        else {
          if (len >= 3) {
            dark++;
            runs.push(len);
          }
          len = 0;
        }
      }
      const inner = runs.slice(1, -1).sort((p, q) => p - q);
      const median = inner.length ? inner[Math.floor(inner.length / 2)]! : 0;
      // The floor depth along the centre column of the floor span (one plank stripe: one cluster all the way).
      const cx = Math.round((left + right) / 2);
      const col = ctx.getImageData(cx, 0, 1, c.height).data;
      const at2 = (yy: number) =>
        0.2126 * col[yy * 4]! + 0.7152 * col[yy * 4 + 1]! + 0.0722 * col[yy * 4 + 2]!;
      const vEdge = (step: 1 | -1) => {
        let yy = y;
        let miss = 0;
        while (yy + step >= 0 && yy + step < c.height) {
          if (onFloor(at2(yy + step))) miss = 0;
          else if (++miss > 2) break;
          yy += step;
        }
        return yy - step * miss;
      };
      const depth = vEdge(1) - vEdge(-1) + 1;
      return {
        dark,
        span: right - left + 1,
        wholeWidth: left > 2 && right < w - 3,
        depth,
        periodMetres: ((2 * median) / depth) * 3,
        contrast: hi - lo,
      };
    },
    { base64: buffer.toString('base64'), at },
  );
}

test('apply: thumbnail cards, true plank scale, a variant chip keeps the normal map, cost per m²', async ({
  page,
}, info) => {
  test.skip(phase !== 'apply');
  test.setTimeout(300_000);
  const list = await page.request.get(
    '/api/v1/products?kind=SURFACE&surfaceTarget=FLOOR&pageSize=60',
  );
  const probe = (
    (await list.json()) as {
      items: { id: string; slug: string; name: string; price: number; thumbnailUrl: string }[];
    }
  ).items.find((p) => p.name === PROBE)!;
  expect(probe).toBeDefined();
  const detail = (await (await page.request.get(`/api/v1/products/${probe.slug}`)).json()) as {
    surface: { colorMapUrl: string; normalMapUrl: string; repeatWidth: number };
    variants: { id: string; name: string; value: string }[];
  };
  expect(detail.surface.repeatWidth).toBe(0.5);
  const stamp = `${Date.now().toString(36)}-${info.project.name}`;
  const registered = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Texture test',
      email: `texture-${stamp}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  const { accessToken } = (await registered.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Parke odası', width: 4, depth: 3, ceilingHeight: 2.5 },
  });
  const design = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId: ((await room.json()) as { id: string }).id, name: 'Parke tasarımı' },
  });
  const designId = ((await design.json()) as { id: string }).id;
  await login(page, accessToken);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const requested: string[] = [];
  page.on('request', (r) => requested.push(r.url()));
  await serveObjects(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  const floor = await openPanel(page, 'Zemin');
  await floor.getByRole('tab', { name: 'Katalog', exact: true }).click();
  const card = floor.getByRole('button', { name: new RegExp(PROBE.replace('–', '.')) });
  await expect(card).toBeVisible();
  // The card shows the 512 px thumbnail, never the 1K colour map.
  await expect(card.getByTestId('surface-card-thumb')).toHaveAttribute('src', probe.thumbnailUrl);
  await expect(card.getByTestId('surface-card-price')).toContainText('/m²');
  await expect(card.getByTestId('price-indicative')).toContainText('Tahmini');
  expect(requested.filter((u) => u === detail.surface.colorMapUrl)).toHaveLength(0);
  await card.click();
  await expect(card).toHaveAttribute('aria-pressed', 'true');
  await closePanel(page);
  await expect
    .poll(() => requested.filter((u) => u === detail.surface.normalMapUrl).length, {
      timeout: 30_000,
    })
    .toBe(1);
  await page.waitForTimeout(2500);
  const canvas = page.getByTestId('editor').locator('canvas').first();
  await page.screenshot({ path: join(stateDir, `w1b-orbit-${info.project.name}.png`) });
  // True scale in the orthographic 2D top view (world X horizontal, no perspective): the probe's tile is one dark and one light half per
  // 0.5 m along X: the plank period is 0.5 m against the 3 m floor depth, and a fully visible 4 m width crosses 8 ± 1 dark planks.
  await cameraView(page, '2D üstten');
  await page.screenshot({ path: join(stateDir, `w1b-probe-${info.project.name}.png`) });
  const rows = [0.45, 0.5, 0.55];
  const probes = [];
  for (const at of rows) probes.push(await plankProbe(page, canvas, at));
  writeFileSync(join(stateDir, `w1b-probe-${info.project.name}.json`), JSON.stringify(probes));
  expect(
    probes.every(
      (p) =>
        Math.abs(p.periodMetres / 0.5 - 1) <= 0.15 &&
        (!p.wholeWidth || (p.dark >= 7 && p.dark <= 9)) &&
        p.contrast > 20,
    ),
    JSON.stringify(probes),
  ).toBe(true);
  await cameraView(page, '3D');

  // A variant chip: its own colour map is requested, the shared normal map is not requested again.
  const koyu = detail.variants.find((v) => v.name === 'Koyu')!;
  const before = await canvas.screenshot();
  const normalsBefore = requested.filter((u) => u === detail.surface.normalMapUrl).length;
  const panel = await openPanel(page, 'Zemin');
  await panel.getByRole('button', { name: 'Koyu', exact: true }).click();
  await closePanel(page);
  await expect
    .poll(() => requested.filter((u) => u === koyu.value).length, { timeout: 30_000 })
    .toBe(1);
  await page.waitForTimeout(2500);
  expect((await canvas.screenshot()).equals(before)).toBe(false);
  expect(requested.filter((u) => u === detail.surface.normalMapUrl).length).toBe(normalsBefore);

  // Cost: 4 m × 3 m = 12 m², ⌈12, 0.01⌉ × price (variant priceDelta 0).
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Kaydet', exact: true })).toBeDisabled();
  const saved = (await (
    await page.request.get(`/api/v1/designs/${designId}`, { headers })
  ).json()) as {
    scene: { floor: { productId?: string; variantId?: string } };
    cost: { surfaceLines: SurfaceCostLine[] };
  };
  expect(saved.scene.floor).toMatchObject({ productId: probe.id, variantId: koyu.id });
  expect(saved.cost.surfaceLines.find((l) => l.target === 'FLOOR')).toMatchObject({
    productId: probe.id,
    unit: 'M2',
    quantity: 12,
    total: 12 * probe.price,
  });
  writeFileSync(
    stateFile(info.project.name),
    JSON.stringify({ designId, accessToken, probeId: probe.id }),
  );
});

test('fallback: after deactivate --wave the saved design returns to its library preset', async ({
  page,
}, info) => {
  test.skip(phase !== 'fallback');
  test.setTimeout(180_000);
  const state = JSON.parse(readFileSync(stateFile(info.project.name), 'utf8')) as {
    designId: string;
    accessToken: string;
    probeId: string;
  };
  await login(page, state.accessToken);
  await serveObjects(page);
  // The deactivated probe's maps are never requested: the renderer keeps the floor on its library preset (the picker keeps showing the
  // saved ref on its Catalog tab, by design, so the evidence is the renderer and the cost).
  const maps: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/catalog/surfaces/ambientcg/woodfloor-fixture-mese/')) maps.push(r.url());
  });
  const gone = (await (
    await page.request.get(`/api/v1/products/batch?ids=${state.probeId}`)
  ).json()) as unknown;
  await page.goto(`/editor/${state.designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.waitForTimeout(3000);
  expect(maps, JSON.stringify(gone).slice(0, 300)).toEqual([]);
  await page.screenshot({ path: join(stateDir, `w1b-fallback-${info.project.name}.png`) });
  await page.getByTestId('running-total').click();
  await expect(page.getByRole('dialog', { name: 'Maliyet özeti' })).not.toContainText('Meşe Parke');
  await closePanel(page);
});
