// S4.5 Phase D step 2: renders every layout of the study from the dev page `/dev/visual-eval` (port 5216) with Playwright.
// Run: cd apps/web && WEB_DEV_PORT=5216 pnpm exec vite --port 5216 --strictPort &   then   node <tsx cli> e2e/s45-visual-eval-render.ts
// Input: /tmp/renoda-s4-5/visual-eval/scene-data.json (exact candidate scenes) and pairs.json (ids only). Never reads answer-key.json.
// Output: /tmp/renoda-s4-5/visual-eval/pairs/<id>-{L,R}-{persp,top}.png and render-report.json.
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const BASE = process.env.VISUAL_EVAL_BASE ?? 'http://localhost:5216';
const VE = process.env.VISUAL_EVAL_OUT ?? '/tmp/renoda-s4-5/visual-eval';
const catalogue = process.env.VISUAL_EVAL_CATALOGUE === 's51';
if (catalogue && !process.env.VISUAL_EVAL_OUT) throw new Error('Use a new output directory for the catalogue render');
const PAIRS = new URL('../../../docs/tasks/s45-visual-eval/pairs.json', import.meta.url).pathname;
const only = process.env.ONLY?.split(',');

mkdirSync(`${VE}/pairs`, { recursive: true });
const pairs = JSON.parse(readFileSync(PAIRS, 'utf8')).pairs as { id: string; kind: string }[];
const data = readFileSync(`${VE}/scene-data.json`);
const angle = catalogue && process.env.VISUAL_EVAL_GPU === 'metal' ? 'metal' : 'swiftshader';
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', `--use-angle=${angle}`, '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: { width: 960, height: 640 }, deviceScaleFactor: 1, locale: 'en-GB' });
await ctx.route('**/visual-eval-data.json', (r) => r.fulfill({ contentType: 'application/json', body: data }));
const errors: string[] = [];
type Render = { file: string; sha256: string; frames: number; models?: Record<string, string> };
const jobs = pairs.filter((x) => !only || only.includes(x.id)).flatMap((p) =>
  (p.kind === 'single' ? ['L'] : ['L', 'R']).flatMap((side) => (catalogue ? [['persp', 'top']] : [['persp'], ['top']])
    .map((views) => ({ p, side, views }))));
const report: Render[] = [];
const parallel = catalogue ? Math.max(1, Math.min(3, Number(process.env.VISUAL_EVAL_WORKERS) || 1)) : 1;
let nextJob = 0;
try {
  await Promise.all(Array.from({ length: parallel }, async () => {
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    try {
      for (;;) {
        const index = nextJob++;
        const job = jobs[index];
        if (!job) return;
        const { p, side, views } = job;
        await page.goto(`${BASE}/dev/visual-eval?pair=${p.id}&side=${side}&view=${views[0]}${catalogue ? '&models=s51' : ''}`);
        try {
          await page.waitForFunction(() => window.__visualEval?.ready === true || !!window.__visualEval?.error, null, { timeout: 60_000 });
        } catch (error) {
          throw new Error(`Render did not become ready for ${p.id} ${side}: ${JSON.stringify(await page.evaluate(() => window.__visualEval))}`, { cause: error });
        }
        const state = (await page.evaluate(() => window.__visualEval))!;
        if (state.error) throw new Error(`${p.id} ${side}: ${state.error}`);
        const canvas = page.locator('[data-testid="visual-eval"] canvas');
        for (const [viewIndex, view] of views.entries()) {
          if (viewIndex > 0) {
            await page.evaluate((next) => window.dispatchEvent(new CustomEvent('renoda:visual-eval-view', { detail: next })), view);
            await page.waitForFunction((expected) => {
              const visual = window.__visualEval;
              return visual?.camera?.view === expected && visual.frames > visual.camera.frame + 1;
            }, view);
          }
          const file = `${VE}/pairs/${p.id}-${side}-${view}.png`;
          const buf = catalogue
            ? Buffer.from((await canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL('image/png'))).split(',')[1]!, 'base64')
            : await canvas.screenshot({ path: file });
          if (catalogue) writeFileSync(file, buf);
          report[catalogue ? index * 2 + viewIndex : index] = {
            file, sha256: createHash('sha256').update(buf).digest('hex'), frames: state.frames,
            ...(catalogue ? { models: state.models } : {}),
          };
        }
      }
    } finally {
      await page.close();
    }
  }));
  writeFileSync(`${VE}/render-report.json`, JSON.stringify({ renders: report.length, angle, errors: [...new Set(errors)], files: report }, null, 2));
  console.log(JSON.stringify({ renders: report.length, distinctErrors: new Set(errors).size }));
} finally {
  await browser.close();
}
