import { describe, expect, it } from 'vitest';
import { type RaisedArea, type Vec2 } from '@keyif/scene-schema';
import {
  floorElevationAt,
  footprintTouchesBothLevels,
  overlapsRaisedArea,
  raisedHoles,
  raisedOutline,
  validateRaisedAreas,
} from './raisedAreas';
import { normalizeHoleWinding } from './areaRegion';
import {  } from './areaSteps';
import { RAISED_MAX } from './areaLimits';
import { RECT_5X4, rectArea, room, vLine, addStepMany } from './areaTestKit';
import { signedArea } from './polygon';

const CAPS = { raisedMax: 32 };
const poly = (id: string, pts: Vec2[], elevation: number, extra: Partial<RaisedArea> = {}): RaisedArea => {
  const xs = pts.map((p) => p[0]);
  const zs = pts.map((p) => p[1]);
  return {
    id,
    x: Math.min(...xs),
    z: Math.min(...zs),
    width: Math.max(...xs) - Math.min(...xs),
    depth: Math.max(...zs) - Math.min(...zs),
    elevation,
    polygon: pts,
    ...extra,
  };
};
const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [
  [x0, z0],
  [x1, z0],
  [x1, z1],
  [x0, z1],
];
const codes = (r: ReturnType<typeof room>, caps = CAPS) => validateRaisedAreas(r, caps).map((i) => i.code);

// three areas: a rectangle, a triangle (free polygon, no split) and a ring
const ring = poly('ring', rect(2.4, 0.4, 4.9, 3.6), 0.3, { holes: [rect(3, 1.2, 4.2, 2.8)] });
const tri = poly('tri', [[0.2, 2.2], [1.8, 2.2], [0.2, 3.8]], 0.2);
const sq = rectArea('sq', 0.2, 0.2, 1, 1, 0.1);
const three = room(RECT_5X4, { raisedAreas: [sq, tri, ring] });

describe('raised readers with several areas, holes and free polygons (LV-8a)', () => {
  it('ships the caps as 32 (flipped with the API guards); an injected cap of 1 still refuses three', () => {
    expect(RAISED_MAX).toBe(32);
    expect(codes(three, { raisedMax: 1 })).toContain('TOO_MANY_RAISED_AREAS');
    expect(codes(three, {})).toEqual([]);
    expect(codes(three, CAPS)).toEqual([]);
  });

  it('floorElevationAt is the max over areas and honours holes and the true outline (no bounding-rectangle fallback)', () => {
    expect(floorElevationAt(three, 0.7, 0.7)).toBe(0.1);
    expect(floorElevationAt(three, 0.5, 3.0)).toBe(0.2); // inside the triangle
    expect(floorElevationAt(three, 1.7, 3.7)).toBe(0); // inside the triangle's bounding box, outside the triangle
    expect(floorElevationAt(three, 2.6, 1)).toBe(0.3); // ring body
    expect(floorElevationAt(three, 3.5, 2)).toBe(0); // in the hole
    expect(floorElevationAt(three, 3, 2)).toBe(0.3); // a hole's edge belongs to the area
    // overlap resolved to the highest level
    expect(floorElevationAt({ raisedAreas: [sq, { ...sq, id: 'b', elevation: 0.4 }] }, 0.5, 0.5)).toBe(0.4);
  });

  it('raisedHoles normalises either winding to clockwise and raisedOutline keeps returning Vec2[]', () => {
    const ccw = rect(3, 1.2, 4.2, 2.8);
    const cw = [...ccw].reverse();
    for (const holes of [[ccw], [cw]]) {
      const h = raisedHoles({ holes });
      expect(h).toHaveLength(1);
      expect(signedArea(h[0]!)).toBeLessThan(0);
    }
    expect(normalizeHoleWinding(undefined)).toEqual([]);
    const out = raisedOutline(ring);
    expect(Array.isArray(out[0])).toBe(true);
    expect(typeof out[0]![0]).toBe('number');
    expect(signedArea(out)).toBeGreaterThan(0);
  });

  it('overlapsRaisedArea: exact polygon tests, a footprint wholly in a hole does not overlap', () => {
    expect(overlapsRaisedArea(rect(3.4, 1.8, 3.8, 2.2), ring)).toBe(false);
    expect(overlapsRaisedArea(rect(2.5, 1.8, 3.4, 2.2), ring)).toBe(true);
    expect(overlapsRaisedArea(rect(1.4, 3.4, 1.8, 3.8), tri)).toBe(false); // in the box, outside the triangle
    expect(overlapsRaisedArea(rect(0.3, 2.3, 0.7, 2.7), tri)).toBe(true);
  });

  it('footprintTouchesBothLevels reads every area, not only the first', () => {
    const fp = (cx: number, cz: number, w = 0.4, d = 0.4) => ({ cx, cz, width: w, depth: d, rotationY: 0 });
    expect(footprintTouchesBothLevels(three, fp(3.6, 0.7))).toBe(false); // wholly on the ring body
    expect(footprintTouchesBothLevels(three, fp(2.4, 0.7))).toBe(true); // straddles the ring's left edge (third area)
    expect(footprintTouchesBothLevels(three, fp(3.6, 2.0))).toBe(false); // wholly in the hole, on the base floor
    expect(footprintTouchesBothLevels(three, fp(3.0, 2.0))).toBe(true); // across the hole edge
    expect(footprintTouchesBothLevels(three, fp(4.5, 4.5))).toBe(false);
  });
});

describe('gates and early return (LV-8a)', () => {
  it('a free polygon or ring is RAISED_POLYGON_UNSUPPORTED at a cap of 1; passes with the default caps, N > 1 caps or allowFreePolygons', () => {
    const one = room(RECT_5X4, { raisedAreas: [tri] });
    expect(codes(one, { raisedMax: 1 })).toEqual(['RAISED_POLYGON_UNSUPPORTED']);
    expect(codes(one, {})).toEqual([]);
    expect(codes(one, { allowFreePolygons: true })).toEqual([]);
    expect(codes(one, { raisedMax: 32 })).toEqual([]);
    expect(codes(room(RECT_5X4, { raisedAreas: [ring] }), { raisedMax: 1 })).toEqual(['RAISED_POLYGON_UNSUPPORTED']);
    expect(codes(one, { raisedMax: 1, allowFreePolygons: false })).toEqual(['RAISED_POLYGON_UNSUPPORTED']);
  });

  it('over the cap the list is only TOO_MANY_RAISED_AREAS (no pair loop)', () => {
    const two = room(RECT_5X4, { raisedAreas: [rectArea('a', 0.5, 0.5, 1, 1, 0.1), rectArea('b', 1, 1, 1, 1, 0.3)] });
    expect(codes(two, { raisedMax: 1 })).toEqual(['TOO_MANY_RAISED_AREAS']);
  });
});

describe('validateRaisedAreas for N areas (LV-8a §5)', () => {
  it('RAISED_SHAPE_CONFLICT: split with bandSplit, holes with split, holes without polygon', () => {
    const base = addStepMany(room(), 'raised', { ...vLine(1, -1), rise: 0.15 });
    if (!base.ok) throw new Error(base.message);
    const a = base.areas[0] as RaisedArea;
    expect(codes(room(RECT_5X4, { raisedAreas: [{ ...a, bandSplit: { first: a.split!, second: a.split! } }] }))).toEqual(['RAISED_SHAPE_CONFLICT']);
    expect(codes(room(RECT_5X4, { raisedAreas: [{ ...a, holes: [rect(2, 1, 3, 2)] }] }))).toEqual(['RAISED_SHAPE_CONFLICT']);
    expect(codes(room(RECT_5X4, { raisedAreas: [{ ...sq, holes: [rect(0.4, 0.4, 0.8, 0.8)] }] }))).toEqual(['RAISED_SHAPE_CONFLICT']);
  });

  it('RAISED_BAND_INVALID and RAISED_BAND_LINES_CROSS name the area', () => {
    const lines = (first: ReturnType<typeof vLine>, second: ReturnType<typeof vLine>) =>
      room(RECT_5X4, { raisedAreas: [{ id: 'b', x: 0, z: 0, width: 5, depth: 4, elevation: 0.1, bandSplit: { first, second } }] });
    const bad = validateRaisedAreas(lines(vLine(1, -1), vLine(0.5, 1)), CAPS);
    expect(bad).toMatchObject([{ code: 'RAISED_BAND_INVALID', areaId: 'b' }]);
    const cross = validateRaisedAreas(
      lines(vLine(2, -1), { a: [0, 2], b: [5, 2], side: 1 }),
      CAPS,
    );
    expect(cross).toMatchObject([{ code: 'RAISED_BAND_LINES_CROSS', areaId: 'b' }]);
  });

  it('RAISED_HOLE_INVALID: too close to the outline, outside, touching another hole, self-intersecting, too many', () => {
    const withHoles = (holes: Vec2[][]) => room(RECT_5X4, { raisedAreas: [poly('r', rect(0.5, 0.5, 4.5, 3.5), 0.2, { holes })] });
    expect(codes(withHoles([rect(1, 1, 2, 2)]))).toEqual([]);
    expect(codes(withHoles([rect(0.51, 1, 1.5, 2)]))).toEqual(['RAISED_HOLE_INVALID']);
    expect(codes(withHoles([rect(4, 1, 5, 2)]))).toEqual(['RAISED_HOLE_INVALID']);
    expect(codes(withHoles([rect(1, 1, 2, 2), rect(2, 1, 3, 2)]))).toEqual(['RAISED_HOLE_INVALID']); // sharing an edge
    expect(codes(withHoles([rect(1, 1, 3, 3), rect(1.5, 1.5, 2, 2)]))).toEqual(['RAISED_HOLE_INVALID']); // nested
    expect(codes(withHoles([[[1, 1], [2, 2], [2, 1], [1, 2]]]))).toEqual(['RAISED_HOLE_INVALID']); // bow tie
    const nine = Array.from({ length: 9 }, (_, i) => rect(0.8 + (i % 3) * 1.2, 0.8 + Math.floor(i / 3) * 0.9, 1.4 + (i % 3) * 1.2, 1.2 + Math.floor(i / 3) * 0.9));
    expect(codes(withHoles(nine))).toEqual(['RAISED_HOLE_INVALID']);
    expect(codes(withHoles([[[1, 1], [2, 1]]]))).toEqual(['RAISED_HOLE_INVALID']); // 2 vertices
  });

  it('accepts a hole in either winding', () => {
    const ccw = rect(1, 1, 2, 2);
    for (const hole of [ccw, [...ccw].reverse()]) {
      expect(codes(room(RECT_5X4, { raisedAreas: [poly('r', rect(0.5, 0.5, 4.5, 3.5), 0.2, { holes: [hole] })] }))).toEqual([]);
    }
  });

  it('free polygon rules: simple, >= 0.05 m2, edges >= 2 cm, bounding rectangle, inside the room', () => {
    const one = (a: RaisedArea) => codes(room(RECT_5X4, { raisedAreas: [a] }));
    expect(one(poly('p', [[1, 1], [2, 2], [2, 1], [1, 2]], 0.2))).toEqual(['RAISED_POLYGON_INVALID']);
    expect(one(poly('p', rect(1, 1, 1.1, 1.1), 0.2))).toEqual(['RAISED_POLYGON_INVALID']); // 0.01 m2
    expect(one({ ...poly('p', rect(1, 1, 2, 2), 0.2), width: 5 })).toEqual(['RAISED_POLYGON_INVALID']);
    expect(one(poly('p', rect(4, 3, 6, 5), 0.2))).toEqual(['RAISED_AREA_OUTSIDE']);
    expect(one(poly('p', rect(1, 1, 2, 2), 0.2))).toEqual([]);
  });

  it('RAISED_AREAS_OVERLAP names both areas; shared edges and 1 cm slivers are allowed', () => {
    const a = rectArea('a', 0.5, 0.5, 1, 1, 0.1);
    const overlapping = rectArea('b', 1, 1, 1, 1, 0.3);
    expect(validateRaisedAreas(room(RECT_5X4, { raisedAreas: [a, overlapping] }), CAPS)).toMatchObject([
      { code: 'RAISED_AREAS_OVERLAP', areaId: 'a', otherAreaId: 'b' },
    ]);
    const flush = rectArea('c', 1.5, 0.5, 1, 1, 0.3);
    expect(codes(room(RECT_5X4, { raisedAreas: [a, flush] }))).toEqual([]);
    const sliver = rectArea('d', 1.495, 0.5, 1, 1, 0.3); // 5 mm into a
    expect(codes(room(RECT_5X4, { raisedAreas: [a, sliver] }))).toEqual([]);
    // a platform inside a ring's hole area is fine; inside the ring body overlaps
    expect(codes(room(RECT_5X4, { raisedAreas: [ring, rectArea('in', 3.3, 1.6, 0.4, 0.4, 0.1)] }))).toEqual([]);
    expect(codes(room(RECT_5X4, { raisedAreas: [ring, rectArea('on', 2.6, 0.6, 0.4, 0.4, 0.5)] }))).toEqual(['RAISED_AREAS_OVERLAP']);
  });

  it('RAISED_NEIGHBOUR_SAME_HEIGHT: neighbours sharing an edge within 2 cm', () => {
    const a = rectArea('a', 0.5, 0.5, 1, 1, 0.1);
    const same = rectArea('c', 1.5, 0.5, 1, 1, 0.11);
    expect(validateRaisedAreas(room(RECT_5X4, { raisedAreas: [a, same] }), CAPS)).toMatchObject([
      { code: 'RAISED_NEIGHBOUR_SAME_HEIGHT', areaId: 'a', otherAreaId: 'c' },
    ]);
    const apart = rectArea('c', 2.5, 0.5, 1, 1, 0.1); // same height, not touching
    expect(codes(room(RECT_5X4, { raisedAreas: [a, apart] }))).toEqual([]);
  });

  it('RAISED_NO_BASE only with two or more areas; a single rectangle covering the room stays valid', () => {
    const whole = rectArea('w', 0, 0, 5, 4, 0.1);
    expect(codes(room(RECT_5X4, { raisedAreas: [whole] }))).toEqual([]);
    const left = rectArea('l', 0, 0, 2.5, 4, 0.1);
    const right = rectArea('r', 2.5, 0, 2.5, 4, 0.3);
    expect(codes(room(RECT_5X4, { raisedAreas: [left, right] }))).toEqual(['RAISED_NO_BASE']);
    expect(codes(room(RECT_5X4, { raisedAreas: [left, { ...right, x: 2.6, width: 2.4 }] }))).toEqual([]);
  });

  it('vertex budget: the corner total is checked first and says "corners in total"', () => {
    const many = Array.from({ length: 1100 / 4 }, (_, i) => rectArea(`a${i}`, 0.01 * (i % 60), 0, 0.005, 0.01, 0.1));
    const issues = validateRaisedAreas(room(RECT_5X4, { raisedAreas: many }), { raisedMax: 1000 });
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('corners in total');
  });

  it('AREA_GROUP_INVALID: preset without group, two presets, bad kind, too many params, too big', () => {
    const a = (id: string, _extra: Partial<RaisedArea>) => rectArea(id, id === 'a' ? 0.2 : 2.2, 0.2, 1, 1, 0.1 + (id === 'a' ? 0 : 0.1));
    const withExtra = (id: string, extra: Partial<RaisedArea>): RaisedArea => ({ ...a(id, {}), ...extra });
    const run = (...areas: RaisedArea[]) => codes(room(RECT_5X4, { raisedAreas: areas }));
    expect(run(withExtra('a', { preset: { kind: 'GRID', params: {} } }))).toEqual(['AREA_GROUP_INVALID']);
    expect(run(withExtra('a', { groupId: 'g', preset: { kind: 'GRID', params: {} } }), withExtra('b', { groupId: 'g', preset: { kind: 'GRID', params: {} } }))).toEqual(['AREA_GROUP_INVALID']);
    expect(run(withExtra('a', { groupId: 'g', preset: { kind: 'grid', params: {} } }))).toEqual(['AREA_GROUP_INVALID']);
    expect(run(withExtra('a', { groupId: 'bad id!' }))).toEqual(['AREA_GROUP_INVALID']);
    const params = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`p${i}`, i]));
    expect(run(withExtra('a', { groupId: 'g', preset: { kind: 'GRID', params } }))).toEqual(['AREA_GROUP_INVALID']);
    expect(run(withExtra('a', { groupId: 'g', preset: { kind: 'GRID', params: { note: 'x'.repeat(1100) } } }))).toEqual(['AREA_GROUP_INVALID']);
    // an unknown newer kind that matches the pattern is fine; members carry groupId only
    expect(run(withExtra('a', { groupId: 'g', preset: { kind: 'NEW_KIND_2', params: { n: 3, anchor: [1, 1] } } }), withExtra('b', { groupId: 'g' }))).toEqual([]);
  });

  it('0 and 1 area rooms run today\'s checks: same codes, no pair loop, memoised result is a copy', () => {
    const r = room(RECT_5X4, { raisedAreas: [rectArea('x', 1, 1, 6, 1, 0.1)] });
    const first = validateRaisedAreas(r);
    const second = validateRaisedAreas(r);
    expect(first).toEqual(second);
    expect(first).not.toBe(second);
    expect(first.map((i) => i.code)).toEqual(['RAISED_AREA_OUTSIDE']);
  });
});

describe('AREA_ID_DUPLICATE', () => {
  it('raised: two areas with one id are refused alone, naming the id; unique ids pass', () => {
    const dup = room(RECT_5X4, { raisedAreas: [rectArea('a', 0.5, 0.5, 1, 1, 0.1), rectArea('a', 3, 2, 1, 1, 0.3)] });
    expect(validateRaisedAreas(dup, CAPS)).toEqual([expect.objectContaining({ code: 'AREA_ID_DUPLICATE', areaId: 'a' })]);
    expect(codes(room(RECT_5X4, { raisedAreas: [rectArea('a', 0.5, 0.5, 1, 1, 0.1), rectArea('b', 3, 2, 1, 1, 0.3)] }))).toEqual([]);
  });
});
