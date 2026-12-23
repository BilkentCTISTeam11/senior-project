// @vitest-environment jsdom
import { act, useImperativeHandle, useLayoutEffect, useMemo, useRef, type Ref } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MathUtils, PerspectiveCamera, Spherical, Vector3 } from 'three';
import { OrbitControls as RealOrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlacedItem, SavedCamera } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { loadGroup, storedGroup } from '../modularStore.fixtures';
import { readSavedCameraSource } from '../savedCameraSource';
import { CameraRig } from './CameraRig';
import { requestInspect } from './inspectEntry';

/**
 * S1-01 §5/§7: the restore effect of the real CameraRig, its order against the inspect and mode effects, with real OrbitControls
 * limits (the harness of CameraRig.inspect.test.tsx: a mocked renderer, r3f-like prop diffing).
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
    const applied = useRef<Record<string, unknown>>({});
    useLayoutEffect(() => {
      for (const key of ['enabled', 'enablePan', 'enableDamping', 'minDistance', 'maxDistance', 'minPolarAngle', 'maxPolarAngle', 'minAzimuthAngle', 'maxAzimuthAngle']) {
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
  return mode === 'FLOOR_PLAN' ? null : <CameraRig room={room} mode={mode} />;
}
const camera = () => mocks.camera as PerspectiveCamera;
const controls = () => (globalThis as { __controls?: RealOrbitControls }).__controls!;
const store = () => useEditorStore.getState();
const reduceMotion = (reduced: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduced && query.includes('reduce'), addEventListener() {}, removeEventListener() {} }));
const mount = () => act(() => root.render(<Harness />));
const land = () => {
  now += 5000;
  act(() => mocks.frame?.());
  now += 5000;
  act(() => mocks.frame?.());
};

const at = (target: [number, number, number], distance: number, polarDeg: number, azimuthDeg = 40): Pick<SavedCamera, 'position' | 'target'> => {
  const o = new Vector3().setFromSpherical(new Spherical(distance, MathUtils.degToRad(polarDeg), MathUtils.degToRad(azimuthDeg)));
  return { position: [target[0] + o.x, target[1] + o.y, target[2] + o.z], target };
};
const saved = (id: string, mode: SavedCamera['mode'], pose: Pick<SavedCamera, 'position' | 'target'>, extra: Partial<SavedCamera> = {}): SavedCamera => ({
  id, name: id, mode, fov: 50, ...pose, ...extra,
});
/** ORBIT, close in; DOLLHOUSE, farther than its closed-sheet maximum (saved with the lighting sheet open) at its max polar. */
const NEAR = saved('near', 'ORBIT', at([2, 0.6, 1.5], 2.25, 72));
const FAR = saved('far', 'DOLLHOUSE', at([2.5, 0.9, 2], 40, 60));
const WALL = saved('wall', 'ELEVATION', at([2, 1.2, 0], 3, 90, 180), { fov: 44, elevationWall: 0 });
const useCameras = (...cameras: SavedCamera[]) =>
  act(() => void useEditorStore.setState({ scene: { ...store().scene!, cameras } }));
const restore = (id: string) => act(() => void expect(store().restoreCamera(id).ok).toBe(true));
const expectAt = (cam: SavedCamera) => {
  camera().position.toArray().forEach((v, i) => expect(v).toBeCloseTo(cam.position[i]!, 9));
  controls().target.toArray().forEach((v, i) => expect(v).toBeCloseTo(cam.target[i]!, 9));
  expect(camera().fov).toBe(cam.fov);
};
const frames = (n = 6) => {
  for (let i = 0; i < n; i++) act(() => void controls().update());
};

beforeEach(() => {
  mocks.camera = new PerspectiveCamera(50, 800 / 600, 0.05, 200);
  mocks.size = { width: 800, height: 600 };
  now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  reduceMotion(true);
  const stored = storedGroup();
  loadGroup({ ...stored.scene, items: [...stored.scene.items, chair('c0', 1, 1)] });
  useEditorStore.setState({ pendingCameraPose: null, inspect: null, cameraRequest: null, cameraRestore: null, sheet: null, cameraMode: 'ORBIT' });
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
  useEditorStore.setState({ inspect: null, cameraMode: 'ORBIT', pendingCameraPose: null, cameraRestore: null });
});

describe('restore: same mode', () => {
  it('lands exactly, consumes the request, stays put across frames, and a later mode switch still frames that mode', () => {
    mount();
    useCameras(NEAR);
    restore('near');
    expectAt(NEAR);
    expect(store().cameraRestore).toBeNull();
    frames();
    expectAt(NEAR);
    // The skip of the mode effect lived one commit only.
    act(() => store().setCameraMode('DOLLHOUSE'));
    expect(camera().position.distanceTo(new Vector3(...NEAR.position))).toBeGreaterThan(0.5);
  });

  it('the pose source answers the live pose while at rest and null during a flight', () => {
    reduceMotion(false);
    mount();
    useCameras(NEAR, FAR);
    const rest = readSavedCameraSource();
    expect(rest).toMatchObject({ mode: 'ORBIT', fov: 50, aspect: 800 / 600 });
    restore('far');
    expect(readSavedCameraSource()).toBeNull();
    land();
    expect(readSavedCameraSource()).toMatchObject({ mode: 'DOLLHOUSE' });
  });
});

describe('restore: instant (S1-04, the render view)', () => {
  it('lands on the pose at once without reduced motion, and the pose source reports it at rest', () => {
    reduceMotion(false);
    mount();
    useCameras(NEAR, FAR);
    act(() => void expect(store().restoreCamera('far', { instant: true }).ok).toBe(true));
    expect(store().cameraMode).toBe('DOLLHOUSE');
    expectAt(FAR);
    expect(controls().enabled).toBe(true);
    expect(store().cameraRestore).toBeNull();
    const pose = readSavedCameraSource()!;
    expect(pose.mode).toBe('DOLLHOUSE');
    pose.position.forEach((v, i) => expect(Math.abs(v - FAR.position[i]!)).toBeLessThan(1e-6));
    // The same mode, instant: no flight either.
    act(() => void expect(store().restoreCamera('far', { instant: true }).ok).toBe(true));
    act(() => store().setCameraMode('ORBIT'));
    land();
    act(() => void expect(store().restoreCamera('near', { instant: true }).ok).toBe(true));
    expectAt(NEAR);
    expect(readSavedCameraSource()).toMatchObject({ mode: 'ORBIT', fov: NEAR.fov });
  });
});

describe('restore: another mode', () => {
  it('flies straight to the pose (no reset frame first) and keeps a pose beyond the mode limits until the user moves', () => {
    reduceMotion(false);
    mount();
    useCameras(FAR);
    restore('far');
    expect(store().cameraMode).toBe('DOLLHOUSE');
    expect(controls().enabled).toBe(false); // flying
    land();
    expectAt(FAR);
    expect(controls().enabled).toBe(true);
    expect(controls().maxDistance).toBeGreaterThanOrEqual(40);
    frames();
    expectAt(FAR);
    // A user move (a change outside the rig's own writes) brings back the mode's limits.
    act(() => void controls().dispatchEvent({ type: 'change' }));
    expect(controls().maxDistance).toBeLessThan(40);
  });

  it('an ELEVATION camera switches the view and the wall, then lands on its pose and fov', () => {
    mount();
    useCameras(WALL);
    act(() => void useEditorStore.setState({ elevationWall: 2 }));
    restore('wall');
    expect(store()).toMatchObject({ cameraMode: 'ELEVATION', elevationWall: 0, cameraRestore: null });
    expectAt(WALL);
    frames();
    expectAt(WALL);
  });

  it('a request made from the plan (no rig mounted) is picked up when the rig mounts', () => {
    act(() => void useEditorStore.setState({ cameraMode: 'FLOOR_PLAN' }));
    useCameras(FAR);
    restore('far'); // nothing mounted yet
    expect(store().cameraRestore).not.toBeNull();
    mount();
    expectAt(FAR);
    expect(store().cameraRestore).toBeNull();
    frames();
    expectAt(FAR);
  });
});

describe('restore: during inspect', () => {
  it('ends the session without its fly-back: the view offset goes, the pose is the saved one, nothing is pending', () => {
    mount();
    useCameras(NEAR);
    act(() => void expect(requestInspect('c0')).toBe(true));
    expect(camera().view?.enabled).toBe(true);
    restore('near');
    expect(store().inspect).toBeNull();
    expect(store().pendingCameraPose).toBeNull();
    expect(camera().view?.enabled ?? false).toBe(false);
    expectAt(NEAR);
    land();
    frames();
    expectAt(NEAR);
    expect(controls().enablePan).toBe(true);
  });
  it('review 3: a restored pose beyond the mode limits is flown back to exactly after an inspect, and stays', () => {
    reduceMotion(false);
    const far = saved('far-orbit', 'ORBIT', at([2.5, 0.9, 2], 40, 60));
    mount();
    useCameras(far);
    restore('far-orbit');
    land();
    expectAt(far);
    act(() => void expect(requestInspect('c0')).toBe(true));
    land();
    act(() => void store().exitInspect());
    land();
    frames();
    expectAt(far);
  });

  it('a reset frame after a restore brings back the mode limits', () => {
    reduceMotion(false);
    const far = saved('far-orbit', 'ORBIT', at([2.5, 0.9, 2], 40, 60));
    mount();
    useCameras(far);
    restore('far-orbit');
    land();
    expect(controls().maxDistance).toBeGreaterThanOrEqual(40);
    act(() => void store().requestCamera('reset'));
    land();
    expect(controls().maxDistance).toBeLessThan(40);
  });
});

/** v1-7a: every camera without a vertical shift is the camera it was before the lens work (literals recorded on that code). */
const matricesOf = () => {
  camera().updateMatrixWorld(true);
  return { projection: camera().projectionMatrix.toArray(), world: camera().matrixWorld.toArray() };
};
const OLD_CAMERAS: Record<'frame' | 'near' | 'wall' | 'kitchen', { projection: number[]; world: number[] }> = {
  frame: {
    projection: [1.608380190382169, 0, 0, 0, 0, 2.1445069205095586, 0, 0, 0, 0, -1.000500125031258, -1, 0, 0, -0.1000250062515629, 0],
    world: [0.8395701571521512, -2.7755575615628914e-17, -0.5432512781572743, 0, -0.260671339079518, 0.8773583835847566, -0.4028557058501642, 0, 0.4766260632844191, 0.4798356664041796, 0.7366039159850114, 0, 7.455000000000001, 5.535000000000001, 9.885000000000002, 1],
  },
  near: {
    projection: [1.608380190382169, 0, 0, 0, 0, 2.1445069205095586, 0, 0, 0, 0, -1.000500125031258, -1, 0, 0, -0.1000250062515629, 0],
    world: [0.7660444431189779, -1.3877787807814457e-17, -0.6427876096865394, 0, -0.19863229516679126, 0.9510565162951535, -0.2367207513702569, 0, 0.611327344786169, 0.3090169943749474, 0.728551559399996, 0, 3.37548652576888, 1.2952882373436316, 3.139241008649991, 1],
  },
  wall: {
    projection: [1.8563151400622222, 0, 0, 0, 0, 2.475086853416296, 0, 0, 0, 0, -1.000500125031258, -1, 0, 0, -0.1000250062515629, 0],
    world: [-1, 0, -1.4802973661668753e-16, 0, -1.0956401461402941e-32, 1, 7.401486830834377e-17, 0, 1.4802973661668753e-16, 7.401486830834377e-17, -1, 0, 2.0000000000000004, 1.2000000000000002, -3, 1],
  },
  kitchen: {
    projection: [4.6409329254104295, 0, 0, 0, 0, 2.1445069205095586, 0, 0, 0, -0.45023696682464454, -1.000500125031258, -1, 0, 0, -0.1000250062515629, 0],
    world: [0.7660444431189779, -1.3877787807814457e-17, -0.6427876096865394, 0, -0.19863229516679126, 0.9510565162951535, -0.2367207513702569, 0, 0.611327344786169, 0.3090169943749474, 0.728551559399996, 0, 3.37548652576888, 1.2952882373436316, 3.139241008649991, 1],
  },
};
const expectMatrices = (key: keyof typeof OLD_CAMERAS) => {
  const got = matricesOf();
  got.projection.forEach((v, i) => expect(v).toBeCloseTo(OLD_CAMERAS[key].projection[i]!, 12));
  got.world.forEach((v, i) => expect(v).toBeCloseTo(OLD_CAMERAS[key].world[i]!, 12));
};

describe('v1-7a: an uncorrected camera is unchanged', () => {
  it('the default 3D frame', () => {
    mount();
    expectMatrices('frame');
  });
  it.each([['near', NEAR], ['wall', WALL]] as const)('the restored saved camera %s', (key, cam) => {
    mount();
    useCameras(cam);
    restore(cam.id);
    frames();
    expectMatrices(key);
  });
  it('the kitchen sheet offset of a phone', () => {
    mocks.size = { width: 390, height: 844 };
    mocks.camera = new PerspectiveCamera(50, 390 / 844, 0.05, 200);
    mount();
    useCameras(NEAR);
    restore('near');
    act(() => void useEditorStore.setState({ sheet: 'kitchen', kitchenSheetHeight: 400 }));
    frames();
    expectMatrices('kitchen');
  });
});
