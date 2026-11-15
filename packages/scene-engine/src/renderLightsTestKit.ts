/** LV-8i-0 test kit: rooms, fixture facts, scene builders and a seeded random-scene generator shared by the renderLights tests. Test kit only. */
import { type CapturedObject, type FixtureLight, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { DEFAULT_SPOT_PRODUCT_ID, SPOT_LUMEN_BY_PRODUCT_ID } from './defaultSpotProduct';
import { type FixtureDims } from './lighting';

export const rectRoom = (ceilingHeight = 2.7): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: [
    [0, 0],
    [6, 0],
    [6, 5],
    [0, 5],
  ],
  ceilingHeight,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
});

export const lRoom = (): RoomDocument => ({
  ...rectRoom(),
  source: 'CONFIGURATOR_POLYGON',
  floorPolygon: [
    [0, 0],
    [6, 0],
    [6, 3],
    [3, 3],
    [3, 5],
    [0, 5],
  ],
});

const dims = (
  productId: string,
  fixtureType: FixtureDims['fixtureType'],
  anchorType: FixtureDims['anchorType'],
  width: number,
  depth: number,
  height: number,
): [string, FixtureDims] => [productId, { productId, fixtureType, width, depth, height, anchorType }];

/** One product per fixture type and per body shape the inventory distinguishes. */
export const kitFixtures = new Map<string, FixtureDims>([
  dims('chandelier', 'CHANDELIER', 'CEILING', 1, 1, 0.65),
  dims('pendant', 'PENDANT', 'CEILING', 0.4, 0.4, 0.5),
  dims('floor', 'FLOOR_LAMP', 'FLOOR', 0.4, 0.4, 1.7),
  dims('table', 'TABLE_LAMP', 'FLOOR', 0.3, 0.3, 0.5),
  dims('sconce', 'SCONCE', 'WALL', 0.2, 0.1, 0.3),
  dims('panel', 'PANEL', 'CEILING', 0.6, 0.6, 0.05),
  dims('panelWall', 'PANEL', 'WALL', 0.6, 0.05, 0.4),
  dims('linearShort', 'LINEAR', 'CEILING', 0.8, 0.05, 0.05),
  dims('linearLong', 'LINEAR', 'CEILING', 1.8, 0.05, 0.05),
  dims('linearDepth', 'LINEAR', 'CEILING', 0.05, 1.6, 0.05),
  dims('linearWall', 'LINEAR', 'WALL', 0.05, 0.05, 1.6),
  dims('strip', 'LED_STRIP', 'CEILING', 2, 0.02, 0.02),
  dims('none', 'NONE', 'FLOOR', 0.5, 0.5, 0.5),
  dims(DEFAULT_SPOT_PRODUCT_ID, 'SPOT', 'CEILING', 0.1, 0.1, 0.035),
  dims('spotPlain', 'SPOT', 'CEILING', 0.09, 0.09, 0.06),
  ...Object.keys(SPOT_LUMEN_BY_PRODUCT_ID)
    .filter((id) => id !== DEFAULT_SPOT_PRODUCT_ID)
    .map((id) => dims(id, 'SPOT', 'CEILING', 0.08, 0.08, 0.04)),
]);

export const placed = (
  id: string,
  product: string,
  x: number,
  y: number,
  z: number,
  extra: Partial<PlacedItem> = {},
): PlacedItem => {
  const anchor = kitFixtures.get(product)?.anchorType ?? 'CEILING';
  return {
    id,
    productId: product,
    variantId: null,
    assetVersion: 1,
    position: { x, y, z },
    rotationY: 0,
    anchor,
    ...(anchor === 'WALL' ? { wallIndex: 0 } : {}),
    origin: 'MANUAL',
    ...extra,
  };
};

export const sceneOf = (
  items: PlacedItem[] = [],
  lighting: Partial<SceneDocument['lighting']> = {},
  extra: Partial<SceneDocument> = {},
): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'room',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null, ...lighting },
  ...extra,
});

export const capturedObject = (
  id: string,
  category: string,
  x: number,
  y: number,
  z: number,
  height = 0.6,
  extra: Partial<CapturedObject> = {},
): CapturedObject => ({
  id,
  category,
  width: 0.6,
  depth: 0.6,
  height,
  position: { x, y, z },
  rotationY: 0,
  visible: true,
  userCorrected: false,
  ...extra,
});

/** mulberry32: a small seeded PRNG, so the generated scenes are the same on every machine. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CAPTURED_CATEGORIES = ['lighting.spotlight', 'lighting.chandelier', 'lighting.pendant', 'lighting.wall_sconce', 'lighting.floor_lamp', 'lighting.table_lamp', 'seating.sofa'];
const OPTICS = ['OPAL', 'HONEYCOMB', 'SPREAD', 'OVAL', 'WASH'] as const;

/** A random scene of fixtures, overrides, captured lights and switches: the input of the differential test. */
export function randomScene(seed: number): { room: RoomDocument; scene: SceneDocument } {
  const rnd = prng(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)]!;
  const between = (lo: number, hi: number) => lo + rnd() * (hi - lo);
  const room = rnd() < 0.5 ? rectRoom(pick([2.4, 2.7, 3.2])) : lRoom();
  const walls = room.floorPolygon.length;
  const productIds = [...kitFixtures.keys()];
  const itemCount = Math.floor(rnd() < 0.3 ? between(8, 22) : between(0, 9));
  const items: PlacedItem[] = [];
  for (let i = 0; i < itemCount; i += 1) {
    // Bias to spots so merges happen (more than the 6 slots).
    const pid = rnd() < 0.45 ? pick([DEFAULT_SPOT_PRODUCT_ID, 'spotPlain', ...Object.keys(SPOT_LUMEN_BY_PRODUCT_ID)]) : pick(productIds);
    const anchor = kitFixtures.get(pid)!.anchorType;
    const y = anchor === 'CEILING' ? between(2.3, 2.7) : anchor === 'WALL' ? between(0.8, 2) : 0;
    items.push(
      placed(`i${i}`, pid, between(0.2, 5.8), y, between(0.2, 4.8), {
        rotationY: pick([0, Math.PI / 2, Math.PI, between(-3, 3)]),
        anchor: rnd() < 0.08 ? 'SURFACE' : anchor,
        ...(anchor === 'WALL' || rnd() < 0.05 ? { wallIndex: Math.floor(rnd() * walls) } : {}),
      }),
    );
  }
  const fixtures: FixtureLight[] = [];
  for (const item of items) {
    if (rnd() < 0.55) continue;
    fixtures.push({
      itemId: item.id,
      on: rnd() < 0.85,
      intensity: rnd() < 0.6 ? 1 : between(0, 3),
      ...(rnd() < 0.4 ? { colorTemp: Math.round(between(2000, 6500)) } : {}),
      ...(rnd() < 0.3 ? { angle: between(10, 90) } : {}),
      ...(rnd() < 0.4 ? { beam: pick([24, 36, 60, 100, 150, 77, 12]) } : {}),
      ...(rnd() < 0.3 ? { optic: pick(OPTICS) } : {}),
    });
  }
  if (rnd() < 0.15) fixtures.push({ itemId: 'dangling', on: true, intensity: 1 });
  const defaultSpotIds = items.filter((item) => item.productId === DEFAULT_SPOT_PRODUCT_ID && rnd() < 0.8).map((item) => item.id);
  const captured: CapturedObject[] = [];
  const capturedCount = Math.floor(rnd() < 0.5 ? between(0, 12) : 0);
  for (let i = 0; i < capturedCount; i += 1) {
    const category = pick(CAPTURED_CATEGORIES);
    const height = between(0.1, 1.9);
    // A third of the ceiling lights sit at the ceiling (beam guard) and some on top of a default spot (de-dupe).
    const atCeiling = rnd() < 0.33;
    captured.push(
      capturedObject(`o${i}`, category, between(0.2, 5.8), atCeiling ? room.ceilingHeight - height : between(0, 2), between(0.2, 4.8), height, {
        visible: rnd() < 0.9,
        rotationY: between(-3, 3),
      }),
    );
    if (rnd() < 0.15 && items.length) {
      const spot = items[Math.floor(rnd() * items.length)]!;
      captured.push(capturedObject(`d${i}`, 'lighting.spotlight', spot.position.x + between(-0.2, 0.2), room.ceilingHeight - 0.05, spot.position.z, 0.05));
    }
  }
  for (const object of captured) {
    if (rnd() < 0.2) fixtures.push({ itemId: `cap:${object.id}`, on: rnd() < 0.7, intensity: between(0, 3), ...(rnd() < 0.4 ? { angle: between(10, 90) } : {}) });
  }
  return {
    room: { ...room, capturedObjects: captured },
    scene: sceneOf(items, {
      preset: 'DAYLIGHT',
      fixtureItemId: items.length && rnd() < 0.2 ? pick(items).id : null,
      ...(fixtures.length ? { fixtures } : {}),
      ...(defaultSpotIds.length ? { defaultSpotIds } : {}),
      ...(rnd() < 0.3 ? { defaultSpotsOn: rnd() < 0.5 } : {}),
      ...(rnd() < 0.3 ? { capturedLightsOn: rnd() < 0.5 } : {}),
    }),
  };
}
