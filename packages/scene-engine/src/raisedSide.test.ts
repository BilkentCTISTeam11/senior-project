import { describe, expect, it } from 'vitest';
import { type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { deriveSplitRegion } from './ceilingSplit';
import { validateCeilingAreas } from './ceilingAreas';
import { extrudeRoom, type MeshData } from './extrude';
import { stepEdges, wallFloorProfile, raisedRiserSegments } from './floorProfile';
import { polygonsOverlap, polygonsOverlapArea } from './geometry';
import { openingsBelowRaisedFloor } from './openingsBelowRaisedFloor';
import { polygonArea } from './polygon';
import { floorElevationAt, footprintTouchesBothLevels, validateRaisedAreas } from './raisedAreas';
import { cutRoomFloor } from './stairwell';
import { validateStructures } from './structures';

const ROOM: Vec2[] = [
  [0, 0],
  [5, 0],
  [5, 4],
  [0, 4],
];

type Raised = RoomDocument['raisedAreas'][number];

/** A raised side as the server stores it: derived polygon and its bounding rectangle. */
function sideArea(
  floorPolygon: Vec2[],
  split: { a: Vec2; b: Vec2; side: 1 | -1 },
  elevation = 0.3,
  snap = false,
): Raised {
  const r = deriveSplitRegion(floorPolygon, split);
  if (!r.ok) throw new Error(r.reason);
  const polygon = snap ? r.polygon.map(([x, z]) => [Math.round(x * 1e6) / 1e6, Math.round(z * 1e6) / 1e6] as Vec2) : r.polygon;
  const xs = polygon.map((p) => p[0]);
  const zs = polygon.map((p) => p[1]);
  return {
    id: 'side',
    x: Math.min(...xs),
    z: Math.min(...zs),
    width: Math.max(...xs) - Math.min(...xs),
    depth: Math.max(...zs) - Math.min(...zs),
    elevation,
    polygon,
    split,
  };
}

function roomWith(raisedAreas: Raised[], extra: Partial<RoomDocument> = {}): RoomDocument {
  return {
    schemaVersion: 1,
    source: 'CONFIGURATOR_POLYGON',
    originClass: 'C',
    floorPolygon: ROOM,
    ceilingHeight: 2.7,
    openings: [],
    capturedObjects: [],
    raisedAreas,
    ceilingAreas: [],
    ...extra,
  } as RoomDocument;
}

// Line from (1,0) to (3.667,4); the lower-right piece (side -1) is the raised one.
const SPLIT = { a: [1, 0] as Vec2, b: [3, 3] as Vec2, side: -1 as const };
const area = sideArea(ROOM, SPLIT);
const room = roomWith([area]);
const codes = (r: RoomDocument) => validateRaisedAreas(r).map((i) => i.code);

describe('polygonsOverlap (LV-4m)', () => {
  const square = (x: number, z: number, s: number): Vec2[] => [
    [x, z],
    [x + s, z],
    [x + s, z + s],
    [x, z + s],
  ];
  const lShape: Vec2[] = [
    [0, 0],
    [6, 0],
    [6, 2],
    [2, 2],
    [2, 6],
    [0, 6],
  ];
  it('finds overlap of convex shapes and ignores edge-only contact', () => {
    expect(polygonsOverlap(square(0, 0, 2), square(1, 1, 2))).toBe(true);
    expect(polygonsOverlap(square(0, 0, 2), square(2, 0, 2))).toBe(false);
    expect(polygonsOverlap(square(0, 0, 2), square(2, 2, 1))).toBe(false); // corner contact
    expect(polygonsOverlap(square(0, 0, 2), square(5, 5, 1))).toBe(false);
  });
  it('is concave-safe: a shape inside the notch of an L does not overlap it', () => {
    expect(polygonsOverlap(lShape, square(3, 3, 2))).toBe(false);
    expect(polygonsOverlap(lShape, square(1, 1, 3))).toBe(true);
    expect(polygonsOverlap(square(3, 3, 2), lShape)).toBe(false);
  });
  it('does not depend on winding and reports the area', () => {
    const cw = [...square(1, 1, 2)].reverse();
    expect(polygonsOverlap(cw, square(0, 0, 2))).toBe(true);
    expect(polygonsOverlapArea(cw, square(0, 0, 2))).toBeCloseTo(1, 9);
    expect(polygonsOverlapArea(lShape, square(1, 1, 3))).toBeCloseTo(5, 9); // 3 in the bottom bar + 2 in the arm
  });
});

describe('validateRaisedAreas with a split (LV-4m)', () => {
  it('accepts a valid raised side, snapped or not', () => {
    expect(codes(room)).toEqual([]);
    expect(validateRaisedAreas(roomWith([sideArea(ROOM, { a: [0, 1], b: [3, 4], side: 1 })]))).toEqual([]);
  });
  it('rejects a polygon without a split at a cap of 1; LV-8a accepts it as a free polygon with the default caps or allowFreePolygons', () => {
    const { split: _split, ...noSplit } = area;
    expect(validateRaisedAreas(roomWith([noSplit]), { raisedMax: 1 }).map((i) => i.code)).toContain('RAISED_POLYGON_UNSUPPORTED');
    expect(validateRaisedAreas(roomWith([noSplit]))).toEqual([]);
    expect(validateRaisedAreas(roomWith([noSplit]), { allowFreePolygons: true })).toEqual([]);
  });
  it('reports one RAISED_SPLIT_INVALID for a short line, a line outside the room and a tiny piece', () => {
    for (const split of [
      { a: [1, 1] as Vec2, b: [1.05, 1.05] as Vec2, side: 1 as const },
      { a: [7, 7] as Vec2, b: [8, 8] as Vec2, side: 1 as const },
      { a: [0, 0.1] as Vec2, b: [0.1, 0] as Vec2, side: 1 as const },
    ]) {
      const bad = { ...area, split };
      expect(validateRaisedAreas(roomWith([bad])).map((i) => i.code)).toEqual(['RAISED_SPLIT_INVALID']);
    }
  });
  it('reports one RAISED_POLYGON_INVALID for a bounding box mismatch', () => {
    expect(validateRaisedAreas(roomWith([{ ...area, width: area.width + 0.01 }])).map((i) => i.code)).toEqual([
      'RAISED_POLYGON_INVALID',
    ]);
  });
  it('keeps the elevation range and headroom rules', () => {
    expect(codes(roomWith([{ ...area, elevation: 1 }]))).toEqual(['RAISED_HEADROOM']);
    expect(codes(roomWith([{ ...area, elevation: 1.5 }]))).toContain('RAISED_ELEVATION_RANGE');
  });
  it('rejects a polygon that is not the region of its split, and a split without a polygon', () => {
    const shifted = { ...area, polygon: area.polygon!.map(([x, z]) => [x + 1, z] as Vec2), x: area.x + 1 };
    expect(codes(roomWith([shifted]))).toEqual(['RAISED_POLYGON_INVALID']);
    const { polygon: _polygon, ...noPolygon } = area;
    expect(codes(roomWith([noPolygon]))).toEqual(['RAISED_POLYGON_INVALID']);
    const other = sideArea(ROOM, { a: [0, 1], b: [3, 4], side: 1 });
    expect(codes(roomWith([{ ...area, polygon: other.polygon, x: other.x, z: other.z, width: other.width, depth: other.depth }]))).toEqual([
      'RAISED_POLYGON_INVALID',
    ]);
  });
});

describe('floorElevationAt with a raised side', () => {
  it('reads both sides of a diagonal line and counts the line as raised', () => {
    expect(floorElevationAt(room, 4, 0.5)).toBe(0.3);
    expect(floorElevationAt(room, 0.5, 3)).toBe(0);
    expect(floorElevationAt(room, 2, 1.5)).toBeCloseTo(0.3, 9); // on the line (1,0)-(3,3)
    expect(floorElevationAt(room, 1.9, 1.5)).toBe(0);
  });
  it('keeps the inclusive box test for a rectangle', () => {
    const rect = { raisedAreas: [{ id: 'r', x: 1, z: 1, width: 1, depth: 1, elevation: 0.4 }] };
    expect(floorElevationAt(rect, 1, 1)).toBe(0.4);
    expect(floorElevationAt(rect, 2, 2)).toBe(0.4);
    expect(floorElevationAt(rect, 2.001, 2)).toBe(0);
  });
});

describe('footprintTouchesBothLevels with a raised side', () => {
  const fp = (cx: number, cz: number, w = 0.6, d = 0.6, rotationY = 0) => ({ cx, cz, width: w, depth: d, rotationY });
  it('is false wholly on either side and true when straddling', () => {
    expect(footprintTouchesBothLevels(room, fp(4.2, 1))).toBe(false);
    expect(footprintTouchesBothLevels(room, fp(0.6, 3))).toBe(false);
    expect(footprintTouchesBothLevels(room, fp(2, 1.5))).toBe(true);
  });
  it('lets a rotated item sit flush against the diagonal line from both sides (2 mm), not 5 mm into it', () => {
    // Local X along the line (3 over 2 -> unit direction), local Z the normal.
    const len = Math.hypot(2, 3);
    const dir: Vec2 = [2 / len, 3 / len];
    const n: Vec2 = [dir[1], -dir[0]]; // into the raised (lower-right) side
    const rot = -Math.atan2(dir[1], dir[0]); // local X (cos, -sin) = dir
    const m: Vec2 = [2, 1.5]; // on the line
    const centre = (k: number): [number, number] => [m[0] + n[0] * k, m[1] + n[1] * k];
    const half = 0.3;
    for (const sign of [1, -1]) {
      const flush = centre(sign * (half - 0.001));
      expect(footprintTouchesBothLevels(room, fp(flush[0], flush[1], 0.6, 0.6, rot))).toBe(false);
      const deep = centre(sign * (half - 0.005));
      expect(footprintTouchesBothLevels(room, fp(deep[0], deep[1], 0.6, 0.6, rot))).toBe(true);
    }
  });
  it('handles an L-shaped region with a footprint across the notch', () => {
    const l: Raised = {
      id: 'l',
      x: 0,
      z: 0,
      width: 4,
      depth: 4,
      elevation: 0.3,
      polygon: [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]],
      split: { a: [0, 0], b: [1, 1], side: 1 }, // hand-made region: a polygon counts only with a split
    };
    const lr = { raisedAreas: [l] };
    expect(footprintTouchesBothLevels(lr, fp(1, 3, 0.6, 0.6))).toBe(false); // wholly in the arm
    expect(footprintTouchesBothLevels(lr, fp(3, 3, 0.8, 0.8))).toBe(false); // wholly in the notch (low)
    expect(footprintTouchesBothLevels(lr, fp(2, 2, 1, 1))).toBe(true); // across the notch
  });
});

function meshAreaXZ(m: MeshData): number {
  let total = 0;
  for (let i = 0; i < m.indices.length; i += 3) {
    const p = [0, 1, 2].map((k) => {
      const v = m.indices[i + k]! * 3;
      return [m.positions[v]!, m.positions[v + 2]!] as const;
    });
    total += Math.abs((p[1]![0] - p[0]![0]) * (p[2]![1] - p[0]![1]) - (p[1]![1] - p[0]![1]) * (p[2]![0] - p[0]![0])) / 2;
  }
  return total;
}

describe('extrudeRoom and floor profile for a raised side', () => {
  const geo = extrudeRoom(room);
  it('builds a top of the region area and one riser along the cut, none on walls', () => {
    expect(geo.raisedTops).toHaveLength(1);
    expect(meshAreaXZ(geo.raisedTops[0]!)).toBeCloseTo(polygonArea(area.polygon!), 4);
    expect(geo.raisedRisers).toHaveLength(1);
    const segs = raisedRiserSegments(ROOM, room.raisedAreas);
    expect(segs).toHaveLength(1);
    const cut = deriveSplitRegion(ROOM, SPLIT);
    if (!cut.ok) throw new Error('split');
    expect(segs[0]!.to - segs[0]!.from).toBeCloseTo(Math.hypot(cut.cut[1][0] - cut.cut[0][0], cut.cut[1][1] - cut.cut[0][1]), 6);
  });
  it('stepEdges equals the risers and ends at the two wall points', () => {
    const edges = stepEdges(room);
    expect(edges).toHaveLength(1);
    const cut = deriveSplitRegion(ROOM, SPLIT);
    if (!cut.ok) throw new Error('split');
    const ends = [edges[0]!.a, edges[0]!.b].sort((p, q) => p[1] - q[1]);
    const want = [...cut.cut].sort((p, q) => p[1] - q[1]);
    for (let i = 0; i < 2; i++) {
      expect(ends[i]![0]).toBeCloseTo(want[i]![0], 6);
      expect(ends[i]![1]).toBeCloseTo(want[i]![1], 6);
    }
    expect(edges[0]).toMatchObject({ yLow: 0, yHigh: 0.3, sourceId: 'side' });
  });
  for (const snap of [false, true]) {
    it(`wallFloorProfile has a STEP at each wall point${snap ? ' with the polygon snapped to 1e-6' : ''}`, () => {
      const r = roomWith([sideArea(ROOM, SPLIT, 0.3, snap)]);
      const cut = deriveSplitRegion(ROOM, SPLIT);
      if (!cut.ok) throw new Error('split');
      const bottom = wallFloorProfile(r, 0); // (0,0) -> (5,0), x = s
      const steps0 = bottom.spans.filter((s) => s.kind === 'STEP');
      expect(steps0).toHaveLength(1);
      expect(steps0[0]).toMatchObject({ y0: 0, y1: 0.3 });
      expect((steps0[0] as { s: number }).s).toBeCloseTo(1, 4);
      const top = wallFloorProfile(r, 2); // (5,4) -> (0,4)
      const steps2 = top.spans.filter((s) => s.kind === 'STEP');
      expect(steps2).toHaveLength(1);
      expect(steps2[0]).toMatchObject({ y0: 0.3, y1: 0 });
      const xTop = Math.max(cut.cut[0][0], cut.cut[1][0]);
      expect((steps2[0] as { s: number }).s).toBeCloseTo(5 - xTop, 4);
      expect(wallFloorProfile(r, 1).spans.filter((s) => s.kind === 'STEP')).toHaveLength(0);
      expect(wallFloorProfile(r, 3).spans.filter((s) => s.kind === 'STEP')).toHaveLength(0);
    });
  }
});

describe('readers over a concave raised side', () => {
  const l: Raised = {
    id: 'l',
    x: 0,
    z: 0,
    width: 6,
    depth: 6,
    elevation: 0.3,
    polygon: [[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6]],
    split: { a: [0, 0], b: [1, 1], side: 1 }, // hand-made region: a polygon counts only with a split
  };
  const big = roomWith([l], { floorPolygon: [[0, 0], [6, 0], [6, 6], [0, 6]] });
  it('finds the ceiling headroom conflict over the raised part but not in the notch', () => {
    const drop = (x: number, z: number, w: number) => ({ id: 'c', x, z, width: w, depth: w, elevation: 0.9 });
    const over = validateCeilingAreas({ ...big, ceilingAreas: [drop(0.2, 0.2, 0.5)] }).map((i) => i.code);
    expect(over).toContain('CEILING_FLOOR_HEADROOM_CONFLICT');
    const notch = validateCeilingAreas({ ...big, ceilingAreas: [drop(3, 3, 2)] }).map((i) => i.code);
    expect(notch).not.toContain('CEILING_FLOOR_HEADROOM_CONFLICT');
  });
  it('gives a hanging wall in the notch no STRUCTURE_DROP_HEADROOM, and one over the raised part does', () => {
    const wall = (id: string, x: number, z: number) => ({
      id,
      kind: 'WALL' as const,
      shape: 'RECT' as const,
      x,
      z,
      width: 1,
      depth: 0.1,
      rotationY: 0,
      drop: 0.8,
    });
    const notch = validateStructures({ ...big, structures: [wall('n', 3.2, 3.2)] }).map((i) => i.code);
    expect(notch).not.toContain('STRUCTURE_DROP_HEADROOM');
    const over = validateStructures({ ...big, structures: [wall('o', 1, 1)] }).map((i) => i.code);
    expect(over).toContain('STRUCTURE_DROP_HEADROOM');
  });
});

describe('stairwell cut over a diagonal raised side', () => {
  it('cuts the raised top by the opening and keeps its outline otherwise', () => {
    const geo = extrudeRoom(room);
    const ring: Vec2[] = [[3.5, 1], [4.5, 1], [4.5, 2], [3.5, 2]];
    const result = cutRoomFloor({
      floorPolygon: ROOM,
      opening: [ring],
      raisedAreas: room.raisedAreas,
      raisedTops: geo.raisedTops,
      raisedRisers: geo.raisedRisers,
    });
    expect(result).not.toBeNull();
    expect(meshAreaXZ(result!.raisedTops[0]!)).toBeCloseTo(polygonArea(area.polygon!) - 1, 4);
    expect(result!.raisedRisers).toHaveLength(1);
  });
});

describe('openingsBelowRaisedFloor', () => {
  const door = (id: string, wallIndex: number, offset: number, width = 0.9, sillHeight = 0) => ({
    id,
    wallIndex,
    type: 'DOOR' as const,
    width,
    height: 2.1,
    sillHeight,
    offset,
    swing: 'NONE' as const,
  });
  const withOpenings = roomWith([area], {
    openings: [
      door('raised', 1, 1),
      door('low', 3, 1),
      door('across', 0, 0.5, 1),
      door('lowEnd', 0, 0, 0.9),
      door('sill', 1, 1, 0.9, 0.3),
    ],
  });
  it('reports doors on the raised side and on a wall crossing the line only', () => {
    const found = openingsBelowRaisedFloor(withOpenings);
    expect(found.map((f) => f.openingId).sort()).toEqual(['across', 'raised']);
    expect(found.every((f) => Math.abs(f.floorHeight - 0.3) < 1e-9)).toBe(true);
  });
  it('is empty without raised areas', () => {
    expect(openingsBelowRaisedFloor({ ...withOpenings, raisedAreas: [] })).toEqual([]);
  });
});
