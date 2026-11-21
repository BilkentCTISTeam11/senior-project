import { describe, expect, it } from 'vitest';
import { SceneDocumentSchema, WALL_NICHE_MAX, WALL_THICKNESS_DEFAULT, WALL_THICKNESS_MAX, WALL_THICKNESS_MIN, emptyScene, type DesignZone, type RoomDocument, type RoomWall, type Vec2 } from '@keyif/scene-schema';
import { WALL_THICKNESS, extrudeRoom } from './extrude';
import { designWallNiches, nicheMax, resolveDesign } from './designZones';
import { designOf, effectiveRoom } from './effectiveRoom';
import { homeDollhouse, type DollhouseInput, type DollhouseSpace } from './homeDollhouse';
import { collapseWall, deleteVertex, reconcileWallIds, splitWall } from './wallIds';
import { WALL_THICKNESS_RANGE, nicheDepthMax, wallShellFallsBack, wallShellOf, wallThicknessOf, wallThicknessesOf } from './wallThickness';

/** LV-8k-1: the readers of the per-wall thickness, nicheMax, wall ids carrying it, and the home views that never read it. */
const RECT: Vec2[] = [[0, 0], [4, 0], [4, 3], [0, 3]];
const withWalls = (walls: RoomWall[] | undefined, floorPolygon: Vec2[] = RECT) => ({ floorPolygon, walls });
const baseRoom = (walls: RoomWall[]): RoomDocument =>
  ({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: RECT, ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], walls }) as RoomDocument;
const four = (thickness: Record<number, unknown> = {}): RoomWall[] => ['a', 'b', 'c', 'd'].map((id, i) => ({ id, ...(i in thickness ? { thickness: thickness[i] } : {}) }) as RoomWall);

describe('constants', () => {
  it('the engine default is the schema default, the range is 10..60 cm', () => {
    expect(WALL_THICKNESS).toBe(WALL_THICKNESS_DEFAULT);
    expect(WALL_THICKNESS_RANGE).toEqual({ min: WALL_THICKNESS_MIN, max: WALL_THICKNESS_MAX });
    expect([WALL_THICKNESS_MIN, WALL_THICKNESS_MAX, WALL_NICHE_MAX]).toEqual([0.1, 0.6, 0.25]);
  });
});

describe('wallThicknessOf / wallThicknessesOf', () => {
  it('reads the stored value of that wall; everything else is 0.10', () => {
    const room = withWalls(four({ 1: 0.25, 3: 0.6 }));
    expect(wallThicknessesOf(room)).toEqual([0.1, 0.25, 0.1, 0.6]);
    expect(wallThicknessOf(room, 1)).toBe(0.25);
    expect(wallThicknessOf(room, 9)).toBe(0.1);
    expect(wallThicknessOf(room, -1)).toBe(0.1);
  });
  it('no walls, or walls of another length: the default for every edge', () => {
    expect(wallThicknessesOf(withWalls(undefined))).toEqual([0.1, 0.1, 0.1, 0.1]);
    expect(wallThicknessesOf(withWalls(four({ 0: 0.3 }).slice(0, 3)))).toEqual([0.1, 0.1, 0.1, 0.1]);
  });
  it('stored garbage never throws and reads as the default (out of range, NaN, a string, a negative, null)', () => {
    const room = withWalls(four({ 0: 0.05, 1: 0.61, 2: 'x', 3: NaN }));
    expect(wallThicknessesOf(room)).toEqual([0.1, 0.1, 0.1, 0.1]);
    expect(wallThicknessesOf(withWalls(four({ 0: -1, 1: null, 2: Infinity, 3: {} })))).toEqual([0.1, 0.1, 0.1, 0.1]);
    expect(wallThicknessesOf({ floorPolygon: RECT, walls: 'x' as never })).toEqual([0.1, 0.1, 0.1, 0.1]);
    expect(wallThicknessesOf(withWalls([null, undefined, 5, {}] as never))).toEqual([0.1, 0.1, 0.1, 0.1]);
  });
  it('the bounds themselves are in range', () => {
    expect(wallThicknessesOf(withWalls(four({ 0: 0.1, 1: 0.6 })))).toEqual([0.1, 0.6, 0.1, 0.1]);
  });
});

describe('nicheMax per wall', () => {
  const room = withWalls(four({ 1: 0.25, 2: 0.6 }));
  it('the wall body less the 2 cm back wall, capped by the schema bound: 8 cm, 23 cm, 25 cm', () => {
    expect(nicheMax(room, 0)).toBe(0.08);
    expect(nicheMax(room, 1)).toBe(0.23);
    expect(nicheMax(room, 2)).toBe(0.25);
    expect(nicheDepthMax(room, 1)).toBe(0.23);
    expect(nicheMax(withWalls(undefined), 1)).toBe(0.08);
  });
});

describe('8f conflicts follow the wall\'s own limit', () => {
  const wz = (id: string, wallId: string, niche: number) => ({ id, kind: 'WALL_ZONE', wallId, from: 0, to: 1, niche });
  const sceneOf = (list: unknown[]) => ({ ...emptyScene('room-1'), designZones: SceneDocumentSchema.parse({ ...emptyScene('room-1'), designZones: list }).designZones as DesignZone[] });
  const resolved = (list: unknown[], room = baseRoom(four({ 1: 0.25 }))) => designOf(effectiveRoom(room, sceneOf(list)));
  it('a 23 cm niche in the 25 cm wall is clean and drawn at 23 cm; 30 cm there reports max 0.23 and is drawn at 0.23', () => {
    expect(resolved([wz('n', 'b', 0.23)]).conflicts).toEqual([]);
    const deep = resolved([wz('n', 'b', 0.25)]);
    expect(deep.conflicts).toEqual([{ code: 'WALL_ZONE_NICHE_TOO_DEEP', zoneId: 'n', details: { niche: 0.25, max: 0.23 } }]);
    expect(deep.wallZones[0]).toMatchObject({ niche: 0.25, nicheDepth: 0.23 });
    expect(designWallNiches(deep)).toEqual([expect.objectContaining({ wallIndex: 1, depth: 0.23 })]);
  });
  it('the same depth in a default wall reports max 0.08; a deep niche stays a stored zone (never dropped)', () => {
    const r = resolved([wz('n', 'a', 0.12)]);
    expect(r.conflicts).toEqual([{ code: 'WALL_ZONE_NICHE_TOO_DEEP', zoneId: 'n', details: { niche: 0.12, max: 0.08 } }]);
    expect(r.wallZones).toHaveLength(1);
  });
  it('lowering the thickness under a stored niche only warns: the room still resolves, the niche is drawn at the new cap', () => {
    const lowered = resolved([wz('n', 'b', 0.2)], baseRoom(four({ 1: 0.15 })));
    expect(lowered.wallZones[0]).toMatchObject({ niche: 0.2, nicheDepth: 0.13 });
    expect(lowered.conflicts.map((c) => c.code)).toEqual(['WALL_ZONE_NICHE_TOO_DEEP']);
  });
  it('resolveDesign sees the room walls (effective room keeps `walls` with their thickness)', () => {
    const { room } = resolveDesign(baseRoom(four({ 1: 0.25 })), []);
    expect(wallThicknessOf(room, 1)).toBe(0.25);
  });
});

describe('thickness is kept by wall id', () => {
  const walls: RoomWall[] = [{ id: 'a' }, { id: 'b', thickness: 0.25 }, { id: 'c' }, { id: 'd', thickness: 0.4 }];
  const mint = (() => { let n = 0; return () => `new${++n}`; })();
  it('with sent ids: a kept id keeps its thickness, a minted one has none', () => {
    const r = reconcileWallIds(RECT, walls, RECT, ['a', 'b', 'zzz', 'd'], mint);
    expect(r.walls).toEqual([{ id: 'a' }, { id: 'b', thickness: 0.25 }, { id: expect.any(String) }, { id: 'd', thickness: 0.4 }]);
    expect(r.walls[2]).not.toHaveProperty('thickness');
    expect(r.retired).toEqual(['c']);
  });
  it('without sent ids and the polygon unchanged (every PATCH without floorPolygon): all values carry over by index', () => {
    const r = reconcileWallIds(RECT, walls, RECT);
    expect(r.walls).toEqual(walls);
    expect(r.minted).toEqual([]);
  });
  it('without sent ids and a corner moved (same vertex count): ids and values carry over by index', () => {
    const moved: Vec2[] = [[0, 0], [4, 0], [5, 3], [0, 3]];
    expect(reconcileWallIds(RECT, walls, moved).walls).toEqual(walls);
  });
  it('without sent ids and a corner added: only the walls whose endpoints did not move keep their value, the rest are minted', () => {
    const added: Vec2[] = [[0, 0], [4, 0], [4, 1.5], [4, 3], [0, 3]];
    const r = reconcileWallIds(RECT, walls, added, undefined, mint);
    expect(r.walls[0]).toEqual({ id: 'a' });
    expect(r.walls[4]).toEqual({ id: 'd', thickness: 0.4 });
    expect(r.walls[1]).not.toHaveProperty('thickness');
    expect(r.walls[2]).not.toHaveProperty('thickness');
    expect(r.retired).toEqual(['b']);
  });
  it('a rename does not touch the document, and a re-sent document keeps the ids (and values) of the room', () => {
    const r = reconcileWallIds(RECT, walls, RECT, ['a', 'b', 'c', 'd']);
    expect(r.walls).toEqual(walls);
  });
  it('splitWall: the half that keeps the original id keeps the value, the new half is the default (no inheritance)', () => {
    const edit = splitWall(RECT, walls, 1, [4, 1.5], () => 'half');
    expect(edit.walls).toEqual([{ id: 'a' }, { id: 'b', thickness: 0.25 }, { id: 'half' }, { id: 'c' }, { id: 'd', thickness: 0.4 }]);
    expect(edit.walls[2]).not.toHaveProperty('thickness');
  });
  it('deleteVertex / collapseWall: the surviving wall keeps its value, a removed wall\'s value goes with it', () => {
    const del = deleteVertex(RECT, walls, 2);
    expect(del.walls).toEqual([{ id: 'a' }, { id: 'b', thickness: 0.25 }, { id: 'd', thickness: 0.4 }]);
    expect(del.retired).toEqual(['c']);
    const col = collapseWall(RECT, walls, 1);
    expect(col.walls.map((w) => w.id)).toEqual(['a', 'c', 'd']);
    expect(col.walls).not.toContainEqual({ id: 'b', thickness: 0.25 });
  });
});

describe('the home views never read the thickness', () => {
  it('the dollhouse output is byte-identical when a thickness is stored on a room wall', () => {
    const space = (walls: RoomWall[] | undefined): DollhouseSpace => ({
      id: 's', levelId: 'L0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
      room: { id: 'r', name: 'r', floorPolygon: RECT, ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false, ...(walls ? { walls } : {}) } as DollhouseSpace['room'],
    });
    const input = (walls?: RoomWall[]): DollhouseInput => ({ levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }], spaces: [space(walls)], connections: [] });
    const plain = JSON.stringify(homeDollhouse(input()));
    expect(JSON.stringify(homeDollhouse(input(four({ 0: 0.4, 2: 0.25 }))))).toBe(plain);
  });
  it('extrudeRoom reads no schema: a stored thickness on the room changes nothing unless the array is passed', () => {
    const doc = baseRoom(four({ 0: 0.4 }));
    expect(JSON.stringify(extrudeRoom(doc))).toBe(JSON.stringify(extrudeRoom(baseRoom(four()))));
    expect(JSON.stringify(extrudeRoom(doc, undefined, { wallThicknesses: wallThicknessesOf(doc) }))).not.toBe(JSON.stringify(extrudeRoom(doc)));
  });
  it('the array is plain data: two reads of the same room are equal', () => {
    const doc = baseRoom(four({ 0: 0.4 }));
    expect(wallThicknessesOf(doc)).toEqual(wallThicknessesOf(doc));
  });
});

describe('wallShellFallsBack (the web notice)', () => {
  const pocket: Vec2[] = [[0, 0], [4, 0], [4, 3], [2.3, 3], [2.3, 2.7], [1.7, 2.7], [1.7, 3], [0, 3]];
  const ids8 = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => ({ id }));
  it('false for default rooms and drawable thick walls, true when the bodies do not make a simple outline', () => {
    expect(wallShellFallsBack(withWalls(undefined))).toBe(false);
    expect(wallShellFallsBack(withWalls(four({ 0: 0.25 })))).toBe(false);
    expect(wallShellFallsBack(withWalls(ids8.map((w, i) => (i === 4 ? { ...w, thickness: 0.6 } : w)), pocket))).toBe(true);
    expect(wallShellFallsBack(withWalls(ids8, pocket))).toBe(false);
  });
  it('wallShellOf is null for the uniform shell, an array of another length, garbage values', () => {
    expect(wallShellOf(RECT, [0.1, 0.1, 0.1, 0.1])).toBeNull();
    expect(wallShellOf(RECT, [0.1, 0.1, 0.1])).toBeNull();
    expect(wallShellOf(RECT, [0.1, NaN, 0.1, 0.1])).toBeNull();
    expect(wallShellOf(RECT, [0.25, 0.1, 0.1, 0.1])).not.toBeNull();
  });
});

describe('uniform-fallback consistency (N1)', () => {
  const pocket: Vec2[] = [[0, 0], [4, 0], [4, 3], [2.3, 3], [2.3, 2.7], [1.7, 2.7], [1.7, 3], [0, 3]];
  const ids8 = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const stuck = (thick: Record<number, number>) => ({ floorPolygon: pocket, walls: ids8.map((id, i) => ({ id, ...(i in thick ? { thickness: thick[i] } : {}) })) });
  it('a room whose thicknesses cannot be drawn gets the default cap on every wall, and nothing throws', () => {
    const room = stuck({ 4: 0.6, 0: 0.3 });
    expect(wallShellFallsBack(room)).toBe(true);
    expect(() => ids8.map((_, i) => nicheMax(room, i))).not.toThrow();
    for (let i = 0; i < 8; i++) expect(nicheMax(room, i)).toBe(0.08);
    // the same walls without the undrawable one keep their own cap
    expect(nicheMax(stuck({ 0: 0.3 }), 0)).toBe(0.25);
    expect(nicheMax(stuck({ 0: 0.3 }), 1)).toBe(0.08);
  });
  it('a stored niche deeper than the fallback cap is only a warning, drawn at the cap', () => {
    const room = { ...baseRoom(four()), floorPolygon: pocket, walls: stuck({ 4: 0.6 }).walls } as RoomDocument;
    const zone = { id: 'n', kind: 'WALL_ZONE', wallId: 'a', from: 0, to: 1, niche: 0.2 };
    const scene = { ...emptyScene('r'), designZones: SceneDocumentSchema.parse({ ...emptyScene('r'), designZones: [zone] }).designZones as DesignZone[] };
    const resolved = designOf(effectiveRoom(room, scene));
    expect(resolved.conflicts).toEqual([{ code: 'WALL_ZONE_NICHE_TOO_DEEP', zoneId: 'n', details: { niche: 0.2, max: 0.08 } }]);
    expect(resolved.wallZones[0]).toMatchObject({ nicheDepth: 0.08 });
  });
});
