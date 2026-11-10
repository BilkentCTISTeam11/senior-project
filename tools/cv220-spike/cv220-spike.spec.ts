// THROWAWAY (CV2-20 S0). Pixel spec for the map-only SpotLight cookie spike. Numbers land in results/<project>.json + PNG thumbs.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

test('S0: map-only SpotLight oval + wash cookies, recompile, sampler budget', async ({ page }, info) => {
  const messages: string[] = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) messages.push(`${m.type()}: ${m.text().slice(0, 240)}`); });
  await page.goto('/index.html');
  await page.waitForFunction(() => (window as any).__ready === true);
  const r: any = await page.evaluate(() => (window as any).__cv220.runAll({ dpr: window.devicePixelRatio }));

  const dir = path.join(__dirname, 'results', info.project.name); fs.mkdirSync(dir, { recursive: true });
  const save = (name: string, d?: string) => d && fs.writeFileSync(path.join(dir, name), Buffer.from(d.split(',')[1], 'base64'));
  r.oval.forEach((o: any) => save(`oval-yaw${o.yawDeg}.png`, o.thumb)); save('oval-mixed.png', r.ovalMixed.thumb);
  r.wash.forEach((w: any) => save(`wash-w${w.wallDist}-yaw${w.yawDeg}.png`, w.thumb));
  const strip = JSON.parse(JSON.stringify(r, (k, v) => (k === 'thumb' ? undefined : v)));
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ ...strip, consoleMessages: messages.slice(0, 40) }, null, 1));

  // 1. oval: ellipse axis ratio 2:1 +- 15 %, long axis follows yaw (0/45/90, plus 135)
  for (const o of r.oval) { expect(o.ok, `oval yaw ${o.yawDeg} fit`).toBe(true); expect(o.ratioErrPct, `ratio yaw ${o.yawDeg}`).toBeLessThanOrEqual(15); expect(o.axisErrDeg, `axis yaw ${o.yawDeg}`).toBeLessThanOrEqual(5); }
  expect(r.ovalMixed.pass, 'oval + plain + white pad in one scene').toBe(true);
  // 2. wash: gradient follows world up with a tilted aim, at 3 world yaws and 2 wall distances (shadow.camera.near = 0.05)
  for (const w of r.wash) { expect(w.maxWeightErr, `wash w=${w.wallDist} yaw=${w.yawDeg}`).toBeLessThanOrEqual(0.08); expect(w.lateralSymmetryPct).toBeLessThanOrEqual(5); }
  // 3. no recompile after the first frame; a padded map swap/yaw/angle/colour never changes the program set
  expect(r.recompile.linkFailuresAfterFirstFrame).toBe(0);
  expect(r.recompile.noRecompileAfterFirstFrame, 'no recompile after first frame').toBe(true);
  expect(r.warmup.pickCompiledNothing, 'picking OVAL after warm-up compiles nothing').toBe(true);
  // 4. budget: K up to 3 (2 spare units on a 16-unit GPU) must link in the heaviest material
  for (const b of r.budget.rows.filter((x: any) => x.K <= 3)) expect(b.ok, `K=${b.K} links: ${b.err}`).toBe(true);
  info.annotations.push({ type: 'gl', description: `${r.env.glRenderer}; maxK that links=${r.verdict.maxKThatLinks}; units=${r.env.limits.maxTextureImageUnits}` });
});
