// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Ray, Vector3 } from 'three';
import type { PerspectiveCamera } from 'three';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import type { ThreeEvent } from '@react-three/fiber';
import { useEditorStore } from '../editor.store';
import { Draggable } from './PlacedItemMesh';
import { PointerCaptureSafetyNet } from './Viewport';
import { resetTouchGestureForTests } from './touchGesture';
import { LINE_ID, lineCatalog, lineProducts } from './cabinetTestKit';

/**
 * The controls are the ones drei's `<OrbitControls>` creates: three-stdlib's (its state machine is closure-private; three's
 * own class has a different, public-underscore one), loaded the way drei loads it, with the `three` it was built for.
 */
interface OrbitControls {
  enabled: boolean;
  enableRotate: boolean;
  rotateSpeed: number;
  target: Vector3;
  update: () => boolean;
  getAzimuthalAngle: () => number;
  dispose: () => void;
}
const nodeModule = 'node:module';
const { createRequire } = (await import(/* @vite-ignore */ nodeModule)) as { createRequire: (from: string) => (id: string) => unknown };
const req = createRequire((createRequire(import.meta.url) as unknown as { resolve: (id: string) => string }).resolve('@react-three/drei'));
const { OrbitControls: StdlibOrbitControls } = req('three-stdlib') as { OrbitControls: new (camera: unknown, dom: HTMLElement) => OrbitControls };
const { PerspectiveCamera: StdlibCamera } = req('three') as { PerspectiveCamera: new (fov: number, aspect: number, near: number, far: number) => PerspectiveCamera };

/**
 * CV3-05a3 review (MJ1–MJ3, mn2–mn4): the run member pointer protocol against the REAL OrbitControls drei uses, with DOM events dispatched on a real canvas in R3F's order (canvas handler first, then the controls' document
 * listeners, then the window). The R3F stand-in calls the member's `onPointerDown/Move/Up` only, exactly what R3F 9.7 does:
 * a real `pointercancel` never reaches the object, and nothing reaches it while the pointer is off the member.
 */
const three = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('@react-three/fiber', () => ({
  useFrame: () => undefined,
  useThree: (selector?: (state: typeof three.value) => unknown) => (selector ? selector(three.value) : three.value),
}));
vi.mock('@react-three/drei', () => ({ Edges: () => null, Html: () => null }));
vi.mock('../editor.api', () => ({ useProxyTemplates: () => ({ data: [] }), fetchProductsBatch: vi.fn() }));
vi.mock('./pointerRay', () => ({
  pointerRay: (e: { clientX: number }) => new Ray(new Vector3(e.clientX / 100, 0.9, 1.5), new Vector3(0, 0, -1)),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(3, 2.4), ceilingHeight: 2.6,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
};
const products = lineProducts();
const s = () => useEditorStore.getState();
type Handlers = Record<'onPointerDown' | 'onPointerMove' | 'onPointerUp', (event: ThreeEvent<PointerEvent>) => void>;
let handlers: Handlers;
let root: ReturnType<typeof createRoot>;
let panel: PlacedItem;
let canvas: HTMLCanvasElement;
let camera: PerspectiveCamera;
let controls: OrbitControls;
/** Whether the pointer is over the member (R3F only calls the member's handlers then). */
let over = true;
let clock = 0;

function Harness({ item }: { item: PlacedItem }) {
  const product = products.find((p) => p.id === item.productId)!;
  const tree = Draggable({ item, product, selected: false, blocked: false, warned: false, editable: true, touch: true, cutouts: [], children: null });
  useLayoutEffect(() => {
    handlers = tree.props as Handlers;
  });
  return <PointerCaptureSafetyNet />;
}

const offset = () => s().scene!.items.find((i) => i.id === panel.id)!.runOffset;
const azimuth = () => {
  controls.update();
  return controls.getAzimuthalAngle();
};
interface Init { pointerId: number; pointerType: 'touch' | 'mouse'; x: number; y?: number; isPrimary?: boolean; buttons?: number }
/** A DOM pointer event (jsdom has no PointerEvent) with the fields the code reads. */
function pointer(type: string, init: Init) {
  const e = new Event(type, { bubbles: true, cancelable: true });
  clock += 16;
  Object.defineProperty(e, 'timeStamp', { value: clock });
  return Object.assign(e, {
    pointerId: init.pointerId,
    pointerType: init.pointerType,
    isPrimary: init.isPrimary ?? true,
    clientX: init.x,
    clientY: init.y ?? 300,
    pageX: init.x,
    pageY: init.y ?? 300,
    button: 0,
    buttons: init.buttons ?? (type === 'pointerup' || type === 'pointercancel' ? 0 : 1),
  });
}
/** What R3F hands an object handler: the native event's fields (it copies them) plus `stopPropagation`. */
const threeEvent = (e: Event) => {
  const n = e as Event & Record<string, unknown>;
  const fields = ['pointerId', 'pointerType', 'isPrimary', 'clientX', 'clientY', 'pageX', 'pageY', 'button', 'buttons', 'timeStamp'] as const;
  return { ...Object.fromEntries(fields.map((k) => [k, n[k]])), nativeEvent: e, target: canvas, stopPropagation: () => undefined } as unknown as ThreeEvent<PointerEvent>;
};
const fire = (type: string, init: Init, at: EventTarget = canvas) => act(() => void at.dispatchEvent(pointer(type, init)));
const touch = (pointerId: number, x: number, isPrimary = true): Init => ({ pointerId, pointerType: 'touch', x, isPrimary });
const mouse = (x: number, buttons = 1): Init => ({ pointerId: 1, pointerType: 'mouse', x, buttons });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] });
  resetTouchGestureForTests();
  clock = 0;
  over = true;
  canvas = document.createElement('canvas');
  Object.defineProperty(canvas, 'clientHeight', { value: 600 });
  Object.defineProperty(canvas, 'clientWidth', { value: 800 });
  Object.assign(canvas, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(), hasPointerCapture: () => false });
  document.body.append(canvas);
  // The R3F stand-in is on the canvas BEFORE the controls (R3F connects its events first): it sees every pointer first.
  canvas.addEventListener('pointerdown', (e) => over && handlers.onPointerDown(threeEvent(e)));
  canvas.addEventListener('pointermove', (e) => over && handlers.onPointerMove(threeEvent(e)));
  canvas.addEventListener('pointerup', (e) => over && handlers.onPointerUp(threeEvent(e)));
  camera = new StdlibCamera(50, 800 / 600, 0.1, 100);
  camera.position.set(0, 2, 5);
  controls = new StdlibOrbitControls(camera, canvas);
  controls.update();
  three.value = { controls, gl: { domElement: canvas }, camera };
  s().load({ designId: 'd', roomId: 'r', name: 'K', version: 1, room, scene: emptyScene('r'), products, templates: lineCatalog(), customFurnitureEnabled: true });
  useEditorStore.setState({ kitchenCatalog: { status: 'ready', lineId: LINE_ID } });
  s().createKitchen({ picks: [{ wallId: 'w3' }, { wallId: 'w0' }], fridge: { kind: 'SOLO', width: 0.7 } });
  useEditorStore.setState({ past: [], selectedId: null });
  panel = s().scene!.items.find((i) => i.productId === 'tpl-yan-panel' && i.runOffset === 2.2)!;
  root = createRoot(document.createElement('div'));
  act(() => root.render(<Harness item={panel} />));
});
afterEach(() => {
  act(() => root.unmount());
  controls.dispose();
  canvas.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('real OrbitControls (MJ1, mn2)', () => {
  it('a finger that goes down on an unselected member and swipes beyond the slop turns the camera, without a jump', () => {
    const before = azimuth();
    fire('pointerdown', touch(1, 220));
    expect(controls.rotateSpeed).toBe(0);
    fire('pointermove', touch(1, 223));
    expect(azimuth()).toBe(before);
    fire('pointermove', touch(1, 232));
    expect(controls.rotateSpeed).toBe(1);
    // The controls followed the finger all along (speed 0): crossing the slop applies one ordinary step (9 px), not the
    // 12 px since the pointerdown, and nothing before it.
    const step = Math.abs(azimuth() - before);
    expect(step).toBeGreaterThan(0);
    expect(step).toBeLessThan(0.12);
    fire('pointermove', touch(1, 332));
    const turned = azimuth();
    expect(Math.abs(turned - before)).toBeGreaterThan(0.1);
    expect(s().dragging).toBe(false);
    fire('pointerup', touch(1, 332));
    expect(controls.rotateSpeed).toBe(1);
  });

  it('the same when the finger has already left the member (R3F never sees the move): the window sees it', () => {
    const before = azimuth();
    fire('pointerdown', touch(1, 220));
    over = false;
    fire('pointermove', touch(1, 240));
    expect(controls.rotateSpeed).toBe(1);
    fire('pointermove', touch(1, 340));
    expect(Math.abs(azimuth() - before)).toBeGreaterThan(0.1);
  });

  it('a tap does not turn the camera (03c: the hold stays until the lift) and selects within 300 ms only', () => {
    const before = azimuth();
    fire('pointerdown', touch(1, 220));
    fire('pointermove', touch(1, 222));
    fire('pointerup', touch(1, 222));
    expect(azimuth()).toBe(before);
    expect(s().selectedId).toBe(panel.id);
    useEditorStore.setState({ selectedId: null });
    fire('pointerdown', touch(2, 220));
    clock += 400;
    fire('pointerup', touch(2, 220));
    expect(s().selectedId).toBeNull();
    expect(controls.rotateSpeed).toBe(1);
  });

  it('a second finger before the slop releases the hold and the controls pinch (dolly)', () => {
    fire('pointerdown', touch(1, 220));
    fire('pointerdown', touch(2, 400, false));
    expect(controls.rotateSpeed).toBe(1);
    const d0 = camera.position.distanceTo(controls.target);
    fire('pointermove', touch(2, 500, false));
    controls.update();
    expect(camera.position.distanceTo(controls.target)).not.toBeCloseTo(d0, 3);
    fire('pointerup', touch(2, 500, false));
    fire('pointerup', touch(1, 220));
    expect(controls.rotateSpeed).toBe(1);
  });

  it('a second finger during a drag cancels it; the pinch measures from finger 1’s latest point (no zoom jump)', () => {
    useEditorStore.setState({ selectedId: panel.id });
    fire('pointerdown', touch(1, 220));
    fire('pointermove', touch(1, 230));
    fire('pointermove', touch(1, 290));
    act(() => vi.advanceTimersByTime(20));
    expect(offset()).not.toBe(2.2);
    controls.enabled = false; // what the editor does while a drag is on (CameraRig: enabled={!dragging})
    fire('pointerdown', touch(2, 430, false));
    expect(s().dragging).toBe(false);
    expect(offset()).toBe(2.2);
    expect(controls.enabled).toBe(true);
    // Fingers 140 px apart (290 and 430). Spreading to 150 px must zoom by 150/140, not by 150/210 (finger 1 at its pointerdown).
    const d0 = camera.position.distanceTo(controls.target);
    fire('pointermove', touch(2, 440, false));
    controls.update();
    const ratio = camera.position.distanceTo(controls.target) / d0;
    expect(ratio).toBeGreaterThan(0.9);
    expect(ratio).toBeLessThan(1.1);
  });
});

describe('a press ends itself (MJ2, MJ3)', () => {
  it('a mouse press flicked off the member never leaves a stale press: hovering back does not drag', () => {
    fire('pointerdown', mouse(220));
    over = false;
    fire('pointerup', mouse(400, 0), document.body);
    over = true;
    fire('pointermove', mouse(300, 0));
    fire('pointermove', mouse(330, 0));
    expect(s().dragging).toBe(false);
    expect(s().runDrag).toBeNull();
    expect(s().selectedId).toBeNull();
    expect(controls.rotateSpeed).toBe(1);
  });

  it('a mouse move with no button down is not a press even if the window never saw the lift', () => {
    fire('pointerdown', mouse(220));
    over = false;
    over = true;
    act(() => handlers.onPointerMove(threeEvent(pointer('pointermove', mouse(260, 0)))));
    expect(s().dragging).toBe(false);
    expect(controls.rotateSpeed).toBe(1);
  });

  it('a mouse drag drops where the button is released off the member (window lift): one undo step', () => {
    fire('pointerdown', mouse(220));
    fire('pointermove', mouse(224));
    fire('pointermove', mouse(260));
    act(() => vi.advanceTimersByTime(20));
    expect(s().runDrag?.id).toBe(panel.id);
    over = false;
    fire('pointerup', mouse(260, 0), document.body);
    expect(s().dragging).toBe(false);
    expect(s().past).toHaveLength(1);
  });

  it('a real pointercancel mid-drag reverts: no undo entry, the controls are free, the press and its handlers are gone', () => {
    useEditorStore.setState({ selectedId: panel.id });
    fire('pointerdown', touch(1, 220));
    fire('pointermove', touch(1, 230));
    fire('pointermove', touch(1, 300));
    act(() => vi.advanceTimersByTime(20));
    expect(offset()).not.toBe(2.2);
    // R3F never delivers it to the object: only the window sees it.
    fire('pointercancel', touch(1, 300));
    expect(s().dragging).toBe(false);
    expect(s().runDrag).toBeNull();
    expect(offset()).toBe(2.2);
    expect(s().past).toHaveLength(0);
    expect(controls.rotateSpeed).toBe(1);
    // The second-finger handler of that press is gone: it must not re-enable controls a later (free) drag disabled.
    fire('pointerdown', touch(8, 100));
    controls.enabled = false;
    fire('pointerdown', touch(9, 200, false));
    expect(controls.enabled).toBe(false);
  });

  it('the safety net cancels (not commits) a run drag on a window pointercancel, and drops it on a lift', () => {
    act(() => void s().startRunDrag(panel.id, 5));
    act(() => void s().moveRunDrag(2.4));
    expect(offset()).toBe(2.4);
    fire('pointercancel', touch(5, 300), document.body);
    expect(s().dragging).toBe(false);
    expect(s().past).toHaveLength(0);
    expect(offset()).toBe(2.2);
    act(() => void s().startRunDrag(panel.id, 5));
    act(() => void s().moveRunDrag(2.4));
    fire('pointerup', touch(5, 300), document.body);
    expect(s().dragging).toBe(false);
    expect(s().past).toHaveLength(1);
    expect(offset()).toBe(2.4);
  });

  it('losing the pointer capture mid-drag reverts the drag', () => {
    useEditorStore.setState({ selectedId: panel.id });
    fire('pointerdown', touch(1, 220));
    fire('pointermove', touch(1, 230));
    fire('pointermove', touch(1, 300));
    act(() => vi.advanceTimersByTime(20));
    fire('lostpointercapture', touch(1, 300));
    expect(s().dragging).toBe(false);
    expect(offset()).toBe(2.2);
    expect(s().past).toHaveLength(0);
  });
});
