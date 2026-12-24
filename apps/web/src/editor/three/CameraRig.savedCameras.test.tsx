// @vitest-environment jsdom
import { act, useImperativeHandle, useLayoutEffect, useMemo, useRef, type Ref } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Group, MathUtils, OrthographicCamera, PerspectiveCamera, Spherical, Vector3 } from 'three';
import { OrbitControls as RealOrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SceneEngine from '@keyif/scene-engine';
import { effectiveRoom, renderLighting } from '@keyif/scene-engine';
import { emptyScene, type PlacedItem, type RoomDocument, type SavedCamera } from '@keyif/scene-schema';
import { applyLens, useCameraLens, type LensChange } from '../cameraLens';
import { useEditorStore } from '../editor.store';
import { loadGroup, storedGroup } from '../modularStore.fixtures';
import { product } from '../recessTestKit';
import { readSavedCameraSource } from '../savedCameraSource';
import { buildRenderScene } from '../render/buildRenderScene';
import { poseMatches } from '../render/renderCamera';
import { CameraRig } from './CameraRig';
import { requestInspect } from './inspectEntry';
import { cameraFromSaved } from './lensMath';

/**
 * S1-01 §5/§7: the restore effect of the real CameraRig, its order against the inspect and mode effects, with real OrbitControls
 * limits (the harness of CameraRig.inspect.test.tsx: a mocked renderer, r3f-like prop diffing).
 */
const mocks = vi.hoisted(() => ({
  camera: null as unknown,
  frame: null as null | (() => void),
  size: { width: 800, height: 600 },
  effectiveRooms: 0,
}));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof SceneEngine>();
  const counted: typeof actual.effectiveRoom = (...args) => {
    mocks.effectiveRooms += 1;
    return actual.effectiveRoom(...args);
  };
  return { ...actual, effectiveRoom: counted };
});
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
    world: [0.8395701571521512, -2.7755575615628914e-17, -0.5432512781572743, 0, -0.260671339079518, 0.8773583835847566, -0.4028557058501642, 0, 0.4766260632844191, 0.4798356664041796, 0.7366039159850114, 0, 7.455000000000001, 5.535000000000001, 8.885000000000002, 1],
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
  // GENEL-09: a room of 6 x 4 m, which the usual frame shows whole; the near corner of the 6 x 6 m room was below the canvas.
  it('the default 3D frame of a room that fits', () => {
    const room = store().room!;
    useEditorStore.setState({ room: { ...room, floorPolygon: [[0, 0], [6, 0], [6, 4], [0, 4]], openings: [] } });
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

const level = (id: string, position: [number, number, number], target: [number, number], verticalShift: number, extra: Partial<SavedCamera> = {}) =>
  saved(id, 'ORBIT', { position, target: [target[0], position[1], target[1]] }, { verticalShift, ...extra });
/** Two corrected cameras inside the 6 x 6 x 3 m room, and one whose target is farther than ORBIT allows. */
const A = level('a', [4.5, 1.4, 5], [2, 1.5], 0.3);
const B = level('b', [1.2, 1.8, 4.6], [4, 1], -0.15, { fov: 62 });
const FAR_LEVEL = level('far-level', [5, 1.5, 5.5], [-20, -20], 0.25);
const instant = (id: string) => act(() => void expect(store().restoreCamera(id, { instant: true }).ok).toBe(true));
const lens = (change: LensChange) => {
  let result = '';
  act(() => void (result = applyLens(change)));
  return result;
};
const shiftOf = () => (camera().view?.enabled ? camera().view!.offsetY / camera().view!.fullHeight : 0);
/** A pointer drag as OrbitControls books it (rotate up and sideways, damped), then the frames it glides over. */
const drag = (up = 0.5, sideways = 0.3) => {
  const c = controls() as unknown as { _rotateUp(angle: number): void; _rotateLeft(angle: number): void };
  c._rotateUp(up);
  c._rotateLeft(sideways);
  frames(60);
};
const pan = (dx: number, dy: number) => {
  (controls() as unknown as { _panUp(d: number, m: unknown): void; _panLeft(d: number, m: unknown): void })._panLeft(dx, camera().matrix);
  (controls() as unknown as { _panUp(d: number, m: unknown): void })._panUp(dy, camera().matrix);
  frames(60);
};
/** The widest horizontal gap (NDC) between the floor and ceiling ends of the room's vertical edges in front of `cam`. */
const verticalGap = (cam: PerspectiveCamera) => {
  cam.updateMatrixWorld(true);
  const forward = cam.getWorldDirection(new Vector3());
  let gap = 0;
  let edges = 0;
  for (const [x, z] of [[0, 0], [6, 0], [6, 6], [0, 6], [2, 0], [2.9, 0], [0, 3], [6, 3.9]] as const) {
    if (new Vector3(x, 1.4, z).sub(cam.position).normalize().dot(forward) < 0.3) continue;
    edges += 1;
    gap = Math.max(gap, Math.abs(new Vector3(x, 0, z).project(cam).x - new Vector3(x, 3, z).project(cam).x));
  }
  expect(edges).toBeGreaterThan(1);
  return gap;
};
const expectLevel = (shift: number) => {
  expect(Math.abs(camera().position.y - controls().target.y)).toBeLessThan(1e-9);
  expect(shiftOf()).toBeCloseTo(shift, 9);
  expect(verticalGap(camera())).toBeLessThan(1e-9);
};
const expectLocked = () => {
  expect(controls().minPolarAngle).toBe(Math.PI / 2);
  expect(controls().maxPolarAngle).toBe(Math.PI / 2);
};
const setRoom = (patch: Partial<RoomDocument>) => act(() => void useEditorStore.setState({ room: { ...store().room!, ...patch } }));

describe('v1-7a: a corrected camera stays level (M1, M2)', () => {
  beforeEach(() => {
    mount();
    useCameras(A, B, NEAR, FAR_LEVEL);
  });

  it('restores exactly: pose, shift, straight verticals, and the same projection as the stored fields alone give', () => {
    restore('a');
    frames();
    expectAt(A);
    expectLevel(0.3);
    const rebuilt = cameraFromSaved({ ...A, aspect: 800 / 600 });
    matricesOf().projection.forEach((v, i) => expect(v).toBeCloseTo(rebuilt.projectionMatrix.elements[i]!, 12));
    matricesOf().world.forEach((v, i) => expect(v).toBeCloseTo(rebuilt.matrixWorld.elements[i]!, 12));
    expect(readSavedCameraSource()).toMatchObject({ mode: 'ORBIT', verticalShift: 0.3 });
    expect(poseMatches(readSavedCameraSource(), A)).toBe(true);
  });

  it('a vertical drag after an instant restore from one corrected camera to another', () => {
    instant('a');
    instant('b');
    expectAt(B);
    expectLocked();
    drag();
    expectLevel(-0.15);
    drag(-1, 0);
    expectLevel(-0.15);
    expect(camera().position.y).toBeCloseTo(1.8, 9);
  });

  it('a vertical drag after the same camera was restored twice (a render at another size)', () => {
    instant('a');
    instant('a');
    expectLocked();
    drag();
    expectLevel(0.3);
  });

  it('a vertical drag after each lens change', () => {
    act(() => void useEditorStore.setState({ sheet: 'cameraLens' }));
    instant('a');
    for (const change of [{ kind: 'shift', shift: 0.1 }, { kind: 'height', metres: 1.1 }, { kind: 'focal', mm: 35 }] as const) {
      expect(lens(change)).toBe('OK');
      expectLocked();
      const shift = shiftOf();
      drag(0.4, 0.1);
      expectLevel(shift);
    }
  });

  it('a vertical drag after an inspect session, flown and cut', () => {
    for (const reduced of [true, false]) {
      reduceMotion(reduced);
      instant('a');
      act(() => void expect(requestInspect('c0')).toBe(true));
      land();
      expect(shiftOf()).toBeCloseTo(camera().view!.offsetY / 600, 12);
      expect(store().inspect?.returnPose?.verticalShift).toBe(0.3);
      act(() => void store().exitInspect());
      land();
      frames();
      expectAt(A);
      drag();
      expectLevel(0.3);
    }
  });

  it('a user move that clears the widened restore limits keeps the lock', () => {
    instant('far-level');
    expectAt(FAR_LEVEL);
    expect(controls().maxDistance).toBeGreaterThan(30);
    drag();
    expect(controls().maxDistance).toBeLessThan(30);
    expectLocked();
    drag();
    expect(Math.abs(camera().position.y - controls().target.y)).toBeLessThan(1e-9);
    expect(shiftOf()).toBe(0.25);
  });

  it('a pan stopped at the ceiling stays level', () => {
    instant('a');
    pan(0.2, 4);
    frames();
    expect(controls().target.y).toBeLessThanOrEqual(3);
    expectLevel(0.3);
  });

  it('an uncorrected camera after a corrected one is free again and has no offset', () => {
    instant('a');
    instant('near');
    frames();
    expectAt(NEAR);
    expect(camera().view?.enabled ?? false).toBe(false);
    expect(controls().maxPolarAngle).toBeCloseTo(MathUtils.degToRad(88), 9);
    drag(0.3, 0);
    expect(camera().position.y - controls().target.y).toBeGreaterThan(0.1);
  });

  it('the camera Render gets has straight verticals and the same vertical framing at another aspect', () => {
    instant('a');
    const room = effectiveRoom(store().room!, store().scene!);
    const lighting = renderLighting({ room: { ...room, openings: [] }, scene: emptyScene('r'), fixtures: new Map() });
    const live = new Group();
    for (const aspect of [800 / 600, 16 / 9]) {
      const built = buildRenderScene(live, { camera: camera(), cameraMode: 'ORBIT', room, lighting, aspect });
      if (!built.ok) throw new Error(built.message);
      expect(verticalGap(built.camera)).toBeLessThan(1e-9);
      expect(built.camera.projectionMatrix.elements[5]).toBeCloseTo(camera().projectionMatrix.elements[5]!, 12);
      expect(built.camera.projectionMatrix.elements[9]).toBeCloseTo(camera().projectionMatrix.elements[9]!, 12);
      built.dispose();
    }
    // The control: the same eye tilted fails the same measure.
    instant('near');
    expect(verticalGap(camera())).toBeGreaterThan(0.01);
  });
});

describe('v1-7a: lens changes from the panel', () => {
  beforeEach(() => {
    act(() => void useEditorStore.setState({ sheet: 'cameraLens' }));
    mount();
    useCameras(A, B, NEAR);
  });
  const readout = () => {
    act(() => mocks.frame?.());
    return useCameraLens.getState().readout!;
  };

  it('publishes the live lens; focal length changes the field of view only', () => {
    instant('near');
    expect(readout()).toMatchObject({ focalMm: 29, shift: null, ready: true, outside: false, aboveCeiling: false });
    const eye = camera().position.clone();
    expect(lens({ kind: 'focal', mm: 24 })).toBe('OK');
    expect(useCameraLens.getState().readout?.focalMm).toBe(24); // at once, not a frame later: the slider shows it
    expect(readout().focalMm).toBe(24);
    expect(camera().position.distanceTo(eye)).toBe(0);
  });

  it('correction on keeps the aimed point in the middle and the eye in place; off gives the view back', () => {
    instant('near');
    const aim = controls().target.clone();
    expect(lens({ kind: 'correction', on: true })).toBe('OK');
    expectLevel(shiftOf());
    expect(shiftOf()).toBeGreaterThan(0.1);
    expect(Math.abs(aim.clone().project(camera()).y)).toBeLessThan(1e-9);
    camera().position.toArray().forEach((v, i) => expect(v).toBeCloseTo(NEAR.position[i]!, 9));
    expect(lens({ kind: 'correction', on: false })).toBe('OK');
    frames();
    controls().target.toArray().forEach((v, i) => expect(v).toBeCloseTo(aim.getComponent(i), 6));
    camera().position.toArray().forEach((v, i) => expect(v).toBeCloseTo(NEAR.position[i]!, 9));
    expect(controls().maxPolarAngle).toBeCloseTo(MathUtils.degToRad(88), 9);
    expect(camera().view?.enabled ?? false).toBe(false);
  });

  it('the switch flies and lands exactly; the panel is not ready while it does', () => {
    instant('near');
    reduceMotion(false);
    lens({ kind: 'correction', on: true });
    expect(lens({ kind: 'focal', mm: 30 })).toBe('UNAVAILABLE');
    expect(readout().ready).toBe(false);
    land();
    expect(readout()).toMatchObject({ ready: true });
    expectLevel(shiftOf());
    expect(readout().shift).toBeCloseTo(shiftOf(), 2);
    drag();
    expectLevel(shiftOf());
  });

  it('a view too steep to correct is refused and nothing changes', () => {
    const steep = saved('steep', 'ORBIT', at([3, 0.4, 3], 2.4, 14));
    useCameras(steep);
    instant('steep');
    expect(lens({ kind: 'correction', on: true })).toBe('TOO_STEEP');
    expectAt(steep);
  });

  it('N1: a shift that was clamped on the way to a long lens comes back whole', () => {
    instant('a');
    lens({ kind: 'shift', shift: 0.8 });
    const mm = readout().focalMm;
    for (const step of [mm + 10, mm + 20, mm + 30]) lens({ kind: 'focal', mm: step });
    expect(shiftOf()).toBe(1);
    lens({ kind: 'focal', mm });
    expect(shiftOf()).toBeCloseTo(0.8, 1);
  });

  it('reset: 50 degrees, correction off, the eye stays', () => {
    instant('b');
    expect(lens({ kind: 'reset' })).toBe('OK');
    expect(camera().fov).toBe(50);
    expect(camera().view?.enabled ?? false).toBe(false);
    camera().position.toArray().forEach((v, i) => expect(v).toBeCloseTo(B.position[i]!, 9));
    expect(controls().maxPolarAngle).toBeCloseTo(MathUtils.degToRad(88), 9);
  });

  it.each([
    ['low', NEAR, 0.4],
    ['steep', saved('s', 'ORBIT', at([3, 0.4, 3], 1.3, 30)), 2.6],
    ['close', saved('c', 'ORBIT', at([3, 1, 3], 1.25, 50)), 1.3],
  ] as const)('M4: no jump on the drag after a height change (%s)', (_name, cam, metres) => {
    useCameras(cam);
    instant(cam.id);
    expect(lens({ kind: 'height', metres })).toBe('OK');
    expect(camera().position.y).toBeCloseTo(metres, 9);
    expect(camera().position.distanceTo(controls().target)).toBeGreaterThanOrEqual(1.2);
    const before = camera().position.clone();
    const angle = controls().getPolarAngle();
    act(() => void controls().dispatchEvent({ type: 'change' })); // the user takes over: the mode's own limits apply
    frames();
    expect(camera().position.distanceTo(before)).toBeLessThan(1e-6);
    expect(Math.abs(controls().getPolarAngle() - angle)).toBeLessThan(1e-6);
  });

  it('a lens change on a restored camera beyond the mode limits keeps the eye, also when the user takes over', () => {
    const farTilted = saved('far-tilted', 'ORBIT', at([2.5, 0.9, 2], 40, 60));
    useCameras(FAR_LEVEL, farTilted);
    for (const cam of [FAR_LEVEL, farTilted]) {
      for (const change of [{ kind: 'focal', mm: 40 }, { kind: 'reset' }] as const) {
        instant(cam.id);
        lens(change);
        act(() => void controls().dispatchEvent({ type: 'change' }));
        frames();
        camera().position.toArray().forEach((v, i) => expect(v).toBeCloseTo(cam.position[i]!, 6));
      }
    }
  });

  it('M1: default view, correction on, eye height 1.40 m: the aimed point stays in the middle of the picture', () => {
    const aim = controls().target.clone();
    expect(lens({ kind: 'correction', on: true })).toBe('OK');
    expect(shiftOf()).toBeGreaterThan(0.5);
    expect(lens({ kind: 'height', metres: 1.4 })).toBe('OK');
    expect(camera().position.y).toBeCloseTo(1.4, 9);
    expectLevel(shiftOf());
    expect(Math.abs(aim.clone().project(camera()).y)).toBeLessThan(1e-9);
    expect(Math.abs(shiftOf())).toBeLessThan(0.2);
  });

  const heights = (...metres: number[]) => metres.forEach((m) => expect(lens({ kind: 'height', metres: m })).toBe('OK'));
  const poseNow = () => [...camera().position.toArray(), ...controls().target.toArray(), shiftOf()];
  const expectPose = (pose: number[]) => poseNow().forEach((v, i) => expect(v).toBeCloseTo(pose[i]!, 9));

  it.each([
    ['down and back', [1.2, 0.8, 0.3, 0.8, 1.6]],
    ['up and back', [2, 2.9, 2, 1.6]],
  ] as const)('M2: a run of height changes is reversible (%s), correction off and on', (_name, way) => {
    const tilted = saved('t', 'ORBIT', { position: [4.5, 1.9, 4.5], target: [2.6, 1, 2.6] });
    // Clamped on the way: 0.9 of a frame looking down at a near point.
    const near = level('n', [3, 1.6, 3], [3, 1.7], 0.9);
    const steep = saved('st', 'ORBIT', { position: [3.25, 1.9, 3], target: [3, 0.5, 3] });
    useCameras(tilted, near, steep);
    for (const cam of [tilted, near, steep]) {
      instant(cam.id);
      heights(1.6);
      const first = poseNow();
      heights(...way);
      frames();
      expectPose(first);
    }
  });

  it('M2: a move of the camera ends the run: the next height starts from the view it left', () => {
    instant('near');
    heights(1.6, 0.3);
    drag(0.2, 0.4);
    const target = controls().target.clone();
    heights(0.35);
    expect(controls().target.distanceTo(target)).toBeLessThan(0.1);
    // Another lens change, and a restore, end it too.
    lens({ kind: 'focal', mm: 40 });
    const fov = camera().fov;
    heights(1);
    expect(camera().fov).toBe(fov);
    instant('near');
    heights(1.2);
    const fresh = poseNow();
    instant('near');
    heights(1.2);
    expectPose(fresh);
  });

  it('M2: a restore ends a run of focal changes, also at the same lens and clamped shift', () => {
    const full = level('full', [4.5, 1.4, 5], [2, 1.5], 1, { fov: 30 });
    useCameras(A, full);
    instant('a');
    lens({ kind: 'shift', shift: 0.8 });
    const wide = readout().focalMm;
    lens({ kind: 'focal', mm: wide + 30 });
    expect(shiftOf()).toBe(1);
    const same = { ...full, fov: camera().fov };
    useCameras(same);
    instant('full');
    lens({ kind: 'focal', mm: wide });
    // From the restored camera's own full shift, not from the 0.8 the earlier run started with.
    expect(shiftOf()).toBeCloseTo(Math.tan(MathUtils.degToRad(same.fov) / 2) / Math.tan(MathUtils.degToRad(camera().fov) / 2), 6);
  });

  it('M5: the height is above the floor and under the ceiling at the eye', () => {
    instant('near'); // eye at x 3.4, z 3.1
    setRoom({
      raisedAreas: [{ id: 'podium', x: 1, z: 1, width: 4, depth: 4, elevation: 0.4 }] as unknown as RoomDocument['raisedAreas'],
      ceilingAreas: [{ id: 'drop', x: 1, z: 1, width: 4, depth: 4, elevation: 0.5 }] as unknown as RoomDocument['ceilingAreas'],
    });
    instant('near');
    lens({ kind: 'height', metres: 1 });
    expect(camera().position.y).toBeCloseTo(1.4, 9);
    expect(readout()).toMatchObject({ heightM: 1, minHeightM: 0.3, maxHeightM: 2 });
    lens({ kind: 'height', metres: 9 });
    expect(camera().position.y).toBeCloseTo(2.4, 9);
    lens({ kind: 'height', metres: 0 });
    expect(camera().position.y).toBeCloseTo(0.7, 9);
  });

  it('M5: the default 3D view is above the ceiling and outside; a height step only brings it under the ceiling', () => {
    expect(readout()).toMatchObject({ aboveCeiling: true, outside: true });
    lens({ kind: 'height', metres: 1.4 });
    expect(readout()).toMatchObject({ aboveCeiling: false, outside: true, heightM: 1.4 });
  });

  it('the readout is there when the panel opens and gone when it closes', () => {
    act(() => void useEditorStore.setState({ sheet: null }));
    expect(useCameraLens.getState().readout).toBeNull();
    act(() => void useEditorStore.setState({ sheet: 'cameraLens' }));
    expect(useCameraLens.getState().readout).not.toBeNull();
  });

  it('L7: the room is worked out for the lens only while the panel is open', () => {
    act(() => void useEditorStore.setState({ sheet: null }));
    const before = mocks.effectiveRooms;
    setRoom({ ceilingHeight: 2.8 });
    expect(mocks.effectiveRooms).toBe(before);
    act(() => void useEditorStore.setState({ sheet: 'cameraLens' }));
    expect(mocks.effectiveRooms).toBe(before + 1);
    instant('near');
    expect(readout().maxHeightM).toBeCloseTo(2.7, 9);
  });

  it('L3: the readout tells how far the view is tilted, in whole degrees', () => {
    instant('near'); // 72 degrees from the vertical
    expect(readout().tiltDeg).toBe(18);
    drag(0.2, 0);
    expect(readout().tiltDeg).toBeGreaterThan(25);
    lens({ kind: 'correction', on: true });
    expect(readout().tiltDeg).toBe(0);
  });

  it('works in the 3D view only', () => {
    act(() => store().setCameraMode('DOLLHOUSE'));
    expect(readout()).toBeNull();
    expect(lens({ kind: 'focal', mm: 24 })).toBe('UNAVAILABLE');
  });
});

describe('v1-7a: the shift shares the view offset (S5, S6)', () => {
  const phone = () => {
    mocks.size = { width: 390, height: 844 };
    mocks.camera = new PerspectiveCamera(50, 390 / 844, 0.05, 200);
  };
  const sheet = (open: boolean) => act(() => void useEditorStore.setState(open ? { sheet: 'kitchen', kitchenSheetHeight: 400 } : { sheet: null }));

  it('L1: the kitchen sheet opened from inspect on a phone gets its own offset, not none and not the inspect one', () => {
    phone();
    mount();
    useCameras(A, NEAR);
    for (const [cam, shift] of [[NEAR, 0], [A, 0.3]] as const) {
      restore(cam.id);
      act(() => void expect(requestInspect('c0')).toBe(true));
      sheet(true);
      land();
      expect(store().inspect).toBeNull();
      expectAt(cam);
      expect(camera().view).toMatchObject({ enabled: true, fullWidth: 390, fullHeight: 844, offsetX: 0 });
      expect(camera().view!.offsetY).toBeCloseTo(shift * 844 + 190, 9);
      sheet(false);
      expect(shiftOf()).toBeCloseTo(shift, 12);
    }
  });

  it('L2: an item that cannot be framed any more ends inspect and takes the view offset with it', () => {
    phone();
    mount();
    act(() => void expect(requestInspect('c0')).toBe(true));
    land();
    expect(camera().view?.enabled).toBe(true);
    // The product grew past what a camera can stand in front of: the re-fit fails.
    act(() => void useEditorStore.setState({ products: { ...store().products, chair: product('chair', { anchorType: 'FLOOR', width: 900 }) } }));
    expect(store().inspect).toBeNull();
    expect(camera().view?.enabled ?? false).toBe(false);
    mocks.size = { width: 390, height: 800 }; // a later resize composes the offset again
    useCameras(A);
    expect(camera().view?.enabled ?? false).toBe(false);
  });

  it('the phone kitchen sheet adds its offset; closing it leaves the shift', () => {
    phone();
    mount();
    useCameras(A);
    restore('a');
    sheet(true);
    expect(camera().view).toMatchObject({ enabled: true, fullWidth: 390, fullHeight: 844 });
    expect(camera().view!.offsetY).toBeCloseTo(0.3 * 844 + 190, 9);
    sheet(false);
    expectLevel(0.3);
  });

  it('TOP_DOWN with the phone kitchen sheet keeps the sheet offset and never gets the shift', () => {
    phone();
    mount();
    useCameras(A);
    restore('a');
    sheet(true);
    const perspective = camera();
    mocks.camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    act(() => store().setCameraMode('TOP_DOWN'));
    const ortho = mocks.camera as unknown as OrthographicCamera;
    expect(ortho.view).toMatchObject({ enabled: true, offsetY: 190 });
    expect(perspective.view?.enabled ?? false).toBe(false);
    sheet(false);
    expect(ortho.view?.enabled).toBe(false);
  });

  it('the walkthrough gets a clean camera (the rig unmounts)', () => {
    mount();
    useCameras(A);
    restore('a');
    act(() => root.render(null));
    expect(camera().view?.enabled ?? false).toBe(false);
  });

  it('a resize keeps the shift as a share of the height', () => {
    mount();
    useCameras(A);
    restore('a');
    mocks.size = { width: 1000, height: 500 };
    camera().aspect = 2;
    camera().updateProjectionMatrix();
    useCameras(A); // renders the rig with the new canvas size
    expect(camera().view).toMatchObject({ fullWidth: 1000, fullHeight: 500 });
    expectLevel(0.3);
  });

  it('the configurator round trip brings the corrected view back, still locked', () => {
    mount();
    useCameras(A);
    restore('a');
    act(() => void useEditorStore.setState({ modularSheet: {} as never }));
    expect(store().pendingCameraPose?.verticalShift).toBe(0.3);
    act(() => root.render(null));
    act(() => void useEditorStore.setState({ modularSheet: null }));
    mount();
    expectAt(A);
    drag();
    expectLevel(0.3);
  });

  it('a pending pose the mode effect flies to keeps the shift', () => {
    mount();
    act(() => store().setCameraMode('DOLLHOUSE'));
    act(() => void useEditorStore.setState({ pendingCameraPose: { position: A.position, target: A.target, fov: 50, verticalShift: 0.3 }, cameraMode: 'ORBIT' }));
    land();
    expectAt(A);
    drag();
    expectLevel(0.3);
  });

  it('a flight blends the shift and lands exactly; a zoom step on the way lands it first', () => {
    reduceMotion(false);
    mount();
    land();
    useCameras(A, NEAR);
    restore('a');
    act(() => mocks.frame?.());
    now += 300;
    act(() => mocks.frame?.());
    expect(shiftOf()).toBeGreaterThan(0.05);
    expect(shiftOf()).toBeLessThan(0.25);
    act(() => void store().requestCamera('zoomIn'));
    expectLevel(0.3);
    drag();
    expectLevel(0.3);
    restore('a');
    land();
    expectAt(A);
    drag();
    expectLevel(0.3);
  });

  it.each([
    ['reset', () => store().requestCamera('reset')],
    ['focus', () => store().requestCamera('focus')],
    ['another view', () => store().setCameraMode('DOLLHOUSE')],
  ] as const)('%s drops the lens', (_name, leave) => {
    mount();
    useCameras(A);
    restore('a');
    act(() => void leave());
    land();
    expect(camera().view?.enabled ?? false).toBe(false);
    expect(camera().fov).toBe(50);
    expect(controls().maxPolarAngle).not.toBeCloseTo(Math.PI / 2, 3);
    expect(readSavedCameraSource()?.verticalShift).toBeUndefined();
  });
});
