import { isApiError } from '../../api/client';
import type { RenderSceneReport } from './buildRenderScene';
import { renderBudget, type RenderBudgetChoice, RENDER_SIZES, type RenderSizeChoice } from './renderChoices';
import { abortableSleep, type RestoreForRenderResult, type RestoreOptions } from './renderCamera';
import type { Prepared, PrepareRefusal, PrepareResult, RenderPrepareRequest } from './renderPrepare';
import type { RenderFailureReason, RenderHandle, RenderPhase, RenderPicture, RenderProgress } from './renderSession';

/**
 * PRO-V1-7b (docs/tasks/pro/PRO-V1-7b-batch-render.md section 5): the saved cameras of a design, rendered one after the other with one set of
 * settings, each picture stored in the client project before the next camera starts. No React and no GPU code: the render session, the editor
 * and the upload come in through `BatchDeps`.
 *
 *   item:   waiting -> rendering -> saving -> saved
 *                          \-> failed (reason)  \-> unsaved (keeps its JPEG)
 *   batch:  running -> finished | paused (user | gpu | server | session) | changed | gpuLost
 *
 * One HDR picture at a time: its handle is dropped as soon as the JPEG is made. `changed` and `gpuLost` render nothing any more; a finished
 * picture can still be uploaded then. The key of a picture is `(batchId, position)`, so a retry never stores it twice.
 */
export type BatchItemState = 'waiting' | 'rendering' | 'saving' | 'saved' | 'failed' | 'unsaved';
export type BatchFailure = PrepareRefusal | RenderFailureReason | 'CAMERA_NOT_READY' | 'MODEL_LOADING' | 'NOT_DENOISED' | 'NO_SIGN' | 'UNSUPPORTED' | 'PREPARE_FAILED' | 'ENCODE_FAILED';
export type UploadProblem = 'NETWORK' | 'BUSY' | 'INVALID' | 'TOO_LARGE' | 'SESSION' | 'PLAN' | 'GONE' | 'LIMIT' | 'OFF';
export type BatchPause = 'user' | 'gpu' | 'server' | 'session';
export type BatchStatus = 'running' | 'paused' | 'finished' | 'changed' | 'gpuLost';

export interface BatchItem {
  /** The camera's place in the batch: part of the picture's key. */
  readonly position: number;
  readonly cameraId: string;
  readonly name: string;
  readonly state: BatchItemState;
  readonly failure: BatchFailure | null;
  readonly problem: UploadProblem | null;
  readonly report: RenderSceneReport | null;
  /** Of the running session. */
  readonly progress: Pick<RenderProgress, 'fraction' | 'waiting'> & { phase: RenderPhase } | null;
  readonly jpeg: Blob | null;
  readonly preview: HTMLCanvasElement | null;
}

export interface BatchView {
  readonly status: BatchStatus;
  readonly pausedBy: BatchPause | null;
  /** Something still runs: a camera, an upload, or the view on its way back. */
  readonly busy: boolean;
  readonly items: readonly BatchItem[];
  /** Goes up with each new picture of the running camera (`Batch.picture`). */
  readonly pictureVersion: number;
}

export interface BatchUpload {
  batchId: string;
  position: number;
  name: string;
  image: Blob;
}

export interface BatchDeps {
  /** What the pictures show: design, scene, room and view mode. Compared by identity. */
  frozen(): readonly unknown[];
  /** Called before the first camera of a run: keeps the user's view and the design. The answer gives both back, once. */
  enter(signal: AbortSignal): Promise<() => Promise<void>>;
  restoreCamera(id: string, options: RestoreOptions): Promise<RestoreForRenderResult>;
  prepare(request: RenderPrepareRequest): PrepareResult | Promise<PrepareResult>;
  start(prepared: Prepared, onProgress: (progress: RenderProgress) => void, budget: ReturnType<typeof renderBudget>): RenderHandle;
  encode(picture: RenderPicture): Promise<{ jpeg: Blob; preview: HTMLCanvasElement | null }>;
  upload(picture: BatchUpload, signal: AbortSignal): Promise<unknown>;
  /** The page's mark: the GPU was lost since the page was opened. */
  gpuLost(): boolean;
  markGpuLost(): void;
}

export interface BatchInput {
  batchId: string;
  cameras: readonly { id: string; name: string }[];
  size: RenderSizeChoice;
  budget: RenderBudgetChoice;
  ev: number;
  colour: number;
}

export interface Batch {
  view(): BatchView;
  picture(): RenderPicture | null;
  /** Durdur: the running camera is dropped, finished pictures stay (one that is on its way is still sent). */
  pause(): void;
  /** Devam et: what is not done, in the same batch. */
  resume(): void;
  /** One camera again; a picture that only was not stored is only sent again. */
  retry(position: number): void;
  /** The view closes: no callback after this. Resolves when the session is released and the user's view is back. */
  dispose(): Promise<void>;
}

/** How long a camera waits for models that are still loading, and how often it looks. */
export const MODEL_WAIT_MS = 20_000;
export const MODEL_POLL_MS = 1000;
/** Without a report from the session for this long it is given up: until the first samples (building and compiling can block the page), while
 * sampling, and on top of the denoiser's own limit. */
export const FIRST_SAMPLES_MS = 120_000;
export const SAMPLING_SILENCE_MS = 30_000;
export const DENOISE_EXTRA_MS = 60_000;
export const SILENCE_POLL_MS = 5000;
export const UPLOAD_TIMEOUT_MS = 120_000;
const RETRY_MS = [2000, 8000] as const;
const BUSY_RETRY_S = 15;
const BUSY_RETRY_MAX_S = 60;

interface Refusal {
  problem: UploadProblem;
  /** Wait this long and send it again. */
  again?: number;
  /** Every following picture would get the same answer. */
  pause?: 'server' | 'session';
}

/** Section 5, "Upload". `attempt` counts from 0. */
export function uploadRefusal(error: unknown, attempt: number): Refusal {
  const status = isApiError(error) ? error.statusCode : 0;
  const more = attempt < RETRY_MS.length;
  if (status === 429) {
    const seconds = (isApiError(error) ? error.retryAfterSeconds : undefined) ?? BUSY_RETRY_S;
    return { problem: 'BUSY', ...(more ? { again: Math.min(BUSY_RETRY_MAX_S, seconds) * 1000 } : {}) };
  }
  if (status < 400 || status >= 500) return { problem: 'NETWORK', ...(more ? { again: RETRY_MS[attempt] } : {}) };
  if (status === 401) return { problem: 'SESSION', pause: 'session' };
  if (status === 403) return { problem: 'PLAN', pause: 'server' };
  if (status === 404) return { problem: 'GONE', pause: 'server' };
  if (status === 409) return { problem: 'LIMIT', pause: 'server' };
  if (status === 422) return { problem: 'OFF', pause: 'server' };
  return { problem: status === 413 ? 'TOO_LARGE' : 'INVALID' };
}

/** The session's sign of life, by the wall clock (it also counts a sleep of the computer). A hidden tab reports `waiting`: that time is free. */
function signOfLife(denoiseTimeoutMs: number) {
  let at = Date.now();
  let limit = FIRST_SAMPLES_MS;
  let sampled = false;
  let waiting = false;
  const silent = () => !waiting && Date.now() - at > limit;
  return {
    silent,
    /** False: this report comes too late to be believed. */
    accept(progress: RenderProgress): boolean {
      if (silent()) return false;
      at = Date.now();
      waiting = progress.waiting;
      sampled ||= progress.samples > 0;
      limit = progress.phase === 'denoising' ? denoiseTimeoutMs + DENOISE_EXTRA_MS : sampled ? SAMPLING_SILENCE_MS : FIRST_SAMPLES_MS;
      return true;
    },
  };
}

const aborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });

/** The server would refuse this picture again, whatever the user does; "Devam et" sends every other one. */
const refusedForGood = (problem: UploadProblem | null) => problem === 'INVALID' || problem === 'TOO_LARGE';

const modelsLoading = (report: RenderSceneReport) => report.unsupported.some((entry) => entry.kind === 'loading-placeholder');

export function createBatch(input: BatchInput, deps: BatchDeps, onChange: (view: BatchView) => void): Batch {
  const frozen = deps.frozen();
  const changed = () => deps.frozen().some((value, i) => value !== frozen[i]);

  let items: readonly BatchItem[] = input.cameras.map((camera, position) => ({
    position, cameraId: camera.id, name: camera.name, state: 'waiting', failure: null, problem: null, report: null, progress: null, jpeg: null, preview: null,
  }));
  let status: BatchStatus = 'running';
  let pausedBy: BatchPause | null = null;
  let pictureVersion = 0;
  let disposed = false;
  /** GPU failures in a row; a stored picture sets it back. */
  let gpuFailures = 0;
  let queue: number[] = [];
  let run: { abort: AbortController; done: Promise<void> } | null = null;
  let session: RenderHandle | null = null;
  /** The upload that is on its way; Durdur does not end it. */
  let uploading: Promise<void> | null = null;

  const view = (): BatchView => ({ status, pausedBy: status === 'paused' ? pausedBy : null, busy: run !== null || uploading !== null, items, pictureVersion });
  const emit = () => {
    if (!disposed) onChange(view());
  };
  const patch = (position: number, change: Partial<BatchItem>) => {
    items = items.map((item) => (item.position === position ? { ...item, ...change } : item));
    emit();
  };
  const pauseFor = (reason: BatchPause) => {
    if (status !== 'running') return;
    status = 'paused';
    pausedBy = reason;
    run?.abort.abort();
    emit();
  };
  /** Nothing is rendered any more in this batch. */
  const end = (reason: 'changed' | 'gpuLost') => {
    status = reason;
    run?.abort.abort();
    emit();
  };
  const ended = () => status === 'changed' || status === 'gpuLost';

  /** One camera, from the pose to its JPEG. True: there is a finished picture to store. */
  const render = async ({ position, cameraId }: BatchItem, signal: AbortSignal): Promise<boolean> => {
    const drop = () => {
      patch(position, { state: 'waiting', progress: null });
      return false;
    };
    const fail = (failure: BatchFailure) => {
      patch(position, { state: 'failed', failure, progress: null });
      return false;
    };
    const gpuFailure = (failure: BatchFailure) => {
      fail(failure);
      if (++gpuFailures >= 2) pauseFor('gpu');
      return false;
    };
    const lost = () => {
      fail('DEVICE_LOST');
      end('gpuLost');
      return false;
    };
    const stale = () => {
      drop();
      end('changed');
      return false;
    };

    patch(position, { state: 'rendering', failure: null, problem: null, report: null, progress: { phase: 'preparing', fraction: 0, waiting: false } });
    let prepared: Prepared;
    try {
      const restored = await deps.restoreCamera(cameraId, { signal });
      if (signal.aborted) return drop();
      if (deps.gpuLost()) return lost();
      if (changed()) return stale();
      if (!restored.ok) return fail('CAMERA_NOT_READY');
      const giveUp = Date.now() + MODEL_WAIT_MS;
      for (;;) {
        const result = await deps.prepare({ ...RENDER_SIZES[input.size], ...(restored.aspect !== undefined ? { aspect: restored.aspect } : {}) });
        const release = () => {
          if (result.ok) result.release();
        };
        if (signal.aborted) {
          release();
          return drop();
        }
        if (deps.gpuLost()) {
          release();
          return lost();
        }
        if (changed()) {
          release();
          return stale();
        }
        if (!result.ok) return fail(result.reason);
        if (!modelsLoading(result.report)) {
          prepared = result;
          break;
        }
        result.release();
        if (Date.now() >= giveUp) return fail('MODEL_LOADING');
        await abortableSleep(MODEL_POLL_MS, signal);
        if (signal.aborted) return drop();
      }
    } catch {
      return signal.aborted ? drop() : fail('PREPARE_FAILED');
    }
    patch(position, { report: prepared.report });

    const budget = renderBudget(input.budget, prepared.width, prepared.height);
    const life = signOfLife(budget.denoiseTimeoutMs);
    let shown = 0;
    let silent = false;
    let over = false;
    let silence = () => {};
    const gone = new Promise<void>((resolve) => (silence = resolve));
    const giveUp = () => {
      silent = true;
      silence();
    };
    let handle: RenderHandle;
    try {
      handle = deps.start(
        prepared,
        (progress) => {
          if (over || silent || signal.aborted) return;
          if (!life.accept(progress)) return giveUp();
          if (progress.previewVersion !== shown) {
            shown = progress.previewVersion;
            pictureVersion++;
          }
          patch(position, { progress: { phase: progress.phase, fraction: progress.fraction, waiting: progress.waiting } });
        },
        budget,
      );
    } catch {
      prepared.release();
      return fail('PREPARE_FAILED');
    }
    session = handle;
    const watch = setInterval(() => life.silent() && giveUp(), SILENCE_POLL_MS);
    const outcome = await Promise.race([handle.done, gone, aborted(signal)]);
    clearInterval(watch);
    over = true;
    const close = async () => {
      session = null;
      await handle.cancel();
    };
    if (outcome && outcome.status === 'failed' && outcome.reason === 'DEVICE_LOST') deps.markGpuLost();
    if (deps.gpuLost()) {
      await close();
      return lost();
    }
    if (silent) {
      await close();
      return fail('NO_SIGN');
    }
    // A picture that was ready at the same moment as Durdur is a finished one.
    if (!outcome || outcome.status === 'cancelled') {
      await close();
      return signal.aborted ? drop() : fail('GPU_ERROR');
    }
    session = null;
    if (outcome.status === 'unsupported') {
      fail('UNSUPPORTED');
      pauseFor('gpu');
      return false;
    }
    if (outcome.status === 'failed') return outcome.reason === 'GPU_ERROR' ? gpuFailure('GPU_ERROR') : fail(outcome.reason);
    if (!outcome.denoised) return gpuFailure('NOT_DENOISED');
    try {
      const picture = handle.rgba(input.ev, input.colour);
      if (!picture) return fail('READBACK_FAILED');
      const encoded = await deps.encode(picture);
      if (deps.gpuLost()) return lost();
      patch(position, { ...encoded, state: 'saving', progress: null });
      return true;
    } catch {
      return fail('ENCODE_FAILED');
    }
  };

  const send = async (position: number): Promise<void> => {
    const { name, jpeg } = items[position]!;
    patch(position, { state: 'saving', problem: null });
    for (let attempt = 0; ; attempt++) {
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(), UPLOAD_TIMEOUT_MS);
      try {
        await deps.upload({ batchId: input.batchId, position, name, image: jpeg! }, timeout.signal);
        gpuFailures = 0;
        patch(position, { state: 'saved' });
        return;
      } catch (error) {
        const refusal = uploadRefusal(error, attempt);
        if (refusal.again !== undefined && !disposed) {
          clearTimeout(timer);
          await abortableSleep(refusal.again);
          if (!disposed) continue;
        }
        patch(position, { state: 'unsaved', problem: refusal.problem });
        if (refusal.pause) pauseFor(refusal.pause);
        return;
      } finally {
        clearTimeout(timer);
      }
    }
  };
  /** Nothing runs any more: is the batch done, or are there cameras left (one camera was retried in a paused batch)? */
  const settle = () => {
    if (!run && !uploading && (status === 'running' || status === 'paused')) {
      const left = items.some((item) => item.state === 'waiting') || (status === 'paused' && items.some((item) => item.state === 'unsaved'));
      status = left ? 'paused' : 'finished';
      if (left) pausedBy ??= 'user';
    }
    emit();
  };
  const store = (position: number): Promise<void> => {
    const task = send(position).finally(() => {
      if (uploading === task) uploading = null;
      settle();
    });
    uploading = task;
    return task;
  };

  const go = (positions: number[]) => {
    const abort = new AbortController();
    const { signal } = abort;
    queue = positions;
    const work = async () => {
      // An upload can take two minutes: stopping and closing do not wait for it.
      await Promise.race([uploading, aborted(signal)]);
      // A camera that is tried again while the view is on its way back is rendered in another round.
      while (!signal.aborted && queue.length > 0) {
        let leave: (() => Promise<void>) | null = null;
        while (!signal.aborted && queue.length > 0) {
          const item = items[queue.shift()!]!;
          if (!item.jpeg) {
            if (deps.gpuLost()) end('gpuLost');
            else if (changed()) end('changed');
            if (signal.aborted) break;
            try {
              leave ??= await deps.enter(signal);
              if (signal.aborted || !(await render(item, signal)) || disposed) continue;
            } catch {
              patch(item.position, signal.aborted ? { state: 'waiting', progress: null } : { state: 'failed', failure: 'PREPARE_FAILED', progress: null });
              continue;
            }
          }
          await Promise.race([store(item.position), aborted(signal)]);
        }
        await leave?.();
      }
      run = null;
      settle();
    };
    const current = { abort, done: Promise.resolve() };
    run = current;
    current.done = work();
    emit();
  };

  go(items.map((item) => item.position));

  return {
    view,
    picture: () => session?.rgba(input.ev, input.colour) ?? null,
    pause: () => pauseFor('user'),
    resume() {
      if (status !== 'paused' || run) return;
      status = 'running';
      gpuFailures = 0;
      go(items.filter((item) => item.state === 'waiting' || (item.state === 'unsaved' && !refusedForGood(item.problem))).map((item) => item.position));
    },
    retry(position) {
      const item = items[position];
      if (!item || (item.state !== 'failed' && item.state !== 'unsaved') || (item.state === 'failed' && ended())) return;
      if (run && status !== 'running') return; // the last run is still giving the view back
      patch(position, { state: 'waiting', failure: null, problem: null });
      if (run) {
        queue.push(position);
        return;
      }
      if (item.state === 'failed') status = 'running';
      go([position]);
    },
    async dispose() {
      disposed = true;
      queue = [];
      run?.abort.abort();
      await run?.done;
    },
  };
}

/** Closing the page now would lose something: cameras of a running batch, or finished pictures that are not stored. */
export function unfinished({ status, items }: BatchView): number {
  const open = items.filter((item) => (item.state === 'saved' || item.state === 'failed' ? false : status === 'running' || item.jpeg !== null));
  return open.length;
}
