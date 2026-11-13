// @vitest-environment jsdom
import { act, useImperativeHandle, useLayoutEffect, useMemo, useRef, type Ref } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PerspectiveCamera } from 'three';
import { OrbitControls as RealOrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { loadGroup, storedGroup } from '../modularStore.fixtures';
import { CameraRig } from './CameraRig';
import { requestInspect } from './inspectEntry';

/**
 * INS-00 INS-3: the real CameraRig with the REAL three OrbitControls (limits, damping and `update` are the library's), a
 * mocked renderer. `matchMedia` is reduced motion for the cut tests; the flight tests drive the captured frame callback.
 */
const mocks = vi.hoisted(() => ({
  camera: null as unknown,
  frame: null as null | (() => void),
  size: { width: 800, height: 600 },
}));
vi.mock('@react-three/fiber', () => ({
  useFrame: (callback: () => void) => {
    mocks.frame = callback;
  },
  useThree: () => ({ camera: mocks.camera, size: mocks.size, gl: { domElement: document.createElement('canvas') } }),
}));
vi.mock('@react-three/drei', () => ({
  OrbitControls: (props: Record<string, unknown> & { ref?: Ref<unknown> }) => {
    const controls = useMemo(() => new RealOrbitControls(mocks.camera as PerspectiveCamera, document.createElement('div')), []);
    useImperativeHandle(props.ref, () => controls, [controls]);
    // Like r3f's prop diffing: a prop is written to the instance only when ITS value changed since the last render, so a value
    // the rig set imperatively is not silently re-applied (a faithful mock is what lets the limits-restore test see a leak).
    const applied = useRef<Record<string, unknown>>({});
    useLayoutEffect(() => {
      for (const key of ['enabled', 'enablePan', 'minDistance', 'maxDistance', 'minPolarAngle', 'maxPolarAngle', 'minAzimuthAngle', 'maxAzimuthAngle']) {
        if (key in applied.current && Object.is(applied.current[key], props[key])) continue;
        applied.current[key] = props[key];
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

const chair = (id: string, x: number, z: number): PlacedItem => ({
  id, productId: 'chair', variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
});

let root: Root;
let host: HTMLDivElement;
let now = 0;
function Harness() {
  const mode = useEditorStore((s) => s.cameraMode);
  const room = useEditorStore((s) => s.room)!;
  const configuring = useEditorStore((s) => s.modularSheet !== null);
  return configuring ? null : <CameraRig room={room} mode={mode} />;
}
const camera = () => mocks.camera as PerspectiveCamera;
const controls = (): RealOrbitControls => {
  // The mock hands the instance to the rig's ref; the camera's own `userData` is not used, so read it from the DOM-free path.
  return (globalThis as { __controls?: RealOrbitControls }).__controls!;
};
const store = () => useEditorStore.getState();
const reduceMotion = (reduced: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduced && query.includes('reduce'), addEventListener() {}, removeEventListener() {} }));
const mount = () => act(() => root.render(<Harness />));
const pose = () => ({ position: camera().position.toArray(), target: controls().target.toArray() });
const close = (a: number[], b: number[], eps = 1e-3) => a.forEach((v, i) => expect(Math.abs(v - b[i]!)).toBeLessThan(eps));
/** Runs the flight to its end: the clock jumps past the transition and one frame lands it. */
const land = () => {
  now += 5000;
  act(() => mocks.frame?.());
  now += 5000;
  act(() => mocks.frame?.());
};
const dist = () => camera().position.distanceTo(controls().target);

beforeEach(() => {
  mocks.camera = new PerspectiveCamera(50, 800 / 600, 0.05, 200);
  mocks.size = { width: 800, height: 600 };
  now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  reduceMotion(true);
  const stored = storedGroup();
  loadGroup({ ...stored.scene, items: [...stored.scene.items, chair('c0', 1, 1), chair('c1', 3, 1)] });
  useEditorStore.setState({ pendingCameraPose: null, inspect: null, cameraRequest: null, sheet: null });
  store().select('c0');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useEditorStore.setState({ inspect: null, cameraMode: 'ORBIT', pendingCameraPose: null });
});

// The real OrbitControls instance is created inside the mocked component; surface it for the assertions.
vi.mock('three/examples/jsm/controls/OrbitControls.js', async (importOriginal) => {
  const actual = await importOriginal<{ OrbitControls: typeof RealOrbitControls }>();
  class Spy extends actual.OrbitControls {
    constructor(object: PerspectiveCamera, element: HTMLElement) {
      super(object, element);
      (globalThis as { __controls?: unknown }).__controls = this;
    }
  }
  return { ...actual, OrbitControls: Spy };
});

const enter = () => {
  let ok = false;
  act(() => void (ok = requestInspect('c0')));
  expect(ok).toBe(true);
};

describe('inspect: enter', () => {
  it('cuts to the item with reduced motion: the target is the box centre, the view offset is applied, pan is off', () => {
    mount();
    const before = pose();
    enter();
    // Chair 0.5 x 0.5 x 0.9 at (1, 0, 1): the box centre.
    close(controls().target.toArray(), [1, 0.45, 1], 1e-6);
    expect(camera().view?.enabled).toBe(true);
    expect(controls().enablePan).toBe(false);
    expect(store().inspect!.returnPose).toEqual({ position: before.position, target: before.target, fov: 50 });
    expect(store().inspect!.switched).toBe(true);
  });

  it('a small item is framed closer than the room views allow: the cut is not clamped to the mode limits', () => {
    mount();
    act(() => {
      const scene = store().scene!;
      useEditorStore.setState({
        scene: { ...scene, items: [...scene.items, { ...chair('lamp1', 2, 2), productId: 'lamp', anchor: 'FLOOR' }] },
      });
      store().select('lamp1');
    });
    act(() => void expect(requestInspect('lamp1')).toBe(true));
    expect(dist()).toBeLessThan(1.2);
    expect(controls().minDistance).toBeLessThan(1.2);
  });

  it('is refused before it flips the mode when the item cannot be framed', () => {
    useEditorStore.setState({ cameraMode: 'DOLLHOUSE' });
    mount();
    expect(requestInspect('nope')).toBe(false);
    expect(store().cameraMode).toBe('DOLLHOUSE');
    expect(store().inspect).toBeNull();
  });

  it('flies (no reset frame in between) from DOLLHOUSE: it lands on the inspect pose and reports the switch', () => {
    reduceMotion(false);
    useEditorStore.setState({ cameraMode: 'DOLLHOUSE' });
    mount();
    enter();
    expect(controls().enabled).toBe(false); // flying
    expect(store().inspect!.switched).toBe(false);
    land();
    close(controls().target.toArray(), [1, 0.45, 1], 1e-6);
    expect(controls().enabled).toBe(true);
    expect(store().inspect!.switched).toBe(true);
  });
});

describe('inspect: exit restores the pose and the mode', () => {
  it.each(['ORBIT', 'DOLLHOUSE', 'TOP_3D', 'ELEVATION'] as const)('%s: the pose after exit equals the pose before (1e-3), cut', (mode) => {
    useEditorStore.setState({ cameraMode: mode });
    mount();
    const before = pose();
    const fov = camera().fov;
    enter();
    expect(store().cameraMode).toBe('ORBIT');
    act(() => store().exitInspect());
    expect(store().cameraMode).toBe(mode);
    close(camera().position.toArray(), before.position);
    close(controls().target.toArray(), before.target);
    expect(camera().fov).toBeCloseTo(fov, 3);
    expect(camera().view?.enabled ?? false).toBe(false);
    expect(store().pendingCameraPose).toBeNull();
  });

  it.each(['ORBIT', 'DOLLHOUSE', 'TOP_3D', 'ELEVATION'] as const)('%s: the OrbitControls limits after exit equal the pre-inspect snapshot', (mode) => {
    useEditorStore.setState({ cameraMode: mode });
    mount();
    const limits = () => {
      const c = controls();
      return {
        minDistance: c.minDistance, maxDistance: c.maxDistance, minPolarAngle: c.minPolarAngle, maxPolarAngle: c.maxPolarAngle,
        minAzimuthAngle: c.minAzimuthAngle, maxAzimuthAngle: c.maxAzimuthAngle, enablePan: c.enablePan,
      };
    };
    const before = limits();
    enter();
    expect(limits()).not.toEqual(before); // the inspect limits really were in force
    act(() => store().exitInspect());
    expect(limits()).toEqual(before);
  });

  it.each(['ORBIT', 'DOLLHOUSE', 'TOP_3D', 'ELEVATION'] as const)('%s: with a flight both ways it lands on the saved pose', (mode) => {
    reduceMotion(false);
    useEditorStore.setState({ cameraMode: mode });
    mount();
    land();
    const before = pose();
    enter();
    land();
    act(() => store().exitInspect());
    land();
    close(camera().position.toArray(), before.position);
    close(controls().target.toArray(), before.target);
    expect(store().cameraMode).toBe(mode);
  });

  it('a mode the user switches to wins: its own frame, the saved pose is not applied', () => {
    mount();
    const before = pose();
    enter();
    act(() => store().setCameraMode('DOLLHOUSE'));
    expect(store().inspect).toBeNull();
    expect(store().cameraMode).toBe('DOLLHOUSE');
    // The DOLLHOUSE reset frame, not the ORBIT pose from before inspect.
    expect(Math.abs(camera().position.x - before.position[0]!) + Math.abs(camera().position.y - before.position[1]!)).toBeGreaterThan(0.1);
    expect(camera().view?.enabled ?? false).toBe(false);
  });
});

describe('inspect: limits', () => {
  it('zoom buttons stay within the inspect limits and report the ends', () => {
    mount();
    enter();
    const { minDistance, maxDistance } = { minDistance: controls().minDistance, maxDistance: controls().maxDistance };
    let nonce = 1;
    for (let i = 0; i < 40; i++) act(() => void useEditorStore.setState({ cameraRequest: { kind: 'zoomOut', nonce: nonce++ } }));
    expect(dist()).toBeLessThanOrEqual(maxDistance + 1e-6);
    expect(store().zoomAtLimit.out).toBe(true);
    for (let i = 0; i < 80; i++) act(() => void useEditorStore.setState({ cameraRequest: { kind: 'zoomIn', nonce: nonce++ } }));
    expect(dist()).toBeGreaterThanOrEqual(minDistance - 1e-6);
    expect(store().zoomAtLimit.in).toBe(true);
    close(controls().target.toArray(), [1, 0.45, 1], 1e-6);
  });

  it('the polar range is the item inspect range, and the camera stays above the floor', () => {
    mount();
    enter();
    expect(controls().minPolarAngle).toBeCloseTo((15 * Math.PI) / 180, 6);
    expect(controls().maxPolarAngle).toBeLessThanOrEqual((85 * Math.PI) / 180 + 1e-9);
    expect(controls().minAzimuthAngle).toBe(-Infinity);
  });

  it('a reset request ends inspect and frames the room in the restored mode', () => {
    useEditorStore.setState({ cameraMode: 'DOLLHOUSE' });
    mount();
    enter();
    act(() => void useEditorStore.setState({ cameraRequest: { kind: 'reset', nonce: 1 } }));
    expect(store().inspect).toBeNull();
    expect(store().cameraMode).toBe('DOLLHOUSE');
    expect(store().pendingCameraPose).toBeNull();
    expect(camera().view?.enabled ?? false).toBe(false);
  });
});

describe('inspect: re-fit and re-target', () => {
  it('a box change (rotate to a bigger footprint) re-fits and keeps the return pose', () => {
    mount();
    const before = pose();
    enter();
    const first = dist();
    act(() => {
      const scene = store().scene!;
      useEditorStore.setState({ scene: { ...scene, items: scene.items.map((i) => (i.id === 'c0' ? { ...i, position: { ...i.position, x: 2 } } : i)) } });
    });
    close(controls().target.toArray(), [2, 0.45, 1], 1e-6);
    expect(first).toBeGreaterThan(0);
    expect(store().inspect!.returnPose).toEqual({ position: before.position, target: before.target, fov: 50 });
  });

  it('a guest list pick (select the guest, close the list) re-targets: the target is the guest, the return pose is the first one', () => {
    mount();
    const before = pose();
    act(() => {
      const scene = store().scene!;
      const guest: PlacedItem = { ...chair('g1', 1, 1), productId: 'lamp', anchor: 'SURFACE', position: { x: 1, y: 0.9, z: 1 }, parentItemId: 'c0' };
      useEditorStore.setState({ scene: { ...scene, items: [...scene.items, guest] } });
    });
    enter();
    const hostPose = pose();
    act(() => {
      store().select('g1');
      store().openSheet(null);
    });
    expect(store().inspect).toMatchObject({ itemId: 'g1', retargetedFrom: 'c0' });
    // The lamp stands 0.9 m up, 0.3 m high: its box centre.
    close(controls().target.toArray(), [1, 1.05, 1], 1e-6);
    expect(controls().target.toArray()).not.toEqual(hostPose.target);
    expect(store().inspect!.returnPose).toEqual({ position: before.position, target: before.target, fov: 50 });
    act(() => store().exitInspect());
    close(camera().position.toArray(), before.position);
    close(controls().target.toArray(), before.target);
  });

  it('a canvas resize re-applies the view offset', () => {
    mount();
    enter();
    const before = { ...camera().view! };
    mocks.size = { width: 400, height: 800 };
    mount();
    act(() => root.render(<Harness />));
    expect(camera().view!.fullWidth).toBe(400);
    expect(before.fullWidth).toBe(800);
  });
});

describe('inspect: unmount', () => {
  it('clears the view offset when the rig leaves (the walkthrough shares the camera)', () => {
    mount();
    enter();
    expect(camera().view?.enabled).toBe(true);
    act(() => root.unmount());
    expect(camera().view?.enabled ?? false).toBe(false);
    root = createRoot(host);
  });
});

