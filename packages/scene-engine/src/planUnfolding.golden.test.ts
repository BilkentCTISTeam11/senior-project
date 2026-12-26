import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SMALL_ROOMS, unfoldingKitchen, type SmallRoom } from './__fixtures__/unfoldingKitchen';
import { planDrawingToDxf } from './planDxf';
import { planSheet } from './planSheet';
import { planSheetToSvg } from './planSheetSvg';
import { wallUnfolding } from './planUnfolding';
import type { UnfoldingWall, WallUnfoldingInput } from './wallUnfolding';

/**
 * PRO-V2-13: both walls of the test kitchen and the small rooms, frozen: SHA-256 of the DXF and of the SVG on A3 at each scale. The places
 * of the texts come from comparisons whose last bits may differ between CPUs, so the hashes are compared on Linux x64 only, where they were made.
 * After an intended change: `PLAN_GOLDEN_WRITE=1 pnpm --filter @keyif/scene-engine exec vitest run src/planUnfolding.golden.test.ts`
 */
const FILE = fileURLToPath(new URL('./__fixtures__/planUnfolding.golden.json', import.meta.url));
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

function hashesOf(input: WallUnfoldingInput, wall: UnfoldingWall): Record<string, string> {
  const out: Record<string, string> = { dxf: sha(planDrawingToDxf(wallUnfolding(input, wall))), 'dxf without marks': sha(planDrawingToDxf(wallUnfolding(input, wall, { marks: false }))) };
  for (const [scale, annotationScale] of [[20, 0.4], [50, 1], [100, 2]] as const) {
    const drawing = wallUnfolding(input, wall, { sheet: true, annotationScale });
    const r = planSheet(drawing, { paper: 'A3', scale, fields: { project: 'Örnek Ev', client: '', sheetName: drawing.title, date: '25.12.2026', drawnBy: '', revision: '', pageNo: 1, pageCount: 1 } });
    out[`A3 1/${scale}`] = r.ok ? sha(planSheetToSvg(r.sheet)) : r.part;
  }
  return out;
}

describe('the unfoldings, frozen', () => {
  it.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('the test kitchen and the small rooms', () => {
    const now = Object.fromEntries([
      ['kitchen wall 1', hashesOf(unfoldingKitchen(), 0)], ['kitchen wall 2', hashesOf(unfoldingKitchen(), 3)],
      ...(Object.keys(SMALL_ROOMS) as SmallRoom[]).map((name) => { const { input, wall } = SMALL_ROOMS[name](); return [name, hashesOf(input, wall)]; }),
    ]);
    if (process.env.PLAN_GOLDEN_WRITE === '1') writeFileSync(FILE, `${JSON.stringify(now, null, 2)}\n`);
    expect(now).toEqual(JSON.parse(readFileSync(FILE, 'utf8')));
  });
});
