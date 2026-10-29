import { describe, expect, it } from 'vitest';
import { type CurtainRail, emptyScene, rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { CURTAIN_RAIL_STANDOFF, curtainOnRail, nearestRail, railAt, railForWindow } from './curtainRails';
import { WINDOW_SILL_INWARD_REACH } from './geometry';
import { wallsOf } from './polygon';
import { type ProductDims, validateScene } from './validation';

// 4 x 3 room; wall 0 runs along z = 0 from x = 0 to 4, facing +z.
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [{ id: 'w', wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' }],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const wall = wallsOf(room.floorPolygon)[0]!;
const rail: CurtainRail = railForWindow(room.openings[0]!, wall, room.ceilingHeight, 'r');

describe('curtain rails (54-C)', () => {
  it('puts a rail over a window, a bit wider and above its head, under the ceiling', () => {
    expect(rail).toMatchObject({ wallIndex: 0, offset: 1.25, height: 2.25 });
    expect(rail.length).toBeCloseTo(1.5);
    const tall = railForWindow({ ...room.openings[0]!, sillHeight: 1.4 }, wall, 2.7, 't');
    expect(tall.height).toBeCloseTo(2.65);
  });

  it('finds the rail a curtain hangs from, and the nearest one to snap to', () => {
    expect(railAt([rail], 0, 2)).toBe(rail);
    expect(railAt([rail], 0, 3.5)).toBeNull();
    expect(railAt([rail], 1, 2)).toBeNull();
    expect(nearestRail([rail], 0, 3.5)).toBe(rail);
    expect(nearestRail([rail], 2, 1)).toBeNull();
  });

  it('hangs a curtain in front of the frame and sill, its top at the rod, kept on the rail', () => {
    const p = curtainOnRail(rail, wall, 9, 2.1);
    expect(p.along).toBeCloseTo(2.75);
    expect(p.y).toBeCloseTo(0.15);
    expect(p.z).toBeCloseTo(CURTAIN_RAIL_STANDOFF);
    // The curtain's back (10 cm deep) clears the sill.
    expect(p.z - 0.05).toBeGreaterThan(WINDOW_SILL_INWARD_REACH);
  });

  it('blocks a curtain that is not on a rail', () => {
    const products = new Map<string, ProductDims>([
      ['curtain', { productId: 'curtain', width: 1.4, depth: 0.1, height: 2.1, anchorType: 'WALL', categorySlug: 'perde' }],
    ]);
    const scene = (rails: CurtainRail[]): SceneDocument => ({
      ...emptyScene('room'),
      curtainRails: rails,
      items: [
        { id: 'c', productId: 'curtain', variantId: null, assetVersion: 1, position: { x: 2, y: 0.15, z: CURTAIN_RAIL_STANDOFF }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' },
      ],
    });
    const codes = (rails: CurtainRail[]) =>
      validateScene(room, scene(rails), products, { skipWalkway: true }).issues.map((i) => i.code);
    expect(codes([])).toContain('CURTAIN_NOT_ON_RAIL');
    expect(codes([rail])).not.toContain('CURTAIN_NOT_ON_RAIL');
  });
});
