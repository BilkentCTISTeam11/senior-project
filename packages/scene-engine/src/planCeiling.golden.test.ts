import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { ceilingHome } from './__fixtures__/ceilingHome';
import { corpusHomes } from './__fixtures__/homeCorpus';
import type { DollhouseInput } from './homeDollhouse';
import { homeCeilingDrawing, type CeilingPlanRooms } from './planCeiling';
import { hasPlanPolygon } from './planCommon';
import { homePlanDrawing, PLAN_LAYER } from './planDrawing';
import { planDrawingToDxf } from './planDxf';
import { planSheet } from './planSheet';
import { planSheetToSvg } from './planSheetSvg';

/**
 * PRO-V2-11 PR 3: the ceiling plan of the test home, frozen: SHA-256 of the DXF and of the SVG on A3 at 1/50 and on A4 at 1/100, for each
 * level. The places of the labels come from comparisons of distances, whose last bits may differ between CPUs, so the hashes are compared on
 * Linux x64 only, where they were made. After an intended change:
 * `PLAN_GOLDEN_WRITE=1 pnpm --filter @keyif/scene-engine exec vitest run src/planCeiling.golden.test.ts`
 */
const FILE = fileURLToPath(new URL('./__fixtures__/planCeiling.golden.json', import.meta.url));
/** The test home as JSON, for the tests of apps/web, which cannot import the sources of this package. */
const HOME_FILE = fileURLToPath(new URL('./__fixtures__/ceilingHome.json', import.meta.url));
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

function hashes(): Record<string, string> {
  const home = ceilingHome(), out: Record<string, string> = {};
  for (const level of ['zemin', 'kat1']) {
    out[`${level} dxf`] = sha(planDrawingToDxf(homeCeilingDrawing(home.input, home.rooms, level, { homeName: 'Örnek Ev' })));
    for (const [paper, scale] of [['A3', 50], ['A4', 100]] as const) {
      const drawing = homeCeilingDrawing(home.input, home.rooms, level, { homeName: 'Örnek Ev', sheet: true, annotationScale: scale === 50 ? 1 : 2 });
      const r = planSheet(drawing, { paper, scale, fields: { project: 'Örnek Ev', client: '', sheetName: 'Tavan planı', date: '25.12.2026', drawnBy: '', revision: '', pageNo: 1, pageCount: 2 } });
      out[`${level} ${paper} 1/${scale}`] = r.ok ? sha(planSheetToSvg(r.sheet)) : r.part;
    }
  }
  return out;
}

describe('the ceiling plan, frozen', () => {
  it.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('the test home', () => {
    const now = hashes();
    if (process.env.PLAN_GOLDEN_WRITE === '1') writeFileSync(FILE, `${JSON.stringify(now, null, 2)}\n`);
    expect(now).toEqual(JSON.parse(readFileSync(FILE, 'utf8')));
  });

  it('ceilingHome.json is the test home', () => {
    const now = JSON.stringify(ceilingHome());
    if (process.env.PLAN_GOLDEN_WRITE === '1') writeFileSync(HOME_FILE, `${now}\n`);
    expect(JSON.parse(readFileSync(HOME_FILE, 'utf8'))).toEqual(JSON.parse(now));
  });

  /** The answer of the read for a home without designs. */
  const plain = (input: DollhouseInput): CeilingPlanRooms => ({
    format: 'home-plan-rooms@1', products: [],
    rooms: input.spaces.filter((s) => s.placed).map((s) => (hasPlanPolygon(s) ? {
      spaceId: s.id, roomId: s.room.id, designId: null, invalid: null, scene: null, skipped: { unknownProduct: 0, child: 0 },
      document: RoomDocumentSchema.parse({
        schemaVersion: 1, source: 'CONFIGURATOR_POLYGON', originClass: 'C', floorPolygon: s.room.floorPolygon, walls: s.room.floorPolygon.map((_, i) => ({ id: `w${i}` })), ceilingHeight: s.room.ceilingHeight,
        openings: s.room.openings, structures: s.room.structures, structureOpenings: s.room.structureOpenings, raisedAreas: s.room.raisedAreas, ceilingAreas: s.room.ceilingAreas, ceilingFrame: s.room.ceilingFrame,
      }),
    } : { spaceId: s.id, roomId: s.room.id, designId: null, invalid: 'DOCUMENT', scene: null, skipped: { unknownProduct: 0, child: 0 }, document: null })),
  });

  it.each(corpusHomes().map((h) => [h.id, h.input] as const))('%s: every level is drawn over its floor plan, each room with its name and a height', (_name, input) => {
    const broken = input.spaces.find((s) => s.placed && !hasPlanPolygon(s));
    if (broken) {
      expect(() => homeCeilingDrawing(input, plain(input), input.levels[0]!.id)).toThrow(`ceiling plan: ROOM (${broken.room.name})`);
      return;
    }
    for (const level of input.levels) {
      const d = homeCeilingDrawing(input, plain(input), level.id, { sheet: true }), floor = homePlanDrawing(input, level.id);
      expect(d.rooms.map((r) => [r.number, r.polygon])).toEqual(floor.rooms.map((r) => [r.number, r.polygon]));
      const texts = d.entities.filter((e) => e.kind === 'text');
      for (const r of d.rooms) expect(texts.some((t) => t.text === r.name || t.text === `${r.number} ${r.name}`), r.name).toBe(true);
      expect(d.entities.filter((e) => e.layer === PLAN_LAYER.wallHatch)).toEqual(floor.entities.filter((e) => e.layer === PLAN_LAYER.wallHatch));
      const heights = texts.filter((t) => t.text.startsWith('h=')).length + d.notes.filter((n) => n.startsWith('Tavan kotu ')).length;
      expect(heights).toBeGreaterThanOrEqual(d.rooms.filter((r) => input.spaces.find((s) => s.id === r.spaceId)!.kind !== 'OUTDOOR').length);
    }
  });
});
