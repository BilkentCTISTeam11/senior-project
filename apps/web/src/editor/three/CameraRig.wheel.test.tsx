// @vitest-environment jsdom
import { act, useImperativeHandle, useLayoutEffect, useMemo, type Ref } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OrthographicCamera, PerspectiveCamera } from 'three';
import { OrbitControls as RealOrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEditorStore } from '../editor.store';
import { loadGroup, storedGroup } from '../modularStore.fixtures';
import { CameraRig } from './CameraRig';
import { WHEEL_NOTCH_FACTOR } from './wheelInput';

/** The desktop wheel through the real CameraRig: our listener and the real OrbitControls share one element. */
const mocks = vi.hoisted(() => ({
  camera: null as unknown,
  frame: null as null | (() => void),
  element: null as unknown as HTMLCanvasElement,
  controls: null as unknown,
  size: { width: 800, height: 600 },
}));
vi.mock('@react-three/fiber', () => ({
  useFrame: (callback: () => void) => {
    mocks.frame = callback;
  },
  useThree: () => ({ camera: mocks.camera, size: mocks.size, gl: { domElement: mocks.element } }),
}));
vi.mock('@react-three/drei', () => ({
  OrbitControls: (props: Record<string, unknown> & { ref?: Ref<unknown> }) => {
    const controls = useMemo(() => new RealOrbitControls(mocks.camera as PerspectiveCamera, mocks.element), []);
    mocks.controls = controls;
    useImperativeHandle(props.ref, () => controls, [controls]);
    useLayoutEffect(() => {
      for (const key of ['enabled', 'enablePan', 'enableDamping', 'dampingFactor', 'minDistance', 'maxDistance', 'minZoom', 'maxZoom']) {
        (controls as unknown as Record<string, unknown>)[key] = props[key];
      }
    });
    useLayoutEffect(() => {
      const onChange = props.onChange as () => void;
      controls.addEventListener('change', onChange);
      return () => controls.removeEventListener('change', onChange);
    }, [controls, props.onChange]);
    return null;
  },
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let now = 0;
let reduced = false;
function Harness() {
  const room = useEditorStore((s) => s.room)!;
  const mode = useEditorStore((s) => s.cameraMode);
  return <CameraRig room={room} mode={mode} />;
}
const camera = () => mocks.camera as PerspectiveCamera;
const controls = () => mocks.controls as RealOrbitControls;
const dist = () => camera().position.distanceTo(controls().target);
const wheel = (init: WheelEventInit) => {
  const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
  act(() => void mocks.element.dispatchEvent(event));
  return event;
};
const frames = (count: number, ms = 16) => {
  for (let i = 0; i < count; i++) {
    now += ms;
    act(() => mocks.frame?.());
  }
};
const settle = () => frames(30);
const mount = () => {
  act(() => root.render(<Harness />));
  settle();
};
/** A mouse notch as Chrome on macOS sends it. */
const notch = (sign: 1 | -1) => wheel({ deltaY: sign * 4.000244140625 });

beforeEach(() => {
  mocks.camera = new PerspectiveCamera(50, 800 / 600, 0.05, 200);
  mocks.element = document.createElement('canvas');
  now = 1000;
  reduced = false;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduced && query.includes('reduce'), addEventListener() {}, removeEventListener() {} }));
  loadGroup(storedGroup().scene);
  useEditorStore.setState({ cameraMode: 'ORBIT', pendingCameraPose: null, inspect: null, cameraRequest: null, sheet: null, dragging: false });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('mouse wheel', () => {
  it('eases one notch of 3% over several frames and then stops moving', () => {
    mount();
    const from = dist();
    expect(notch(1).defaultPrevented).toBe(true);
    expect(dist()).toBeCloseTo(from, 10);
    frames(1);
    expect(dist()).toBeGreaterThan(from);
    expect(dist()).toBeLessThan(from * WHEEL_NOTCH_FACTOR - 0.01);
    settle();
    expect(dist()).toBeCloseTo(from * WHEEL_NOTCH_FACTOR, 6);
    const rest = camera().position.toArray();
    settle();
    expect(camera().position.toArray()).toEqual(rest);
  });

  it('adds notches up and stays inside the distance limits', () => {
    mount();
    const from = dist();
    notch(-1);
    notch(-1);
    settle();
    expect(dist()).toBeCloseTo(from / WHEEL_NOTCH_FACTOR ** 2, 6);
    for (let i = 0; i < 100; i++) notch(1);
    settle();
    expect(dist()).toBeCloseTo(controls().maxDistance, 6);
  });

  it('applies at once with reduced motion', () => {
    mount();
    reduced = true;
    const from = dist();
    notch(1);
    expect(dist()).toBeCloseTo(from * WHEEL_NOTCH_FACTOR, 6);
  });

  it('is left alone while an item is dragged, and a drag drops the rest of an ease', () => {
    mount();
    notch(1);
    act(() => useEditorStore.setState({ dragging: true }));
    const rest = dist();
    settle();
    expect(dist()).toBeCloseTo(rest, 10);
    expect(notch(1).defaultPrevented).toBe(false);
    settle();
    expect(dist()).toBeCloseTo(rest, 10);
  });

  it('zooms the 2D top view by the same notch', () => {
    mocks.camera = new OrthographicCamera(-4, 4, 3, -3, 0.1, 100);
    camera().up.set(0, 0, -1);
    useEditorStore.setState({ cameraMode: 'TOP_DOWN' });
    mount();
    const from = camera().zoom;
    notch(-1);
    frames(1);
    expect(camera().zoom).toBeLessThan(from * WHEEL_NOTCH_FACTOR);
    settle();
    expect(camera().zoom).toBeCloseTo(from * WHEEL_NOTCH_FACTOR, 6);
    for (let i = 0; i < 100; i++) notch(-1);
    settle();
    expect(camera().zoom).toBeCloseTo(4, 6);
  });
});

describe('trackpad', () => {
  const pan = () => {
    const before = { target: controls().target.clone(), distance: dist(), direction: camera().position.clone().sub(controls().target).normalize() };
    wheel({ deltaX: 20, deltaY: 10 });
    settle();
    return before;
  };

  it('pans with a two-finger scroll: the view does not turn or zoom', () => {
    mount();
    const before = pan();
    expect(controls().target.distanceTo(before.target)).toBeGreaterThan(0.01);
    expect(dist()).toBeCloseTo(before.distance, 6);
    expect(camera().position.clone().sub(controls().target).normalize().distanceTo(before.direction)).toBeLessThan(1e-6);
  });

  it('keeps the target in the room, without turning the view', () => {
    mount();
    const direction = camera().position.clone().sub(controls().target).normalize();
    const distance = dist();
    for (let i = 0; i < 200; i++) wheel({ deltaX: 90, deltaY: 1 });
    const edge = controls().target.clone();
    wheel({ deltaX: 90 });
    expect(controls().target.distanceTo(edge)).toBeLessThan(1e-6);
    expect(controls().target.x).toBeLessThan(20);
    expect(dist()).toBeCloseTo(distance, 6);
    expect(camera().position.clone().sub(controls().target).normalize().distanceTo(direction)).toBeLessThan(1e-6);
  });

  it('pans the 2D top view', () => {
    mocks.camera = new OrthographicCamera(-4, 4, 3, -3, 0.1, 100);
    camera().up.set(0, 0, -1);
    useEditorStore.setState({ cameraMode: 'TOP_DOWN' });
    mount();
    const zoom = camera().zoom;
    const before = pan();
    expect(controls().target.distanceTo(before.target)).toBeGreaterThan(0.01);
    expect(camera().zoom).toBe(zoom);
  });

  it('zooms with a pinch (ctrl + wheel), in proportion to it', () => {
    mount();
    const from = dist();
    for (let i = 0; i < 10; i++) wheel({ deltaY: -2, ctrlKey: true });
    settle();
    expect(dist()).toBeCloseTo(from * Math.exp(-0.2), 6);
  });
});
