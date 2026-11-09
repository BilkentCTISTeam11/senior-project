import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  rectangularRoomPolygon,
  type RoomDocument,
  type RoomOpening,
  type SceneDocument,
} from '@keyif/scene-schema';
import { railForWindow, railHeight } from './curtainRails';
import {
  openingCollisionVolumes,
  OPENING_FRAME_DEPTH,
  windowHasSillLedge,
  WINDOW_SILL_HEIGHT,
  WINDOW_SILL_INWARD_REACH,
} from './geometry';
import { effectiveFit, type OpeningFitSpec } from './openingProducts';
import { wallsOf } from './polygon';
import { openingProductRuleIssues, type ProductDims } from './validation';

/**
 * CV2-16g2a (docs/tasks/catalog/CV2-16g2a-windows.md rev 2, sections 5 and 8.1): the PVC windows are fitted into their openings at their OUTER
 * size, width = nominal (no sideways denizlik overhang) and height = nominal + 0.02, with the spec sill 0.90. A curtain rail over a fitted
 * 1.2 / 1.5 / 1.8 m window is therefore exactly 1.50 / 1.80 / 2.10 m, and the engine's own collision ledge (`openingCollisionVolumes`) is the only ledge
 * (the GLB is not a collision source), so nothing is counted twice.
 *
 * The outer sizes below (width = nominal, height = nominal + 0.02) are `g2aOuterSize` of the catalogue tables; this package does not depend on
 * `@keyif/catalog-manifest`, so the same sizes are pinned in `opening-g2a.test.ts` ("pins the outer sizes the engine tests rely on").
 */
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 3),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const wall = wallsOf(room.floorPolygon)[0]!;

/** The reviewed PVC windows: nominal width x height in metres and the model's outer height (nominal + 0.02). */
const WINDOWS = [
  { name: 'sabit 120x120', operation: 'FIXED', width: 1.2, nominalHeight: 1.2, rail: 1.5 },
  { name: 'vasistas 90x140', operation: 'TILT_TURN', width: 0.9, nominalHeight: 1.4, rail: 1.2 },
  {
    name: 'cift kanat 150x140',
    operation: 'DOUBLE_LEAF',
    width: 1.5,
    nominalHeight: 1.4,
    rail: 1.8,
  },
  {
    name: 'cift kanat 180x140',
    operation: 'DOUBLE_LEAF',
    width: 1.8,
    nominalHeight: 1.4,
    rail: 2.1,
  },
] as const;

const spec = (operation: OpeningFitSpec['operation']): OpeningFitSpec => ({
  openingType: 'WINDOW',
  operation,
  sillHeight: 0.9,
});
const outer = (w: (typeof WINDOWS)[number]) => ({ width: w.width, height: w.nominalHeight + 0.02 });
/** An opening the editor created by default (1.2 x 1.2, sill 0.9) with the product picked into it. */
const fitted = (w: (typeof WINDOWS)[number], base: Partial<RoomOpening> = {}): RoomOpening => {
  const opening: RoomOpening = {
    id: 'w',
    wallIndex: 0,
    type: 'WINDOW',
    width: 1.2,
    height: 1.2,
    // the editor's default window sill: a picked window keeps the opening's sill (CV2-16g2a section 9), so the collision test sets it explicitly
    sillHeight: 0.9,
    offset: 2.4,
    swing: 'NONE',
    ...base,
  };
  const fit = effectiveFit(spec(w.operation), outer(w), opening, {
    wallLength: wall.length,
    ceilingHeight: room.ceilingHeight,
    siblings: [],
  });
  expect(fit.blocked).toBeNull();
  const patch = fit.patch!;
  return {
    ...opening,
    width: patch.width,
    height: patch.height,
    offset: patch.offset,
    sillHeight: patch.sillHeight,
  };
};

describe('PVC windows fitted into an opening (CV2-16g2a)', () => {
  it('picking a PVC window resizes the hole to its outer size (width = nominal, height = nominal + 0.02) and keeps the sill of the opening', () => {
    for (const w of WINDOWS) {
      const o = fitted(w);
      expect(o.width).toBeCloseTo(w.width, 9);
      expect(o.height).toBeCloseTo(w.nominalHeight + 0.02, 9);
      expect(o.sillHeight).toBe(0.9);
    }
    // the spec says 0.90, but the opening's own sill is kept (section 9)
    for (const sill of [0.6, 1.1])
      for (const w of WINDOWS) expect(fitted(w, { sillHeight: sill }).sillHeight).toBe(sill);
  });

  it('a curtain auto-rail over a fitted 1.2 / 1.5 / 1.8 m window is exactly 1.50 / 1.80 / 2.10 m', () => {
    const rails = [1.2, 1.5, 1.8].map((width) => {
      const w = WINDOWS.find((x) => x.width === width)!;
      const o = fitted(w);
      // the opening is part of the room, so the rail height goes through `windowHeadUnder` (the head of the window under it)
      return { w, o, rail: railForWindow(o, wall, { ...room, openings: [o] }, 'r') };
    });
    expect(rails.map(({ rail }) => rail.length)).toEqual([
      expect.closeTo(1.5, 9),
      expect.closeTo(1.8, 9),
      expect.closeTo(2.1, 9),
    ]);
    // the rail starts 0.15 m before the window and sits 0.15 m above the head of the fitted window (sill + outer height)
    for (const { w, o, rail } of rails) {
      expect(rail.offset).toBeCloseTo(o.offset - 0.15, 9);
      const head = 0.9 + w.nominalHeight + 0.02;
      expect(rail.height).toBeCloseTo(head + 0.15, 9);
      expect(railHeight(rail, { ...room, openings: [o] })).toBeCloseTo(head + 0.15, 9);
    }
  });

  it('the narrow 0.9 m vasistas gets a 1.20 m rail (window width + 0.30)', () => {
    const o = fitted(WINDOWS[1]);
    const rail = railForWindow(o, wall, { ...room, openings: [o] }, 'r');
    expect(rail.length).toBeCloseTo(1.2, 9);
  });

  it('openingCollisionVolumes for sill 0.9 returns exactly [frame, sill]: the engine ledge is the only ledge', () => {
    for (const w of WINDOWS) {
      const o = fitted(w);
      expect(windowHasSillLedge(o)).toBe(true);
      const volumes = openingCollisionVolumes(wall, o);
      expect(volumes).toHaveLength(2);
      const [frame, sill] = volumes;
      // volume 1: the frame, the opening's own footprint over its whole height band
      const frameAlong = frame!.corners.map((p) => p[0]);
      expect(Math.max(...frameAlong) - Math.min(...frameAlong)).toBeCloseTo(o.width, 9);
      expect(Math.max(...frame!.corners.map((p) => p[1] - wall.start[1]))).toBeCloseTo(
        OPENING_FRAME_DEPTH,
        9,
      );
      expect(frame!.vMin).toBeCloseTo(0.9, 9);
      expect(frame!.vMax).toBeCloseTo(0.9 + o.height, 9);
      // volume 2: the 3 cm ledge directly under the sill, 4 cm wider on each side, reaching WINDOW_SILL_INWARD_REACH into the room
      expect(sill!.vMin).toBeCloseTo(0.9 - WINDOW_SILL_HEIGHT, 9);
      expect(sill!.vMax).toBeCloseTo(0.9, 9);
      const along = sill!.corners.map((p) => p[0]);
      expect(Math.max(...along) - Math.min(...along)).toBeCloseTo(o.width + 0.08, 9);
      const inward = sill!.corners.map((p) => p[1] - wall.start[1]);
      expect(Math.max(...inward)).toBeCloseTo(WINDOW_SILL_INWARD_REACH, 9);
    }
  });

  it('the balcony door (a DOOR, sill 0) has no ledge: the volumes are exactly [frame]', () => {
    const door: RoomOpening = {
      id: 'd',
      wallIndex: 0,
      type: 'DOOR',
      width: 0.9,
      height: 2.22,
      sillHeight: 0,
      offset: 2,
      swing: 'INWARD_LEFT',
    };
    expect(windowHasSillLedge(door)).toBe(false);
    const volumes = openingCollisionVolumes(wall, door);
    expect(volumes).toHaveLength(1);
    expect(volumes[0]!.vMin).toBe(0);
    expect(volumes[0]!.vMax).toBeCloseTo(2.22, 9);
    expect(Math.max(...volumes[0]!.corners.map((p) => p[1] - wall.start[1]))).toBeCloseTo(
      OPENING_FRAME_DEPTH,
      9,
    );
  });

  const productDims = (w: (typeof WINDOWS)[number]): ProductDims => ({
    productId: 'pvc',
    width: w.width,
    height: w.nominalHeight + 0.02,
    depth: 0.16,
    anchorType: 'WALL',
    categorySlug: 'pencere',
    openingSpec: { ...spec(w.operation), width: w.width, height: w.nominalHeight + 0.02 },
  });
  const productIssues = (w: (typeof WINDOWS)[number], o: RoomOpening) =>
    openingProductRuleIssues(
      { ...room, openings: [o] },
      { ...emptyScene('room'), openings: [{ openingId: o.id, productId: 'pvc' }] } as SceneDocument,
      new Map([['pvc', productDims(w)]]),
    ).map((i) => i.code);

  it('a fitted PVC window raises no OPENING_PRODUCT_* rule issue (neither misfit nor type mismatch)', () => {
    for (const w of WINDOWS) expect(productIssues(w, fitted(w))).toEqual([]);
  });

  it('negative control: the same product in an opening that is not fitted to it (0.9 m wide for a 1.5 m window) is an OPENING_PRODUCT_MISFIT', () => {
    const w = WINDOWS[2];
    const unfitted: RoomOpening = {
      id: 'w',
      wallIndex: 0,
      type: 'WINDOW',
      width: 0.9,
      height: 1.2,
      sillHeight: 0.6,
      offset: 2.4,
      swing: 'NONE',
    };
    expect(productIssues(w, unfitted)).toEqual(['OPENING_PRODUCT_MISFIT']);
    // the picker's default opening (1.2 x 1.2, sill 0.6) is within the 5 cm fit tolerance of a 1.2 x 1.22 window: the pick keeps the sill, no misfit
    expect(productIssues(WINDOWS[0], { ...unfitted, width: 1.2, height: 1.2 })).toEqual([]);
  });
});
