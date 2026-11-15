/**
 * 8i-1a spike: THE lazy chunk. Everything that imports 'three/webgpu', 'three-gpu-pathtracer', 'three-mesh-bvh' or 'oidn-webgpu'
 * lives here and is only reached through `import('./tracerChunk')`, so none of it can land in the editor's entry chunk.
 *
 * Runtime network: none by design. The tracer's WebGPU path has no fetch, worker or wasm (UVUnwrapper/xatlas belongs to the WebGL
 * tracer and is not imported from 'three-gpu-pathtracer/webgpu'); the denoiser weights are a bundled asset (`?url`, same origin).
 */
import {
  ACESFilmicToneMapping,
  Color,
  LinearSRGBColorSpace,
  MeshPhysicalMaterial,
  Mesh,
  NoToneMapping,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  RectAreaLight,
  Scene,
  SpotLight,
  WebGPURenderer,
  type Camera,
} from 'three/webgpu';
import { OIDNDenoiser, WebGPUPathTracer, type SampleCounts } from 'three-gpu-pathtracer/webgpu';
import { initUNetFromURL } from 'oidn-webgpu';
import weightsUrl from './weights/rt_hdr_alb_nrm.tza?url';
import {
  CAL,
  explainRatio,
  pointExpectation,
  rectEmitterRadiance,
  rectExpectation,
  spotCandela,
  spotExpectation,
  type CalibrationExpectation,
} from './photometry';
import { limitRows, requestSpikeDevice, type GpuAdapterLike, type GpuDeviceLike, type LimitRow } from './gpuLimits';
import { buildReferenceRoom, buildSkyTexture, disposeGraph, makeReferenceCamera } from './referenceRoom';

export const DENOISER_WEIGHTS_URL = weightsUrl;

// ───────────────────────────── session ─────────────────────────────

export interface TraceSession {
  renderer: WebGPURenderer;
  tracer: WebGPUPathTracer;
  device: GpuDeviceLike;
  adapter: GpuAdapterLike;
  canvas: HTMLCanvasElement;
  features: string[];
  limits: LimitRow[];
  gpuErrors: string[];
  deviceLost: string[];
  backendIsWebGPU: boolean;
  openMs: number;
  dispose(): Promise<void>;
}

type RendererWithBackend = WebGPURenderer & {
  backend: {
    isWebGPUBackend?: boolean;
    copyTextureToBuffer(texture: unknown, x: number, y: number, width: number, height: number, faceIndex: number): Promise<Float32Array>;
  };
};

/** Creates our own device (limits requested explicitly), a WebGPURenderer on it, and the path tracer. Throws if the backend fell back to WebGL. */
export async function openSession(width: number, height: number, mount: HTMLElement | null): Promise<TraceSession> {
  const t0 = performance.now();
  const { adapter, device, requested, features } = await requestSpikeDevice();
  const gpuErrors: string[] = [];
  const deviceLost: string[] = [];
  device.addEventListener('uncapturederror', (e) => gpuErrors.push(e.error?.message ?? 'unknown GPU error'));
  void device.lost.then((info) => {
    if (info.reason !== 'destroyed') deviceLost.push(`${info.reason ?? '?'}: ${info.message ?? ''}`);
  });

  const canvas = document.createElement('canvas');
  canvas.style.width = '100%';
  canvas.style.maxWidth = `${width}px`;
  canvas.style.height = 'auto';
  mount?.appendChild(canvas);

  // `device` is a WebGPURenderer backend parameter that the typings do not list.
  const renderer = new WebGPURenderer({ canvas, device, antialias: false, alpha: false } as ConstructorParameters<typeof WebGPURenderer>[0]);
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  renderer.setClearColor(0x000000, 1);
  renderer.toneMapping = NoToneMapping;
  // three's typings say the handler gets a string; the WebGPU backend actually passes an info object, so accept both.
  renderer.onError = ((info: unknown) => {
    gpuErrors.push(`renderer: ${typeof info === 'string' ? info : ((info as { message?: string } | null)?.message ?? 'error')}`);
  }) as (errorMessage: string) => void;
  await renderer.init();
  const backendIsWebGPU = Boolean((renderer as RendererWithBackend).backend.isWebGPUBackend);
  if (!backendIsWebGPU) {
    renderer.dispose();
    canvas.remove();
    device.destroy();
    throw new Error('WebGPURenderer fell back to the WebGL2 backend; the tracer needs the WebGPU backend');
  }

  const tracer = new WebGPUPathTracer(renderer);
  // Still-image settings: no low-resolution preview, no fade, size follows the renderer, no clamping that would bias the calibration.
  tracer.dynamicLowRes = false;
  tracer.renderDelay = 0;
  tracer.fadeDuration = 0;
  tracer.minSamples = 0;
  tracer.clampIndirect = 0;
  tracer.clampDirect = 0;

  const session: TraceSession = {
    renderer,
    tracer,
    device,
    adapter,
    canvas,
    features,
    limits: limitRows(adapter, requested, device),
    gpuErrors,
    deviceLost,
    backendIsWebGPU,
    openMs: performance.now() - t0,
    async dispose() {
      try {
        tracer.dispose();
      } catch (e) {
        gpuErrors.push(`tracer.dispose: ${String(e)}`);
      }
      try {
        renderer.dispose();
      } catch (e) {
        gpuErrors.push(`renderer.dispose: ${String(e)}`);
      }
      canvas.remove();
      try {
        device.destroy(); // the device is ours (handed to the renderer), so three does not own it
      } catch (e) {
        gpuErrors.push(`device.destroy: ${String(e)}`);
      }
    },
  };
  return session;
}

// ───────────────────────────── accumulate + readback ─────────────────────────────

export interface AccumulateResult {
  firstSampleMs: number;
  elapsedMs: number;
  counts: SampleCounts;
  /** Seconds per sample over the steady part (after the first call), counted from the average samples per pixel. */
  secondsPerSample: number | null;
  timeline: { tMs: number; min: number; avg: number }[];
}

const nextTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function accumulate(
  session: TraceSession,
  opts: { targetMinSamples: number; maxMs: number; batch?: number },
): Promise<AccumulateResult> {
  const { tracer, device } = session;
  const batch = opts.batch ?? 2;
  const tFirst = performance.now();
  tracer.renderSample();
  await device.queue.onSubmittedWorkDone();
  const firstSampleMs = performance.now() - tFirst;

  const t0 = performance.now();
  const timeline: AccumulateResult['timeline'] = [];
  let lastCheck = t0;
  while (performance.now() - t0 < opts.maxMs) {
    for (let i = 0; i < batch; i++) tracer.renderSample();
    await device.queue.onSubmittedWorkDone();
    await nextTick();
    const now = performance.now();
    if (now - lastCheck >= 1000) {
      lastCheck = now;
      const sampled = await tracer.getSampleCountsAsync();
      timeline.push({ tMs: Math.round(now - t0), min: sampled.min, avg: Number(sampled.avg.toFixed(2)) });
      if (sampled.min >= opts.targetMinSamples) break;
    }
  }
  await device.queue.onSubmittedWorkDone();
  const counts = await tracer.getSampleCountsAsync();
  const elapsedMs = performance.now() - t0;
  return {
    firstSampleMs,
    elapsedMs,
    counts,
    secondsPerSample: counts.avg > 0 ? elapsedMs / 1000 / counts.avg : null,
    timeline,
  };
}

/** Reads a w x h block of the tracer's float RGBA output (rows top down) into a tight Float32Array (the GPU copy pads rows to 256 bytes). */
export async function readBlock(session: TraceSession, x: number, y: number, w: number, h: number): Promise<Float32Array> {
  const target = session.tracer.target;
  if (!target) throw new Error('the tracer has no output target yet');
  await session.device.queue.onSubmittedWorkDone();
  const padded = await (session.renderer as RendererWithBackend).backend.copyTextureToBuffer(target, x, y, w, h, 0);
  const rowFloats = w * 4;
  const strideFloats = Math.ceil((rowFloats * 4) / 256) * 64;
  const out = new Float32Array(w * h * 4);
  for (let row = 0; row < h; row++) out.set(padded.subarray(row * strideFloats, row * strideFloats + rowFloats), row * rowFloats);
  return out;
}

function stats(block: Float32Array): { mean: [number, number, number]; luminanceMean: number; luminanceStd: number; nonFinite: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  let nonFinite = 0;
  const lum: number[] = [];
  for (let i = 0; i < block.length; i += 4) {
    const pr = block[i]!;
    const pg = block[i + 1]!;
    const pb = block[i + 2]!;
    if (!Number.isFinite(pr) || !Number.isFinite(pg) || !Number.isFinite(pb)) {
      nonFinite++;
      continue;
    }
    r += pr;
    g += pg;
    b += pb;
    n++;
    lum.push(0.2126 * pr + 0.7152 * pg + 0.0722 * pb);
  }
  const lm = n ? lum.reduce((a, v) => a + v, 0) / n : 0;
  const variance = n ? lum.reduce((a, v) => a + (v - lm) * (v - lm), 0) / n : 0;
  return { mean: [n ? r / n : 0, n ? g / n : 0, n ? b / n : 0], luminanceMean: lm, luminanceStd: Math.sqrt(variance), nonFinite };
}

// ───────────────────────────── calibration ─────────────────────────────

export type LightKind = 'point' | 'spot' | 'rect';

export interface CalibrationResult {
  kind: LightKind;
  supported: boolean;
  error?: string;
  threeUnitsPassed: string;
  threePowerSetterEquivalent: string;
  expected: CalibrationExpectation | null;
  measuredRadiance: number | null;
  measuredRgb: [number, number, number] | null;
  blockLuminanceStdRelative: number | null;
  ratioMeasuredOverExpected: number | null;
  constantExplained: string | null;
  within10Percent: boolean | null;
  samples: { minPerPixel: number; avgPerPixel: number };
  elapsedMs: number;
  rectOrientationTried?: string[];
  gpuErrors: string[];
}

function whiteFloor(): Mesh {
  const mat = new MeshPhysicalMaterial({ roughness: 1, metalness: 0, specularIntensity: 0 });
  // setRGB with an explicit linear space: a hex colour would be read as sRGB (0.8 -> 0.6 linear).
  mat.color.setRGB(CAL.albedo, CAL.albedo, CAL.albedo, LinearSRGBColorSpace);
  const floor = new Mesh(new PlaneGeometry(CAL.floorSize, CAL.floorSize), mat);
  floor.rotation.x = -Math.PI / 2;
  return floor;
}

function buildCalibrationScene(kind: LightKind, rectDown: boolean): { scene: Scene; camera: PerspectiveCamera; units: string; threePower: string; expected: CalibrationExpectation } {
  const scene = new Scene();
  scene.background = null;
  scene.environment = null;
  scene.add(whiteFloor());
  const white = new Color(1, 1, 1);
  let units: string;
  let threePower: string;
  let expected: CalibrationExpectation;
  if (kind === 'point') {
    const cd = CAL.lumens / (4 * Math.PI);
    const light = new PointLight(white, cd, 0, 2);
    light.position.set(0, CAL.lightHeight, 0);
    scene.add(light);
    units = `PointLight.intensity = ${cd.toFixed(4)} (candela = 1000 lm / 4 pi), distance 0, decay 2`;
    threePower = `light.power would be ${(light.intensity * 4 * Math.PI).toFixed(2)} lm (three: power = 4 pi * intensity)`;
    expected = pointExpectation();
  } else if (kind === 'spot') {
    const cd = spotCandela();
    const half = (CAL.spotFullAngleDeg / 2) * (Math.PI / 180);
    const light = new SpotLight(white, cd, 0, half, 0.1, 2);
    light.position.set(0, CAL.lightHeight, 0);
    light.target.position.set(0, 0, 0);
    scene.add(light, light.target);
    units = `SpotLight.intensity = ${cd.toFixed(4)} (candela, uniform 60 deg full cone), angle ${half.toFixed(4)} rad (half angle), penumbra 0.1`;
    threePower = `three's own power setter would give intensity = 1000/pi = ${(1000 / Math.PI).toFixed(2)} cd (power = pi * intensity), NOT the uniform-cone value`;
    expected = spotExpectation();
  } else {
    const le = rectEmitterRadiance();
    const light = new RectAreaLight(white, le, CAL.rectSide, CAL.rectSide);
    light.position.set(0, CAL.lightHeight, 0);
    light.rotation.x = rectDown ? -Math.PI / 2 : Math.PI / 2; // the tracer emits towards local -Z
    scene.add(light);
    units = `RectAreaLight.intensity = ${le.toFixed(3)} (nit = 1000 lm / (pi * 0.36 m2)), 0.6 x 0.6 m, rotation.x = ${rectDown ? '-' : '+'}pi/2`;
    threePower = `light.power would be ${(light.intensity * light.width * light.height * Math.PI).toFixed(2)} lm (three: power = intensity * w * h * pi)`;
    expected = rectExpectation();
  }
  const camera = new PerspectiveCamera(8, 1, 0.1, 20);
  camera.position.set(0, 3.5, 0);
  camera.up.set(0, 0, -1); // looking straight down: the default up vector would be parallel to the view direction
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  return { scene, camera, units, threePower, expected };
}

async function calibrateOnce(kind: LightKind, rectDown: boolean, size: number, targetSamples: number, maxMs: number, mount: HTMLElement | null): Promise<CalibrationResult> {
  const t0 = performance.now();
  const empty: CalibrationResult = {
    kind,
    supported: true,
    threeUnitsPassed: '',
    threePowerSetterEquivalent: '',
    expected: null,
    measuredRadiance: null,
    measuredRgb: null,
    blockLuminanceStdRelative: null,
    ratioMeasuredOverExpected: null,
    constantExplained: null,
    within10Percent: null,
    samples: { minPerPixel: 0, avgPerPixel: 0 },
    elapsedMs: 0,
    gpuErrors: [],
  };
  const session = await openSession(size, size, mount);
  try {
    const { scene, camera, units, threePower, expected } = buildCalibrationScene(kind, rectDown);
    empty.threeUnitsPassed = units;
    empty.threePowerSetterEquivalent = threePower;
    empty.expected = expected;
    session.tracer.setScene(scene, camera);
    const acc = await accumulate(session, { targetMinSamples: targetSamples, maxMs });
    const half = 8;
    const block = await readBlock(session, size / 2 - half, size / 2 - half, half * 2, half * 2);
    const s = stats(block);
    const measured = (s.mean[0] + s.mean[1] + s.mean[2]) / 3;
    empty.measuredRadiance = measured;
    empty.measuredRgb = s.mean;
    empty.blockLuminanceStdRelative = s.luminanceMean > 0 ? s.luminanceStd / s.luminanceMean : null;
    empty.ratioMeasuredOverExpected = expected.radiance > 0 ? measured / expected.radiance : null;
    empty.constantExplained = empty.ratioMeasuredOverExpected !== null ? explainRatio(empty.ratioMeasuredOverExpected) : null;
    empty.within10Percent = empty.ratioMeasuredOverExpected !== null ? Math.abs(empty.ratioMeasuredOverExpected - 1) <= 0.1 : null;
    empty.samples = { minPerPixel: acc.counts.min, avgPerPixel: Number(acc.counts.avg.toFixed(1)) };
    empty.gpuErrors = [...session.gpuErrors];
    return empty;
  } catch (e) {
    empty.error = e instanceof Error ? e.message : String(e);
    empty.gpuErrors = [...session.gpuErrors];
    return empty;
  } finally {
    await session.dispose();
    empty.elapsedMs = Math.round(performance.now() - t0);
  }
}

export async function calibrate(kind: LightKind, mount: HTMLElement | null, size = 256, targetSamples = 512, maxMs = 45_000): Promise<CalibrationResult> {
  const first = await calibrateOnce(kind, true, size, targetSamples, maxMs, mount);
  if (kind !== 'rect') return first;
  first.rectOrientationTried = ['rotation.x = -pi/2 (emitting down)'];
  // A rect that reads back ~0 may simply face the wrong way, so try the other orientation once and say so.
  if (first.error || (first.measuredRadiance !== null && first.expected && first.measuredRadiance < first.expected.radiance * 0.01)) {
    const second = await calibrateOnce(kind, false, size, targetSamples, maxMs, mount);
    second.rectOrientationTried = [...first.rectOrientationTried, 'rotation.x = +pi/2 (retry because the first read ~0)'];
    return second;
  }
  return first;
}

// ───────────────────────────── reference room ─────────────────────────────

export interface RoomRenderOptions {
  width: number;
  height: number;
  maxMs: number;
  frameBudget: number;
  withSky: boolean;
  denoise: boolean;
  mount: HTMLElement | null;
  onProgress?: (message: string) => void;
  onImage: (label: string, dataUrl: string) => void;
}

export interface RoomRenderResult {
  error?: string;
  size: [number, number];
  frameBudget: number;
  withSky: boolean;
  openMs: number;
  setSceneMs: number | null;
  firstSampleMs: number | null;
  accumulateMs: number | null;
  samplesMinPerPixel: number | null;
  samplesAvgPerPixel: number | null;
  secondsPerSample: number | null;
  timeline: AccumulateResult['timeline'];
  image: { logAverageLuminance: number; meanLuminance: number; maxLuminance: number; nonFinitePixels: number; exposureUsed: number } | null;
  denoise: {
    attempted: boolean;
    firstPassMs: number | null;
    secondPassMs: number | null;
    weightsUrl: string;
    weightsFetchMs: number | null;
    weightsBytes: number | null;
    ok: boolean;
    error?: string;
  };
  gpuErrors: string[];
  deviceLost: string[];
  limits: LimitRow[];
  features: string[];
}

function aces(x: number): number {
  // Narkowicz ACES fit, for the CPU rendition of the float buffer.
  return Math.min(1, Math.max(0, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)));
}
const oetf = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

function floatToDataUrl(data: Float32Array, w: number, h: number, exposure: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    for (let c = 0; c < 3; c++) {
      const v = data[i * 4 + c]!;
      const mapped = Number.isFinite(v) ? oetf(aces(v * exposure)) : 0;
      img.data[i * 4 + c] = Math.round(mapped * 255);
    }
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.92);
}

/** Copies the WebGPU canvas into a 2D canvas in the SAME task as the render that drew it (the swap-chain texture expires after the task). */
function captureCanvas(session: TraceSession): string {
  const c = document.createElement('canvas');
  c.width = session.canvas.width;
  c.height = session.canvas.height;
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(session.canvas, 0, 0);
  return c.toDataURL('image/jpeg', 0.92);
}

function weightsTiming(): { fetchMs: number | null; bytes: number | null } {
  const entry = performance.getEntriesByType('resource').find((e) => e.name.includes('rt_hdr_alb_nrm')) as PerformanceResourceTiming | undefined;
  return entry ? { fetchMs: Math.round(entry.duration), bytes: entry.encodedBodySize || entry.transferSize || null } : { fetchMs: null, bytes: null };
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const t0 = performance.now();
  while (!predicate()) {
    if (performance.now() - t0 > timeoutMs) return false;
    await new Promise((r) => setTimeout(r, 40));
  }
  return true;
}

export async function renderRoom(opts: RoomRenderOptions): Promise<RoomRenderResult> {
  const result: RoomRenderResult = {
    size: [opts.width, opts.height],
    frameBudget: opts.frameBudget,
    withSky: opts.withSky,
    openMs: 0,
    setSceneMs: null,
    firstSampleMs: null,
    accumulateMs: null,
    samplesMinPerPixel: null,
    samplesAvgPerPixel: null,
    secondsPerSample: null,
    timeline: [],
    image: null,
    denoise: { attempted: false, firstPassMs: null, secondPassMs: null, weightsUrl: weightsUrl, weightsFetchMs: null, weightsBytes: null, ok: false },
    gpuErrors: [],
    deviceLost: [],
    limits: [],
    features: [],
  };
  const session = await openSession(opts.width, opts.height, opts.mount);
  const group = buildReferenceRoom();
  const scene = new Scene();
  scene.add(group);
  const sky = opts.withSky ? buildSkyTexture() : null;
  if (sky) {
    scene.environment = sky;
    scene.background = sky;
  }
  const camera: Camera = makeReferenceCamera(opts.width / opts.height);
  const rejections: string[] = [];
  const onRejection = (e: PromiseRejectionEvent) => rejections.push(String(e.reason instanceof Error ? e.reason.message : e.reason));
  window.addEventListener('unhandledrejection', onRejection);
  try {
    result.openMs = Math.round(session.openMs);
    result.limits = session.limits;
    result.features = session.features;
    session.tracer.frameBudget = opts.frameBudget;
    scene.updateMatrixWorld(true);

    opts.onProgress?.('building BVH and tracer scene');
    const tScene = performance.now();
    session.tracer.setScene(scene, camera);
    result.setSceneMs = Math.round(performance.now() - tScene);

    opts.onProgress?.(`accumulating samples for up to ${Math.round(opts.maxMs / 1000)} s`);
    const acc = await accumulate(session, { targetMinSamples: Number.POSITIVE_INFINITY, maxMs: opts.maxMs });
    result.firstSampleMs = Math.round(acc.firstSampleMs);
    result.accumulateMs = Math.round(acc.elapsedMs);
    result.samplesMinPerPixel = acc.counts.min;
    result.samplesAvgPerPixel = Number(acc.counts.avg.toFixed(2));
    result.secondsPerSample = acc.secondsPerSample === null ? null : Number(acc.secondsPerSample.toFixed(3));
    result.timeline = acc.timeline;

    // Whole float output: statistics, auto exposure (key 0.18 on the log-average luminance), and a CPU tone-mapped rendition.
    const full = await readBlock(session, 0, 0, opts.width, opts.height);
    let logSum = 0;
    let lumSum = 0;
    let lumMax = 0;
    let nonFinite = 0;
    for (let i = 0; i < opts.width * opts.height; i++) {
      const l = 0.2126 * full[i * 4]! + 0.7152 * full[i * 4 + 1]! + 0.0722 * full[i * 4 + 2]!;
      if (!Number.isFinite(l)) {
        nonFinite++;
        continue;
      }
      logSum += Math.log(1e-4 + l);
      lumSum += l;
      lumMax = Math.max(lumMax, l);
    }
    const count = Math.max(1, opts.width * opts.height - nonFinite);
    const logAvg = Math.exp(logSum / count) - 1e-4;
    const exposure = logAvg > 0 ? 0.18 / logAvg : 1;
    result.image = { logAverageLuminance: logAvg, meanLuminance: lumSum / count, maxLuminance: lumMax, nonFinitePixels: nonFinite, exposureUsed: exposure };
    opts.onImage('undenoised, CPU tone map of the float buffer', floatToDataUrl(full, opts.width, opts.height, exposure));

    // The same through the tracer's own blit (GPU tone mapping), copied out in the same task as the draw.
    session.renderer.toneMapping = ACESFilmicToneMapping;
    session.renderer.toneMappingExposure = exposure;
    session.tracer.pause = true;
    session.tracer.renderSample();
    opts.onImage('undenoised, tracer blit with renderer tone mapping', captureCanvas(session));

    if (opts.denoise) {
      result.denoise.attempted = true;
      opts.onProgress?.('denoising (OIDN on WebGPU, self-hosted weights)');
      const denoiser = new OIDNDenoiser({ initUNetFromURL, auxWeightsUrl: weightsUrl, useAuxiliaryBuffers: true });
      try {
        session.tracer.setDenoiser(denoiser);
        const target = session.tracer.target;
        if (!target) throw new Error('no tracer target to denoise');
        const run = async (): Promise<number> => {
          const t = performance.now();
          denoiser.update(target); // renders albedo + normal guides, then runs the tiled network (progress over several frames)
          const done = await waitFor(() => denoiser.complete || rejections.length > 0, 60_000);
          await session.device.queue.onSubmittedWorkDone();
          if (!done) throw new Error('denoise did not complete within 60 s');
          if (!denoiser.complete) throw new Error(`denoise failed: ${rejections.join(' | ')}`);
          return performance.now() - t;
        };
        result.denoise.firstPassMs = Math.round(await run());
        session.tracer.renderSample(); // paused: blits the denoised texture instead of the raw one
        opts.onImage('denoised (OIDN rt_hdr_alb_nrm), tracer blit', captureCanvas(session));
        denoiser.reset();
        result.denoise.secondPassMs = Math.round(await run()); // weights and network now cached: steady-state cost
        result.denoise.ok = true;
      } catch (e) {
        result.denoise.error = e instanceof Error ? e.message : String(e);
      }
      const timing = weightsTiming();
      result.denoise.weightsFetchMs = timing.fetchMs;
      result.denoise.weightsBytes = timing.bytes;
    }
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e);
  } finally {
    window.removeEventListener('unhandledrejection', onRejection);
    result.gpuErrors = [...session.gpuErrors, ...rejections.map((r) => `unhandled rejection: ${r}`)];
    result.deviceLost = [...session.deviceLost];
    await session.dispose();
    disposeGraph(group);
    sky?.dispose();
  }
  return result;
}

// ───────────────────────────── open / close cycle ─────────────────────────────

export interface CycleResult {
  index: number;
  ok: boolean;
  error?: string;
  totalMs: number;
  openMs: number;
  setSceneMs: number;
  renderMs: number;
  samplesAvg: number;
  gpuErrors: string[];
  heapUsedMb: number | null;
}

export function heapUsedMb(): number | null {
  const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return mem ? Number((mem.usedJSHeapSize / 1048576).toFixed(1)) : null;
}

/** One open/close cycle: a fresh device + renderer + tracer + scene, 8 samples, everything disposed. */
export async function runCycle(index: number, mount: HTMLElement | null, withSky: boolean): Promise<CycleResult> {
  const t0 = performance.now();
  const res: CycleResult = { index, ok: false, totalMs: 0, openMs: 0, setSceneMs: 0, renderMs: 0, samplesAvg: 0, gpuErrors: [], heapUsedMb: null };
  const w = 320;
  const h = 180;
  const session = await openSession(w, h, mount);
  const group = buildReferenceRoom();
  const scene = new Scene();
  scene.add(group);
  const sky = withSky ? buildSkyTexture() : null;
  if (sky) {
    scene.environment = sky;
    scene.background = sky;
  }
  try {
    res.openMs = Math.round(session.openMs);
    session.tracer.frameBudget = w * h;
    const camera = makeReferenceCamera(w / h);
    scene.updateMatrixWorld(true);
    const tScene = performance.now();
    session.tracer.setScene(scene, camera);
    res.setSceneMs = Math.round(performance.now() - tScene);
    const tRender = performance.now();
    const acc = await accumulate(session, { targetMinSamples: 8, maxMs: 15_000, batch: 1 });
    res.renderMs = Math.round(performance.now() - tRender);
    res.samplesAvg = Number(acc.counts.avg.toFixed(1));
    res.ok = acc.counts.min >= 1;
  } catch (e) {
    res.error = e instanceof Error ? e.message : String(e);
  } finally {
    res.gpuErrors = [...session.gpuErrors];
    await session.dispose();
    disposeGraph(group);
    sky?.dispose();
    res.totalMs = Math.round(performance.now() - t0);
    res.heapUsedMb = heapUsedMb();
  }
  return res;
}
