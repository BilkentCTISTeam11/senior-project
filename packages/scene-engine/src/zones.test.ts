import { describe, expect, it } from 'vitest';
import type { RoomStructure, RoomZone, Vec2 } from '@keyif/scene-schema';
import { roomNetArea } from './roomNetArea';
import { polygonArea } from './polygon';
import { polygonIntersectionArea } from './stairOverlap';
import {
  ZONE_LIMITS,
  ZONE_THRESHOLDS,
  clipZonesToFloor,
  reflexCuts,
  resolveZones,
  shiftZones,
  validateZones,
  zoneAreas,
  zoneOverlapArea,
  zoneAt,
  zonesFromCut,
} from './zones';

const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const zone = (id: string, polygon: Vec2[], extra: Partial<RoomZone> = {}): RoomZone => ({
  id,
  name: id,
  roomType: null,
  polygon,
  source: 'USER',
  ...extra,
});
const column = (id: string, x: number, z: number, size = 0.4): RoomStructure => ({ id, kind: 'COLUMN', shape: 'RECT', x, z, width: size, depth: size, rotationY: 0 });
const wall = (id: string, x: number, z: number, width: number, extra: Partial<RoomStructure> = {}): RoomStructure => ({
  id, kind: 'WALL', shape: 'RECT', x, z, width, depth: 0.1, rotationY: 0, ...extra,
});
const ok = (r: ReturnType<typeof validateZones>): RoomZone[] => {
  if (!r.ok) throw new Error(`${r.reason} (zone ${r.index})`);
  return r.zones;
};
const close = (a: Vec2[], b: Vec2[], eps: number) => {
  expect(a.length).toBe(b.length);
  a.forEach((p, i) => {
    expect(Math.abs(p[0] - b[i]![0])).toBeLessThanOrEqual(eps);
    expect(Math.abs(p[1] - b[i]![1])).toBeLessThanOrEqual(eps);
  });
};

const FLOOR = rect(0, 0, 8, 4); // 32 m²

describe('constants', () => {
  it('match the spec', () => {
    expect(ZONE_LIMITS).toEqual({ maxZones: 8, maxVertices: 32, minArea: 2, minWidth: 1.2, overlapTolerance: 1e-4, insideTolerance: 0.01 });
    expect(ZONE_THRESHOLDS).toEqual({ cutMinArea: 4, cutMinWidth: 1.8 });
  });
});

describe('validateZones', () => {
  it('accepts disjoint and touching zones and returns mm-rounded polygons', () => {
    const r = ok(validateZones(FLOOR, [zone('a', rect(0, 0, 3, 4)), zone('b', [[3.0004, 0], [6, 0], [6, 4], [3, 4]])]));
    expect(r.map((z) => z.id)).toEqual(['a', 'b']);
    expect(r[1]!.polygon[0]).toEqual([3, 0]);
  });
  it('makes a clockwise polygon counter-clockwise', () => {
    const cw = [...rect(0, 0, 3, 4)].reverse();
    const r = ok(validateZones(FLOOR, [zone('a', cw)]));
    expect(polygonArea(r[0]!.polygon)).toBeCloseTo(12, 9);
    // CCW: the signed area is positive
    let s = 0;
    r[0]!.polygon.forEach((p, i) => (s += p[0] * r[0]!.polygon[(i + 1) % 4]![1] - r[0]!.polygon[(i + 1) % 4]![0] * p[1]));
    expect(s).toBeGreaterThan(0);
  });
  it('trims the name', () => {
    expect(ok(validateZones(FLOOR, [zone('a', rect(0, 0, 3, 4), { name: '  Mutfak ' })]))[0]!.name).toBe('Mutfak');
  });
  it('allows a 5 mm overhang (inside tolerance 1 cm) and rejects a 3 cm one', () => {
    expect(validateZones(FLOOR, [zone('a', rect(-0.005, 0, 3, 4))]).ok).toBe(true);
    const r = validateZones(FLOOR, [zone('a', rect(-0.03, 0, 3, 4))]);
    expect(r).toMatchObject({ ok: false, code: 'ZONES_INVALID', index: 0 });
  });
  it.each([
    ['outside the floor', [zone('a', rect(0, 0, 3, 4)), zone('b', rect(7, 0, 10, 4))], 1],
    ['overlapping', [zone('a', rect(0, 0, 4, 4)), zone('b', rect(3, 0, 6, 4))], 1],
    ['too small (1.8 m²)', [zone('a', rect(0, 0, 1.5, 1.2))], 0],
    ['too narrow (1.0 m)', [zone('a', rect(0, 0, 6, 1))], 0],
    ['self-intersecting', [zone('a', [[0, 0], [3, 3], [3, 0], [0, 3]])], 0],
    ['duplicate ids', [zone('a', rect(0, 0, 3, 4)), zone('a', rect(4, 0, 7, 4))], 1],
    ['empty name', [zone('a', rect(0, 0, 3, 4), { name: '   ' })], 0],
    ['a name of 41 characters', [zone('a', rect(0, 0, 3, 4), { name: 'x'.repeat(41) })], 0],
    ['two vertices', [zone('a', [[0, 0], [3, 3]])], 0],
  ] as const)('rejects %s', (_label, zones, index) => {
    const r = validateZones(FLOOR, zones as RoomZone[]);
    expect(r).toMatchObject({ ok: false, code: 'ZONES_INVALID', index });
    expect(r.ok ? '' : r.reason.length).toBeGreaterThan(0);
  });
  it('rejects a polygon that cuts across a notch of an L-shaped floor (all vertices on the floor)', () => {
    const l: Vec2[] = [[0, 0], [6, 0], [6, 2], [3, 2], [3, 5], [0, 5]];
    // vertices lie on or in the floor, but the edge (6,2)-(3,5) leaves it
    const r = validateZones(l, [zone('a', [[3, 0], [6, 0], [6, 2], [3, 5]])]);
    expect(r.ok).toBe(false);
  });
  it('limits the count to 8 and the vertices to 32', () => {
    const wide = rect(0, 0, 30, 2.5);
    const nine = Array.from({ length: 9 }, (_, i) => zone(`z${i}`, rect(i * 3, 0, i * 3 + 2, 2.5)));
    expect(validateZones(wide, nine.slice(0, 8)).ok).toBe(true);
    expect(validateZones(wide, nine)).toMatchObject({ ok: false, index: 8 });
    const circle = (n: number): Vec2[] => Array.from({ length: n }, (_, i) => [4 + 1.5 * Math.cos((i / n) * 2 * Math.PI), 2 + 1.5 * Math.sin((i / n) * 2 * Math.PI)]);
    expect(validateZones(FLOOR, [zone('c', circle(32))]).ok).toBe(true);
    expect(validateZones(FLOOR, [zone('c', circle(33))])).toMatchObject({ ok: false, index: 0 });
  });
});

describe('resolveZones', () => {
  it('reduces a split zone by the zones before it: two cuts do not overlap', () => {
    const a = zone('a', FLOOR, { split: { a: [2, 0], b: [2, 4], side: 1 } }); // x < 2: 8 m²
    const b = zone('b', FLOOR, { split: { a: [5, 0], b: [5, 4], side: 1 } }); // x < 5, minus a: [2, 5] x [0, 4] = 12 m²
    const r = ok(resolveZones(FLOOR, [a, b]));
    expect(polygonArea(r[0]!.polygon)).toBeCloseTo(8, 9);
    expect(polygonArea(r[1]!.polygon)).toBeCloseTo(12, 9);
    expect(polygonIntersectionArea(r[0]!.polygon, r[1]!.polygon)).toBeLessThanOrEqual(ZONE_LIMITS.overlapTolerance);
    expect(r[1]!.split).toEqual(b.split);
  });
  it('the first zone is not reduced by the one after it', () => {
    const a = zone('a', FLOOR, { split: { a: [5, 0], b: [5, 4], side: 1 } });
    const b = zone('b', FLOOR, { split: { a: [2, 0], b: [2, 4], side: 1 } }); // wholly inside a: nothing left
    expect(resolveZones(FLOOR, [a, b])).toMatchObject({ ok: false, code: 'ZONES_INVALID', index: 1 });
  });
  it('keeps free polygons and rejects a derivation that leaves two pieces', () => {
    const middle = zone('mid', rect(3, 0, 5, 4));
    const left = zone('left', FLOOR, { split: { a: [6, 0], b: [6, 4], side: 1 } }); // x < 6 minus [3,5]: two pieces
    const r = resolveZones(FLOOR, [middle, left]);
    expect(r).toMatchObject({ ok: false, code: 'ZONES_INVALID', index: 1 });
    expect(ok(resolveZones(FLOOR, [middle]))[0]!.polygon).toEqual(rect(3, 0, 5, 4));
  });
  it('rejects a line that does not cross the room', () => {
    const r = resolveZones(FLOOR, [zone('a', FLOOR, { split: { a: [20, 0], b: [20, 4], side: 1 } })]);
    expect(r).toMatchObject({ ok: false, code: 'ZONES_INVALID', index: 0 });
  });
  it('runs validateZones on the result', () => {
    const tiny = zone('t', FLOOR, { split: { a: [1, 0], b: [1, 4], side: 1 } }); // 4 m² x 1 m wide: too narrow
    expect(resolveZones(FLOOR, [tiny])).toMatchObject({ ok: false, index: 0 });
  });
});

describe('zoneAt', () => {
  const zones = [zone('z1', rect(0, 0, 3, 4)), zone('z2', rect(3, 0, 6, 4))];
  it('finds the zone, the first one on a shared boundary, and null for the remainder or outside', () => {
    expect(zoneAt(FLOOR, zones, [1, 1])).toBe('z1');
    expect(zoneAt(FLOOR, zones, [4.5, 2])).toBe('z2');
    expect(zoneAt(FLOOR, zones, [3, 2])).toBe('z1');
    expect(zoneAt(FLOOR, [zones[1]!, zones[0]!], [3, 2])).toBe('z2');
    expect(zoneAt(FLOOR, zones, [3.0005, 2])).toBe('z1'); // 1 mm tolerance
    expect(zoneAt(FLOOR, zones, [3.002, 2])).toBe('z2');
    expect(zoneAt(FLOOR, zones, [7, 2])).toBeNull();
    expect(zoneAt(FLOOR, zones, [9, 2])).toBeNull();
    expect(zoneAt(FLOOR, [zone('out', rect(7, 0, 10, 4))], [9, 2])).toBeNull(); // outside the floor
  });
});

describe('shiftZones', () => {
  it('moves polygons and split data, and shifting back is the identity', () => {
    const zones = [zone('a', rect(0.123456, 0, 3, 4)), zone('b', rect(3, 0, 6, 4), { split: { a: [3, 0], b: [3, 4], side: -1 } })];
    const moved = shiftZones(zones, 1.5, -0.7);
    expect(moved[0]!.polygon[0]).toEqual([0.123456 + 1.5, -0.7]);
    expect(moved[1]!.split).toEqual({ a: [4.5, -0.7], b: [4.5, 3.3], side: -1 });
    expect(zones[1]!.split!.a).toEqual([3, 0]); // input untouched
    const back = shiftZones(moved, -1.5, 0.7);
    back.forEach((z, i) => {
      close(z.polygon, zones[i]!.polygon, 1e-9);
      if (z.split) {
        close([z.split.a, z.split.b], [zones[i]!.split!.a, zones[i]!.split!.b], 1e-9);
        expect(z.split.side).toBe(zones[i]!.split!.side);
      }
    });
  });
});

describe('clipZonesToFloor', () => {
  const NEW = rect(0, 0, 6, 4);
  it('keeps, clips, drops and reports dropped', () => {
    const zones = [
      zone('keep', rect(0, 0, 3, 4)),
      zone('clip', rect(4, 0, 8, 4)), // -> [4,6] x [0,4]
      zone('gone', rect(7, 0, 8, 4)), // wholly outside
      zone('thin', rect(5.5, 0, 8, 4)), // 0.5 m wide piece left, overlaps clip too
    ];
    const r = clipZonesToFloor(NEW, zones);
    expect(r.zones.map((z) => z.id)).toEqual(['keep', 'clip']);
    expect(r.dropped).toBe(2);
    expect(r.zones[0]!.polygon).toEqual(rect(0, 0, 3, 4));
    expect(polygonArea(r.zones[1]!.polygon)).toBeCloseTo(8, 9);
  });
  it('keeps the largest piece of a zone the new floor cuts in two', () => {
    const u: Vec2[] = [[0, 0], [6, 0], [6, 4], [4.4, 4], [4.4, 1.5], [2, 1.5], [2, 4], [0, 4]]; // a U with a notch
    const r = clipZonesToFloor(u, [zone('bar', rect(0, 1.6, 6, 4))]); // the notch leaves two arms: 2 x 2.4 and 1.6 x 2.4 m
    expect(r.dropped).toBe(0);
    expect(polygonArea(r.zones[0]!.polygon)).toBeCloseTo(4.8, 9);
  });
  it('re-derives split zones on the new floor and drops the ones that no longer fit', () => {
    const s = zone('s', rect(5, 0, 8, 4), { split: { a: [5, 0], b: [5, 4], side: -1 } }); // x > 5
    const grown = clipZonesToFloor(rect(0, 0, 7, 4), [s]);
    expect(grown.dropped).toBe(0);
    expect(polygonArea(grown.zones[0]!.polygon)).toBeCloseTo(8, 9);
    expect(grown.zones[0]!.split).toEqual(s.split);
    expect(clipZonesToFloor(rect(0, 0, 5.5, 4), [s])).toMatchObject({ dropped: 1, zones: [] }); // 0.5 m wide
    expect(clipZonesToFloor(rect(0, 0, 4, 4), [s])).toMatchObject({ dropped: 1, zones: [] }); // line misses the room
  });
  it('a split zone is reduced by the zones kept before it', () => {
    const first = zone('first', rect(0, 0, 3, 4));
    const s = zone('s', FLOOR, { split: { a: [5, 0], b: [5, 4], side: 1 } }); // x < 5
    const r = clipZonesToFloor(FLOOR, [first, s]);
    expect(r.zones.map((z) => z.id)).toEqual(['first', 's']);
    expect(polygonArea(r.zones[1]!.polygon)).toBeCloseTo(8, 9);
  });
});

describe('zonesFromCut', () => {
  const cut = { a: [3, 0] as Vec2, b: [3, 4] as Vec2 }; // left (x < 3) = 12 m², right = 20 m²
  const kitchen = { name: 'Mutfak', roomType: 'KITCHEN' as const };
  const living = { name: 'Salon', roomType: 'LIVING' as const };
  it('layout 1: open kitchen into living gives one zone when a side is the space own function', () => {
    const z = zonesFromCut(FLOOR, cut, { left: kitchen, right: living }, 'LIVING');
    expect(z).toHaveLength(1);
    expect(z[0]).toMatchObject({ name: 'Mutfak', roomType: 'KITCHEN', source: 'SECTION', split: { a: [3, 0], b: [3, 4], side: 1 } });
    expect(polygonArea(z[0]!.polygon)).toBeCloseTo(12, 9);
    const flipped = zonesFromCut(FLOOR, cut, { left: living, right: kitchen }, 'LIVING');
    expect(flipped).toHaveLength(1);
    expect(flipped[0]).toMatchObject({ name: 'Mutfak', split: { side: -1 } });
    expect(polygonArea(flipped[0]!.polygon)).toBeCloseTo(20, 9);
  });
  it('gives two zones otherwise, none for a side without a label, and none when the cut misses', () => {
    const two = zonesFromCut(FLOOR, cut, { left: kitchen, right: living }, 'DINING');
    expect(two.map((z) => z.name)).toEqual(['Mutfak', 'Salon']);
    expect(polygonArea(two[0]!.polygon) + polygonArea(two[1]!.polygon)).toBeCloseTo(32, 9);
    expect(zonesFromCut(FLOOR, cut, { left: kitchen }, 'LIVING').map((z) => z.name)).toEqual(['Mutfak']);
    expect(zonesFromCut(FLOOR, cut, { right: living }, null).map((z) => z.name)).toEqual(['Salon']);
    expect(zonesFromCut(FLOOR, cut, {}, 'LIVING')).toEqual([]);
    expect(zonesFromCut(FLOOR, cut, { left: kitchen, right: living }, null)).toHaveLength(2);
    expect(zonesFromCut(FLOOR, { a: [20, 0], b: [20, 4] }, { left: kitchen, right: living }, null)).toEqual([]);
  });
  it('ids are deterministic, distinct per side and cut; the source parameter is honoured', () => {
    const one = zonesFromCut(FLOOR, cut, { left: kitchen, right: living }, null);
    const again = zonesFromCut(FLOOR, cut, { left: kitchen, right: living }, null, 'USER');
    expect(again.map((z) => z.id)).toEqual(one.map((z) => z.id));
    expect(new Set(one.map((z) => z.id)).size).toBe(2);
    expect(again.every((z) => z.source === 'USER')).toBe(true);
    const other = zonesFromCut(FLOOR, { a: [4, 0], b: [4, 4] }, { left: kitchen }, null);
    expect(one.map((z) => z.id)).not.toContain(other[0]!.id);
    expect(zonesFromCut(FLOOR, cut, { left: kitchen, right: living }, null, 'GEOMETRY')[0]!.source).toBe('GEOMETRY');
  });
  it('the result resolves and validates', () => {
    const z = zonesFromCut(FLOOR, cut, { left: kitchen, right: living }, null);
    expect(resolveZones(FLOOR, z).ok).toBe(true);
  });
});

describe('reflexCuts', () => {
  const L: Vec2[] = [[0, 0], [6, 0], [6, 2], [3, 2], [3, 5], [0, 5]]; // 21 m², reflex vertex (3, 2)
  it('layout 2: an L-shaped living room with a dining corner has two cuts, in a stable order', () => {
    const cuts = reflexCuts(L);
    expect(cuts).toHaveLength(2);
    close([cuts[0]!.a, cuts[0]!.b], [[3, 2], [0, 2]], 1e-9); // the edge (6,2)-(3,2) extended to the left wall
    close([cuts[1]!.a, cuts[1]!.b], [[3, 2], [3, 0]], 1e-9); // the edge (3,2)-(3,5) extended down to the floor edge
    expect(reflexCuts(L)).toEqual(cuts);
  });
  it('is independent of the winding and the start vertex', () => {
    const cw = [...L].reverse();
    expect(reflexCuts(cw)).toHaveLength(2);
    const rotated = [...L.slice(2), ...L.slice(0, 2)];
    expect(reflexCuts(rotated)).toHaveLength(2);
  });
  it('a rectangle has none', () => {
    expect(reflexCuts(FLOOR)).toEqual([]);
  });
  it('moving the reflex vertex by 5 cm keeps the same cuts (vertex within 5 cm, far end within 15 cm)', () => {
    const base = reflexCuts(L);
    for (const [dx, dz] of [[0.05, 0], [-0.05, 0], [0, 0.05], [0, -0.05], [0.05, 0.05], [-0.05, -0.05]] as const) {
      const moved: Vec2[] = L.map((p, i) => (i === 3 ? [p[0] + dx, p[1] + dz] : p));
      const cuts = reflexCuts(moved);
      expect(cuts).toHaveLength(2);
      cuts.forEach((c, i) => {
        expect(Math.abs(c.a[0] - base[i]!.a[0])).toBeLessThanOrEqual(0.05 + 1e-9);
        expect(Math.abs(c.a[1] - base[i]!.a[1])).toBeLessThanOrEqual(0.05 + 1e-9);
        expect(Math.abs(c.b[0] - base[i]!.b[0])).toBeLessThanOrEqual(0.15);
        expect(Math.abs(c.b[1] - base[i]!.b[1])).toBeLessThanOrEqual(0.15);
      });
    }
  });
  it('keeps a cut only when both parts are at least 4 m² and 1.8 m wide', () => {
    // Notch 1.5 m deep: the horizontal cut leaves a 3 x 1.5 m strip (4.5 m² but 1.5 m wide); only the vertical cut stays.
    const narrow = reflexCuts([[0, 0], [6, 0], [6, 3.5], [3, 3.5], [3, 5], [0, 5]]);
    expect(narrow).toHaveLength(1);
    close([narrow[0]!.a, narrow[0]!.b], [[3, 3.5], [3, 0]], 1e-9);
    // A 1.9 x 2 m strip: wide enough but 3.8 m² < 4.
    const small = reflexCuts([[0, 0], [6, 0], [6, 3], [1.9, 3], [1.9, 5], [0, 5]]);
    expect(small).toHaveLength(1);
    close([small[0]!.a, small[0]!.b], [[1.9, 3], [1.9, 0]], 1e-9);
    // A 3 x 1.8 m strip (5.4 m², exactly 1.8 m wide): accepted, so both cuts stay.
    expect(reflexCuts([[0, 0], [6, 0], [6, 3.2], [3, 3.2], [3, 5], [0, 5]])).toHaveLength(2);
  });
  it('layout 3: a corridor widening into a hall has no reflex cut (the corridor is under 1.8 m wide)', () => {
    const hall: Vec2[] = [[0, 0], [8, 0], [8, 3], [5, 3], [5, 1.5], [0, 1.5]];
    expect(reflexCuts(hall)).toEqual([]);
  });
});

describe('layouts with zones', () => {
  it('layout 1: kitchen zone and the living remainder partition the net area', () => {
    const kitchenZone = zonesFromCut(FLOOR, { a: [3, 0], b: [3, 4] }, { left: { name: 'Mutfak', roomType: 'KITCHEN' }, right: { name: 'Salon', roomType: 'LIVING' } }, 'LIVING');
    const zones = ok(resolveZones(FLOOR, kitchenZone));
    expect(zoneAt(FLOOR, zones, [1, 1])).toBe(zones[0]!.id);
    expect(zoneAt(FLOOR, zones, [6, 1])).toBeNull();
    const a = zoneAreas({ floorPolygon: FLOOR, zones });
    expect(a.zones).toEqual([{ id: zones[0]!.id, name: 'Mutfak', roomType: 'KITCHEN', area: expect.closeTo(12, 9) }]);
    expect(a.remainder).toBeCloseTo(20, 9);
    expect(a.net).toBeCloseTo(32, 9);
  });
  it('layout 2: the dining corner of the L-shaped living room', () => {
    const L: Vec2[] = [[0, 0], [6, 0], [6, 2], [3, 2], [3, 5], [0, 5]];
    const [cut] = reflexCuts(L);
    const z = ok(resolveZones(L, zonesFromCut(L, cut!, { left: { name: 'Salon', roomType: 'LIVING' }, right: { name: 'Yemek', roomType: 'DINING' } }, 'LIVING')));
    expect(z).toHaveLength(1);
    expect(z[0]!.name).toBe('Yemek');
    expect(polygonArea(z[0]!.polygon)).toBeCloseTo(9, 9); // 3 x 3 above the cut
    const a = zoneAreas({ floorPolygon: L, zones: z });
    expect(a.remainder).toBeCloseTo(12, 9);
  });
  it('layout 3: a hall zone at the end of a corridor', () => {
    const hall: Vec2[] = [[0, 0], [8, 0], [8, 3], [5, 3], [5, 1.5], [0, 1.5]]; // 7.5 + 9 = 16.5 m²
    const z = zonesFromCut(hall, { a: [5, 0], b: [5, 1.5] }, { left: { name: 'Koridor', roomType: 'HALLWAY' }, right: { name: 'Hol', roomType: 'LIVING' } }, 'HALLWAY');
    expect(z.map((x) => x.name)).toEqual(['Hol']);
    expect(polygonArea(z[0]!.polygon)).toBeCloseTo(9, 9);
    expect(ok(resolveZones(hall, z))).toHaveLength(1);
  });
  it('layout 4: a column and an interior wall are deducted from the zone they stand in, and the sum is the room net area', () => {
    const structures = [
      column('c', 1.5, 1), // 0.16 m² inside the kitchen
      wall('w', 3, 3, 1), // straddles the zone border x = 3: 0.05 m² on each side
      wall('hang', 1, 3.5, 1, { drop: 0.4 }), // hangs from the ceiling: no floor footprint
    ];
    const zones = ok(resolveZones(FLOOR, [zone('k', rect(0, 0, 3, 4), { name: 'Mutfak', roomType: 'KITCHEN' })]));
    const a = zoneAreas({ floorPolygon: FLOOR, structures, zones });
    expect(a.zones[0]!.area).toBeCloseTo(12 - 0.16 - 0.05, 6);
    expect(a.remainder).toBeCloseTo(20 - 0.05, 6);
    expect(a.net).toBeCloseTo(32 - 0.16 - 0.1, 6);
    expect(a.net).toBeCloseTo(roomNetArea(FLOOR, structures, 32), 6);
    expect(a.zones.reduce((s, z) => s + z.area, 0) + a.remainder).toBeCloseTo(roomNetArea(FLOOR, structures, 32), 6);
  });
  it('no zones: the whole net area is the remainder', () => {
    expect(zoneAreas({ floorPolygon: FLOOR })).toEqual({ zones: [], remainder: 32, net: 32 });
  });
});

// Mulberry32: a seeded PRNG, so the generated cases are the same on every run.
const prng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe('property: generated rooms and cuts', () => {
  const cases = Array.from({ length: 30 }, (_, i) => i);
  // Every case runs twice: axis-aligned on a 0.1 m grid, and rotated by a random angle with a sub-mm offset, so that
  // the mm rounding of the zones and the clipping tolerances are exercised against a floor that is not on the grid.
  const runCase = (i: number, rotated: boolean) => {
    const rnd = prng(1000 + i);
    const between = (lo: number, hi: number) => Math.round((lo + rnd() * (hi - lo)) * 10) / 10;
    const theta = rotated ? 0.2 + rnd() * 2.5 : 0;
    const [tx, tz] = rotated ? [0.0003 + rnd() * 3, 0.0004 + rnd() * 3] : [0, 0];
    const T = ([x, z]: Vec2): Vec2 => [x * Math.cos(theta) - z * Math.sin(theta) + tx, x * Math.sin(theta) + z * Math.cos(theta) + tz];
    const structures = [column('c', ...T([1, 1]))];
    let floor: Vec2[];
    let zones: RoomZone[];
    const names = [{ name: 'A', roomType: 'KITCHEN' as const }, { name: 'B', roomType: 'LIVING' as const }];
    const spaceType = rnd() < 0.5 ? 'LIVING' : null;
    if (i % 2 === 0) {
      // Rectangle: the left of a vertical cut is A, the right is B (the space's own function when spaceType is LIVING).
      const W = between(6, 12);
      const H = between(5, 8);
      floor = rect(0, 0, W, H).map(T);
      const x1 = between(2.2, W - 4.2);
      const z2 = between(2, H - 0.5);
      zones = zonesFromCut(floor, { a: T([x1, 0]), b: T([x1, H]) }, { left: names[0], right: names[1] }, spaceType);
      // One zone left of the cut: a second one below z2 on the other side, reduced by the first. Two zones cover the floor.
      if (zones.length === 1) zones.push(zone('h', floor, { name: 'H', split: { a: T([0, z2]), b: T([W, z2]), side: -1 } }));
    } else {
      // L-shape: one of its reflex cuts.
      const W = between(6, 10);
      const H = between(6, 10);
      const nw = between(2, W - 2.5);
      const nh = between(2, H - 2.5);
      floor = [[0, 0], [W, 0], [W, H - nh], [W - nw, H - nh], [W - nw, H], [0, H]].map((p) => T(p as Vec2));
      const cuts = reflexCuts(floor);
      expect(cuts.length).toBeGreaterThan(0);
      zones = zonesFromCut(floor, cuts[i % cuts.length]!, { left: names[0], right: names[1] }, spaceType);
    }
    const r = resolveZones(floor, zones);
    if (!r.ok) throw new Error(`${r.reason} (zone ${r.index})`);
    for (let a = 0; a < r.zones.length; a++) {
      for (let b = a + 1; b < r.zones.length; b++) {
        // Beyond rounding slivers (thinner than 2 mm) the zones must not overlap; the raw overlap is only rounding noise.
        expect(zoneOverlapArea(r.zones[a]!.polygon, r.zones[b]!.polygon)).toBeLessThanOrEqual(ZONE_LIMITS.overlapTolerance);
        expect(polygonIntersectionArea(r.zones[a]!.polygon, r.zones[b]!.polygon)).toBeLessThanOrEqual(5e-3);
      }
    }
    const net = roomNetArea(floor, structures, polygonArea(floor));
    const areas = zoneAreas({ floorPolygon: floor, structures, zones: r.zones });
    expect(areas.net).toBeCloseTo(net, 9);
    expect(areas.zones.reduce((s, z) => s + z.area, 0) + areas.remainder).toBeCloseTo(net, 6);
    expect(areas.remainder).toBeGreaterThanOrEqual(0);
  };
  it.each(cases)('case %i: zone areas plus remainder equal the net area, and zones do not overlap', (i) => runCase(i, false));
  it.each(cases)('case %i rotated: the same on a floor off the mm grid', (i) => runCase(i, true));
});
