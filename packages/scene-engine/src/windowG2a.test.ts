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
  openingFrameFootprint,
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
    sillHeight: 0.6,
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
  it('picking a PVC window resizes the hole to its outer size (width = nominal, height = nominal + 0.02) and sets the 0.90 sill', () => {
    for (const w of WINDOWS) {
      const o = fitted(w);
      expect(o.width).toBeCloseTo(w.width, 9);
      expect(o.height).toBeCloseTo(w.nominalHeight + 0.02, 9);
      expect(o.sillHeight).toBe(0.9);
    }
  });

  it('a curtain auto-rail over a fitted 1.2 / 1.5 / 1.8 m window is exactly 1.50 / 1.80 / 2.10 m', () => {
    const rails = [1.2, 1.5, 1.8].map((width) => {
      const w = WINDOWS.find((x) => x.width === width)!;
      const o = fitted(w);
      return railForWindow(o, wall, room, 'r');
    });
    expect(rails.map((r) => r.length)).toEqual([
      expect.closeTo(1.5, 9),
      expect.closeTo(1.8, 9),
      expect.closeTo(2.1, 9),
    ]);
    // the rail starts 0.15 m before the window and is raised to the head of the fitted window (sill + outer height + overhang)
    for (const [i, width] of [1.2, 1.5, 1.8].entries()) {
      const w = WINDOWS.find((x) => x.width === width)!;
      const o = fitted(w);
      expect(rails[i]!.offset).toBeCloseTo(o.offset - 0.15, 9);
      expect(railHeight(rails[i]!, room)).toBeCloseTo(0.9 + w.nominalHeight + 0.02 + 0.15, 9);
    }
  });

  it('the narrow 0.9 m vasistas gets a 1.20 m rail (window width + 0.30)', () => {
    const rail = railForWindow(fitted(WINDOWS[1]), wall, room, 'r');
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
      expect(frame).toEqual(openingFrameFootprint(wall, o));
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
    expect(openingCollisionVolumes(wall, door)).toEqual([openingFrameFootprint(wall, door)]);
  });

  it('a fitted PVC window raises no OPENING_PRODUCT_* warning (the GLB denizlik and the engine ledge are not counted twice)', () => {
    for (const w of WINDOWS) {
      const o = fitted(w);
      const dims: ProductDims = {
        productId: 'pvc',
        width: w.width,
        height: w.nominalHeight + 0.02,
        depth: 0.16,
        anchorType: 'WALL',
        categorySlug: 'pencere',
        openingSpec: { ...spec(w.operation), width: w.width, height: w.nominalHeight + 0.02 },
      };
      const scene: SceneDocument = {
        ...emptyScene('room'),
        openings: [{ openingId: o.id, productId: 'pvc' }],
      };
      const issues = openingProductRuleIssues(
        { ...room, openings: [o] },
        scene,
        new Map([['pvc', dims]]),
      );
      expect(issues.map((i) => i.code)).toEqual([]);
    }
  });
});
