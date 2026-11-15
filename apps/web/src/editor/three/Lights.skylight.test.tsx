// @vitest-environment jsdom
import { act, createRoot, events, extend, type ReconcilerRoot, _roots } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { PerspectiveCamera, type RectAreaLight } from 'three';
import { SceneDocumentSchema, emptyScene } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { loadScene, room } from '../recessTestKit';
import { Lights } from './Lights';
import { useSkylightStatus } from './skylight/skylightStatus';

// LV-8g-2: the skylight's sky fill shares the window fill slots (touch 2, desktop 4) and faces down.
vi.mock('../../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
let canvas: HTMLCanvasElement;
let tier: 'touch' | 'desktop' = 'touch';

function Scene() {
  const scene = useEditorStore((s) => s.scene);
  const roomDoc = useEditorStore((s) => s.room);
  return scene && roomDoc ? <Lights room={roomDoc} scene={scene} products={{}} tier={tier as never} /> : null;
}
async function mount(sceneIn: ReturnType<typeof emptyScene>, roomIn = room) {
  loadScene(sceneIn, [], roomIn);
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
const fills = (): RectAreaLight[] => {
  const out: RectAreaLight[] = [];
  _roots.get(canvas)!.store.getState().scene.traverse((o) => {
    if ((o as RectAreaLight).isRectAreaLight && o.name === 'window-fill') out.push(o as RectAreaLight);
  });
  return out;
};
const sky = (id: string, over: object = {}) => ({ id, kind: 'CEILING_OPENING', x: 3, z: 3, width: 1.5, depth: 1, wellDepth: 0.2, host: 'ROOF', ...over });
const sceneWith = (list: unknown[]) => SceneDocumentSchema.parse({ ...emptyScene('r'), designZones: list });
const windowRoom = { ...room, openings: [{ id: 'w', type: 'WINDOW', wallIndex: 0, offset: 1, width: 1, height: 1, sillHeight: 0.9 }] } as typeof room;

beforeEach(() => {
  canvas = document.createElement('canvas');
  tier = 'touch';
  useSkylightStatus.setState({ cutFailed: false });
  useEditorStore.setState({ ceilingExposure: null });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

describe('skylight fill in the window slots', () => {
  it('a sealed room without a skylight mounts no fill light (unchanged)', async () => {
    await mount(emptyScene('r'));
    expect(fills()).toHaveLength(0);
  });
  it('a sealed room with a skylight mounts one bucket of 2 slots; the lit one faces down at the glass, the spare is parked at intensity 0', async () => {
    await mount(sceneWith([sky('s')]));
    const list = fills();
    expect(list).toHaveLength(2);
    const lit = list.filter((l) => l.intensity > 0);
    expect(lit).toHaveLength(1);
    expect(lit[0]!.position.y).toBeCloseTo(3 + 0.1 + 0.2 - 0.02, 6);
    // rotation -90 degrees about x: the light's -z (its emitting side) points down
    expect(lit[0]!.rotation.x).toBeCloseTo(-Math.PI / 2, 6);
    expect(lit[0]!.userData).toMatchObject({ openingId: 's' });
  });
  it('touch: one window plus one skylight light both (2 slots); a second skylight does not add a third light', async () => {
    await mount(sceneWith([sky('s'), sky('t', { x: 5, z: 5, width: 0.5, depth: 0.5 })]), windowRoom);
    const list = fills();
    expect(list).toHaveLength(2);
    expect(list.filter((l) => l.intensity > 0)).toHaveLength(2);
    expect(list.map((l) => l.userData.openingId).sort()).toEqual(['s', 'w'].sort());
  });
  it('desktop: the same room has 4 slots for 3 sources', async () => {
    tier = 'desktop';
    await mount(sceneWith([sky('s'), sky('t', { x: 5, z: 5, width: 0.5, depth: 0.5 })]), windowRoom);
    expect(fills()).toHaveLength(4);
    expect(fills().filter((l) => l.intensity > 0)).toHaveLength(3);
  });
  it('a COVERED ceiling (a room above) gets no sky fill; TOP, UNKNOWN and no hint do', async () => {
    await mount(sceneWith([sky('s')]));
    await act(async () => useEditorStore.setState({ ceilingExposure: 'COVERED' }));
    expect(fills().filter((l) => l.intensity > 0)).toHaveLength(0);
    await act(async () => useEditorStore.setState({ ceilingExposure: 'TOP' }));
    expect(fills().filter((l) => l.intensity > 0)).toHaveLength(1);
  });
  it('a skylight whose slab cut failed lights nothing', async () => {
    await mount(sceneWith([sky('s')]));
    expect(fills().filter((l) => l.intensity > 0)).toHaveLength(1);
    await act(async () => useSkylightStatus.setState({ cutFailed: true }));
    expect(fills().filter((l) => l.intensity > 0)).toHaveLength(0);
  });
});
