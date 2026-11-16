import { describe, expect, it } from 'vitest';
import { buildingChecks, closeFootprint, syntheticBuilding, type BuildingLevelInput, type MassingUnit } from '@keyif/scene-engine';
import {
  levelFootprintOf,
  massingBody,
  massingUnitOf,
  MASSING_VIEW_FORBIDDEN_KEYS,
  type LevelRoomRow,
  type UnitSource,
} from './buildings.massing';

const rectPoly = (x0: number, z0: number, x1: number, z1: number): [number, number][] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const room = (over: Partial<LevelRoomRow> = {}): LevelRoomRow => ({
  floorPolygon: rectPoly(0, 0, 4, 3), x: 0, z: 0, rotationY: 0, floor: 0, ceilingHeight: 2.6, kind: 'ROOM', ...over,
});
const LEVELS: BuildingLevelInput[] = [
  { id: 'L0', kind: 'GROUND', sortOrder: 0, elevation: 0 },
  { id: 'L1', kind: 'NORMAL', sortOrder: 1, elevation: 3 },
];
const src = (over: Partial<UnitSource> = {}): UnitSource => ({
  homeId: 'h1', kind: 'FLAT', unitNo: '1', name: 'Daire 1', placement: { bx: 2, bz: 1, bRotationY: 0 }, by: 0,
  mappings: [{ homeLevelId: 'hl0', buildingLevelId: 'L0' }], ...over,
});

describe('levelFootprintOf: the cached per-home-level entry (outline plus heights, R3.2 decision 4)', () => {
  it('carries the closed outline of /footprints and floorY (lower median) and maxCeiling of the indoor rooms', () => {
    const rows = [room({ floor: 0.1, ceilingHeight: 2.5 }), room({ floorPolygon: rectPoly(4.2, 0, 8, 3), floor: 0.3, ceilingHeight: 2.9 }), room({ floorPolygon: rectPoly(9, 0, 12, 3), floor: 0.2, ceilingHeight: 2.6 })];
    const entry = levelFootprintOf(rows);
    expect(entry.heights).toEqual({ floorY: 0.2, maxCeiling: 2.9 });
    const closed = closeFootprint([rectPoly(0, 0, 4, 3), rectPoly(4.2, 0, 8, 3), rectPoly(9, 0, 12, 3)]);
    expect(entry.outline).toEqual(closed.outline);
    expect(entry.fallback).toBe(closed.fallback);
  });
  it('a STAIR_HALL does not set the floor or the ceiling while other rooms exist; alone it does', () => {
    const withHall = levelFootprintOf([room({ floor: 0 }), room({ floorPolygon: rectPoly(5, 0, 7, 3), kind: 'STAIR_HALL', floor: 1.4, ceilingHeight: 5 })]);
    expect(withHall.heights).toEqual({ floorY: 0, maxCeiling: 2.6 });
    expect(levelFootprintOf([room({ kind: 'STAIR_HALL', floor: 1.4, ceilingHeight: 5 })]).heights).toEqual({ floorY: 1.4, maxCeiling: 5 });
  });
  it('no rooms: an empty outline and no heights (the level is skipped, no prism and no warning)', () => {
    expect(levelFootprintOf([])).toEqual({ outline: [], fallback: false, heights: null });
  });
  it('a room with a malformed polygon adds no outline; a non-positive ceiling adds no heights', () => {
    const e = levelFootprintOf([room({ floorPolygon: 'x' }), room({ ceilingHeight: 0 })]);
    expect(e.outline).toHaveLength(1);
    expect(e.heights).toBeNull();
  });
});

describe('massingUnitOf', () => {
  const entry = (over: Partial<Parameters<typeof levelFootprintOf>[0][number]> = {}) => levelFootprintOf([room(over)]);
  it('maps a home level to its building level with the heights of the cached entry', () => {
    const u = massingUnitOf(src(), new Map([['hl0', entry({ floor: 0.05, ceilingHeight: 2.7 })]]), ['hl0']);
    expect(u).toMatchObject({ homeId: 'h1', kind: 'FLAT', unitNo: '1', name: 'Daire 1', by: 0, placement: { bx: 2, bz: 1, bRotationY: 0 }, unmappedHomeLevelIds: [] });
    expect(u.levels).toHaveLength(1);
    expect(u.levels[0]).toMatchObject({ levelId: 'L0', floorY: 0.05, maxCeiling: 2.7 });
    expect(u.levels[0]!.outline.length).toBeGreaterThan(0);
  });
  it('two home levels on one building level (a raised area): one level with the union outline and the combined heights', () => {
    const lower = levelFootprintOf([room({ floor: 0, ceilingHeight: 2.6 })]);
    const raised = levelFootprintOf([room({ floorPolygon: rectPoly(3.5, 0, 8, 3), floor: 0.8, ceilingHeight: 2.6 })]);
    const u = massingUnitOf(src({ mappings: [{ homeLevelId: 'hl0', buildingLevelId: 'L0' }, { homeLevelId: 'hl1', buildingLevelId: 'L0' }] }), new Map([['hl0', lower], ['hl1', raised]]), ['hl0', 'hl1']);
    expect(u.levels).toHaveLength(1);
    expect(u.levels[0]!.floorY).toBe(0);
    expect(u.levels[0]!.floorY + u.levels[0]!.maxCeiling).toBeCloseTo(3.4, 9);
    expect(u.levels[0]!.outline).toHaveLength(1); // the two levels' outlines overlap: one union (levels are unioned, not closed against each other, as in /footprints)
  });
  it('a home level with placed rooms and no mapping is listed as unmapped; a mapped level with no usable entry adds no level', () => {
    const u = massingUnitOf(src(), new Map([['hl0', entry()], ['hl1', entry()]]), ['hl0', 'hl1']);
    expect(u.unmappedHomeLevelIds).toEqual(['hl1']);
    expect(massingUnitOf(src(), new Map([['hl0', levelFootprintOf([])]]), ['hl0']).levels).toEqual([]);
  });
});

describe('massingBody (GET /buildings/:id/massing)', () => {
  const unitOf = (over: Partial<UnitSource> = {}, e = levelFootprintOf([room({ floor: 0.05, ceilingHeight: 2.7 })])) =>
    massingUnitOf(src(over), new Map([['hl0', e]]), ['hl0']);
  const body = (units: MassingUnit[], levels = LEVELS) => massingBody(levels, units, buildingChecks({ levels, units }));

  it('levels carry id, elevation, kind and sortOrder only; units carry home id, kind, number, name, placement and by', () => {
    const view = body([unitOf()]);
    expect(view.levels).toEqual([{ id: 'L0', elevation: 0, kind: 'GROUND', sortOrder: 0 }, { id: 'L1', elevation: 3, kind: 'NORMAL', sortOrder: 1 }]);
    expect(Object.keys(view.units[0]!).sort()).toEqual(['by', 'homeId', 'kind', 'levels', 'name', 'placement', 'unitNo', 'warnings']);
  });
  it('floorY and topY are building-frame heights: by + the home-frame floor, and that plus the largest ceiling', () => {
    const view = body([unitOf({ by: 3 })]);
    const l = view.units[0]!.levels[0]!;
    expect(l.levelId).toBe('L0');
    expect(l.floorY).toBeCloseTo(3.05, 9);
    expect(l.topY).toBeCloseTo(5.75, 9);
    expect(view.units[0]!.by).toBe(3);
  });
  it('the outline is in the HOME frame and coarsened to at most 32 vertices per ring', () => {
    const circle = Array.from({ length: 400 }, (_, i) => [10 * Math.cos((i / 400) * 2 * Math.PI), 10 * Math.sin((i / 400) * 2 * Math.PI)] as [number, number]);
    const view = body([unitOf({}, levelFootprintOf([room({ floorPolygon: circle })]))]);
    const rings = view.units[0]!.levels[0]!.outline.flat();
    expect(rings.length).toBeGreaterThan(0);
    for (const ring of rings) expect(ring.length).toBeLessThanOrEqual(32);
    const xs = view.units[0]!.levels[0]!.outline[0]![0]!.map((p) => p[0]!);
    expect(Math.max(...xs)).toBeCloseTo(10, 0); // home frame: the placement (bx 2) is not applied
  });
  it('lists placed units only; an unplaced unit has no massing', () => {
    const view = body([unitOf(), unitOf({ homeId: 'h2', placement: null })]);
    expect(view.units.map((u) => u.homeId)).toEqual(['h1']);
  });
  it('warnings come from buildingChecks: an ELEVATION_MISMATCH and an OVERLAP appear on the unit', () => {
    const a = unitOf({ by: 0.5 });
    const b = unitOf({ homeId: 'h2', unitNo: '2', placement: { bx: 3, bz: 1, bRotationY: 0 } });
    const view = body([a, b]);
    const codes = (id: string) => view.units.find((u) => u.homeId === id)!.warnings.map((w) => w.code);
    expect(codes('h1')).toEqual(expect.arrayContaining(['ELEVATION_MISMATCH', 'OVERLAP']));
    expect(codes('h2')).toContain('OVERLAP');
  });
  it('never carries a document, deed or bağımsız bölüm key', () => {
    const json = JSON.stringify(body([unitOf()]));
    for (const key of MASSING_VIEW_FORBIDDEN_KEYS) expect(json).not.toContain(`"${key}"`);
    expect([...MASSING_VIEW_FORBIDDEN_KEYS]).toEqual(expect.arrayContaining(['document', 'bbNo', 'deedGrossArea']));
  });
  it('rounds coordinates and heights to a millimetre', () => {
    const view = body([unitOf({ by: 0.1 }, levelFootprintOf([room({ floorPolygon: [[0.00049, 0], [4.123456789, 0.0004], [4.1, 3.987654321], [0, 3]], floor: 0.1 + 0.2, ceilingHeight: 2.6 })]))]);
    const l = view.units[0]!.levels[0]!;
    for (const [x, z] of l.outline.flat().flat()) for (const v of [x!, z!]) expect(Math.round(v * 1000) / 1000).toBe(v);
    expect(l.floorY).toBe(0.4);
    expect(l.topY).toBe(3);
  });
  it('the 50 units x 8 levels worst case (every unit on every level, rings at the 32 cap) stays under the 250 kB gate of R3.7', () => {
    const b = syntheticBuilding(50, 8, 1, { stacked: true, vertices: 32 });
    const json = JSON.stringify(massingBody(b.levels, b.units, buildingChecks(b)));
    expect(json.length).toBeLessThanOrEqual(250_000);
    expect(JSON.stringify(massingBody(syntheticBuilding(50, 8).levels, syntheticBuilding(50, 8).units, { byUnit: {} })).length).toBeLessThan(40_000);
  });
});
