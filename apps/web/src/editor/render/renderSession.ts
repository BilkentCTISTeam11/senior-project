import type { PerspectiveCamera, Scene } from 'three';
import {
  clampFireflies,
  type ExposureInfo,
  exposureScale,
  type HdrImage,
  type KeySamples,
  keySampleGrid,
  pictureExposure,
  sanitizeHdr,
  tonemapToRgba8,
  whiteBalanceGains,
} from './exposure';
import type { RenderCapability, RenderCapabilityReason } from './gpuCapability';
import type { OpenTracerResult, RenderTracerModule, SampleCounts, TracerApi, TracerFault } from './renderTracerTypes';

/**
 * LV-8i-1c: one render, as a state machine around the lazy tracer chunk. This module has NO GPU or three.js runtime imports: the chunk comes
 * in through `RenderDeps.loadTracer`, so everything here runs (and is tested) against a fake `TracerApi`.
 *
 *   preparing -> building -> accumulating -> denoising -> done
 *        \________________\________________\____________/-> cancelled | failed
 *
 * - The live frame loop is paused just before the GPU device is opened and resumed exactly once when the session ends, whatever way it
 *   ends (never paused when the device is unsupported or the chunk fails to load).
 * - `stop()` ends the accumulation early and goes on to denoise and finish (the picture so far is kept); `cancel()` abandons everything.
 * - `cancel()` lands at every await boundary. The BVH build inside the library is synchronous: a cancel pressed before it starts (the session
 *   yields a tick first) is honoured, one pressed during it takes effect the moment it returns (the page cannot process the click earlier).
 * - A device loss or GPU validation error stops the render, is reported, and everything is released. After the raw image has been read, a
 *   fault only costs the denoise (the undenoised image is kept and the outcome says so).
 * - A failed denoiser keeps the undenoised image.
 * - Exposure and tone mapping are applied to the stored HDR image at paint / export time (`rgba`, `png`), so the slider never re-renders.
 * - S7-07c (Part B): at night (`night`, from the scene's daylight mode) the tracer casts the key rays once after `build`
 *   (`TracerApi.keySamples`, optional: a tracer without it falls back to the picture estimate) and every picture's base
 *   exposure is `pictureExposure` (shell-normalised night law); `exposureInfo()` reports it. Day pictures are unchanged.
 */

/** Named defaults (spec 8i-1c): 400 samples per pixel or 60 s of accumulating, whichever comes first. The sizes and the user's time budget
 * (S1-04) are in `renderChoices.ts`. */
export const RENDER_TARGET_SAMPLES = 400;
export const RENDER_TIME_CAP_S = 60;
/** How often the sample count is read back, and how often the picture is refreshed while it converges. */
export const PROGRESS_INTERVAL_MS = 500;
export const PREVIEW_INTERVAL_MS = 1500;
/** The denoiser's default timeout; the session's `denoiseTimeoutMs` overrides it (S1-04 quality budget: 120 s). */
export const DENOISE_TIMEOUT_MS = 60_000;
/** A cancel waits this long for a stuck GPU job to give way; then the session is force-released (frame loop resumed, resources dropped). */
export const CANCEL_RELEASE_MS = 3000;
/** While the tab is hidden the session polls this often for it to come back; the hidden time does not count against the time cap. */
export const HIDDEN_POLL_MS = 250;

export interface FrameLoopControl {
  pause(): void;
  resume(): void;
}

export type RenderPhase = 'preparing' | 'building' | 'accumulating' | 'denoising' | 'done' | 'cancelled' | 'failed';
export type DenoiseState = 'pending' | 'running' | 'ok' | 'failed';

export interface RenderProgress {
  phase: RenderPhase;
  samples: number;
  targetSamples: number;
  /** Seconds spent accumulating samples. */
  seconds: number;
  timeCapSeconds: number;
  /** Estimated seconds until the accumulation ends (the nearer of the sample target and the time cap); null before a rate is known. */
  remainingSeconds: number | null;
  /** 0..1 progress towards the nearer of the two limits. */
  fraction: number;
  /** The tab is in the background: sampling waits, and the wait does not count against the time cap. */
  waiting: boolean;
  /** Increases each time a new picture is available through `rgba` / `png`. */
  previewVersion: number;
  denoise: DenoiseState;
}

export type RenderFailureReason = 'DEVICE_LOST' | 'GPU_ERROR' | 'LOAD_FAILED' | 'BUILD_FAILED' | 'READBACK_FAILED';

export type RenderOutcome =
  | { status: 'done'; samples: number; seconds: number; denoised: boolean; denoiseError?: string }
  | { status: 'cancelled' }
  | { status: 'unsupported'; reason: RenderCapabilityReason; detail?: string }
  | { status: 'failed'; reason: RenderFailureReason; message: string };

export interface RenderPicture {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface RenderHandle {
  readonly done: Promise<RenderOutcome>;
  progress(): RenderProgress;
  /** Ends the accumulation now; the picture so far is denoised and kept. No-op once denoising has started. */
  stop(): void;
  /** Abandons the render at any time. Resolves when everything is released and the frame loop is running again. */
  cancel(): Promise<void>;
  /** The current picture at the given EV offset (base exposure: automatic by day, the S7-07c night law at night; then 2^EV); null before the first picture. */
  rgba(ev: number, colour?: number): RenderPicture | null;
  /** The current picture as a PNG at the render size (same exposure as `rgba`); rejects when there is no picture. */
  png(ev: number, colour?: number): Promise<Blob>;
  /** S7-07c: how the current picture's base exposure was found (before the EV offset); null before the first picture. */
  exposureInfo(): ExposureInfo | null;
}

export interface RenderDeps {
  loadTracer(): Promise<RenderTracerModule>;
  frameLoop: FrameLoopControl;
  /** Stage 1 of the capability check (phone, navigator.gpu, adapter, limits). */
  capability(): Promise<RenderCapability>;
  /** Injected so the session runs without a canvas (jsdom has no 2D context). */
  encodePng(picture: RenderPicture): Promise<Blob>;
  now(): number;
  /** The page is in a background tab (`document.hidden`). */
  isHidden(): boolean;
  sleep(ms: number): Promise<void>;
  /** Lets the page paint and process a pending click. */
  yieldTick(): Promise<void>;
}

export interface StartRenderOptions {
  /** The output of `buildRenderScene`. */
  scene: Scene;
  camera: PerspectiveCamera;
  width: number;
  height: number;
  onProgress?: (progress: RenderProgress) => void;
  /** Frees the hand-over's own resources (cloned materials); called once when the session ends. */
  release?: () => void;
  targetSamples?: number;
  timeCapSeconds?: number;
  /** S1-04: how long the denoiser may take before the undenoised picture is kept (default `DENOISE_TIMEOUT_MS`). */
  denoiseTimeoutMs?: number;
  /** The scene's white point (`report.illuminantRgb`); neutral when absent. The white balance works from it. */
  illuminant?: readonly [number, number, number];
  skyOnly?: boolean;
  /**
   * S7-07c: the scene's daylight mode is MOON (`Prepared.night`, not the bake toggle): the night law applies. Absent = day,
   * exposure exactly as before.
   */
  night?: boolean;
}

class FaultAbort extends Error {
  constructor(readonly fault: TracerFault) {
    super(fault.message);
  }
}
class CancelAbort extends Error {}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function startRender(options: StartRenderOptions, deps: RenderDeps): RenderHandle {
  const target = options.targetSamples ?? RENDER_TARGET_SAMPLES;
  const cap = options.timeCapSeconds ?? RENDER_TIME_CAP_S;
  const denoiseTimeoutMs = options.denoiseTimeoutMs ?? DENOISE_TIMEOUT_MS;
  const progress: RenderProgress = {
    phase: 'preparing',
    samples: 0,
    targetSamples: target,
    seconds: 0,
    timeCapSeconds: cap,
    remainingSeconds: null,
    fraction: 0,
    waiting: false,
    previewVersion: 0,
    denoise: 'pending',
  };
  const emit = () => options.onProgress?.({ ...progress });

  let cancelled = false;
  let stopRequested = false;
  let fault: TracerFault | null = null;
  let resolveFault: (() => void) | null = null;
  const faultSignal = new Promise<void>((resolve) => (resolveFault = resolve));
  let resolveCancel: (() => void) | null = null;
  const cancelSignal = new Promise<void>((resolve) => (resolveCancel = resolve));
  const abort = new AbortController();

  // The current picture: the processed HDR image and its base exposure (automatic by day, the night law at night).
  const night = options.night === true;
  let keySamples: KeySamples | null = null;
  let image: { hdr: HdrImage; info: ExposureInfo } | null = null;
  const setImage = (raw: Float32Array, clamp: boolean) => {
    const sane = sanitizeHdr({ data: raw, width: options.width, height: options.height });
    const hdr = clamp ? clampFireflies(sane) : sane;
    image = { hdr, info: pictureExposure(hdr, night, keySamples, options.skyOnly) };
    progress.previewVersion++;
  };

  /** Resolves with the promise's value, or throws when the render was cancelled or faulted meanwhile. */
  const guard = async <T>(work: Promise<T>): Promise<T> => {
    const value = await Promise.race([
      work,
      faultSignal.then((): never => {
        throw new FaultAbort(fault!);
      }),
      // A cancel does not wait for a GPU job that may never finish.
      cancelSignal.then((): never => {
        throw new CancelAbort();
      }),
    ]);
    if (cancelled) throw new CancelAbort();
    // A fault raised while the work was finishing (the work won the race by a microtask) still counts.
    if (fault) throw new FaultAbort(fault);
    return value;
  };
  const checkCancelled = () => {
    if (cancelled) throw new CancelAbort();
  };

  let tracer: TracerApi | null = null;
  let loopPaused = false;
  let loopResumed = false;
  let released = false;
  /** The parts of the release that never wait on the GPU: the hand-over's materials and the frame loop. Idempotent. */
  const releaseLocal = () => {
    if (!released) {
      released = true;
      try {
        options.release?.();
      } catch {
        /* the hand-over's materials are plain three objects; nothing to report */
      }
    }
    if (loopPaused && !loopResumed) {
      loopResumed = true;
      deps.frameLoop.resume();
    }
  };
  const disposeTracer = async () => {
    const current = tracer;
    tracer = null;
    try {
      await current?.dispose();
    } catch {
      /* dispose never throws by contract; a broken device is released anyway */
    }
  };
  const cleanup = async () => {
    await disposeTracer();
    releaseLocal();
  };

  const run = async (): Promise<RenderOutcome> => {
    try {
      emit();

      const capability = await guard(deps.capability());
      if (!capability.ok) return { status: 'unsupported', reason: capability.reason, ...(capability.detail ? { detail: capability.detail } : {}) };

      let module: RenderTracerModule;
      try {
        module = await guard(deps.loadTracer());
      } catch (error) {
        if (error instanceof CancelAbort) throw error;
        return { status: 'failed', reason: 'LOAD_FAILED', message: errorMessage(error) };
      }

      // From here a second GPU device is in play: the live canvas stands still until the session ends.
      loopPaused = true;
      deps.frameLoop.pause();
      const opening = module.openTracer({ width: options.width, height: options.height });
      let opened: OpenTracerResult;
      try {
        opened = await guard(opening);
      } catch (error) {
        // Whatever the device request yields later (a cancel does not wait for it) is released.
        void opening.then((late) => (late.ok ? late.tracer.dispose() : undefined)).catch(() => {});
        throw error;
      }
      if (!opened.ok) return { status: 'unsupported', reason: opened.reason, ...(opened.detail ? { detail: opened.detail } : {}) };
      tracer = opened.tracer;
      const active = tracer;
      active.onFault((f) => {
        if (fault) return;
        fault = f;
        resolveFault?.();
      });

      // BVH build: synchronous inside the library. Yield first so the "building" state paints and a pending cancel is seen.
      progress.phase = 'building';
      emit();
      await deps.yieldTick();
      checkCancelled();
      if (fault) throw new FaultAbort(fault);
      try {
        active.build(options.scene, options.camera);
      } catch (error) {
        return { status: 'failed', reason: 'BUILD_FAILED', message: errorMessage(error) };
      }
      checkCancelled();
      if (fault) throw new FaultAbort(fault);
      // S7-07c: the night key rays, once, on the tracer's BVH. A failure leaves the picture estimate (`pictureExposure`).
      if (night && active.keySamples) {
        try {
          keySamples = active.keySamples(keySampleGrid(options.width, options.height));
        } catch {
          keySamples = null;
        }
      }

      // Accumulate.
      progress.phase = 'accumulating';
      emit();
      const started = deps.now();
      let lastCounts = started;
      let lastPreview = started;
      let counts: SampleCounts = { min: 0, avg: 0 };
      let hiddenMs = 0;
      while (true) {
        // A background tab stops sampling (the browser throttles it anyway); the wait is not part of the time cap.
        if (deps.isHidden() && !stopRequested) {
          progress.waiting = true;
          emit();
          const since = deps.now();
          while (deps.isHidden() && !stopRequested) await guard(deps.sleep(HIDDEN_POLL_MS));
          hiddenMs += deps.now() - since;
          progress.waiting = false;
          emit();
        }
        await guard(active.sample());
        const now = deps.now();
        progress.seconds = (now - started - hiddenMs) / 1000;
        if (now - lastCounts >= PROGRESS_INTERVAL_MS) {
          lastCounts = now;
          counts = await guard(active.counts());
          progress.samples = counts.avg;
          const rate = progress.seconds > 0 ? counts.avg / progress.seconds : 0;
          const bySamples = rate > 0 ? Math.max(0, (target - counts.avg) / rate) : null;
          const byTime = Math.max(0, cap - progress.seconds);
          progress.remainingSeconds = bySamples === null ? byTime : Math.min(bySamples, byTime);
          progress.fraction = Math.min(1, Math.max(counts.avg / target, progress.seconds / cap));
          emit();
        }
        if (now - lastPreview >= PREVIEW_INTERVAL_MS) {
          lastPreview = now;
          setImage(await guard(active.readHdr()), true);
          emit();
        }
        if (stopRequested || counts.avg >= target || progress.seconds >= cap) break;
      }
      // The exact count at the end, then the picture the denoiser and the PNG work from.
      counts = await guard(active.counts());
      progress.samples = counts.avg;
      progress.seconds = (deps.now() - started - hiddenMs) / 1000;
      progress.remainingSeconds = 0;
      progress.fraction = 1;
      try {
        setImage(await guard(active.readHdr()), true);
      } catch (error) {
        if (error instanceof FaultAbort || error instanceof CancelAbort) throw error;
        return { status: 'failed', reason: 'READBACK_FAILED', message: errorMessage(error) };
      }

      // Denoise: a failure (or a fault after this point) keeps the undenoised picture.
      progress.phase = 'denoising';
      progress.denoise = 'running';
      emit();
      let denoiseError: string | undefined;
      try {
        const denoised = await guard(active.denoise({ signal: abort.signal, timeoutMs: denoiseTimeoutMs }));
        setImage(denoised, false);
        progress.denoise = 'ok';
      } catch (error) {
        if (error instanceof CancelAbort || cancelled) throw new CancelAbort();
        denoiseError = error instanceof FaultAbort ? error.fault.message : errorMessage(error);
        progress.denoise = 'failed';
      }
      progress.phase = 'done';
      emit();
      return { status: 'done', samples: progress.samples, seconds: progress.seconds, denoised: progress.denoise === 'ok', ...(denoiseError ? { denoiseError } : {}) };
    } catch (error) {
      if (error instanceof CancelAbort || cancelled) return { status: 'cancelled' };
      if (error instanceof FaultAbort) return { status: 'failed', reason: error.fault.kind, message: error.fault.message };
      return { status: 'failed', reason: 'GPU_ERROR', message: errorMessage(error) };
    } finally {
      await cleanup();
    }
  };

  const done: Promise<RenderOutcome> = run().then((outcome) => {
    progress.phase = outcome.status === 'done' ? 'done' : outcome.status === 'cancelled' ? 'cancelled' : 'failed';
    emit();
    return outcome;
  });

  const illuminant = options.illuminant ?? [1, 1, 1];
  const rgba = (ev: number, colour = 0): RenderPicture | null =>
    image
      ? { data: tonemapToRgba8(image.hdr, exposureScale(image.info.exposure, ev), whiteBalanceGains(illuminant, colour)), width: image.hdr.width, height: image.hdr.height }
      : null;

  return {
    done,
    progress: () => ({ ...progress }),
    stop() {
      if (progress.phase === 'accumulating' || progress.phase === 'building' || progress.phase === 'preparing') stopRequested = true;
    },
    async cancel() {
      cancelled = true;
      abort.abort();
      resolveCancel?.();
      const settled = await Promise.race([done.then(() => true), new Promise<false>((resolve) => setTimeout(() => resolve(false), CANCEL_RELEASE_MS))]);
      if (!settled) {
        // A stuck GPU job: give the page back now (the frame loop, the hand-over), and let the device go whenever it can.
        void disposeTracer();
        releaseLocal();
        progress.phase = 'cancelled';
        emit();
      }
    },
    rgba,
    async png(ev, colour = 0) {
      const picture = rgba(ev, colour);
      if (!picture) throw new Error('NO_PICTURE');
      return deps.encodePng(picture);
    },
    exposureInfo: () => (image ? { ...image.info } : null),
  };
}
