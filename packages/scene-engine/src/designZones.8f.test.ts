/**
 * LV-8f (8f-1) engine tests: wall zones with `bottom`, lining / niche (`nicheMax`), wall-id keying, NEW_WALL, JOINERY boxes, obstacles in placement
 * and validation, wall zone pricing and the base reduction. Designs without wall zones stay byte-identical (effectiveRoom.test.ts, 8e tests).
 */
import { describe, expect, it } from 'vitest';
import { SceneDocumentSchema, emptyScene, type DesignZone, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { NICHE_BACK_WALL, WALL_BODY, designLayerIssues, nicheMax, snapDesignZones, changedDesignZoneFamilies } from './designZones';
import { designOf, effectiveRoom } from './effectiveRoom';
import { summarizeCost, type PricedProduct } from './cost';
import { floorArea, surfaceReferences, wallArea } from './surfaces';
import { pricedSurface } from './surfaceWaste';
import { WALL_THICKNESS } from './extrude';
import { resolveFloorPlacement } from './floorPlacement';
import { reconcileWallIds } from './wallIds';
import { validateScene, type ProductDims } from './validation';
import { structureCorners } from './structures';
import { dims as runDims, faced, member, rectRoom, run, sceneOf as runSceneOf, templates } from './runs/runs.testkit';

const UUID_A = '00000000-0000-4000-8000-0000000000a1';
const UUID_B = '00000000-0000-4000-8000-0000000000b2';
const UUID_C = '00000000-0000-4000-8000-0000000000c3';

/**
 * 5 x 4 room, ceiling 2.7. Wall 0 (w0) (0,0)->(5,0) with a door (offset 3.5, 0.9 x 2.1); wall 2 (w2) (5,4)->(0,4) with a window (offset 1, 1.2 x 1.2, sill 0.9);
 * a podium (x0 z2.5, 1.5 x 1.5, 0.2 high). Inward normals: w0 +z, w1 -x, w2 -z, w3 +x.
 */
const baseRoom = (over: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_POLYGON',
  originClass: 'C',
  floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
  ceilingHeight: 2.7,
  openings: [
    { id: 'door', type: 'DOOR', wallIndex: 0, offset: 3.5, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' } as RoomDocument['openings'][number],
    { id: 'win', type: 'WINDOW', wallIndex: 2, offset: 1, width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE' } as RoomDocument['openings'][number],
  ],
  capturedObjects: [],
  raisedAreas: [{ id: 'podium', x: 0, z: 2.5, width: 1.5, depth: 1.5, elevation: 0.2 }],
  ceilingAreas: [],
  walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
  ...over,
});
const zones = (list: unknown[]): DesignZone[] => SceneDocumentSchema.parse({ ...emptyScene('room-1'), designZones: list }).designZones as DesignZone[];
const sceneOf = (list: unknown[] = []): SceneDocument => ({ ...emptyScene('room-1'), ...(list.length ? { designZones: zones(list) } : {}) });
const resolved = (list: unknown[], room = baseRoom()) => designOf(effectiveRoom(room, sceneOf(list)));
const codes = (list: unknown[], room = baseRoom()) => resolved(list, room).conflicts.map((c) => c.code);

const wz = (id: string, from: number, to: number, extra: Record<string, unknown> = {}, wallId = 'w1') => ({ id, kind: 'WALL_ZONE', wallId, from, to, ...extra });
const joinery = (id: string, from: number, to: number, extra: Record<string, unknown> = {}, wallId = 'w1') => ({ id, kind: 'JOINERY', wallId, from, to, depth: 0.4, height: 0.5, baseY: 0.3, type: 'tv-unit', ...extra });

describe('schema: WALL_ZONE bottom (A3)', () => {
  it('parses bottom, refuses bottom >= top, keeps the niche parse bound at 0.25 so stored data always parses', () => {
    expect(zones([wz('a', 0, 1, { bottom: 0.5, top: 1.5 })])[0]).toMatchObject({ bottom: 0.5, top: 1.5 });
    expect(zones([wz('a', 0, 1, { bottom: 0.5 })])[0]).toMatchObject({ bottom: 0.5 });
    expect(SceneDocumentSchema.safeParse({ ...emptyScene('r'), designZones: [wz('a', 0, 1, { bottom: 1.5, top: 1.5 })] }).success).toBe(false);
    expect(SceneDocumentSchema.safeParse({ ...emptyScene('r'), designZones: [wz('a', 0, 1, { bottom: -0.1 })] }).success).toBe(false);
    expect(SceneDocumentSchema.safeParse({ ...emptyScene('r'), designZones: [wz('a', 0, 1, { niche: 0.25 })] }).success).toBe(true);
    expect(SceneDocumentSchema.safeParse({ ...emptyScene('r'), designZones: [wz('a', 0, 1, { niche: 0.26 })] }).success).toBe(false);
  });
});

describe('wall zone: bottom, net area, overlap (A1), capability family', () => {
  it('resolves bottom / top / net area; a zone without bottom keeps the shape it always had (no bottom key)', () => {
    const [a] = resolved([wz('a', 0, 2)]).wallZones;
    expect(a).toMatchObject({ zoneId: 'a', wallIndex: 1, from: 0, to: 2, top: 2.7, area: 5.4 });
    expect('bottom' in a!).toBe(false);
    const [b] = resolved([wz('b', 0, 2, { bottom: 0.9, top: 1.5 })]).wallZones;
    expect(b).toMatchObject({ bottom: 0.9, top: 1.5, area: 1.2 });
  });

  it('subtracts the scanned openings the zone covers, using [bottom, top] (an upper band clears the window)', () => {
    // window on w2: along 1..2.2, sill 0.9..2.1. Zone w2 0..2: covers 1..2 x 0.9..2.1 = 1.2 of window.
    expect(resolved([wz('a', 0, 2, {}, 'w2')]).wallZones[0]!.area).toBeCloseTo(5.4 - 1.2, 9);
    // a band 2.1..2.7 is above the window: nothing to subtract
    expect(resolved([wz('a', 0, 2, { bottom: 2.1 }, 'w2')]).wallZones[0]!.area).toBeCloseTo(2 * 0.6, 9);
    // a band 0..0.9 is below the sill
    expect(resolved([wz('a', 0, 2, { top: 0.9 }, 'w2')]).wallZones[0]!.area).toBeCloseTo(2 * 0.9, 9);
  });

  it('a bottom at or above the clamped top is DESIGN_ZONE_GEOMETRY', () => {
    expect(codes([wz('a', 0, 1, { bottom: 3 })])).toEqual(['DESIGN_ZONE_GEOMETRY']);
    expect(codes([wz('a', 0, 1, { bottom: 2.7 })])).toEqual(['DESIGN_ZONE_GEOMETRY']);
  });

  it('overlapping zones of one wall: the earlier wins, DESIGN_ZONE_OVERLAPS_ZONE names the wall; touching edges, stacked bands and other walls are fine', () => {
    expect(resolved([wz('a', 0, 2), wz('b', 1, 3)]).conflicts).toEqual([{ code: 'DESIGN_ZONE_OVERLAPS_ZONE', zoneId: 'b', details: { otherZoneId: 'a', wallId: 'w1' } }]);
    expect(resolved([wz('a', 0, 2), wz('b', 1, 3)]).wallZones.map((z) => z.zoneId)).toEqual(['a']);
    expect(codes([wz('a', 0, 2), wz('b', 2, 3)])).toEqual([]);
    expect(codes([wz('a', 0, 2, { top: 1 }), wz('b', 0, 2, { bottom: 1 })])).toEqual([]);
    expect(codes([wz('a', 0, 2), wz('b', 0, 2, {}, 'w3')])).toEqual([]);
    // a sliver below 1 cm2 (0.01 mm x 2.7 m) is rounding, not an overlap
    expect(codes([wz('a', 0, 1), wz('b', 0.99999, 2)])).toEqual([]);
    expect(codes([wz('a', 0, 1), wz('b', 0.9999, 2)])).toEqual(['DESIGN_ZONE_OVERLAPS_ZONE']);
  });

  it('a wall zone change is a "walls" family change (capability design-walls-v1), also for bottom', () => {
    const before = { designZones: zones([wz('a', 0, 1)]) };
    expect(changedDesignZoneFamilies(before, { designZones: zones([wz('a', 0, 1, { bottom: 0.2 })]) })).toEqual({ zones: false, walls: true, openings: false, wallOpenings: false });
    expect(changedDesignZoneFamilies(before, before)).toEqual({ zones: false, walls: false, openings: false, wallOpenings: false });
  });

  it('1 cm snap covers bottom and top; a snap that would reach top keeps the pair', () => {
    const [snapped] = snapDesignZones(zones([wz('a', 0.123, 1.456, { bottom: 0.504, top: 1.006 })]), baseRoom().floorPolygon)!;
    expect(snapped).toMatchObject({ from: 0.12, to: 1.46, bottom: 0.5, top: 1.01 });
    const [kept] = snapDesignZones(zones([wz('a', 0.123, 1.456, { bottom: 0.501, top: 0.504 })]), baseRoom().floorPolygon)!;
    expect(kept).toMatchObject({ bottom: 0.501, top: 0.504 });
  });
});

describe('niche depth (A6, nicheMax)', () => {
  it('nicheMax is the wall body less the back wall: 0.08 m today, pinned to the shell body', () => {
    expect(WALL_BODY).toBe(WALL_THICKNESS);
    expect(NICHE_BACK_WALL).toBe(0.02);
    expect(nicheMax(baseRoom(), 0)).toBe(0.08);
  });

  it('a niche up to nicheMax is clean; a deeper one is kept (rendered clamped) and reports WALL_ZONE_NICHE_TOO_DEEP: BLOCK new/changed, WARNING stored', () => {
    expect(codes([wz('n', 0, 1, { niche: 0.08 })])).toEqual([]);
    const list = zones([wz('n', 0, 1, { niche: 0.1 })]);
    const eff = designOf(effectiveRoom(baseRoom(), sceneOf([wz('n', 0, 1, { niche: 0.1 })])));
    expect(eff.wallZones[0]).toMatchObject({ niche: 0.1, nicheDepth: 0.08 });
    expect(eff.conflicts).toEqual([{ code: 'WALL_ZONE_NICHE_TOO_DEEP', zoneId: 'n', details: { niche: 0.1, max: 0.08 } }]);
    expect(designLayerIssues(list, eff).map((i) => [i.code, i.severity])).toEqual([['WALL_ZONE_NICHE_TOO_DEEP', 'BLOCK']]);
    expect(designLayerIssues(list, eff, list).map((i) => [i.code, i.severity])).toEqual([['WALL_ZONE_NICHE_TOO_DEEP', 'WARNING']]);
  });

  it('a niche over a scanned door or window is refused (WALL_ZONE_NICHE_OVER_OPENING); a niche beside it is fine', () => {
    expect(resolved([wz('n', 3.5, 4.2, { niche: 0.05 }, 'w0')]).conflicts).toEqual([{ code: 'WALL_ZONE_NICHE_OVER_OPENING', zoneId: 'n', details: { openingId: 'door' } }]);
    expect(codes([wz('n', 0.5, 3.4, { niche: 0.05 }, 'w0')])).toEqual([]);
    // above the door (top of door 2.1): a niche 2.2..2.6 does not touch it
    expect(codes([wz('n', 3.5, 4.2, { niche: 0.05, bottom: 2.2, top: 2.6 }, 'w0')])).toEqual([]);
  });
});

describe('lining (protrusion): structure or obstacle, the room polygon is never narrowed', () => {
  it('a floor-to-ceiling lining is a WALL structure: floor and ceiling area drop by its footprint, the polygon is untouched', () => {
    const room = baseRoom();
    const eff = effectiveRoom(room, sceneOf([wz('l', 0, 2, { protrusion: 0.1 })]));
    expect(eff.floorPolygon).toBe(room.floorPolygon);
    expect(eff.structures!.map((s) => s.id)).toEqual(['dz:l']);
    expect(floorArea(eff)).toBeCloseTo(floorArea(room) - 0.2, 9);
    expect(designOf(eff).obstacles).toEqual([]);
  });

  it('a lining that stops short of the ceiling, or starts above the floor, is an obstacle with its y range and no structure', () => {
    const low = effectiveRoom(baseRoom(), sceneOf([wz('l', 0, 2, { protrusion: 0.1, top: 1.2 })]));
    expect(low.structures).toBeUndefined();
    expect(designOf(low).obstacles).toEqual([expect.objectContaining({ zoneId: 'l', kind: 'lining', baseY: 0, topY: 1.2 })]);
    const raised = effectiveRoom(baseRoom(), sceneOf([wz('r', 0, 2, { protrusion: 0.1, bottom: 0.4 })]));
    expect(raised.structures).toBeUndefined();
    expect(designOf(raised).obstacles).toEqual([expect.objectContaining({ zoneId: 'r', kind: 'lining', baseY: 0.4, topY: 2.7 })]);
    // the lining sits against its wall: w1 runs x = 5, inward normal -x, so it occupies x 4.9..5, z 0..2
    const xs = designOf(low).obstacles[0]!.footprint.map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(4.9, 6);
    expect(Math.max(...xs)).toBeCloseTo(5, 6);
  });

  it('a lining over a scanned opening is refused (existing WALL_ZONE_BLOCKS_OPENING); above the opening it is allowed', () => {
    expect(codes([wz('l', 3.5, 4.2, { protrusion: 0.05 }, 'w0')])).toEqual(['WALL_ZONE_BLOCKS_OPENING']);
    expect(codes([wz('l', 3.5, 4.2, { protrusion: 0.05, bottom: 2.2 }, 'w0')])).toEqual([]);
  });

  it('the walkway rule counts a lining or box that starts lower than 0.5 m (a corridor narrowed below 0.8 m warns), not a high shelf', () => {
    const narrow = rectRoom(4, 1.0, { openings: [{ id: 'd', type: 'DOOR', wallIndex: 3, offset: 0.05, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' } as RoomDocument['openings'][number], { id: 'e', type: 'DOOR', wallIndex: 1, offset: 0.05, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' } as RoomDocument['openings'][number]] });
    const warn = (list: unknown[]) => validateScene(narrow, { ...emptyScene('r'), designZones: zones(list) }, new Map()).issues.some((i) => i.code === 'WALKWAY_CLEARANCE');
    expect(warn([])).toBe(false);
    // two boxes of 0.3 m on both long walls leave 0.4 m
    expect(warn([joinery('a', 0, 4, { baseY: 0, height: 0.9, depth: 0.3 }, 'w0'), joinery('b', 0, 4, { baseY: 0, height: 0.9, depth: 0.3 }, 'w2')])).toBe(true);
    expect(warn([joinery('a', 0, 4, { baseY: 0.6, height: 0.9, depth: 0.3 }, 'w0'), joinery('b', 0, 4, { baseY: 0.6, height: 0.9, depth: 0.3 }, 'w2')])).toBe(false);
  });
});

describe('wall-id keying survives re-indexing (reconcileWallIds)', () => {
  it('a rotated vertex list with the sent wall ids keeps a zone on the SAME physical wall (its wall index moves)', () => {
    const room = baseRoom({ openings: [], raisedAreas: [] });
    const list = [wz('z', 0, 2, { protrusion: 0.1 }, 'w2')];
    const before = designOf(effectiveRoom(room, sceneOf(list)));
    expect(before.wallZones[0]!.wallIndex).toBe(2);
    // rotate the polygon one vertex: edge i of the new ring = old edge i+1
    const polygon: [number, number][] = [[5, 0], [5, 4], [0, 4], [0, 0]];
    const rec = reconcileWallIds(room.floorPolygon, room.walls, polygon, ['w1', 'w2', 'w3', 'w0']);
    expect(rec.minted).toEqual([]);
    const rotated = { ...room, floorPolygon: polygon, walls: rec.walls };
    const after = designOf(effectiveRoom(rotated, sceneOf(list)));
    expect(after.wallZones[0]).toMatchObject({ wallId: 'w2', wallIndex: 1, from: 0, to: 2 });
    expect(after.conflicts).toEqual([]);
    // same physical strip: a lining on w2 (z = 4) sits at z 3.9..4 in both
    const at = (e: ReturnType<typeof effectiveRoom>) => structureCorners(e.structures![0]!).map((p) => p[1]);
    expect(Math.min(...at(effectiveRoom(rotated, sceneOf(list))))).toBeCloseTo(3.9, 6);
  });

  it('a removed wall orphans its zones (stored, WARNING when unchanged); a wall list that no longer matches the polygon keys nothing; a shortened wall drops the span', () => {
    const room = baseRoom({ openings: [], raisedAreas: [] });
    const list = zones([wz('z', 0, 1, {}, 'gone')]);
    expect(designOf(effectiveRoom(room, sceneOf([wz('z', 0, 1, {}, 'gone')]))).conflicts.map((c) => c.code)).toEqual(['DESIGN_ZONE_ORPHAN']);
    const eff = designOf(effectiveRoom(room, { ...emptyScene('r'), designZones: list }));
    expect(designLayerIssues(list, eff, list).map((i) => i.severity)).toEqual(['WARNING']);
    expect(codes([wz('z', 0, 1, {}, 'w0')], baseRoom({ openings: [], raisedAreas: [], walls: [{ id: 'w0' }, { id: 'w1' }] }))).toEqual(['DESIGN_ZONE_ORPHAN']);
    expect(codes([wz('z', 0, 4.8, {}, 'w1')], baseRoom({ openings: [], raisedAreas: [] }))).toEqual(['DESIGN_ZONE_OUTSIDE_ROOM']);
  });
});

describe('NEW_WALL (structure with a finish, synthetic dz: id)', () => {
  const nw = (id: string, x: number, z: number, extra: Record<string, unknown> = {}) => ({ id, kind: 'NEW_WALL', x, z, width: 1.5, depth: 0.1, finish: { key: 'wall/paint-white' }, ...extra });

  it('becomes a structure dz:<id> with its finish; floor and ceiling areas drop', () => {
    const room = baseRoom();
    const eff = effectiveRoom(room, sceneOf([nw('n', 2.5, 2)]));
    expect(eff.structures!.map((s) => s.id)).toEqual(['dz:n']);
    expect(designOf(eff).structureFinishes).toEqual([{ structureId: 'dz:n', material: { key: 'wall/paint-white' } }]);
    expect(floorArea(eff)).toBeCloseTo(floorArea(room) - 0.15, 9);
  });

  it('within 5 cm of a scanned door or window it is NEW_WALL_BLOCKS_OPENING; a hanging wall above a lower opening is fine', () => {
    // door on w0 at x 3.5..4.4; a wall at x 3.9 standing 4 cm off the wall line (z 0.04..1.04) is in front of it
    expect(codes([nw('n', 3.9, 0.54, { width: 1, rotationY: Math.PI / 2 })])).toEqual(['NEW_WALL_BLOCKS_OPENING']);
    expect(codes([nw('n', 2.5, 0.55, { width: 1, rotationY: Math.PI / 2 })])).toEqual([]);
    expect(codes([nw('n', 3.9, 0.54, { width: 1, rotationY: Math.PI / 2, drop: 0.3 })])).toEqual([]);
  });

  it('crossing a scanned column is DESIGN_ZONE_OVERLAPS_FACT with the structure id', () => {
    const room = baseRoom({ structures: [{ id: 'col', kind: 'COLUMN', shape: 'RECT', x: 2.5, z: 2, width: 0.4, depth: 0.4, rotationY: 0 }] });
    expect(resolved([nw('n', 2.5, 2)], room).conflicts).toEqual([{ code: 'DESIGN_ZONE_OVERLAPS_FACT', zoneId: 'n', details: { structureId: 'col' } }]);
  });
});

describe('JOINERY: unpriced box, obstacles, reserved productId', () => {
  it('a box is an obstacle with its y range; on a podium it stands on the podium; it never becomes a structure', () => {
    const flat = effectiveRoom(baseRoom(), sceneOf([joinery('j', 1, 2.5)]));
    expect(flat.structures).toBeUndefined();
    expect(designOf(flat).obstacles).toEqual([expect.objectContaining({ zoneId: 'j', kind: 'joinery', baseY: 0.3, topY: 0.8 })]);
    expect(designOf(flat).joinery[0]).toMatchObject({ baseY: 0.3, topY: 0.8 });
    // w3 runs x = 0 from z 4 to 0; the podium covers z 2.5..4, so from 0..1 (z 4..3) stands on it
    const on = designOf(effectiveRoom(baseRoom(), sceneOf([joinery('j', 0, 1, { baseY: 0 }, 'w3')])));
    expect(on.obstacles[0]).toMatchObject({ baseY: 0.2, topY: 0.7 });
    expect(on.joinery[0]).toMatchObject({ baseY: 0, topY: 0.5 });
  });

  it('two boxes overlapping in footprint AND height: the later is JOINERY_OVERLAPS_JOINERY; side by side or stacked is fine', () => {
    expect(resolved([joinery('a', 0, 2), joinery('b', 1, 3)]).conflicts).toEqual([{ code: 'JOINERY_OVERLAPS_JOINERY', zoneId: 'b', details: { otherZoneId: 'a' } }]);
    expect(codes([joinery('a', 0, 2), joinery('b', 2, 3)])).toEqual([]);
    expect(codes([joinery('a', 0, 2, { baseY: 0, height: 0.5 }), joinery('b', 0, 2, { baseY: 0.5, height: 0.5 })])).toEqual([]);
  });

  it('the reserved productId round-trips and is never priced or listed; a product FINISH is refused', () => {
    const list = zones([joinery('j', 0, 1, { productId: UUID_A })]);
    expect(list[0]).toMatchObject({ productId: UUID_A });
    expect(designLayerIssues(list, designOf(effectiveRoom(baseRoom(), { ...emptyScene('r'), designZones: list })))).toEqual([]);
    const scene = { ...emptyScene('r'), designZones: list };
    expect(surfaceReferences(scene, baseRoom()).some((r) => r.zoneId === 'j')).toBe(false);
    const withFinish = zones([joinery('j', 0, 1, { finish: { key: 'wall/oak', productId: UUID_A } })]);
    expect(designLayerIssues(withFinish, designOf(effectiveRoom(baseRoom(), { ...emptyScene('r'), designZones: withFinish }))).map((i) => i.code)).toEqual(['DESIGN_ZONE_PRODUCT_UNSUPPORTED']);
  });
});

// ───────────── pricing ─────────────

const priced = (id: string, price: number, spec: Parameters<typeof pricedSurface>[0] = { priceUnit: 'M2', wastePct: 0 }): PricedProduct => ({
  productId: id,
  name: id,
  price,
  currency: 'TRY',
  vendor: { id: 'v1', slug: 'v1', companyName: 'Vendor' },
  variants: [],
  surface: pricedSurface(spec, 'fayans'),
});
const catalog = new Map([[UUID_A, priced(UUID_A, 100)], [UUID_B, priced(UUID_B, 50)], [UUID_C, priced(UUID_C, 200, { priceUnit: 'LITRE', coverageM2PerLitre: 10, coats: 2 })]]);
const withBase = (list: unknown[]): SceneDocument => ({ ...sceneOf(list), defaultWall: { key: 'wall/paint', productId: UUID_A } });
const roomNoPodium = () => baseRoom({ raisedAreas: [] });

describe('wall zone pricing and the base reduction (§2.4 wall part)', () => {
  it('a product wall zone is a line of its net area (openings out); the base walls lose exactly that area', () => {
    const room = roomNoPodium();
    const scene = withBase([wz('z', 0, 2, { finish: { key: 'wall/x', productId: UUID_B } }, 'w2')]);
    const lines = summarizeCost(scene, catalog, room).surfaceLines;
    const zone = lines.find((l) => l.productId === UUID_B)!;
    expect(zone).toMatchObject({ target: 'WALL', area: 4.2, quantity: 4.2, total: 210, zoneIds: ['z'], wallIndexes: [2] });
    const base = lines.find((l) => l.productId === UUID_A)!;
    const allWalls = [0, 1, 2, 3].reduce((s, i) => s + wallArea(room, i), 0);
    expect(base.area).toBeCloseTo(allWalls - 4.2, 9);
    // base + zone = the walls' area (identity)
    expect(base.area + zone.area).toBeCloseTo(allWalls, 9);
  });

  it('a zone of the same product merges into the base line (area summed, packs once); a free colour or a finish-less lining/niche', () => {
    const room = roomNoPodium();
    const same = summarizeCost(withBase([wz('z', 0, 2, { finish: { key: 'wall/x', productId: UUID_A } }, 'w2')]), catalog, room).surfaceLines;
    expect(same).toHaveLength(1);
    expect(same[0]).toMatchObject({ zoneIds: ['z'] });
    expect(same[0]!.area).toBeCloseTo([0, 1, 2, 3].reduce((s, i) => s + wallArea(room, i), 0), 9);
    // a free colour takes its area off the base too (as 8e floor zones); a niche or lining WITHOUT a finish keeps the base finish
    const colour = summarizeCost(withBase([wz('z', 0, 2, { finish: { key: 'wall/x', colorHex: '#aabbcc' } }, 'w2')]), catalog, room).surfaceLines;
    expect(colour).toHaveLength(1);
    expect(colour[0]!.area).toBeCloseTo([0, 1, 2, 3].reduce((s, i) => s + wallArea(room, i), 0) - 4.2, 9);
    const noFinish = summarizeCost(withBase([wz('n', 0, 2, { niche: 0.05 }, 'w2'), wz('l', 0, 2, { protrusion: 0.05 }, 'w3')]), catalog, room).surfaceLines;
    expect(noFinish[0]!.area).toBeCloseTo([0, 1, 2, 3].reduce((s, i) => s + wallArea(room, i), 0), 9);
  });

  it('a lining is priced by its wall zone (front face only), never by its synthetic structure; its structure does not double count', () => {
    const room = roomNoPodium();
    const scene = withBase([wz('l', 0, 2, { protrusion: 0.1, finish: { key: 'wall/x', productId: UUID_B } }, 'w1')]);
    const lines = summarizeCost(scene, catalog, room).surfaceLines;
    const line = lines.find((l) => l.productId === UUID_B)!;
    expect(line).toMatchObject({ area: 5.4, zoneIds: ['l'] });
    expect('structureIds' in line).toBe(false);
    expect(effectiveRoom(room, scene).structures!.map((s) => s.id)).toEqual(['dz:l']);
  });

  it('an upper band zone (bottom/top) prices span x band; a wall zone fully covering a wall leaves no empty base line for it', () => {
    const room = roomNoPodium();
    const band = summarizeCost(withBase([wz('z', 0, 4, { bottom: 1, top: 1.5, finish: { key: 'wall/x', productId: UUID_B } }, 'w1')]), catalog, room).surfaceLines;
    expect(band.find((l) => l.productId === UUID_B)!.area).toBeCloseTo(4 * 0.5, 9);
    // only wall 3 carries a base product; the zone covers it entirely: no base line, no empty line
    const scene = { ...sceneOf([wz('z', 0, 4, { finish: { key: 'wall/x', productId: UUID_B } }, 'w3')]), defaultWall: { key: 'wall/plain' }, walls: [{ wallIndex: 3, material: { key: 'wall/paint', productId: UUID_A } }] } as SceneDocument;
    const lines = summarizeCost(scene, catalog, room).surfaceLines;
    expect(lines.map((l) => l.productId)).toEqual([UUID_B]);
  });

  it('a new wall finish is priced at its structure area (both faces) with the zone id; the base walls are untouched', () => {
    const room = roomNoPodium();
    const scene = withBase([{ id: 'n', kind: 'NEW_WALL', x: 2.5, z: 2, width: 1.5, depth: 0.1, finish: { key: 'wall/x', productId: UUID_B } }]);
    const lines = summarizeCost(scene, catalog, room).surfaceLines;
    expect(lines.find((l) => l.productId === UUID_B)).toMatchObject({ area: 2 * 1.5 * 2.7, structureIds: ['dz:n'], zoneIds: ['n'] });
    expect(lines.find((l) => l.productId === UUID_A)!.area).toBeCloseTo([0, 1, 2, 3].reduce((s, i) => s + wallArea(room, i), 0), 9);
  });

  it('an unpublished or missing wall zone product is unpriced as surface:zone:<id>, never throws, and still reduces the base', () => {
    const room = roomNoPodium();
    const cost = summarizeCost(withBase([wz('z', 0, 2, { finish: { key: 'wall/x', productId: UUID_C } }, 'w2')]), new Map([[UUID_A, catalog.get(UUID_A)!]]), room);
    expect(cost.unpriced).toEqual(['surface:zone:z']);
  });

  it('paint on a wall zone uses the litre rule on the zone net area', () => {
    const room = roomNoPodium();
    const lines = summarizeCost(withBase([wz('z', 0, 2, { finish: { key: 'wall/x', productId: UUID_C } }, 'w2')]), catalog, room).surfaceLines;
    // 4.2 m2 x 2 coats / 10 m2 per litre = 0.84 -> 0.9 l
    expect(lines.find((l) => l.productId === UUID_C)).toMatchObject({ area: 4.2, quantity: 0.9 });
  });

  it('designs without a wall zone are unchanged: no wall zone references, no zoneIds', () => {
    const room = roomNoPodium();
    const scene = withBase([]);
    expect(surfaceReferences(scene, room).every((r) => r.zoneId === undefined)).toBe(true);
    expect(summarizeCost(scene, catalog, room).surfaceLines.every((l) => !('zoneIds' in l))).toBe(true);
  });
});

// ───────────── placement ─────────────

describe('resolveFloorPlacement obstacles (BLOCKED_JOINERY)', () => {
  const box = { footprint: [[1, 1], [2, 1], [2, 1.5], [1, 1.5]] as [number, number][], baseY: 0, topY: 0.9 };
  const fp = (cx: number, cz: number) => ({ cx, cz, width: 0.6, depth: 0.6, rotationY: 0 });
  const flat = { floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]] as [number, number][], raisedAreas: [] };

  it('a position inside a box is refused with the input position unchanged; outside, or without obstacles, nothing changes', () => {
    const blocked = resolveFloorPlacement({ room: flat, footprint: fp(1.5, 1.2), obstacles: [box], itemHeight: 0.8 });
    expect(blocked).toMatchObject({ reason: 'BLOCKED_JOINERY', position: [1.5, 1.2], y: 0 });
    expect(resolveFloorPlacement({ room: flat, footprint: fp(1.5, 2.5), obstacles: [box], itemHeight: 0.8 })).toEqual(resolveFloorPlacement({ room: flat, footprint: fp(1.5, 2.5) }));
    expect(resolveFloorPlacement({ room: flat, footprint: fp(1.5, 1.2) }).reason).toBe('FLAT');
    expect(resolveFloorPlacement({ room: flat, footprint: fp(1.5, 1.2), obstacles: [], itemHeight: 0.8 }).reason).toBe('FLAT');
  });

  it('the height range decides: an item below a high box passes, a tall one hits; an unknown height is conservative; a rug (ignoreStructures) is exempt', () => {
    const shelf = { ...box, baseY: 1.2, topY: 2 };
    expect(resolveFloorPlacement({ room: flat, footprint: fp(1.5, 1.2), obstacles: [shelf], itemHeight: 0.8 }).reason).toBe('FLAT');
    expect(resolveFloorPlacement({ room: flat, footprint: fp(1.5, 1.2), obstacles: [shelf], itemHeight: 1.5 }).reason).toBe('BLOCKED_JOINERY');
    expect(resolveFloorPlacement({ room: flat, footprint: fp(1.5, 1.2), obstacles: [shelf], itemHeight: 'unknown' }).reason).toBe('BLOCKED_JOINERY');
    expect(resolveFloorPlacement({ room: flat, footprint: fp(1.5, 1.2), obstacles: [box], itemHeight: 0.8, ignoreStructures: true }).reason).toBe('FLAT');
  });

  it('itemHeight is required with obstacles (throws otherwise); a high box (baseY 1.8) over a low sofa of known height is FLAT', () => {
    const high = { ...box, baseY: 1.8, topY: 2.6 };
    expect(resolveFloorPlacement({ room: flat, footprint: fp(1.5, 1.2), obstacles: [high], itemHeight: 0.85 }).reason).toBe('FLAT');
    expect(resolveFloorPlacement({ room: flat, footprint: fp(1.5, 1.2), obstacles: [high], itemHeight: 'unknown' }).reason).toBe('BLOCKED_JOINERY');
    expect(() => resolveFloorPlacement({ room: flat, footprint: fp(1.5, 1.2), obstacles: [high] } as never)).toThrow(TypeError);
  });

  it('on a level the item y is the level: a box that stands on the podium blocks there, not beside it', () => {
    const room = { ...flat, raisedAreas: [{ id: 'p', x: 0, z: 0, width: 3, depth: 3, elevation: 0.2 }] };
    const onPodium = { ...box, baseY: 0.2, topY: 1.1 };
    expect(resolveFloorPlacement({ room, footprint: fp(1.5, 1.2), obstacles: [onPodium], itemHeight: 0.8 })).toMatchObject({ reason: 'BLOCKED_JOINERY', y: 0.2 });
  });
});

// ───────────── validation ─────────────

describe('validateScene: JOINERY_ITEM_OVERLAP and JOINERY_RUN_OVERLAP', () => {
  const products = new Map<string, ProductDims>([
    ['sofa', { productId: 'sofa', width: 1.8, depth: 0.9, height: 0.85, anchorType: 'FLOOR' }],
    ['rug', { productId: 'rug', width: 1.8, depth: 1.2, height: 0.02, anchorType: 'FLOOR', categorySlug: 'rug' } as ProductDims],
    ['sconce', { productId: 'sconce', width: 0.2, depth: 0.1, height: 0.3, anchorType: 'WALL' }],
  ]);
  const item = (id: string, productId: string, x: number, z: number, y = 0, anchor: PlacedItem['anchor'] = 'FLOOR', extra: Partial<PlacedItem> = {}): PlacedItem => ({
    id, productId, variantId: null, assetVersion: 1, position: { x, y, z }, rotationY: 0, anchor, origin: 'MANUAL', ...extra,
  });
  const issues = (room: RoomDocument, items: PlacedItem[], list: unknown[]) =>
    validateScene(room, { ...emptyScene('r'), items, designZones: zones(list) }, products, { skipWalkway: true }).issues.filter((i) => /^JOINERY/.test(i.code));
  // a TV unit on w0 (z = 0 wall): x 1..3, depth 0.4, y 0.3..0.8, in a plain room
  const room = baseRoom({ openings: [], raisedAreas: [] });
  const tv = [joinery('tv', 1, 3, {}, 'w0')];

  it('a floor item whose footprint and height range reach the box is a BLOCK naming the zone; one beside it is fine', () => {
    expect(issues(room, [item('s', 'sofa', 2, 0.3)], tv)).toEqual([expect.objectContaining({ code: 'JOINERY_ITEM_OVERLAP', severity: 'BLOCK', itemIds: ['s'], details: { zoneId: 'tv' } })]);
    expect(issues(room, [item('s', 'sofa', 2, 2.5)], tv)).toEqual([]);
  });

  it('a wall-hung item above the box top is allowed, one at box height is not; a rug is exempt', () => {
    const wall = (y: number) => item('l', 'sconce', 2, 0.05, y, 'WALL', { wallIndex: 0 });
    expect(issues(room, [wall(1.4)], tv)).toEqual([]);
    expect(issues(room, [wall(0.5)], tv).map((i) => i.code)).toEqual(['JOINERY_ITEM_OVERLAP']);
    expect(issues(room, [item('r', 'rug', 2, 0.3)], tv)).toEqual([]);
  });

  it('a layer-free scene reports nothing and validation is unchanged', () => {
    const plain = validateScene(room, { ...emptyScene('r'), items: [item('s', 'sofa', 2, 0.3)] }, products, { skipWalkway: true });
    expect(plain.issues.filter((i) => /^JOINERY/.test(i.code))).toEqual([]);
  });

  it('a kitchen-run member in a box is JOINERY_RUN_OVERLAP (once, with the run id), not the item code', () => {
    const kitchenRoom = rectRoom(4, 3);
    const scene = faced(kitchenRoom, runSceneOf([member('a', 'r0', 0)], [run('r0', 'w0')]));
    const result = validateScene(kitchenRoom, { ...scene, designZones: zones([joinery('tv', 0, 1, { baseY: 0, height: 0.9, depth: 0.6 }, 'w0')]) }, runDims, { skipWalkway: true, templates: templates() });
    const own = result.issues.filter((i) => /^JOINERY/.test(i.code));
    expect(own).toEqual([expect.objectContaining({ code: 'JOINERY_RUN_OVERLAP', severity: 'BLOCK', itemIds: ['a'], details: { runId: 'r0', zoneId: 'tv' } })]);
    // the same run without the box is clean of both codes
    expect(validateScene(kitchenRoom, scene, runDims, { skipWalkway: true, templates: templates() }).issues.some((i) => /^JOINERY/.test(i.code))).toBe(false);
  });

  it('a partial lining blocks like a box over its own height range', () => {
    const lining = [wz('l', 0, 2, { protrusion: 0.3, top: 1.2 }, 'w0')];
    expect(issues(room, [item('s', 'sofa', 1, 0.15)], lining).map((i) => i.code)).toEqual(['JOINERY_ITEM_OVERLAP']);
    expect(issues(room, [item('l', 'sconce', 1, 0.05, 1.5, 'WALL', { wallIndex: 0 })], lining)).toEqual([]);
  });
});

describe('snap of wall spans and new-wall solids (review fixes)', () => {
  const poly: [number, number][] = [[0, 0], [3.456, 0], [3.456, 4.321], [0, 4.321]];
  const walls = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  it('a whole-wall zone and box on scan-length walls snap to the wall length, not past it, and then resolve', () => {
    const list = zones([wz('z', 0, 3.456, {}, 'a'), joinery('j', 0, 3.456, {}, 'a')]);
    const snapped = snapDesignZones(list, poly, walls)!;
    expect(snapped[0]).toMatchObject({ from: 0, to: 3.456 });
    expect(snapped[1]).toMatchObject({ to: 3.456 });
    const room = baseRoom({ floorPolygon: poly, walls, openings: [], raisedAreas: [] });
    expect(designOf(effectiveRoom(room, { ...emptyScene('r'), designZones: snapped as DesignZone[] })).conflicts).toEqual([]);
    // unclamped (no wall ids) the old behaviour would round to 3.46 and be refused
    expect(snapDesignZones(list, poly)![0]).toMatchObject({ to: 3.46 });
  });
  it('snaps protrusion, niche, joinery sizes to 1 cm and rotation to 0.1 degree; idempotent', () => {
    const list = zones([wz('l', 0, 1, { protrusion: 0.054 }, 'a'), wz('n', 1.5, 2, { niche: 0.0449 }, 'a'), joinery('j', 2.2, 3, { depth: 0.4049, height: 0.5051, baseY: 0.3049 }, 'a'), { id: 'w', kind: 'NEW_WALL', x: 1.001, z: 1, width: 1, depth: 0.1, rotationY: 1.5707963 }]);
    const once = snapDesignZones(list, poly, walls)!;
    expect(once[0]).toMatchObject({ protrusion: 0.05 });
    expect(once[1]).toMatchObject({ niche: 0.04 });
    expect(once[2]).toMatchObject({ depth: 0.4, height: 0.51, baseY: 0.3 });
    expect(once[3]).toMatchObject({ x: 1, rotationY: Math.PI / 2 });
    expect(snapDesignZones(once, poly, walls)).toBe(once);
  });
  it('NEW_WALL_OVERLAPS_SOLID: two overlapping new walls, a new wall across a lining or a box (the earlier wins)', () => {
    const nw = (id: string, x: number, z: number, extra: Record<string, unknown> = {}) => ({ id, kind: 'NEW_WALL', x, z, width: 1.5, depth: 0.1, ...extra });
    expect(resolved([nw('a', 2.5, 2), nw('b', 2.7, 2)]).conflicts).toEqual([{ code: 'NEW_WALL_OVERLAPS_SOLID', zoneId: 'b', details: { otherZoneId: 'a' } }]);
    expect(codes([nw('a', 2.5, 2), nw('b', 2.5, 2.5)])).toEqual([]);
    // lining on w3 (x 0..0.1, z 0..2 from 2 to 4... along 0..2), new wall crossing it
    const room = baseRoom({ raisedAreas: [], openings: [] });
    expect(resolved([wz('l', 0, 2, { protrusion: 0.1 }, 'w3'), nw('c', 0.5, 3.5, { width: 1 })], room).conflicts.map((c) => c.code)).toEqual(['NEW_WALL_OVERLAPS_SOLID']);
    expect(resolved([joinery('j', 1, 2.5, {}, 'w0'), nw('d', 1.7, 0.2, { width: 1 })], room).conflicts.map((c) => c.code)).toEqual(['NEW_WALL_OVERLAPS_SOLID']);
    expect(resolved([nw('d', 1.7, 0.2, { width: 1 }), joinery('j', 1, 2.5, {}, 'w0')], room).conflicts.map((c) => c.code)).toEqual(['NEW_WALL_OVERLAPS_SOLID']);
    const list = zones([nw('a', 2.5, 2), nw('b', 2.7, 2)]);
    const eff = designOf(effectiveRoom(baseRoom(), { ...emptyScene('r'), designZones: list }));
    expect(designLayerIssues(list, eff).map((i) => i.severity)).toEqual(['BLOCK']);
    expect(designLayerIssues(list, eff, list).map((i) => i.severity)).toEqual(['WARNING']);
  });
});
