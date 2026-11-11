/**
 * CV2-04g S1 — the room ceiling as a virtual recess host: region fixtures, margins, depth, overlaps (items and rails), the hole
 * cap, shape x anchor coupling, the gate-off identity, the pinned pose, the `verticalFit` parity and the capability helper.
 */
import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  rectangularRoomPolygon,
  requiredSceneCapabilities,
  type CurtainRail,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { ceilingElevationAt } from './ceilingAreas';
import { ceilingOverflows } from './ceilingCheck';
import { verticalFit } from './ceilingFit';
import { effectiveCeilingRecess, pinFixedItems, pinnedHeight } from './mountRules';
import {
  ceilingRecessCutouts,
  ceilingRecessHostAt,
  ceilingRecessIssues,
  recessedCeilingItemIds,
} from './recessCeiling';
import { RECESS_CEILING_MAX_HOLES, isCeilingRecessGuest } from './recessPlacement';
import { validateScene, type PlacedEntry, type ProductDims } from './validation';

const AT = { x: 4, y: 0, z: 4 };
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
const area = (
  id: string,
  x: number,
  z: number,
  width: number,
  depth: number,
  elevation: number,
) => ({ id, x, z, width, depth, elevation });

/** The Ø100 product of the spec: model 68 mm, depth 65 mm, CIRCLE flange. */
const spotDims = (extra: Partial<ProductDims> = {}): ProductDims => ({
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
  ...extra,
});
const legacySpot: ProductDims = {
  productId: 'legacy',
  width: 0.1,
  depth: 0.1,
  height: 0.08,
  anchorType: 'CEILING',
  allowedAnchors: ['CEILING'],
  fixtureType: 'SPOT',
};
const panelDims: ProductDims = {
  productId: 'panel',
  width: 0.6,
  depth: 0.6,
  height: 0.05,
  anchorType: 'CEILING',
  allowedAnchors: ['CEILING'],
  fixtureType: 'PANEL',
};
const linearDims: ProductDims = {
  productId: 'linear',
  width: 1,
  depth: 0.05,
  height: 0.05,
  anchorType: 'CEILING',
  allowedAnchors: ['CEILING'],
  fixtureType: 'LINEAR',
};
const chandelierDims: ProductDims = {
  productId: 'chandelier',
  width: 0.6,
  depth: 0.6,
  height: 0.6,
  anchorType: 'CEILING',
  allowedAnchors: ['CEILING'],
  fixtureType: 'CHANDELIER',
};
const products = (...extra: ProductDims[]) =>
  new Map<string, ProductDims>(
    [spotDims(), legacySpot, panelDims, linearDims, chandelierDims, ...extra].map((d) => [
      d.productId,
      d,
    ]),
  );

let counter = 0;
const ceilingItem = (
  productId: string,
  x: number,
  z: number,
  y: number,
  id = `i${counter++}`,
  extra: Partial<PlacedItem> = {},
): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  anchor: 'CEILING',
  position: { x, y, z },
  rotationY: 0,
  origin: 'MANUAL',
  ...extra,
});
/** A Ø100 guest standing where the pin puts it under a ceiling at `planeY`. */
const guestAt = (x: number, z: number, planeY = 3, id?: string) =>
  ceilingItem('rec100', x, z, planeY - 0.068 + 0.065, id);
const sceneOf = (items: PlacedItem[], extra: Partial<SceneDocument> = {}): SceneDocument => ({
  ...emptyScene('r'),
  items,
  ...extra,
});

const check = (
  room: RoomDocument,
  items: PlacedItem[],
  dims = products(),
  extra: Partial<SceneDocument> = {},
) => validateScene(room, sceneOf(items, extra), dims, { skipWalkway: true });
const reasons = (
  room: RoomDocument,
  items: PlacedItem[],
  dims = products(),
  extra: Partial<SceneDocument> = {},
) =>
  check(room, items, dims, extra)
    .issues.filter((i) => i.code === 'ANCHOR_SURFACE')
    .map((i) => i.details?.reason)
    .sort();

/** Deterministic pseudo-random points (mulberry32), so the property test never flakes. */
function points(n: number, max: number): [number, number][] {
  let s = 0x9e3779b9;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Array.from({ length: n }, () => [next() * max, next() * max] as [number, number]);
}
const midpoint = ([a, b]: readonly [Vec2, Vec2]): Vec2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const strictlyInside = (
  p: Vec2,
  a: { x: number; z: number; width: number; depth: number },
  eps = 1e-6,
) =>
  p[0] > a.x + eps && p[0] < a.x + a.width - eps && p[1] > a.z + eps && p[1] < a.z + a.depth - eps;

describe('ceilingRecessHostAt: the six region fixtures of CV2-04g §2', () => {
  const fixtures: [string, RoomDocument][] = [
    ['1 flat room, no areas', baseRoom()],
    ['2 one inner area', baseRoom({ ceilingAreas: [area('a', 2, 2, 3, 3, 0.2)] })],
    [
      '3 two overlapping areas',
      baseRoom({ ceilingAreas: [area('a', 2, 2, 3, 3, 0.2), area('b', 4, 4, 3, 3, 0.3)] }),
    ],
    [
      '4 area partly outside an L-shaped room',
      baseRoom({
        floorPolygon: [
          [0, 0],
          [8, 0],
          [8, 4],
          [4, 4],
          [4, 8],
          [0, 8],
        ],
        ceilingAreas: [area('a', 3, 3, 4, 4, 0.2)],
      }),
    ],
    ['5 frame band with open centre', baseRoom({ ceilingFrame: { width: 1, elevation: 0.2 } })],
    [
      '6 frame plus area',
      baseRoom({
        ceilingFrame: { width: 1, elevation: 0.2 },
        ceilingAreas: [area('a', 0.5, 0.5, 3, 3, 0.35)],
      }),
    ],
  ];

  it.each(fixtures)('%s: agrees with ceilingElevationAt at 200 random points', (_name, room) => {
    for (const [x, z] of points(200, 8)) {
      const host = ceilingRecessHostAt(room, x, z);
      expect(host.planeY).toBeCloseTo(ceilingElevationAt(room, x, z), 12);
      expect(host.regionSegments.length).toBeGreaterThanOrEqual(room.floorPolygon.length);
    }
  });

  it('1 flat: the region is the room walls only', () => {
    const host = ceilingRecessHostAt(baseRoom(), 4, 4);
    expect(host.planeKey).toBe('flat');
    expect(host.regionSegments).toHaveLength(4);
  });

  it('2 inner area: flat and area both list the 4 walls and the 4 area edges', () => {
    const room = baseRoom({ ceilingAreas: [area('a', 2, 2, 3, 3, 0.2)] });
    expect(ceilingRecessHostAt(room, 1, 1).regionSegments).toHaveLength(8);
    const inner = ceilingRecessHostAt(room, 3, 3);
    expect(inner.planeKey).toBe('area:0');
    expect(inner.planeY).toBeCloseTo(2.8, 12);
    expect(inner.regionSegments).toHaveLength(8);
    // The area rectangle is inclusive on its boundary, like ceilingElevationAt.
    expect(ceilingRecessHostAt(room, 2, 3).planeKey).toBe('area:0');
  });

  it('3b where areas overlap, the lower one owns the overlap whatever the order, and a free outline decides by its polygon', () => {
    const room = baseRoom({ ceilingAreas: [area('a', 2, 2, 3, 3, 0.2), area('b', 4, 4, 3, 3, 0.3)] });
    expect(ceilingRecessHostAt(room, 4.5, 4.5).planeKey).toBe('area:1');
    expect(ceilingRecessHostAt(room, 3, 3).planeKey).toBe('area:0');
    // A triangle outline (LV-5c): the bounding rectangle is not the area.
    const triangle = { ...area('t', 1, 1, 2, 2, 0.2), polygon: [[1, 1], [3, 1], [1, 3]] as [number, number][] };
    const free = baseRoom({ ceilingAreas: [triangle] });
    expect(ceilingRecessHostAt(free, 1.5, 1.5).planeKey).toBe('area:0');
    expect(ceilingRecessHostAt(free, 2.8, 2.8).planeKey).toBe('flat');
    expect(ceilingRecessHostAt(free, 1.5, 1.5).planeY).toBeCloseTo(ceilingElevationAt(free, 1.5, 1.5), 12);
    expect(ceilingRecessHostAt(free, 2.8, 2.8).planeY).toBeCloseTo(ceilingElevationAt(free, 2.8, 2.8), 12);
  });

  // Merge with LV-5e-m1b: where areas overlap the LOWEST one wins (as `ceilingElevationAt` now does), not the first. A is the
  // deeper drop here, so the overlap still belongs to A (the first area) and the assertions below keep their meaning.
  it('3 overlapping areas: the overlap belongs to the lowest area (here the first) and B edges inside A are not boundaries', () => {
    const a = area('a', 2, 2, 3, 3, 0.3);
    const room = baseRoom({ ceilingAreas: [a, area('b', 4, 4, 3, 3, 0.2)] });
    expect(ceilingRecessHostAt(room, 4.5, 4.5).planeKey).toBe('area:0');
    expect(ceilingRecessHostAt(room, 6, 6).planeKey).toBe('area:1');
    const b = ceilingRecessHostAt(room, 6, 6);
    // No boundary segment of B's region lies strictly inside A (those B edges are not boundaries)...
    for (const s of b.regionSegments) expect(strictlyInside(midpoint(s), a)).toBe(false);
    // ...but A's right and top edges where they cross B are (A | B differ).
    const hasPiece = (px: number, pz: number) =>
      b.regionSegments.some(
        (s) => Math.abs(midpoint(s)[0] - px) < 1e-9 && Math.abs(midpoint(s)[1] - pz) < 1e-9,
      );
    expect(hasPiece(5, 4.5)).toBe(true);
    expect(hasPiece(4.5, 5)).toBe(true);
    // A's own boundaries stay: its left edge borders the flat ceiling.
    expect(
      ceilingRecessHostAt(room, 3, 3).regionSegments.some(
        (s) => Math.abs(midpoint(s)[0] - 2) < 1e-9,
      ),
    ).toBe(true);
  });

  it('4 area partly outside an L-shaped room: pieces outside the room are ignored, never throws', () => {
    const [, room] = fixtures[3]!;
    const host = ceilingRecessHostAt(room, 3.5, 3.5);
    expect(host.planeKey).toBe('area:0');
    for (const s of host.regionSegments) {
      const [mx, mz] = midpoint(s);
      // Nothing lies in the notch (x > 4 and z > 4 is outside the L).
      expect(mx > 4 + 1e-6 && mz > 4 + 1e-6).toBe(false);
    }
    // The room walls stay the boundary: the 6 polygon edges are all listed.
    expect(host.regionSegments.length).toBeGreaterThanOrEqual(6 + 3);
    // A point inside the area rectangle but outside the room still resolves, as ceilingElevationAt does.
    expect(() => ceilingRecessHostAt(room, 6, 6)).not.toThrow();
  });

  it('5 frame band with open centre: the open edge borders the band and the centre', () => {
    const room = baseRoom({ ceilingFrame: { width: 1, elevation: 0.2 } });
    const centre = ceilingRecessHostAt(room, 4, 4);
    expect(centre.planeKey).toBe('flat');
    expect(centre.regionSegments).toHaveLength(8);
    const band = ceilingRecessHostAt(room, 0.5, 4);
    expect(band.planeKey).toBe('frame');
    expect(band.planeY).toBeCloseTo(2.8, 12);
    expect(band.regionSegments).toHaveLength(8);
  });

  it('6 frame plus area: the area wins where they meet, and borders both the band and the centre', () => {
    const room = baseRoom({
      ceilingFrame: { width: 1, elevation: 0.2 },
      ceilingAreas: [area('a', 0.5, 0.5, 3, 3, 0.35)],
    });
    expect(ceilingRecessHostAt(room, 0.7, 0.7).planeKey).toBe('area:0');
    const a = ceilingRecessHostAt(room, 2, 2);
    expect(a.planeKey).toBe('area:0');
    expect(a.planeY).toBeCloseTo(2.65, 12);
    // Pieces on the area edge against the open centre (x = 3.5, z in [1, 3.5]) exist.
    expect(
      a.regionSegments.some((s) => Math.abs(midpoint(s)[0] - 3.5) < 1e-9 && midpoint(s)[1] > 1),
    ).toBe(true);
    // The frame plane's boundary has no segment strictly inside the area.
    const band = ceilingRecessHostAt(room, 7.5, 4);
    expect(band.planeKey).toBe('frame');
    for (const s of band.regionSegments)
      expect(strictlyInside(midpoint(s), room.ceilingAreas[0]!)).toBe(false);
  });

  it('never throws for crafted areas (zero-size, duplicated, far outside)', () => {
    const room = baseRoom({
      ceilingAreas: [
        area('a', 2, 2, 0.0001, 0.0001, 0.2),
        area('b', 2, 2, 3, 3, 0.2),
        area('c', 2, 2, 3, 3, 0.4),
        area('d', 50, 50, 4, 4, 0.2),
      ],
    });
    for (const [x, z] of points(50, 8)) expect(() => ceilingRecessHostAt(room, x, z)).not.toThrow();
  });
});

describe('guest predicate and effective recess', () => {
  it('a recessed ceiling guest is an eligible CIRCLE SPOT with a positive depth', () => {
    expect(isCeilingRecessGuest(spotDims())).toBe(true);
    expect(isCeilingRecessGuest(spotDims({ recessShape: 'RECTANGLE' }))).toBe(false);
    expect(isCeilingRecessGuest(spotDims({ fixtureType: 'PANEL' }))).toBe(false);
    expect(isCeilingRecessGuest(spotDims({ recessEligible: false }))).toBe(false);
    expect(isCeilingRecessGuest(spotDims({ resolvedRecessDepth: 0 }))).toBe(false);
  });

  it('effectiveCeilingRecess: product depth for a guest, fixtures[].recess for a legacy spot, 0 off the ceiling', () => {
    const scene = sceneOf([], {
      lighting: {
        preset: 'DAYLIGHT',
        fixtureItemId: null,
        fixtures: [
          { itemId: 'g', recess: 0.02, intensity: 1 },
          { itemId: 'l', recess: 0.03, intensity: 1 },
        ],
      },
    });
    // The 54-B per-item value is ignored for an eligible guest.
    expect(
      effectiveCeilingRecess(
        scene,
        { id: 'g', anchor: 'CEILING', position: AT },
        spotDims(),
        baseRoom(),
      ),
    ).toBeCloseTo(0.065, 12);
    expect(
      effectiveCeilingRecess(
        scene,
        { id: 'l', anchor: 'CEILING', position: AT },
        legacySpot,
        baseRoom(),
      ),
    ).toBeCloseTo(0.03, 12);
    expect(
      effectiveCeilingRecess(
        scene,
        { id: 'x', anchor: 'CEILING', position: AT },
        legacySpot,
        baseRoom(),
      ),
    ).toBe(0);
    expect(
      effectiveCeilingRecess(
        scene,
        { id: 'g', anchor: 'FLOOR', position: AT },
        spotDims(),
        baseRoom(),
      ),
    ).toBe(0);
  });

  it('the guest depth is clamped to the usable depth the geometry check uses, above 0.1 included (validation and pin agree)', () => {
    // Tall synthetic product (height 0.3): depth 0.2 on a flat ceiling is clamped to available 0.08; under a 0.05 drop 0.13 stays 0.13.
    const scene = sceneOf([]);
    const tall = (depth: number) => spotDims({ height: 0.3, resolvedRecessDepth: depth });
    const flat = baseRoom();
    const dropRoom = baseRoom({ ceilingAreas: [area('a', 2, 2, 3, 3, 0.05)] });
    const at = (x: number, z: number) => ({
      id: 'g',
      anchor: 'CEILING' as const,
      position: { x, y: 0, z },
    });
    expect(effectiveCeilingRecess(scene, at(4, 4), tall(0.2), flat)).toBeCloseTo(0.08, 12);
    expect(effectiveCeilingRecess(scene, at(3.5, 3.5), tall(0.13), dropRoom)).toBeCloseTo(0.13, 12);
    expect(effectiveCeilingRecess(scene, at(3.5, 3.5), tall(0.131), dropRoom)).toBeCloseTo(
      0.13,
      12,
    );
    expect(effectiveCeilingRecess(scene, at(3.5, 3.5), tall(0.5), dropRoom)).toBeCloseTo(0.13, 12);
    // The pin uses the same value: a 0.13 guest under the drop sits at plane - height + 0.13 and fits without VERTICAL_BOUNDARY.
    const dims = new Map([['rec100', tall(0.13)]]);
    const fit = { rec100: { width: 0.1, depth: 0.1, height: 0.3, fixtureType: 'SPOT' } };
    const stale = sceneOf([ceilingItem('rec100', 3.5, 3.5, 2.95 - 0.3, 'g')]);
    const pinned = pinFixedItems(dropRoom, stale, fit, dims);
    expect(pinned.items[0]!.position.y).toBeCloseTo(2.95 - 0.3 + 0.13, 12);
    expect(
      check(dropRoom, pinned.items, dims).issues.filter((i) => i.code === 'VERTICAL_BOUNDARY'),
    ).toEqual([]);
    expect(reasons(dropRoom, pinned.items, dims)).toEqual([]);
  });

  it('pinnedHeight = localCeiling - height + depth, in the flat plane and under a drop', () => {
    const room = baseRoom({ ceilingAreas: [area('a', 2, 2, 3, 3, 0.2)] });
    const d = spotDims();
    const product = { ...d, fixtureType: 'SPOT' };
    const flat = pinnedHeight(
      room,
      { position: { x: 6, y: 0, z: 6 }, anchor: 'CEILING' },
      product,
      0.065,
    );
    expect(flat).toBeCloseTo(3 - 0.068 + 0.065, 12);
    const drop = pinnedHeight(
      room,
      { position: { x: 3, y: 0, z: 3 }, anchor: 'CEILING' },
      product,
      0.065,
    );
    expect(drop).toBeCloseTo(2.8 - 0.068 + 0.065, 12);
  });

  it('pinFixedItems with dims re-pins a stale guest to its product depth and ignores fixtures[].recess', () => {
    const room = baseRoom();
    const stale = ceilingItem('rec100', 4, 4, 3 - 0.068, 'g'); // pinned flush, as an old client would
    const scene = sceneOf([stale], {
      lighting: {
        preset: 'DAYLIGHT',
        fixtureItemId: null,
        fixtures: [{ itemId: 'g', recess: 0.01, intensity: 1 }],
      },
    });
    const dims = products();
    const fit = Object.fromEntries(
      [...dims].map(([id, d]) => [
        id,
        {
          width: d.width,
          depth: d.depth,
          height: d.height,
          fixtureType: d.fixtureType ?? '',
          categorySlug: d.categorySlug,
        },
      ]),
    );
    const pinned = pinFixedItems(room, scene, fit, dims);
    expect(pinned.items[0]!.position.y).toBeCloseTo(3 - 0.068 + 0.065, 12);
    // Without dims (an old call site) the legacy pin applies: the per-item 54-B value.
    expect(pinFixedItems(room, scene, fit).items[0]!.position.y).toBeCloseTo(3 - 0.068 + 0.01, 12);
    // Idempotent.
    expect(pinFixedItems(room, pinned, fit, dims)).toBe(pinned);
  });
});

describe('validation: depth, margin and shape rules', () => {
  it('a valid guest in a flat ceiling is clean and adds no issue to a scene without guests', () => {
    expect(check(baseRoom(), [guestAt(4, 4)]).issues).toEqual([]);
    const plain = check(baseRoom(), [
      ceilingItem('legacy', 4, 4, 3 - 0.08),
      ceilingItem('panel', 2, 2, 3 - 0.05),
    ]);
    expect(plain.issues).toEqual([]);
  });

  it('wall margin: R + 3 cm = 8 cm from every wall, exact threshold', () => {
    const room = baseRoom();
    expect(reasons(room, [guestAt(0.0801, 4)])).toEqual([]);
    expect(reasons(room, [guestAt(0.0799, 4)])).toEqual(['recess-margin']);
    expect(reasons(room, [guestAt(8 - 0.0801, 4)])).toEqual([]);
    expect(reasons(room, [guestAt(8 - 0.0799, 4)])).toEqual(['recess-margin']);
    expect(reasons(room, [guestAt(4, 0.0799)])).toEqual(['recess-margin']);
    expect(reasons(room, [guestAt(4, 8 - 0.0799)])).toEqual(['recess-margin']);
  });

  it('wall margin in a rotated polygon and an L-shaped room (incl. the reflex corner)', () => {
    const rotated = baseRoom({
      floorPolygon: [
        [4, 0],
        [8, 4],
        [4, 8],
        [0, 4],
      ],
    });
    expect(reasons(rotated, [guestAt(4, 4)])).toEqual([]);
    const near = (x: number, z: number) => reasons(rotated, [guestAt(x, z)]);
    // Centre (6, 2.1): signed distance to x - z = 4 is (6 - 2.1 - 4)/sqrt2 = -0.0707 → too close.
    expect(near(6, 2.1)).toEqual(['recess-margin']);
    // Centre (5.5, 2.9): distance (5.5 - 2.9 - 4)/sqrt2 = -0.99 from the wall → pass.
    expect(near(5.5, 2.9)).toEqual([]);

    const l = baseRoom({
      floorPolygon: [
        [0, 0],
        [8, 0],
        [8, 4],
        [4, 4],
        [4, 8],
        [0, 8],
      ],
    });
    expect(reasons(l, [guestAt(2, 2)])).toEqual([]);
    // Reflex corner (4,4): a centre 0.07 m diagonally from it is too close, 0.09 m passes.
    expect(reasons(l, [guestAt(4.05, 3.95)])).toEqual(['recess-margin']);
    expect(reasons(l, [guestAt(3.9, 3.9)])).toEqual([]);
    // Next to the inner wall x = 4 (z in 4..8): 0.07 → margin, 0.09 → pass.
    expect(reasons(l, [guestAt(3.93, 6)])).toEqual(['recess-margin']);
    expect(reasons(l, [guestAt(3.91, 6)])).toEqual([]);
  });

  it('a dropped area: inside it a guest pins to the lower plane; near the area edge it is refused from inside and from outside', () => {
    const room = baseRoom({ ceilingAreas: [area('a', 2, 2, 3, 3, 0.2)] });
    expect(reasons(room, [guestAt(3.5, 3.5, 2.8)])).toEqual([]);
    expect(reasons(room, [guestAt(2.0799, 3.5, 2.8)])).toEqual(['recess-margin']);
    expect(reasons(room, [guestAt(2.0801, 3.5, 2.8)])).toEqual([]);
    expect(reasons(room, [guestAt(1.9199, 3.5, 3)])).toEqual([]);
    expect(reasons(room, [guestAt(1.9201, 3.5, 3)])).toEqual(['recess-margin']);
    // A guest whose centre is outside the area but whose ring would reach in is the same refusal.
    expect(reasons(room, [guestAt(5.07, 3.5, 3)])).toEqual(['recess-margin']);
    expect(reasons(room, [guestAt(5.0801, 3.5, 3)])).toEqual([]);
  });

  it('across the frame open edge: refused near it from both planes, fine in the band and the centre', () => {
    const room = baseRoom({ ceilingFrame: { width: 1, elevation: 0.2 } });
    expect(reasons(room, [guestAt(4, 4)])).toEqual([]);
    expect(reasons(room, [guestAt(0.5, 4, 2.8)])).toEqual([]);
    expect(reasons(room, [guestAt(1.0799, 4, 3)])).toEqual(['recess-margin']);
    expect(reasons(room, [guestAt(1.0801, 4, 3)])).toEqual([]);
    expect(reasons(room, [guestAt(0.9199, 4, 2.8)])).toEqual([]);
    expect(reasons(room, [guestAt(0.9201, 4, 2.8)])).toEqual(['recess-margin']);
  });

  it('usable depth: 0.08 on a flat ceiling (0.0799 passes, 0.0801 is recess-clearance)', () => {
    const room = baseRoom();
    const at = (depth: number) => {
      const dims = new Map([['rec100', spotDims({ height: 0.12, resolvedRecessDepth: depth })]]);
      return reasons(room, [ceilingItem('rec100', 4, 4, 3 - 0.12 + depth)], dims);
    };
    expect(at(0.0799)).toEqual([]);
    expect(at(0.0801)).toEqual(['recess-clearance']);
  });

  it('recess-clearance is guard-only: a depth of 0.2 on a tall enough product trips it synthetically', () => {
    const dims = new Map([['rec100', spotDims({ height: 0.3, resolvedRecessDepth: 0.2 })]]);
    expect(reasons(baseRoom(), [ceilingItem('rec100', 4, 4, 3 - 0.3 + 0.2)], dims)).toEqual([
      'recess-clearance',
    ]);
  });

  it('usable depth under a drop of 0.05: 0.13 allowed, 0.131 refused (synthetic, no real product reaches it)', () => {
    const room = baseRoom({ ceilingAreas: [area('a', 2, 2, 3, 3, 0.05)] });
    const at = (depth: number) => {
      const dims = new Map([['rec100', spotDims({ height: 0.2, resolvedRecessDepth: depth })]]);
      return reasons(room, [ceilingItem('rec100', 3.5, 3.5, 2.95 - 0.2 + depth)], dims);
    };
    expect(at(0.13)).toEqual([]);
    expect(at(0.131)).toEqual(['recess-clearance']);
  });

  it('the real depths 0.057 / 0.065 / 0.069 fit on a flat ceiling and under the deepest allowed drop', () => {
    for (const depth of [0.057, 0.065, 0.069]) {
      const dims = new Map([
        ['rec100', spotDims({ height: depth + 0.003, resolvedRecessDepth: depth })],
      ]);
      expect(reasons(baseRoom(), [ceilingItem('rec100', 4, 4, 3 - 0.003)], dims)).toEqual([]);
    }
  });

  it('degenerate hole: a ring no wider than the lip is cutout-size', () => {
    const dims = new Map([['rec100', spotDims({ width: 0.016, depth: 0.016 })]]);
    expect(reasons(baseRoom(), [guestAt(4, 4)], dims)).toEqual(['cutout-size']);
  });

  it('shape x anchor: CIRCLE on SURFACE and RECTANGLE on CEILING are recess-shape; the engine never cuts a surface hole for CIRCLE', () => {
    const rect = new Map([['rec100', spotDims({ recessShape: 'RECTANGLE' })]]);
    expect(reasons(baseRoom(), [guestAt(4, 4)], rect)).toEqual(['recess-shape']);
    const host: ProductDims = {
      productId: 'counter',
      width: 2,
      depth: 0.6,
      height: 0.9,
      anchorType: 'FLOOR',
      carriesItems: true,
      acceptsRecessed: true,
    };
    const circleOnSurface: ProductDims = {
      productId: 'rec100',
      width: 0.1,
      depth: 0.1,
      height: 0.068,
      anchorType: 'SURFACE',
      allowedAnchors: ['SURFACE'],
      resolvedRecessDepth: 0.065,
      recessEligible: true,
      recessShape: 'CIRCLE',
    };
    const dims = new Map([
      ['counter', host],
      ['rec100', circleOnSurface],
    ]);
    const hostItem: PlacedItem = { ...ceilingItem('counter', 4, 4, 0, 'host'), anchor: 'FLOOR' };
    const guest: PlacedItem = {
      ...ceilingItem('rec100', 4, 4, 0.9 - 0.065, 'g'),
      anchor: 'SURFACE',
      parentItemId: 'host',
    };
    expect(reasons(baseRoom(), [hostItem, guest], dims)).toEqual(['recess-shape']);
  });

  it('a CIRCLE product that is no SPOT on the ceiling is recess-shape', () => {
    const dims = new Map([['rec100', spotDims({ fixtureType: 'PANEL' })]]);
    expect(reasons(baseRoom(), [guestAt(4, 4)], dims)).toEqual(['recess-shape']);
  });
});

describe('validation: recess-overlap against every other CEILING item and ceiling rails', () => {
  const room = baseRoom();
  const flatY = (h: number) => 3 - h;

  it('overlap with a legacy 54-B spot / default surface spot is one BLOCK; touching passes', () => {
    const g = guestAt(4, 4, 3, 'g');
    const spot = ceilingItem('legacy', 4.06, 4, flatY(0.08), 's');
    const result = check(room, [g, spot]);
    expect(result.issues.filter((i) => i.details?.reason === 'recess-overlap')).toHaveLength(1);
    expect(result.issues.find((i) => i.details?.reason === 'recess-overlap')).toMatchObject({
      code: 'ANCHOR_SURFACE',
      severity: 'BLOCK',
      itemIds: ['g', 's'],
    });
    // Ring circle R = 0.05 against the neighbour's footprint (half-width 0.05): touching at x = 4.1.
    expect(reasons(room, [g, ceilingItem('legacy', 4.1, 4, flatY(0.08), 's')])).toEqual([]);
    expect(reasons(room, [g, ceilingItem('legacy', 4.0999, 4, flatY(0.08), 's')])).toEqual([
      'recess-overlap',
    ]);
  });

  it('overlap with a PANEL and a LINEAR footprint', () => {
    const g = guestAt(4, 4, 3, 'g');
    expect(reasons(room, [g, ceilingItem('panel', 4.2, 4, flatY(0.05), 'p')])).toEqual([
      'recess-overlap',
    ]);
    expect(reasons(room, [g, ceilingItem('linear', 4, 4.03, flatY(0.05), 'l')])).toEqual([
      'recess-overlap',
    ]);
    // A circle inside a big panel's footprint is an overlap too (centre inside the polygon).
    expect(reasons(room, [g, ceilingItem('panel', 4, 4, flatY(0.05), 'p')])).toEqual([
      'recess-overlap',
    ]);
    // Touching the panel edge passes (panel half-width 0.3, circle R 0.05).
    expect(reasons(room, [g, ceilingItem('panel', 4.35, 4, flatY(0.05), 'p')])).toEqual([]);
    // A rod-hung chandelier canopy is a ceiling item too.
    expect(reasons(room, [g, ceilingItem('chandelier', 4, 4, flatY(0.6), 'c')])).toContain(
      'recess-overlap',
    );
  });

  it('two guests: ring circles, one BLOCK per pair, touching passes, no duplicate warning', () => {
    const a = guestAt(4, 4, 3, 'a');
    const result = check(room, [a, guestAt(4.0999, 4, 3, 'b')]);
    expect(result.issues.filter((i) => i.details?.reason === 'recess-overlap')).toHaveLength(1);
    expect(result.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toHaveLength(0);
    expect(reasons(room, [a, guestAt(4.1, 4, 3, 'b')])).toEqual([]);
    expect(reasons(room, [a, guestAt(4.0999, 4, 3, 'b')])).toEqual(['recess-overlap']);
  });

  it('the same circle on another plane does not conflict (flat vs a dropped area)', () => {
    const r = baseRoom({ ceilingAreas: [area('a', 2, 2, 3, 3, 0.2)] });
    // Both clear of every margin (>= 8 cm from the area edge), nearby but on different planes.
    const inArea = guestAt(2.1, 3.5, 2.8, 'in');
    const outside = guestAt(1.89, 3.5, 3, 'out');
    expect(reasons(r, [inArea, outside])).toEqual([]);
  });

  it('a scene with no recessed guest gets no new issue (overlapping legacy ceiling items stay as today)', () => {
    const issues = check(room, [
      ceilingItem('legacy', 4, 4, flatY(0.08), 'a'),
      ceilingItem('legacy', 4.02, 4, flatY(0.08), 'b'),
      ceilingItem('panel', 4, 4, flatY(0.05), 'p'),
    ]).issues;
    expect(issues.filter((i) => i.details?.reason !== undefined)).toEqual([]);
  });

  describe('ceiling curtain rails (segments along the wall at the rod standoff)', () => {
    const rail = (extra: Partial<CurtainRail> = {}): CurtainRail => ({
      id: 'rail',
      wallIndex: 0,
      offset: 1,
      length: 2,
      height: 2.9,
      mount: 'CEILING',
      ...extra,
    });
    // Wall 0 runs along z = 0; the rod is CURTAIN_RAIL_STANDOFF (0.22 m) in front of it, x from 1 to 3.
    const withRail = (x: number, z: number, r: CurtainRail = rail()) =>
      reasons(room, [guestAt(x, z, 3, 'g')], products(), { curtainRails: [r] });
    it('BLOCK when the ring reaches the rod, touching passes, off its length passes', () => {
      expect(withRail(2, 0.26)).toEqual(['recess-overlap']);
      expect(withRail(2, 0.27)).toEqual([]);
      expect(withRail(2, 0.4)).toEqual([]);
      expect(withRail(3.2, 0.22)).toEqual([]); // beyond the rod's end (x = 3) by more than R
      expect(withRail(3.03, 0.25)).toEqual(['recess-overlap']); // within R of the rod's end
    });
    it('CV2-21 R2: every layer track counts (0.09 m pitch): a spot over a front track is a recess-overlap, over none of them it is not', () => {
      const layers = (n: number) => rail({ layers: Array.from({ length: n }, () => ({})) });
      // Tracks at z = 0.22 / 0.31 / 0.40.
      expect(withRail(2, 0.35, rail())).toEqual([]);
      expect(withRail(2, 0.35, layers(1))).toEqual([]);
      expect(withRail(2, 0.35, layers(2))).toEqual(['recess-overlap']);
      expect(withRail(2, 0.44, layers(2))).toEqual([]);
      expect(withRail(2, 0.44, layers(3))).toEqual(['recess-overlap']);
      expect(withRail(2, 0.355, layers(3))).toEqual(['recess-overlap']); // between two tracks: reported once per rail, not per track
      // Switching a layered rail between mounts: a wall rail has no tracks in the ceiling plane.
      expect(withRail(2, 0.44, { ...layers(3), mount: 'WALL' })).toEqual([]);
    });
    it('a wall-mounted rail (or one without mount) is ignored', () => {
      expect(withRail(2, 0.26, rail({ mount: 'WALL' }))).toEqual([]);
      expect(
        withRail(2, 0.26, { id: 'rail', wallIndex: 0, offset: 1, length: 2, height: 2.9 }),
      ).toEqual([]);
    });
    it('the issue names the guest and the rail and has no placed-item branch', () => {
      const issue = check(room, [guestAt(2, 0.26, 3, 'g')], products(), {
        curtainRails: [rail()],
      }).issues.find((i) => i.details?.reason === 'recess-overlap')!;
      expect(issue).toMatchObject({
        itemIds: ['g'],
        details: { reason: 'recess-overlap', railId: 'rail' },
      });
    });
  });
});

describe('validation: the 64-hole cap per plane', () => {
  const grid = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      guestAt(
        0.5 + (i % 19) * 0.4,
        0.5 + Math.floor(i / 19) * 0.4,
        3,
        `g${String(i).padStart(3, '0')}`,
      ),
    );
  it('64 pass', () => {
    expect(reasons(baseRoom(), grid(RECESS_CEILING_MAX_HOLES))).toEqual([]);
  });
  it('65 raise one cutout-limit BLOCK marking every guest of the plane', () => {
    const result = check(baseRoom(), grid(RECESS_CEILING_MAX_HOLES + 1));
    const limits = result.issues.filter((i) => i.details?.reason === 'cutout-limit');
    expect(limits).toHaveLength(1);
    expect(limits[0]!.itemIds).toHaveLength(65);
    expect(limits[0]!.itemIds).toEqual([...limits[0]!.itemIds].sort());
  });
  it('ceilingRecessCutouts caps a plane at 64 by ascending id and reports the overflow', () => {
    const items = grid(RECESS_CEILING_MAX_HOLES + 1).reverse();
    const feed = ceilingRecessCutouts(baseRoom(), sceneOf(items), products());
    const flat = feed.get('flat')!;
    expect(flat.cutouts).toHaveLength(64);
    expect(flat.overflow).toBe(true);
    expect(flat.cutouts[0]!.guestId).toBe('g000');
    expect(flat.cutouts[0]!.holeRadius).toBeCloseTo(0.042, 12);
  });
  it('holes are per plane: 64 on the flat ceiling and 64 in a drop do not trip the cap', () => {
    const room = baseRoom({ ceilingAreas: [area('a', 0.2, 0.2, 3.4, 3.4, 0.2)] });
    const inArea = Array.from({ length: 64 }, (_, i) =>
      guestAt(0.5 + (i % 8) * 0.4, 0.5 + Math.floor(i / 8) * 0.4, 2.8, `a${i}`),
    );
    const out = Array.from({ length: 64 }, (_, i) =>
      guestAt(4.2 + (i % 8) * 0.4, 4.2 + Math.floor(i / 8) * 0.4, 3, `o${i}`),
    );
    expect(reasons(room, [...inArea, ...out])).toEqual([]);
  });
});

describe('gate off and saved scenes', () => {
  it('with inert dims (gate off) validateScene output is identical to a product with no recess data', () => {
    const inert = new Map([
      [
        'rec100',
        spotDims({ resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: null }),
      ],
    ]);
    const pristine = new Map([
      [
        'rec100',
        {
          productId: 'rec100',
          width: 0.1,
          depth: 0.1,
          height: 0.068,
          anchorType: 'CEILING' as const,
          allowedAnchors: ['CEILING' as const],
          fixtureType: 'SPOT',
        },
      ],
    ]);
    const items = [
      ceilingItem('rec100', 4, 4, 3 - 0.068, 'a'),
      ceilingItem('rec100', 4.02, 4, 3 - 0.068, 'b'),
      ceilingItem('rec100', 0.03, 4, 3 - 0.068, 'c'),
    ];
    expect(JSON.stringify(check(baseRoom(), items, inert))).toBe(
      JSON.stringify(check(baseRoom(), items, pristine)),
    );
  });

  it('a stored y that is not the pinned pose is no BLOCK reason of its own (no base-height for the ceiling)', () => {
    expect(reasons(baseRoom(), [ceilingItem('rec100', 4, 4, 3 - 0.068 + 0.03, 'g')])).toEqual([]);
  });
});

describe('verticalFit parity across validation, roomChangeImpact-style calls and ceilingCheck', () => {
  const rooms: [string, RoomDocument][] = [
    ['flat', baseRoom()],
    ['drop', baseRoom({ ceilingAreas: [area('a', 2, 2, 3, 3, 0.03)] })],
    ['frame', baseRoom({ ceilingFrame: { width: 1, elevation: 0.2 } })],
  ];
  const spots: [string, ProductDims, number, number][] = [
    ['legacy 54-B spot', legacySpot, 0.03, 0.05],
    ['eligible guest', spotDims(), 0, 0],
  ];
  it.each(rooms)('%s: the three call shapes give identical {belowFloor, overflow}', (_n, room) => {
    for (const [, dims, rawRecess] of spots) {
      const id = 'x';
      const scene = sceneOf([], {
        lighting: {
          preset: 'DAYLIGHT',
          fixtureItemId: null,
          fixtures: rawRecess ? [{ itemId: id, recess: rawRecess, intensity: 1 }] : [],
        },
      });
      const local = room.ceilingAreas.length ? 2.97 : room.ceilingFrame ? 2.8 : 3;
      const probe = (px: number, pz: number, localCeil: number) => {
        const y = Math.max(
          0,
          localCeil -
            dims.height +
            effectiveCeilingRecess(
              scene,
              { id, anchor: 'CEILING', position: { x: px, y: 0, z: pz } },
              dims,
              room,
            ),
        );
        const item = ceilingItem(dims.productId, px, pz, y, id);
        const recess = effectiveCeilingRecess(scene, item, dims, room);
        // validation's call shape (itemIssues), roomChangeImpact's old-room/new-room shape and ceilingCheck's shape
        // all pass the same arguments through the one helper.
        const viaValidation = verticalFit(
          room,
          scene,
          item,
          dims,
          effectiveCeilingRecess(scene, { ...item, id: item.id }, dims, room),
        );
        const viaImpact = verticalFit(
          room,
          scene,
          { ...item },
          { width: dims.width, depth: dims.depth, height: dims.height },
          recess,
        );
        return { viaValidation, viaImpact, item };
      };
      const [px, pz] = room.ceilingAreas.length
        ? [3.5, 3.5]
        : room.ceilingFrame
          ? [0.5, 4]
          : [4, 4];
      const r = probe(px, pz, local);
      expect(r.viaImpact).toEqual(r.viaValidation);
      expect(r.viaValidation.belowFloor).toBe(false);
      expect(r.viaValidation.overflow).toBeLessThanOrEqual(1e-6);
      // The server's room-save check agrees: nothing pokes through.
      const overflows = ceilingOverflows(
        room,
        sceneOf([r.item], { lighting: scene.lighting }),
        products(dims),
      );
      expect(overflows.has(id)).toBe(false);
    }
  });

  it('an eligible guest under a 0.03 drop never raises VERTICAL_BOUNDARY, and a 3 cm change of the ceiling does not flag it (depth above 0.1: see the clamp test)', () => {
    // Depth 0.065 under a 0.03 drop: stored at its pinned pose.
    const room = baseRoom({ ceilingAreas: [area('a', 2, 2, 3, 3, 0.03)] });
    const result = check(room, [guestAt(3.5, 3.5, 2.97, 'g')]);
    expect(result.issues.filter((i) => i.code === 'VERTICAL_BOUNDARY')).toEqual([]);
    // Lowering the ceiling by less than the depth leaves the guest inside (the recess is added to the allowance).
    const lower = baseRoom({ ceilingHeight: 2.97 });
    const dims = products();
    const fitProducts = Object.fromEntries(
      [...dims].map(([id, d]) => [
        id,
        { width: d.width, depth: d.depth, height: d.height, fixtureType: d.fixtureType ?? '' },
      ]),
    );
    const repinned = pinFixedItems(lower, sceneOf([guestAt(4, 4, 3, 'g')]), fitProducts, dims);
    expect(repinned.items[0]!.position.y).toBeCloseTo(2.97 - 0.068 + 0.065, 12);
    const fit = verticalFit(
      lower,
      repinned,
      repinned.items[0]!,
      { width: 0.1, depth: 0.1, height: 0.068 },
      effectiveCeilingRecess(repinned, repinned.items[0]!, spotDims(), lower),
    );
    expect(fit.overflow).toBeLessThanOrEqual(1e-6);
    expect(ceilingOverflows(lower, sceneOf([guestAt(4, 4, 3, 'g')]), dims).has('g')).toBe(false);
  });

  it('verticalFit counts the recess for CEILING items only', () => {
    const wall = { ...ceilingItem('x', 4, 4, 2.9), anchor: 'WALL' as const };
    const fit = verticalFit(
      baseRoom(),
      sceneOf([]),
      wall,
      { width: 0.1, depth: 0.1, height: 0.2 },
      0.1,
    );
    expect(fit.overflow).toBeCloseTo(2.9 + 0.2 - 3, 12);
  });
});

describe('capability helper and ids', () => {
  it('recessedCeilingItemIds lists the eligible CIRCLE ceiling guests only', () => {
    const items = [
      guestAt(4, 4, 3, 'g'),
      ceilingItem('legacy', 2, 2, 2.92, 'l'),
      { ...guestAt(5, 5, 3, 'child'), parentItemId: 'g' },
    ];
    const ids = recessedCeilingItemIds(sceneOf(items), products());
    expect([...ids]).toEqual(['g']);
    expect([
      ...recessedCeilingItemIds(
        sceneOf(items),
        new Map([['rec100', spotDims({ recessEligible: false })]]),
      ),
    ]).toEqual([]);
  });

  it('an item with a parentItemId is never listed, even when its product is an eligible guest', () => {
    const child = { ...guestAt(5, 5, 3, 'child'), parentItemId: 'g' };
    expect([...recessedCeilingItemIds(sceneOf([child]), products())]).toEqual([]);
  });

  it('requiredSceneCapabilities: required with a recessed guest, not without, flag-free default unchanged', () => {
    const scene = sceneOf([guestAt(4, 4, 3, 'g'), ceilingItem('legacy', 2, 2, 2.92, 'l')]);
    expect(requiredSceneCapabilities(scene)).toEqual([]);
    expect(requiredSceneCapabilities(scene, new Set())).toEqual([]);
    expect(requiredSceneCapabilities(scene, new Set(['g']))).toEqual(['recess-ceiling-v1']);
    expect(requiredSceneCapabilities(scene, new Set(['l']))).toEqual(['recess-ceiling-v1']);
    expect(requiredSceneCapabilities(scene, new Set(['unrelated']))).toEqual([]);
  });
});

describe('ceilingRecessIssues is inert without a guest', () => {
  it('returns no issue for an empty entry list', () => {
    expect(ceilingRecessIssues(baseRoom(), {}, [] as PlacedEntry[])).toEqual([]);
  });
});
