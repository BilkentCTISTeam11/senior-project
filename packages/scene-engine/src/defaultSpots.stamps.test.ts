import { describe, expect, it } from 'vitest';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { ceilingElevationAt } from './ceilingAreas';
import {
  DEFAULT_SPOT_COLOR_TEMP,
  DEFAULT_SPOT_DIMS,
  DEFAULT_SPOT_PRODUCT_ID,
  defaultSpotItemId,
  defaultSpotLayout,
  defaultSpotStamps,
} from './defaultSpots';
import { lightBudget, litIdsOf, resolveFixtureLights, type DeviceTier } from './lighting';

const rect = (w: number, d: number, height = 2.7): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_POLYGON',
  originClass: 'C',
  floorPolygon: [
    [0, 0],
    [w, 0],
    [w, d],
    [0, d],
  ],
  ceilingHeight: height,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
});
const lShape: RoomDocument = {
  ...rect(4.2, 4.5, 2.8),
  floorPolygon: [
    [0, 0],
    [4.2, 0],
    [4.2, 4.5],
    [1.4, 4.5],
    [1.4, 3.2],
    [0, 3.2],
  ],
};

describe('defaultSpotStamps (CV2-20 20a1, 14.15.4)', () => {
  const room = rect(5, 4);
  const points = [
    [1, 1],
    [2, 1],
    [3, 1],
  ] as const;

  it("is today's entry for every point: on, brightness 1, 3000 K, no beam, no optic (a new room is unchanged in 20a1)", () => {
    const stamps = defaultSpotStamps(room, points, { productId: DEFAULT_SPOT_PRODUCT_ID });
    expect(stamps).toEqual(
      points.map(() => ({ on: true, intensity: 1, colorTemp: DEFAULT_SPOT_COLOR_TEMP })),
    );
    for (const stamp of stamps) {
      expect('beam' in stamp).toBe(false);
      expect('optic' in stamp).toBe(false);
    }
  });

  it('is pure and ignores the look argument until P9 (20f2): equal output for any look', () => {
    const a = defaultSpotStamps(room, points, { productId: DEFAULT_SPOT_PRODUCT_ID });
    expect(defaultSpotStamps(room, points, { productId: DEFAULT_SPOT_PRODUCT_ID }, 2)).toEqual(a);
    expect(defaultSpotStamps(room, [], { productId: DEFAULT_SPOT_PRODUCT_ID })).toEqual([]);
    expect(a[0]).not.toBe(a[1]);
  });
});

describe('the layout simulation agrees with the placed scene (14.15.4 test)', () => {
  const dims = {
    productId: DEFAULT_SPOT_PRODUCT_ID,
    fixtureType: 'SPOT' as const,
    ...DEFAULT_SPOT_DIMS,
    anchorType: 'CEILING' as const,
  };
  const placed = (
    room: RoomDocument,
    points: readonly (readonly [number, number])[],
  ): SceneDocument => {
    const stamps = defaultSpotStamps(room, points, { productId: DEFAULT_SPOT_PRODUCT_ID });
    const items = points.map(([x, z], i) => ({
      id: defaultSpotItemId('placed', i),
      productId: DEFAULT_SPOT_PRODUCT_ID,
      variantId: null,
      assetVersion: 1,
      position: { x, y: ceilingElevationAt(room, x, z) - DEFAULT_SPOT_DIMS.height, z },
      rotationY: 0,
      anchor: 'CEILING' as const,
      origin: 'MANUAL' as const,
    }));
    return {
      schemaVersion: 1,
      roomId: 'room',
      items,
      floor: { key: 'floor/oak-light' },
      defaultWall: { key: 'wall/paint-white' },
      walls: [],
      openings: [],
      lighting: {
        preset: 'DAYLIGHT',
        fixtureItemId: null,
        fixtures: items.map((item, i) => ({ itemId: item.id, ...stamps[i]! })),
        defaultSpotIds: items.map((item) => item.id),
        defaultSpotsOn: true,
      },
    };
  };
  const rooms: [string, RoomDocument][] = [
    ['3 x 3 m', rect(3, 3)],
    ['5 x 4 m', rect(5, 4)],
    ['6 x 5 m (over budget)', rect(6, 5)],
    ['8 x 8 m (spots that only glow)', rect(8, 8)],
    ['L-shaped template', lShape],
  ];
  for (const [name, room] of rooms) {
    it(`${name}: allLit equals "every placed spot is lit" on desktop`, () => {
      const layout = defaultSpotLayout(room);
      const scene = placed(room, layout.points as [number, number][]);
      const lights = resolveFixtureLights({
        room,
        scene,
        fixtures: new Map([[DEFAULT_SPOT_PRODUCT_ID, dims]]),
        budget: lightBudget('desktop' as DeviceTier),
      });
      const lit = litIdsOf(lights);
      expect(layout.allLit).toBe(lit.size === layout.points.length);
      expect(lit.size).toBeGreaterThan(0);
      if (name.startsWith('8 x 8')) expect(layout.allLit).toBe(false);
      // Both tiers resolve the same lights (only the shadow casters differ).
      const touch = resolveFixtureLights({
        room,
        scene,
        fixtures: new Map([[DEFAULT_SPOT_PRODUCT_ID, dims]]),
        budget: lightBudget('touch'),
      });
      expect(touch.map((l) => [l.itemId, l.intensity, l.angle])).toEqual(
        lights.map((l) => [l.itemId, l.intensity, l.angle]),
      );
    });
  }
});
