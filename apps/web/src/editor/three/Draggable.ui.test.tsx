// @vitest-environment jsdom
import { act, useLayoutEffect, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import { PerspectiveCamera, Ray, Vector3 } from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import type { EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { CapturedObjectProxyView } from './CapturedObjectsMesh';
import { Draggable } from './PlacedItemMesh';
import { PointerCaptureSafetyNet } from './Viewport';
import { counter, hostItem, sink } from '../recessTestKit';

const mocks = vi.hoisted(() => ({ three: {} as Record<string, unknown> }));
vi.mock('@react-three/fiber', () => ({
  useFrame: () => undefined,
  useThree: (selector?: (state: typeof mocks.three) => unknown) =>
    selector ? selector(mocks.three) : mocks.three,
}));
vi.mock('@react-three/drei', () => ({ Edges: () => null }));
vi.mock('../editor.api', () => ({
  useProxyTemplates: () => ({ data: [] }),
  fetchProductsBatch: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  ceilingHeight: 3,
  floorPolygon: [
    [0, 0],
    [6, 0],
    [6, 6],
    [0, 6],
  ],
  ceilingAreas: [{ id: 'drop', x: 3.5, z: 2.5, width: 1, depth: 1, elevation: 0.5 }],
  capturedObjects: [
    {
      id: 'scan',
      category: 'seating.sofa',
      width: 1,
      depth: 1,
      height: 1,
      position: { x: 2, y: 0.4, z: 2 },
      rotationY: 0,
    },
  ],
});
const product: EditorProduct = {
  displayOnly: false,
  id: 'p',
  slug: 'p',
  name: 'P',
  price: 0,
  currency: 'TRY',
  width: 1,
  depth: 0.2,
  height: 1,
  anchorType: 'FLOOR',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  asset: null,
  assetVersions: [],
};
const initialItem: PlacedItem = {
  id: 'item',
  productId: 'p',
  assetVersion: 1,
  variantId: null,
  anchor: 'FLOOR',
  origin: 'MANUAL',
  position: { x: 4, y: 0, z: 4 },
  rotationY: 0,
};
type Handlers = Record<
  'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel',
  (event: ThreeEvent<PointerEvent>) => void
>;
let itemHandlers: Handlers;
let scanHandlers: Handlers;
let root: ReturnType<typeof createRoot>;
let camera: PerspectiveCamera;
function Harness() {
  const item = useEditorStore((s) => s.scene!.items[0]!);
  const dims = useEditorStore((s) => s.products[item.productId]!);
  const tree = Draggable({
    item,
    product: dims,
    selected: false,
    blocked: false,
    warned: false,
    editable: true,
    touch: true,
    cutouts: [],
    children: null,
  });
  const scan = CapturedObjectProxyView({ object: room.capturedObjects[0]!, editable: true });
  useLayoutEffect(() => {
    itemHandlers = tree.props as Handlers;
    scanHandlers = (scan.props.children[1] as ReactElement<Handlers>).props;
  });
  return <PointerCaptureSafetyNet />;
}
const itemTarget = { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() };
const scanTarget = { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() };
const box = { name: 'captured-object-scan' };
function eventAt(point: Vector3, pointerId = 7, target = itemTarget) {
  const ndc = point.clone().project(camera);
  return {
    pointerId,
    button: 0,
    point,
    target,
    eventObject: box,
    intersections: [{ object: box }],
    clientX: 100 + (ndc.x + 1) * 200,
    clientY: 50 + (1 - ndc.y) * 150,
    stopPropagation: vi.fn(),
    altKey: true,
    ray: new Ray(camera.position.clone(), point.clone().sub(camera.position).normalize()),
  } as unknown as ThreeEvent<PointerEvent>;
}
function moveEvent(point: Vector3, pointerId = 7, target = itemTarget) {
  const event = eventAt(point, pointerId, target);
  // The renderer's captured ray is stale: only client coordinates identify the move destination.
  event.ray = new Ray(new Vector3(30, 10, 30), new Vector3(0, -1, 0));
  return event;
}
const fire = (handlers: Handlers, name: keyof Handlers, event: ThreeEvent<PointerEvent>) =>
  act(() => handlers[name](event));
function load(item = initialItem, dims = product) {
  act(() =>
    useEditorStore
      .getState()
      .load({
        designId: 'd',
        roomId: 'r',
        name: 'D',
        version: 1,
        room,
        scene: { ...emptyScene('r'), items: [item] },
        products: [dims],
      }),
  );
}
const currentItem = () => useEditorStore.getState().scene!.items[0]!;
beforeEach(() => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false })),
  );
  camera = new PerspectiveCamera(45, 4 / 3, 0.1, 100);
  camera.position.set(3, 6, 8);
  camera.lookAt(3, 0, 2);
  camera.updateMatrixWorld();
  const canvas = document.createElement('canvas');
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
    left: 100,
    top: 50,
    width: 400,
    height: 300,
  } as DOMRect);
  mocks.three = { camera, gl: { domElement: canvas } };
  load();
  itemTarget.setPointerCapture.mockClear();
  itemTarget.releasePointerCapture.mockClear();
  scanTarget.setPointerCapture.mockClear();
  scanTarget.releasePointerCapture.mockClear();
  root = createRoot(document.createElement('div'));
  act(() => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('a second pointer on a placed item cannot hijack or end an active scan drag', () => {
  act(() => useEditorStore.getState().selectCaptured('scan'));
  fire(scanHandlers, 'onPointerDown', eventAt(new Vector3(2.2, 1.1, 2), 7, scanTarget));
  fire(scanHandlers, 'onPointerMove', moveEvent(new Vector3(3.2, 1.1, 3), 7, scanTarget));
  const before = useEditorStore.getState();
  const second = eventAt(new Vector3(4, 0, 4), 8);
  fire(itemHandlers, 'onPointerDown', second);
  expect(second.stopPropagation).toHaveBeenCalledOnce();
  fire(itemHandlers, 'onPointerMove', moveEvent(new Vector3(4.5, 0, 4), 8));
  fire(itemHandlers, 'onPointerUp', second);
  fire(itemHandlers, 'onPointerCancel', second);
  act(() => {
    useEditorStore.getState().setDragging(false, 8);
    window.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 8 }));
  });
  expect(itemTarget.setPointerCapture).not.toHaveBeenCalled();
  expect(itemTarget.releasePointerCapture).not.toHaveBeenCalled();
  expect(useEditorStore.getState().scene).toBe(before.scene);
  expect(currentItem()).toEqual(initialItem);
  expect(useEditorStore.getState()).toMatchObject({
    dragging: true,
    dragPointerId: 7,
    selectedCapturedId: 'scan',
    selectedId: null,
  });
  fire(scanHandlers, 'onPointerMove', moveEvent(new Vector3(3.7, 1.1, 3), 7, scanTarget));
  fire(scanHandlers, 'onPointerUp', eventAt(new Vector3(3.7, 1.1, 3), 7, scanTarget));
  expect(useEditorStore.getState().scene!.capturedEdits![0]!.move).toMatchObject({
    dx: 1.5,
    dz: 1,
  });
  expect(useEditorStore.getState().past).toHaveLength(1);
});

it('a placed-item drag also ignores a second pointer move and release', () => {
  fire(itemHandlers, 'onPointerDown', eventAt(new Vector3(4, 0, 4)));
  const before = useEditorStore.getState().scene;
  fire(itemHandlers, 'onPointerDown', eventAt(new Vector3(4, 0, 4), 8));
  fire(itemHandlers, 'onPointerMove', moveEvent(new Vector3(5, 0, 4), 8));
  fire(itemHandlers, 'onPointerUp', eventAt(new Vector3(5, 0, 4), 8));
  expect(useEditorStore.getState().scene).toBe(before);
  expect(useEditorStore.getState().dragPointerId).toBe(7);
  fire(itemHandlers, 'onPointerMove', moveEvent(new Vector3(4.5, 0, 4)));
  expect(currentItem().position.x).toBe(4.5);
  fire(itemHandlers, 'onPointerUp', eventAt(new Vector3(4.5, 0, 4)));
  expect(itemTarget.releasePointerCapture).toHaveBeenCalledWith(7);
  expect(useEditorStore.getState().dragging).toBe(false);
  expect(useEditorStore.getState().past).toHaveLength(1);
});

it.each([false, true])(
  'WALL drag follows the front-face ray and keeps its along-wall grab offset (ceiling-pinned=%s)',
  (fixed) => {
    const dims: EditorProduct = {
      ...product,
      anchorType: 'WALL',
      categorySlug: fixed ? 'perde' : 'tablo',
    };
    const y = fixed ? 2 : 1;
    load({ ...initialItem, anchor: 'WALL', wallIndex: 0, position: { x: 2, y, z: 0.1 } }, dims);
    fire(itemHandlers, 'onPointerDown', eventAt(new Vector3(2.2, y + 0.5, 0.2)));
    fire(itemHandlers, 'onPointerMove', moveEvent(new Vector3(3.2, y + 0.5, 0.2)));
    expect(currentItem()).toMatchObject({ wallIndex: 0, position: { x: 3, y, z: 0.1 } });
    fire(itemHandlers, 'onPointerUp', eventAt(new Vector3(3.2, y + 0.5, 0.2)));
    expect(useEditorStore.getState().past).toHaveLength(1);
  },
);

// Live bug 2026-11-02: x/z were rounded to the millimetre, which put the back face of half of all wall
// products (any depth whose half is not a whole millimetre) up to 0.5 mm into the wall, and the save was
// refused as "outside the room". The along-wall position is still rounded; the wall offset stays exact.
it.each([
  ['the wall face', new Vector3(3.2, 1.5, 0.2)],
  ['the floor in front of the wall', new Vector3(3.2, 0, 0.6)],
])('WALL drag over %s keeps the back face flush on the wall', (_label, target) => {
  const depth = 0.19885903022605572; // a live bulk duvar-aplik
  const dims: EditorProduct = { ...product, anchorType: 'WALL', categorySlug: 'duvar-aplik', width: 0.61, depth };
  load({ ...initialItem, anchor: 'WALL', wallIndex: 0, position: { x: 2, y: 1, z: depth / 2 } }, dims);
  fire(itemHandlers, 'onPointerDown', eventAt(new Vector3(2.2, 1.5, 0.2)));
  fire(itemHandlers, 'onPointerMove', moveEvent(target));
  const moved = currentItem();
  expect(moved.wallIndex).toBe(0);
  expect(moved.position.x).not.toBe(2);
  expect(Math.round(moved.position.x * 1000)).toBeCloseTo(moved.position.x * 1000, 9);
  // The regression guard: the scene-engine flush epsilon (WALL_FLUSH_EPSILON) alone would keep the
  // ROOM_BOUNDARY assertion below green even with the old x/z rounding, so the exact offset is pinned here.
  expect(moved.position.z).toBe(depth / 2);
  fire(itemHandlers, 'onPointerUp', eventAt(target));
  expect(useEditorStore.getState().validation!.issues.map((i) => i.code)).not.toContain('ROOM_BOUNDARY');
});

// Live bug 2026-11-02: a TV on a TV unit could not be slid. Its grab plane was its base, so a pointer on the
// screen crossed it far behind the TV, off the unit's top, and every move was refused.
it('SURFACE drag grabbed high on a tall guest follows the pointer at the grabbed height', () => {
  const host: EditorProduct = { ...product, id: 'host', width: 2, depth: 0.5, height: 0.5, carriesItems: true,
    asset: { id: 'ha', version: 1, tier: 'TIER_1', glbUrl: '/h.glb' } } as EditorProduct;
  const tv: EditorProduct = { ...product, id: 'p', anchorType: 'SURFACE', width: 0.9, depth: 0.3, height: 0.55 };
  const guest: PlacedItem = { ...initialItem, anchor: 'SURFACE', parentItemId: 'h', position: { x: 3, y: 0.5, z: 0.25 } };
  const hostItem: PlacedItem = { ...initialItem, id: 'h', productId: 'host', position: { x: 3, y: 0, z: 0.25 } };
  act(() =>
    useEditorStore.getState().load({
      designId: 'd', roomId: 'r', name: 'D', version: 1, room,
      scene: { ...emptyScene('r'), items: [guest, hostItem] }, products: [tv, host],
    }),
  );
  const grab = new Vector3(3, 0.9, 0.4); // on the screen, 0.4 m above the base
  fire(itemHandlers, 'onPointerDown', eventAt(grab));
  fire(itemHandlers, 'onPointerMove', moveEvent(new Vector3(3.3, 0.9, 0.4)));
  expect(currentItem().parentItemId).toBe('h');
  expect(currentItem().position.x).toBeCloseTo(3.3, 6);
  expect(currentItem().position.z).toBeCloseTo(0.25, 6);
  fire(itemHandlers, 'onPointerUp', eventAt(new Vector3(3.3, 0.9, 0.4)));
  expect(useEditorStore.getState().past).toHaveLength(1);
});

it('a recessed sink grabbed above its rim follows the pointer 1:1 and keeps its derived base height', () => {
  // A 2 m worktop (top 0.9) with a basin recessed 0.2 m: its stored y is the derived base 0.7, the grab plane the top.
  const basin: PlacedItem = { ...initialItem, id: 'item', productId: 'sink', anchor: 'SURFACE', parentItemId: 'host', position: { x: 3, y: 0.7, z: 3 } };
  act(() =>
    useEditorStore.getState().load({
      designId: 'd', roomId: 'r', name: 'D', version: 1, room,
      scene: { ...emptyScene('r'), items: [basin, hostItem()] }, products: [sink(), counter()],
    }),
  );
  const grab = new Vector3(3.2, 1.0, 3.1); // on the basin's rim/tap deck, above the worktop top
  fire(itemHandlers, 'onPointerDown', eventAt(grab));
  fire(itemHandlers, 'onPointerMove', moveEvent(new Vector3(3.45, 1.0, 3.1)));
  expect(currentItem()).toMatchObject({ parentItemId: 'host', position: { y: 0.7 } });
  expect(currentItem().position.x).toBeCloseTo(3.25, 6);
  expect(currentItem().position.z).toBeCloseTo(3, 6);
  fire(itemHandlers, 'onPointerUp', eventAt(new Vector3(3.45, 1.0, 3.1)));
  expect(useEditorStore.getState().past).toHaveLength(1);
});

it.each([false, true])(
  'CEILING drag follows the ray through its own height; fixed fixtures pin to the local ceiling, chandeliers keep their drop (fixed=%s)',
  (fixed) => {
    const dims: EditorProduct = {
      ...product,
      anchorType: 'CEILING',
      height: 0.2,
      fixtureType: fixed ? 'SPOT' : 'CHANDELIER',
    };
    load(
      { ...initialItem, anchor: 'CEILING', position: { x: 2, y: fixed ? 2.8 : 1.8, z: 2 } },
      dims,
    );
    fire(itemHandlers, 'onPointerDown', eventAt(new Vector3(2.1, fixed ? 2.9 : 1.9, 2)));
    // The drag plane is the item's own height (where it was grabbed), not the floor; the 0.1 m grab offset on x
    // is kept, so the item ends 0.1 m short of the target, which is inside the dropped ceiling area.
    fire(itemHandlers, 'onPointerMove', moveEvent(new Vector3(4, fixed ? 2.9 : 1.9, 3)));
    expect(currentItem().position.x).toBeCloseTo(3.9);
    expect(currentItem().position.z).toBeCloseTo(3);
    // Task 61 (S2): a chandelier keeps its 0.8 m drop as it enters the 0.5 m lower area, so it goes down with it.
    expect(currentItem().position.y).toBeCloseTo(fixed ? 2.3 : 1.3);
    fire(itemHandlers, 'onPointerUp', eventAt(new Vector3(4, fixed ? 2.9 : 1.9, 3)));
    expect(useEditorStore.getState().past).toHaveLength(1);
  },
);

it.each([false, true])('cancel restores item pose on coarse pointer %s and late release cannot commit', (coarse) => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: coarse })));
  const original = useEditorStore.getState().scene;
  fire(itemHandlers, 'onPointerDown', eventAt(new Vector3(4, 0, 4)));
  fire(itemHandlers, 'onPointerMove', moveEvent(new Vector3(3, 0, 3)));
  const history = useEditorStore.getState().past;
  act(() => { useEditorStore.getState().markSaved(2); useEditorStore.getState().cancelDrag(); });
  expect(useEditorStore.getState().scene).toBe(original);
  expect(useEditorStore.getState().dirty).toBe(true);
  expect(itemTarget.releasePointerCapture).toHaveBeenCalledTimes(1);
  const settled = useEditorStore.getState();
  fire(itemHandlers, 'onPointerMove', moveEvent(new Vector3(5, 0, 5)));
  fire(itemHandlers, 'onPointerUp', eventAt(new Vector3(5, 0, 5)));
  fire(itemHandlers, 'onPointerCancel', eventAt(new Vector3(5, 0, 5)));
  expect(useEditorStore.getState()).toBe(settled);
  expect(settled.past).toBe(history);
  expect(settled.validation).not.toBeNull();
});
