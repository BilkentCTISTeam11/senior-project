// @vitest-environment jsdom
import { act, useLayoutEffect, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RoomDocumentSchema, emptyScene } from '@keyif/scene-schema';
import { effectiveCapturedObjects, floorElevationAt } from '@keyif/scene-engine';
import { OrthographicCamera, PerspectiveCamera, Ray, Vector3 } from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import type { CameraMode } from '../editor.store';
import { useEditorStore } from '../editor.store';
import { CapturedObjectProxyView } from './CapturedObjectsMesh';
import { PointerCaptureSafetyNet } from './Viewport';
import { SecondFingerCancel } from './SecondFingerCancel';

const mocks = vi.hoisted(() => ({ three: {} as Record<string, unknown> }));
vi.mock('@react-three/fiber', () => ({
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
const raw = room.capturedObjects[0]!;
const scene = emptyScene('r');
let root: ReturnType<typeof createRoot>;
let canvas: HTMLCanvasElement;
let camera: PerspectiveCamera | OrthographicCamera;
type Handlers = Record<
  'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onClick',
  (event: ThreeEvent<PointerEvent>) => void
>;
let handlers: Handlers;
let editable = true;
/** What the box is DRAWN as (the S1b display pose); the store holds the raw scan. */
let drawn: typeof raw = raw;
function Harness() {
  const tree = CapturedObjectProxyView({ object: drawn, editable });
  useLayoutEffect(() => {
    handlers = (tree.props.children[1] as ReactElement<Handlers>).props;
  });
  return (
    <>
      <PointerCaptureSafetyNet />
      <SecondFingerCancel />
    </>
  );
}
const render = () => act(() => root.render(<Harness />));
const target = { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() };
function event(pointerId = 7, overrides: Record<string, unknown> = {}) {
  const box = { name: 'captured-object-scan' };
  return {
    pointerId,
    button: 0,
    clientX: 250,
    clientY: 200,
    target,
    eventObject: box,
    point: new Vector3(1.5, 0.4, 2),
    stopPropagation: vi.fn(),
    delta: 0,
    // Intentionally stale on moves: movement must rebuild from client coordinates.
    ray: new Ray(new Vector3(1.5, 10, 2), new Vector3(0, -1, 0)),
    intersections: [{ object: box }],
    ...overrides,
  } as unknown as ThreeEvent<PointerEvent>;
}
const fire = (handler: keyof Handlers, e = event()) => act(() => handlers[handler](e));
const releaseWindow = (pointerId: number, name = 'pointerup') =>
  act(() => {
    window.dispatchEvent(Object.assign(new Event(name), { pointerId }));
  });
beforeEach(() => {
  editable = true;
  drawn = raw;
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false })),
  );
  canvas = document.createElement('canvas');
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
    left: 100,
    top: 50,
    width: 300,
    height: 300,
  } as DOMRect);
  canvas.hasPointerCapture = vi.fn(() => true);
  canvas.releasePointerCapture = vi.fn();
  camera = new PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.set(2, 10, 2);
  camera.up.set(0, 0, -1);
  camera.lookAt(2, 0, 2);
  camera.updateMatrixWorld();
  mocks.three = { camera, gl: { domElement: canvas } };
  useEditorStore
    .getState()
    .load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene, products: [] });
  useEditorStore.setState({ cameraMode: 'ORBIT', wallPick: false });
  root = createRoot(document.createElement('div'));
  target.setPointerCapture.mockClear();
  target.releasePointerCapture.mockClear();
  render();
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('an unselected scan leaves orbit enabled; a below-slop click selects and only the next press drags', () => {
  const down = event();
  fire('onPointerDown', down);
  fire('onPointerMove', event(7, { clientX: 280 }));
  expect(down.stopPropagation).not.toHaveBeenCalled();
  expect(useEditorStore.getState()).toMatchObject({
    dragging: false,
    selectedCapturedId: null,
    scene,
  });
  fire('onClick', event(7, { delta: 1 }));
  expect(useEditorStore.getState().selectedCapturedId).toBe('scan');
  fire('onPointerDown');
  expect(target.setPointerCapture).toHaveBeenCalledWith(7);
  expect(useEditorStore.getState()).toMatchObject({ dragging: true, dragPointerId: 7 });
  fire('onPointerMove', event(7, { clientX: 280 }));
  const state = useEditorStore.getState();
  expect(state.scene!.capturedEdits![0]!.move!.dx).toBeGreaterThan(0.5);
  expect(state.scene!.capturedEdits![0]!.move!.dz).toBe(0);
  expect(state.past).toHaveLength(0);
  fire('onPointerUp');
  expect(target.releasePointerCapture).toHaveBeenCalledWith(7);
  expect(useEditorStore.getState().past).toHaveLength(1);
  expect(useEditorStore.getState().dragging).toBe(false);
});

it('an orbit on an unselected scan never selects or moves it', () => {
  fire('onPointerDown');
  fire('onPointerMove', event(7, { clientX: 290 }));
  fire('onPointerUp');
  fire('onClick', event(7, { delta: 40 }));
  expect(useEditorStore.getState()).toMatchObject({
    dragging: false,
    selectedCapturedId: null,
    scene,
    past: [],
  });
});

it('pressing an unselected scan in front does not drag the selected scan behind it', () => {
  act(() => useEditorStore.getState().selectCaptured('scan'));
  const behind = { name: 'captured-object-scan' };
  const front = { name: 'captured-object-front' };
  const down = event(7, {
    eventObject: behind,
    intersections: [{ object: front }, { object: behind }],
  });
  fire('onPointerDown', down);
  fire('onPointerMove', event(7, { clientX: 280 }));
  expect(down.stopPropagation).not.toHaveBeenCalled();
  expect(target.setPointerCapture).not.toHaveBeenCalled();
  expect(useEditorStore.getState()).toMatchObject({
    dragging: false,
    selectedCapturedId: 'scan',
    scene,
  });
});

it('uses the hit height so an off-centre grab follows the pointer in an oblique perspective view', () => {
  camera.position.set(2, 7, 8);
  camera.lookAt(2, 0, 2);
  camera.updateMatrixWorld();
  act(() => useEditorStore.getState().selectCaptured('scan'));
  const grab = new Vector3(1.5, 1.1, 2);
  fire('onPointerDown', event(7, { point: grab }));
  const destination = new Vector3(2, 1.1, 2.5);
  const projected = destination.clone().project(camera);
  fire(
    'onPointerMove',
    event(7, {
      clientX: 100 + (projected.x + 1) * 150,
      clientY: 50 + (1 - projected.y) * 150,
    }),
  );
  const state = useEditorStore.getState();
  const moved = effectiveCapturedObjects(state.room!, state.scene!)[0]!;
  expect(moved.position).toEqual({ x: 2.5, y: 0.4, z: 2.5 });
  expect(
    new Vector3(moved.position.x - 0.5, grab.y, moved.position.z).distanceTo(destination),
  ).toBeLessThan(0.001);
  fire('onPointerUp');
});

it.each(['item', 'opening', 'handle'])(
  'leaves a %s inside/in front of the scan box in control of its drag',
  (editorInteraction) => {
    act(() => useEditorStore.getState().selectCaptured('scan'));
    for (const intersections of [
      [
        { object: { name: 'placed-control', userData: { editorInteraction } } },
        { object: { name: 'captured-object-scan' } },
      ],
      [
        { object: { name: 'captured-object-scan' } },
        { object: { name: '', parent: { userData: { editorInteraction } } } },
      ],
    ]) {
      const down = event(7, { intersections });
      fire('onPointerDown', down);
      expect(down.stopPropagation).not.toHaveBeenCalled();
      expect(target.setPointerCapture).not.toHaveBeenCalled();
      expect(useEditorStore.getState().dragging).toBe(false);
    }
  },
);

it.each([
  { anchor: 'WALL' as const },
  { anchor: 'CEILING' as const },
  { category: 'structure.column' },
  { category: 'openings.door' },
  { category: 'surfaces.floor.wood' },
])('does not drag a forbidden raw scan: $anchor $category', (patch) => {
  act(() => {
    useEditorStore.setState({ room: { ...room, capturedObjects: [{ ...raw, ...patch }] } });
    useEditorStore.getState().selectCaptured('scan');
  });
  fire('onPointerDown');
  fire('onPointerMove');
  expect(useEditorStore.getState()).toMatchObject({ dragging: false, scene, past: [] });
  expect(target.setPointerCapture).not.toHaveBeenCalled();
});

it.each(['WALKTHROUGH', 'FLOOR_PLAN'] as CameraMode[])(
  'does not drag when the viewport is not editable (%s)',
  (mode) => {
    act(() => {
      useEditorStore.getState().selectCaptured('scan');
      useEditorStore.setState({ cameraMode: mode });
    });
    editable = false; // Same editable gate passed by SceneContents; FloorPlanView has no drag handlers.
    render();
    const down = event();
    fire('onPointerDown', down);
    expect(down.stopPropagation).not.toHaveBeenCalled();
    expect(useEditorStore.getState().dragging).toBe(false);
  },
);

it('ignores non-primary buttons, wall picking and a second pointer through down/move/release and the safety net', () => {
  act(() => useEditorStore.getState().selectCaptured('scan'));
  fire('onPointerDown', event(7, { button: 2 }));
  useEditorStore.setState({ wallPick: true });
  fire('onPointerDown');
  expect(useEditorStore.getState().dragging).toBe(false);
  useEditorStore.setState({ wallPick: false });
  fire('onPointerDown');
  fire('onPointerDown', event(8));
  fire('onPointerMove', event(8, { clientX: 290 }));
  fire('onPointerUp', event(8));
  fire('onPointerCancel', event(8));
  releaseWindow(8);
  expect(useEditorStore.getState()).toMatchObject({ dragging: true, scene, dragPointerId: 7 });
  fire('onPointerMove', event(7, { clientX: 280 }));
  fire('onPointerCancel');
  expect(useEditorStore.getState()).toMatchObject({ dragging: false, dragPointerId: null });
  expect(useEditorStore.getState().past).toHaveLength(1);
});

it.each(['pointerup', 'pointercancel'])(
  'the window %s safety net ends a stuck drag and the local ref cannot move again',
  (name) => {
    act(() => useEditorStore.getState().selectCaptured('scan'));
    fire('onPointerDown');
    fire('onPointerMove');
    const after = useEditorStore.getState().scene;
    releaseWindow(7, name);
    expect(canvas.releasePointerCapture).toHaveBeenCalledWith(7);
    expect(useEditorStore.getState().dragging).toBe(false);
    expect(useEditorStore.getState().past).toHaveLength(1);
    fire('onPointerMove', event(7, { clientX: 290 }));
    expect(useEditorStore.getState().scene).toBe(after);
    fire('onPointerUp');
    expect(useEditorStore.getState().past).toHaveLength(1);
  },
);

it('a press and release without a move adds no undo step', () => {
  act(() => useEditorStore.getState().selectCaptured('scan'));
  fire('onPointerDown');
  fire('onPointerUp');
  expect(useEditorStore.getState().past).toHaveLength(0);
});

it('touch moves defer validation until release, and preserve y off a platform', () => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: true })),
  );
  useEditorStore.setState({
    room: {
      ...room,
      raisedAreas: [{ id: 'platform', x: 1, z: 1, width: 1.5, depth: 2, elevation: 0.4 }],
    },
  });
  act(() => useEditorStore.getState().selectCaptured('scan'));
  const beforeValidation = useEditorStore.getState().validation;
  fire('onPointerDown');
  fire('onPointerMove', event(7, { clientX: 280, pointerType: 'touch' }));
  fire('onPointerMove', event(7, { clientX: 290, pointerType: 'touch' }));
  expect(useEditorStore.getState().validation).toBe(beforeValidation);
  expect(useEditorStore.getState().past).toHaveLength(0);
  fire('onPointerUp');
  expect(useEditorStore.getState().validation).not.toBe(beforeValidation);
  expect(useEditorStore.getState().past).toHaveLength(1);
  // Only x/z live in the move: the elevated scanned y is never adjusted to the floor.
  expect(useEditorStore.getState().scene!.capturedEdits![0]!.move).toEqual({
    dx: 1.56,
    dz: 0,
    dRotationY: 0,
  });
  const state = useEditorStore.getState();
  const moved = effectiveCapturedObjects(state.room!, state.scene!)[0]!;
  expect(moved.position.y).toBe(0.4);
  expect(floorElevationAt(state.room!, moved.position.x, moved.position.z)).toBe(0);
});

it('TOP_DOWN uses the orthographic camera and honours the grab offset', () => {
  camera = new OrthographicCamera(-3, 3, 3, -3, 0.1, 100);
  camera.position.set(2, 10, 2);
  camera.up.set(0, 0, -1);
  camera.lookAt(2, 0, 2);
  camera.updateMatrixWorld();
  mocks.three.camera = camera;
  render();
  act(() => useEditorStore.getState().selectCaptured('scan'));
  fire('onPointerDown');
  fire('onPointerMove', event(7, { clientX: 280 }));
  expect(useEditorStore.getState().scene!.capturedEdits![0]!.move).toEqual({
    dx: 1.1,
    dz: 0,
    dRotationY: 0,
  });
  fire('onPointerUp');
});

it.each([false, true])('cancel restores capturedEdits by reference on coarse pointer %s and releases its capture', (coarse) => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: coarse })));
  act(() => { useEditorStore.getState().selectCaptured('scan'); useEditorStore.getState().nudgeCaptured('scan', 0.1, 0); });
  const original = useEditorStore.getState().scene!;
  const history = useEditorStore.getState().past;
  fire('onPointerDown');
  fire('onPointerMove', event(7, { clientX: 280 }));
  expect(useEditorStore.getState().scene).not.toBe(original);
  act(() => { useEditorStore.getState().markSaved(2); useEditorStore.getState().cancelDrag(); });
  const settled = useEditorStore.getState();
  expect(settled.scene).toBe(original);
  expect(settled.scene!.capturedEdits).toBe(original.capturedEdits);
  expect(settled.dirty).toBe(true);
  expect(settled.past).toBe(history);
  expect(target.releasePointerCapture).toHaveBeenCalledWith(7);
  fire('onPointerUp'); fire('onPointerCancel');
  fire('onPointerMove', event(7, { clientX: 290 }));
  expect(useEditorStore.getState()).toBe(settled);
});

it('task 65 (B5): a second finger never starts a scan drag, and one that lands mid-drag cancels it', () => {
  const finger = (type: string, pointerId: number, isPrimary: boolean) =>
    act(() => {
      window.dispatchEvent(Object.assign(new Event(type), { pointerId, pointerType: 'touch', isPrimary }));
    });
  act(() => useEditorStore.getState().selectCaptured('scan'));
  // A pinch whose second finger lands on the selected scan.
  finger('pointerdown', 1, true);
  finger('pointerdown', 2, false);
  fire('onPointerDown', event(2, { pointerType: 'touch' }));
  expect(useEditorStore.getState()).toMatchObject({ dragging: false, scene });
  expect(target.setPointerCapture).not.toHaveBeenCalled();
  finger('pointerup', 2, false);
  finger('pointerup', 1, true);
  // A one-finger drag, then a second finger anywhere: the scan goes back, nothing is recorded.
  finger('pointerdown', 3, true);
  fire('onPointerDown', event(3, { pointerType: 'touch' }));
  fire('onPointerMove', event(3, { pointerType: 'touch', clientX: 280 }));
  expect(useEditorStore.getState().dragging).toBe(true);
  expect(useEditorStore.getState().scene).not.toBe(scene);
  finger('pointerdown', 4, false);
  expect(useEditorStore.getState()).toMatchObject({ dragging: false, past: [] });
  expect(useEditorStore.getState().scene!.capturedEdits ?? []).toEqual(scene.capturedEdits ?? []);
  finger('pointerup', 3, true);
  finger('pointerup', 4, false);
});

// M9-7b review M2: a box drawn at a corrected pose is dragged from its STORED pose: only the user's delta is written, and a drag below the click threshold writes nothing.
it('a drag below the 3 cm threshold writes nothing (a 1 px wobble never marks a box moved); one past it follows the pointer', () => {
  act(() => useEditorStore.getState().selectCaptured('scan'));
  const at = new Vector3(2, 0.4, 2);
  fire('onPointerDown', event(7, { point: at }));
  fire('onPointerMove', event(7, { clientX: 251 }));
  expect(useEditorStore.getState().scene!.capturedEdits).toBeUndefined();
  expect(useEditorStore.getState().past).toHaveLength(0);
  fire('onPointerMove', event(7, { clientX: 270 }));
  const move = useEditorStore.getState().scene!.capturedEdits![0]!.move!;
  expect(move.dx).toBeGreaterThan(0.4);
  expect(move.dx).toBeLessThan(0.6);
  fire('onPointerUp');
});

it('a box drawn 1.2 m from its stored pose is dragged from the stored pose: the move is the pointer\'s delta, not the display correction', () => {
  drawn = { ...raw, position: { ...raw.position, x: raw.position.x + 1.2 } };
  render();
  act(() => useEditorStore.getState().selectCaptured('scan'));
  fire('onPointerDown', event(7, { point: new Vector3(2, 0.4, 2) }));
  fire('onPointerMove', event(7, { clientX: 270 })); // about 0.5 m to the right
  const move = useEditorStore.getState().scene!.capturedEdits![0]!.move!;
  expect(move.dx).toBeGreaterThan(0.4);
  expect(move.dx).toBeLessThan(0.6); // the old drag wrote about 1.7
  expect(move.dz).toBeCloseTo(0, 6);
  fire('onPointerUp');
});
