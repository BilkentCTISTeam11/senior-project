// @vitest-environment jsdom
import { _roots, act, advance, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { BoxGeometry, Mesh, MeshStandardMaterial, NeutralToneMapping, OrthographicCamera, PerspectiveCamera, Texture } from 'three';
import { useBakeStore } from '../bake/bake.store';
import { useEditorStore } from '../editor.store';
import { useRenderUi } from '../render/renderUi.store';
import {
  _resetScreenAoSession,
  closeScreenAoGate,
  isScreenAoTarget,
  screenAoProducerActive,
  screenAoSessionDisabled,
  screenAoSettings,
  screenAoUniforms,
} from './screenAo';

// S7-07e: the layer in a real R3F tree with a stubbed renderer and a stubbed AO pass (no WebGL in jsdom).

const passes: StubPass[] = [];
const tier = vi.hoisted(() => ({ value: 'desktop' as 'desktop' | 'touch' }));

vi.mock('../../lib/device', () => ({ deviceTier: () => tier.value, isTouchFirst: () => tier.value === 'touch' }));

interface StubPass {
  camera: unknown;
  width: number;
  height: number;
  radius: number;
  produced: number;
  disposed: boolean;
  fail: boolean;
  gtaoMap: Texture;
  aoDepth: Texture;
  targets: unknown[];
}

vi.mock('./screenAoPass', () => ({
  ScreenAoPass: class {
    camera: unknown;
    width = 1;
    height = 1;
    radius = 0;
    produced = 0;
    disposed = false;
    fail = false;
    gtaoMap = new Texture();
    aoDepth = new Texture();
    targets = [{}];
    constructor(_scene: unknown, camera: unknown) {
      this.camera = camera;
      passes.push(this as never);
    }
    resize(w: number, h: number) {
      this.width = w;
      this.height = h;
    }
    setRadius(r: number) {
      this.radius = r;
    }
    produce() {
      if (this.fail) throw new Error('boom');
      this.produced++;
    }
    dispose() {
      this.disposed = true;
    }
  },
}));

const { ScreenAoLayer } = await import('./ScreenAoLayer');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

const SIZE = { width: 400, height: 300, top: 0, left: 0 };

function stubRenderer(target: HTMLCanvasElement, halfFloat = true) {
  const calls: string[] = [];
  return {
    calls,
    gl: {
      domElement: target,
      toneMapping: NeutralToneMapping as THREE.ToneMapping,
      toneMappingExposure: 1,
      xr: { enabled: false, isPresenting: false, setAnimationLoop: () => {}, addEventListener: () => {}, removeEventListener: () => {} },
      shadowMap: { enabled: false, type: 0, needsUpdate: false },
      extensions: { has: (name: string) => halfFloat && name === 'EXT_color_buffer_float' },
      render: () => calls.push('render'),
      setRenderTarget: () => {},
      getSize: (v: THREE.Vector2) => v.set(400, 300),
      getDrawingBufferSize: (v: THREE.Vector2) => v.set(800, 600),
      getContext: () => ({ FRAMEBUFFER: 1, FRAMEBUFFER_COMPLETE: 2, checkFramebufferStatus: () => 2 }),
      setSize: () => {},
      setPixelRatio: () => {},
      getPixelRatio: () => 1,
      dispose: () => {},
    },
  };
}

let root: ReconcilerRoot<HTMLCanvasElement> | null = null;
let canvas: HTMLCanvasElement;
let renderer: ReturnType<typeof stubRenderer>;
let wall: Mesh;

const state = () => _roots.get(canvas)!.store.getState();
const frame = () => act(async () => advance(performance.now(), true));

async function mount(halfFloat = true) {
  renderer = stubRenderer(canvas, halfFloat);
  wall = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
  root = createRoot(canvas);
  await root.configure({
    gl: renderer.gl as never,
    camera: new PerspectiveCamera(50, 4 / 3, 0.05, 200),
    size: SIZE,
    frameloop: 'never',
    events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
  });
  await act(async () =>
    root!.render(
      <>
        <primitive object={wall} />
        <ScreenAoLayer />
      </>,
    ),
  );
}

beforeEach(() => {
  canvas = document.createElement('canvas');
  passes.length = 0;
  tier.value = 'desktop';
  _resetScreenAoSession();
  closeScreenAoGate();
  useRenderUi.setState({ liveLoopPaused: false });
  useBakeStore.setState({ lightmapApplied: false });
  useEditorStore.setState({ cameraMode: 'ORBIT' });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
});

describe('S7-07e ScreenAoLayer', () => {
  it('hooks materials in ORBIT with the gate closed and no AO pass', async () => {
    await mount();
    await frame();
    expect(isScreenAoTarget(wall.material as THREE.Material)).toBe(true);
    expect(passes).toHaveLength(0);
    expect(screenAoProducerActive()).toBe(false);
    expect(screenAoUniforms.screenAoIntensity.value).toBe(0);
  });

  it('in the walkthrough renders the AO first, opens the gate, and gives rendering back on leaving', async () => {
    await mount();
    await act(async () => useEditorStore.setState({ cameraMode: 'WALKTHROUGH' }));
    expect(passes).toHaveLength(1);
    expect(screenAoProducerActive()).toBe(true);
    await frame();
    const pass = passes[0]!;
    expect(pass.produced).toBeGreaterThan(0);
    expect([pass.width, pass.height]).toEqual([300, 225]);
    expect(pass.radius).toBe(screenAoSettings(false).radius);
    expect(screenAoUniforms.screenAoIntensity.value).toBe(screenAoSettings(false).intensity);
    expect(screenAoUniforms.screenAoBufferSize.value.toArray()).toEqual([800, 600]);
    expect(renderer.calls).toContain('render');

    await act(async () => useBakeStore.setState({ lightmapApplied: true }));
    await frame();
    expect(pass.radius).toBe(screenAoSettings(true).radius);
    expect(screenAoUniforms.screenAoIntensity.value).toBe(screenAoSettings(true).intensity);

    await act(async () => useEditorStore.setState({ cameraMode: 'ORBIT' }));
    expect(pass.disposed).toBe(true);
    expect(screenAoProducerActive()).toBe(false);
    expect(screenAoUniforms.screenAoIntensity.value).toBe(0);
  });

  it('stays off on touch devices', async () => {
    tier.value = 'touch';
    await mount();
    await act(async () => useEditorStore.setState({ cameraMode: 'WALKTHROUGH' }));
    expect(passes).toHaveLength(0);
    expect(isScreenAoTarget(wall.material as THREE.Material)).toBe(false);
  });

  it('stays off without half-float targets', async () => {
    await mount(false);
    await act(async () => useEditorStore.setState({ cameraMode: 'WALKTHROUGH' }));
    expect(passes).toHaveLength(0);
  });

  it('waits while the live loop is paused and stops on an orthographic camera', async () => {
    await mount();
    await act(async () => useRenderUi.setState({ liveLoopPaused: true }));
    await act(async () => useEditorStore.setState({ cameraMode: 'WALKTHROUGH' }));
    expect(passes).toHaveLength(0);
    await act(async () => useRenderUi.setState({ liveLoopPaused: false }));
    expect(passes).toHaveLength(1);
    await act(async () => state().set({ camera: new OrthographicCamera(-1, 1, 1, -1, 0.1, 100) }));
    expect(passes[0]!.disposed).toBe(true);
    expect(screenAoProducerActive()).toBe(false);
  });

  it('a producer failure switches AO off for the session and the scene still renders', async () => {
    await mount();
    await act(async () => useEditorStore.setState({ cameraMode: 'WALKTHROUGH' }));
    passes[0]!.fail = true;
    renderer.calls.length = 0;
    await frame();
    expect(screenAoSessionDisabled()).toBe(true);
    expect(renderer.calls).toContain('render');
    expect(screenAoProducerActive()).toBe(false);
    expect(screenAoUniforms.screenAoIntensity.value).toBe(0);
  });
});
