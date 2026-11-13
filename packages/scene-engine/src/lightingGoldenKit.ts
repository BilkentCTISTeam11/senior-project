/** Scenarios for the byte-identity golden of `resolveFixtureLights` (fixtures/lighting-golden.json, produced by the code before M9-1c2-c). Test kit only. */
import { type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { DEFAULT_SPOT_PRODUCT_ID } from './defaultSpotProduct';
import { type DeviceTier, type FixtureDims } from './lighting';

export const goldenRoom: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: [
    [0, 0],
    [6, 0],
    [6, 5],
    [0, 5],
  ],
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const dims = (
  productId: string,
  fixtureType: FixtureDims['fixtureType'],
  anchorType: FixtureDims['anchorType'],
  w = 0.5,
  h = 0.5,
): [string, FixtureDims] => [
  productId,
  { productId, fixtureType, width: w, depth: w, height: h, anchorType },
];
export const goldenFixtures = new Map<string, FixtureDims>([
  dims('chandelier', 'CHANDELIER', 'CEILING', 1, 0.65),
  dims('floor', 'FLOOR_LAMP', 'FLOOR', 0.4, 1.7),
  dims('sconce', 'SCONCE', 'WALL', 0.2, 0.3),
  dims('panel', 'PANEL', 'CEILING', 0.6, 0.05),
  dims('linear', 'LINEAR', 'CEILING', 1.8, 0.05),
  dims(DEFAULT_SPOT_PRODUCT_ID, 'SPOT', 'CEILING', 0.1, 0.035),
]);
const item = (
  id: string,
  productId: string,
  x: number,
  y: number,
  z: number,
  anchor: PlacedItem['anchor'] = 'CEILING',
  wallIndex?: number,
): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y, z },
  rotationY: 0,
  anchor,
  ...(wallIndex === undefined ? {} : { wallIndex }),
  origin: 'MANUAL',
});
const sceneOf = (
  items: PlacedItem[],
  lighting: Partial<SceneDocument['lighting']> = {},
): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'room',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null, ...lighting },
});
const spots = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    item(`sp${i}`, DEFAULT_SPOT_PRODUCT_ID, 1 + (i % 4) * 0.4, 2.66, 1 + Math.floor(i / 4) * 0.4),
  );
const mixed = [
  item('ch', 'chandelier', 3, 2.05, 2.5),
  item('fl', 'floor', 1, 0, 1, 'FLOOR'),
  item('sc', 'sconce', 0, 1.4, 2, 'WALL', 3),
  item('pa', 'panel', 4, 2.65, 1),
  item('li', 'linear', 2, 2.65, 4),
];

export interface GoldenScenario {
  name: string;
  tier: DeviceTier;
  input: {
    room: RoomDocument;
    scene: SceneDocument;
    fixtures: Map<string, FixtureDims>;
    defaults?: { color?: string; intensity?: number };
  };
}
const sofa = {
  id: 'sofa',
  category: 'seating.sofa',
  width: 2,
  depth: 1,
  height: 0.8,
  position: { x: 3, y: 0, z: 2 },
  rotationY: 0,
  visible: true,
  userCorrected: false,
};
const withSofa: RoomDocument = { ...goldenRoom, capturedObjects: [sofa] };
const defaults = { color: '#fff2d6', intensity: 10 };

export function goldenScenarios(): GoldenScenario[] {
  const out: GoldenScenario[] = [];
  for (const tier of ['desktop', 'touch'] as const)
    for (const [name, items, lighting] of [
      ['empty', [], {}],
      ['mixed', mixed, {}],
      ['mixed-legacy', mixed, { fixtureItemId: 'fl' }],
      ['spots-7', spots(7), {}],
      ['spots-12-merge', spots(12), {}],
      ['mixed+spots-merge', [...mixed, ...spots(10)], { fixtureItemId: 'ch' }],
      [
        'override',
        mixed,
        {
          fixtures: [
            { itemId: 'ch', on: false, intensity: 1 },
            { itemId: 'fl', on: true, intensity: 0.5, colorTemp: 3000 },
          ],
        },
      ],
    ] as [string, PlacedItem[], Partial<SceneDocument['lighting']>][]) {
      const scene = sceneOf([...items], { ...lighting });
      out.push({
        name: `${tier}/${name}`,
        tier,
        input: { room: goldenRoom, scene, fixtures: goldenFixtures, defaults },
      });
      out.push({
        name: `${tier}/${name}/sofa-room`,
        tier,
        input: { room: withSofa, scene, fixtures: goldenFixtures },
      });
    }
  return out;
}
