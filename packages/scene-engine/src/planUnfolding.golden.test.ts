import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { partition, SMALL_ROOMS, unfoldingKitchen, type SmallRoom } from './__fixtures__/unfoldingKitchen';
import { planDrawingToDxf } from './planDxf';
import { planSheet } from './planSheet';
import { planSheetToSvg } from './planSheetSvg';
import { wallUnfolding } from './planUnfolding';
import { unfoldingPages, wallUnfoldings } from './planUnfoldingPages';
import type { UnfoldingWall, WallUnfoldingInput } from './wallUnfolding';

/**
 * PRO-V2-13: both walls of the test kitchen and the small rooms, frozen: SHA-256 of the DXF and of the SVG on A3 at each scale; and several walls in one file. The places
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

/** The DXF, and each page at the scale that is chosen by itself and at 1/20. */
function hashesOfSeveral(input: WallUnfoldingInput, walls: readonly UnfoldingWall[]): Record<string, string> {
  const out: Record<string, string> = { dxf: sha(planDrawingToDxf(wallUnfoldings(input, walls, { name: 'bütün duvarlar' }))) };
  for (const asked of ['auto', 20] as const) {
    const r = unfoldingPages(input, walls, { name: 'bütün duvarlar', paper: 'A3', scale: asked, fields: { project: 'Örnek Ev', client: '', date: '26.12.2026', drawnBy: '', revision: '' } });
    if (!r.ok) out[`A3 ${asked}`] = r.part;
    else r.sheets.forEach((sheet, i) => { out[`A3 ${asked}: 1/${r.scale}, ${i + 1}/${r.sheets.length}`] = sha(planSheetToSvg(sheet)); });
  }
  return out;
}

describe('the unfoldings, frozen', () => {
  it.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('the test kitchen and the small rooms', () => {
    const now = Object.fromEntries([
      ['kitchen wall 1', hashesOf(unfoldingKitchen(), 0)], ['kitchen wall 2', hashesOf(unfoldingKitchen(), 3)],
      ...(Object.keys(SMALL_ROOMS) as SmallRoom[]).map((name) => { const { input, wall } = SMALL_ROOMS[name](); return [name, hashesOf(input, wall)]; }),
      ['several: kitchen', hashesOfSeveral(unfoldingKitchen(), [0, 3])], ['several: a room with a door', hashesOfSeveral(SMALL_ROOMS.door().input, [0, 1, 2, 3])],
      ['several: two faces', hashesOfSeveral(partition(), [{ structureId: 'part', side: 'A' }, { structureId: 'part', side: 'B' }])],
    ]);
    if (process.env.PLAN_GOLDEN_WRITE === '1') writeFileSync(FILE, `${JSON.stringify(now, null, 2)}\n`);
    expect(now).toEqual(JSON.parse(readFileSync(FILE, 'utf8')));
  });
});
