// @vitest-environment jsdom
import { BoxGeometry, DataTexture, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, type Texture } from 'three';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GpuLike } from './gpuCapability';
import { type RenderDeps, type RenderHandle, startRender } from './renderSession';

/**
 * What a render session leaves behind, however it ends: nothing on the live editor's textures, materials and geometries, and no path tracer in
 * memory. There is no GPU here: the renderer is a stand-in around three's own texture manager (the part that registers the listeners), the path
 * tracer uploads what it is given.
 */
const gpu = vi.hoisted(() => ({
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
    async init() {}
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

describe('a render session and the live editor', () => {
  let map: DataTexture;
  let live: { material: MeshStandardMaterial; geometry: BoxGeometry };
  let editorDispose: ReturnType<typeof vi.fn<() => void>>;
  let held: Set<unknown>[];
  let resume: ReturnType<typeof vi.fn<() => void>>;

  // The first import of three's WebGPU build takes seconds on a busy machine.
  beforeAll(() => import('./renderTracer'), 60_000);
  beforeEach(() => {
    Object.assign(gpu, { onBuild: null, onSample: null, uploaded: [], kept: [], tracers: [] });
    const fake: GpuLike = { requestAdapter: async () => ({ features: new Set(), limits: {}, requestDevice: async () => device() }) as never };
    Object.defineProperty(navigator, 'gpu', { value: fake, configurable: true });
    map = new DataTexture(new Uint8Array(4), 1, 1);
    map.needsUpdate = true;
    live = { material: new MeshStandardMaterial({ map, roughnessMap: map }), geometry: new BoxGeometry() };
    editorDispose = vi.fn<() => void>();
    map.addEventListener('dispose', editorDispose);
    held = [listenersOf(map), listenersOf(live.material), listenersOf(live.geometry)];
    resume = vi.fn<() => void>();
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'gpu');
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
    expect(held.map((listeners) => listeners.size)).toEqual([0, 0, 0]);
    for (const upload of gpu.uploaded) expect(upload.held.size).toBe(0);
    expect(resume).toHaveBeenCalledTimes(1);
    // The editor's own state: same map in its material, not disposed, not marked for a new upload, still disposable.
    expect([live.material.map, live.material.roughnessMap]).toEqual([map, map]);
    expect([map.version, map.source.version]).toEqual(version);
    expect(editorDispose).not.toHaveBeenCalled();
    map.dispose();
    expect(editorDispose).toHaveBeenCalledTimes(1);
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
    // Compared as a boolean: a failed `expect(object)` would itself keep the object. A cancel holds the session until its own release timer ends.
    await vi.waitFor(() => {
      collectGarbage();
      expect(gpu.tracers[0]!.deref() === undefined).toBe(true);
    }, 10_000);
  });
});
