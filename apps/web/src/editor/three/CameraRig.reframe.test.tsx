// @vitest-environment jsdom
import { act, useImperativeHandle, type Ref } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PerspectiveCamera, Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import type { CameraMode } from '../editor.store';
import { useEditorStore } from '../editor.store';
import { CameraRig } from './CameraRig';

/** CV2-19 B: a server round-trip (`setRoom` with an equal document) must not re-frame the camera. */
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

const makeRoom = (over: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], ...over,
});
const SENTINEL: [number, number, number] = [123, 45, 67];
let root: Root;
let host: HTMLDivElement;
const render = (room: RoomDocument, mode: CameraMode = 'ORBIT') => act(() => root.render(<CameraRig room={room} mode={mode} />));
// The first frame lands instantly; every later one starts a flight, which disables the controls until it lands.
const park = () => {
  (mocks.camera as PerspectiveCamera).position.set(...SENTINEL);
  (mocks.controls as { enabled: boolean }).enabled = true;
};
const reframed = () => (mocks.controls as { enabled: boolean }).enabled === false;

beforeEach(() => {
  mocks.camera = new PerspectiveCamera();
  mocks.controls = { target: new Vector3(), update: vi.fn(), enabled: true, enableDamping: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  useEditorStore.setState({ modularSheet: null, modularCameraPose: null, cameraRequest: null, roomId: 'r1', cameraMode: 'ORBIT' });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  render(makeRoom());
  park();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('camera reset only on a real change of the room shape', () => {
  it('a deep-equal document with a new polygon array does not re-frame', () => {
    render(makeRoom({ floorPolygon: rectangularRoomPolygon(4, 3).map((p) => [...p] as [number, number]) }));
    expect(reframed()).toBe(false);
  });
  it('a polygon change re-frames', () => {
    render(makeRoom({ floorPolygon: rectangularRoomPolygon(6, 3) }));
    expect(reframed()).toBe(true);
  });
  it('a ceiling change re-frames', () => {
    render(makeRoom({ ceilingHeight: 3.2 }));
    expect(reframed()).toBe(true);
  });
  it('a mode change still re-frames', () => {
    render(makeRoom(), 'DOLLHOUSE');
    expect(reframed()).toBe(true);
  });
  it('opening or closing the lighting sheet keeps the camera: no flight', () => {
    act(() => void useEditorStore.setState({ sheet: 'lighting' }));
    expect(reframed()).toBe(false);
    act(() => void useEditorStore.setState({ sheet: null }));
    expect(reframed()).toBe(false);
  });
  it('an elevation wall change still re-frames', () => {
    render(makeRoom(), 'ELEVATION');
    park();
    act(() => void useEditorStore.setState({ elevationWall: 1 }));
    expect(reframed()).toBe(true);
  });
  it('a different room id with the same polygon re-frames', () => {
    act(() => void useEditorStore.setState({ roomId: 'r2' }));
    expect(reframed()).toBe(true);
  });
});
