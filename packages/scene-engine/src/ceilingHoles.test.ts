import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  rectangularRoomPolygon,
  type PlacedItem,
  type RoomDocument,
  type Vec2,
} from '@keyif/scene-schema';
import {
  ceilingHolePlanes,
  ceilingHolePolygons,
  holeCirclePolygon,
  RECESS_HOLE_SEGMENTS,
} from './ceilingHoles';
import type { ProductDims } from './validation';
import { isCounterClockwise, signedArea } from './polygon';

const room: Vec2[] = [
  [0, 0],
  [6, 0],
  [6, 4],
  [0, 4],
];
const circle = (guestId: string, cx: number, cz: number, radius = 0.042) => ({
  guestId,
  cx,
  cz,
  radius,
});

describe('ceilingHolePolygons (CV2-04g S2)', () => {
  it('returns the outline CCW and one CW 32-gon per valid guest', () => {
    const result = ceilingHolePolygons({ outline: [...room].reverse() }, [
      circle('b', 3, 2),
      circle('a', 1, 1),
    ]);
    expect(isCounterClockwise(result.outline)).toBe(true);
    expect(result.holes.map((h) => h.guestId)).toEqual(['a', 'b']);
    for (const hole of result.holes) {
      expect(hole.polygon).toHaveLength(RECESS_HOLE_SEGMENTS);
      expect(signedArea(hole.polygon)).toBeLessThan(0);
    }
    expect(result.dropped).toEqual([]);
    // Vertices lie on the circle of radius r around the centre.
    const [x, z] = result.holes[0]!.polygon[5]!;
    expect(Math.hypot(x - 1, z - 1)).toBeCloseTo(0.042, 9);
  });

  it('honours the segment count', () => {
    expect(holeCirclePolygon(0, 0, 1, 16)).toHaveLength(16);
    expect(
      ceilingHolePolygons({ outline: room }, [circle('a', 3, 2)], 16).holes[0]!.polygon,
    ).toHaveLength(16);
  });

  it('drops (and reports) a guest touching an edge, outside, non-finite, or overlapping another hole', () => {
    const result = ceilingHolePolygons({ outline: room }, [
      circle('edge', 0.042, 2), // touches the wall exactly
      circle('out', 7, 2),
      circle('nan', Number.NaN, 2),
      circle('a', 3, 2),
      circle('b', 3.05, 2), // overlaps a (0.05 < 0.084)
      circle('c', 3.084, 2), // touches a exactly: counts as touching
      circle('d', 3.2, 2),
    ]);
    expect(result.holes.map((h) => h.guestId)).toEqual(['a', 'd']);
    expect(Object.fromEntries(result.dropped.map((d) => [d.guestId, d.reason]))).toEqual({
      edge: 'edge',
      out: 'outside',
      nan: 'invalid',
      b: 'overlap',
      c: 'overlap',
    });
  });

  it('is independent of input order', () => {
    const list = [circle('a', 3, 2), circle('b', 3.05, 2), circle('c', 5, 3)];
    const forward = ceilingHolePolygons({ outline: room }, list);
    const reverse = ceilingHolePolygons({ outline: room }, [...list].reverse());
    expect(reverse).toEqual(forward);
  });

  it('keeps holes off the inner opening of a frame band', () => {
    const open: Vec2[] = [
      [1, 1],
      [5, 1],
      [5, 3],
      [1, 3],
    ];
    const result = ceilingHolePolygons({ outline: room, innerHoles: [open] }, [
      circle('ring', 0.5, 2),
      circle('centre', 3, 2),
      circle('edge', 1.04, 2),
    ]);
    expect(result.holes.map((h) => h.guestId)).toEqual(['ring']);
    expect(result.dropped.map((d) => d.guestId).sort()).toEqual(['centre', 'edge']);
    expect(signedArea(result.innerHoles[0]!)).toBeLessThan(0);
  });

  it('accepts 36 and 64 well-separated holes', () => {
    const grid = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        circle(
          `g${String(i).padStart(3, '0')}`,
          0.4 + (i % 8) * 0.7,
          0.4 + Math.floor(i / 8) * 0.45,
        ),
      );
    for (const n of [36, 64]) {
      const result = ceilingHolePolygons({ outline: room }, grid(n));
      expect(result.holes).toHaveLength(n);
      expect(result.dropped).toEqual([]);
    }
  });
});

describe('ceilingHolePlanes (CV2-04g S2)', () => {
  const baseRoom = (extra: Partial<RoomDocument> = {}): RoomDocument => ({
    schemaVersion: 1,
    source: 'CONFIGURATOR_RECT',
    originClass: 'C',
    floorPolygon: rectangularRoomPolygon(8, 8),
    ceilingHeight: 3,
    openings: [],
    capturedObjects: [],
    raisedAreas: [],
    ceilingAreas: [],
    ...extra,
  });
  const dims: ProductDims = {
    productId: 'rec100',
    width: 0.1,
    depth: 0.1,
    height: 0.068,
    anchorType: 'CEILING',
    allowedAnchors: ['CEILING'],
    fixtureType: 'SPOT',
    resolvedRecessDepth: 0.065,
    recessEligible: true,
    recessShape: 'CIRCLE',
    recessPlacementReason: null,
  };
  const legacy: ProductDims = {
    ...dims,
    productId: 'legacy',
    resolvedRecessDepth: 0,
    recessEligible: false,
    recessShape: null,
  };
  const catalogue = new Map([dims, legacy].map((d) => [d.productId, d]));
  const guest = (id: string, x: number, z: number, productId = 'rec100'): PlacedItem => ({
    id,
    productId,
    variantId: null,
    assetVersion: 1,
    anchor: 'CEILING',
    position: { x, y: 2.9, z },
    rotationY: 0,
    origin: 'MANUAL',
  });
  const sceneOf = (...items: PlacedItem[]) => ({ ...emptyScene('r'), items });

  it('feeds the flat plane with r = R - 8 mm and nothing for legacy spots', () => {
    const planes = ceilingHolePlanes(
      baseRoom(),
      sceneOf(guest('a', 4, 4), guest('b', 2, 2, 'legacy')),
      catalogue,
    );
    expect([...planes.keys()]).toEqual(['flat']);
    const flat = planes.get('flat')!;
    expect(flat.planeY).toBe(3);
    expect(flat.holes.map((h) => h.guestId)).toEqual(['a']);
    const [x, z] = flat.holes[0]!.polygon[0]!;
    expect(Math.hypot(x - 4, z - 4)).toBeCloseTo(0.042, 9);
  });

  it('cuts against a polygon area\'s real outline, concave included (not its bounding box)', () => {
    // An L: the arm x 2..4, z 2..6 plus the foot x 4..6, z 2..4; the notch (x > 4, z > 4) is inside the bounding box but not the area.
    const outline: Vec2[] = [[2, 2], [6, 2], [6, 4], [4, 4], [4, 6], [2, 6]];
    const room = baseRoom({
      ceilingAreas: [{ id: 'l', x: 2, z: 2, width: 4, depth: 4, elevation: 0.2, polygon: outline }],
    });
    // 'ok' is well inside the arm; 'notch' sits in the notch, so the polygon test puts it on the flat plane above.
    // Hole cutting itself is concave-safe (point-in-polygon plus the distance to every outline edge); what the bounding box got
    // wrong is the plane's OUTLINE, which the renderer draws: it would have drawn the notch as part of the dropped plane.
    const planes = ceilingHolePlanes(room, sceneOf(guest('ok', 3, 4), guest('notch', 5, 5)), catalogue);
    const area = planes.get('area:0')!;
    expect(area.holes.map((h) => h.guestId)).toEqual(['ok']);
    expect(area.outline).toHaveLength(6);
    expect(area.outline.some(([x, z]) => x === 6 && z === 6)).toBe(false); // no bounding-box corner
    expect(planes.get('flat')!.holes.map((h) => h.guestId)).toEqual(['notch']);
  });

  it('assigns a guest to the dropped area it sits in, never to the flat plane above it', () => {
    const room = baseRoom({
      ceilingAreas: [{ id: 'd', x: 2, z: 2, width: 3, depth: 3, elevation: 0.2 }],
    });
    const planes = ceilingHolePlanes(
      room,
      sceneOf(guest('in', 3.5, 3.5), guest('out', 7, 7)),
      catalogue,
    );
    expect(planes.get('area:0')!.holes.map((h) => h.guestId)).toEqual(['in']);
    expect(planes.get('area:0')!.planeY).toBeCloseTo(2.8, 9);
    expect(planes.get('flat')!.holes.map((h) => h.guestId)).toEqual(['out']);
  });

  it('puts a frame-band guest on the ring, with the open centre as an inner hole', () => {
    const room = baseRoom({ ceilingFrame: { width: 0.6, elevation: 0.15 } });
    const planes = ceilingHolePlanes(
      room,
      sceneOf(guest('ring', 0.3, 4), guest('mid', 4, 4)),
      catalogue,
    );
    const frame = planes.get('frame')!;
    expect(frame.holes.map((h) => h.guestId)).toEqual(['ring']);
    expect(frame.innerHoles).toHaveLength(1);
    expect(planes.get('flat')!.holes.map((h) => h.guestId)).toEqual(['mid']);
  });

  it('leaves excluded guests (dragged or blocked) uncut', () => {
    const planes = ceilingHolePlanes(
      baseRoom(),
      sceneOf(guest('a', 4, 4), guest('b', 5, 5)),
      catalogue,
      {
        exclude: new Set(['a']),
      },
    );
    expect(planes.get('flat')!.holes.map((h) => h.guestId)).toEqual(['b']);
    expect(
      ceilingHolePlanes(baseRoom(), sceneOf(guest('a', 4, 4)), catalogue, {
        exclude: new Set(['a']),
      }).size,
    ).toBe(0);
  });

  it('reports a guest the clearance check drops', () => {
    const planes = ceilingHolePlanes(
      baseRoom(),
      sceneOf(guest('a', 4, 4), guest('b', 4.05, 4)),
      catalogue,
    );
    expect(planes.get('flat')!.holes.map((h) => h.guestId)).toEqual(['a']);
    expect(planes.get('flat')!.dropped).toEqual([{ guestId: 'b', reason: 'overlap' }]);
  });
});
