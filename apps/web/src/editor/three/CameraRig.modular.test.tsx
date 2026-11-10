// @vitest-environment jsdom
import { act, useImperativeHandle, type Ref } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PerspectiveCamera, Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { CameraRig } from './CameraRig';

/** MOD-3 §3.4: the camera pose is saved when the configurator sheet opens (the Viewport is unmounted) and restored when it mounts again. */
const mocks = vi.hoisted(() => ({ camera: null as unknown, controls: null as unknown }));
vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: mocks.camera, size: { width: 800, height: 600 } }),
}));
vi.mock('@react-three/drei', () => ({
  OrbitControls: ({ ref }: { ref?: Ref<unknown> }) => {
    useImperativeHandle(ref, () => mocks.controls, []);
    return null;
  },
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
let root: Root;
let host: HTMLDivElement;
const mount = () => act(() => root.render(<CameraRig room={room} mode="ORBIT" />));
const pose = () => {
  const camera = mocks.camera as PerspectiveCamera;
  const controls = mocks.controls as { target: Vector3 };
  return { position: camera.position.toArray(), target: controls.target.toArray() };
};

beforeEach(() => {
  mocks.camera = new PerspectiveCamera();
  mocks.controls = { target: new Vector3(), update: vi.fn(), enabled: true, enableDamping: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  useEditorStore.setState({ modularSheet: null, pendingCameraPose: null, cameraRequest: null });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('camera pose across the configurator sheet', () => {
  it('saves the live pose the moment the sheet opens and puts it back when the rig mounts again', () => {
    mount();
    // The user orbited somewhere.
    (mocks.camera as PerspectiveCamera).position.set(3, 2, -4);
    (mocks.controls as { target: Vector3 }).target.set(1, 0.5, 1);
    const orbited = pose();
    act(() => void useEditorStore.setState({ modularSheet: { mode: 'new', systemSlug: 'bagley' } }));
    expect(useEditorStore.getState().pendingCameraPose).toEqual({ ...orbited, fov: 50 });
    // The Viewport goes; a new rig starts from the default frame unless a pose is waiting.
    act(() => root.unmount());
    root = createRoot(host);
    (mocks.camera as PerspectiveCamera).position.set(0, 0, 0);
    (mocks.controls as { target: Vector3 }).target.set(0, 0, 0);
    act(() => void useEditorStore.setState({ modularSheet: null }));
    mount();
    expect(pose()).toEqual(orbited);
    expect(useEditorStore.getState().pendingCameraPose).toBeNull();
  });

  it('never saves the walkthrough eye pose: the orbit camera is framed afresh after the sheet', () => {
    useEditorStore.setState({ cameraMode: 'WALKTHROUGH' });
    mount();
    (mocks.camera as PerspectiveCamera).position.set(0.5, 1.6, 0.5);
    act(() => void useEditorStore.setState({ cameraMode: 'ORBIT', modularSheet: { mode: 'new', systemSlug: 'bagley' } }));
    expect(useEditorStore.getState().pendingCameraPose).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    act(() => void useEditorStore.setState({ modularSheet: null }));
    mount();
    expect(pose().position).not.toEqual([0.5, 1.6, 0.5]);
  });

  it('frames the room as usual when there is no saved pose', () => {
    (mocks.camera as PerspectiveCamera).position.set(0, 0, 0);
    mount();
    expect(pose().position).not.toEqual([0, 0, 0]);
  });
});
