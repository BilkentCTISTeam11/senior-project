import { getGpu, limitRows, requestSpikeDevice, type LimitRow } from './gpuLimits';
import type * as TracerChunk from './tracerChunk';
import type { CalibrationResult, CycleResult, RoomRenderResult } from './tracerChunk';

/**
 * 8i-1a spike orchestration. Runs in the main page chunk: it only ever reaches the tracer through `import('./tracerChunk')`.
 * Writes a JSON result object that `RenderSpikePage` mirrors into `window.__renderSpike` and `<pre id="render-spike-result">`.
 */

export interface StandInControl {
  canvas: HTMLCanvasElement;
  setFrameloop(mode: 'always' | 'never'): void;
  /** Frames drawn since the stand-in mounted. */
  frames(): number;
  /** Average frame rate over the next `ms` milliseconds (the loop must be running). */
  measureFps(ms: number): Promise<number>;
  contextLostCount(): number;
  contextRestoredCount(): number;
}

export interface SpikeOptions {
  seconds: number;
  cycles: number;
  frameBudget: number;
  withSky: boolean;
  denoise: boolean;
  width: number;
  height: number;
}

export interface SpikeHooks {
  standIn: StandInControl;
  mount: HTMLElement | null;
  options: SpikeOptions;
  status(message: string): void;
  publish(result: SpikeResult): void;
  setImage(label: string, dataUrl: string): void;
  clearImages(): void;
}

export interface SpikeResult {
  spike: '8i-1a';
  startedAt: string;
  finishedAt: string | null;
  page: { url: string; userAgent: string; origin: string };
  options: SpikeOptions;
  steps: string[];
  capability: Record<string, unknown> | null;
  chunk: { ok: boolean; loadMs: number | null; error?: string; chunkResources: { name: string; transferBytes: number; encodedBytes: number; ms: number }[]; note: string } | null;
  calibration: Partial<Record<'point' | 'spot' | 'rect', CalibrationResult>>;
  room: RoomRenderResult | null;
  cycles: {
    requested: number;
    completed: number;
    perCycle: CycleResult[];
    webglContextLostEvents: number;
    webglContextRestoredEvents: number;
    standInFpsBefore: number | null;
    standInFpsAfter2s: number | null;
    fpsRecovered: boolean | null;
    standInFramesAfter: number | null;
    heapUsedMbBefore: number | null;
    heapUsedMbAfter: number | null;
    error?: string;
  } | null;
  network: {
    /** Requests to another origin made during the run. */
    thirdPartyRequests: string[];
    thirdPartyBeforeRun?: string[];
    sameOriginResourceCount: number;
    observedResourceCount: number;
    /** The denoiser weights fetch: positive evidence that the weights came from this origin. */
    weightsRequest: { url: string; sameOrigin: boolean; bytes: number | null; ms: number } | null;
    error?: string;
  } | null;
  errors: { step: string; message: string }[];
  gates: Record<string, boolean | null>;
  externalGatesPending: string[];
  go: boolean | null;
  reasons: string[];
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function heap(): number | null {
  const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return mem ? Number((mem.usedJSHeapSize / 1048576).toFixed(1)) : null;
}

function isForeign(name: string): boolean {
  try {
    return new URL(name).origin !== location.origin;
  } catch {
    return true;
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function runSpike(hooks: SpikeHooks): Promise<SpikeResult> {
  const { standIn, mount, options } = hooks;
  // The Resource Timing buffer holds 250 entries by default and the dev server's unbundled module graph fills it before the run starts,
  // after which nothing new is recorded (the tracer chunk, the weights fetch and any third-party request would all be invisible).
  // So: remember what the page already loaded, empty and enlarge the buffer, and collect through an observer as well.
  const beforeRun = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).map((e) => ({ name: e.name, foreign: isForeign(e.name) }));
  performance.clearResourceTimings();
  performance.setResourceTimingBufferSize(20000);
  const observed: PerformanceResourceTiming[] = [];
  const observer = new PerformanceObserver((list) => observed.push(...(list.getEntries() as PerformanceResourceTiming[])));
  observer.observe({ type: 'resource', buffered: false });
  const result: SpikeResult = {
    spike: '8i-1a',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    page: { url: location.href, userAgent: navigator.userAgent, origin: location.origin },
    options,
    steps: [],
    capability: null,
    chunk: null,
    calibration: {},
    room: null,
    cycles: null,
    network: null,
    errors: [],
    gates: {},
    externalGatesPending: [],
    go: null,
    reasons: [],
  };
  const step = (name: string) => {
    result.steps.push(name);
    hooks.status(name);
    console.log(`[render-spike] ${name}`);
    hooks.publish(result);
  };
  const fail = (stepName: string, e: unknown) => {
    const m = message(e);
    result.errors.push({ step: stepName, message: m });
    console.error(`[render-spike] ${stepName} failed: ${m}`);
  };
  /** The live R3F frame loop is stopped for the duration of `fn` and restarted afterwards, whatever happens. */
  const paused = async <T>(fn: () => Promise<T>): Promise<T> => {
    standIn.setFrameloop('never');
    try {
      return await fn();
    } finally {
      standIn.setFrameloop('always');
    }
  };
  hooks.clearImages();

  // a. capability ---------------------------------------------------------------------------------------------------
  step('a. capability: navigator.gpu, adapter, device limits requested and granted');
  try {
    const gpu = getGpu();
    const cap: Record<string, unknown> = { navigatorGpu: Boolean(gpu), secureContext: window.isSecureContext };
    if (gpu) {
      const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
      cap.adapter = Boolean(adapter);
      if (adapter) {
        cap.adapterVendor = adapter.info?.vendor ?? null;
        cap.adapterArchitecture = adapter.info?.architecture ?? null;
        cap.shaderF16 = adapter.features.has('shader-f16');
        cap.coreFeaturesAndLimits = adapter.features.has('core-features-and-limits');
        try {
          const { device, requested, features } = await requestSpikeDevice();
          const rows: LimitRow[] = limitRows(adapter, requested, device);
          cap.deviceCreated = true;
          cap.featuresRequested = features;
          cap.limits = rows;
          cap.allLimitsGrantedAsRequested = rows.every((r) => r.requested === null || r.granted === r.requested);
          cap.allLimitsMeetEstimatedMinimum = rows.every((r) => r.meetsEstimate);
          cap.estimatedMinimumNote = 'estimatedMin is our estimate for the wavefront kernels; the library documents no minimum. The first trace compiling without a GPU validation error is the real test.';
          device.destroy();
        } catch (e) {
          cap.deviceCreated = false;
          cap.deviceError = message(e);
        }
      }
    }
    result.capability = cap;
  } catch (e) {
    fail('capability', e);
  }
  hooks.publish(result);

  // b. lazy chunk ---------------------------------------------------------------------------------------------------
  step('b. lazy-load the tracer chunk');
  let chunk: typeof TracerChunk | null = null;
  const observedBeforeChunk = observed.length;
  try {
    const t0 = performance.now();
    chunk = await import('./tracerChunk');
    const loadMs = Math.round(performance.now() - t0);
    await wait(50); // the observer delivers entries asynchronously
    const fresh = observed.slice(observedBeforeChunk);
    result.chunk = {
      ok: true,
      loadMs,
      chunkResources: fresh.map((e) => ({ name: e.name.replace(location.origin, ''), transferBytes: e.transferSize, encodedBytes: e.encodedBodySize, ms: Math.round(e.duration) })),
      note: 'In `vite dev` this is many unbundled modules; the production chunk sizes come from the build report, not from this page.',
    };
  } catch (e) {
    result.chunk = { ok: false, loadMs: null, error: message(e), chunkResources: [], note: '' };
    fail('chunk', e);
  }
  hooks.publish(result);

  if (chunk) {
    const gpuUsable = result.capability?.deviceCreated === true;
    if (!gpuUsable) {
      result.errors.push({ step: 'c-e', message: 'no WebGPU device, tracer steps skipped' });
    } else {
      // c. calibration ------------------------------------------------------------------------------------------------
      for (const kind of ['point', 'spot', 'rect'] as const) {
        step(`c. calibration, ${kind} light, 256x256, up to 512 samples`);
        try {
          result.calibration[kind] = await paused(() => chunk!.calibrate(kind, mount));
        } catch (e) {
          fail(`calibration.${kind}`, e);
          result.calibration[kind] = {
            kind,
            supported: false,
            error: message(e),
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
        }
        hooks.publish(result);
      }

      // d. reference room -----------------------------------------------------------------------------------------------
      step(`d. reference room ${options.width}x${options.height}, up to ${options.seconds} s, then denoise`);
      try {
        result.room = await paused(() =>
          chunk!.renderRoom({
            width: options.width,
            height: options.height,
            maxMs: options.seconds * 1000,
            frameBudget: options.frameBudget,
            withSky: options.withSky,
            denoise: options.denoise,
            mount,
            onProgress: (m) => hooks.status(`d. ${m}`),
            onImage: (label, url) => hooks.setImage(label, url),
          }),
        );
      } catch (e) {
        fail('room', e);
      }
      hooks.publish(result);

      // e. open/close cycles --------------------------------------------------------------------------------------------
      step(`e. open/close cycle x${options.cycles}`);
      const cyc: NonNullable<SpikeResult['cycles']> = {
        requested: options.cycles,
        completed: 0,
        perCycle: [],
        webglContextLostEvents: 0,
        webglContextRestoredEvents: 0,
        standInFpsBefore: null,
        standInFpsAfter2s: null,
        fpsRecovered: null,
        standInFramesAfter: null,
        heapUsedMbBefore: heap(),
        heapUsedMbAfter: null,
      };
      result.cycles = cyc;
      try {
        await wait(300);
        cyc.standInFpsBefore = Number((await standIn.measureFps(2000)).toFixed(1));
        const lostBefore = standIn.contextLostCount();
        const restoredBefore = standIn.contextRestoredCount();
        hooks.publish(result);
        await paused(async () => {
          for (let i = 1; i <= options.cycles; i++) {
            hooks.status(`e. cycle ${i}/${options.cycles}`);
            try {
              const r = await chunk!.runCycle(i, mount, options.withSky);
              cyc.perCycle.push(r);
              if (r.ok) cyc.completed++;
            } catch (e) {
              cyc.perCycle.push({ index: i, ok: false, error: message(e), totalMs: 0, openMs: 0, setSceneMs: 0, renderMs: 0, samplesAvg: 0, gpuErrors: [], heapUsedMb: heap() });
              fail(`cycle ${i}`, e);
            }
            cyc.webglContextLostEvents = standIn.contextLostCount() - lostBefore;
            cyc.webglContextRestoredEvents = standIn.contextRestoredCount() - restoredBefore;
            hooks.publish(result);
          }
        });
        await wait(2000);
        const framesStart = standIn.frames();
        cyc.standInFpsAfter2s = Number((await standIn.measureFps(1000)).toFixed(1));
        cyc.standInFramesAfter = standIn.frames() - framesStart;
        cyc.fpsRecovered = cyc.standInFpsBefore !== null && cyc.standInFpsBefore > 0 ? cyc.standInFpsAfter2s >= cyc.standInFpsBefore * 0.8 : null;
        cyc.heapUsedMbAfter = heap();
      } catch (e) {
        cyc.error = message(e);
        fail('cycles', e);
      }
      hooks.publish(result);
    }
  }

  // network audit ---------------------------------------------------------------------------------------------------
  step('network audit: any resource from another origin?');
  await wait(100); // let the observer deliver the last entries
  observer.disconnect();
  try {
    const foreign = observed.filter((e) => isForeign(e.name));
    const weights = observed.find((e) => e.name.includes('rt_hdr_alb_nrm'));
    result.network = {
      thirdPartyRequests: foreign.map((e) => e.name),
      thirdPartyBeforeRun: beforeRun.filter((e) => e.foreign).map((e) => e.name),
      sameOriginResourceCount: observed.length - foreign.length,
      observedResourceCount: observed.length,
      weightsRequest: weights
        ? { url: weights.name.replace(location.origin, ''), sameOrigin: !isForeign(weights.name), bytes: weights.encodedBodySize || weights.transferSize || null, ms: Math.round(weights.duration) }
        : null,
    };
  } catch (e) {
    result.network = { thirdPartyRequests: [], sameOriginResourceCount: 0, observedResourceCount: 0, weightsRequest: null, error: message(e) };
    fail('network', e);
  }

  // f. gates --------------------------------------------------------------------------------------------------------
  step('f. go / no-go');
  const point = result.calibration.point;
  const spot = result.calibration.spot;
  const rect = result.calibration.rect;
  const cap = result.capability;
  const room = result.room;
  const cyc = result.cycles;
  const noGpuErrors = [point, spot, rect].every((c) => !c || c.gpuErrors.length === 0) && (room ? room.gpuErrors.length === 0 : false) && (cyc ? cyc.perCycle.every((c) => c.gpuErrors.length === 0) : false);
  const limitsAsRequested = cap ? cap.allLimitsGrantedAsRequested === true : false;
  result.gates = {
    webgpuDeviceWithRequestedLimits: cap ? cap.deviceCreated === true && limitsAsRequested : false,
    lazyChunkLoads: result.chunk?.ok === true,
    tracerProducedOutput: point?.measuredRadiance != null && Number.isFinite(point.measuredRadiance) && point.measuredRadiance > 0,
    pointLightCalibrationWithin10Percent: point?.within10Percent === true,
    noGpuValidationErrors: noGpuErrors,
    denoiseWorksWithSelfHostedWeights: room?.denoise.ok === true && result.network?.weightsRequest?.sameOrigin === true && result.network.thirdPartyRequests.length === 0,
    openCloseCyclesAllCompleted: cyc ? cyc.completed === cyc.requested : false,
    noWebglContextLostOnStandIn: cyc ? cyc.webglContextLostEvents === 0 : false,
    standInFrameRateRecovered: cyc?.fpsRecovered === true,
    noThirdPartyRequests: result.network ? result.network.observedResourceCount > 0 && result.network.thirdPartyRequests.length === 0 : false,
  };
  result.externalGatesPending = [
    'chunk size recorded: take it from the vite build report, not from this page',
    'main (entry) chunk contains no tracer code: grep the build output, not checkable in the page',
  ];
  const gateEntries = Object.entries(result.gates);
  result.go = gateEntries.every(([, v]) => v === true);
  result.reasons = [
    ...gateEntries.map(([k, v]) => `${v === true ? 'PASS' : 'FAIL'} ${k}`),
    `INFO limits vs our estimated minimum (not a gate, the library documents none): ${cap && cap.allLimitsMeetEstimatedMinimum === true ? 'all met' : 'some below the estimate, see capability.limits'}`,
    ...(spot ? [`INFO spot calibration ratio ${spot.ratioMeasuredOverExpected?.toFixed(3) ?? 'n/a'} (not a spec gate, but units must be settled before 8i-0 goldens)`] : []),
    ...(rect ? [`INFO rect calibration ratio ${rect.ratioMeasuredOverExpected?.toFixed(3) ?? 'n/a'}`] : []),
    ...result.externalGatesPending.map((g) => `PENDING (external) ${g}`),
  ];
  result.finishedAt = new Date().toISOString();
  hooks.status(result.go ? 'done: go (internal gates pass; external gates still pending)' : 'done: NO-GO on at least one internal gate, see reasons');
  hooks.publish(result);
  return result;
}
