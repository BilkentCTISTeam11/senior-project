import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { HarnessConfig } from './harness/curtainLayersHarness';

/**
 * CV2-21b: screenshots (desktop, Chromium phone, iPhone-class WebKit) of a 2- and a 3-layer window on a wall rod and on a ceiling korniş,
 * the negative controls (no fold compression, no render order), a no-z-fighting pixel check and the frame-time measurement of
 * spec section 4.3. Needs only the harness page (`e2e/harness/curtain-layers-harness.html`): no API, no database.
 */
// Evidence goes to the docs folder only on request (CV221B_EVIDENCE=1), so an ordinary e2e run never rewrites committed screenshots.
const OUT = process.env.CV221B_EVIDENCE
  ? fileURLToPath(new URL('../../../docs/tasks/catalog/assets/cv2-21b', import.meta.url))
  : fileURLToPath(new URL('../test-results/cv2-21b', import.meta.url));
mkdirSync(OUT, { recursive: true });

async function open(page: Page) {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/e2e/harness/curtain-layers-harness.html');
  await page.waitForFunction(() => typeof (window as unknown as { __renderCurtains?: unknown }).__renderCurtains === 'function');
  return errors;
}
const render = (page: Page, cfg: HarnessConfig) => page.evaluate((c) => window.__renderCurtains(c), cfg);
const shot = async (page: Page, name: string, project: string) => {
  const file = `${OUT}/${project}-${name}.png`;
  await page.locator('#c').screenshot({ path: file });
  return file;
};

const CASES: [string, HarnessConfig][] = [
  // `stagger` slides each layer's curtain along its rod (as gathered curtains stand), so every layer shows beside the one in front.
  ['wall-2-layers', { mount: 'WALL', layers: 2, stagger: 0.7 }],
  ['wall-3-layers', { mount: 'WALL', layers: 3, stagger: 0.65 }],
  ['ceiling-2-layers', { mount: 'CEILING', layers: 2, stagger: 0.7 }],
  ['ceiling-3-layers', { mount: 'CEILING', layers: 3, stagger: 0.65 }],
  ['wall-3-layers-closed-side', { mount: 'WALL', layers: 3, view: 'side' }],
  ['ceiling-2-layers-closed-top', { mount: 'CEILING', layers: 2, view: 'top' }],
];

test.describe('layered rail render harness', () => {
  for (const [name, cfg] of CASES) {
    test(`screenshot ${name}`, async ({ page }, info) => {
      const errors = await open(page);
      const out = await render(page, cfg);
      expect(out.items).toBe(cfg.layers);
      expect(out.draw.calls).toBeGreaterThan(0);
      await shot(page, name, info.project.name);
      // No console errors (the harness prints none on a healthy GL context).
      expect(errors.filter((e) => !/favicon/i.test(e))).toEqual([]);
    });
  }

  test('render plan: layer order and one fold scale per rail', async ({ page }) => {
    await open(page);
    const out = await render(page, { mount: 'CEILING', layers: 2 });
    const plans = Object.values(out.plans);
    expect(plans.map((p) => p.layer).sort()).toEqual([0, 1]);
    expect(new Set(plans.map((p) => p.foldScale)).size).toBe(1);
    expect(plans[0]!.foldScale).toBeLessThan(1);
    expect(plans.find((p) => p.layer === 1)!.renderOrder).toBeGreaterThan(plans.find((p) => p.layer === 0)!.renderOrder);
  });

  test('no z-fighting: a field-of-view jitter changes (almost) no pixel with layers, (the coplanar legacy stack is recorded as the control)', async ({ page }, info) => {
    await open(page);
    // Ten frames, the field of view nudged by 0.001 to 0.003 degrees between them (depth rasterisation changes, parallax does not), oblique view
    // so the pleats overlap: the share of pixels that change a lot. A camera translation would also shift the layers against each other.
    const jitter = (cfg: HarnessConfig) => page.evaluate(([c]) => window.__jitter(c as HarnessConfig, 10, 0.001), [cfg] as const);
    const layered = await jitter({ mount: 'CEILING', layers: 2, view: 'side' });
    const coplanar = await jitter({ mount: 'CEILING', layers: 2, view: 'side', coplanar: true });
    writeFileSync(`${OUT}/${info.project.name}-jitter.json`, `${JSON.stringify({ layered, coplanar }, null, 2)}\n`);
    expect(layered.maxChanged).toBeLessThan(0.0005);
    // The coplanar control (the legacy stack on one line, tessellated differently) is recorded, not gated: whether a depth tie flickers depends on
    // the rasteriser (it does on headless Chromium's software one, not on every GPU), so it only shows what the metric can see.
    if (info.project.name === 'mobile-chromium') expect(coplanar.maxChanged).toBeGreaterThan(layered.maxChanged * 3);
    // And the uncompressed control (folds of neighbouring layers interpenetrate) differs from the compressed picture.
    const grab = async (cfg: HarnessConfig) => {
      await render(page, cfg);
      return page.locator('#c').screenshot();
    };
    const compressed = await grab({ mount: 'CEILING', layers: 2, view: 'side' });
    const control = await grab({ mount: 'CEILING', layers: 2, view: 'side', fold: false });
    expect(Buffer.compare(compressed, control)).not.toBe(0);
    await page.locator('#c').screenshot({ path: `${OUT}/${info.project.name}-control-no-fold.png` });
  });

  test('frame time: 3 windows x 3 layers against the same room with 1 layer each, with and without the occlusion skip (spec 4.3)', async ({ page }, info) => {
    test.setTimeout(300_000);
    await open(page);
    // Headless Chromium draws with a software rasteriser (the numbers are CPU time); WebKit uses the machine's GPU. Neither is the
    // reference phone: the acceptance run on the phone is separate. Best of three runs of `FRAMES` frames, a pixel read per frame to sync.
    const FRAMES = info.project.name === 'iphone-webkit' ? 400 : 40;
    const bench = async (cfg: HarnessConfig) => {
      const runs: number[] = [];
      let last = { calls: 0, triangles: 0 };
      for (let i = 0; i < 3; i++) {
        const r = await page.evaluate(([c, n]) => window.__bench(c as HarnessConfig, n as number), [cfg, FRAMES] as const);
        runs.push(r.msPerFrame);
        last = r;
      }
      return { ms: Math.min(...runs), ...last };
    };
    const one = await bench({ mount: 'WALL', layers: 1 });
    const three = await bench({ mount: 'WALL', layers: 3 });
    const skipped = await bench({ mount: 'WALL', layers: 3, skipOccluded: true });
    const record = { project: info.project.name, frames: FRAMES, oneLayer: one, threeLayers: three, threeLayersOcclusionSkip: skipped, ratio: three.ms / one.ms, ratioWithSkip: skipped.ms / one.ms };
    writeFileSync(`${OUT}/${info.project.name}-frame-time.json`, `${JSON.stringify(record, null, 2)}\n`);
    expect(one.ms).toBeGreaterThan(0);
    expect(three.calls).toBeGreaterThan(one.calls);
    // The skip removes the covered back layers: only the front curtains (and the rails) are left to draw.
    expect(skipped.triangles).toBeLessThan(three.triangles / 2);
  });
});
