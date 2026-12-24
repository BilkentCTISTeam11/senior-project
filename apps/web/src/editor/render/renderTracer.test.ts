// @vitest-environment jsdom
import { BoxGeometry, DataTexture, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, type Texture } from 'three';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pairProbeMaterial } from '../bake/probeMaterials';
import type { GpuLike } from './gpuCapability';
import { type RenderDeps, type RenderHandle, startRender } from './renderSession';
import type { BakeAtlasTextures, BakeTracerApi } from './renderTracerTypes';

/**
 * What a render session or a light bake leaves behind, however it ends: nothing on the live editor's textures, materials and geometries, and no path tracer in
 * memory. There is no GPU here: the renderer is a stand-in around three's own texture manager (the part that registers the listeners), the path
 * tracer uploads what it is given.
 */
const gpu = vi.hoisted(() => ({
  onInit: null as (() => void) | null,
  onBuild: null as (() => void) | null,
  onSample: null as (() => void) | null,
  uploaded: [] as { texture: Texture; held: Set<unknown> }[],
  /** Kept on purpose: the libraries' own shared textures keep every renderer (and its device) for the life of the page. */
  kept: [] as unknown[],
  tracers: [] as WeakRef<object>[],
}));
setFlagsFromString('--expose_gc');
const collectGarbage = runInNewContext('gc') as () => void;

vi.mock('three/webgpu', async (original) => {
  // @ts-expect-error: three does not type its internal modules
  const { default: Textures } = (await import('three/src/renderers/common/Textures.js')) as { default: new (...args: unknown[]) => { updateTexture(t: Texture): void; dispose(): void } };
  const backend = {
    isWebGPUBackend: true,
    createTexture() {}, updateTexture() {}, createDefaultTexture() {}, generateMipmaps() {}, destroyTexture() {},
    copyTextureToBuffer: async (_t: unknown, _x: number, _y: number, width: number, height: number) => new Float32Array(Math.ceil((width * 16) / 256) * 64 * height),
  };
  class WebGPURenderer {
    backend = backend;
    textures = new Textures(this, backend, { createTexture() {}, destroyTexture() {} });
    onError: unknown;
    constructor() {
      gpu.kept.push(this);
    }
    setPixelRatio() {}
    setSize() {}
    setClearColor() {}
    async init() {
      gpu.onInit?.();
    }
    dispose() {
      this.textures.dispose();
    }
  }
  return { ...(await original<object>()), WebGPURenderer };
});
vi.mock('three/tsl', () => ({ texture: vi.fn() }));
vi.mock('three-mesh-bvh/webgpu', () => ({ rayStruct: {}, wgslTagFn: vi.fn() }));
vi.mock('oidn-webgpu', () => ({ initUNetFromURL: vi.fn() }));
vi.mock('three-gpu-pathtracer/webgpu', () => ({
  OIDNDenoiser: class {
    async denoise() {
      throw new Error('no denoiser here');
    }
    update() {
      throw new Error('no denoiser here');
    }
    reset() {}
    dispose() {}
  },
  WebGPUPathTracer: class {
    target = {};
    constructor(private readonly renderer: { textures: { updateTexture(t: Texture): void } }) {
      gpu.tracers.push(new WeakRef(this));
    }
    setScene(scene: Scene) {
      scene.traverse((object) => {
        for (const material of [(object as Mesh).material].flat()) {
          for (const value of Object.values(material ?? {})) {
            if (!(value as Texture | null)?.isTexture) continue;
            gpu.uploaded.push({ texture: value as Texture, held: listenersOf(value as Texture) });
            this.renderer.textures.updateTexture(value as Texture);
          }
        }
      });
      gpu.onBuild?.();
    }
    renderSample() {
      gpu.onSample?.();
    }
    async getSampleCountsAsync() {
      return { min: 500, avg: 500 };
    }
    setDenoiser() {}
    setCamera() {}
    updateCamera() {}
    updateMaterials() {}
    updateLights() {}
    updateEnvironment() {}
    reset() {}
    dispose() {}
  },
}));

/** Every listener added to `target` and not taken back. */
function listenersOf(target: Texture | MeshStandardMaterial | BoxGeometry) {
  const held = new Set<unknown>();
  const add = target.addEventListener.bind(target);
  const remove = target.removeEventListener.bind(target);
  target.addEventListener = ((type: 'dispose', listener: () => void) => (held.add(listener), add(type, listener))) as typeof target.addEventListener;
  target.removeEventListener = ((type: 'dispose', listener: () => void) => (held.delete(listener), remove(type, listener))) as typeof target.removeEventListener;
  return held;
}

let loseDevice: () => void;
const device = () => {
  let settle!: (info: { reason: string; message: string }) => void;
  const lost = new Promise<{ reason: string; message: string }>((resolve) => (settle = resolve));
  loseDevice = () => settle({ reason: 'unknown', message: 'gone' });
  const made = Object.assign(new EventTarget(), { limits: {}, features: new Set(), lost, destroy: () => settle({ reason: 'destroyed', message: '' }), queue: { onSubmittedWorkDone: async () => {}, submit() {} } });
  gpu.kept.push(made);
  return made;
};

let map: DataTexture;
let live: { material: MeshStandardMaterial; geometry: BoxGeometry };
let editorDispose: ReturnType<typeof vi.fn<() => void>>;
let held: Set<unknown>[];

// The first import of three's WebGPU build takes seconds on a busy machine.
beforeAll(() => import('./renderTracer'), 60_000);
beforeEach(() => {
  Object.assign(gpu, { onInit: null, onBuild: null, onSample: null, uploaded: [], kept: [], tracers: [] });
  const fake: GpuLike = { requestAdapter: async () => ({ features: new Set(), limits: {}, requestDevice: async () => device() }) as never };
  Object.defineProperty(navigator, 'gpu', { value: fake, configurable: true });
  map = new DataTexture(new Uint8Array(4), 1, 1);
  map.needsUpdate = true;
  live = { material: new MeshStandardMaterial({ map, roughnessMap: map }), geometry: new BoxGeometry() };
  editorDispose = vi.fn<() => void>();
  map.addEventListener('dispose', editorDispose);
  held = [listenersOf(map), listenersOf(live.material), listenersOf(live.geometry)];
});
afterEach(() => {
  Reflect.deleteProperty(navigator, 'gpu');
});

/** The editor's own state: same map in its material, not disposed, not marked for a new upload, still disposable. */
function expectEditorUntouched(version: number[]) {
  expect(held.map((listeners) => listeners.size)).toEqual([0, 0, 0]);
  for (const upload of gpu.uploaded) expect(upload.held.size).toBe(0);
  expect([live.material.map, live.material.roughnessMap]).toEqual([map, map]);
  expect([map.version, map.source.version]).toEqual(version);
  expect(editorDispose).not.toHaveBeenCalled();
  map.dispose();
  expect(editorDispose).toHaveBeenCalledTimes(1);
}
/** Compared as a boolean: a failed `expect(object)` would itself keep the object. */
const expectTracersFreed = () =>
  vi.waitFor(() => {
    collectGarbage();
    expect(gpu.tracers.every((tracer) => tracer.deref() === undefined)).toBe(true);
  }, 10_000);

describe('a render session and the live editor', () => {
  let resume: ReturnType<typeof vi.fn<() => void>>;
  beforeEach(() => {
    resume = vi.fn<() => void>();
  });

  /** The hand-over as `buildRenderScene` makes it: materials cloned, maps and geometry shared with the editor. */
  function start(): RenderHandle {
    const scene = new Scene();
    const material = live.material.clone();
    scene.add(new Mesh(live.geometry, material), new Mesh(live.geometry, [material, live.material.clone()]));
    const deps: RenderDeps = {
      loadTracer: () => import('./renderTracer'), frameLoop: { pause() {}, resume }, capability: async () => ({ ok: true }) as never, encodePng: async () => new Blob(),
      now: () => performance.now(), isHidden: () => false, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), yieldTick: async () => {},
    };
    return startRender({ scene, camera: new PerspectiveCamera(), width: 4, height: 4, timeCapSeconds: 0.7 }, deps);
  }

  const ends: Record<string, { expected: string; arrange?: (handle: () => RenderHandle) => void }> = {
    'is done': { expected: 'done' },
    'fails while building': { expected: 'failed', arrange: () => (gpu.onBuild = () => { throw new Error('no BVH'); }) },
    'is cancelled, as when the view closes while it runs': { expected: 'cancelled', arrange: (handle) => (gpu.onSample = () => void handle().cancel()) },
    'loses the GPU': { expected: 'failed', arrange: () => (gpu.onSample = () => loseDevice()) },
  };
  it.each(Object.entries(ends))('leaves no listener on the live objects when it %s', async (_name, { expected, arrange }) => {
    const version = [map.version, map.source.version];
    const handle: RenderHandle = (arrange?.(() => handle), start());
    expect(await handle.done).toMatchObject({ status: expected });
    expect(gpu.uploaded.length).toBeGreaterThan(0);
    expect(resume).toHaveBeenCalledTimes(1);
    expectEditorUntouched(version);
  });

  it('five sessions in a row leave none either; a map used twice is uploaded once, from the same image', async () => {
    for (let i = 0; i < 5; i++) expect(await start().done).toMatchObject({ status: 'done' });
    expect(held.map((listeners) => listeners.size)).toEqual([0, 0, 0]);
    const copies = new Set(gpu.uploaded.map((upload) => upload.texture));
    expect(copies.size).toBe(5);
    for (const copy of copies) expect([copy === map, copy.source === map.source, copy.version]).toEqual([false, true, map.version]);
  });

  it.each(Object.entries(ends))('frees the path tracer when it %s, also while the renderer and the device stay in memory', { timeout: 15_000 }, async (_name, { expected, arrange }) => {
    await (async () => {
      const handle: RenderHandle = (arrange?.(() => handle), start());
      expect(await handle.done).toMatchObject({ status: expected });
    })();
    gpu.onSample = null;
    expect(gpu.tracers).toHaveLength(1);
    expect(gpu.kept).toHaveLength(2);
    // A cancel holds the session until its own release timer ends.
    await expectTracersFreed();
  });
});

describe('a light bake and the live editor', () => {
  const atlas = (): BakeAtlasTextures => {
    const data = () => new Float32Array(2 * 2 * 4);
    return { width: 2, height: 2, posData: data(), normData: data(), oidnNormalData: data(), albedoData: data() };
  };
  /** The hand-over in bake mode: a matte receiver paired with the clone the probe sees, which has the live map, and glass, which keeps its map. */
  function handOver(): Scene {
    const scene = new Scene();
    const matte = new MeshStandardMaterial();
    pairProbeMaterial(matte, live.material.clone());
    scene.add(new Mesh(live.geometry, matte), new Mesh(live.geometry, [matte, live.material.clone()]));
    return scene;
  }
  /** Day atlas, day probe, night atlas and lights, as `runClientBake` drives it. */
  async function passes(tracer: BakeTracerApi) {
    tracer.build(handOver(), atlas());
    await tracer.sample();
    tracer.setView!(new PerspectiveCamera(), 2, 2);
    await tracer.sample();
    tracer.setAtlas(atlas());
    tracer.updateLights();
    await tracer.sample();
  }
  /** The message it ends with, not the error: an error that is kept holds the tracer through its stack. */
  async function bake(): Promise<string> {
    const { openBakeTracer } = await import('./renderTracer');
    const opened = await openBakeTracer({ width: 2, height: 2 });
    if (!opened.ok) return opened.reason;
    try {
      await passes(opened.tracer);
      return 'done';
    } catch (error) {
      return (error as Error).message;
    } finally {
      await opened.tracer.dispose();
    }
  }
  const failing = (nth: number) => () => {
    let builds = 0;
    gpu.onBuild = () => {
      if (++builds === nth) throw new Error('no BVH');
    };
  };
  const ends: Record<string, { expected: string; arrange?: () => void; tracers: number }> = {
    'is done': { expected: 'done', tracers: 2 },
    'fails while building': { expected: 'no BVH', arrange: failing(1), tracers: 1 },
    'fails in the probe': { expected: 'no BVH', arrange: failing(2), tracers: 2 },
    'loses the GPU': { expected: 'done', arrange: () => (gpu.onSample = () => loseDevice()), tracers: 2 },
  };
  it.each(Object.entries(ends))('leaves no listener on the live objects when it %s', async (_name, { expected, arrange }) => {
    const version = [map.version, map.source.version];
    arrange?.();
    expect(await bake()).toBe(expected);
    expect(gpu.uploaded.length).toBeGreaterThan(0);
    expectEditorUntouched(version);
  });

  it('gives the atlas and the probe one copy of a map, from the same image', async () => {
    expect(await bake()).toBe('done');
    const copies = [...new Set(gpu.uploaded.map((upload) => upload.texture))];
    expect(copies).toHaveLength(1);
    expect([copies[0] === map, copies[0]!.source === map.source, copies[0]!.version]).toEqual([false, true, map.version]);
  });

  it.each(Object.entries(ends))('frees its path tracers when it %s, also while the renderer and the device stay in memory', { timeout: 15_000 }, async (_name, { expected, arrange, tracers }) => {
    await (async () => {
      arrange?.();
      expect(await bake()).toBe(expected);
    })();
    Object.assign(gpu, { onBuild: null, onSample: null, uploaded: [] });
    expect(gpu.tracers).toHaveLength(tracers);
    expect(gpu.kept).toHaveLength(2);
    await expectTracersFreed();
  });
});

describe.each(['openTracer', 'openBakeTracer'] as const)('%s, when the renderer cannot start', (open) => {
  it('lets go of its handlers on the device and on the renderer, which the libraries may keep', async () => {
    gpu.onInit = () => {
      throw new Error('no renderer');
    };
    const opened = await (await import('./renderTracer'))[open]({ width: 2, height: 2 });
    expect(opened).toMatchObject({ ok: false, reason: 'DEVICE_FAILED', detail: 'no renderer' });
    const [device, renderer] = gpu.kept as [EventTarget, { onError: (info: object) => void }];
    // A handler that is still there reads the message of what it is given.
    const read = vi.fn(() => 'late');
    const late = () => Object.defineProperty({}, 'message', { get: read });
    device.dispatchEvent(Object.assign(new Event('uncapturederror'), { error: late() }));
    expect(read, 'device').not.toHaveBeenCalled();
    renderer.onError(late());
    expect(read, 'renderer').not.toHaveBeenCalled();
  });
});
