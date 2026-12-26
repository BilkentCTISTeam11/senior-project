// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
  rectangularRoomPolygon,
} from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { type CameraMode, useEditorStore } from '../editor.store';
import { SelectedItemToolbar } from './PlacedItemMesh';

// The toolbar lives next to the 3D item meshes; their renderer hooks are not needed here.
vi.mock('@react-three/drei', () => ({ Edges: () => null, useGLTF: vi.fn() }));
vi.mock('@react-three/fiber', () => ({ useFrame: vi.fn(), useThree: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }), initReactI18next: { type: '3rdParty', init: () => {} } }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};

const product = (overrides: Partial<EditorProduct>): EditorProduct => ({
  displayOnly: false,
  id: 'tv',
  slug: 'tv',
  name: 'TV',
  price: 0,
  currency: 'TRY',
  width: 1.2,
  depth: 0.1,
  height: 0.7,
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR', 'WALL', 'SURFACE'],
  mountable: true,
  categorySlug: 'ayna',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'vendor', slug: 'vendor', companyName: 'Vendor' },
  variants: [],
  asset: { id: 'asset', version: 1, tier: 'TIER_1', glbUrl: 'https://example.test/tv.glb' },
  assetVersions: [],
  ...overrides,
});

const item = (overrides: Partial<PlacedItem> = {}): PlacedItem => ({
  id: 'item',
  productId: 'tv',
  variantId: null,
  assetVersion: 1,
  position: { x: 2, y: 0, z: 1.5 },
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
  ...overrides,
});

const sceneOf = (items: PlacedItem[]): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'room',
  items,
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
});

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function show(
  items: PlacedItem[],
  products: EditorProduct[],
  cameraMode: CameraMode = 'ORBIT',
  roomToUse: RoomDocument = room,
) {
  useEditorStore.setState({
    room: roomToUse,
    scene: sceneOf(items),
    products: Object.fromEntries(products.map((p) => [p.id, p])),
    validationBaseline: new Map(),
    selectedId: 'item',
    cameraMode,
    sheet: null,
    wallPick: false,
    surfacePick: null,
    past: [],
    future: [],
    dragging: false,
  });
  act(() => root.render(<SelectedItemToolbar />));
}

const spot = (overrides: Partial<EditorProduct> = {}) =>
  product({
    id: 'spot',
    slug: 'spot',
    anchorType: 'CEILING',
    allowedAnchors: ['CEILING'],
    fixtureType: 'SPOT',
    categorySlug: 'spot',
    mountable: false,
    width: 0.1,
    depth: 0.1,
    height: 0.068,
    ...overrides,
  });
const recessed = spot({
  resolvedRecessDepth: 0.065,
  recessEligible: true,
  recessPlacementReason: null,
  currentValidatedAsset: {
    id: 'a',
    version: 1,
    tier: 'TIER_1',
    glbUrl: 'https://example.test/spot.glb',
    recessShape: 'CIRCLE',
  },
});
const ceilingItem = (): PlacedItem =>
  item({ productId: 'spot', anchor: 'CEILING', position: { x: 2, y: 2.93, z: 1.5 } });
const recessField = () => host.querySelector('[aria-label="editor.spotRecess"]');

/** CV2-04g §4: the 54-B "Tavana gomme (cm)" field belongs to ordinary spots; a recessed spot's depth is the product's. */
describe('54-B recess field in the selection toolbar (CV2-04g S2)', () => {
  it('is hidden for an eligible recessed ceiling spot', () => {
    show([ceilingItem()], [recessed]);
    expect(host.querySelector('[aria-label="editor.beamAngle"], input, select')).not.toBeNull();
    expect(recessField()).toBeNull();
  });

  it('stays for a legacy spot and for a spot product whose recess did not resolve (flag off)', () => {
    show([ceilingItem()], [spot()]);
    expect(recessField()).not.toBeNull();
    show(
      [ceilingItem()],
      [
        spot({
          resolvedRecessDepth: 0,
          recessEligible: false,
          currentValidatedAsset: {
            id: 'a',
            version: 1,
            tier: 'TIER_1',
            glbUrl: 'https://example.test/spot.glb',
            recessShape: 'CIRCLE',
          },
        }),
      ],
    );
    expect(recessField()).not.toBeNull();
  });
});
