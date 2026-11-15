// @vitest-environment jsdom
import { act, useImperativeHandle, useLayoutEffect, useMemo, useRef, type Ref } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PerspectiveCamera } from 'three';
import { OrbitControls as RealOrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEditorStore } from '../editor.store';
import { useAreaEdit, resetAreaEditForTests } from '../areaEdit.store';
import { loadGroup, storedGroup } from '../modularStore.fixtures';
import { CameraRig } from './CameraRig';
import { resetTouchGestureForTests } from './touchGesture';

/**
 * LV-8b step 4, the orbit-vs-drag rule: CameraRig's ONE condition (`enabled={!dragging && !transitioning && !areaEditDragging}`)
 * with the real CameraRig and the real three OrbitControls (same faithful drei mock as CameraRig.inspect.test). A handle gesture
 * switches the orbit off for exactly its duration; the scene's own `dragging` stays false; a second finger gives the controls back.
 */
const mocks = vi.hoisted(() => ({ camera: null as unknown, frame: null as null | (() => void) }));
vi.mock('@react-three/fiber', () => ({
  useFrame: (callback: () => void) => {
    mocks.frame = callback;
  },
  useThree: () => ({ camera: mocks.camera, size: { width: 800, height: 600 }, gl: { domElement: document.createElement('canvas') } }),
}));
vi.mock('@react-three/drei', () => ({
  OrbitControls: (props: Record<string, unknown> & { ref?: Ref<unknown> }) => {
    const controls = useMemo(() => new RealOrbitControls(mocks.camera as PerspectiveCamera, document.createElement('div')), []);
    useImperativeHandle(props.ref, () => controls, [controls]);
    const applied = useRef<Record<string, unknown>>({});
    useLayoutEffect(() => {
      for (const key of ['enabled', 'minPolarAngle', 'maxPolarAngle']) {
        if (key in applied.current && Object.is(applied.current[key], props[key])) continue;
        applied.current[key] = props[key];
        (controls as unknown as Record<string, unknown>)[key] = props[key];
      }
      (globalThis as { __areaControls?: unknown }).__areaControls = controls;
    });
    return null;
  },
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
function Harness() {
  const mode = useEditorStore((s) => s.cameraMode);
  const room = useEditorStore((s) => s.room)!;
  return <CameraRig room={room} mode={mode} />;
}
const controls = () => (globalThis as { __areaControls?: RealOrbitControls }).__areaControls!;
const fire = (type: string, id: number, primary: boolean) =>
  act(() => void window.dispatchEvent(Object.assign(new Event(type), { pointerType: 'touch', pointerId: id, isPrimary: primary })));

beforeEach(() => {
  mocks.camera = new PerspectiveCamera(50, 800 / 600, 0.05, 200);
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} }));
  const stored = storedGroup();
  loadGroup(stored.scene);
  useEditorStore.setState({ pendingCameraPose: null, inspect: null, cameraRequest: null, sheet: null, cameraMode: 'TOP_3D' });
  vi.stubEnv('VITE_AREA_EDIT', '1');
  vi.stubEnv('VITE_AREA_EDIT_3D', '1');
  resetAreaEditForTests();
  resetTouchGestureForTests();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetAreaEditForTests();
  resetTouchGestureForTests();
  useEditorStore.setState({ cameraMode: 'ORBIT' });
});

const beginGesture = () =>
  act(() => void useAreaEdit.getState().beginGesture({ kind: 'raised', areaId: 'a', handle: { type: 'corner', index: 0 } }));

describe('LV-8b step 4: orbit vs handle drag', () => {
  it('the orbit is on by default: a press anywhere else orbits as today', () => {
    expect(controls().enabled).toBe(true);
  });

  it('a handle gesture disables the orbit for its duration only; the scene `dragging` stays false', () => {
    beginGesture();
    expect(controls().enabled).toBe(false);
    expect(useEditorStore.getState().dragging).toBe(false);
    act(() => useAreaEdit.getState().endGesture());
    expect(controls().enabled).toBe(true);
  });

  it('a second finger cancels the gesture (no history) and hands both fingers to the camera', () => {
    beginGesture();
    expect(controls().enabled).toBe(false);
    fire('pointerdown', 1, true);
    fire('pointerdown', 2, false);
    expect(useAreaEdit.getState().gesture).toBeNull();
    expect(controls().enabled).toBe(true);
  });
});

describe('LV-8b step 4: flag-off identity of the rig', () => {
  it('with the plan flag on but the 3D flag off, a gesture does not touch the orbit and a second finger does not cancel it', () => {
    vi.stubEnv('VITE_AREA_EDIT_3D', '');
    act(() => root.render(<Harness />)); // re-render so the rig reads the flag
    beginGesture();
    expect(controls().enabled).toBe(true);
    fire('pointerdown', 1, true);
    fire('pointerdown', 2, false);
    expect(useAreaEdit.getState().gesture).not.toBeNull();
  });
});
