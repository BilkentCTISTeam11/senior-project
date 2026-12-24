// @vitest-environment jsdom
import { act, useImperativeHandle, type Ref } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OrthographicCamera, PerspectiveCamera, Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomDocument } from '@keyif/scene-schema';
import type { CameraMode } from '../editor.store';
import { useEditorStore } from '../editor.store';
import { CameraRig } from './CameraRig';
import { freeWindow } from './roomFit';

/** GENEL-09: "Görünümü sıfırla" shows the whole room on a phone, and changes nothing on a desktop where the room was visible. */
const mocks = vi.hoisted(() => ({ camera: null as unknown, controls: null as unknown, size: { width: 390, height: 844 }, props: {} as Record<string, unknown> }));
vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: mocks.camera, size: mocks.size }),
}));
vi.mock('@react-three/drei', () => ({
  OrbitControls: ({ ref, ...props }: { ref?: Ref<unknown> } & Record<string, unknown>) => {
    mocks.props = props;
    useImperativeHandle(ref, () => mocks.controls, []);
    return null;
  },
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Polygon = [number, number][];
const rect = (w: number, d: number): Polygon => [[0, 0], [w, 0], [w, d], [0, d]];
const makeRoom = (floorPolygon: Polygon, ceilingHeight = 2.7): RoomDocument => ({
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon, ceilingHeight, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
});
const ROOMS: [string, RoomDocument][] = [
  ['square', makeRoom(rect(4, 4))],
  ['long', makeRoom(rect(10, 2.5))],
  ['L-shaped', makeRoom([[0, 0], [6, 0], [6, 2.5], [2.5, 2.5], [2.5, 7], [0, 7]])],
  ['high', makeRoom(rect(3, 3), 6)],
];
const PHONES = [{ width: 360, height: 740 }, { width: 390, height: 844 }, { width: 430, height: 932 }];

let root: Root;
let host: HTMLDivElement;
/** Mounts the rig (its first frame lands at once, and is the reset pose) and presses reset. */
function reset(room: RoomDocument, mode: CameraMode, size: { width: number; height: number }, fov = 50) {
  mocks.size = size;
  mocks.camera = mode === 'TOP_DOWN' ? new OrthographicCamera() : new PerspectiveCamera(50, size.width / size.height, 0.05, 200);
  if (mode === 'TOP_DOWN') (mocks.camera as OrthographicCamera).up.set(0, 0, -1);
  act(() => root.render(<CameraRig room={room} mode={mode} />));
  (mocks.camera as PerspectiveCamera).fov = fov;
  act(() => useEditorStore.getState().requestCamera('reset'));
  const camera = mocks.camera as PerspectiveCamera;
  camera.updateProjectionMatrix();
  camera.lookAt((mocks.controls as { target: Vector3 }).target);
  camera.updateMatrixWorld();
  return camera;
}
const corners = (room: RoomDocument, camera: PerspectiveCamera, { width, height }: { width: number; height: number }) =>
  room.floorPolygon.flatMap(([x, z]) => [0, room.ceilingHeight].map((y) => {
    const q = new Vector3(x, y, z).project(camera);
    return { x: ((q.x + 1) / 2) * width, y: ((1 - q.y) / 2) * height };
  }));

beforeEach(() => {
  // Reduced motion: every frame is a cut, so the pose is there at once.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  mocks.controls = { target: new Vector3(), update: vi.fn(), enabled: true, enableDamping: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  useEditorStore.setState({ modularSheet: null, pendingCameraPose: null, cameraRequest: null, roomId: 'r1', cameraMode: 'ORBIT', sheet: null, sheetSnap: 'half', kitchenSheetHeight: 0 });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function expectInside(room: RoomDocument, camera: PerspectiveCamera, size: { width: number; height: number }, covered = 0) {
  const free = freeWindow(size.width, size.height, covered);
  for (const p of corners(room, camera, size)) {
    expect(p.x).toBeGreaterThanOrEqual(free.left * size.width - 0.5);
    expect(p.x).toBeLessThanOrEqual(free.right * size.width + 0.5);
    expect(p.y).toBeGreaterThanOrEqual(free.top * size.height - 0.5);
    expect(p.y).toBeLessThanOrEqual(free.bottom * size.height + 0.5);
  }
}

describe('reset on a phone shows the whole room in the free part', () => {
  for (const mode of ['ORBIT', 'DOLLHOUSE', 'TOP_3D', 'TOP_DOWN'] as const)
    for (const [name, room] of ROOMS)
      it.each(PHONES)(`${mode}, ${name} room, $width px`, (size) => {
        useEditorStore.setState({ cameraMode: mode });
        const camera = reset(room, mode, size);
        expectInside(room, camera, size);
        // The controls must let the camera stay that far away.
        if (mode !== 'TOP_DOWN')
          expect(mocks.props.maxDistance as number).toBeGreaterThan(camera.position.distanceTo((mocks.controls as { target: Vector3 }).target));
      });

  it('above an open sheet at its small height', () => {
    useEditorStore.setState({ sheet: 'catalog', sheetSnap: 'small' });
    const size = PHONES[1]!;
    expectInside(ROOMS[0]![1], reset(ROOMS[0]![1], 'ORBIT', size), size, 104 + 60);
  });

  it.each(['ORBIT', 'DOLLHOUSE'] as const)('%s: closing a half-height sheet after a reset does not pull the camera in', (mode) => {
    const room = makeRoom(rect(3, 3), 6);
    useEditorStore.setState({ cameraMode: mode, sheet: 'catalog', sheetSnap: 'half' });
    const camera = reset(room, mode, PHONES[1]!);
    const distance = () => camera.position.distanceTo((mocks.controls as { target: Vector3 }).target);
    const placed = distance();
    act(() => useEditorStore.setState({ sheet: null }));
    expect(distance()).toBeCloseTo(placed, 9);
    expect(mocks.props.maxDistance as number).toBeGreaterThanOrEqual(placed);
    // Another room starts from its own limit again.
    act(() => root.render(<CameraRig room={makeRoom(rect(3, 3), 2.4)} mode={mode} />));
    expect(mocks.props.maxDistance).toBeLessThan(placed);
  });

  it.each([
    ['reset first, then a sheet', null, 'catalog'],
    ['reset under a sheet, then closed', 'catalog', null],
  ] as const)('the 2D top view keeps its scale when the canvas changes a little (%s)', (_name, atReset, later) => {
    const room = makeRoom(rect(3, 5));
    const size = PHONES[1]!;
    useEditorStore.setState({ cameraMode: 'TOP_DOWN', sheet: atReset, sheetSnap: 'half' });
    const ortho = reset(room, 'TOP_DOWN', size) as unknown as OrthographicCamera;
    const placed = ortho.top;
    act(() => useEditorStore.setState({ sheet: later }));
    mocks.size = { ...size, height: size.height + 1 };
    act(() => root.render(<CameraRig room={room} mode="TOP_DOWN" />));
    expect(Math.abs(ortho.top / placed - 1)).toBeLessThan(0.01);
  });

  const turned = { width: 844, height: 390 };
  const asPerspective = (camera: unknown) => { const c = camera as PerspectiveCamera; c.updateMatrixWorld(); return c; };
  const resize = (room: RoomDocument, size: { width: number; height: number }) => {
    mocks.size = size;
    act(() => root.render(<CameraRig room={room} mode="TOP_DOWN" />));
  };
  it.each([
    ['no sheet', null, 'half'],
    ['a small sheet', 'catalog', 'small'],
    ['a half-height sheet', 'catalog', 'half'],
  ] as const)('the 2D top view keeps the whole room on a turned phone, and turning back gives the first picture (%s)', (_name, sheet, sheetSnap) => {
    for (const [w, d] of [[3, 5], [4, 5], [5.2, 4.1], [2.5, 10]] as const) {
      const room = makeRoom(rect(w, d));
      useEditorStore.setState({ cameraMode: 'TOP_DOWN', sheet, sheetSnap });
      const camera = reset(room, 'TOP_DOWN', PHONES[1]!);
      const first = corners(room, camera, PHONES[1]!);
      resize(room, turned);
      for (const p of corners(room, asPerspective(camera), turned)) {
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.x).toBeLessThanOrEqual(turned.width);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeLessThanOrEqual(turned.height);
      }
      resize(room, PHONES[1]!);
      corners(room, asPerspective(camera), PHONES[1]!).forEach((p, i) => {
        expect(p.x).toBeCloseTo(first[i]!.x, 6);
        expect(p.y).toBeCloseTo(first[i]!.y, 6);
      });
    }
  });
  it('a turned phone keeps what the user moved in the 2D top view', () => {
    const room = makeRoom(rect(3, 5));
    useEditorStore.setState({ cameraMode: 'TOP_DOWN' });
    const camera = reset(room, 'TOP_DOWN', PHONES[1]!);
    const { target } = mocks.controls as { target: Vector3 };
    camera.position.x += 0.5;
    target.x += 0.5;
    const x = target.x;
    resize(room, turned);
    resize(room, PHONES[1]!);
    expect(target.x).toBeCloseTo(x, 9);
    expect(camera.position.x).toBeCloseTo(x, 9);
  });

  it('ends on the default lens without correction, whatever lens was on (PRO-V1-7A D7)', () => {
    const size = PHONES[1]!;
    const camera = reset(ROOMS[0]![1], 'ORBIT', size, 73.7);
    expect(camera.fov).toBe(50);
    expectInside(ROOMS[0]![1], camera, size);
  });
});

describe('reset on a desktop', () => {
  it('keeps the exact pose of before when the room was fully visible', () => {
    const room = makeRoom(rect(5.2, 4.1));
    const { position } = reset(room, 'ORBIT', { width: 1280, height: 800 });
    const dist = 5.2 * 1.35;
    expect(position.toArray()).toEqual([2.6 + dist * 0.55, 2.7 * 0.9 + dist * 0.35, 2.05 + dist * 0.85]);
    expect((mocks.controls as { target: Vector3 }).target.toArray()).toEqual([2.6, 2.7 * 0.35, 2.05]);
    expect(mocks.props.maxDistance).toBeCloseTo(5.2 * 3, 9);
  });
  it('keeps the dollhouse and the 2D top view of before', () => {
    const room = makeRoom(rect(5.2, 4.1));
    useEditorStore.setState({ cameraMode: 'DOLLHOUSE' });
    const dist = 5.2 * 1.35;
    expect(reset(room, 'DOLLHOUSE', { width: 1280, height: 800 }).position.toArray()).toEqual([5.2 + dist * 0.6, 2.7 + dist * 0.55, 4.1 + dist * 0.6]);
    useEditorStore.setState({ cameraMode: 'TOP_DOWN' });
    const ortho = reset(room, 'TOP_DOWN', { width: 1280, height: 800 }) as unknown as OrthographicCamera;
    expect(ortho.top).toBeCloseTo(5.2 * 0.62, 9);
    expect(ortho.position.x).toBeCloseTo(2.6, 9);
  });
  it('a square room whose near corner was cut off is shown whole', () => {
    const size = { width: 1280, height: 800 };
    expectInside(ROOMS[0]![1], reset(ROOMS[0]![1], 'ORBIT', size), size);
  });
});
