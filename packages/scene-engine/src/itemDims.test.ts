import { describe, expect, it } from 'vitest';
import {
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
  emptyScene,
  rectangularRoomPolygon,
} from '@keyif/scene-schema';
import { geometricSize } from './geometricSize';
import { effectiveProduct, itemDims, itemRootGeometry } from './itemDims';
import { lightBudget, resolveFixtureLights, type FixtureDims } from './lighting';
import { pinFixedItems } from './mountRules';
import { wallsOf } from './polygon';
import { productDimsOf } from './productDims';
import { itemSurfaceSupport } from './surfacePlacement';
import { validateScene } from './validation';
import { wallMountPoint } from './wallMount';
import fixtures from './fixtures/surface-support.json';

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const config = (width: number, height = 0.72, depth = 0.56) => ({ templateRev: 1, width, height, depth, options: {} });
const item = (id: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId: 'template', variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 1.5 }, rotationY: 0,
  anchor: 'FLOOR', origin: 'MANUAL', ...extra,
});
const heightMap = fixtures.fixtures.find((f) => f.name === 'shelf')!.heightMap;
// The template product: its measured model (0.8 m wide) and height map describe its default size only.
const template = {
  id: 'template', width: 0.6, depth: 0.56, height: 0.72, anchorType: 'FLOOR' as const, carriesItems: true,
  asset: { glbUrl: 'x.glb', boundsWidth: 0.8, boundsDepth: 0.6, boundsHeight: 1, heightMap },
  currentValidatedAsset: { id: 'a', version: 1, glbUrl: 'x.glb', boundsWidth: 0.8, boundsDepth: 0.6, boundsHeight: 1, heightMap },
};
const catalogue = new Map([['template', productDimsOf(template)]]);
const narrow = item('narrow', { config: config(0.6) });
const wide = item('wide', { config: config(0.9) });

describe('CV3-01a effective product per item', () => {
  it('without config both return the product unchanged (same object)', () => {
    const plain = item('plain');
    expect(effectiveProduct(plain, template)).toBe(template);
    expect(itemDims(plain, catalogue)).toBe(catalogue.get('template'));
    expect(effectiveProduct(plain, undefined)).toBeUndefined();
    expect(itemDims(item('x', { productId: 'missing' }), catalogue)).toBeUndefined();
  });

  it('with config: configured size, no measured bounds, no height map', () => {
    const product = effectiveProduct(wide, template);
    expect(geometricSize(product)).toEqual({ width: 0.9, depth: 0.56, height: 0.72 });
    expect(product.asset).toMatchObject({ glbUrl: 'x.glb', boundsWidth: null, heightMap: null });
    expect(product.currentValidatedAsset).toMatchObject({ boundsWidth: null, heightMap: null });
    expect(productDimsOf(product)).toMatchObject({ width: 0.9, depth: 0.56, height: 0.72, heightMap: null });
    expect(itemDims(wide, catalogue)).toMatchObject({ width: 0.9, depth: 0.56, height: 0.72, heightMap: null, carriesItems: true });
    // The catalogue entry itself is untouched.
    expect(catalogue.get('template')!.width).toBe(0.8);
  });

  it('a configured recess root ignores the product-keyed strict-current override', () => {
    const overrides = new Map([['template', { width: 1.8, depth: 0.7, height: 0.85, heightMap: null }]]);
    expect(itemRootGeometry(wide, itemDims(wide, catalogue)!, overrides)).toMatchObject({ width: 0.9, height: 0.72 });
    expect(itemRootGeometry(item('plain'), catalogue.get('template')!, overrides)).toMatchObject({ width: 1.8, height: 0.85 });
  });
});

describe('CV3-01a parity: one product at 0.6 m and 0.9 m', () => {
  it('validateScene footprints differ by the configured width', () => {
    const scene: SceneDocument = { ...emptyScene('room'), items: [narrow, wide].map((i, k) => ({ ...i, position: { x: 1 + k * 2, y: 0, z: 1.5 } })) };
    const { clearances } = validateScene(room, scene, catalogue, { skipWalkway: true });
    const [a, b] = clearances;
    // Wall 3 is x = 0 and wall 1 is x = 4: the narrow item (centre x = 1) reaches 0.3 m to each side, the wide one 0.45 m.
    expect(a!.walls[3]).toBeCloseTo(1 - 0.3);
    expect(b!.walls[1]).toBeCloseTo(4 - 3 - 0.45);
    // Pushed into the corner the wide one leaves the room, the narrow one does not.
    const corner: SceneDocument = { ...emptyScene('room'), items: [narrow, wide].map((i) => ({ ...i, position: { x: 0.35, y: 0, z: 1.5 } })) };
    const blocked = validateScene(room, corner, catalogue, { skipWalkway: true }).issues.filter((i) => i.code === 'ROOM_BOUNDARY');
    expect(blocked.map((i) => i.itemIds[0])).toEqual(['wide']);
  });

  it('wallMountPoint keeps each whole on the wall by its own width', () => {
    const wall = wallsOf(room.floorPolygon)[0]!;
    expect(wallMountPoint(wall, 0, itemDims(narrow, catalogue)!).x).toBeCloseTo(0.3);
    expect(wallMountPoint(wall, 0, itemDims(wide, catalogue)!).x).toBeCloseTo(0.45);
  });

  it('pinFixedItems pins a WALL-anchored configured curtain by its configured height', () => {
    const curtain = { ...template, anchorType: 'WALL' as const, categorySlug: 'perde', fixtureType: 'NONE' };
    const hang = (height: number) => item(`c${height}`, { anchor: 'WALL', wallIndex: 0, position: { x: 2, y: 0, z: 0.1 }, config: config(1, height) });
    const scene: SceneDocument = { ...emptyScene('room'), items: [hang(2), hang(2.4)] };
    const pinned = pinFixedItems(room, scene, { template: curtain });
    expect(pinned.items.map((i) => i.position.y)).toEqual([0.7, 0.3].map((y) => expect.closeTo(y, 6)));
  });

  it('surface support on a configured host uses its configured box top, never the template height map', () => {
    const guestDims = { productId: 'cup', width: 0.1, depth: 0.1, height: 0.1, anchorType: 'SURFACE' as const };
    const guest = item('cup', { productId: 'cup', anchor: 'SURFACE', parentItemId: 'host', position: { x: 2, y: 0, z: 1.5 } });
    const host = item('host', { config: config(0.9, 0.9) });
    const plainHost = item('host');
    const configured = itemSurfaceSupport(host, itemDims(host, catalogue)!, guest, guestDims, room.floorPolygon);
    const plain = itemSurfaceSupport(plainHost, itemDims(plainHost, catalogue)!, guest, guestDims, room.floorPolygon);
    expect(configured).toEqual({ supported: true, topY: 0.9, source: 'bounds' });
    // The plain template item still reads its own map.
    expect(plain).toMatchObject({ supported: true, source: 'heightMap' });
  });

  it('a configured fixture lights from its configured height', () => {
    const lamps = new Map<string, FixtureDims>([['lamp', { productId: 'lamp', fixtureType: 'FLOOR_LAMP', width: 0.3, depth: 0.3, height: 1.6, anchorType: 'FLOOR' }]]);
    const lamp = (id: string, height: number) => item(id, { productId: 'lamp', config: config(0.3, height, 0.3) });
    const scene: SceneDocument = { ...emptyScene('room'), items: [lamp('l1', 1.2), lamp('l2', 1.8)] };
    const lights = resolveFixtureLights({ room, scene, fixtures: lamps, budget: lightBudget('desktop') });
    const y = (id: string) => lights.find((l) => l.itemId === id)!.position[1];
    expect(y('l2') - y('l1')).toBeCloseTo(0.6);
  });
});
