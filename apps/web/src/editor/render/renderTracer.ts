/**
 * LV-8i-1c: THE lazy tracer chunk. The only module that imports 'three/webgpu', 'three-gpu-pathtracer' or 'oidn-webgpu' (a test greps the
 * import statements of this folder to keep it so); it is reached only through a dynamic import in `renderDefaults.ts`, so none of
 * it can land in the editor's entry chunk. It implements `TracerApi` (`renderTracerTypes.ts`), which is all the session sees.
 *
 * Runtime network: none by design. The tracer's WebGPU path has no fetch, worker or wasm; the denoiser weights are a bundled asset (`?url`,
 * same origin, Apache-2.0, see THIRD_PARTY.md).
 *
 * Moved from the 8i-1a spike (`dev/render-spike/tracerChunk.ts`): the device-with-limits request, the WebGPU-backend check, the sample loop,
 * the float readback and the OIDN set-up. New here: denoised readback (the denoiser's rgba16float texture through a small compute copy),
 * denoise failures surfaced as rejections (not unhandled ones), cancel/timeout, fault events, and isolation of the live geometries.
 */
import {
  type BufferGeometry,
  type Camera,
  DataTexture,
  FloatType,
  type Material,
  type Mesh,
  NearestFilter,
  NoColorSpace,
  NoToneMapping,
  type Object3D,
  PerspectiveCamera,
  RGBAFormat,
  type Scene,
  type Texture,
  WebGPURenderer,
} from 'three/webgpu';
import { texture as tslTexture } from 'three/tsl';
import * as bvhWebGpu from 'three-mesh-bvh/webgpu';
const { rayStruct, wgslTagFn } = bvhWebGpu as unknown as {
  rayStruct: unknown;
  wgslTagFn: (strings: TemplateStringsArray, ...values: unknown[]) => unknown;
};
import { acceleratedRaycast } from 'three-mesh-bvh';
import { OIDNDenoiser, WebGPUPathTracer } from 'three-gpu-pathtracer/webgpu';
import { initUNetFromURL } from 'oidn-webgpu';
import weightsUrl from './weights/rt_hdr_alb_nrm.tza?url';
import { limitRows, requestRenderDevice, type GpuDeviceLike } from './gpuCapability';
import { selectProbeMaterials } from '../bake/probeMaterials';
import { castKeySamples, type MeshRaycast } from './renderKeySamples';
import {
  bakeDenoiseFault,
  type BakeAtlasTextures,
  type BakeTracerApi,
  type OpenBakeTracerResult,
  type OpenTracerResult,
  type SampleCounts,
  type TracerApi,
  type TracerFault,
} from './renderTracerTypes';

/** Pixels the tracer processes per `renderSample` call (the spike's value: ~0.5 sample per pixel per call at 1280 x 720, no GPU watchdog trouble). */
export const FRAME_BUDGET_PIXELS = 500_000;
/** `renderSample` calls per `sample()`: a short GPU job each, so the page stays responsive and a cancel lands quickly. */
const PASSES_PER_BATCH = 2;
const POLL_MS = 40;
/**
 * Upper bound (nits) on the contribution of one indirectly lit path segment: it keeps fireflies out of the accumulation AND out of the
 * denoiser's input, so the denoised final is clamped too. A bias by design (the library says clamping darkens), chosen well above anything
 * a lit interior produces in normal bounces; direct light (lamps, the window emitters) is not clamped.
 */
export const INDIRECT_CLAMP_NITS = 2000;

export const DENOISER_WEIGHTS_URL = weightsUrl;

/** What the WebGPU renderer's backend exposes (three's typings do not list it). */
interface RendererWithBackend {
  backend: {
    isWebGPUBackend?: boolean;
    device: RawDevice;
    copyTextureToBuffer(texture: unknown, x: number, y: number, width: number, height: number, faceIndex: number): Promise<Float32Array>;
  };
}

/** The few raw WebGPU calls the denoised readback needs. */
interface RawBuffer {
  mapAsync(mode: number): Promise<void>;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}
interface RawDevice {
  createShaderModule(descriptor: { code: string }): unknown;
  createComputePipeline(descriptor: { layout: 'auto'; compute: { module: unknown; entryPoint: string } }): { getBindGroupLayout(index: number): unknown };
  createBuffer(descriptor: { size: number; usage: number }): RawBuffer;
  createBindGroup(descriptor: { layout: unknown; entries: { binding: number; resource: unknown }[] }): unknown;
  createCommandEncoder(): {
    beginComputePass(): { setPipeline(p: unknown): void; setBindGroup(i: number, g: unknown): void; dispatchWorkgroups(x: number, y: number): void; end(): void };
    copyBufferToBuffer(src: unknown, so: number, dst: unknown, d: number, size: number): void;
    finish(): unknown;
  };
  queue: { submit(commands: unknown[]): void; onSubmittedWorkDone(): Promise<void> };
}
const GPU_BUFFER_USAGE = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, STORAGE: 128 } as const;
const GPU_MAP_READ = 1;

const READBACK_WGSL = /* wgsl */ `
@group(0) @binding(0) var src : texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> dst : array<vec4f>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid : vec3u) {
  let dims = textureDimensions(src);
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }
  dst[gid.y * dims.x + gid.x] = textureLoad(src, vec2i(gid.xy), 0);
}
`;

/** A sampleable GPU texture (any float format) into a tight RGBA32F array, rows top down. */
async function readTextureToFloats(device: RawDevice, texture: unknown, width: number, height: number): Promise<Float32Array> {
  const bytes = width * height * 16;
  const module = device.createShaderModule({ code: READBACK_WGSL });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
  const storage = device.createBuffer({ size: bytes, usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_SRC });
  const staging = device.createBuffer({ size: bytes, usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST });
  try {
    const view = (texture as { createView(): unknown }).createView();
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: view },
        { binding: 1, resource: { buffer: storage } },
      ],
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
    pass.end();
    encoder.copyBufferToBuffer(storage, 0, staging, 0, bytes);
    device.queue.submit([encoder.finish()]);
    await staging.mapAsync(GPU_MAP_READ);
    const out = new Float32Array(staging.getMappedRange().slice(0));
    staging.unmap();
    return out;
  } finally {
    storage.destroy();
    staging.destroy();
  }
}

/**
 * The tracer's float output (rows top down, the GPU copy pads each row to 256 bytes) as a tight Float32Array.
 * Same as the spike's `readBlock` for the whole picture.
 */
async function readTracerTarget(renderer: RendererWithBackend, device: GpuDeviceLike, target: unknown, width: number, height: number): Promise<Float32Array> {
  await device.queue.onSubmittedWorkDone();
  const padded = await renderer.backend.copyTextureToBuffer(target, 0, 0, width, height, 0);
  const rowFloats = width * 4;
  const strideFloats = Math.ceil((rowFloats * 4) / 256) * 64;
  const out = new Float32Array(width * height * 4);
  for (let row = 0; row < height; row++) out.set(padded.subarray(row * strideFloats, row * strideFloats + rowFloats), row * rowFloats);
  return out;
}

/**
 * The tracer builds BVHs onto the geometries (three-mesh-bvh reorders an index in place) and adds normal / tangent attributes to the ones that
 * lack them. The hand-over shares geometries with the live editor scene, so every mesh gets its own copy first; the copies go with the tracer.
 */
function isolateGeometries(scene: Object3D): BufferGeometry[] {
  const copies = new Map<BufferGeometry, BufferGeometry>();
  scene.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    let copy = copies.get(mesh.geometry);
    if (!copy) {
      copy = mesh.geometry.clone();
      copies.set(mesh.geometry, copy);
    }
    mesh.geometry = copy;
  });
  return [...copies.values()];
}

function materialsOf(scene: Object3D): Set<Material> {
  const materials = new Set<Material>();
  scene.traverse((object) => {
    const mesh = object as Mesh;
    if (mesh.isMesh) for (const material of [mesh.material].flat()) materials.add(material);
  });
  return materials;
}

/**
 * A renderer puts a `dispose` listener on every texture it uploads, and three's `Renderer.dispose()` does not take it back. The hand-over's
 * materials are clones, but their maps are the live editor's. The tracer therefore gets its own texture objects, which it can dispose; the
 * image data stays shared. `clone()` marks the shared source as changed, and that is put back here; the path tracer's own atlas clones the copies
 * once more each time it is built, so the source's counter still goes up, as it always did. The live textures' own version stays as it is.
 */
function isolateTextures(materials: Iterable<Material>): Texture[] {
  const copies = new Map<Texture, Texture>();
  const isolated = (texture: Texture): Texture => {
    let copy = copies.get(texture);
    if (!copy) {
      const { version } = texture.source;
      copy = texture.clone();
      texture.source.version = version;
      copy.version = texture.version;
      copies.set(texture, copy);
    }
    return copy;
  };
  for (const material of materials) {
    const slots = material as unknown as Record<string, unknown>;
    for (const [slot, value] of Object.entries(slots)) {
      if ((value as Texture | null)?.isTexture) slots[slot] = isolated(value as Texture);
    }
  }
  return [...copies.values()];
}

const abortError = (): Error => Object.assign(new Error('aborted'), { name: 'AbortError' });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Out here on purpose: a function written inside `openTracer` would hold everything that one holds. */
const ignoreError = () => {};

export async function openTracer(options: { width: number; height: number }): Promise<OpenTracerResult> {
  const requested = await requestRenderDevice();
  if (!requested.ok) return { ok: false, reason: requested.reason, ...(requested.detail ? { detail: requested.detail } : {}) };
  const { adapter, device, requested: requestedLimits } = requested.value;
  const { width, height } = options;

  const faultListeners: ((fault: TracerFault) => void)[] = [];
  const faults: TracerFault[] = [];
  const raise = (fault: TracerFault) => {
    faults.push(fault);
    for (const listener of faultListeners) listener(fault);
  };
  let disposed = false;
  const listening = new AbortController();
  device.addEventListener('uncapturederror', (event) => raise({ kind: 'GPU_ERROR', message: event.error?.message ?? 'unknown GPU error' }), { signal: listening.signal });
  void device.lost.then((info) => {
    if (!disposed && info.reason !== 'destroyed') raise({ kind: 'DEVICE_LOST', message: `${info.reason ?? 'lost'}: ${info.message ?? ''}`.trim() });
  });

  // The WebGPU canvas stays out of the page: the picture shown to the user is drawn from the float readback.
  const canvas = document.createElement('canvas');
  let renderer: WebGPURenderer | null = null;
  let pathTracer: WebGPUPathTracer;
  let raw: RendererWithBackend;
  const releaseDevice = () => {
    disposed = true;
    listening.abort();
    if (renderer) renderer.onError = ignoreError;
    try {
      renderer?.dispose();
    } catch {
      /* a half-built renderer releases what it can */
    }
    try {
      device.destroy();
    } catch {
      /* already gone */
    }
  };
  try {
    renderer = new WebGPURenderer({ canvas, device, antialias: false, alpha: false } as ConstructorParameters<typeof WebGPURenderer>[0]);
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    renderer.setClearColor(0x000000, 1);
    renderer.toneMapping = NoToneMapping;
    // three's typings say the handler gets a string; the WebGPU backend actually passes an info object, so accept both.
    renderer.onError = ((info: unknown) => {
      raise({ kind: 'GPU_ERROR', message: `renderer: ${typeof info === 'string' ? info : ((info as { message?: string } | null)?.message ?? 'error')}` });
    }) as (errorMessage: string) => void;
    raw = renderer as unknown as RendererWithBackend;
    await renderer.init();
    // WebGPURenderer falls back to WebGL2 silently when WebGPU is unusable; the tracer needs the real backend.
    if (!raw.backend.isWebGPUBackend) {
      releaseDevice();
      return { ok: false, reason: 'BACKEND_FALLBACK', detail: 'WebGPURenderer fell back to the WebGL2 backend' };
    }
    pathTracer = new WebGPUPathTracer(renderer);
  } catch (error) {
    releaseDevice();
    return { ok: false, reason: 'DEVICE_FAILED', detail: error instanceof Error ? error.message : String(error) };
  }
  const gpuRenderer = renderer;
  // Still-image settings: no low-resolution preview, no fade, size follows the renderer. Indirect fireflies are clamped (see the constant);
  // direct light is not.
  pathTracer.dynamicLowRes = false;
  pathTracer.renderDelay = 0;
  pathTracer.fadeDuration = 0;
  pathTracer.minSamples = 0;
  pathTracer.clampIndirect = INDIRECT_CLAMP_NITS;
  pathTracer.clampDirect = 0;
  pathTracer.frameBudget = FRAME_BUDGET_PIXELS;

  let geometries: BufferGeometry[] = [];
  let textures: Texture[] = [];
  let builtScene: Scene | null = null;
  let builtCamera: PerspectiveCamera | null = null;
  let denoiser: OIDNDenoiser | null = null;

  const tracer: TracerApi = {
    limits: limitRows(adapter, requestedLimits, device),
    build(scene: Scene, camera: PerspectiveCamera) {
      builtScene = scene;
      builtCamera = camera;
      geometries = isolateGeometries(scene);
      textures = isolateTextures(materialsOf(scene));
      scene.updateMatrixWorld(true);
      pathTracer.setScene(scene, camera as Camera);
    },
    keySamples(grid) {
      if (!builtScene || !builtCamera) throw new Error('keySamples before build');
      // S7-07c (architect S1): first hits on the per-geometry MeshBVH `setScene` just built (`geometry.boundsTree`), called per
      // mesh; no prototype is patched, and a mesh without a tree falls back to three's own raycast inside `acceleratedRaycast`.
      // Instanced and skinned meshes never reach it: `castKeySamples` casts them with three's own raycast (review: the BVH
      // raycast ignores instance matrices).
      const raycast: MeshRaycast = (mesh, raycaster, out) => acceleratedRaycast.call(mesh, raycaster, out);
      return castKeySamples(builtScene, builtCamera, grid, { raycast });
    },
    async sample() {
      for (let i = 0; i < PASSES_PER_BATCH; i++) pathTracer.renderSample();
      await device.queue.onSubmittedWorkDone();
      await sleep(0);
    },
    async counts(): Promise<SampleCounts> {
      const counts = await pathTracer.getSampleCountsAsync();
      return { min: counts.min, avg: counts.avg };
    },
    async readHdr() {
      const target = pathTracer.target;
      if (!target) throw new Error('the tracer has no output target yet');
      return readTracerTarget(raw, device, target, width, height);
    },
    async denoise({ signal, timeoutMs }) {
      const target = pathTracer.target;
      if (!target) throw new Error('no tracer target to denoise');
      if (signal.aborted) throw abortError();
      if (!denoiser) {
        denoiser = new OIDNDenoiser({ initUNetFromURL, auxWeightsUrl: weightsUrl, useAuxiliaryBuffers: true });
      } else {
        denoiser.reset();
      }
      const instance = denoiser;
      pathTracer.setDenoiser(instance);
      // `update()` does not await `denoise()`, so a weights or init failure would be an unhandled rejection: take the promise from the call.
      const original = instance.denoise.bind(instance);
      let started: Promise<void> | null = null;
      instance.denoise = (...args: Parameters<typeof original>) => (started = original(...args));
      const onAbort = () => instance.reset();
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        // The denoiser rasterizes albedo + normal guides with the WebGPU renderer, which cannot set up a RectAreaLight there (its LTC tables are
        // not initialised: a console error per window) and needs no light for those buffers. The tracer has already captured the lights, so
        // they are lifted out of the scene for that one synchronous pass and put back right after.
        const lifted: { light: Object3D; parent: Object3D }[] = [];
        builtScene?.traverse((object) => {
          if ((object as Object3D & { isLight?: boolean }).isLight && object.parent) lifted.push({ light: object, parent: object.parent });
        });
        for (const { light, parent } of lifted) parent.remove(light);
        try {
          instance.update(target);
        } finally {
          for (const { light, parent } of lifted) parent.add(light);
        }
        if (started) await started;
        const t0 = performance.now();
        while (!instance.complete) {
          if (signal.aborted) throw abortError();
          if (faults.length > 0) throw new Error(faults[0]!.message);
          if (performance.now() - t0 > timeoutMs) throw new Error(`denoise did not complete within ${Math.round(timeoutMs / 1000)} s`);
          await sleep(POLL_MS);
        }
        await device.queue.onSubmittedWorkDone();
        const texture = (instance.texture as { sourceTexture?: unknown } | null)?.sourceTexture;
        if (!texture) throw new Error('the denoiser produced no texture');
        return await readTextureToFloats(raw.backend.device, texture, width, height);
      } finally {
        signal.removeEventListener('abort', onAbort);
        pathTracer.setDenoiser(null);
      }
    },
    onFault(listener) {
      faultListeners.push(listener);
      for (const fault of faults) listener(fault);
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      const safely = (work: () => void) => {
        try {
          work();
        } catch {
          /* a broken device releases what it can */
        }
      };
      // The denoiser's own dispose chains `.then(unet => unet.dispose())` on each network promise; one whose weights failed to load is a rejected
      // promise there, which would surface as an unhandled rejection after the (already reported) denoise failure. Swallow it at the source.
      safely(() => {
        const unets = (denoiser as unknown as { _unets?: Record<string, Promise<{ dispose(): void }> | null> } | null)?._unets;
        if (!unets) return;
        for (const key of Object.keys(unets)) {
          const pending = unets[key];
          if (pending) unets[key] = pending.catch(() => ({ dispose() {} }));
        }
      });
      safely(() => denoiser?.dispose());
      safely(() => pathTracer.dispose());
      // Before the renderer: it forgets its textures when it is disposed, and then no longer takes its listeners back.
      for (const texture of textures) safely(() => texture.dispose());
      safely(() => gpuRenderer.dispose());
      // The libraries' own shared textures (e.g. the blue noise) keep a listener of every renderer, and so the renderer and its device, for as
      // long as the page lives. Those two must not lead back here: this closure holds the path tracer with its geometry tree and ray buffers.
      gpuRenderer.onError = ignoreError;
      listening.abort();
      for (const geometry of geometries) {
        safely(() => {
          (geometry as BufferGeometry & { boundsTree?: unknown }).boundsTree = undefined;
          geometry.dispose();
        });
      }
      textures = [];
      geometries = [];
      builtScene = null;
      canvas.remove();
      safely(() => device.destroy()); // the device is ours (handed to the renderer), so three does not own it
    },
  };
  return { ok: true, tracer };
}

function makeNearestFloatTex(data: Float32Array, width: number, height: number): DataTexture {
  const tex = new DataTexture(data, width, height, RGBAFormat, FloatType);
  tex.colorSpace = NoColorSpace;
  tex.minFilter = NearestFilter;
  tex.magFilter = NearestFilter;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * S7-03 (Işık-3, B-1): Custom camera implementing `getCameraRayFn()` (same extension point as `ArrayCameraShim.js`)
 * to trace primary rays directly from UV2 atlas texels (`posTex`, `normTex`) into the path tracer BVH.
 */
class BakeAtlasCamera extends PerspectiveCamera {
  posTex: DataTexture;
  normTex: DataTexture;

  constructor(posTex: DataTexture, normTex: DataTexture) {
    super(60, 1, 0.01, 100);
    this.posTex = posTex;
    this.normTex = normTex;
  }

  getCameraRayFn() {
    const posNode = tslTexture(this.posTex);
    const normNode = tslTexture(this.normTex);
    const fn = wgslTagFn/* wgsl */ `
      fn getCameraRay( uv: vec2f, resolution: vec2f, ray: ptr<function, ${rayStruct}> ) -> bool {
        // LogicKernel writes indexUV.y bottom-up into outputTarget row (height - 1 - indexUV.y).
        // Flip Y here so outputTarget row y matches atlasRasterizer's flipY=false row y (and OIDN guides).
        let raw = vec2i( floor( clamp( uv, vec2f( 0.0 ), vec2f( 0.999999 ) ) * resolution ) );
        let coord = vec2i( raw.x, i32( resolution.y ) - 1 - raw.y );
        let pos = textureLoad( ${posNode}, coord, 0 );
        if ( pos.w < 0.5 ) {
          return false;
        }
        let nrm = textureLoad( ${normNode}, coord, 0 );
        let n = normalize( nrm.xyz );
        (*ray).origin = pos.xyz + n * 0.003;
        (*ray).direction = -n;
        return true;
      }
    `;
    return {
      fn,
      update: () => {
        posNode.value = this.posTex;
        normNode.value = this.normTex;
        return false;
      },
    };
  }
}

/**
 * S7-03 (Işık-3): Opens the WebGPU lightmap baker inside the single lazy `renderTracer.ts` chunk.
 * Reuses one BVH across Day/Night passes and calls `OIDNDenoiser.denoise(target, oidnAlbedoTex, oidnNormalTex)` directly (B-1).
 */
export async function openBakeTracer(options: { width: number; height: number }): Promise<OpenBakeTracerResult> {
  const requested = await requestRenderDevice();
  if (!requested.ok) return { ok: false, reason: requested.reason, ...(requested.detail ? { detail: requested.detail } : {}) };
  const { adapter, device, requested: requestedLimits } = requested.value;
  let curWidth = options.width;
  let curHeight = options.height;

  const faultListeners: ((fault: TracerFault) => void)[] = [];
  const faults: TracerFault[] = [];
  const raise = (fault: TracerFault) => {
    faults.push(fault);
    for (const listener of faultListeners) listener(fault);
  };
  let disposed = false;
  const listening = new AbortController();
  device.addEventListener('uncapturederror', (event) => raise({ kind: 'GPU_ERROR', message: event.error?.message ?? 'unknown GPU error' }), { signal: listening.signal });
  void device.lost.then((info) => {
    if (!disposed && info.reason !== 'destroyed') raise({ kind: 'DEVICE_LOST', message: `${info.reason ?? 'lost'}: ${info.message ?? ''}`.trim() });
  });

  const canvas = document.createElement('canvas');
  let renderer: WebGPURenderer | null = null;
  let pathTracer: WebGPUPathTracer;
  let raw: RendererWithBackend;
  const releaseDevice = () => {
    disposed = true;
    listening.abort();
    if (renderer) renderer.onError = ignoreError;
    try { renderer?.dispose(); } catch { /* ignore */ }
    try { device.destroy(); } catch { /* ignore */ }
  };

  try {
    renderer = new WebGPURenderer({ canvas, device, antialias: false, alpha: false } as ConstructorParameters<typeof WebGPURenderer>[0]);
    renderer.setPixelRatio(1);
    renderer.setSize(curWidth, curHeight, false);
    renderer.setClearColor(0x000000, 1);
    renderer.toneMapping = NoToneMapping;
    renderer.onError = ((info: unknown) => {
      raise({ kind: 'GPU_ERROR', message: `renderer: ${typeof info === 'string' ? info : ((info as { message?: string } | null)?.message ?? 'error')}` });
    }) as (errorMessage: string) => void;
    raw = renderer as unknown as RendererWithBackend;
    await renderer.init();
    if (!raw.backend.isWebGPUBackend) {
      releaseDevice();
      return { ok: false, reason: 'BACKEND_FALLBACK', detail: 'WebGPURenderer fell back to WebGL2' };
    }
    pathTracer = new WebGPUPathTracer(renderer);
  } catch (error) {
    releaseDevice();
    return { ok: false, reason: 'DEVICE_FAILED', detail: error instanceof Error ? error.message : String(error) };
  }

  const gpuRenderer = renderer;
  const configure = (tracer: WebGPUPathTracer) => {
    tracer.dynamicLowRes = false;
    tracer.renderDelay = 0;
    tracer.fadeDuration = 0;
    tracer.minSamples = 0;
    tracer.clampIndirect = INDIRECT_CLAMP_NITS;
    tracer.clampDirect = 0;
    tracer.frameBudget = FRAME_BUDGET_PIXELS;
  };
  configure(pathTracer);

  let geometries: BufferGeometry[] = [];
  let textures: Texture[] = [];
  let builtScene: Scene | null = null;
  let denoiser: OIDNDenoiser | null = null;
  let atlasCamera: BakeAtlasCamera | null = null;
  // S7-07b (§8 B3): 'view' while `setView` drives the tracer (probe faces); `setAtlas` goes back to 'atlas'.
  let mode: 'atlas' | 'view' = 'atlas';
  let viewCamera: PerspectiveCamera | null = null;
  let posTex: DataTexture | null = null;
  let normTex: DataTexture | null = null;
  let oidnAlbedoTex: DataTexture | null = null;
  let oidnNormalTex: DataTexture | null = null;

  const disposeAtlasTextures = () => {
    posTex?.dispose();
    normTex?.dispose();
    oidnAlbedoTex?.dispose();
    oidnNormalTex?.dispose();
    posTex = null;
    normTex = null;
    oidnAlbedoTex = null;
    oidnNormalTex = null;
  };

  const loadAtlasTextures = (atlas: BakeAtlasTextures) => {
    disposeAtlasTextures();
    curWidth = atlas.width;
    curHeight = atlas.height;
    gpuRenderer.setSize(curWidth, curHeight, false);
    posTex = makeNearestFloatTex(atlas.posData, atlas.width, atlas.height);
    normTex = makeNearestFloatTex(atlas.normData, atlas.width, atlas.height);
    oidnAlbedoTex = makeNearestFloatTex(atlas.albedoData, atlas.width, atlas.height);
    oidnNormalTex = makeNearestFloatTex(atlas.oidnNormalData, atlas.width, atlas.height);
    if (!atlasCamera) {
      atlasCamera = new BakeAtlasCamera(posTex, normTex);
    } else {
      atlasCamera.posTex = posTex;
      atlasCamera.normTex = normTex;
    }
  };

  // three-gpu-pathtracer 0.0.27 captures a uniformArray length when it compiles an atlas. Growing an
  // established IES or surface texture table needs a fresh kernel. Keep the device, renderer and UV guides.
  let iesCapacity = 0;
  const iesCount = (scene: Scene) => {
    const maps = new Set<DataTexture>();
    scene.traverseVisible((o) => {
      const map = (o as Object3D & { iesMap?: DataTexture }).iesMap;
      if (map) maps.add(map);
    });
    return maps.size;
  };
  const rebuild = (scene: Scene, camera: Camera) => {
    // A rejected first probe face must leave the day tracer usable for the night atlas.
    // Keep ownership of the old kernel until construction, configuration and scene upload all succeed.
    const capacity = iesCount(scene);
    const candidate = new WebGPUPathTracer(gpuRenderer);
    try {
      configure(candidate);
      scene.updateMatrixWorld(true);
      candidate.setScene(scene, camera);
    } catch (error) {
      try { candidate.dispose(); } catch { /* keep the original error */ }
      throw error;
    }
    const previous = pathTracer;
    pathTracer = candidate;
    iesCapacity = capacity;
    try { previous.dispose(); } catch { /* the fully initialized replacement owns the next pass */ }
  };

  const tracer: BakeTracerApi = {
    limits: limitRows(adapter, requestedLimits, device),
    build(scene: Scene, atlas: BakeAtlasTextures) {
      loadAtlasTextures(atlas);
      builtScene = scene;
      geometries = isolateGeometries(scene);
      const materials = materialsOf(scene);
      // The probe looks at other materials on the same meshes, and those have the maps.
      if (selectProbeMaterials(scene, true)) {
        for (const material of materialsOf(scene)) materials.add(material);
        selectProbeMaterials(scene, false);
      }
      textures = isolateTextures(materials);
      scene.updateMatrixWorld(true);
      pathTracer.setScene(scene, atlasCamera as unknown as Camera);
      iesCapacity = iesCount(scene);
      mode = 'atlas';
    },
    setAtlas(atlas: BakeAtlasTextures) {
      loadAtlasTextures(atlas);
      if (mode === 'view' && builtScene && selectProbeMaterials(builtScene, false)) {
        // Switching back can only shrink the material table.
        pathTracer.updateMaterials();
      }
      pathTracer.setCamera(atlasCamera as unknown as Camera);
      pathTracer.reset();
      mode = 'atlas';
    },
    setView(camera: PerspectiveCamera, width: number, height: number) {
      // S7-07b (§8 B3): the tracer's default perspective ray generator (rows top down, like the Render tracer). The renderer
      // size drives the tracer's size (`synchronizeRenderSize`); `setAtlas` restores the atlas size afterwards.
      curWidth = width;
      curHeight = height;
      gpuRenderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
      if (mode === 'atlas' && builtScene && selectProbeMaterials(builtScene, true)) {
        try {
          rebuild(builtScene, camera);
          viewCamera = camera;
        } catch (error) {
          selectProbeMaterials(builtScene, false);
          throw error;
        }
      } else if (mode === 'view' && viewCamera === camera) {
        // Same camera, new orientation: only the inverse view-projection uniform changes (no kernel rebuild).
        pathTracer.updateCamera();
      } else {
        viewCamera = camera;
        pathTracer.setCamera(camera as unknown as Camera);
      }
      mode = 'view';
      pathTracer.reset();
    },
    updateLights() {
      if (builtScene && iesCount(builtScene) > iesCapacity) {
        rebuild(builtScene, (mode === 'view' ? viewCamera : atlasCamera) as unknown as Camera);
        return;
      }
      pathTracer.updateLights();
      pathTracer.updateEnvironment();
      pathTracer.reset();
    },
    async sample() {
      for (let i = 0; i < PASSES_PER_BATCH; i++) pathTracer.renderSample();
      await device.queue.onSubmittedWorkDone();
      await sleep(0);
    },
    async counts(): Promise<SampleCounts> {
      const counts = await pathTracer.getSampleCountsAsync();
      return { min: counts.min, avg: counts.avg };
    },
    async readHdr() {
      const target = pathTracer.target;
      if (!target) throw new Error('bake tracer has no output target yet');
      return readTracerTarget(raw, device, target, curWidth, curHeight);
    },
    async denoise({ signal, timeoutMs }) {
      const target = pathTracer.target;
      if (!target || (mode === 'atlas' && (!oidnAlbedoTex || !oidnNormalTex))) throw new Error('no bake target or UV2 guides to denoise');
      // S7-07b review: a denoise judges only the faults raised while it runs (an earlier GPU validation error, e.g. in the
      // probe's guide rasterization, must not make every later atlas denoise fall back to raw). A lost device is final.
      const faultsAtStart = faults.length;
      const lost = bakeDenoiseFault(faults, faultsAtStart);
      if (lost) throw new Error(lost.message);
      if (signal.aborted) throw abortError();
      if (!denoiser) {
        denoiser = new OIDNDenoiser({ initUNetFromURL, auxWeightsUrl: weightsUrl, useAuxiliaryBuffers: true });
      } else {
        denoiser.reset();
      }
      const instance = denoiser;
      pathTracer.setDenoiser(instance);
      const onAbort = () => instance.reset();
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        if (mode === 'view') {
          // S7-07b (§8 B3): a perspective view denoises like the Render tracer: `update()` rasterizes the view's albedo and
          // normal guides with the WebGPU renderer (the pathtracer handed the denoiser its scene and camera). RectAreaLights
          // cannot be set up there, so the lights are lifted out for that one synchronous pass; `update()` does not await
          // `denoise()`, so its promise is taken from the call to surface weights/init failures as rejections.
          const original = instance.denoise.bind(instance);
          let started: Promise<void> | null = null;
          instance.denoise = (...args: Parameters<typeof original>) => (started = original(...args));
          const lifted: { light: Object3D; parent: Object3D }[] = [];
          builtScene?.traverse((object) => {
            if ((object as Object3D & { isLight?: boolean }).isLight && object.parent) lifted.push({ light: object, parent: object.parent });
          });
          for (const { light, parent } of lifted) parent.remove(light);
          try {
            instance.update(target);
          } finally {
            for (const { light, parent } of lifted) parent.add(light);
            instance.denoise = original;
          }
          if (started) await started;
        } else {
          // B-1: call denoise() directly with UV2 guides instead of update() (which would re-render the 3D scene).
          if (!oidnAlbedoTex || !oidnNormalTex) throw new Error('no UV2 guides to denoise');
          await (instance.denoise as (t: unknown, a?: unknown, n?: unknown) => Promise<void>)(
            target,
            oidnAlbedoTex,
            oidnNormalTex,
          );
        }
        const t0 = performance.now();
        while (!instance.complete) {
          if (signal.aborted) throw abortError();
          const fault = bakeDenoiseFault(faults, faultsAtStart);
          if (fault) throw new Error(fault.message);
          if (performance.now() - t0 > timeoutMs) throw new Error(`bake denoise timed out after ${Math.round(timeoutMs / 1000)} s`);
          await sleep(POLL_MS);
        }
        await device.queue.onSubmittedWorkDone();
        const texture = (instance.texture as { sourceTexture?: unknown } | null)?.sourceTexture;
        if (!texture) throw new Error('bake denoiser produced no texture');
        return await readTextureToFloats(raw.backend.device, texture, curWidth, curHeight);
      } finally {
        signal.removeEventListener('abort', onAbort);
        pathTracer.setDenoiser(null);
      }
    },
    onFault(listener) {
      faultListeners.push(listener);
      for (const fault of faults) listener(fault);
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      const safely = (work: () => void) => {
        try { work(); } catch { /* ignore */ }
      };
      safely(() => {
        const unets = (denoiser as unknown as { _unets?: Record<string, Promise<{ dispose(): void }> | null> } | null)?._unets;
        if (!unets) return;
        for (const key of Object.keys(unets)) {
          const pending = unets[key];
          if (pending) unets[key] = pending.catch(() => ({ dispose() {} }));
        }
      });
      safely(() => denoiser?.dispose());
      safely(() => pathTracer.dispose());
      safely(() => disposeAtlasTextures());
      // As in `openTracer`: the copies go before the renderer, and what the libraries keep of it must not lead back here.
      for (const texture of textures) safely(() => texture.dispose());
      safely(() => gpuRenderer.dispose());
      gpuRenderer.onError = ignoreError;
      listening.abort();
      for (const geometry of geometries) {
        safely(() => {
          (geometry as BufferGeometry & { boundsTree?: unknown }).boundsTree = undefined;
          geometry.dispose();
        });
      }
      textures = [];
      geometries = [];
      builtScene = null;
      viewCamera = null;
      canvas.remove();
      safely(() => device.destroy());
    },
  };
  return { ok: true, tracer };
}
