// @vitest-environment jsdom
import { act, advance, createRoot, events, extend, type ReconcilerRoot, _roots } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { type DirectionalLight, PerspectiveCamera } from 'three';
import { useEditorStore } from '../editor.store';
import { hostItem, loadScene, product, room, sceneOf } from '../recessTestKit';
import { requestLampShadowRefresh } from './lampShadows';
import { Lights, SUN_SHADOW_REFRESH_FRAMES } from './Lights';

// CV3-02b review 3a: the sun's shadow map is drawn on demand. Asserted on `shadow.needsUpdate`, which the renderer
// clears after drawing the map (cleared by hand here, as the stub renderer draws nothing).
vi.mock('../../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
let canvas: HTMLCanvasElement;

function Scene() {
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const roomDoc = useEditorStore((s) => s.room);
  return scene && roomDoc ? <Lights room={roomDoc} scene={scene} products={products} tier="desktop" /> : null;
}

async function mount() {
  loadScene(sceneOf([hostItem('chair', 'chair')]), [product('chair', { anchorType: 'FLOOR', width: 0.5, depth: 0.5, height: 0.9 })], room);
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

const sun = () => {
  let found: DirectionalLight | undefined;
  _roots.get(canvas)!.store.getState().scene.traverse((o) => {
    if ((o as DirectionalLight).isDirectionalLight) found = o as DirectionalLight;
  });
  return found!;
};
/** Runs `n` frames; how many of them asked for the sun's map (each draw clears the flag, as the renderer does). */
async function frames(n: number): Promise<number> {
  let drawn = 0;
  for (let i = 0; i < n; i++) {
    await act(async () => advance(performance.now()));
    if (sun().shadow.needsUpdate) drawn++;
    sun().shadow.needsUpdate = false;
  }
  return drawn;
}

beforeEach(() => {
  canvas = document.createElement('canvas');
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  useEditorStore.setState({ dragging: false });
});

describe('sun shadow on demand (CV3-02b review 3a)', () => {
  it('drawn after mount, then not again while nothing changes (orbiting moves only the camera)', async () => {
    await mount();
    expect(sun().shadow.autoUpdate).toBe(true);
    expect(await frames(SUN_SHADOW_REFRESH_FRAMES)).toBe(SUN_SHADOW_REFRESH_FRAMES);
    expect(sun().shadow.autoUpdate).toBe(false);
    expect(await frames(10)).toBe(0);
  });

  it('a moved item, a room edit and a loaded model each redraw it for a few frames', async () => {
    await mount();
    await frames(SUN_SHADOW_REFRESH_FRAMES + 2);
    await act(async () => useEditorStore.getState().moveItem('chair', { x: 2, y: 0, z: 2 }, undefined, { snap: false }));
    expect(await frames(10)).toBe(SUN_SHADOW_REFRESH_FRAMES);
    await act(async () => useEditorStore.setState({ room: { ...useEditorStore.getState().room!, ceilingHeight: 2.8 } }));
    expect(await frames(10)).toBe(SUN_SHADOW_REFRESH_FRAMES);
    requestLampShadowRefresh();
    expect(await frames(10)).toBe(SUN_SHADOW_REFRESH_FRAMES);
  });

  it('is not redrawn for view-only store changes: an orbit, hover, zoom limits, the selection, a notice (phone round 2)', async () => {
    await mount();
    await frames(SUN_SHADOW_REFRESH_FRAMES + 2);
    await act(async () => useEditorStore.getState().setOrbiting(true));
    await act(async () => useEditorStore.getState().setHoveredItem('chair'));
    await act(async () => useEditorStore.getState().setZoomAtLimit({ in: true, out: false }));
    await act(async () => useEditorStore.getState().select('chair'));
    await act(async () => useEditorStore.setState((s) => ({ placementNotice: 'editor.run.locked', placementNoticeSeq: s.placementNoticeSeq + 1 })));
    await act(async () => useEditorStore.getState().setOrbiting(false));
    expect(await frames(10)).toBe(0);
    // A view-only change made together with a real one still redraws.
    await act(async () => useEditorStore.setState((s) => ({ orbiting: true, room: { ...s.room!, ceilingHeight: 2.7 } })));
    expect(await frames(10)).toBe(SUN_SHADOW_REFRESH_FRAMES);
  });

  it('redraws every frame while a drag is in progress, and settles after it', async () => {
    await mount();
    await frames(SUN_SHADOW_REFRESH_FRAMES + 2);
    await act(async () => useEditorStore.setState({ dragging: true }));
    expect(await frames(12)).toBe(12);
    await act(async () => useEditorStore.setState({ dragging: false }));
    expect(await frames(12)).toBe(SUN_SHADOW_REFRESH_FRAMES);
  });
});
