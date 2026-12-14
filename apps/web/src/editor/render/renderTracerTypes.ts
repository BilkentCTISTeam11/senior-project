import type { PerspectiveCamera, Scene } from 'three';
import type { KeySampleGrid, KeySamples } from './exposure';
import type { LimitRow, RenderCapabilityReason } from './gpuCapability';

/**
 * LV-8i-1c: the interface of the lazy tracer chunk (`renderTracer.ts`, the ONLY module that imports the path tracer, `three/webgpu` or the
 * denoiser). Types and one pure helper: this file imports nothing at runtime, so the session and the UI can be built (and tested) without a GPU by handing
 * them an object of this shape.
 */

export type TracerFaultKind = 'DEVICE_LOST' | 'GPU_ERROR';
export interface TracerFault {
  kind: TracerFaultKind;
  message: string;
}

/**
 * S7-07b review (finding 2): the fault that fails a bake denoise which started when `faults` held `since` entries. A lost
 * device is final whenever it happened; any other fault counts only if it was raised after the denoise started, so a GPU
 * validation error in one pass (e.g. the probe's guide rasterization) does not send every later denoise to the raw
 * fallback. Null when the denoise may go on. Pure (no runtime import), so it is tested without a GPU.
 */
export function bakeDenoiseFault(faults: readonly TracerFault[], since: number): TracerFault | null {
  return faults.find((f) => f.kind === 'DEVICE_LOST') ?? faults[since] ?? null;
}

/** Per-pixel sample counts the tracer has reached so far (`avg` is what progress shows). */
export interface SampleCounts {
  min: number;
  avg: number;
}

export interface TracerApi {
  /** What the device granted (for the report); informational. */
  readonly limits: readonly LimitRow[];
  /**
   * Builds the BVH and the tracer scene. SYNCHRONOUS inside the library, so it blocks the page for as long as the scene needs; the caller
   * yields a tick before it and checks for cancel straight after. Throws on a bad scene.
   */
  build(scene: Scene, camera: PerspectiveCamera): void;
  /** One batch of sample passes; resolves when the GPU has finished it. */
  sample(): Promise<void>;
  counts(): Promise<SampleCounts>;
  /** The accumulated linear RGBA32F image, width * height * 4, rows top down (tight, no row padding). */
  readHdr(): Promise<Float32Array>;
  /**
   * Denoises the accumulated image with the self-hosted weights and returns it in the same layout as `readHdr`. Rejects on any failure
   * (weights, init, a tile) or after `timeoutMs`; aborts quietly when `signal` fires (rejecting with `name === 'AbortError'`).
   */
  denoise(options: { signal: AbortSignal; timeoutMs: number }): Promise<Float32Array>;
  /** Device lost (not caused by `dispose`) and uncaptured GPU validation errors. */
  onFault(listener: (fault: TracerFault) => void): void;
  /**
   * S7-07c (architect S1): after `build`, casts the night key rays from the render camera on the tracer's own scene and
   * per-geometry BVHs (`renderKeySamples.ts`): first hit over every mesh, so items and hidden shell occlude and glass drops
   * the sample. Synchronous, CPU only. Optional: a tracer without it leaves the session on the picture estimate.
   */
  keySamples?(grid: KeySampleGrid): KeySamples;
  /** Releases the tracer, BVH, targets, renderer and the device. Safe to call twice; never throws. */
  dispose(): Promise<void>;
}

export type OpenTracerResult =
  | { ok: true; tracer: TracerApi }
  | { ok: false; reason: Extract<RenderCapabilityReason, 'NO_WEBGPU' | 'NO_ADAPTER' | 'DEVICE_FAILED' | 'BACKEND_FALLBACK'>; detail?: string };

/** S7-03 (Işık-3): UV2 lightmap bake tracer interface (implemented inside `renderTracer.ts`, single WebGPU chunk). */
export interface BakeAtlasTextures {
  width: number;
  height: number;
  posData: Float32Array;
  normData: Float32Array;
  oidnNormalData: Float32Array;
  albedoData: Float32Array;
}

export interface BakeTracerApi {
  readonly limits: readonly LimitRow[];
  /** Builds the scene BVH once and binds the initial UV2 atlas camera. */
  build(scene: Scene, atlas: BakeAtlasTextures): void;
  /** Switches UV2 atlas target (e.g. shell -> items) without rebuilding the scene BVH. */
  setAtlas(atlas: BakeAtlasTextures): void;
  /** Updates scene lights (e.g. Day -> Night) on the existing BVH and resets accumulation. */
  updateLights(): void;
  /**
   * S7-07b (§8 B3): switches the output to a `width × height` perspective view of `camera` on the same BVH (the reflection
   * probe's cube faces), resetting accumulation. `readHdr` / `denoise` then return the view, rows top down. Calling it
   * again with the same camera object after moving it only updates the camera (no kernel rebuild). `setAtlas` switches
   * back to an atlas. Optional: a tracer without it bakes no probe.
   */
  setView?(camera: PerspectiveCamera, width: number, height: number): void;
  sample(): Promise<void>;
  counts(): Promise<SampleCounts>;
  readHdr(): Promise<Float32Array>;
  /**
   * Atlas: calls `OIDNDenoiser.denoise(target, oidnAlbedoTex, oidnNormalTex)` directly with UV2 guides (B-1). View
   * (`setView`): rasterized albedo/normal guides of the view, as the Render tracer does (lights lifted out for that pass).
   */
  denoise(options: { signal: AbortSignal; timeoutMs: number }): Promise<Float32Array>;
  onFault(listener: (fault: TracerFault) => void): void;
  dispose(): Promise<void>;
}

export type OpenBakeTracerResult =
  | { ok: true; tracer: BakeTracerApi }
  | { ok: false; reason: Extract<RenderCapabilityReason, 'NO_WEBGPU' | 'NO_ADAPTER' | 'DEVICE_FAILED' | 'BACKEND_FALLBACK'>; detail?: string };

export interface RenderTracerModule {
  /** Creates our own device (limits requested), a WebGPU renderer on it (the backend is verified, never a silent WebGL2 fallback) and the tracer. */
  openTracer(options: { width: number; height: number }): Promise<OpenTracerResult>;
  /** S7-03 (Işık-3): opens the WebGPU lightmap baker sharing the exact same WebGPU chunk. */
  openBakeTracer?(options: { width: number; height: number }): Promise<OpenBakeTracerResult>;
}
