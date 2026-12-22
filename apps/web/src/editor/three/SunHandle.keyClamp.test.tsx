// @vitest-environment jsdom
import { act, createRoot, events, extend, type ReconcilerRoot, _roots } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { type Group, PerspectiveCamera, Vector3 } from 'three';
import { emptyScene } from '@keyif/scene-schema';
import { roomBounds, sunAngles } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import { loadScene, room } from '../recessTestKit';
import { SunHandle } from './SunHandle';
import { KEY_ELEVATION_MAX, KEY_ELEVATION_MIN } from './displayRig';

// S1-03a review: the sun handle is drawn where the display key comes from (elevation clamped to 40…60°), while the stored exterior
// keeps the real angles for the render and the bake.
vi.mock('../../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
let canvas: HTMLCanvasElement;

function Scene() {
  const scene = useEditorStore((s) => s.scene);
  const roomDoc = useEditorStore((s) => s.room);
  return scene && roomDoc ? <SunHandle room={roomDoc} scene={scene} /> : null;
}
const sceneWith = (elevation: number) =>
  ({ ...emptyScene('r'), lighting: { preset: 'DAYLIGHT', exterior: { azimuth: 120, elevation, intensity: 1, mode: 'SUN' } } }) as never;
async function mount(elevation: number) {
  loadScene(sceneWith(elevation), [], room);
  root = createRoot(canvas);
  await root.configure({
    gl: {
      domElement: canvas,
      xr: { enabled: false, isPresenting: false, setAnimationLoop: () => {}, addEventListener: () => {}, removeEventListener: () => {} },
      shadowMap: { enabled: true, type: 0, needsUpdate: false },
      render: () => {},
      setSize: () => {},
      setPixelRatio: () => {},
      getPixelRatio: () => 1,
      dispose: () => {},
    } as never,
    camera: new PerspectiveCamera(),
    size: { width: 100, height: 100, top: 0, left: 0 },
    frameloop: 'never',
    events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
  });
  await act(async () => root!.render(<Scene />));
}
/** The handle's angles as seen from the room centre (the group the handle mesh sits in). */
const handleAngles = () => {
  const helper = _roots.get(canvas)!.store.getState().scene.children[0] as Group;
  const handle = helper.children[0]!;
  const b = roomBounds(room);
  const v = handle.position.clone().sub(new Vector3(b.cx, b.height / 2, b.cz));
  return sunAngles([v.x, v.y, v.z]);
};

beforeEach(() => {
  canvas = document.createElement('canvas');
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

describe('sun handle at the display key direction', () => {
  it.each([
    [10, KEY_ELEVATION_MIN],
    [50, 50],
    [85, KEY_ELEVATION_MAX],
  ])('stored elevation %d° is drawn at %d°, same azimuth; the stored value is unchanged', async (stored, drawn) => {
    await mount(stored);
    const angles = handleAngles();
    expect(angles.azimuth).toBeCloseTo(120, 4);
    expect(angles.elevation).toBeCloseTo(drawn, 4);
    expect(useEditorStore.getState().scene!.lighting.exterior!.elevation).toBe(stored);
  });
});
