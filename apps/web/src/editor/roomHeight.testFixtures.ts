/** Task 61 test fixtures shared by the C/D UI tests: the spec's 285 cm room with a chandelier, wardrobe, AC and door. */
import { type PlacedItem, type RoomDocument, type SceneDocument, rectangularRoomPolygon } from '@keyif/scene-schema';
import { wallsOf } from '@keyif/scene-engine';
import { type EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';

export const door = {
  id: 'door',
  wallIndex: 0,
  type: 'DOOR' as const,
  width: 0.9,
  height: 2.1,
  sillHeight: 0,
  offset: 0.5,
  swing: 'INWARD_LEFT' as const,
};

export const roomOf = (ceilingHeight: number, extra: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 4),
  ceilingHeight,
  openings: [door],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  ...extra,
});

const product = (id: string, overrides: Partial<EditorProduct> = {}): EditorProduct => ({
  displayOnly: false,
  id,
  slug: id,
  name: id,
  price: 0,
  currency: 'TRY',
  width: 1,
  depth: 0.5,
  height: 0.7,
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR'],
  mountable: false,
  categorySlug: 'kutu-sepet',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'vendor', slug: 'vendor', companyName: 'Vendor' },
  variants: [],
  asset: { id: 'asset', version: 1, tier: 'TIER_1', glbUrl: `https://example.test/${id}.glb` },
  assetVersions: [],
  ...overrides,
});

export const chandelier = product('chandelier', {
  anchorType: 'CEILING',
  allowedAnchors: ['CEILING'],
  categorySlug: 'avize',
  fixtureType: 'CHANDELIER',
  width: 0.6,
  depth: 0.6,
  height: 0.6,
});
export const wardrobe = product('wardrobe', { categorySlug: 'gardrop', width: 1.2, depth: 0.6, height: 2.4 });
export const ac = product('ac', {
  anchorType: 'WALL',
  allowedAnchors: ['WALL'],
  categorySlug: 'klima',
  width: 0.8,
  depth: 0.2,
  height: 0.3,
});
export const products: Record<string, EditorProduct> = Object.fromEntries(
  [chandelier, wardrobe, ac].map((p) => [p.id, p]),
);

export const item = (id: string, productId: string, overrides: Partial<PlacedItem> = {}): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x: 2, y: 0, z: 2 },
  rotationY: 0,
  anchor: products[productId]!.anchorType,
  origin: 'MANUAL',
  ...overrides,
});

export const onWall = (id: string, productId: string, index: number, along: number, y: number): PlacedItem => {
  const wall = wallsOf(rectangularRoomPolygon(4, 4))[index]!;
  const depth = products[productId]!.depth;
  return item(id, productId, {
    anchor: 'WALL',
    wallIndex: index,
    rotationY: Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]),
    position: {
      x: wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * (depth / 2),
      y,
      z: wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * (depth / 2),
    },
  });
};

export const sceneOf = (items: PlacedItem[]): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'room',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});

/** Chandelier 60 cm with a 30 cm drop (bottom 1.95 m at 285 cm). */
export const hung = () => item('c', 'chandelier', { position: { x: 2, y: 1.95, z: 2 } });
export const scenario = () => [
  hung(),
  item('w', 'wardrobe', { position: { x: 3.3, y: 0, z: 2 }, rotationY: -Math.PI / 2 }),
  onWall('a', 'ac', 2, 1.5, 2.4),
];

export function resetStore(items: PlacedItem[], room: RoomDocument = roomOf(2.85)) {
  useEditorStore.setState({
    roomId: 'room',
    room,
    scene: sceneOf(items),
    products,
    validationBaseline: new Map(),
    surfaceValidationBaseline: new Map(),
    surfacePick: null,
    placementNotice: null,
    past: [],
    future: [],
    dirty: false,
    dragging: false,
    dragPointerId: null,
    dragStartScene: null,
    selectedId: null,
  });
}
