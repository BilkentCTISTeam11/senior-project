/** Shared fixtures for the CV2-09b1 recess store/UI tests (not part of the app bundle). */
import {
  emptyScene,
  rectangularRoomPolygon,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';

export const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 6),
  ceilingHeight: 3,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};

type Asset = NonNullable<EditorProduct['asset']>;
export const assetOf = (id: string, size: [number, number, number], extra: Partial<Asset> = {}): Asset => ({
  id,
  version: 1,
  tier: 'TIER3_VENDOR_SCAN',
  glbUrl: `https://cdn/${id}.glb`,
  mobileGlbUrl: `https://cdn/${id}.mobile.glb`,
  boundsWidth: size[0],
  boundsDepth: size[1],
  boundsHeight: size[2],
  recessDepth: null,
  recessShape: null,
  ...extra,
});

export function product(id: string, extra: Partial<EditorProduct> = {}): EditorProduct {
  const width = extra.width ?? 0.6;
  const depth = extra.depth ?? 0.4;
  const height = extra.height ?? 0.25;
  const asset = assetOf(`${id}-asset`, [width, depth, height]);
  return {
    id,
    slug: id,
    name: id,
    price: 10,
    currency: 'TRY',
    width,
    depth,
    height,
    anchorType: 'SURFACE',
    fixtureType: 'NONE',
    thumbnailUrl: null,
    available: true,
    vendor: { id: 'v', slug: 'v', companyName: 'V' },
    variants: [],
    asset,
    currentValidatedAsset: asset,
    assetVersions: [{ version: 1, glbUrl: asset.glbUrl, mobileGlbUrl: asset.mobileGlbUrl }],
    ...extra,
  } as EditorProduct;
}

/** A floor worktop that carries ordinary items and accepts recessed ones. */
export const counter = (id = 'counter', extra: Partial<EditorProduct> = {}) =>
  product(id, {
    anchorType: 'FLOOR',
    allowedAnchors: ['FLOOR', 'WALL'],
    width: 2,
    depth: 0.6,
    height: 0.9,
    carriesItems: true,
    acceptsRecessed: true,
    categorySlug: 'tezgah',
    ...extra,
  });

/** A rectangular inset basin, 0.6 x 0.4 x 0.25, recessed 0.2 m as the API resolves it with the gate on. */
export const sink = (id = 'sink', extra: Partial<EditorProduct> = {}) => {
  const current = assetOf(`${id}-asset`, [extra.width ?? 0.6, extra.depth ?? 0.4, extra.height ?? 0.25], {
    recessShape: 'RECTANGLE',
  });
  return product(id, {
    resolvedRecessDepth: 0.2,
    recessEligible: true,
    recessPlacementReason: null,
    asset: current,
    currentValidatedAsset: current,
    ...extra,
  });
};

/** The same basin as the API returns it while `RECESS_ENABLED` is off: resolved triple 0/false/null, raw metadata populated. */
export const gateOffSink = (id = 'sink') => {
  const current = assetOf(`${id}-asset`, [0.6, 0.4, 0.25], { recessShape: 'RECTANGLE', recessDepth: 0.2 });
  return product(id, {
    resolvedRecessDepth: 0,
    recessEligible: false,
    recessPlacementReason: null,
    asset: current,
    currentValidatedAsset: current,
  });
};

export const tap = (id = 'tap') => product(id, { width: 0.1, depth: 0.1, height: 0.2 });

export const hostItem = (id = 'host', productId = 'counter', extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x: 3, y: 0, z: 3 },
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
  ...extra,
});
export const guestItem = (
  id: string,
  productId: string,
  hostId: string,
  position: { x: number; y: number; z: number },
  extra: Partial<PlacedItem> = {},
): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position,
  rotationY: 0,
  anchor: 'SURFACE',
  parentItemId: hostId,
  origin: 'MANUAL',
  ...extra,
});
export const sceneOf = (items: PlacedItem[]): SceneDocument => ({ ...emptyScene('r'), items });

export const state = () => useEditorStore.getState();

export function loadScene(
  scene: SceneDocument,
  products: EditorProduct[],
  roomDoc: RoomDocument = room,
): void {
  // The store is a singleton shared by every test of a file: start each scene in the default camera mode.
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null });
  useEditorStore
    .getState()
    .load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room: roomDoc, scene, products });
}

/** A vertical ray straight down at (x, z). */
export const down = (x: number, z: number) => ({
  origin: { x, y: 5, z },
  direction: { x: 0, y: -1, z: 0 },
});
