import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';
import type { HoleHarnessConfig, Rgb } from './harness/ceilingHoleHarness';

test.beforeEach(keepModuleEntries);

/**
 * CV2-04g S2: the recessed ceiling spot's hole in a real WebGL context, desktop + mobile (Pixel 7) projects. The page is the
 * test harness `e2e/harness/ceiling-hole-harness.html` served by the Vite dev server: it needs no API, database or Redis, only
 * the web server (run it on port 5274 with `E2E_BASE_URL=http://localhost:5274`). It drives the real adapter
 * (`ceilingHolePolygons` + `buildCeilingHoleGeometry`) and the closed-can fixture with unlit materials, so a pixel colour is one
 * object and the clear colour (magenta) seen through the hole is a leak.
 *
 * Probes: straight up (hole interior shows the lit lens, ring intact, no background), an oblique view 60 degrees off the
 * ceiling normal, and the same oblique view with the spot 4 cm beyond the 3 cm margin from a room edge, for the three sizes.
 * Negative controls: the plane uncut (`nohole`), the hole without a can (`nocan`) and the can without its top cap (`nocap`)
 * must FAIL the probes they are meant to catch.
 */
const GREY_CEILING: Rgb = [0x7f, 0xa6, 0xc9];
const near = (a: Rgb, b: Rgb, tolerance = 18) =>
  a.every((v, i) => Math.abs(v - b[i]!) <= tolerance);

async function openHarness(page: Page) {
  await page.goto('/e2e/harness/ceiling-hole-harness.html');
  await page.waitForFunction(() => 'ceilingHoleHarness' in window);
  // WebGL2 is asserted first: an unsupported or fallback context can never pass.
  expect(await page.evaluate(() => window.ceilingHoleHarness.webgl2)).toBe(true);
}
const probe = (page: Page, config: HoleHarnessConfig) =>
  page.evaluate((c) => window.ceilingHoleHarness.run(c), config);
async function shot(page: Page, info: TestInfo, name: string) {
  await info.attach(name, {
    body: await page.locator('canvas').screenshot(),
    contentType: 'image/png',
  });
}

test.describe('recessed ceiling spot, geometry hole in real WebGL', () => {
  for (const size of [0, 1, 2]) {
    test(`size ${size}: straight up shows the lens inside an intact ring, no background through the hole`, async ({
      page,
    }, info) => {
      await openHarness(page);
      const cut = await probe(page, { size, variant: 'can', tilt: 0, azimuth: 0 });
      expect(cut.inside).toBeGreaterThan(300);
      expect(cut.leak, JSON.stringify(cut.classes)).toBe(0);
      expect(near(cut.centre, [0xff, 0xe2, 0x7a]), `centre ${cut.centre}`).toBe(true);
      expect(near(cut.ring, [255, 255, 255]), `ring ${cut.ring}`).toBe(true);
      expect(near(cut.ceiling, GREY_CEILING), `ceiling ${cut.ceiling}`).toBe(true);
      expect(cut.classes.lens ?? 0).toBeGreaterThan(20);
      await shot(page, info, `straight-${size}.png`);
      // Negative control: the same scene with the plane uncut shows the ceiling at the centre.
      const control = await probe(page, { size, variant: 'nohole', tilt: 0, azimuth: 0 });
      expect(near(control.centre, GREY_CEILING), `control centre ${control.centre}`).toBe(true);
      expect(control.classes.lens ?? 0).toBe(0);
    });

    for (const azimuth of [0, 90, 180]) {
      test(`size ${size}: oblique 60 degrees (azimuth ${azimuth}) near a room edge leaks nothing`, async ({
        page,
      }, info) => {
        await openHarness(page);
        const cut = await probe(page, { size, variant: 'can', tilt: 60, azimuth, nearEdge: true });
        expect(cut.inside).toBeGreaterThan(100);
        expect(cut.leak, JSON.stringify(cut.classes)).toBe(0);
        await shot(page, info, `oblique-${size}-${azimuth}.png`);
        // Negative control: without the can the oblique view looks through the hole into the background.
        const noCan = await probe(page, {
          size,
          variant: 'nocan',
          tilt: 60,
          azimuth,
          nearEdge: true,
        });
        expect(noCan.leak, JSON.stringify(noCan.classes)).toBeGreaterThan(20);
      });
    }

    test(`size ${size}: negative control, a can without its top cap fails the straight probe`, async ({
      page,
    }) => {
      await openHarness(page);
      const noCap = await probe(page, { size, variant: 'nocap', tilt: 0, azimuth: 0 });
      expect(noCap.leak, JSON.stringify(noCap.classes)).toBeGreaterThan(20);
    });
  }

  test('no shader or WebGL errors were logged', async ({ page }) => {
    await openHarness(page);
    await probe(page, { size: 1, variant: 'can', tilt: 60, azimuth: 0 });
    expect(await page.evaluate(() => window.ceilingHoleHarness.shaderErrors)).toEqual([]);
  });
});
