// S4.5 Phase D step 2: renders every layout of the study from the dev page `/dev/visual-eval` (port 5216) with Playwright.
// Run: cd apps/web && WEB_DEV_PORT=5216 pnpm exec vite --port 5216 --strictPort &   then   node <tsx cli> e2e/s45-visual-eval-render.ts
// Input: /tmp/renoda-s4-5/visual-eval/scene-data.json (exact candidate scenes) and pairs.json (ids only). Never reads answer-key.json.
// Output: /tmp/renoda-s4-5/visual-eval/pairs/<id>-{L,R}-{persp,top}.png and render-report.json.
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const BASE = 'http://localhost:5216';
const VE = '/tmp/renoda-s4-5/visual-eval';
const PAIRS = new URL('../../../docs/tasks/s45-visual-eval/pairs.json', import.meta.url).pathname;
const only = process.env.ONLY?.split(',');

mkdirSync(`${VE}/pairs`, { recursive: true });
const pairs = JSON.parse(readFileSync(PAIRS, 'utf8')).pairs as { id: string; kind: string }[];
const data = readFileSync(`${VE}/scene-data.json`);
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: { width: 960, height: 640 }, deviceScaleFactor: 1, locale: 'en-GB' });
await ctx.route('**/visual-eval-data.json', (r) => r.fulfill({ contentType: 'application/json', body: data }));
const page = await ctx.newPage();
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const report: { file: string; sha256: string; frames: number }[] = [];
for (const p of pairs.filter((x) => !only || only.includes(x.id))) {
  for (const side of p.kind === 'single' ? ['L'] : ['L', 'R']) {
    for (const view of ['persp', 'top']) {
      await page.goto(`${BASE}/dev/visual-eval?pair=${p.id}&side=${side}&view=${view}`);
      await page.waitForFunction(() => (window as unknown as { __visualEval?: { ready: boolean; error?: string } }).__visualEval?.ready === true
        || !!(window as unknown as { __visualEval?: { error?: string } }).__visualEval?.error, null, { timeout: 60_000 });
      const st = await page.evaluate(() => (window as unknown as { __visualEval: { frames: number; error?: string } }).__visualEval);
      if (st.error) throw new Error(`${p.id} ${side} ${view}: ${st.error}`);
      const file = `${VE}/pairs/${p.id}-${side}-${view}.png`;
      const buf = await page.locator('[data-testid="visual-eval"] canvas').screenshot({ path: file });
      report.push({ file, sha256: createHash('sha256').update(buf).digest('hex'), frames: st.frames });
    }
  }
}
writeFileSync(`${VE}/render-report.json`, JSON.stringify({ renders: report.length, errors: [...new Set(errors)], files: report }, null, 2));
console.log(JSON.stringify({ renders: report.length, distinctErrors: new Set(errors).size }));
await browser.close();
