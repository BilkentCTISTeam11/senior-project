import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import {
  type Batch, type BatchDeps, type BatchView, createBatch, FIRST_SAMPLES_MS, MODEL_WAIT_MS, SILENCE_POLL_MS, unfinished, UPLOAD_TIMEOUT_MS, uploadRefusal,
} from './batchRender';
import type { RenderSceneReport } from './buildRenderScene';
import type { PrepareResult } from './renderPrepare';
import type { RenderHandle, RenderOutcome, RenderProgress } from './renderSession';

/** PRO-V1-7b section 5 and 6: the batch of saved cameras, with fake services and fake time. */
const PROGRESS: RenderProgress = {
  phase: 'accumulating', samples: 0, targetSamples: 400, seconds: 0, timeCapSeconds: 60, remainingSeconds: null, fraction: 0, waiting: false, previewVersion: 0, denoise: 'pending',
};
const DONE: RenderOutcome = { status: 'done', samples: 400, seconds: 60, denoised: true };
const refused = (statusCode: number, code = 'X', retryAfterSeconds?: number) => new ApiError({ statusCode, code, message: code }, { retryAfterSeconds: retryAfterSeconds ?? null });

interface Session { camera: string; finish(outcome: RenderOutcome): void; report(progress: Partial<RenderProgress>): void; cancel: ReturnType<typeof vi.fn>; rgba: ReturnType<typeof vi.fn> }

function world(count = 4) {
  const log: string[] = [];
  const sessions: Session[] = [];
  const state = { scene: {}, room: {}, mode: 'day' };
  let lost = false;
  let at = '';
  /** Sessions and pictures that are alive now, and the most there were at once. */
  const alive = { now: 0, most: 0 };
  const hold = () => { alive.most = Math.max(alive.most, ++alive.now); };
  const views: BatchView[] = [];
  const release = vi.fn();
  const leave = vi.fn(async () => { log.push('leave'); });
  const prepared = (unsupported: { kind: string }[] = []) =>
    ({ ok: true, width: 2400, height: 1500, report: { unsupported } as unknown as RenderSceneReport, release }) as unknown as PrepareResult;
  const deps = {
    frozen: vi.fn(() => ['d1', state.scene, state.room, state.mode]),
    enter: vi.fn(async () => { log.push('enter'); return leave; }),
    restoreCamera: vi.fn(async (id: string) => { at = id; log.push(`camera ${id}`); return { ok: true as const, aspect: 1.6 }; }),
    prepare: vi.fn(async (): Promise<PrepareResult> => prepared()),
    start: vi.fn((_p: unknown, onProgress: (p: RenderProgress) => void): RenderHandle => {
      hold();
      let finish!: (o: RenderOutcome) => void;
      const done = new Promise<RenderOutcome>((resolve) => (finish = resolve));
      const end = (o: RenderOutcome) => { alive.now--; finish(o); };
      const session: Session = {
        camera: at, finish: end, report: (p) => onProgress({ ...PROGRESS, ...p }),
        cancel: vi.fn(async () => end({ status: 'cancelled' })), rgba: vi.fn(() => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 })),
      };
      sessions.push(session);
      log.push(`start ${at}`);
      return { done, progress: () => PROGRESS, stop: vi.fn(), cancel: session.cancel, rgba: session.rgba, png: vi.fn(), exposureInfo: () => null } as unknown as RenderHandle;
    }),
    encode: vi.fn(async () => ({ jpeg: new Blob(['jpeg']), preview: null })),
    upload: vi.fn(async (p: { position: number }, _signal: AbortSignal): Promise<unknown> => { log.push(`upload ${p.position}`); return {}; }),
    gpuLost: vi.fn(() => lost),
    markGpuLost: vi.fn(() => { lost = true; }),
  };
  const batch: Batch = createBatch(
    { batchId: 'b1', cameras: Array.from({ length: count }, (_, i) => ({ id: `c${i}`, name: `Kamera ${i}` })), size: 'shot', budget: 'fast', ev: 0.5, colour: -0.2 },
    deps as unknown as BatchDeps,
    (v) => views.push(v),
  );
  return {
    batch, deps, log, sessions, state, views, release, leave, prepared, alive,
    lose: () => { lost = true; },
    states: () => batch.view().items.map((i) => i.state),
    status: () => [batch.view().status, batch.view().pausedBy],
  };
}
type World = ReturnType<typeof world>;
/** Lets the promises run, without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** The next session ends like this. */
const finish = async (w: World, outcome: RenderOutcome = DONE) => {
  await settle();
  w.sessions.at(-1)!.finish(outcome);
  await settle();
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('batch of saved cameras', () => {
  it('renders in the order of the cameras, one at a time, and stores each picture before the next camera', async () => {
    const w = world(3);
    for (let i = 0; i < 3; i++) await finish(w);
    expect(w.log).toEqual(['enter', 'camera c0', 'start c0', 'upload 0', 'camera c1', 'start c1', 'upload 1', 'camera c2', 'start c2', 'upload 2', 'leave']);
    expect(w.alive).toEqual({ now: 0, most: 1 });
    expect(w.states()).toEqual(['saved', 'saved', 'saved']);
    expect(w.batch.view()).toMatchObject({ status: 'finished', busy: false });
    expect(w.deps.prepare).toHaveBeenCalledWith({ width: 2400, aspect: 1.6 });
    expect(w.sessions[0]!.rgba).toHaveBeenCalledWith(0.5, -0.2);
    expect(w.deps.upload.mock.calls.map(([p]) => p)).toMatchObject([0, 1, 2].map((position) => ({ batchId: 'b1', position, name: `Kamera ${position}` })));
    expect(w.batch.picture()).toBeNull();
  });

  it('the next camera waits until the upload has ended', async () => {
    const w = world(2);
    let answer!: () => void;
    w.deps.upload.mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve({}))));
    await finish(w);
    await wait(60_000);
    expect(w.sessions).toHaveLength(1);
    expect(w.states()).toEqual(['saving', 'waiting']);
    answer();
    await settle();
    expect(w.sessions).toHaveLength(2);
  });

  it('a camera that cannot be rendered fails with its reason and the next one starts', async () => {
    const w = world(5);
    w.deps.restoreCamera.mockResolvedValueOnce({ ok: false } as never);
    w.deps.prepare.mockResolvedValueOnce({ ok: false, reason: 'TOO_LARGE' }).mockRejectedValueOnce(new Error('x'));
    await finish(w, { status: 'failed', reason: 'BUILD_FAILED', message: '' });
    w.deps.encode.mockRejectedValueOnce(new Error('no canvas'));
    await finish(w);
    expect(w.batch.view().items.map((i) => [i.state, i.failure])).toEqual([
      ['failed', 'CAMERA_NOT_READY'], ['failed', 'TOO_LARGE'], ['failed', 'PREPARE_FAILED'], ['failed', 'BUILD_FAILED'], ['failed', 'ENCODE_FAILED'],
    ]);
    expect(w.status()).toEqual(['finished', null]);
    expect(w.deps.upload).not.toHaveBeenCalled();
    expect(w.leave).toHaveBeenCalledTimes(1);
  });

  it('a view that cannot be borrowed fails that camera, and the next one tries again', async () => {
    const w = world(2);
    w.deps.enter.mockRejectedValueOnce(new Error('no canvas'));
    await finish(w);
    expect(w.batch.view().items.map((i) => [i.state, i.failure])).toEqual([['failed', 'PREPARE_FAILED'], ['saved', null]]);
    expect(w.batch.view()).toMatchObject({ status: 'finished', busy: false });
    expect(w.leave).toHaveBeenCalledTimes(1);
  });

  describe('GPU', () => {
    it('two failures in a row pause the batch, one of them a picture without denoising; a stored picture sets the count back', async () => {
      const w = world(6);
      await finish(w, { status: 'failed', reason: 'GPU_ERROR', message: '' });
      await finish(w);
      await finish(w, { ...DONE, denoised: false });
      expect(w.status()).toEqual(['running', null]);
      await finish(w, { status: 'failed', reason: 'GPU_ERROR', message: '' });
      expect(w.status()).toEqual(['paused', 'gpu']);
      expect(w.states()).toEqual(['failed', 'saved', 'failed', 'failed', 'waiting', 'waiting']);
      expect(w.batch.view().items[2]!.failure).toBe('NOT_DENOISED');
      expect(w.deps.upload).toHaveBeenCalledTimes(1);
      w.batch.resume();
      await finish(w);
      expect(w.sessions.at(-1)!.camera).toBe('c5');
    });
    it('a device the browser refuses pauses at once', async () => {
      const w = world(2);
      await finish(w, { status: 'unsupported', reason: 'NO_ADAPTER' });
      expect(w.status()).toEqual(['paused', 'gpu']);
      expect(w.batch.view().items[0]).toMatchObject({ state: 'failed', failure: 'UNSUPPORTED' });
    });
    it('a lost device ends the batch for good; what was finished before can still be sent', async () => {
      const w = world(3);
      w.deps.upload.mockRejectedValueOnce(refused(400));
      await finish(w);
      await finish(w, { status: 'failed', reason: 'DEVICE_LOST', message: '' });
      expect(w.deps.markGpuLost).toHaveBeenCalledTimes(1);
      expect(w.status()).toEqual(['gpuLost', null]);
      expect(w.states()).toEqual(['unsaved', 'failed', 'waiting']);
      w.batch.resume();
      w.batch.retry(1);
      await settle();
      expect(w.sessions).toHaveLength(2);
      w.batch.retry(0);
      await settle();
      expect(w.states()).toEqual(['saved', 'failed', 'waiting']);
      expect(w.status()).toEqual(['gpuLost', null]);
      expect(w.deps.enter).toHaveBeenCalledTimes(1);
    });
    it('the mark ends it also when the session says done, and between two cameras', async () => {
      const during = world(2);
      await settle();
      during.lose();
      await finish(during);
      expect([during.status()[0], during.states()]).toEqual(['gpuLost', ['failed', 'waiting']]);
      expect(during.deps.upload).not.toHaveBeenCalled();
      const between = world(2);
      between.deps.upload.mockImplementationOnce(async () => between.lose());
      await finish(between);
      expect([between.status()[0], between.states()]).toEqual(['gpuLost', ['saved', 'waiting']]);
    });
  });

  describe('models still loading', () => {
    it('waits for them and renders when they are there', async () => {
      const w = world(1);
      const loading = w.prepared([{ kind: 'loading-placeholder' }]);
      w.deps.prepare.mockResolvedValueOnce(loading).mockResolvedValueOnce(loading);
      await settle();
      expect(w.sessions).toHaveLength(0);
      await wait(2000);
      expect(w.sessions).toHaveLength(1);
      expect(w.release).toHaveBeenCalledTimes(2);
    });
    it('gives up after 20 s, releases each try, and goes on', async () => {
      const w = world(2);
      w.deps.prepare.mockImplementation(async () => (w.log.includes('camera c1') ? w.prepared([{ kind: 'failed-fixture' }]) : w.prepared([{ kind: 'loading-placeholder' }])));
      await wait(MODEL_WAIT_MS - 1000);
      expect(w.states()).toEqual(['rendering', 'waiting']);
      await wait(2000);
      expect(w.batch.view().items[0]).toMatchObject({ state: 'failed', failure: 'MODEL_LOADING' });
      expect(w.release).toHaveBeenCalledTimes(w.deps.prepare.mock.calls.length - 1);
      expect(w.sessions).toHaveLength(1); // a model that failed to load is a note, not a stop
    });
  });

  describe('no sign of life', () => {
    const silent = async (report: Partial<RenderProgress> | null, ms: number) => {
      const w = world(2);
      await settle();
      if (report) w.sessions[0]!.report(report);
      await wait(ms);
      return w;
    };
    it.each([
      ['before the first samples', null, FIRST_SAMPLES_MS],
      ['while sampling', { samples: 3 }, 30_000],
      ['while denoising', { phase: 'denoising', samples: 400 }, 120_000],
    ] as const)('%s: given up after its limit, not before', async (_name, report, limit) => {
      const w = await silent(report, limit - SILENCE_POLL_MS);
      expect(w.states()[0]).toBe('rendering');
      await wait(2 * SILENCE_POLL_MS + 1);
      expect(w.batch.view().items[0]).toMatchObject({ state: 'failed', failure: 'NO_SIGN' });
      expect(w.sessions[0]!.cancel).toHaveBeenCalled();
      expect(w.sessions).toHaveLength(2);
    });
    it('a first sample after 100 s is in time, and a hidden tab may wait as long as it likes', async () => {
      const w = await silent(null, 100_000);
      w.sessions[0]!.report({ samples: 1 });
      await wait(20_000);
      w.sessions[0]!.report({ samples: 2, waiting: true });
      await wait(3_600_000);
      w.sessions[0]!.report({ samples: 2 });
      await finish(w);
      expect(w.states()[0]).toBe('saved');
    });
    it('a sleep of the computer that ends in a "done" is not believed', async () => {
      const w = world(2);
      await settle();
      w.sessions[0]!.report({ samples: 5 });
      vi.setSystemTime(Date.now() + 3_600_000);
      w.sessions[0]!.report({ phase: 'done', samples: 6 });
      await finish(w);
      expect(w.batch.view().items[0]).toMatchObject({ state: 'failed', failure: 'NO_SIGN' });
    });
  });

  describe('Durdur and Devam et', () => {
    it('drops the running camera, keeps the stored ones, gives the view back, and goes on in the same batch', async () => {
      const w = world(3);
      await finish(w);
      w.batch.pause();
      expect(w.status()).toEqual(['paused', 'user']);
      await settle();
      expect(w.sessions[1]!.cancel).toHaveBeenCalledTimes(1);
      expect(w.states()).toEqual(['saved', 'waiting', 'waiting']);
      expect(w.leave).toHaveBeenCalledTimes(1);
      expect(w.batch.view().busy).toBe(false);
      await wait(600_000);
      expect(w.sessions).toHaveLength(2);
      w.batch.resume();
      await finish(w);
      await finish(w);
      expect(w.sessions.map((s) => s.camera)).toEqual(['c0', 'c1', 'c1', 'c2']);
      expect(w.deps.upload.mock.calls.map(([p]) => p.position)).toEqual([0, 1, 2]);
      expect(w.deps.enter).toHaveBeenCalledTimes(2);
      expect(w.leave).toHaveBeenCalledTimes(2);
      expect(w.status()).toEqual(['finished', null]);
    });
    it('a finished picture that is on its way is still sent, and "Devam et" waits for it', async () => {
      const w = world(2);
      let answer!: () => void;
      w.deps.upload.mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve({}))));
      await finish(w);
      w.batch.pause();
      await settle();
      expect(w.leave).toHaveBeenCalledTimes(1);
      expect(w.states()).toEqual(['saving', 'waiting']);
      w.batch.resume();
      await settle();
      expect(w.sessions).toHaveLength(1);
      answer();
      await settle();
      expect(w.sessions).toHaveLength(2);
      expect(w.states()).toEqual(['saved', 'rendering']);
    });
    it('closing after "Devam et" does not wait for that upload', async () => {
      const w = world(2);
      w.deps.upload.mockImplementationOnce(() => new Promise(() => {}));
      await finish(w);
      w.batch.pause();
      await settle();
      w.batch.resume();
      await settle();
      const closed = vi.fn();
      void w.batch.dispose().then(closed);
      await settle();
      expect(closed).toHaveBeenCalledTimes(1);
      expect(w.sessions).toHaveLength(1);
    });
    it('"Devam et" sends a picture the server refused after "Durdur" too, and not one it can never take', async () => {
      const w = world(3);
      w.deps.upload.mockRejectedValueOnce(refused(413));
      await finish(w);
      let answer!: () => void;
      w.deps.upload.mockImplementationOnce(() => new Promise((_resolve, reject) => (answer = () => reject(refused(403)))));
      await finish(w);
      w.batch.pause();
      await settle();
      answer();
      await settle();
      expect([w.status(), w.states()]).toEqual([['paused', 'user'], ['unsaved', 'unsaved', 'waiting']]);
      w.batch.resume();
      await finish(w);
      expect(w.states()).toEqual(['unsaved', 'saved', 'saved']);
      expect(w.deps.upload.mock.calls.map(([p]) => p.position)).toEqual([0, 1, 1, 2]);
    });
    it.each(['restoreCamera', 'prepare'] as const)('while %s runs: nothing starts afterwards', async (step) => {
      const w = world(1);
      let answer!: () => void;
      (w.deps[step] as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve(step === 'prepare' ? w.prepared() : { ok: true }))));
      await settle();
      w.batch.pause();
      answer();
      await settle();
      expect(w.sessions).toHaveLength(0);
      expect(w.release).toHaveBeenCalledTimes(step === 'prepare' ? 1 : 0);
      expect(w.states()).toEqual(['waiting']);
      expect(w.leave).toHaveBeenCalledTimes(1);
    });
  });

  describe('Yeniden dene', () => {
    it('during the run a failed camera goes to the end of the queue; afterwards it renders alone, with the same key', async () => {
      const w = world(3);
      await finish(w, { status: 'failed', reason: 'BUILD_FAILED', message: '' });
      w.batch.retry(0);
      expect(w.states()).toEqual(['waiting', 'rendering', 'waiting']);
      await finish(w);
      await finish(w);
      await finish(w, { status: 'failed', reason: 'BUILD_FAILED', message: '' });
      expect(w.sessions.map((s) => s.camera)).toEqual(['c0', 'c1', 'c2', 'c0']);
      expect(w.status()).toEqual(['finished', null]);
      w.batch.retry(0);
      expect(w.status()).toEqual(['running', null]);
      await finish(w);
      expect(w.states()).toEqual(['saved', 'saved', 'saved']);
      expect(w.deps.upload.mock.calls.at(-1)![0]).toMatchObject({ batchId: 'b1', position: 0 });
      expect(w.leave).toHaveBeenCalledTimes(2);
    });
    it('while the view is on its way back it still renders', async () => {
      const w = world(1);
      let back!: () => void;
      w.leave.mockImplementationOnce(() => new Promise<void>((resolve) => (back = resolve)));
      await finish(w, { status: 'failed', reason: 'BUILD_FAILED', message: '' });
      w.batch.retry(0);
      back();
      await finish(w);
      expect(w.states()).toEqual(['saved']);
      expect(w.status()).toEqual(['finished', null]);
      expect([w.deps.enter.mock.calls.length, w.leave.mock.calls.length]).toEqual([2, 2]);
    });
    it('in a paused batch it renders that camera only', async () => {
      const w = world(3);
      await finish(w, { status: 'failed', reason: 'BUILD_FAILED', message: '' });
      w.batch.pause();
      await settle();
      w.batch.retry(0);
      await finish(w);
      expect(w.states()).toEqual(['saved', 'waiting', 'waiting']);
      expect(w.status()).toEqual(['paused', 'user']);
    });
    it('a picture that was not stored is only sent again: no camera moves', async () => {
      const w = world(1);
      w.deps.upload.mockRejectedValueOnce(refused(413));
      await finish(w);
      expect(w.batch.view().items[0]).toMatchObject({ state: 'unsaved', problem: 'TOO_LARGE' });
      expect(w.batch.view().items[0]!.jpeg).not.toBeNull();
      w.batch.retry(0);
      await settle();
      expect(w.states()).toEqual(['saved']);
      expect([w.sessions.length, w.deps.enter.mock.calls.length]).toEqual([1, 1]);
    });
  });

  describe('upload', () => {
    it.each([
      [refused(503), [2000, 8000], 'NETWORK'], [refused(503, 'SERVER_UNREACHABLE'), [2000, 8000], 'NETWORK'], [new TypeError('Failed to fetch'), [2000, 8000], 'NETWORK'], [new SyntaxError('no JSON'), [2000, 8000], 'NETWORK'],
      [refused(429), [15_000, 15_000], 'BUSY'], [refused(429, 'PHOTO_BUSY', 7), [7000, 7000], 'BUSY'], [refused(429, 'X', 900), [60_000, 60_000], 'BUSY'],
      [refused(400, 'UPLOAD_ABORTED'), [], 'INVALID'], [refused(413), [], 'TOO_LARGE'],
    ] as const)('%s: tried again after %j, then not stored, and the batch goes on', async (error, delays, problem) => {
      const w = world(2);
      w.deps.upload.mockRejectedValue(error);
      await finish(w);
      let calls = 1;
      for (const ms of delays) {
        await wait(ms - 1);
        expect(w.deps.upload).toHaveBeenCalledTimes(calls);
        await wait(1);
        expect(w.deps.upload).toHaveBeenCalledTimes(++calls);
      }
      expect(w.batch.view().items[0]).toMatchObject({ state: 'unsaved', problem });
      expect(w.sessions).toHaveLength(2);
      expect(w.status()).toEqual(['running', null]);
    });
    it('no answer in 120 s is the same as a network error', async () => {
      const w = world(1);
      w.deps.upload.mockImplementationOnce((_p, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('', 'AbortError')))));
      await finish(w);
      await wait(UPLOAD_TIMEOUT_MS + 2000);
      expect(w.states()).toEqual(['saved']);
      expect(w.deps.upload).toHaveBeenCalledTimes(2);
    });
    it.each([[401, 'session', 'SESSION'], [403, 'server', 'PLAN'], [404, 'server', 'GONE'], [409, 'server', 'LIMIT'], [422, 'server', 'OFF']] as const)(
      '%i pauses the batch (%s), and "Devam et" sends the same picture first', async (status, by, problem) => {
        const w = world(2);
        w.deps.upload.mockRejectedValueOnce(refused(status));
        await finish(w);
        expect(w.status()).toEqual(['paused', by]);
        expect(w.batch.view().items[0]).toMatchObject({ state: 'unsaved', problem });
        w.batch.resume();
        await settle();
        expect(w.states()).toEqual(['saved', 'rendering']);
        expect(w.deps.upload.mock.calls.map(([p]) => p.position)).toEqual([0, 0]);
      },
    );
    it('says how long to wait only while there is another try', () => {
      expect(uploadRefusal(refused(500), 2)).toEqual({ problem: 'NETWORK' });
      expect(uploadRefusal(refused(429), 2)).toEqual({ problem: 'BUSY' });
    });
  });

  describe('something the pictures show changes', () => {
    it.each(['scene', 'room', 'mode'] as const)('a changed %s ends the batch before the next camera and after prepare', async (key) => {
      const change = (w: World) => { (w.state as Record<string, unknown>)[key] = key === 'mode' ? 'night' : {}; };
      const before = world(2);
      before.deps.upload.mockImplementationOnce(async () => change(before));
      await finish(before);
      expect([before.status()[0], before.states()]).toEqual(['changed', ['saved', 'waiting']]);
      const after = world(2);
      after.deps.prepare.mockImplementationOnce(async () => { change(after); return after.prepared(); });
      await settle();
      expect([after.status()[0], after.states()]).toEqual(['changed', ['waiting', 'waiting']]);
      expect(after.release).toHaveBeenCalledTimes(1);
      expect(after.sessions).toHaveLength(0);
      expect(after.leave).toHaveBeenCalledTimes(1);
    });
    it('renders nothing any more, but an upload can be tried again', async () => {
      const w = world(3);
      await finish(w, { status: 'failed', reason: 'BUILD_FAILED', message: '' });
      w.deps.upload.mockImplementationOnce(async () => { w.state.scene = {}; throw refused(400); });
      await finish(w);
      expect(w.status()).toEqual(['changed', null]);
      w.batch.resume();
      w.batch.retry(0);
      w.batch.retry(1);
      await settle();
      expect(w.states()).toEqual(['failed', 'saved', 'waiting']);
      expect(w.sessions).toHaveLength(2);
    });
  });

  it('closing: the session is dropped, the view comes back, a picture on its way is sent, and no callback follows', async () => {
    const w = world(3);
    let fail!: () => void;
    w.deps.upload.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = () => reject(refused(503)))));
    await finish(w);
    const seen = w.views.length;
    await w.batch.dispose();
    expect(w.leave).toHaveBeenCalledTimes(1);
    expect(w.deps.upload.mock.calls[0]![1].aborted).toBe(false);
    fail();
    await wait(600_000);
    expect(w.deps.upload).toHaveBeenCalledTimes(1); // no new try after closing
    expect(w.views).toHaveLength(seen);
    const running = world(2);
    await settle();
    await running.batch.dispose();
    expect(running.sessions[0]!.cancel).toHaveBeenCalledTimes(1);
    expect(running.leave).toHaveBeenCalledTimes(1);
  });

  it('counts what closing the page would lose', async () => {
    const w = world(3);
    expect(unfinished(w.batch.view())).toBe(3);
    w.deps.upload.mockRejectedValueOnce(refused(400));
    await finish(w);
    expect(unfinished(w.batch.view())).toBe(3);
    w.batch.pause();
    await settle();
    expect(unfinished(w.batch.view())).toBe(1);
  });
});
