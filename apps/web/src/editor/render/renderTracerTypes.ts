import type { PerspectiveCamera, Scene } from 'three';
import type { LimitRow, RenderCapabilityReason } from './gpuCapability';

/**
 * LV-8i-1c: the interface of the lazy tracer chunk (`renderTracer.ts`, the ONLY module that imports the path tracer, `three/webgpu` or the
 * denoiser). Types only: this file imports nothing at runtime, so the session and the UI can be built (and tested) without a GPU by handing
 * them an object of this shape.
 */

export type TracerFaultKind = 'DEVICE_LOST' | 'GPU_ERROR';
export interface TracerFault {
  kind: TracerFaultKind;
  message: string;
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
  /** Releases the tracer, BVH, targets, renderer and the device. Safe to call twice; never throws. */
  dispose(): Promise<void>;
}

export type OpenTracerResult =
  | { ok: true; tracer: TracerApi }
  | { ok: false; reason: Extract<RenderCapabilityReason, 'NO_WEBGPU' | 'NO_ADAPTER' | 'DEVICE_FAILED' | 'BACKEND_FALLBACK'>; detail?: string };

export interface RenderTracerModule {
  /** Creates our own device (limits requested), a WebGPU renderer on it (the backend is verified, never a silent WebGL2 fallback) and the tracer. */
  openTracer(options: { width: number; height: number }): Promise<OpenTracerResult>;
}
