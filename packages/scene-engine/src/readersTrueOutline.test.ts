import { describe, expect, it } from 'vitest';
import { emptyScene, type CeilingArea, type CurtainRail, type PlacedItem, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { railLocalCeiling } from './curtainRails';
import { ceilingHolePlanes } from './ceilingHoles';
import { DEFAULT_SPOT_CLEARANCE, defaultSpotLayout } from './defaultSpots';
import { addStep } from './areaSteps';
import { polygonArea } from './polygon';
import { RECT_5X4, room } from './areaTestKit';
import type { ProductDims } from './validation';

/**
 * LV-8a: pinned behaviour of readers that used the area's bounding-rectangle corners and now use its true outline. A
 * 1-area SPLIT ceiling room (a diagonal step: a right triangle) separates the two; the extrude hashes do not see this.
 */
const stepRoom = (floor: Vec2[], line: { a: Vec2; b: Vec2; side: 1 | -1 }) => {
  const res = addStep(room(floor), 'ceiling', { ...line, rise: 0.3 }, undefined, { ceilingMax: 1 });
  if (!res.ok) throw new Error(res.message);
  return res.areas[0] as CeilingArea;
};
const triangle = stepRoom(RECT_5X4, { a: [0, 3], b: [3, 0], side: -1 }); // [[0,3],[0,0],[3,0]]

describe('readers use the true outline of a split ceiling area (LV-8a)', () => {
  it('curtainRails.railLocalCeiling: a rod past the diagonal but inside the bounding box is under the main ceiling', () => {
    expect(triangle.polygon).toHaveLength(3);
    const r = { floorPolygon: RECT_5X4, ceilingHeight: 2.7, ceilingAreas: [triangle], ceilingFrame: undefined, openings: [] };
    const rail = (offset: number) => ({ wallIndex: 0, offset, length: 0.1, height: 2.2, mount: 'WALL' }) as unknown as CurtainRail;
    expect(railLocalCeiling(rail(2.9), r)).toBe(2.7); // rect corners would give 2.4
    expect(railLocalCeiling(rail(0.5), r)).toBeCloseTo(2.4, 9); // under the triangle
  });

  it('defaultSpots: the diagonal edge keeps its clearance (the bounding rectangle would have none there)', () => {
    const r = { ...room(RECT_5X4, { ceilingAreas: [triangle] }), schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', openings: [], capturedObjects: [], structures: [] } as unknown as RoomDocument;
    const layout = defaultSpotLayout(r);
    expect(layout.points.length).toBeGreaterThan(0);
    const clearance = DEFAULT_SPOT_CLEARANCE.footprintRadius + DEFAULT_SPOT_CLEARANCE.ceilingEdge;
    for (const [x, z] of layout.points) {
      const dist = Math.abs(x + z - 3) / Math.SQRT2; // distance to the line x + z = 3
      const insideSegment = x >= -0.01 && z >= -0.01 && x + z < 3 + clearance; // near the hypotenuse segment
      if (insideSegment || dist < clearance) expect(dist).toBeGreaterThanOrEqual(clearance - 1e-6);
    }
  });

  it('ceilingHoles: the plane of a split area is the triangle, not its rectangle', () => {
    const dims: ProductDims = {
      productId: 'rec100', width: 0.1, depth: 0.1, height: 0.068, anchorType: 'CEILING', allowedAnchors: ['CEILING'],
      fixtureType: 'SPOT', resolvedRecessDepth: 0.065, recessEligible: true, recessShape: 'CIRCLE', recessPlacementReason: null,
    };
    const guest: PlacedItem = {
      id: 'g', productId: 'rec100', variantId: null, assetVersion: 1, anchor: 'CEILING',
      position: { x: 0.8, y: 2.3, z: 0.8 }, rotationY: 0, origin: 'MANUAL',
    };
    const r = { ...room(RECT_5X4, { ceilingAreas: [triangle] }), schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', openings: [], capturedObjects: [] } as unknown as RoomDocument;
    const planes = ceilingHolePlanes(r, { ...emptyScene('r'), items: [guest] }, new Map([[dims.productId, dims]]));
    const plane = planes.get('area:0')!;
    expect(plane).toBeDefined();
    expect(polygonArea(plane.outline)).toBeCloseTo(4.5, 6); // the triangle (3 x 3 / 2), not 9
  });
});
