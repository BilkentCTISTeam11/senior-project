// @vitest-environment jsdom
import { _roots, act, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { PerspectiveCamera, Vector3 } from 'three';
import {
  emptyScene,
  rectangularRoomPolygon,
  type PlacedItem,
  type RoomDocument,
} from '@keyif/scene-schema';
import type { EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { PlacedItemMesh } from './PlacedItemMesh';

// Real R3F tree + real R3F pointer dispatch (CV2-08b e2e: a press on the host near its selected
// guest). Stubbed: the WebGL renderer, proxy textures and drei's outline lines (renderer-sized).
vi.mock('./proxyTexture', () => ({ loadProxyTexture: () => new Promise(() => {}) }));
vi.mock('@react-three/drei', () => ({ Edges: () => null, useGLTF: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }), initReactI18next: { type: '3rdParty', init: () => {} } }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never); // <Canvas> normally registers the THREE namespace.

const SIZE = { width: 800, height: 800, top: 0, left: 0 };
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(8, 8),
  ceilingHeight: 3,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const product = (id: string, width: number, depth: number, height: number): EditorProduct => ({
  displayOnly: false,
  id,
  slug: id,
  name: id,
  width,
  depth,
  height,
  price: 1,
  currency: 'TRY',
  anchorType: 'FLOOR',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  asset: null,
  assetVersions: [],
});
const nightstand = product('nightstand', 1.2, 0.8, 0.8);
const lamp = product('lamp', 0.2, 0.2, 0.4);
const host: PlacedItem = {
  id: 'host',
  productId: nightstand.id,
  anchor: 'FLOOR',
  position: { x: 2, y: 0, z: 4 },
  rotationY: 0,
  variantId: null,
  assetVersion: 1,
  origin: 'MANUAL',
};
const guest: PlacedItem = {
  ...host,
  id: 'guest',
  productId: lamp.id,
  anchor: 'SURFACE',
  parentItemId: host.id,
  position: { x: 1.9, y: 0.8, z: 4.1 },
};

let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
let canvas: HTMLCanvasElement;
let camera: PerspectiveCamera;

function stubRenderer(canvas: HTMLCanvasElement) {
  const xr = {
    enabled: false,
    isPresenting: false,
    setAnimationLoop: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return {
    domElement: canvas,
    xr,
    shadowMap: { enabled: false, type: 0, needsUpdate: false },
    render: () => {},
    setSize: () => {},
    setPixelRatio: () => {},
    getPixelRatio: () => 1,
    dispose: () => {},
  };
}

/** The canvas pixel over a world point, for the top-down test camera. */
function pixelOver(x: number, y: number, z: number) {
  const ndc = new Vector3(x, y, z).project(camera);
  return { offsetX: ((ndc.x + 1) / 2) * SIZE.width, offsetY: ((1 - ndc.y) / 2) * SIZE.height };
}

type Point = [x: number, y: number, z: number];

/** Press, optionally move, and release through R3F's own raycast + dispatch, as the canvas listeners would. */
async function press(from: Point, to?: Point) {
  const state = _roots.get(canvas)!.store.getState();
  const handlers = state.events.handlers!;
  const target = {
    setPointerCapture: vi.fn(),
    releasePointerCapture: vi.fn(),
    hasPointerCapture: () => false,
  };
  const pointer = (type: string, [x, y, z]: Point) => {
    const at = pixelOver(x, y, z);
    return {
      type,
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 1,
      pointerType: 'mouse',
      ...at,
      clientX: at.offsetX,
      clientY: at.offsetY,
      target,
      stopPropagation: () => {},
      preventDefault: () => {},
    } as unknown as PointerEvent;
  };
  // frameloop 'never': nothing renders, so bring world matrices up to date as each frame would.
  const dispatch = async (handler: (event: PointerEvent) => void, event: PointerEvent) => {
    state.scene.updateMatrixWorld(true);
    await act(async () => handler(event));
  };
  await dispatch(handlers.onPointerDown, pointer('pointerdown', from));
  if (to) await dispatch(handlers.onPointerMove, pointer('pointermove', to));
  await dispatch(handlers.onPointerUp, pointer('pointerup', to ?? from));
}

/** Viewport-like: every item renders from the store, so a drag re-renders what it moved. */
function Items() {
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const selectedId = useEditorStore((s) => s.selectedId);
  return scene?.items.map((item) => (
    <PlacedItemMesh
      key={item.id}
      item={item}
      product={products[item.productId]!}
      selected={item.id === selectedId}
      blocked={false}
      warned={false}
      editable
    />
  ));
}

beforeEach(async () => {
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  canvas = document.createElement('canvas');
  // jsdom has no layout; Draggable maps clientX/Y through the canvas rect while dragging.
  canvas.getBoundingClientRect = () =>
    ({ ...SIZE, x: 0, y: 0, right: SIZE.width, bottom: SIZE.height }) as DOMRect;
  camera = new PerspectiveCamera(50, 1, 0.05, 200);
  camera.position.set(2, 8, 4);
  camera.up.set(0, 0, -1);
  camera.lookAt(2, 0, 4);
  camera.updateMatrixWorld();
  useEditorStore.setState({
    room,
    scene: { ...emptyScene('r'), items: [host, guest] },
    products: { [nightstand.id]: nightstand, [lamp.id]: lamp },
    // State right after "Yerleştir": the guest is selected, picking is over.
    selectedId: guest.id,
    surfacePick: null,
    dragging: false,
    hoveredItemId: null,
    measurements: { room: false, dimensions: false, spacing: false, person: false },
  });
  root = createRoot(canvas);
  await root.configure({
    gl: stubRenderer(canvas) as never,
    camera,
    size: SIZE,
    frameloop: 'never',
    // R3F's DOM event manager, minus the canvas listeners: the test calls its handlers directly.
    events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
  });
  await act(async () => root!.render(<Items />));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

describe('selected surface guest does not shadow its host', () => {
  it('a press on the host top away from the selected guest selects the host and carries the guest', async () => {
    // 0.4 m right of and 0.3 m behind the host centre: well clear of the 0.2 m lamp at (1.9, 4.1).
    await press([2.4, 0.8, 3.7], [2.4, 0.8, 4.3]);
    const state = useEditorStore.getState();
    expect(state.selectedId).toBe(host.id);
    expect(state.dragging).toBe(false);
    const movedHost = state.scene!.items.find((i) => i.id === host.id)!;
    const movedGuest = state.scene!.items.find((i) => i.id === guest.id)!;
    expect(movedHost.position.z - host.position.z).toBeGreaterThan(0.3);
    expect(movedGuest.position.x - movedHost.position.x).toBeCloseTo(
      guest.position.x - host.position.x,
      6,
    );
    expect(movedGuest.position.z - movedHost.position.z).toBeCloseTo(
      guest.position.z - host.position.z,
      6,
    );
    expect(movedGuest.parentItemId).toBe(host.id);
  });

  it('a press on the guest itself still selects the guest', async () => {
    await act(async () => useEditorStore.setState({ selectedId: host.id }));
    await press([1.9, 1.2, 4.1]);
    expect(useEditorStore.getState().selectedId).toBe(guest.id);
    expect(useEditorStore.getState().scene!.items).toEqual([host, guest]);
  });
});
