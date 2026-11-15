import { describe, expect, it } from 'vitest';
import { type CeilingArea, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { deriveSplitRegion } from './ceilingSplit';
import {
  ceilingAreaOutline,
  ceilingElevationAt,
  validateCeilingAreas,
} from './ceilingAreas';
import { validateRaisedAreas } from './raisedAreas';
import { polygonArea, validatePolygon } from './polygon';
import { extrudeRoom } from './extrude';
import { pinnedHeight } from './mountRules';

const rect: Vec2[] = [
  [0, 0],
  [4, 0],
  [4, 3],
  [0, 3],
];
// L-shape: 4x4 square with the upper-right 2x2 removed. Area 12.
const ell: Vec2[] = [
  [0, 0],
  [4, 0],
  [4, 2],
  [2, 2],
  [2, 4],
  [0, 4],
];
// U-shape: two 1x3 arms joined at the bottom. A horizontal line at z=2 crosses both arms.
const uShape: Vec2[] = [
  [0, 0],
  [3, 0],
  [3, 3],
  [2, 3],
  [2, 1],
  [1, 1],
  [1, 3],
  [0, 3],
];

const area = (poly: readonly Vec2[]) => polygonArea(poly);

describe('deriveSplitRegion (LV-5c)', () => {
  it('splits a rectangle along a diagonal and picks the side by sign', () => {
    const split = { a: [0, 0] as Vec2, b: [4, 3] as Vec2 };
    const pos = deriveSplitRegion(rect, { ...split, side: 1 });
    const neg = deriveSplitRegion(rect, { ...split, side: -1 });
    expect(pos.ok && neg.ok).toBe(true);
    if (!pos.ok || !neg.ok) return;
    expect(area(pos.polygon)).toBeCloseTo(6, 6);
    expect(area(neg.polygon)).toBeCloseTo(6, 6);
    // cross(b - a, p - a) > 0 for p = (0, 3): (4*3 - 3*0) = 12 > 0
    expect(pos.polygon.some(([x, z]) => x === 0 && z === 3)).toBe(true);
    expect(neg.polygon.some(([x, z]) => x === 4 && z === 0)).toBe(true);
  });

  it('extends a short a-b along the line to the walls', () => {
    const r = deriveSplitRegion(rect, { a: [1, 1], b: [2, 1], side: 1 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(area(r.polygon)).toBeCloseTo(8, 6); // z > 1 side: 4 x 2
  });

  it('cuts an L-shape across one arm only', () => {
    // Vertical line x = 1 crosses the whole L (z 0..4): one piece each side.
    const r = deriveSplitRegion(ell, { a: [1, 1], b: [1, 2], side: -1 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // cross((0,1), p - a) = 0*(pz-1) - 1*(px-1) = 1 - px > 0 for px < 1; side -1 is the x > 1 side.
    expect(area(r.polygon)).toBeCloseTo(8, 6);
    expect(r.restArea).toBeCloseTo(4, 6);
  });

  it('cuts an L-shape arm with a line that the room only partly contains', () => {
    // Horizontal line z = 3 only exists in the vertical arm (x 0..2).
    const r = deriveSplitRegion(ell, { a: [0.5, 3], b: [1.5, 3], side: 1 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(area(r.polygon)).toBeCloseTo(2, 6); // cross((1,0), p-a) = pz-3 > 0: the top 2x1 strip
    expect(r.restArea).toBeCloseTo(10, 6);
  });

  it('only drops the piece around the midpoint when the infinite line cuts two pieces', () => {
    // z = 2 crosses both arms of the U; the midpoint sits in the left arm.
    const r = deriveSplitRegion(uShape, { a: [0.2, 2], b: [0.8, 2], side: 1 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Left arm above z = 2: 1 x 1. The right arm above z = 2 stays at full height.
    expect(area(r.polygon)).toBeCloseTo(1, 6);
    expect(r.polygon.every(([x]) => x <= 1 + 1e-9)).toBe(true);
    expect(area(r.polygon) + r.restArea).toBeCloseTo(area(uShape), 6);
  });

  it('ends the cut where the line touches a reflex vertex, on both sides', () => {
    const lRoom: Vec2[] = [
      [0, 0],
      [6, 0],
      [6, 2],
      [2, 2],
      [2, 6],
      [0, 6],
    ];
    // The line x + z = 4 runs from (0,4) to (2,2), touches the reflex corner (2,2) and goes on to (4,0).
    const upper = deriveSplitRegion(lRoom, { a: [0.5, 3.5], b: [1.5, 2.5], side: 1 });
    const lower = deriveSplitRegion(lRoom, { a: [0.5, 3.5], b: [1.5, 2.5], side: -1 });
    expect(upper.ok && lower.ok).toBe(true);
    if (!upper.ok || !lower.ok) return;
    expect(upper.cut.map((p) => p.map((n) => Math.round(n * 1e6) / 1e6)).sort()).toEqual([
      [0, 4],
      [2, 2],
    ]);
    expect(area(upper.polygon)).toBeCloseTo(6, 6); // the trapezoid in the upper arm
    expect(upper.restArea).toBeCloseTo(14, 6);
    expect(area(lower.polygon)).toBeCloseTo(14, 6);
    expect(lower.restArea).toBeCloseTo(6, 6);
    // The far half of the line (2,2)-(4,0) is not part of the cut.
    expect(upper.polygon.every(([x]) => x <= 2 + 1e-9)).toBe(true);
  });

  it('rejects a midpoint outside the room and degenerate lines', () => {
    expect(deriveSplitRegion(ell, { a: [3, 3], b: [3.5, 3.5], side: 1 }).ok).toBe(false);
    expect(deriveSplitRegion(rect, { a: [1, 1], b: [1, 1], side: 1 }).ok).toBe(false);
    // Along a wall: no interior segment.
    expect(deriveSplitRegion(rect, { a: [1, 0], b: [2, 0], side: 1 }).ok).toBe(false);
    // Entirely outside.
    expect(deriveSplitRegion(rect, { a: [5, 5], b: [6, 6], side: 1 }).ok).toBe(false);
  });

  it('is independent of the polygon winding', () => {
    const cw = [...rect].reverse();
    const r = deriveSplitRegion(cw, { a: [0, 0], b: [4, 3], side: 1 });
    expect(r.ok && Math.abs(area(r.polygon) - 6) < 1e-6).toBe(true);
  });
});

const baseRoom: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_POLYGON',
  originClass: 'C',
  floorPolygon: rect,
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const stepArea = (overrides: Partial<CeilingArea> = {}): CeilingArea => ({
  id: 'step',
  x: 0,
  z: 0,
  width: 4,
  depth: 3,
  elevation: 0.3,
  polygon: [
    [0, 0],
    [4, 3],
    [0, 3],
  ],
  split: { a: [0, 0], b: [4, 3], side: 1 },
  ...overrides,
});
const withStep = (a: CeilingArea, extra: Partial<RoomDocument> = {}): RoomDocument => ({
  ...baseRoom,
  ceilingAreas: [a],
  ...extra,
});
const codes = (r: RoomDocument) => validateCeilingAreas(r).map((i) => i.code);

describe('ceiling step validation and queries (LV-5c)', () => {
  it('returns the polygon, or the rectangle corners, as the outline', () => {
    expect(ceilingAreaOutline(stepArea())).toEqual(stepArea().polygon);
    expect(ceilingAreaOutline({ x: 1, z: 2, width: 3, depth: 4 })).toEqual([
      [1, 2],
      [4, 2],
      [4, 6],
      [1, 6],
    ]);
  });

  it('rejects a polygon whose rectangle is not its bounding box', () => {
    const square: Vec2[] = [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ];
    const big = { floorPolygon: [[0, 0], [5, 0], [5, 5], [0, 5]] as Vec2[] };
    const bad = withStep(stepArea({ split: undefined, polygon: square, width: 2, depth: 4 }), big);
    expect(codes(bad)).toContain('CEILING_POLYGON_INVALID');
    expect(codes(withStep(stepArea({ split: undefined, polygon: square, width: 4, depth: 4 }), big))).toEqual([]);
    // Only the outline counts for a point query, not the stale rectangle.
    expect(ceilingElevationAt(bad, 3, 3)).toBeCloseTo(2.4, 9);
  });

  it('rejects a zero-width spike in an outline', () => {
    const spike: Vec2[] = [
      [0, 0],
      [4, 0],
      [2, 0],
      [2, 3],
    ];
    expect(validatePolygon(spike).length).toBeGreaterThan(0);
  });

  it('accepts a valid diagonal step', () => {
    expect(codes(withStep(stepArea()))).toEqual([]);
  });

  it('flags an invalid split, a too-short line and a one-sided sliver', () => {
    expect(
      codes(withStep(stepArea({ split: { a: [5, 5], b: [6, 6], side: 1 } }))),
    ).toContain('CEILING_SPLIT_INVALID');
    expect(
      codes(withStep(stepArea({ split: { a: [1, 1], b: [1.05, 1], side: 1 } }))),
    ).toContain('CEILING_SPLIT_INVALID');
    // Cut 2 cm from the wall: the lower piece is below 0.05 m².
    expect(
      codes(withStep(stepArea({ split: { a: [0, 0.01], b: [4, 0.01], side: -1 } }))),
    ).toContain('CEILING_SPLIT_INVALID');
  });

  it('flags an invalid polygon', () => {
    const bowtie: Vec2[] = [
      [0, 0],
      [2, 2],
      [2, 0],
      [0, 2],
    ];
    expect(codes(withStep(stepArea({ split: undefined, polygon: bowtie })))).toContain(
      'CEILING_POLYGON_INVALID',
    );
    const tiny: Vec2[] = [
      [0, 0],
      [0.1, 0],
      [0, 0.1],
    ];
    expect(codes(withStep(stepArea({ split: undefined, polygon: tiny })))).toContain(
      'CEILING_POLYGON_INVALID',
    );
  });

  it('checks containment against the true outline in an L-shaped room', () => {
    const inArm: Vec2[] = [
      [0, 0],
      [1, 0],
      [0, 1],
    ];
    const room = { floorPolygon: ell };
    // Fits the L, though its bounding box could not tell.
    expect(
      codes(
        withStep(stepArea({ split: undefined, polygon: inArm, width: 1, depth: 1 }), room),
      ),
    ).toEqual([]);
    // Bounding box inside the L's bounding box, but the triangle pokes into the missing corner.
    const notch: Vec2[] = [
      [1, 1],
      [3, 3],
      [1, 3],
    ];
    expect(
      codes(
        withStep(
          stepArea({ split: undefined, polygon: notch, x: 1, z: 1, width: 2, depth: 2 }),
          room,
        ),
      ),
    ).toContain('CEILING_AREA_OUTSIDE');
  });

  it('checks the headroom where the polygon overlaps a raised floor, and not outside it', () => {
    const raised = (x: number, z: number) => ({
      id: 'r',
      x,
      z,
      width: 1,
      depth: 1,
      elevation: 0.5,
    });
    // Polygon is the triangle above the diagonal (z >= 0.75 x). Drop 0.3 + raised 0.5 leaves 1.9.
    const tight = { ceilingHeight: 2.4, raisedAreas: [raised(0, 2)] };
    expect(codes(withStep(stepArea({ elevation: 0.3 }), tight))).toContain(
      'CEILING_FLOOR_HEADROOM_CONFLICT',
    );
    // A rectangle that lies entirely under the diagonal (empty overlap): no conflict.
    const clear = { ceilingHeight: 2.4, raisedAreas: [raised(3, 0)] };
    expect(codes(withStep(stepArea({ elevation: 0.3 }), clear))).not.toContain(
      'CEILING_FLOOR_HEADROOM_CONFLICT',
    );
  });

  // LV-8a: a free polygon stays unsupported at the shipped caps; it validates only with N > 1 caps or `allowFreePolygons`.
  it('rejects a polygon on a raised area at the shipped caps and accepts it when free polygons are allowed (LV-8a)', () => {
    const roomWithPolygon = {
      floorPolygon: rect,
      ceilingHeight: 2.7,
      raisedAreas: [
        {
          id: 'r',
          x: 0,
          z: 0,
          width: 1,
          depth: 1,
          elevation: 0.1,
          polygon: [
            [0, 0],
            [1, 0],
            [0, 1],
          ],
        },
      ],
    };
    expect(validateRaisedAreas(roomWithPolygon, { raisedMax: 1 }).map((i) => i.code)).toContain('RAISED_POLYGON_UNSUPPORTED');
    expect(validateRaisedAreas(roomWithPolygon)).toEqual([]);
    expect(validateRaisedAreas(roomWithPolygon, { allowFreePolygons: true })).toEqual([]);
    expect(validateRaisedAreas(roomWithPolygon, { raisedMax: 32 })).toEqual([]);
  });

  it('gives the dropped height on the lower side of the line only', () => {
    const room = withStep(stepArea());
    expect(ceilingElevationAt(room, 1, 2.5)).toBeCloseTo(2.4, 9); // above the diagonal
    expect(ceilingElevationAt(room, 3, 0.5)).toBe(2.7); // below it, inside the bounding box
    expect(ceilingElevationAt(room, 3, 0.5)).not.toBe(2.4);
  });

  it('lets the positioned step win over the frame band it crosses', () => {
    const room = withStep(stepArea(), {
      ceilingFrame: { width: 0.5, elevation: 0.1 },
    });
    expect(ceilingElevationAt(room, 0.2, 2.9)).toBeCloseTo(2.4, 9); // in the band and the step
    expect(ceilingElevationAt(room, 3.8, 0.1)).toBeCloseTo(2.6, 9); // in the band only
  });

  it('holds an item straddling the line to the lower ceiling (mountRules)', () => {
    const room = withStep(stepArea());
    const spotLike = { width: 0.6, depth: 0.6, height: 0.5, fixtureType: 'SPOT', categorySlug: 'x' };
    const at = (x: number, z: number) => ({
      id: 'i',
      productId: 'p',
      variantId: null,
      assetVersion: 1,
      position: { x, y: 0, z },
      rotationY: 0,
      anchor: 'CEILING' as const,
      origin: 'MANUAL' as const,
    });
    // Centre on the high side but a corner over the dropped side.
    const centreHigh = pinnedHeight(room, at(2, 1.5 - 0.01), spotLike);
    expect(centreHigh).toBeCloseTo(2.4 - 0.5, 6);
    expect(pinnedHeight(room, at(3, 0.5), spotLike)).toBeCloseTo(2.7 - 0.5, 6);
  });

  it('extrudes a clockwise polygon the same as a counter-clockwise one', () => {
    const cw = stepArea({ polygon: [...stepArea().polygon!].reverse() });
    const geo = extrudeRoom(withStep(cw));
    expect(geo.droppedCeilingTops.reduce((sum, m) => sum + meshArea(m), 0)).toBeCloseTo(6, 4);
    expect(geo.droppedCeilingRisers).toHaveLength(1);
  });

  it('triangulates the underside of a non-convex dropped polygon to its exact area', () => {
    // An L-shaped soffit, area 3, in a 4x4 room.
    const ellArea: Vec2[] = [
      [0, 0],
      [2, 0],
      [2, 1],
      [1, 1],
      [1, 2],
      [0, 2],
    ];
    const room = withStep(
      stepArea({ split: undefined, polygon: ellArea, x: 0, z: 0, width: 2, depth: 2 }),
      { floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]] },
    );
    expect(codes(room)).toEqual([]);
    const geo = extrudeRoom(room);
    expect(geo.droppedCeilingTops.reduce((sum, m) => sum + meshArea(m), 0)).toBeCloseTo(3, 4);
  });

  it('keeps both the riser and the frame when the diagonal crosses the frame band', () => {
    const room = withStep(stepArea(), { ceilingFrame: { width: 0.5, elevation: 0.1 } });
    // Band-only, step-only and neither/both sides of the diagonal.
    expect(ceilingElevationAt(room, 3.8, 0.1)).toBeCloseTo(2.6, 9);
    expect(ceilingElevationAt(room, 0.2, 2.9)).toBeCloseTo(2.4, 9);
    expect(ceilingElevationAt(room, 2, 1.5 + 0.5)).toBeCloseTo(2.4, 9); // above the line, in the open centre
    expect(ceilingElevationAt(room, 2, 1.5 - 0.5)).toBe(2.7); // below it, in the open centre
    const geo = extrudeRoom(room);
    expect(geo.droppedCeilingRisers.length).toBeGreaterThan(0);
    expect(geo.ceilingFrameTops.length).toBeGreaterThan(0);
    expect(geo.ceilingFrameRisers.length).toBeGreaterThan(0);
  });

  it('extrudes one diagonal face and an underside equal to the polygon area', () => {
    const geo = extrudeRoom(withStep(stepArea()));
    const under = geo.droppedCeilingTops.reduce((sum, m) => sum + meshArea(m), 0);
    expect(under).toBeCloseTo(6, 4);
    expect(geo.droppedCeilingRisers).toHaveLength(1);
    const riser = geo.droppedCeilingRisers[0]!;
    // The riser runs along the diagonal: x spans 0..4 and z spans 0..3.
    const xs: number[] = [];
    const zs: number[] = [];
    for (let i = 0; i < riser.positions.length; i += 3) {
      xs.push(riser.positions[i]!);
      zs.push(riser.positions[i + 2]!);
    }
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(4, 4);
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(3, 4);
  });
});

function meshArea(mesh: { positions: Float32Array; indices: Uint32Array }): number {
  let total = 0;
  const p = mesh.positions;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = [mesh.indices[i]!, mesh.indices[i + 1]!, mesh.indices[i + 2]!];
    const ux = p[b * 3]! - p[a * 3]!;
    const uy = p[b * 3 + 1]! - p[a * 3 + 1]!;
    const uz = p[b * 3 + 2]! - p[a * 3 + 2]!;
    const vx = p[c * 3]! - p[a * 3]!;
    const vy = p[c * 3 + 1]! - p[a * 3 + 1]!;
    const vz = p[c * 3 + 2]! - p[a * 3 + 2]!;
    total +=
      Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return total;
}
