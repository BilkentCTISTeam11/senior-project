import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ASSET_JOB_OPTIONS, type RepairAssetJob } from '@keyif/jobs';
const state = vi.hoisted(() => ({
  events: [] as string[],
  query: vi.fn(),
  getJobs: vi.fn(),
  getJob: vi.fn(),
  pendingRepairJobs: vi.fn(),
  enqueueRepairJob: vi.fn(),
  producer: undefined as undefined | ((job: RepairAssetJob) => Promise<void>),
  add: vi.fn(),
  close: vi.fn(),
  disconnect: vi.fn(),
  end: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  sculptRunner: vi.fn(),
  blenderBootCheck: vi.fn(),
  sculptMode: undefined as undefined | 'off' | 'local' | 'runner',
  workers: [] as { name: string; processor: (job: { id?: string; data: unknown }) => Promise<unknown>; concurrency: number | undefined }[],
}));
vi.mock('./config.js', () => ({
  config: {
    NODE_ENV: 'production',
    LOG_LEVEL: 'silent',
    WORKER_TMP_DIR: '/tmp/keyif-m8-21-worker-tmp',
    REDIS_URL: 'unused',
    ROOM_CAPTURE_CONCURRENCY: 2,
    WORKER_CONCURRENCY: 1,
    PHOTO_MODEL_WORKER_CONCURRENCY: 1,
    REPAIR_TASK_TIMEOUT_MS: 900_000,
    BLENDER_MODE: 'local',
    BLENDER_DOCKER_IMAGE: 'renoda/blender:test',
    PHOTO_MODEL_SCULPT_CONCURRENCY: 2,
    get SCULPT_MODE() { return state.sculptMode; },
  },
}));
vi.mock('./convert.js', () => ({ BLENDER_LINE_WAIT_MS: 660_000 }));
// OC-27 0.4: the Blender boot check has its own tests (blender-boot-check.test.ts); here only that startup starts it.
vi.mock('./blender-boot-check.js', () => ({ startBlenderBootCheck: state.blenderBootCheck }));
vi.mock('./db.js', () => ({
  pendingRepairJobs: state.pendingRepairJobs,
  pool: {
    query: (...args: unknown[]) => {
      state.events.push('query');
      return state.query(...args);
    },
    end: state.end,
  },
}));
vi.mock('./pipeline.js', () => ({
  handleJob: vi.fn(),
  setRepairEnqueuer: (producer: (job: RepairAssetJob) => Promise<void>) => { state.producer = producer; },
  enqueueRepairJob: state.enqueueRepairJob,
}));
vi.mock('./photo-model-jobs.js', () => ({ handlePhotoModelJob: vi.fn() }));
vi.mock('./photo-model-wiring.js', () => ({ photoModelJobDeps: {}, sculptJobDeps: () => ({ db: { query: state.query }, runner: state.sculptRunner }) }));
vi.mock('node:fs/promises', () => ({ mkdir: vi.fn().mockResolvedValue(undefined) }));
vi.mock('pino', () => ({
  default: () => {
    const log = { info: vi.fn(), error: state.error, warn: state.warn, child: () => log };
    return log;
  },
}));
vi.mock('ioredis', () => ({
  Redis: class {
    disconnect = state.disconnect;
  },
}));
vi.mock('bullmq', () => ({
  Queue: class {
    getJobs = state.getJobs;
    getJob = state.getJob;
    add = state.add;
    close = state.close;
  },
  Worker: class {
    constructor(name: string, processor: (job: { id?: string; data: unknown }) => Promise<unknown>, options: { concurrency?: number }) {
      state.workers.push({ name, processor, concurrency: options.concurrency });
    }
    on() {
      return this;
    }
    close = state.close;
  },
  UnrecoverableError: class extends Error {},
}));
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.resetAllMocks();
  state.events.length = 0;
  state.workers.length = 0;
  state.sculptMode = undefined;
  state.sculptRunner.mockRejectedValue(new Error('the sandbox is not there'));
  state.producer = undefined;
  state.query.mockResolvedValue({ rows: [] });
  state.pendingRepairJobs.mockResolvedValue([]);
  state.getJobs.mockResolvedValue([]);
  state.getJob.mockResolvedValue(null);
  state.add.mockResolvedValue(undefined);
  state.enqueueRepairJob.mockImplementation((job: RepairAssetJob) => state.producer!(job));
  state.close.mockResolvedValue(undefined);
  state.end.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
it('startup installs signals before a nonblocking sweep; hung Redis sweeps cannot overlap; shutdown is bounded', async () => {
  state.query.mockResolvedValue({ rows: [{ id: 'pending-room' }] });
  state.getJobs.mockImplementation(() => new Promise(() => {}));
  state.close.mockImplementation(() => new Promise(() => {}));
  state.end.mockImplementation(() => new Promise(() => {}));
  const signals = new Map<string, () => void>();
  vi.spyOn(process, 'on').mockImplementation((event, listener) => {
    state.events.push(String(event));
    signals.set(String(event), listener as () => void);
    return process;
  });
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  await import('./main.js'); // A top-level await on Redis would prevent this from resolving.
  expect(state.events.indexOf('SIGINT')).toBeLessThan(state.events.indexOf('query'));
  expect(state.events.indexOf('SIGTERM')).toBeLessThan(state.events.indexOf('query'));
  expect(state.getJobs).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(state.error).toHaveBeenCalledWith(expect.stringContaining('timed out'));
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(state.getJobs).toHaveBeenCalledTimes(2);
  signals.get('SIGTERM')!();
  await vi.advanceTimersByTimeAsync(3_501);
  // the three consumers (asset, photo-model, room capture) and the three queues (room capture, asset, OC-11's photo-model producer)
  expect(state.close).toHaveBeenCalledTimes(6);
  expect(state.disconnect).toHaveBeenCalled();
  expect(exit).toHaveBeenCalledWith(0);
  expect(vi.getTimerCount()).toBe(0);
});


const repairJob: RepairAssetJob = {
  type: 'repair-asset', assetId: 'child', productId: 'product', sourceAssetId: 'source',
  inputHash: 'a'.repeat(64), algorithmVersion: 'heuristic-v1',
};

/** No OS signals, Redis, DB or worker jobs escape these startup tests. */
async function startMain() {
  const signals = new Map<string, () => void>();
  vi.spyOn(process, 'on').mockImplementation((event, listener) => {
    signals.set(String(event), listener as () => void);
    return process;
  });
  vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  await import('./main.js');
  await vi.advanceTimersByTimeAsync(0);
  return async () => {
    signals.get('SIGTERM')!();
    await vi.advanceTimersByTimeAsync(4_001);
    expect(vi.getTimerCount()).toBe(0);
  };
}

it('reconciles persisted pending/expired work through the deterministic repair producer', async () => {
  state.pendingRepairJobs.mockResolvedValueOnce([repairJob]).mockResolvedValue([]);
  const stop = await startMain();
  expect(state.pendingRepairJobs).toHaveBeenCalledWith(20);
  expect(state.enqueueRepairJob).toHaveBeenCalledWith(repairJob);
  expect(state.add).toHaveBeenCalledWith('repair-asset', repairJob, {
    ...ASSET_JOB_OPTIONS, jobId: 'repair-child-heuristic-v1',
  });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(state.pendingRepairJobs).toHaveBeenCalledTimes(2);
  await stop();
});

it.each(['active', 'waiting', 'delayed'])(
  'does not duplicate an existing %s repair job', async queueState => {
    const stop = await startMain();
    state.getJob.mockResolvedValue({ getState: vi.fn().mockResolvedValue(queueState) });
    await state.producer!(repairJob);
    expect(state.add).not.toHaveBeenCalled();
    await stop();
  },
);

it('retries failed repair jobs instead of losing deterministic IDs to queue deduplication', async () => {
  const stop = await startMain();
  const retry = vi.fn().mockResolvedValue(undefined);
  state.getJob.mockResolvedValue({ getState: vi.fn().mockResolvedValue('failed'), retry });
  await state.producer!(repairJob);
  expect(retry).toHaveBeenCalledOnce();
  expect(state.add).not.toHaveBeenCalled();
  await stop();
});

it('removes completed queue entries before recovering an expired persisted attempt', async () => {
  const stop = await startMain();
  const remove = vi.fn().mockResolvedValue(undefined);
  state.getJob.mockResolvedValue({ getState: vi.fn().mockResolvedValue('completed'), remove });
  await state.producer!(repairJob);
  expect(remove).toHaveBeenCalledOnce();
  expect(state.add).toHaveBeenCalledWith('repair-asset', repairJob, expect.objectContaining({ jobId: 'repair-child-heuristic-v1' }));
  expect(remove.mock.invocationCallOrder[0]).toBeLessThan(state.add.mock.invocationCallOrder[0]!);
  await stop();
});

it('keeps reconciliation non-overlapping while the DB or enqueue promise is pending', async () => {
  let releasePending!: (jobs: RepairAssetJob[]) => void;
  state.pendingRepairJobs.mockImplementationOnce(() => new Promise<RepairAssetJob[]>(resolve => { releasePending = resolve; }));
  const stop = await startMain();
  await vi.advanceTimersByTimeAsync(90_000);
  expect(state.pendingRepairJobs).toHaveBeenCalledOnce();
  releasePending([]);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(state.pendingRepairJobs).toHaveBeenCalledTimes(2);
  await stop();
});

it('retries failed reconciliation on the next interval without unhandled rejection', async () => {
  state.pendingRepairJobs.mockRejectedValueOnce(new Error('DB unavailable')).mockResolvedValue([]);
  const stop = await startMain();
  expect(state.error).toHaveBeenCalledWith('repair reconciliation failed; will retry next interval');
  await vi.advanceTimersByTimeAsync(30_000);
  expect(state.pendingRepairJobs).toHaveBeenCalledTimes(2);
  await stop();
});

it('warns once at startup when Blender is on but the private review bucket is missing', async () => {
  vi.stubEnv('S3_REVIEW_BUCKET', '');
  const stop = await startMain();
  expect(state.warn).toHaveBeenCalledTimes(1);
  expect(state.warn).toHaveBeenCalledWith(expect.stringContaining('S3_REVIEW_BUCKET is not set'));
  await stop();
  vi.unstubAllEnvs();
});

it('OC-27 0.4: startup starts the Blender boot check for its mode without waiting for it', async () => {
  // A check that never settles (a hung `blender --version`) still lets startup finish.
  state.blenderBootCheck.mockReturnValue(new Promise(() => {}));
  const stop = await startMain();
  expect(state.blenderBootCheck).toHaveBeenCalledTimes(1);
  expect(state.blenderBootCheck.mock.calls[0]![0]).toMatchObject({ mode: 'local', dockerImage: 'renoda/blender:test' });
  expect(state.workers.map(({ name }) => name)).toEqual(['asset-pipeline', 'photo-model', 'room-capture']);
  await stop();
});

it('does not warn when the private review bucket is configured', async () => {
  vi.stubEnv('S3_REVIEW_BUCKET', 'keyif-review');
  const stop = await startMain();
  expect(state.warn).not.toHaveBeenCalled();
  await stop();
  vi.unstubAllEnvs();
});

it('OC-10a: consumes the photo-model queue apart from the asset queue, each with its own concurrency; the asset queue still drains old photo-model jobs', async () => {
  const stop = await startMain();
  expect(state.workers.map(({ name, concurrency }) => [name, concurrency])).toEqual([['asset-pipeline', 1], ['photo-model', 1], ['room-capture', 2]]);
  const { handleJob } = await import('./pipeline.js');
  const { handlePhotoModelJob } = await import('./photo-model-jobs.js');
  vi.mocked(handleJob).mockResolvedValue({ assetId: 'child', status: 'VALIDATED', processingMs: 1 });
  vi.mocked(handlePhotoModelJob).mockResolvedValue({ status: 'WRITTEN', processingMs: 1 });
  const render = { type: 'photo-model-render', versionId: '11111111-2222-4333-8444-555555555555', tries: 1 };
  const [asset, photoModel] = state.workers;
  await photoModel!.processor({ id: 'pm-render-1', data: render });
  expect(handlePhotoModelJob).toHaveBeenLastCalledWith(render, expect.anything(), {});
  await expect(photoModel!.processor({ id: 'repair-child-heuristic-v1', data: repairJob })).rejects.toThrow(/not a photo-model job/);
  expect(handleJob).not.toHaveBeenCalled();
  // A job an API from before the split left in the asset queue is still run.
  await asset!.processor({ id: 'pm-render-0', data: render });
  expect(handlePhotoModelJob).toHaveBeenCalledTimes(2);
  await asset!.processor({ id: 'repair-child-heuristic-v1', data: repairJob });
  expect(handleJob).toHaveBeenCalledWith(repairJob, expect.anything());
  await stop();
});

it.each(['off', undefined] as const)('OC-17: with SCULPT_MODE %s the sculpt queue is not consumed and the other workers are as before', async (mode) => {
  state.sculptMode = mode;
  const stop = await startMain();
  expect(state.workers.map(({ name, concurrency }) => [name, concurrency])).toEqual([['asset-pipeline', 1], ['photo-model', 1], ['room-capture', 2]]);
  expect(state.sculptRunner).not.toHaveBeenCalled();
  await stop();
});

it.each(['local', 'runner'] as const)('OC-17: with SCULPT_MODE %s the sculpt queue has a Worker of its own, which takes only its own job and is closed at shutdown', async (mode) => {
  state.sculptMode = mode;
  const stop = await startMain();
  // Local mode runs one build at a time whatever PHOTO_MODEL_SCULPT_CONCURRENCY (2 here) says.
  expect(state.workers.map(({ name, concurrency }) => [name, concurrency])).toEqual([['asset-pipeline', 1], ['photo-model', 1], ['photo-model-sculpt', mode === 'local' ? 1 : 2], ['room-capture', 2]]);
  // The boot check ran at startup; its failure stopped nothing and was logged.
  expect(state.sculptRunner).toHaveBeenCalledTimes(1);
  expect(state.error).toHaveBeenCalledWith({ mode, err: 'the sandbox is not there' }, 'sculpt boot check failed; build jobs answer SCULPT_UNAVAILABLE');
  const sculpt = state.workers[2]!;
  await expect(sculpt.processor({ id: 'pm-render-1', data: { type: 'photo-model-render', versionId: '11111111-2222-4333-8444-555555555555', tries: 1 } })).rejects.toThrow(/not a sculpt job/);
  const waitMs = 1_800_000_000_000;
  // A build job reaches its handler (the fake row is not waiting), while the photo-model queue still refuses it.
  const build = { type: 'photo-model-sculpt', runId: '11111111-2222-4333-8444-555555555555', roundId: '11111111-2222-4333-8444-555555555556', build: 1, wait: waitMs.toString(36), waitMs, tries: 1, language: 'python' };
  expect(await sculpt.processor({ id: 'pm-sculpt-1', data: build })).toMatchObject({ status: 'STALE', reason: 'RUN_NOT_WAITING' });
  await expect(state.workers[1]!.processor({ id: 'pm-sculpt-1', data: build })).rejects.toThrow(/not a photo-model job/);
  const closes = state.close.mock.calls.length;
  await stop();
  expect(state.close.mock.calls.length - closes).toBe(7);
});
