import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  rectangularRoomPolygon,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import {
  CURTAIN_RAIL_STANDOFF,
  curtainCentreOnRail,
  curtainOnRail,
  railAt,
  railForWindow,
  railHeight,
} from './curtainRails';
import { wallsOf } from './polygon';
import { type ProductDims, validateScene } from './validation';

/**
 * CV2-16g3a section 9: the G3a curtain pairs are 1.4 / 2.0 / 2.8 m wide, 2.55 m tall (hem to heading top) and about 0.12 m deep, origin
 * bottom-centre on the rod line. A rail made for a 1.2 m window is 1.5 m long, so a 2.0 m pair is wider than its rail: it is centred on it,
 * never blocked (`curtainCentreOnRail`), and `railAt` finds the rail at its centre.
 */
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [
    {
      id: 'w',
      wallIndex: 0,
      type: 'WINDOW',
      width: 1.2,
      height: 1.2,
      sillHeight: 0.9,
      offset: 1.4,
      swing: 'NONE',
    },
  ],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const wall = wallsOf(room.floorPolygon)[0]!;
const rail = railForWindow(room.openings[0]!, wall, room, 'r');
const window = room.openings[0]!;
const windowCentre = window.offset + window.width / 2;

const dims = (widthM: number): ProductDims => ({
  productId: `curtain-${widthM}`,
  width: widthM,
  depth: 0.12,
  height: 2.55,
  anchorType: 'WALL',
  categorySlug: 'perde',
});
const place = (widthM: number, requestedAlong: number) => {
  const rod = railHeight(rail, room);
  const p = curtainOnRail(rail, wall, requestedAlong, 2.55, rod, widthM);
  const scene: SceneDocument = {
    ...emptyScene('room'),
    curtainRails: [rail],
    items: [
      {
        id: 'c',
        productId: `curtain-${widthM}`,
        variantId: null,
        assetVersion: 1,
        position: { x: p.x, y: p.y, z: p.z },
        rotationY: 0,
        anchor: 'WALL',
        wallIndex: 0,
        origin: 'MANUAL',
      },
    ],
  };
  const result = validateScene(room, scene, new Map([[`curtain-${widthM}`, dims(widthM)]]), {
    skipWalkway: true,
  });
  return { p, issues: result.issues.map((i) => i.code) };
};

describe('G3a curtain pairs on rails (CV2-16g3a)', () => {
  it('the rail made for a 1.2 m window is 1.5 m long, narrower than a 2.0 m pair', () => {
    expect(rail.length).toBeCloseTo(1.5);
    expect(rail.offset).toBeCloseTo(1.25);
  });

  it('a 2.0 m pair on the rail is centred on it, found by railAt, and raises no CURTAIN_NOT_ON_RAIL', () => {
    const { p, issues } = place(2.0, windowCentre);
    expect(p.along).toBeCloseTo(rail.offset + rail.length / 2);
    expect(railAt([rail], 0, p.along)).toBe(rail);
    expect(p.z).toBeCloseTo(CURTAIN_RAIL_STANDOFF);
    expect(issues).not.toContain('CURTAIN_NOT_ON_RAIL');
    expect(issues).not.toContain('WALL_ITEM_DETACHED');
    expect(issues).not.toContain('WALL_PENETRATION');
  });

  it('a 2.8 m pair on a 1.5 m rail is centred, not blocked, wherever it was asked for', () => {
    const middle = rail.offset + rail.length / 2;
    expect(curtainCentreOnRail(rail, 0.2, 2.8)).toBeCloseTo(middle);
    expect(curtainCentreOnRail(rail, 3.9, 2.8)).toBeCloseTo(middle);
    for (const asked of [0.3, windowCentre, 3.7]) {
      const { p, issues } = place(2.8, asked);
      expect(p.along).toBeCloseTo(middle);
      expect(issues).not.toContain('CURTAIN_NOT_ON_RAIL');
    }
  });

  it('a pair narrower than the rail keeps the requested position inside it; the 1.4 m pair is not blocked either', () => {
    const { p, issues } = place(1.4, windowCentre);
    expect(p.along).toBeCloseTo(windowCentre);
    expect(issues).not.toContain('CURTAIN_NOT_ON_RAIL');
  });
});
