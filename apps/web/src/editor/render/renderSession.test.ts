import type { PerspectiveCamera, Scene } from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  autoExposure,
  clampFireflies,
  exposureScale,
  type HdrImage,
  KEY_SAMPLE_SHELL,
  type KeySampleGrid,
  type KeySamples,
  pictureExposure,
  sanitizeHdr,
  tonemapToRgba8,
} from './exposure';
import type { RenderCapability } from './gpuCapability';
import {
  CANCEL_RELEASE_MS,
  type RenderDeps,
  type RenderHandle,
  type RenderProgress,
  startRender,
  type StartRenderOptions,
} from './renderSession';
import type { OpenTracerResult, RenderTracerModule, TracerApi, TracerFault } from './renderTracerTypes';

const W = 4;
const H = 2;
/** A small HDR picture: mid grey with a brighter right half. */
const picture = (level: number): Float32Array => {
  const data = new Float32Array(W * H * 4);
  for (let i = 0; i < W * H; i++) data.set([level * (i % W >= 2 ? 4 : 1), level, level, 1], i * 4);
  return data;
};

interface Rig {
  deps: RenderDeps;
  tracer: TracerApi;
  clock: { t: number };
  calls: string[];
  frameLoop: { pause: ReturnType<typeof vi.fn>; resume: ReturnType<typeof vi.fn> };
  fault(f: TracerFault): void;
  release: ReturnType<typeof vi.fn>;
  loadTracer: ReturnType<typeof vi.fn>;
  options: StartRenderOptions;
  phases: string[];
}

interface RigOptions {
  /** Samples per `sample()` call and milliseconds each takes. */
  step?: number;
  stepMs?: number;
  capability?: RenderCapability;
  open?: OpenTracerResult | 'ok';
  loadFails?: boolean;
  build?: (rig: Rig) => void;
  sample?: (rig: Rig, count: number) => Promise<void> | void;
  denoise?: (rig: Rig, signal: AbortSignal) => Promise<Float32Array>;
  yieldTick?: () => Promise<void>;
  hidden?: (rig: Rig) => boolean;
  session?: Partial<StartRenderOptions>;
}

function makeRig(opts: RigOptions = {}): Rig {
  const clock = { t: 0 };
  const calls: string[] = [];
  const phases: string[] = [];
  let faultListener: ((f: TracerFault) => void) | null = null;
  let avg = 0;
  let sampleCalls = 0;
  const rig = {} as Rig;
  const tracer: TracerApi = {
    limits: [],
    build: vi.fn(() => {
      calls.push('build');
      opts.build?.(rig);
    }),
    sample: vi.fn(async () => {
      sampleCalls++;
      calls.push('sample');
      await opts.sample?.(rig, sampleCalls);
      avg += opts.step ?? 40;
      clock.t += opts.stepMs ?? 200;
    }),
    counts: vi.fn(async () => ({ min: avg, avg })),
    readHdr: vi.fn(async () => {
      calls.push('readHdr');
      return picture(0.2);
    }),
    denoise: vi.fn(async ({ signal }) => {
      calls.push('denoise');
      return opts.denoise ? opts.denoise(rig, signal) : picture(0.25);
    }),
    onFault: (listener) => {
      faultListener = listener;
    },
    dispose: vi.fn(async () => {
      calls.push('dispose');
    }),
  };
  const opened: OpenTracerResult = opts.open === undefined || opts.open === 'ok' ? { ok: true, tracer } : opts.open;
  const module: RenderTracerModule = { openTracer: vi.fn(async () => opened) };
  const loadTracer = vi.fn(async () => {
    calls.push('load');
    if (opts.loadFails) throw new Error('chunk 404');
    return module;
  });
  const frameLoop = {
    pause: vi.fn(() => calls.push('pause')),
    resume: vi.fn(() => calls.push('resume')),
  };
  const release = vi.fn(() => calls.push('release'));
  const deps: RenderDeps = {
    loadTracer,
    frameLoop,
    capability: async () => opts.capability ?? { ok: true },
    encodePng: vi.fn(async () => new Blob(['png'], { type: 'image/png' })),
    now: () => clock.t,
    isHidden: () => opts.hidden?.(rig) ?? false,
    sleep: async (ms) => {
      clock.t += ms;
    },
    yieldTick: opts.yieldTick ?? (() => Promise.resolve()),
  };
  const options: StartRenderOptions = {
    scene: {} as Scene,
    camera: {} as PerspectiveCamera,
    width: W,
    height: H,
    release,
    onProgress: (p: RenderProgress) => {
      if (phases.at(-1) !== p.phase) phases.push(p.phase);
    },
    ...opts.session,
  };
  Object.assign(rig, { deps, tracer, clock, calls, frameLoop, fault: (f: TracerFault) => faultListener?.(f), release, loadTracer, options, phases });
  return rig;
}

const run = (rig: Rig): RenderHandle => startRender(rig.options, rig.deps);
const count = (rig: Rig, name: string) => rig.calls.filter((c) => c === name).length;
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i++) await tick();
  if (!condition()) throw new Error('condition not reached');
};

describe('render session state machine', () => {
  it('runs preparing -> building -> accumulating -> denoising -> done, with the frame loop paused and resumed exactly once', async () => {
    const rig = makeRig();
    const handle = run(rig);
    const outcome = await handle.done;
    expect(outcome).toMatchObject({ status: 'done', denoised: true });
    expect(rig.phases).toEqual(['preparing', 'building', 'accumulating', 'denoising', 'done']);
    expect(rig.calls.indexOf('pause')).toBeLessThan(rig.calls.indexOf('build'));
    expect(count(rig, 'pause')).toBe(1);
    expect(count(rig, 'resume')).toBe(1);
    expect(count(rig, 'dispose')).toBe(1);
    expect(count(rig, 'release')).toBe(1);
    expect(rig.calls.indexOf('dispose')).toBeLessThan(rig.calls.indexOf('resume'));
    expect(handle.progress().samples).toBeGreaterThanOrEqual(400);
  });

  it('reports progress: samples, seconds, a decreasing estimate and a picture version', async () => {
    const rig = makeRig({ step: 20 });
    const seen: RenderProgress[] = [];
    rig.options.onProgress = (p) => seen.push(p);
    await run(rig).done;
    const accumulating = seen.filter((p) => p.phase === 'accumulating' && p.remainingSeconds !== null && p.remainingSeconds > 0);
    expect(accumulating.length).toBeGreaterThan(2);
    for (let i = 1; i < accumulating.length; i++) {
      expect(accumulating[i]!.samples).toBeGreaterThanOrEqual(accumulating[i - 1]!.samples);
      expect(accumulating[i]!.remainingSeconds!).toBeLessThanOrEqual(accumulating[i - 1]!.remainingSeconds! + 1e-9);
    }
    expect(Math.max(...seen.map((p) => p.previewVersion))).toBeGreaterThan(0);
    expect(seen.at(-1)!.phase).toBe('done');
  });

  it('stops at the time cap when the samples come too slowly', async () => {
    const rig = makeRig({ step: 1, stepMs: 5000 });
    const handle = run(rig);
    const outcome = await handle.done;
    expect(outcome).toMatchObject({ status: 'done' });
    expect(handle.progress().seconds).toBeGreaterThanOrEqual(60);
    expect(handle.progress().samples).toBeLessThan(400);
  });

  it('S1-04: the time cap and the denoise timeout come from the options (the quality budget), with today\'s defaults otherwise', async () => {
    const slow = makeRig({ step: 1, stepMs: 5000, session: { timeCapSeconds: 211, denoiseTimeoutMs: 120_000 } });
    const handle = run(slow);
    await handle.done;
    expect(handle.progress().timeCapSeconds).toBe(211);
    expect(handle.progress().seconds).toBeGreaterThanOrEqual(211);
    expect(handle.progress().seconds).toBeLessThan(220);
    expect(slow.tracer.denoise).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 120_000 }));
    const plain = makeRig();
    await run(plain).done;
    expect(plain.tracer.denoise).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 60_000 }));
  });

  it('cancel while the session yields before the BVH build: the build never starts, everything is released once', async () => {
    let release!: () => void;
    const rig = makeRig({ yieldTick: () => new Promise<void>((resolve) => (release = resolve)) });
    const handle = run(rig);
    await until(() => handle.progress().phase === 'building');
    const cancelled = handle.cancel();
    release();
    await cancelled;
    expect(await handle.done).toEqual({ status: 'cancelled' });
    expect(count(rig, 'build')).toBe(0);
    expect(count(rig, 'sample')).toBe(0);
    expect(count(rig, 'dispose')).toBe(1);
    expect(count(rig, 'release')).toBe(1);
    expect(count(rig, 'pause')).toBe(1);
    expect(count(rig, 'resume')).toBe(1);
  });

  it('cancel pressed during the (synchronous) BVH build takes effect the moment it returns: no sample is taken', async () => {
    const box: { handle?: RenderHandle } = {};
    const rig = makeRig({ build: () => void box.handle!.cancel() });
    const handle = (box.handle = run(rig));
    expect(await handle.done).toEqual({ status: 'cancelled' });
    expect(count(rig, 'build')).toBe(1);
    expect(count(rig, 'sample')).toBe(0);
    expect(count(rig, 'dispose')).toBe(1);
    expect(count(rig, 'resume')).toBe(1);
  });

  it('cancel during accumulation ends without denoising and without a picture error', async () => {
    const box: { handle?: RenderHandle } = {};
    const rig = makeRig({ sample: (_r, n) => void (n === 3 && box.handle!.cancel()) });
    const handle = (box.handle = run(rig));
    expect(await handle.done).toEqual({ status: 'cancelled' });
    expect(count(rig, 'denoise')).toBe(0);
    expect(count(rig, 'dispose')).toBe(1);
    expect(count(rig, 'release')).toBe(1);
    expect(count(rig, 'resume')).toBe(1);
    expect(handle.progress().phase).toBe('cancelled');
  });

  it('cancel during the denoise aborts it through the signal', async () => {
    const box: { handle?: RenderHandle } = {};
    const rig = makeRig({
      step: 400,
      denoise: (_r, signal) =>
        new Promise<Float32Array>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
          void box.handle!.cancel();
        }),
    });
    const handle = (box.handle = run(rig));
    expect(await handle.done).toEqual({ status: 'cancelled' });
    expect(count(rig, 'dispose')).toBe(1);
    expect(count(rig, 'resume')).toBe(1);
  });

  it('stop ends the accumulation early, still denoises, and keeps the picture', async () => {
    const box: { handle?: RenderHandle } = {};
    const rig = makeRig({ step: 10, sample: (_r, n) => void (n === 4 && box.handle!.stop()) });
    const handle = (box.handle = run(rig));
    const outcome = await handle.done;
    expect(outcome).toMatchObject({ status: 'done', denoised: true });
    expect(handle.progress().samples).toBeLessThan(100);
    expect(count(rig, 'denoise')).toBe(1);
    expect(handle.rgba(0)).not.toBeNull();
  });

  it('a denoiser failure keeps the undenoised picture and says so', async () => {
    const rig = makeRig({ denoise: async () => Promise.reject(new Error('weights 404')) });
    const handle = run(rig);
    const outcome = await handle.done;
    expect(outcome).toMatchObject({ status: 'done', denoised: false, denoiseError: 'weights 404' });
    expect(handle.progress().denoise).toBe('failed');
    expect(handle.rgba(0)).not.toBeNull();
    expect(count(rig, 'resume')).toBe(1);
  });

  it('device lost during accumulation stops the render, reports it and releases everything even if the GPU call never returns', async () => {
    const box: { handle?: RenderHandle } = {};
    const rig = makeRig({
      sample: (r, n) => {
        if (n === 2) {
          r.fault({ kind: 'DEVICE_LOST', message: 'lost: gpu hang' });
          return new Promise<void>(() => {}); // a lost device never finishes its work
        }
      },
    });
    const handle = (box.handle = run(rig));
    const outcome = await handle.done;
    expect(outcome).toEqual({ status: 'failed', reason: 'DEVICE_LOST', message: 'lost: gpu hang' });
    expect(count(rig, 'dispose')).toBe(1);
    expect(count(rig, 'release')).toBe(1);
    expect(count(rig, 'pause')).toBe(1);
    expect(count(rig, 'resume')).toBe(1);
    expect(handle.progress().phase).toBe('failed');
  });

  it('a GPU validation error stops the render with its own reason', async () => {
    const rig = makeRig({ sample: (r, n) => void (n === 2 && r.fault({ kind: 'GPU_ERROR', message: 'validation: bad binding' })) });
    const outcome = await run(rig).done;
    expect(outcome).toEqual({ status: 'failed', reason: 'GPU_ERROR', message: 'validation: bad binding' });
    expect(count(rig, 'dispose')).toBe(1);
    expect(count(rig, 'resume')).toBe(1);
  });

  it('a device loss after the picture was read only costs the denoise', async () => {
    const rig = makeRig({
      denoise: (r) => {
        r.fault({ kind: 'DEVICE_LOST', message: 'lost late' });
        return new Promise<Float32Array>(() => {});
      },
    });
    const handle = run(rig);
    const outcome = await handle.done;
    expect(outcome).toMatchObject({ status: 'done', denoised: false, denoiseError: 'lost late' });
    expect(handle.rgba(0)).not.toBeNull();
    expect(count(rig, 'resume')).toBe(1);
  });

  it('an unsupported device never loads the tracer and never touches the frame loop', async () => {
    const rig = makeRig({ capability: { ok: false, reason: 'NO_WEBGPU' } });
    const outcome = await run(rig).done;
    expect(outcome).toEqual({ status: 'unsupported', reason: 'NO_WEBGPU' });
    expect(rig.loadTracer).not.toHaveBeenCalled();
    expect(count(rig, 'pause')).toBe(0);
    expect(count(rig, 'resume')).toBe(0);
    expect(count(rig, 'release')).toBe(1);
  });

  it('a silent WebGL2 fallback reported by the chunk is "unsupported", and the frame loop comes back', async () => {
    const rig = makeRig({ open: { ok: false, reason: 'BACKEND_FALLBACK', detail: 'fell back' } });
    const outcome = await run(rig).done;
    expect(outcome).toEqual({ status: 'unsupported', reason: 'BACKEND_FALLBACK', detail: 'fell back' });
    expect(count(rig, 'pause')).toBe(1);
    expect(count(rig, 'resume')).toBe(1);
    expect(count(rig, 'build')).toBe(0);
  });

  it('a chunk that cannot be loaded fails with LOAD_FAILED and never pauses the live view', async () => {
    const rig = makeRig({ loadFails: true });
    const outcome = await run(rig).done;
    expect(outcome).toEqual({ status: 'failed', reason: 'LOAD_FAILED', message: 'chunk 404' });
    expect(count(rig, 'pause')).toBe(0);
    expect(count(rig, 'resume')).toBe(0);
  });

  it('a scene the tracer cannot build fails with BUILD_FAILED and releases the device', async () => {
    const rig = makeRig({
      build: () => {
        throw new Error('too many textures');
      },
    });
    const outcome = await run(rig).done;
    expect(outcome).toEqual({ status: 'failed', reason: 'BUILD_FAILED', message: 'too many textures' });
    expect(count(rig, 'dispose')).toBe(1);
    expect(count(rig, 'resume')).toBe(1);
  });

  it('cancel after the end is harmless and resumes nothing twice', async () => {
    const rig = makeRig();
    const handle = run(rig);
    await handle.done;
    await handle.cancel();
    await handle.cancel();
    expect(count(rig, 'resume')).toBe(1);
    expect(count(rig, 'dispose')).toBe(1);
  });

  it('exposure is applied to the stored picture at paint time: the slider changes pixels without any new sample, and png() uses the encoder', async () => {
    const rig = makeRig();
    const handle = run(rig);
    await handle.done;
    const samplesBefore = count(rig, 'sample');
    const dark = handle.rgba(-2)!;
    const mid = handle.rgba(0)!;
    const bright = handle.rgba(2)!;
    expect([dark.width, dark.height]).toEqual([W, H]);
    expect(dark.data[0]!).toBeLessThan(mid.data[0]!);
    expect(mid.data[0]!).toBeLessThan(bright.data[0]!);
    expect(count(rig, 'sample')).toBe(samplesBefore);
    const blob = await handle.png(0);
    expect(blob.type).toBe('image/png');
    expect(rig.deps.encodePng).toHaveBeenCalledTimes(1);
    expect(vi.mocked(rig.deps.encodePng).mock.calls[0]![0].width).toBe(W);
  });

  it('png() rejects while there is no picture', async () => {
    const rig = makeRig({ capability: { ok: false, reason: 'PHONE' } });
    const handle = run(rig);
    await handle.done;
    await expect(handle.png(0)).rejects.toThrow('NO_PICTURE');
  });

  it('cancel does not wait for a GPU job that never finishes: it lands at once through the cancel race, with the frame loop back', async () => {
    const box: { handle?: RenderHandle } = {};
    const rig = makeRig({ sample: (_r, n) => (n === 2 ? new Promise<void>(() => {}) : undefined) });
    const handle = (box.handle = run(rig));
    await until(() => count(rig, 'sample') === 2);
    await handle.cancel();
    expect(await handle.done).toEqual({ status: 'cancelled' });
    expect(count(rig, 'resume')).toBe(1);
    expect(count(rig, 'dispose')).toBe(1);
    expect(count(rig, 'release')).toBe(1);
  });

  it('a cancel while the device request is pending is honoured, and the device that arrives late is released', async () => {
    let finish!: (r: OpenTracerResult) => void;
    const rig = makeRig();
    const module: RenderTracerModule = { openTracer: () => new Promise<OpenTracerResult>((resolve) => (finish = resolve)) };
    rig.deps.loadTracer = async () => module;
    const handle = run(rig);
    await until(() => count(rig, 'pause') === 1);
    await handle.cancel();
    expect(await handle.done).toEqual({ status: 'cancelled' });
    expect(count(rig, 'resume')).toBe(1);
    finish({ ok: true, tracer: rig.tracer });
    await until(() => count(rig, 'dispose') >= 1);
    expect(count(rig, 'build')).toBe(0);
  });

  it('a device that will not even dispose is force-released after the named timeout: the frame loop and the hand-over come back', async () => {
    vi.useFakeTimers();
    try {
      const rig = makeRig({ sample: (_r, n) => (n === 2 ? new Promise<void>(() => {}) : undefined) });
      vi.mocked(rig.tracer.dispose).mockImplementation(() => new Promise<void>(() => {}));
      const handle = run(rig);
      await vi.advanceTimersByTimeAsync(10);
      expect(count(rig, 'sample')).toBe(2);
      const cancelled = handle.cancel();
      await vi.advanceTimersByTimeAsync(CANCEL_RELEASE_MS - 100);
      expect(count(rig, 'resume')).toBe(0);
      await vi.advanceTimersByTimeAsync(200);
      await cancelled;
      expect(count(rig, 'resume')).toBe(1);
      expect(count(rig, 'release')).toBe(1);
      expect(handle.progress().phase).toBe('cancelled');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a background tab pauses sampling, says so, and the hidden time does not count against the time cap', async () => {
    let hiddenChecks = 0;
    const seen: boolean[] = [];
    const rig = makeRig({
      step: 100,
      stepMs: 1000,
      hidden: () => {
        hiddenChecks++;
        return hiddenChecks <= 40; // hidden for 40 polls (250 ms each = 10 s of wall clock)
      },
    });
    rig.options.onProgress = (p) => seen.push(p.waiting);
    const handle = run(rig);
    const outcome = await handle.done;
    expect(outcome).toMatchObject({ status: 'done' });
    expect(seen).toContain(true);
    expect(seen.at(-1)).toBe(false);
    expect(handle.progress().seconds).toBeLessThan(10); // 4 samples of 1 s; the 10 s hidden are not in it
    expect(count(rig, 'sample')).toBeGreaterThanOrEqual(4);
  });

  it('a stop while the tab is hidden does not wait for it to come back', async () => {
    const box: { handle?: RenderHandle } = {};
    const rig = makeRig({ hidden: () => true });
    rig.deps.sleep = async () => {
      box.handle?.stop();
    };
    const handle = (box.handle = run(rig));
    expect(await handle.done).toMatchObject({ status: 'done' });
  });
});

/**
 * S7-07c Part B: the night law in the session. A 16 × 8 picture: a wall (left 12 columns) and a dark night window (right 4).
 * The fake tracer's `keySamples` puts a shell sample on every wall pixel (albedo 0.5).
 */
describe('S7-07c night exposure in the session', () => {
  const NW = 16;
  const NH = 8;
  const night = (wall: number): Float32Array => {
    const data = new Float32Array(NW * NH * 4);
    for (let i = 0; i < NW * NH; i++) data.set(i % NW < 12 ? [wall, wall, wall, 1] : [0.006, 0.006, 0.008, 1], i * 4);
    return data;
  };
  const wallSamples = (): KeySamples => {
    const pixels: number[] = [];
    for (let y = 0; y < NH; y++) for (let x = 0; x < 12; x++) pixels.push(y * NW + x);
    const n = pixels.length;
    return { count: n, rays: NW * NH, pixel: Uint32Array.from(pixels), albedo: new Float32Array(n * 3).fill(0.5), weight: new Float32Array(n).fill(1), flags: new Uint8Array(n).fill(KEY_SAMPLE_SHELL) };
  };
  /** A rig whose pictures are `night(level)`; `keySamples` as given (undefined = the tracer has none). */
  const nightRig = (levels: { raw: number; denoised: number }, keySamples: ((grid: KeySampleGrid) => KeySamples) | undefined, session: Partial<StartRenderOptions> = { night: true }) => {
    const rig = makeRig({ step: 400, session: { width: NW, height: NH, ...session }, denoise: async () => night(levels.denoised) });
    rig.tracer.readHdr = vi.fn(async () => night(levels.raw));
    if (keySamples) rig.tracer.keySamples = vi.fn(keySamples);
    return rig;
  };
  const final = (level: number): HdrImage => sanitizeHdr({ data: night(level), width: NW, height: NH });

  it('night: the key rays are cast once, after build, on the output grid; the picture uses the shell law; EV and the PNG apply on top', async () => {
    const rig = nightRig({ raw: 2, denoised: 2 }, () => wallSamples());
    const handle = run(rig);
    expect(handle.exposureInfo()).toBeNull();
    expect(await handle.done).toMatchObject({ status: 'done' });
    expect(rig.tracer.keySamples).toHaveBeenCalledTimes(1);
    expect(rig.tracer.keySamples).toHaveBeenCalledWith({ width: NW, height: NH, cols: NW, rows: NH });
    expect((rig.tracer.build as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]!).toBeLessThan((rig.tracer.keySamples as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]!);
    const expected = pictureExposure(final(2), true, wallSamples());
    const info = handle.exposureInfo()!;
    expect(info).toEqual(expected);
    expect(info).toMatchObject({ mode: 'night', source: 'shell', samples: 96 });
    // 2 nits on albedo 0.5 is ~12.6 lx at the box mean of the inner wall: a dim room, share well under 1.
    expect(info.share).toBeLessThan(0.3);
    expect(Array.from(handle.rgba(0)!.data)).toEqual(Array.from(tonemapToRgba8(final(2), exposureScale(info.exposure, 0))));
    expect(Array.from(handle.rgba(1)!.data)).toEqual(Array.from(tonemapToRgba8(final(2), info.exposure * 2)));
    // The export uses the same exposure (the share included).
    await handle.png(1);
    const encoded = (rig.deps.encodePng as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as { data: Uint8ClampedArray };
    expect(Array.from(encoded.data)).toEqual(Array.from(handle.rgba(1)!.data));
    // Against the day law on the same picture: the dark window no longer lifts the walls, and the share darkens them.
    expect(info.exposure).toBeLessThan(autoExposure(final(2)));
  });

  it('night exposure against an independently computed number: walls at 2 nits, albedo 0.5 → E = 4π lx, 0.18 · (4π/150)^0.7 / 2', async () => {
    // Samples only where the 3 × 3 box is all wall (x ≤ 10): L = 2 exactly. The dark window stays in the picture, so the
    // picture-wide `auto · share` would give a different (larger) number.
    const inner = (): KeySamples => {
      const pixels: number[] = [];
      for (let y = 0; y < NH; y++) for (let x = 0; x <= 10; x++) pixels.push(y * NW + x);
      const n = pixels.length;
      return { count: n, rays: NW * NH, pixel: Uint32Array.from(pixels), albedo: new Float32Array(n * 3).fill(0.5), weight: new Float32Array(n).fill(1), flags: new Uint8Array(n).fill(KEY_SAMPLE_SHELL) };
    };
    const rig = nightRig({ raw: 2, denoised: 2 }, () => inner());
    const handle = run(rig);
    await handle.done;
    const share = Math.pow((4 * Math.PI) / 150, 0.7);
    const info = handle.exposureInfo()!;
    expect(info.keyLux).toBeCloseTo(4 * Math.PI, 5);
    expect(info.shellLuminance).toBeCloseTo(2, 6);
    expect(info.share).toBeCloseTo(share, 6);
    expect(info.exposure).toBeCloseTo((0.18 * share) / 2, 7);
    expect(Math.abs(info.exposure - autoExposure(final(2)) * share)).toBeGreaterThan(0.01);
  });

  it('day (no night option): no key rays, exposure exactly as before', async () => {
    const rig = nightRig({ raw: 2, denoised: 2 }, () => wallSamples(), {});
    const handle = run(rig);
    await handle.done;
    expect(rig.tracer.keySamples).not.toHaveBeenCalled();
    expect(handle.exposureInfo()).toMatchObject({ mode: 'day', source: 'image', share: 1, exposure: autoExposure(final(2)) });
    expect(Array.from(handle.rgba(0)!.data)).toEqual(Array.from(tonemapToRgba8(final(2), autoExposure(final(2)))));
  });

  it('a tracer without keySamples (fake tracers) or one whose rays fail: the picture estimate, never share 1', async () => {
    for (const keySamples of [undefined, () => { throw new Error('raycast failed'); }]) {
      const rig = nightRig({ raw: 2, denoised: 2 }, keySamples as ((grid: KeySampleGrid) => KeySamples) | undefined);
      const handle = run(rig);
      expect(await handle.done).toMatchObject({ status: 'done' });
      const info = handle.exposureInfo()!;
      expect(info).toEqual(pictureExposure(final(2), true, null));
      expect(info.source).toBe('image');
      expect(info.share).not.toBe(1);
    }
  });

  it('each preview and the final picture recompute the exposure from their own pixels (the rays are cast once)', async () => {
    let level = 0.5;
    const seen: { version: number; keyLux: number | null }[] = [];
    const box: { handle?: RenderHandle } = {};
    const rig = makeRig({
      step: 10,
      stepMs: 400,
      session: {
        width: NW,
        height: NH,
        night: true,
        onProgress: (p) => {
          const info = box.handle?.exposureInfo();
          if (info && seen.at(-1)?.version !== p.previewVersion) seen.push({ version: p.previewVersion, keyLux: info.keyLux });
        },
      },
      denoise: async () => night(8),
    });
    rig.tracer.readHdr = vi.fn(async () => night((level *= 2)));
    rig.tracer.keySamples = vi.fn(() => wallSamples());
    box.handle = run(rig);
    await box.handle.done;
    expect(rig.tracer.keySamples).toHaveBeenCalledTimes(1);
    expect(seen.length).toBeGreaterThan(2);
    for (let i = 1; i < seen.length; i++) expect(seen[i]!.keyLux).not.toBe(seen[i - 1]!.keyLux);
    expect(box.handle.exposureInfo()).toEqual(pictureExposure(final(8), true, wallSamples()));
  });

  it('previews are firefly-clamped like the automatic exposure sees them; the share is the same for a noisier preview of the same light', async () => {
    const noisy = night(2);
    for (let i = 0; i < NW * NH; i += 7) if (i % NW < 12) noisy.set([2 * (1 + 0.1 * Math.sin(i)), 2, 2, 1], i * 4);
    const clean = pictureExposure(clampFireflies(sanitizeHdr({ data: night(2), width: NW, height: NH })), true, wallSamples());
    const rough = pictureExposure(clampFireflies(sanitizeHdr({ data: noisy, width: NW, height: NH })), true, wallSamples());
    expect(Math.abs(rough.share - clean.share) / clean.share).toBeLessThan(0.02);
    expect(Math.abs(rough.exposure - clean.exposure) / clean.exposure).toBeLessThan(0.02);
  });
});
