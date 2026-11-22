import { describe, expect, it } from 'vitest';
import {
  homeToSpace,
  spaceToHome,
  type CapturedObject,
  type RoomDocument,
  type RoomOpening,
  type RoomStructure,
  type RoomZone,
  type SpaceKind,
  type Vec2,
} from '@keyif/scene-schema';
import { footprintCorners } from './geometry';
import { reconcileWallIds } from './wallIds';
import { homeAreaTable } from './homeAreaTable';
import type { HomePlanInput, HomePlanSpace } from './homePlan';
import { nestedPairs } from './nestedPairs';
import { polygonArea } from './polygon';
import { classifyNesting, MERGE_MAX_FLOOR_VERTICES, MERGE_MAX_OBJECTS, MERGE_MAX_OPENINGS, MERGE_THRESHOLDS, mergeRoomIntoZone, type MergeResult, type MergeSide } from './roomMerge';
import { validateZones, zoneAreas } from './zones';
import evim from './__fixtures__/evimStairHome.json';

// ───────────────────────────── kit ─────────────────────────────
const rect = (x0: number, z0: number, w: number, d: number): Vec2[] => [[x0, z0], [x0 + w, z0], [x0 + w, z0 + d], [x0, z0 + d]];
const POSE0 = { x: 0, z: 0, rotationY: 0, elevation: 0 };

function doc(floorPolygon: Vec2[], over: Partial<RoomDocument> = {}): RoomDocument {
  return {
    schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon, ceilingHeight: 2.6,
    openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], ...over,
  };
}
function side(id: string, document: RoomDocument, over: Partial<MergeSide> = {}): MergeSide {
  return { spaceId: id, roomId: `room-${id}`, name: `Room ${id}`, kind: 'ROOM', roomType: null, pose: { ...POSE0 }, levelElevation: 0, document, hasLiveItemsDesign: false, ...over };
}
const obj = (id: string, x: number, z: number, over: Partial<CapturedObject> = {}): CapturedObject => ({
  id, category: 'sofa', width: 1, depth: 0.6, height: 0.8, position: { x, y: 0.4, z }, rotationY: 0, visible: true, userCorrected: false, ...over,
});
const column = (id: string, x: number, z: number, over: Partial<RoomStructure> = {}): RoomStructure => ({ id, kind: 'COLUMN', shape: 'RECT', x, z, width: 0.4, depth: 0.4, rotationY: 0, ...over });
const door = (id: string, wallIndex: number, offset: number, width = 0.9, over: Partial<RoomOpening> = {}): RoomOpening => ({
  id, wallIndex, type: 'DOOR', width, height: 2.1, sillHeight: 0, offset, swing: 'NONE', ...over,
});
const many = <T,>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as object)) deepFreeze(v);
  }
  return value;
}
function counter(prefix = 'm') {
  let n = 0;
  return () => `${prefix}${++n}`;
}
function ok(r: MergeResult) {
  if (!r.ok) throw new Error(`refused ${r.code} ${JSON.stringify(r.details)}`);
  return r;
}
function refused(r: MergeResult) {
  if (r.ok) throw new Error('expected a refusal');
  return r;
}

const A_FLOOR = rect(0, 0, 6, 5);
const aDoc = (over: Partial<RoomDocument> = {}) => doc(A_FLOOR, {
  walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
  surfaceColors: { floor: '#aabbcc', walls: [{ wallIndex: 1, colorHex: '#112233' }] },
  openings: [door('a-door', 2, 1.5)],
  ...over,
});
/** B is 3 x 2.5 (7.5 m²) inside A (30 m²); pose puts its origin at (x, z) in A's frame. */
const bSide = (x = 1, z = 1, over: Partial<RoomDocument> = {}, sideOver: Partial<MergeSide> = {}) =>
  side('b', doc(rect(0, 0, 3, 2.5), over), { pose: { ...POSE0, x, z }, name: 'Kitchen', roomType: 'KITCHEN', ...sideOver });
const aSide = (over: Partial<RoomDocument> = {}, sideOver: Partial<MergeSide> = {}) => side('a', aDoc(over), { name: 'Living', roomType: 'LIVING', ...sideOver });

// ───────────────────────────── classification ─────────────────────────────
describe('classifyNesting', () => {
  const sq = (x: number, z: number, w: number, d: number) => rect(x, z, w, d);

  it('exposes the provisional thresholds', () => {
    expect(MERGE_THRESHOLDS).toEqual({ nestedShare: 0.85, duplicateRatio: 0.8, maxOutside: 0.5, maxFloorDelta: 0.3, heightWarn: 0.3 });
    expect(MERGE_MAX_OBJECTS).toBe(150);
  });

  it('NESTED: a small room well inside a big one', () => {
    const r = classifyNesting(sq(0, 0, 6, 5), sq(1, 1, 3, 2.5));
    expect(r.kind).toBe('NESTED');
    expect(r.share).toBeCloseTo(1, 9);
    expect(r.ratio).toBeCloseTo(0.25, 9);
    expect(r.outside).toBeCloseTo(0, 9);
  });

  it('is order independent: the smaller polygon is B whichever way round', () => {
    const big = sq(0, 0, 6, 5), small = sq(1, 1, 3, 2.5);
    expect(classifyNesting(small, big)).toEqual({ ...classifyNesting(big, small), smaller: 'a' });
    expect(classifyNesting(big, small).smaller).toBe('b');
  });

  it('NESTED allows a sliver outside (up to 0.5 m2); more than that is PARTIAL even at share >= 0.85', () => {
    const slight = classifyNesting(sq(0, 0, 6, 5), sq(3.15, 1, 3, 2.5)); // 0.15 x 2.5 = 0.375 m2 outside
    expect(slight.kind).toBe('NESTED');
    expect(slight.outside).toBeCloseTo(0.375, 6);
    expect(slight.share).toBeCloseTo(0.95, 6);
    const sticks = classifyNesting(sq(0, 0, 30, 30), sq(25.5, 1, 5, 5)); // 4.5 x 5 of 25 inside: share 0.9, 2.5 m2 out
    expect(sticks.share).toBeCloseTo(0.9, 9);
    expect(sticks.outside).toBeCloseTo(2.5, 9);
    expect(sticks.ratio).toBeLessThan(0.8);
    expect(sticks.kind).toBe('PARTIAL');
    const below = classifyNesting(sq(0, 0, 30, 30), sq(26, 1, 5, 5)); // share 0.8 < 0.85
    expect(below.kind).toBe('PARTIAL');
  });

  it('DUPLICATE: the same room scanned twice (share >= 0.85 and ratio above 0.8)', () => {
    const r = classifyNesting(sq(0, 0, 4, 3), sq(0.1, 0.05, 4, 3));
    expect(r.kind).toBe('DUPLICATE');
    expect(r.ratio).toBeCloseTo(1, 9);
    expect(classifyNesting(sq(0, 0, 4, 3), sq(0.1, 0.1, 3.7, 2.8)).kind).toBe('DUPLICATE'); // ratio 0.86, fully inside
    expect(classifyNesting(sq(0, 0, 4, 3), sq(0.1, 0.1, 3.4, 2.6)).kind).toBe('NESTED'); // ratio 0.74
  });

  it('PARTIAL: a real overlap that is not nested', () => {
    const r = classifyNesting(sq(0, 0, 4, 4), sq(2, 0, 4, 4));
    expect(r.kind).toBe('PARTIAL');
    expect(r.share).toBeCloseTo(0.5, 9);
  });

  it('APART: share at or below 0.30, rooms that only touch, and rooms far away', () => {
    expect(classifyNesting(sq(0, 0, 4, 4), sq(4, 0, 4, 4)).kind).toBe('APART'); // touching along an edge
    expect(classifyNesting(sq(0, 0, 4, 4), sq(4.2, 0, 4, 4)).kind).toBe('APART'); // wall thickness apart
    expect(classifyNesting(sq(0, 0, 4, 4), sq(20, 20, 2, 2))).toMatchObject({ kind: 'APART', share: 0, outside: 4 });
    const r = classifyNesting(sq(0, 0, 4, 4), sq(3.5, 0, 4, 4)); // 0.5 x 4 = 2 of 16 = 0.125
    expect(r.kind).toBe('APART');
    expect(classifyNesting(sq(0, 0, 4, 4), sq(2.8, 0, 4, 4)).share).toBeCloseTo(0.3, 9);
    expect(classifyNesting(sq(0, 0, 4, 4), sq(2.8, 0, 4, 4)).kind).toBe('APART'); // exactly 0.30 is not nested (`isNested` is strict)
    expect(classifyNesting(sq(0, 0, 4, 4), sq(2.7, 0, 4, 4)).kind).toBe('PARTIAL');
  });

  it('degenerate input is APART and never throws', () => {
    expect(classifyNesting([], sq(0, 0, 1, 1)).kind).toBe('APART');
    expect(classifyNesting([[0, 0], [1, 1]], sq(0, 0, 1, 1)).kind).toBe('APART');
  });

  it('the real Evim pair (Corridor / Hall, Stairs) is NESTED: share 0.96, outside 0.177, ratio 0.68', () => {
    const { a, b } = evimSides();
    const home = (s: MergeSide, p: Vec2) => { const h = spaceToHome(s.pose, s.levelElevation, p); return [h.x, h.z] as Vec2; };
    const pa = a.document.floorPolygon.map((p) => home(a, p));
    const pb = b.document.floorPolygon.map((p) => home(b, p));
    const r = classifyNesting(pa, pb);
    expect(r.kind).toBe('NESTED');
    expect(r.share).toBeGreaterThan(0.95);
    expect(r.share).toBeLessThan(0.97);
    expect(r.outside).toBeCloseTo(0.177, 2);
    expect(r.ratio).toBeCloseTo(0.68, 2);
    expect(classifyNesting(pb, pa).kind).toBe('NESTED');
  });
});

// ───────────────────────────── merge: axis aligned ─────────────────────────────
describe('mergeRoomIntoZone, axis-aligned CLIP', () => {
  it('keeps A as it is and makes B one zone', () => {
    const a = aSide();
    const b = bSide(1, 1);
    const r = ok(mergeRoomIntoZone(a, b));
    const d = r.document;
    expect(d.floorPolygon).toEqual(a.document.floorPolygon);
    expect(d.walls).toEqual(a.document.walls);
    expect(d.surfaceColors).toEqual(a.document.surfaceColors);
    expect(d.openings).toEqual(a.document.openings);
    expect(d.ceilingHeight).toBe(2.6);
    expect(d.zones).toHaveLength(1);
    const z = d.zones![0]!;
    expect(z).toMatchObject({ id: 'zm_b', name: 'Kitchen', roomType: 'KITCHEN', source: 'USER' });
    expect(z.split).toBeUndefined();
    expect(polygonArea(z.polygon)).toBeCloseTo(7.5, 6);
    expect(validateZones(d.floorPolygon, d.zones!).ok).toBe(true);
    const areas = zoneAreas(d);
    expect(areas.zones[0]!.area).toBeCloseTo(7.5, 6);
    expect(areas.remainder).toBeCloseTo(22.5, 6);
    expect(r.summary).toMatchObject({
      intoSpaceId: 'a', removedSpaceId: 'b', clippedArea: 0, floorDelta: 0, ceilingWarning: false,
      zone: { id: 'zm_b', name: 'Kitchen' }, moved: { objects: 0, structures: 0, structureOpenings: 0, openings: 0 },
      dropped: { openings: 0, structures: 0, structureOpenings: 0 }, duplicates: 0,
    });
    expect(r.summary.zone!.area).toBeCloseTo(7.5, 6);
    expect(r.summary.zoneSkipped).toBeUndefined();
    expect(r.summary.ceilingChange).toBeUndefined();
  });

  it('zoneName overrides the name (trimmed to 40); an empty override falls back to B', () => {
    expect(ok(mergeRoomIntoZone(aSide(), bSide(), { zoneName: `  ${'x'.repeat(50)}  ` })).document.zones![0]!.name).toBe('x'.repeat(40));
    expect(ok(mergeRoomIntoZone(aSide(), bSide(), { zoneName: '   ' })).document.zones![0]!.name).toBe('Kitchen');
  });

  it('the part of B that sticks out of A is cut (CLIP) and counted', () => {
    const r = ok(mergeRoomIntoZone(aSide(), bSide(3.15, 1)));
    const z = r.document.zones![0]!;
    expect(polygonArea(z.polygon)).toBeCloseTo(2.85 * 2.5, 3);
    expect(r.summary.clippedArea).toBeCloseTo(0.375, 3);
    expect(Math.max(...z.polygon.map((p) => p[0]))).toBeCloseTo(6, 3);
    expect(r.document.floorPolygon).toEqual(A_FLOOR);
  });

  it('keeps A\'s existing zones and removes them from the new zone', () => {
    const own: RoomZone = { id: 'z-own', name: 'Dining', roomType: 'DINING', polygon: rect(0, 0, 2, 2.5), source: 'USER' };
    const r = ok(mergeRoomIntoZone(aSide({ zones: [own] }), bSide(1, 1)));
    expect(r.document.zones!.map((z) => z.id)).toEqual(['z-own', 'zm_b']);
    expect(r.document.zones![0]).toEqual(own);
    expect(polygonArea(r.document.zones![1]!.polygon)).toBeCloseTo(7.5 - 1 * 1.5, 3); // A's zone (x 0..2, z 0..2.5) overlaps B (x 1..4, z 1..3.5) by 1 x 1.5
    expect(validateZones(A_FLOOR, r.document.zones!).ok).toBe(true);
  });

  it('a skipped zone leaves A without a zones key when it had none', () => {
    const tiny = ok(mergeRoomIntoZone(aSide(), side('t', doc(rect(0, 0, 1.2, 1.2)), { pose: { ...POSE0, x: 1, z: 1 } })));
    expect('zones' in tiny.document).toBe(false);
  });

  it('floor delta moves B objects in height; the ceiling is A\'s and warns beyond 0.30 m', () => {
    const b = bSide(1, 1, { ceilingHeight: 4.9, capturedObjects: [obj('o1', 1, 1)] }, { pose: { ...POSE0, x: 1, z: 1, elevation: 0.074 }, levelElevation: 0 });
    const a = aSide({ ceilingHeight: 2.98 }, { pose: { ...POSE0, elevation: -0.074 } });
    const r = ok(mergeRoomIntoZone(a, b));
    expect(r.document.ceilingHeight).toBe(2.98);
    expect(r.summary.ceilingWarning).toBe(true);
    expect(r.summary.ceilingChange).toEqual({ from: 4.9, to: 2.98 });
    expect(r.summary.floorDelta).toBeCloseTo(0.148, 9);
    expect(r.document.capturedObjects[0]!.position.y).toBeCloseTo(0.4 + 0.148, 9);
    const near = ok(mergeRoomIntoZone(aSide({ ceilingHeight: 2.6 }), bSide(1, 1, { ceilingHeight: 2.89 })));
    expect(near.summary.ceilingWarning).toBe(false);
    expect(near.summary.ceilingChange).toBeUndefined();
    expect(ok(mergeRoomIntoZone(aSide({ ceilingHeight: 2.6 }), bSide(1, 1, { ceilingHeight: 2.91 }))).summary.ceilingWarning).toBe(true);
    // a taller A than B warns too, and the merged room keeps A's
    const lower = ok(mergeRoomIntoZone(aSide({ ceilingHeight: 3.4 }), bSide(1, 1, { ceilingHeight: 2.6 })));
    expect(lower.summary.ceilingChange).toEqual({ from: 2.6, to: 3.4 });
  });

  it('does not touch the input documents (deep-frozen) and does not alias their arrays', () => {
    const a = deepFreeze(aSide({ capturedObjects: [obj('a1', 5, 4)], structures: [column('ca', 5.5, 4.5)] }));
    const b = deepFreeze(bSide(1, 1, { capturedObjects: [obj('b1', 1, 1)], structures: [column('cb', 1, 1)], openings: [door('b-d', 0, 0.5)] }));
    const before = JSON.stringify([a, b]);
    const r = ok(mergeRoomIntoZone(a, b, { mint: counter() }));
    expect(JSON.stringify([a, b])).toBe(before);
    expect(r.document.openings).not.toBe(a.document.openings);
    expect(r.document.capturedObjects).not.toBe(a.document.capturedObjects);
    expect(r.document.capturedObjects).toHaveLength(2);
  });

  it('is deterministic (same input, same output; default mint included) and independent of object identity', () => {
    const make = () => [
      aSide({ capturedObjects: [obj('same', 5, 4)], structures: [column('c', 5.5, 4.5)] }),
      bSide(1, 1, { capturedObjects: [obj('same', 1, 1)], structures: [column('c', 1, 1)], openings: [door('b-d', 0, 0.5)] }),
    ] as const;
    const [a1, b1] = make();
    const [a2, b2] = make();
    const r1 = ok(mergeRoomIntoZone(a1, b1));
    const r2 = ok(mergeRoomIntoZone(a2, b2));
    expect(r2.document).toEqual(r1.document);
    expect(r2.summary).toEqual(r1.summary);
    expect([...r2.openingIdMap]).toEqual([...r1.openingIdMap]);
    expect(r1.document.capturedObjects.map((o) => o.id)).toHaveLength(2);
    expect(new Set(r1.document.capturedObjects.map((o) => o.id)).size).toBe(2); // the clash was re-minted
    expect(new Set((r1.document.structures ?? []).map((s) => s.id)).size).toBe(2);
  });
});

// ───────────────────────────── frame transform ─────────────────────────────
describe('mergeRoomIntoZone, rotated pair (the frame transform)', () => {
  const A_POSE = { x: 10, z: -3, rotationY: 0.3, elevation: 0 };
  const delta = 0.4;
  const origin = spaceToHome(A_POSE, 0, [1.5, 1.2]);
  const B_POSE = { x: origin.x, z: origin.z, rotationY: 0.3 + delta, elevation: 0.05 };
  const toA = (b: MergeSide, a: MergeSide, p: Vec2): Vec2 => {
    const h = spaceToHome(b.pose, b.levelElevation, p);
    return homeToSpace(a.pose, [h.x, h.z]);
  };
  const objB = obj('ob', 1.0, 0.8, { rotationY: 0.2, width: 1.2, depth: 0.5, position: { x: 1.0, y: 0.4, z: 0.8 }, colorHex: '#abcdef', visible: false, userCorrected: true });
  const wall: RoomStructure = { id: 'wb', kind: 'WALL', shape: 'RECT', x: 1.5, z: 1.2, width: 2, depth: 0.1, rotationY: 0.25, drop: 0.3 };
  const mk = () => {
    const a = side('a', aDoc({ capturedObjects: [obj('oa', 5.5, 4.5)] }), { pose: A_POSE, name: 'Living' });
    const b = side('b', doc(rect(0, 0, 3, 2.5), {
      capturedObjects: [objB],
      structures: [column('cb', 2.9, 2.4, { rotationY: 0.1 }), wall],
      structureOpenings: [{ id: 'so1', structureId: 'wb', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.4, swing: 'NONE' }],
    }), { pose: B_POSE, name: 'Hall' });
    return { a, b };
  };

  it('the zone outline is B\'s outline expressed through spaceToHome / homeToSpace', () => {
    const { a, b } = mk();
    const r = ok(mergeRoomIntoZone(a, b));
    const expected = b.document.floorPolygon.map((p) => toA(b, a, p));
    const zone = r.document.zones![0]!;
    expect(zone.polygon).toHaveLength(4);
    for (const e of expected) expect(Math.min(...zone.polygon.map((p) => Math.hypot(p[0] - e[0], p[1] - e[1])))).toBeLessThan(0.002);
    expect(polygonArea(zone.polygon)).toBeCloseTo(7.5, 2);
    // independent closed form: origin (1.5, 1.2) plus the local point turned by delta
    const c = Math.cos(delta), s = Math.sin(delta);
    expect(expected[2]![0]).toBeCloseTo(1.5 + 3 * c + 2.5 * s, 9);
    expect(expected[2]![1]).toBeCloseTo(1.2 - 3 * s + 2.5 * c, 9);
    expect(r.summary.floorDelta).toBeCloseTo(0.05, 12);
    expect(r.document.floorPolygon).toEqual(a.document.floorPolygon);
  });

  it('a captured object keeps its place in the home: position, height and rotationY', () => {
    const { a, b } = mk();
    const r = ok(mergeRoomIntoZone(a, b));
    const moved = r.document.capturedObjects.find((o) => o.id === 'ob')!;
    const want = toA(b, a, [1.0, 0.8]);
    expect(moved.position.x).toBeCloseTo(want[0], 9);
    expect(moved.position.z).toBeCloseTo(want[1], 9);
    expect(moved.position.y).toBeCloseTo(0.45, 12);
    expect(moved.rotationY).toBeCloseTo(0.2 + delta, 12);
    expect(moved).toMatchObject({ width: 1.2, depth: 0.5, height: 0.8, colorHex: '#abcdef', visible: false, userCorrected: true, category: 'sofa' });
    // the corners of the box in the home frame are the same through B's pose and through A's
    const cornersHome = (pose: typeof A_POSE, o: CapturedObject) =>
      footprintCorners({ cx: o.position.x, cz: o.position.z, width: o.width, depth: o.depth, rotationY: o.rotationY }).map((p) => {
        const h = spaceToHome(pose, 0, p);
        return [h.x, h.z] as Vec2;
      });
    const viaB = cornersHome(B_POSE, objB);
    const viaA = cornersHome(A_POSE, moved);
    viaB.forEach((p, i) => { expect(p[0]).toBeCloseTo(viaA[i]![0], 9); expect(p[1]).toBeCloseTo(viaA[i]![1], 9); });
    expect(r.document.capturedObjects.find((o) => o.id === 'oa')).toEqual(a.document.capturedObjects[0]);
    expect(r.summary.moved.objects).toBe(1);
  });

  it('structures and structure openings move with the frame (position and rotationY), ids kept', () => {
    const { a, b } = mk();
    const r = ok(mergeRoomIntoZone(a, b));
    const col = r.document.structures!.find((s) => s.id === 'cb')!;
    const w = r.document.structures!.find((s) => s.id === 'wb')!;
    const wantCol = toA(b, a, [2.9, 2.4]);
    expect(col.x).toBeCloseTo(wantCol[0], 9);
    expect(col.z).toBeCloseTo(wantCol[1], 9);
    expect(col.rotationY).toBeCloseTo(0.1 + delta, 12);
    const wantWall = toA(b, a, [1.5, 1.2]);
    expect([w.x, w.z]).toEqual([expect.closeTo(wantWall[0], 9), expect.closeTo(wantWall[1], 9)]);
    expect(w.rotationY).toBeCloseTo(0.25 + delta, 12);
    expect(w.drop).toBe(0.3);
    expect(r.document.structureOpenings).toEqual([{ id: 'so1', structureId: 'wb', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.4, swing: 'NONE' }]);
    expect(r.summary.moved).toMatchObject({ structures: 2, structureOpenings: 1 });
    expect(r.summary.dropped).toMatchObject({ structures: 0, structureOpenings: 0 });
  });

  it('a structure whose centre is outside A\'s floor is dropped with its openings; a clashing id is re-minted and its openings follow', () => {
    const a = aSide({ structures: [column('cb', 5.5, 4.5), column('far', 5.8, 4.8)] });
    const b = bSide(3.15, 1, {
      structures: [column('cb', 0.5, 1), column('out', 2.95, 1, { id: 'out' })],
      structureOpenings: [
        { id: 'so-keep', structureId: 'cb', type: 'DOOR', width: 0.5, height: 2, sillHeight: 0, offset: 0, swing: 'NONE' },
        { id: 'so-out', structureId: 'out', type: 'DOOR', width: 0.5, height: 2, sillHeight: 0, offset: 0, swing: 'NONE' },
      ],
    });
    const r = ok(mergeRoomIntoZone(a, b, { mint: counter('n') }));
    expect(r.summary.dropped).toMatchObject({ structures: 1, structureOpenings: 1 });
    expect(r.summary.moved).toMatchObject({ structures: 1, structureOpenings: 1 });
    const ids = r.document.structures!.map((s) => s.id);
    expect(ids).toEqual(['cb', 'far', 'n1']);
    expect(r.document.structureOpenings).toEqual([expect.objectContaining({ id: 'so-keep', structureId: 'n1' })]);
  });
});

// ───────────────────────────── openings ─────────────────────────────
describe('mergeRoomIntoZone, B\'s wall openings', () => {
  const aOpen = () => aSide({ openings: [door('a1', 0, 1.1)] });

  it('same opening on a shared wall is not moved (mapped to A\'s), others move with new ids, interior and non-fitting ones are dropped', () => {
    const b = bSide(0, 0.1, {
      openings: [
        door('b-same', 0, 1.0), // x 1.0..1.9 against A's 1.1..2.0: overlap 0.8 >= half of 0.9
        door('b-move', 0, 2.2, 0.7, { type: 'WINDOW', sillHeight: 0.9, height: 1.2, swing: 'INWARD_LEFT', captureConfidence: 'high' }),
        door('b-inner', 1, 0.5), // wall 1 is at x = 3, A's wall 1 at x = 6
        door('b-left', 3, 0.5, 0.8), // B wall 3 runs (0,2.6) to (0,0.1) on A's wall 3 ((0,5) to (0,0))
      ],
    });
    const r = ok(mergeRoomIntoZone(aOpen(), b, { mint: counter() }));
    expect([...r.openingIdMap]).toEqual([['b-same', 'a1'], ['b-move', 'm1'], ['b-left', 'm2']]);
    const ids = r.document.openings.map((o) => o.id);
    expect(ids).toEqual(['a1', 'm1', 'm2']);
    const moved = r.document.openings[1]!;
    expect(moved).toMatchObject({ wallIndex: 0, type: 'WINDOW', width: 0.7, height: 1.2, sillHeight: 0.9, swing: 'INWARD_LEFT', captureConfidence: 'high' });
    expect(moved.offset).toBeCloseTo(2.2, 9);
    const left = r.document.openings[2]!;
    expect(left.wallIndex).toBe(3);
    expect(left.offset).toBeCloseTo(2.9, 9); // z 2.1 down to 1.3 is u 2.9 to 3.7 along A's wall 3
    expect(r.summary.moved.openings).toBe(2);
    expect(r.summary.matchedOpenings).toBe(1);
    expect(r.summary.dropped.openings).toBe(1);
  });

  it('an opening that starts before A\'s wall, or collides with an A opening without being the same one, is dropped', () => {
    const b = bSide(-0.15, 0.1, { openings: [door('b-out', 0, 0.0, 0.9), door('b-hit', 0, 0.5, 0.9)] });
    const r = ok(mergeRoomIntoZone(aOpen(), b, { mint: counter() }));
    expect(r.summary.dropped.openings).toBe(2);
    expect(r.summary.moved.openings).toBe(0);
    expect(r.document.openings).toEqual(aOpen().document.openings);
    expect(r.openingIdMap.size).toBe(0);
  });

  it('an A design with items blocks only when an opening has to be moved onto A', () => {
    const withMove = bSide(0, 0.1, { openings: [door('b-move', 0, 2.2, 0.7)] });
    const refusal = refused(mergeRoomIntoZone(aSide({ openings: [] }, { hasLiveItemsDesign: true }), withMove));
    expect(refusal.code).toBe('ROOM_HAS_DESIGN');
    expect(refusal.details).toMatchObject({ roomId: 'room-a', name: 'Living' });
    ok(mergeRoomIntoZone(aSide({ openings: [] }, { hasLiveItemsDesign: true }), bSide(0, 0.1)));
    ok(mergeRoomIntoZone(aSide({ openings: [door('a1', 0, 2.2, 0.7)] }, { hasLiveItemsDesign: true }), withMove)); // matched, nothing moved
  });
});

// ───────────────────────────── objects: caps, duplicates ─────────────────────────────
describe('mergeRoomIntoZone, the wall-opening cap (review 2 A4)', () => {
  /** A has 15 openings spread over its four walls; B (3 x 2.5, at the corner) can bring `n` more onto A's wall 0. */
  const crowdedA = () => aSide({
    openings: [
      ...many(5, (i) => door(`a2-${i}`, 2, 0.1 + i * 1.15, 1)),
      ...many(4, (i) => door(`a1-${i}`, 1, 0.1 + i * 1.2, 1)),
      ...many(4, (i) => door(`a3-${i}`, 3, 0.1 + i * 1.2, 1)),
      door('a0-0', 0, 3.3, 1),
      door('a0-1', 0, 4.6, 1),
    ],
  });
  const bBringing = (n: number) => bSide(0, 0.1, { openings: many(n, (i) => door(`b${i}`, 0, 0.1 + i * 0.5, 0.4)) });

  it('the constant is the API cap of a room\'s openings', () => {
    expect(MERGE_MAX_OPENINGS).toBe(20);
  });
  it('15 + 5 = 20 openings are fine', () => {
    const r = ok(mergeRoomIntoZone(crowdedA(), bBringing(5), { mint: counter() }));
    expect(r.document.openings).toHaveLength(20);
    expect(r.summary.moved.openings).toBe(5);
  });
  it('15 + 6 = 21 openings are refused MERGE_TOO_LARGE with the counts and caps of the openings', () => {
    const r = refused(mergeRoomIntoZone(crowdedA(), bBringing(6), { mint: counter() }));
    expect(r.code).toBe('MERGE_TOO_LARGE');
    expect(r.details).toMatchObject({ openings: 21, maxOpenings: 20 });
    // the existing keys of the refusal are still there
    expect(r.details).toMatchObject({ objects: 0, maxObjects: MERGE_MAX_OBJECTS });
  });
  it('a room that is over the cap already is not refused when nothing moves onto it', () => {
    const over = aSide({ openings: many(22, (i) => door(`o${i}`, i % 4, 0.1 + Math.floor(i / 4) * 0.8, 0.5)) });
    ok(mergeRoomIntoZone(over, bSide(1, 1), { mint: counter() }));
  });
  it('openings of B that are the same opening as one of A\'s, or are dropped, do not count', () => {
    const b = bSide(0, 0.1, { openings: [...many(5, (i) => door(`b${i}`, 0, 0.1 + i * 0.5, 0.4)), door('same', 0, 3.3, 1)] });
    const r = ok(mergeRoomIntoZone(crowdedA(), { ...b }, { mint: counter() }));
    expect(r.document.openings.length).toBeLessThanOrEqual(20);
  });
});

describe('mergeRoomIntoZone, a clockwise floor polygon (review 2)', () => {
  // The wall index of an opening refers to the counter-clockwise ring (`extrudeRoom` and every reader normalise first), so the same room
  // stored the other way round has the same openings under the same wall indexes.
  const aOpenWalls = () => aSide({ openings: [door('a1', 2, 1.5)] });
  const bWithWindow = (cw: boolean, pose: [number, number] = [0, 0.1]) => {
    const ccw = rect(0, 0, 3, 2.5);
    return side('b', doc(cw ? [...ccw].reverse() : ccw, { openings: [door('b-move', 0, 2.2, 0.7, { type: 'WINDOW', sillHeight: 0.9, height: 1.2 })] }), { pose: { ...POSE0, x: pose[0], z: pose[1] }, name: 'Kitchen', roomType: 'KITCHEN' });
  };
  it('B stored clockwise moves its opening onto A\'s wall exactly like B stored counter-clockwise', () => {
    const ccw = ok(mergeRoomIntoZone(aOpenWalls(), bWithWindow(false), { mint: counter() }));
    const cw = ok(mergeRoomIntoZone(aOpenWalls(), bWithWindow(true), { mint: counter() }));
    expect(ccw.summary.moved.openings).toBe(1);
    expect(cw.summary.moved.openings).toBe(1);
    expect(cw.summary.dropped.openings).toBe(0);
    expect(cw.document.openings).toEqual(ccw.document.openings);
  });
  it('A stored clockwise: the moved opening lands on the same wall index as for A counter-clockwise', () => {
    const aCw = () => side('a', doc([...A_FLOOR].reverse(), { walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }], openings: [door('a1', 2, 1.5)] }), { name: 'Living', roomType: 'LIVING' });
    const ccw = ok(mergeRoomIntoZone(aOpenWalls(), bWithWindow(false), { mint: counter() }));
    const cw = ok(mergeRoomIntoZone(aCw(), bWithWindow(false), { mint: counter() }));
    expect(cw.document.openings.map((o) => [o.wallIndex, o.offset])).toEqual(ccw.document.openings.map((o) => [o.wallIndex, o.offset]));
  });
});

describe('mergeRoomIntoZone, caps and duplicates', () => {
  it('150 captured objects are fine, 151 are refused MERGE_TOO_LARGE with the counts', () => {
    const objs = (n: number, p: string) => many(n, (i) => obj(`${p}${i}`, 1 + (i % 10) * 0.2, 1 + Math.floor(i / 10) * 0.1));
    ok(mergeRoomIntoZone(aSide({ capturedObjects: objs(100, 'a') }), bSide(1, 1, { capturedObjects: objs(50, 'b') })));
    const r = refused(mergeRoomIntoZone(aSide({ capturedObjects: objs(100, 'a') }), bSide(1, 1, { capturedObjects: objs(51, 'b') })));
    expect(r.code).toBe('MERGE_TOO_LARGE');
    expect(r.details).toMatchObject({ objects: 151, maxObjects: 150 });
  });

  it('20 structures are fine, 21 are refused; structures that are dropped do not count', () => {
    const cols = (n: number, p: string, x = 0.5) => many(n, (i) => column(`${p}${i}`, x, 0.3 + i * 0.1));
    ok(mergeRoomIntoZone(aSide({ structures: cols(10, 'a', 5.5) }), bSide(1, 1, { structures: cols(10, 'b') })));
    const r = refused(mergeRoomIntoZone(aSide({ structures: cols(10, 'a', 5.5) }), bSide(1, 1, { structures: cols(11, 'b') })));
    expect(r.code).toBe('MERGE_TOO_LARGE');
    expect(r.details).toMatchObject({ structures: 21, maxStructures: 20 });
    // 11 B structures but 2 of them centred outside A (B sticks out): 10 + 9 = 19
    const sticking = bSide(3.15, 1, { structures: [...cols(9, 'b'), column('o1', 2.95, 1), column('o2', 2.95, 1.5)] });
    const fine = ok(mergeRoomIntoZone(aSide({ structures: cols(10, 'a', 5.5) }), sticking));
    expect(fine.summary.dropped.structures).toBe(2);
    expect(fine.document.structures).toHaveLength(19);
  });

  it('counts duplicates (a box in both rooms) but not overlaps inside one room, and keeps them all', () => {
    const a = aSide({ capturedObjects: [obj('a-sofa', 2, 2)] });
    const b = bSide(1, 1, { capturedObjects: [obj('b-sofa', 1, 1), obj('b-sofa2', 1, 1.3)] });
    const r = ok(mergeRoomIntoZone(a, b));
    expect(r.document.capturedObjects).toHaveLength(3);
    expect(r.summary.duplicates).toBe(1);
  });

  it('flags a visible captured stair in the merged objects, for the stair-room rule of the service', () => {
    const r = ok(mergeRoomIntoZone(aSide(), bSide(1, 1, { capturedObjects: [obj('st', 1, 1, { category: 'stairs' })] })));
    expect(r.summary.mergedHasCapturedStair).toBe(true);
    expect(ok(mergeRoomIntoZone(aSide(), bSide())).summary.mergedHasCapturedStair).toBe(false);
  });
});

// ───────────────────────────── zone outcomes ─────────────────────────────
describe('mergeRoomIntoZone, zone that does not validate still merges', () => {
  const tinyB = (w: number, d: number, x = 1, z = 1) => side('t', doc(rect(0, 0, w, d), { capturedObjects: [obj('o', 0.5, 0.5)] }), { pose: { ...POSE0, x, z } });

  it('TOO_SMALL (under 2 m²): no zone, objects still move', () => {
    const r = ok(mergeRoomIntoZone(aSide(), tinyB(1.3, 1.3)));
    expect(r.summary.zone).toBeNull();
    expect(r.summary.zoneSkipped).toBe('TOO_SMALL');
    expect(r.document.zones).toBeUndefined();
    expect(r.document.capturedObjects).toHaveLength(1);
  });

  it('TOO_NARROW (under 1.2 m wide)', () => {
    const r = ok(mergeRoomIntoZone(aSide(), tinyB(1.1, 3)));
    expect(r.summary.zone).toBeNull();
    expect(r.summary.zoneSkipped).toBe('TOO_NARROW');
  });

  it('ZONE_LIMIT (A already has 8 zones): the zones stay as they were', () => {
    const eight: RoomZone[] = many(8, (i) => ({ id: `z${i}`, name: `Z${i}`, roomType: null, polygon: rect((i % 4) * 1.5, Math.floor(i / 4) * 2.5, 1.5, 2.5), source: 'USER' }));
    expect(validateZones(A_FLOOR, eight).ok).toBe(true);
    const r = ok(mergeRoomIntoZone(aSide({ zones: eight }), bSide()));
    expect(r.summary.zone).toBeNull();
    expect(r.summary.zoneSkipped).toBe('ZONE_LIMIT');
    expect(r.document.zones).toEqual(eight);
  });

  it('NOT_ONE_PIECE (A\'s zone splits B in two)', () => {
    const own: RoomZone = { id: 'strip', name: 'Strip', roomType: null, polygon: rect(2.2, 0, 1.2, 5), source: 'USER' };
    const r = ok(mergeRoomIntoZone(aSide({ zones: [own] }), bSide(1, 1)));
    expect(r.summary.zone).toBeNull();
    expect(r.summary.zoneSkipped).toBe('NOT_ONE_PIECE');
    expect(r.document.zones).toEqual([own]);
  });

  it('B\'s own zones are appended only when they still validate: they overlap the new zone, so they survive only when it is skipped', () => {
    const bz: RoomZone = { id: 'bz', name: 'Sub', roomType: 'DINING', polygon: rect(0, 0, 1.4, 2.5), split: { a: [0, 0], b: [1, 0], side: 1 }, source: 'SECTION' };
    const withZone = ok(mergeRoomIntoZone(aSide(), bSide(1, 1, { zones: [bz] })));
    expect(withZone.document.zones!.map((z) => z.id)).toEqual(['zm_b']);
    expect(withZone.summary.bZones).toEqual({ kept: 0, dropped: 1 });
    // A's strip cuts B (x 1..4, z 1..3.5) so that zm_ is two pieces; B's zone (x 1..2.4) lies left of it
    const own: RoomZone = { id: 'strip', name: 'Strip', roomType: null, polygon: rect(2.6, 0, 1.2, 5), source: 'USER' };
    const skipped = ok(mergeRoomIntoZone(aSide({ zones: [own] }), bSide(1, 1, { zones: [bz] })));
    expect(skipped.summary.zoneSkipped).toBe('NOT_ONE_PIECE');
    expect(skipped.document.zones!.map((z) => z.id)).toEqual(['strip', 'bz']);
    expect(skipped.document.zones![1]!.split).toBeUndefined();
    expect(polygonArea(skipped.document.zones![1]!.polygon)).toBeCloseTo(1.4 * 2.5, 3);
    expect(skipped.summary.bZones).toEqual({ kept: 1, dropped: 0 });
  });
});

// ───────────────────────────── refusals ─────────────────────────────
describe('mergeRoomIntoZone, refusals are values', () => {
  it('MERGE_KIND_MISMATCH: OUTDOOR against anything else, but two outdoor rooms merge', () => {
    const outdoor = (s: MergeSide): MergeSide => ({ ...s, kind: 'OUTDOOR' as SpaceKind });
    expect(refused(mergeRoomIntoZone(aSide(), outdoor(bSide()))).code).toBe('MERGE_KIND_MISMATCH');
    expect(refused(mergeRoomIntoZone(outdoor(aSide()), bSide())).code).toBe('MERGE_KIND_MISMATCH');
    ok(mergeRoomIntoZone(outdoor(aSide()), outdoor(bSide())));
  });

  it('P3-2m: a garden is never merged, with anything (even another garden, or a room whose kind is not OUTDOOR)', () => {
    const garden = (s: MergeSide): MergeSide => ({ ...s, kind: 'OUTDOOR' as SpaceKind, roomType: 'GARDEN' });
    const outdoor = (s: MergeSide): MergeSide => ({ ...s, kind: 'OUTDOOR' as SpaceKind });
    for (const r of [
      mergeRoomIntoZone(garden(aSide()), outdoor(bSide())),
      mergeRoomIntoZone(outdoor(aSide()), garden(bSide())),
      mergeRoomIntoZone(garden(aSide()), garden(bSide())),
      mergeRoomIntoZone(aSide(), { ...bSide(), roomType: 'GARDEN' }),
    ]) {
      const f = refused(r);
      expect(f.code).toBe('MERGE_KIND_MISMATCH');
    }
    expect(refused(mergeRoomIntoZone(garden(aSide()), garden(bSide()))).details).toMatchObject({ garden: true });
    // a terrace merges with a terrace, and its zone is not typed TERRACE (that is not a zone label)
    const terrace = (s: MergeSide): MergeSide => ({ ...s, kind: 'OUTDOOR' as SpaceKind, roomType: 'TERRACE' });
    expect(ok(mergeRoomIntoZone(terrace(aSide()), terrace(bSide()))).document.zones?.every((z) => z.roomType !== 'TERRACE')).toBe(true);
  });

  it('MERGE_FLOOR_MISMATCH above 0.30 m (levels and elevations counted), with the delta in details', () => {
    const lift = (e: number) => bSide(1, 1, {}, { pose: { ...POSE0, x: 1, z: 1, elevation: e } });
    expect(ok(mergeRoomIntoZone(aSide(), lift(0.29))).summary.floorDelta).toBeCloseTo(0.29, 12);
    const r = refused(mergeRoomIntoZone(aSide(), lift(0.31)));
    expect(r.code).toBe('MERGE_FLOOR_MISMATCH');
    expect(r.details).toMatchObject({ max: 0.3 });
    expect(r.details.floorDelta).toBeCloseTo(0.31, 12);
    expect(refused(mergeRoomIntoZone(aSide(), lift(-0.31))).code).toBe('MERGE_FLOOR_MISMATCH');
    expect(refused(mergeRoomIntoZone(aSide(), bSide(1, 1, {}, { levelElevation: 3 }))).code).toBe('MERGE_FLOOR_MISMATCH');
  });

  it('MERGE_HAS_AREAS: raised floor areas, ceiling areas or a ceiling frame in B', () => {
    const area = { id: 'r1', x: 0, z: 0, width: 1, depth: 1, elevation: 0.2 };
    expect(refused(mergeRoomIntoZone(aSide(), bSide(1, 1, { raisedAreas: [area] }))).code).toBe('MERGE_HAS_AREAS');
    expect(refused(mergeRoomIntoZone(aSide(), bSide(1, 1, { ceilingAreas: [area] }))).code).toBe('MERGE_HAS_AREAS');
    const r = refused(mergeRoomIntoZone(aSide(), bSide(1, 1, { ceilingFrame: { width: 0.3, elevation: 0.2 } })));
    expect(r.code).toBe('MERGE_HAS_AREAS');
    // A's own areas are not a reason: A is unchanged
    ok(mergeRoomIntoZone(aSide({ raisedAreas: [area], ceilingAreas: [area] }), bSide()));
  });

  it('MERGE_NOT_NESTED: apart, partial, duplicate, and B larger than A, each with share / ratio / outside', () => {
    const apart = refused(mergeRoomIntoZone(aSide(), bSide(10, 10)));
    expect(apart.code).toBe('MERGE_NOT_NESTED');
    expect(apart.details).toMatchObject({ kind: 'APART', share: 0 });
    // a PARTIAL pair is merged by UNION since S4 (see the UNION block); its refusals are `MERGE_NOT_ONE_PIECE` / `MERGE_TOO_LARGE`
    expect(ok(mergeRoomIntoZone(aSide(), bSide(4.5, 1))).summary.mode).toBe('UNION');
    const dup = refused(mergeRoomIntoZone(aSide(), side('d', doc(rect(0, 0, 6, 5)), { pose: { ...POSE0, x: 0.1 } })));
    expect(dup.details).toMatchObject({ kind: 'DUPLICATE' });
    const swapped = refused(mergeRoomIntoZone(bSide(1, 1), aSide()));
    expect(swapped.code).toBe('MERGE_NOT_NESTED');
    expect(swapped.details).toMatchObject({ reason: 'B_LARGER' });
  });

  it('ROOM_HAS_DESIGN: B with items blocks (details name the room), without items does not', () => {
    const r = refused(mergeRoomIntoZone(aSide(), bSide(1, 1, {}, { hasLiveItemsDesign: true })));
    expect(r.code).toBe('ROOM_HAS_DESIGN');
    expect(r.details).toMatchObject({ roomId: 'room-b', name: 'Kitchen' });
    ok(mergeRoomIntoZone(aSide(), bSide(1, 1, {}, { hasLiveItemsDesign: false })));
  });

  it('checks structural reasons before the design, so a pair that can never merge is not asked to clear its design', () => {
    expect(refused(mergeRoomIntoZone(aSide(), bSide(10, 10, {}, { hasLiveItemsDesign: true }))).code).toBe('MERGE_NOT_NESTED');
  });

  it('never throws on odd input (non-finite pose, empty floor)', () => {
    const bad = bSide(1, 1, {}, { pose: { x: Number.NaN, z: 0, rotationY: 0, elevation: 0 } });
    expect(() => mergeRoomIntoZone(aSide(), bad)).not.toThrow();
    expect(mergeRoomIntoZone(aSide(), bad).ok).toBe(false);
    expect(mergeRoomIntoZone(aSide(), side('e', doc([]))).ok).toBe(false);
  });
});

// ───────────────────────────── the real Evim pair ─────────────────────────────
const homeFx = evim as unknown as HomePlanInput;
const CORRIDOR = '01a1920d-d4da-7049-985c-eb1502e2907f';
const STAIRS = '01a1920f-01f1-720c-b3bb-57c5ca524e8a';

function sideOfSpace(s: HomePlanSpace): MergeSide {
  const lvl = homeFx.levels.find((l) => l.id === s.levelId)!;
  const r = s.room;
  return {
    spaceId: s.id, roomId: r.id, name: r.name, kind: s.kind as SpaceKind, roomType: s.roomType as MergeSide['roomType'],
    pose: { x: s.x, z: s.z, rotationY: s.rotationY, elevation: s.elevation }, levelElevation: lvl.elevation, hasLiveItemsDesign: false,
    document: structuredClone(doc(r.floorPolygon.map((p) => [p[0], p[1]] as Vec2), {
      ceilingHeight: r.ceilingHeight!, openings: [...r.openings], structures: [...r.structures], structureOpenings: [...r.structureOpenings],
    })),
  };
}
function evimSides() {
  return {
    a: sideOfSpace(homeFx.spaces.find((s) => s.id === CORRIDOR)!),
    b: sideOfSpace(homeFx.spaces.find((s) => s.id === STAIRS)!),
  };
}

describe('mergeRoomIntoZone, the Evim home (fixtures/evimStairHome.json)', () => {
  it('Stairs becomes one zone of Corridor / Hall: floor and doors untouched, 4.246 m² zone, 2.257 m² remainder, ceiling warning', () => {
    const { a, b } = evimSides();
    deepFreeze(a);
    deepFreeze(b);
    const r = ok(mergeRoomIntoZone(a, b));
    const d = r.document;
    expect(d.floorPolygon).toEqual(a.document.floorPolygon);
    expect(d.openings).toEqual(a.document.openings);
    expect(d.openings).toHaveLength(3);
    expect(d.ceilingHeight).toBeCloseTo(2.983426, 5);
    expect(d.zones).toHaveLength(1);
    expect(validateZones(d.floorPolygon, d.zones!).ok).toBe(true);
    const areas = zoneAreas(d);
    expect(areas.zones[0]!.area).toBeGreaterThan(4.236);
    expect(areas.zones[0]!.area).toBeLessThan(4.256);
    expect(areas.remainder).toBeGreaterThan(2.247);
    expect(areas.remainder).toBeLessThan(2.267);
    expect(r.summary.zone).toMatchObject({ id: `zm_${STAIRS}`, name: 'Stairs' });
    expect(r.summary.zone!.area).toBeCloseTo(4.246, 2);
    expect(r.summary.clippedArea).toBeCloseTo(0.177, 2);
    expect(r.summary.ceilingWarning).toBe(true);
    expect(r.summary.ceilingChange!.from).toBeCloseTo(4.972, 3);
    expect(r.summary.ceilingChange!.to).toBeCloseTo(2.983, 3);
    expect(r.summary.floorDelta).toBeCloseTo(0.074, 3);
    expect(r.summary.moved).toEqual({ objects: 0, structures: 0, structureOpenings: 0, openings: 0 });
  });

  it('the merged home: area table total about 101.89, zone sub-rows 4.25 + 2.25 = 6.50, no overlap note, no nested pair', () => {
    const { a, b } = evimSides();
    const r = ok(mergeRoomIntoZone(a, b));
    const merged: HomePlanInput = {
      levels: homeFx.levels,
      connections: homeFx.connections.map((c) => ({ ...c, spaceAId: c.spaceAId === STAIRS ? CORRIDOR : c.spaceAId, spaceBId: c.spaceBId === STAIRS ? CORRIDOR : c.spaceBId })),
      spaces: homeFx.spaces.filter((s) => s.id !== STAIRS).map((s) => (s.id === CORRIDOR ? { ...s, room: { ...s.room, zones: r.document.zones } } : s)),
    };
    expect(nestedPairs(merged)).toEqual([]);
    const before = homeAreaTable(homeFx);
    const after = homeAreaTable(merged);
    expect(after.total).toBeGreaterThan(101.87);
    expect(after.total).toBeLessThan(101.91);
    const row = after.rows.find((x) => x.spaceId === CORRIDOR)!;
    expect(row.zoneRows!.map((z) => z.area)).toEqual([4.25, 2.25]);
    expect(row.zoneRows!.reduce((s, z) => s + z.area, 0)).toBeCloseTo(6.5, 6);
    expect(row.notes.join(' ')).not.toContain('üst üste');
    // the only overlap left in the home is the unrelated 'Other' room on level 1 (0.24 m²); the 4.52 m² before included Stairs
    expect(before.notes.join(' ')).toContain('(4,52 m² düşüldü)');
    expect(after.notes.join(' ')).toContain('(0,24 m² düşüldü)');
    expect(before.total).toBeGreaterThan(after.total); // the small outside part no longer counts
  });
});

// ───────────────────────────── S4: UNION (partly overlapping rooms) ─────────────────────────────
describe('mergeRoomIntoZone, UNION (P3-4d S4)', () => {
  const near = (p: readonly number[], q: readonly number[]) => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!) < 1e-6;
  const edgeOf = (ring: readonly Vec2[], a: Vec2, b: Vec2) => ring.findIndex((p, i) => near(p, a) && near(ring[(i + 1) % ring.length]!, b));
  /** A: 6 x 5 at home position (2, -1) rotated 0.4; B: 4 x 3 whose origin is A's (4, 3) in the same rotation. */
  const POSE_A = { x: 2, z: -1, rotationY: 0.4, elevation: 0 };
  const aAt = (over: Partial<RoomDocument> = {}, sideOver: Partial<MergeSide> = {}) => side('a', aDoc(over), { name: 'Living', roomType: 'LIVING', pose: POSE_A, ...sideOver });
  function bAt(ax: number, az: number, w: number, d: number, over: Partial<RoomDocument> = {}, sideOver: Partial<MergeSide> = {}): MergeSide {
    const h = spaceToHome(POSE_A, 0, [ax, az]);
    return side('b', doc(rect(0, 0, w, d), over), { name: 'Terrace room', roomType: 'LIVING', pose: { x: h.x, z: h.z, rotationY: POSE_A.rotationY, elevation: 0 }, ...sideOver });
  }
  // The union L: (0,0) (6,0) (6,3) (8,3) (8,6) (4,6) (4,5) (0,5)  [A is 6 x 5, B is 4 x 3 at (4,3): overlap 2 x 2, share 1/3]
  const aFull = () => aAt({
    openings: [door('a-s', 0, 1.5), door('a-e1', 1, 1.0), door('a-e2', 1, 3.5), door('a-n1', 2, 0.5), door('a-n2', 2, 3.0), door('a-w', 3, 1.0)],
    surfaceColors: { floor: '#aabbcc', walls: [{ wallIndex: 0, colorHex: '#000001' }, { wallIndex: 1, colorHex: '#000002' }, { wallIndex: 3, colorHex: '#000003' }] },
  });
  const bFull = () => bAt(4, 3, 4, 3, { openings: [door('b-east', 1, 1.0), door('b-top-out', 0, 2.5), door('b-top-in', 0, 0.2)] });

  it('the floor becomes one simple counter-clockwise ring in A\'s frame; the zone is all of B', () => {
    const r = ok(mergeRoomIntoZone(aFull(), bFull(), { mint: counter() }));
    expect(r.summary.mode).toBe('UNION');
    const ring = r.document.floorPolygon;
    expect(ring).toHaveLength(8);
    expect(polygonArea(ring)).toBeCloseTo(30 + 12 - 4, 6);
    expect(r.summary.newArea).toBeCloseTo(38, 6);
    expect(r.summary.clippedArea).toBe(0);
    for (const c of [[0, 0], [6, 0], [6, 3], [8, 3], [8, 6], [4, 6], [4, 5], [0, 5]] as Vec2[]) expect(ring.some((p) => near(p, c))).toBe(true);
    expect(r.document.zones).toHaveLength(1);
    expect(r.summary.zone).toMatchObject({ id: 'zm_b', name: 'Terrace room' });
    expect(r.summary.zone!.area).toBeCloseTo(12, 3);
    expect(validateZones(ring, r.document.zones!).ok).toBe(true);
    // the zone is B's footprint (4 x 3) in A's frame
    const zp = r.document.zones![0]!.polygon;
    for (const c of [[4, 3], [8, 3], [8, 6], [4, 6]] as Vec2[]) expect(zp.some((p) => near(p, c))).toBe(true);
  });

  it('wall ids: an edge keeps its id only when both ends are unchanged; the others get new ids; walls match the edges one to one', () => {
    const r = ok(mergeRoomIntoZone(aFull(), bFull(), { mint: counter() }));
    const ring = r.document.floorPolygon;
    const walls = r.document.walls!;
    expect(walls).toHaveLength(ring.length);
    expect(walls[edgeOf(ring, [0, 0], [6, 0])]!.id).toBe('w0');
    expect(walls[edgeOf(ring, [0, 5], [0, 0])]!.id).toBe('w3');
    const ids = walls.map((w) => w.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => ['w1', 'w2'].includes(id))).toEqual([]); // both were cut
    expect(r.summary.edgesChanged).toBe(2);
    // retired: the two cut walls, nothing else
    expect(reconcileWallIds(A_FLOOR, aFull().document.walls, ring, ring.map((_, j) => walls[j]!.id)).retired.sort()).toEqual(['w1', 'w2']);
  });

  it('wall colours follow their wall by id; a colour on a changed wall is lost and counted; floor colour stays', () => {
    const r = ok(mergeRoomIntoZone(aFull(), bFull(), { mint: counter() }));
    const ring = r.document.floorPolygon;
    const sc = r.document.surfaceColors!;
    expect(sc.floor).toBe('#aabbcc');
    expect(sc.walls).toEqual([
      { wallIndex: edgeOf(ring, [0, 0], [6, 0]), colorHex: '#000001' },
      { wallIndex: edgeOf(ring, [0, 5], [0, 0]), colorHex: '#000003' },
    ].sort((x, y) => x.wallIndex - y.wallIndex));
    expect(r.summary.coloursLost).toBe(1);
  });

  it('A\'s openings follow their wall; on a cut wall they go to the new edge that still carries their span, else they are dropped and counted', () => {
    const r = ok(mergeRoomIntoZone(aFull(), bFull(), { mint: counter() }));
    const ring = r.document.floorPolygon;
    const byId = new Map(r.document.openings.map((o) => [o.id, o]));
    expect(byId.get('a-s')).toMatchObject({ wallIndex: edgeOf(ring, [0, 0], [6, 0]), offset: 1.5 });
    expect(byId.get('a-w')).toMatchObject({ wallIndex: edgeOf(ring, [0, 5], [0, 0]), offset: 1.0 });
    // east wall (6,0)-(6,5) was cut at z 3: the door at 1.0..1.8 stays on (6,0)-(6,3) at the same offset, the one at 3.5 is inside B now
    expect(byId.get('a-e1')).toMatchObject({ wallIndex: edgeOf(ring, [6, 0], [6, 3]), offset: 1.0 });
    expect(byId.has('a-e2')).toBe(false);
    // north wall runs (6,5)-(0,5); the new edge (4,5)-(0,5) starts 2 m along it: offset 3.0 becomes 1.0; the one at 0.5 is swallowed
    expect(byId.get('a-n2')!.wallIndex).toBe(edgeOf(ring, [4, 5], [0, 5]));
    expect(byId.get('a-n2')!.offset).toBeCloseTo(1.0, 6);
    expect(byId.has('a-n1')).toBe(false);
    expect(r.summary).toMatchObject({ openingsReattached: 2, openingsDropped: 2 });
    // every opening still fits its wall
    for (const o of r.document.openings) {
      const a = ring[o.wallIndex]!;
      const b = ring[(o.wallIndex + 1) % ring.length]!;
      expect(o.offset + o.width).toBeLessThanOrEqual(Math.hypot(b[0] - a[0], b[1] - a[1]) + 1e-6);
    }
  });

  it('B\'s openings on edges that become exterior move onto the new edge with a new id; interior ones are dropped (counted as B\'s)', () => {
    const r = ok(mergeRoomIntoZone(aFull(), bFull(), { mint: counter('n') }));
    const ring = r.document.floorPolygon;
    const moved = r.document.openings.filter((o) => o.id.startsWith('n'));
    expect(moved).toHaveLength(2);
    expect(r.summary.moved.openings).toBe(2);
    expect(r.summary.dropped.openings).toBe(1);
    // B's east wall (x = 8, z 3..6) at 1.0, and B's top wall (z = 3) outside A at x 6.5..: (6,3)-(8,3) at offset 0.5
    const east = moved.find((o) => o.wallIndex === edgeOf(ring, [8, 3], [8, 6]))!;
    expect(east.offset).toBeCloseTo(1.0, 6);
    const top = moved.find((o) => o.wallIndex === edgeOf(ring, [6, 3], [8, 3]))!;
    expect(top.offset).toBeCloseTo(0.5, 6);
    expect([...r.openingIdMap.keys()].sort()).toEqual(['b-east', 'b-top-out']);
    // ids are unique across the room
    const all = r.document.openings.map((o) => o.id);
    expect(new Set(all).size).toBe(all.length);
  });

  it('A\'s walls that stay do not shift: A\'s own openings matched to B\'s on a shared line are not duplicated', () => {
    // B's bottom-edge door lies on the line of A's north wall? no: B is a 4 x 4 at (4,3): its door on wall 0 at 0.2 is interior (z = 3)
    const r = ok(mergeRoomIntoZone(aFull(), bFull(), { mint: counter() }));
    expect(r.summary.matchedOpenings).toBe(0);
  });

  it('B objects and structures move with the frame as in CLIP (position in A\'s frame, height, rotation)', () => {
    const r = ok(mergeRoomIntoZone(aFull(), bAt(4, 3, 4, 3, { capturedObjects: [obj('o1', 1, 1, { rotationY: 0.3 })], structures: [column('c1', 2, 2)] }), { mint: counter() }));
    expect(r.document.capturedObjects[0]).toMatchObject({ id: 'o1', rotationY: 0.3 });
    expect(r.document.capturedObjects[0]!.position.x).toBeCloseTo(5, 6);
    expect(r.document.capturedObjects[0]!.position.z).toBeCloseTo(4, 6);
    expect(r.document.structures![0]).toMatchObject({ id: 'c1' });
    expect(r.document.structures![0]!.x).toBeCloseTo(6, 6);
    // a structure outside the UNION floor is dropped; the union holds the whole of B, so the centre inside B is kept
    expect(r.summary.moved).toMatchObject({ objects: 1, structures: 1 });
  });

  it('a union that reaches negative coordinates is handed over in A\'s frame (the API re-anchors it: B4)', () => {
    // B 4 x 4 whose origin is A's (-2, -1): overlap 2 x 3 of B's 16
    const r = ok(mergeRoomIntoZone(aFull(), bAt(-2, -1, 4, 4, { capturedObjects: [obj('o1', 1, 1)] }), { mint: counter() }));
    const xs = r.document.floorPolygon.map((p) => p[0]);
    const zs = r.document.floorPolygon.map((p) => p[1]);
    expect(Math.min(...xs)).toBeCloseTo(-2, 6);
    expect(Math.min(...zs)).toBeCloseTo(-1, 6);
    expect(r.document.capturedObjects[0]!.position.x).toBeCloseTo(-1, 6); // in A's frame, not shifted
    // A's own walls on the unchanged edges keep their ids and every opening still resolves to an edge
    const ids = r.document.walls!.map((w) => w.id);
    expect(ids.filter((id) => id.startsWith('w')).sort()).toEqual(['w1', 'w2']); // the bottom and left walls were cut by B, the right and top walls were not
    expect(polygonArea(r.document.floorPolygon)).toBeCloseTo(30 + 16 - 6, 6);
  });

  it('refuses MERGE_NOT_ONE_PIECE for a union with a hole', () => {
    // A is a C (mouth open to the left, x 0..6 between z 2 and 6); B is a 4 x 7 bar over the mouth's opening: the mouth becomes a hole
    const C: Vec2[] = [[0, 0], [8, 0], [8, 8], [0, 8], [0, 6], [6, 6], [6, 2], [0, 2]];
    const bar = side('b', doc(rect(0, 0, 4, 7)), { pose: { ...POSE0, x: -1, z: 0.5 }, name: 'Bar' });
    expect(classifyNesting(C, rect(-1, 0.5, 4, 7)).kind).toBe('PARTIAL');
    const holed = refused(mergeRoomIntoZone(side('a', doc(C)), bar));
    expect(holed.code).toBe('MERGE_NOT_ONE_PIECE');
    expect(holed.details).toMatchObject({ holes: 1 });
  });

  it('the 40-vertex cap: 40 vertices merge, 42 are refused MERGE_TOO_LARGE with the count', () => {
    /** A staircase room of 2k + 2 vertices (simple, counter-clockwise), 30 m wide. */
    const stairs = (k: number): Vec2[] => {
      const pts: Vec2[] = [[0, 0], [30, 0]];
      for (let i = 0; i < k; i++) pts.push([30 - i, i + 1], i === k - 1 ? [0, k] : [29 - i, i + 1]);
      return pts;
    };
    const b = side('b', doc(rect(0, 0, 3, 3)), { pose: { ...POSE0, x: -1, z: 1 }, name: 'Bay' }); // sticks 1 m out of the left wall, adds 4 vertices
    const a36 = stairs(17);
    expect(a36).toHaveLength(36);
    const fits = ok(mergeRoomIntoZone(side('a', doc(a36)), b));
    expect(fits.document.floorPolygon).toHaveLength(MERGE_MAX_FLOOR_VERTICES);
    const a38 = stairs(18);
    expect(a38).toHaveLength(38);
    expect(classifyNesting(a38, rect(-1, 1, 3, 3)).kind).toBe('PARTIAL');
    const over = refused(mergeRoomIntoZone(side('a', doc(a38)), b));
    expect(over.code).toBe('MERGE_TOO_LARGE');
    expect(over.details).toMatchObject({ vertices: 42, maxVertices: MERGE_MAX_FLOOR_VERTICES });
  });

  it('A with a design that has items blocks a UNION; B with items blocks as before; empty designs do not', () => {
    const r = refused(mergeRoomIntoZone(aAt({}, { hasLiveItemsDesign: true }), bFull()));
    expect(r.code).toBe('ROOM_HAS_DESIGN');
    expect(r.details).toMatchObject({ roomId: 'room-a' });
    expect(refused(mergeRoomIntoZone(aAt(), bAt(4, 3, 4, 3, {}, { hasLiveItemsDesign: true }))).details).toMatchObject({ roomId: 'room-b' });
    ok(mergeRoomIntoZone(aAt(), bAt(4, 3, 4, 3)));
  });

  it('keeps A\'s existing zones valid in the union and removes them from the new zone', () => {
    const zoneA: RoomZone = { id: 'zA', name: 'Corner', roomType: null, polygon: [[4, 3], [6, 3], [6, 5], [4, 5]], source: 'USER' };
    const r = ok(mergeRoomIntoZone(aAt({ zones: [zoneA] }), bAt(4, 3, 4, 3), { mint: counter() }));
    expect(r.document.zones!.map((z) => z.id)).toEqual(['zA', 'zm_b']);
    expect(validateZones(r.document.floorPolygon, r.document.zones!).ok).toBe(true);
    expect(r.summary.zone!.area).toBeCloseTo(12 - 4, 3);
  });

  it('does not touch its inputs and is deterministic', () => {
    const a = deepFreeze(aFull());
    const b = deepFreeze(bFull());
    const one = ok(mergeRoomIntoZone(a, b));
    const two = ok(mergeRoomIntoZone(aFull(), bFull()));
    expect(JSON.stringify(two.document)).toBe(JSON.stringify(one.document));
  });

  it('a room without wall ids keeps no walls (the API mints them) but its openings and colours-by-index are handled', () => {
    const a = side('a', doc(A_FLOOR, { openings: [door('a-s', 0, 1.5)] }), { pose: POSE_A });
    const r = ok(mergeRoomIntoZone(a, bFull(), { mint: counter() }));
    expect(r.document.walls).toBeUndefined();
    expect(r.document.openings.find((o) => o.id === 'a-s')).toBeDefined();
  });

  it('a clockwise A and B give the same union floor as counter-clockwise ones', () => {
    const cw = (ring: Vec2[]) => [...ring].reverse();
    const r1 = ok(mergeRoomIntoZone(aFull(), bFull(), { mint: counter() }));
    const aCw = side('a', doc(cw(A_FLOOR), { openings: [] }), { pose: POSE_A });
    const bCw = side('b', doc(cw(rect(0, 0, 4, 3))), { pose: bFull().pose });
    const r2 = ok(mergeRoomIntoZone(aCw, bCw, { mint: counter() }));
    expect(polygonArea(r2.document.floorPolygon)).toBeCloseTo(polygonArea(r1.document.floorPolygon), 6);
  });

  it('stress: Evim forced to UNION still merges; its two thin pieces outside Corridor / Hall join the floor and cut the doors on those walls', () => {
    const { a, b } = evimSides();
    const nest = ok(mergeRoomIntoZone(a, b));
    const forced = ok(mergeRoomIntoZone(a, b, { forceUnion: true, mint: counter() }));
    expect(forced.summary.mode).toBe('UNION');
    expect(nest.summary.mode).toBe('CLIP');
    expect(forced.summary.clippedArea).toBe(0);
    // the zone is all of B: the clipped part (0.177 m²) is part of it now
    expect(forced.summary.zone!.area).toBeCloseTo(4.246 + 0.177, 1);
    expect(forced.summary.newArea).toBeGreaterThan(polygonArea(a.document.floorPolygon as Vec2[]));
    // two of A's three doors sit on the two walls the slivers cut (spec §0): both are dropped, none can be re-attached
    expect({ edgesChanged: forced.summary.edgesChanged, reattached: forced.summary.openingsReattached, dropped: forced.summary.openingsDropped }).toEqual(EVIM_UNION_COUNTS);
  });
});

const EVIM_UNION_COUNTS = { edgesChanged: 2, reattached: 0, dropped: 2 };

// ───────────────────────────── P3-4d review fixes ─────────────────────────────
describe('P3-4d review: UNION freezes A\'s step areas and zones, keeps A\'s collinear corners, thin overshoots clip', () => {
  const rot = (ring: Vec2[], a: number, c: Vec2 = [1.3, -0.7]): Vec2[] =>
    ring.map(([x, z]) => [c[0] + (x - c[0]) * Math.cos(a) - (z - c[1]) * Math.sin(a), c[1] + (x - c[0]) * Math.sin(a) + (z - c[1]) * Math.cos(a)] as Vec2);

  it('items 1+2: a split raised/ceiling area and a split zone of A keep their outline in a UNION (no split left, polygon unchanged)', () => {
    const low: Vec2[] = [[0, 2.5], [6, 2.5], [6, 5], [0, 5]];
    const split = { a: [0, 2.5] as Vec2, b: [6, 2.5] as Vec2, side: 1 as const };
    const r = ok(mergeRoomIntoZone(
      aSide({
        raisedAreas: [{ id: 'ra', x: 0, z: 2.5, width: 6, depth: 2.5, elevation: 0.15, polygon: low, split }],
        ceilingAreas: [{ id: 'ca', x: 0, z: 2.5, width: 6, depth: 2.5, elevation: 0.2, polygon: low, split }],
        zones: [{ id: 'zA', name: 'Back', roomType: null, polygon: low, source: 'USER', split } as RoomZone],
      }),
      bSide(4, 3),
      { mint: counter() },
    ));
    expect(r.summary.mode).toBe('UNION');
    const ra = r.document.raisedAreas[0]!;
    const ca = r.document.ceilingAreas[0]!;
    expect(ra.split).toBeUndefined();
    expect(ra.bandSplit).toBeUndefined();
    expect(ca.split).toBeUndefined();
    expect(ra.polygon).toEqual(low);
    expect(ca.polygon).toEqual(low);
    const zA = r.document.zones!.find((z) => z.id === 'zA')!;
    expect(zA.split).toBeUndefined();
    expect(zA.polygon).toEqual(low);
  });

  it('items 1+2: CLIP leaves a split area untouched', () => {
    const low: Vec2[] = [[0, 2.5], [6, 2.5], [6, 5], [0, 5]];
    const split = { a: [0, 2.5] as Vec2, b: [6, 2.5] as Vec2, side: 1 as const };
    const r = ok(mergeRoomIntoZone(aSide({ raisedAreas: [{ id: 'ra', x: 0, z: 2.5, width: 6, depth: 2.5, elevation: 0.15, polygon: low, split }] }), bSide(1, 1)));
    expect(r.summary.mode).toBe('CLIP');
    expect(r.document.raisedAreas[0]!.split).toEqual(split);
  });

  it('item 3: A\'s own collinear corner survives the union, so the untouched wall keeps its id and colour', () => {
    const A: Vec2[] = [[0, 0], [3, 0], [6, 0], [6, 5], [0, 5]];
    const a = side('a', doc(A, { walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }, { id: 'w4' }], surfaceColors: { walls: [{ wallIndex: 0, colorHex: '#111111' }] } }), { name: 'Living', roomType: 'LIVING' });
    const r = ok(mergeRoomIntoZone(a, bSide(4, 3), { mint: counter() }));
    expect(r.summary.mode).toBe('UNION');
    const ring = r.document.floorPolygon;
    expect(ring.some((p) => Math.hypot(p[0] - 3, p[1]) < 1e-6)).toBe(true);
    const ids = r.document.walls!.map((w) => w.id);
    expect(ids).toContain('w0');
    expect(ids).toContain('w1');
    const i0 = ids.indexOf('w0');
    expect(r.document.surfaceColors?.walls).toEqual([{ wallIndex: i0, colorHex: '#111111' }]);
    expect(r.summary.coloursLost).toBe(0);
  });

  describe('item 4: a thin overshoot is NESTED whatever its area', () => {
    for (const angle of [0, 0.7]) {
      it(`0.25 m outside strip is NESTED, 0.40 m is PARTIAL (frame rotated ${angle})`, () => {
        const A = rot(rect(0, 0, 6, 5), angle);
        const thin = classifyNesting(A, rot(rect(2.25, 1, 4, 3), angle)); // sticks 0.25 m past the right wall: 0.75 m² outside
        expect(thin.outside).toBeGreaterThan(0.5);
        expect(thin.kind).toBe('NESTED');
        const wide = classifyNesting(A, rot(rect(2.4, 1, 4, 3), angle)); // 0.40 m: 1.2 m² outside
        expect(wide.kind).toBe('PARTIAL');
      });
    }
    it('the merge of a 15 cm overshoot is a CLIP: A\'s wall and door stay', () => {
      const a = aSide({ openings: [door('a-e', 1, 1.0)] });
      const b = side('b', doc(rect(0, 0, 4, 4)), { pose: { ...POSE0, x: 2.15, z: 0.5 }, name: 'Kitchen', roomType: 'KITCHEN' }); // x 2.15..6.15: 0.6 m² past the wall
      expect(classifyNesting(A_FLOOR, rect(2.15, 0.5, 4, 4)).outside).toBeGreaterThan(0.5);
      const r = ok(mergeRoomIntoZone(a, b, { mint: counter() }));
      expect(r.summary.mode).toBe('CLIP');
      expect(r.document.floorPolygon).toEqual(A_FLOOR);
      expect(r.document.openings.map((o) => o.id)).toContain('a-e');
    });
  });
});
