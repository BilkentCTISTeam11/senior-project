import { describe, expect, it } from 'vitest';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import {
  exteriorLight,
  INTERIOR_SLOTS,
  kelvinToHex,
  lightBudget,
  POINT_DECAY,
  resolveFixtureLights,
  roomBounds,
} from './lighting';

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_POLYGON',
  originClass: 'C',
  floorPolygon: [
    [0, 0],
    [6, 0],
    [6, 3],
    [3, 3],
    [3, 5],
    [0, 5],
  ],
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
};

const scene = (items: SceneDocument['items'], lighting: SceneDocument['lighting']): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'room',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting,
});

const fixture = (
  id: string,
  productId: string,
  x: number,
  y: number,
  z: number,
  wallIndex?: number,
): SceneDocument['items'][number] => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y, z },
  rotationY: 0,
  anchor: wallIndex === undefined ? 'FLOOR' : 'WALL',
  wallIndex,
  origin: 'MANUAL',
});

const fixtures = new Map([
  ['chandelier', { productId: 'chandelier', fixtureType: 'CHANDELIER' as const, width: 1, depth: 1, height: 0.65, anchorType: 'CEILING' as const }],
  ['floor', { productId: 'floor', fixtureType: 'FLOOR_LAMP' as const, width: 0.4, depth: 0.4, height: 1.72, anchorType: 'FLOOR' as const }],
  ['sconce', { productId: 'sconce', fixtureType: 'SCONCE' as const, width: 0.2, depth: 0.1, height: 0.42, anchorType: 'WALL' as const }],
]);

const preset = { fixtureColor: '#fff2d6', fixtureIntensity: 10 };

describe('lighting helpers', () => {
  it('uses a fixed number of slots while reducing touch shadow maps', () => {
    expect(lightBudget('desktop')).toMatchObject({ interiorSlots: INTERIOR_SLOTS, interiorShadows: 2, exteriorShadows: 1, shadowMapSize: 1024 });
    expect(lightBudget('touch')).toMatchObject({ interiorSlots: INTERIOR_SLOTS, interiorShadows: 1, exteriorShadows: 1, shadowMapSize: 512 });
  });

  it('finds AABB room bounds for concave rooms', () => {
    expect(roomBounds(room)).toMatchObject({ minX: 0, maxX: 6, minZ: 0, maxZ: 5, cx: 3, cz: 2.5, height: 2.7 });
    expect(roomBounds(room).radius).toBeCloseTo(Math.hypot(6, 5) / 2);
  });

  it('resolves fixtures deterministically with legacy priority and profile positions', () => {
    const lights = resolveFixtureLights({
      room,
      scene: scene(
        [fixture('floor', 'floor', 1, 0, 1), fixture('chandelier', 'chandelier', 3, 2.05, 2.5), fixture('sconce', 'sconce', 0, 1, 2, 5)],
        { preset: 'DAYLIGHT', fixtureItemId: 'floor' },
      ),
      fixtures,
      preset,
      budget: lightBudget('desktop'),
    });
    expect(lights.map((light) => light.itemId)).toEqual(['floor', 'chandelier', 'sconce']);
    expect(lights[0]).toMatchObject({ castShadow: true, decay: POINT_DECAY, intensity: 5.5 });
    expect(lights[0]!.position[1]).toBeCloseTo(1.6);
    expect(lights[1]!.position[1]).toBeCloseTo(1.99);
    expect(lights[2]!.position[0]).toBeCloseTo(0.12);
  });

  it('respects fixture overrides and does not exceed the shadow budget', () => {
    const lights = resolveFixtureLights({
      room,
      scene: scene(
        [fixture('a', 'chandelier', 1, 2, 1), fixture('b', 'floor', 2, 0, 1), fixture('off', 'sconce', 0, 1, 1, 5)],
        { preset: 'DAYLIGHT', fixtureItemId: null, fixtures: [{ itemId: 'a', intensity: 2, colorTemp: 2700 }, { itemId: 'off', on: false, intensity: 1 }] },
      ),
      fixtures,
      preset,
      budget: lightBudget('touch'),
    });
    expect(lights).toHaveLength(2);
    expect(lights.filter((light) => light.castShadow)).toHaveLength(1);
    expect(lights[0]).toMatchObject({ itemId: 'a', intensity: 20, color: kelvinToHex(2700) });
  });

  it('clamps colour temperature and fits an exterior source around the room', () => {
    expect(kelvinToHex(1000)).toBe(kelvinToHex(2000));
    expect(kelvinToHex(8000)).toBe(kelvinToHex(6500));
    expect(kelvinToHex(2700)).not.toBe(kelvinToHex(6500));
    const exterior = exteriorLight(room, { direction: [0.45, 0.82, 0.35], intensity: 1.6, color: '#fff6e6' }, lightBudget('desktop'));
    expect(exterior.position[1]).toBeGreaterThan(exterior.target[1]);
    expect(exterior.shadow).toMatchObject({ mapSize: 1024, near: 0.5, bias: -0.0005, normalBias: 0.03 });
  });
});
