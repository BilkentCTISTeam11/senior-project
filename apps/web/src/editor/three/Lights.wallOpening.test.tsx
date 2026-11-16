// @vitest-environment jsdom
import { act, createRoot, events, extend, type ReconcilerRoot, _roots } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { PerspectiveCamera, type RectAreaLight } from 'three';
import { SceneDocumentSchema, emptyScene } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { loadScene, room } from '../recessTestKit';
import { Lights } from './Lights';

// LV-8f-4: a designed wall opening (a `dz:` entry of the effective room) lights the live view like a scanned window: the same fill, the same slots.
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
const zone = (id: string, over: object = {}) => ({ id, kind: 'WALL_OPENING', wallId: 'w0', type: 'WINDOW', along: 3, width: 1.2, height: 1.2, sillHeight: 0.9, ...over });
const sceneWith = (list: unknown[]) => SceneDocumentSchema.parse({ ...emptyScene('r'), designZones: list });
const walled = { ...room, walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }] } as typeof room;

beforeEach(() => {
  canvas = document.createElement('canvas');
  tier = 'touch';
  useEditorStore.setState({ ceilingExposure: null });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

describe('designed wall opening in the live window fills', () => {
  it('a sealed room without a designed opening mounts no fill light (unchanged)', async () => {
    await mount(emptyScene('r'), walled);
    expect(fills()).toHaveLength(0);
  });
  it('a layer WITHOUT a wall opening (a floor zone) changes nothing: still no fill light', async () => {
    await mount(sceneWith([{ id: 'f', kind: 'FLOOR_ZONE', polygon: [[1, 1], [2, 1], [2, 2], [1, 2]], finish: { key: 'floor/oak-light' } }]), walled);
    expect(fills()).toHaveLength(0);
  });
  it('a designed window gets a lit fill of its own id, facing into the room like a scanned window', async () => {
    await mount(sceneWith([zone('wo')]), walled);
    const lit = fills().filter((l) => l.intensity > 0);
    expect(lit).toHaveLength(1);
    expect(lit[0]!.userData).toMatchObject({ openingId: 'dz:wo' });
    expect(lit[0]!.position.y).toBeCloseTo(0.9 + 0.6, 6);
  });
  it('a designed balcony door that is not glazed lets no daylight in (a closed door), a GLAZED one does', async () => {
    await mount(sceneWith([zone('wo', { type: 'DOOR', sillHeight: 0, height: 2.1 })]), walled);
    expect(fills().filter((l) => l.intensity > 0)).toHaveLength(0);
    await act(async () => root?.unmount());
    root = undefined;
    canvas = document.createElement('canvas');
    await mount({ ...sceneWith([zone('wo', { type: 'DOOR', sillHeight: 0, height: 2.1 })]), openings: [{ openingId: 'dz:wo', style: 'GLAZED' }] }, walled);
    expect(fills().filter((l) => l.intensity > 0).map((l) => l.userData.openingId)).toEqual(['dz:wo']);
  });
});
