/** OC-10a: the photo-model queue's processor, the asset queue's drain of old photo-model jobs, and the gate between the two. */
import { UnrecoverableError } from 'bullmq';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assetQueueProcessor, photoModelQueueProcessor, QueueGate, type QueueProcessorDeps } from './photo-model-queue.js';

const RENDER = { type: 'photo-model-render', versionId: '11111111-2222-4333-8444-555555555555', tries: 1 };
const SCAN = { type: 'photo-model-scan', runId: '11111111-2222-4333-8444-555555555555', wait: 'abc', tries: 1 };
const REPAIR = { type: 'repair-asset', assetId: 'a1', productId: 'p1', sourceAssetId: 's1', inputHash: 'h', algorithmVersion: 'heuristic-v1' };

interface TestLog {
  info: ReturnType<typeof vi.fn>;
  warn: ReturnType<typeof vi.fn>;
  child(bindings: Record<string, unknown>): TestLog;
}
const testLog = (): TestLog => {
  const log: TestLog = { info: vi.fn(), warn: vi.fn(), child: () => log };
  return log;
};

/** A handler that stays in flight until `release` is called. */
function held() {
  const releases: (() => void)[] = [];
  const fn = vi.fn(() => new Promise<string>((resolve) => { releases.push(() => resolve('done')); }));
  return { fn, release: () => releases.shift()!() };
}

function deps(over: Partial<QueueProcessorDeps<TestLog>> = {}): QueueProcessorDeps<TestLog> {
  return {
    gate: new QueueGate(), log: testLog(), handleAsset: vi.fn(async () => 'asset'), handlePhotoModel: vi.fn(async () => 'photo-model'),
    assetMaxWaitMs: 660_000, photoModelMaxWaitMs: 900_000, ...over,
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('the photo-model queue', () => {
  it('OC-11 slice 2a: runs the refine jobs through their own handler, behind the same gate', async () => {
    const handleRefine = vi.fn(async () => 'refine');
    const d = deps({ handleRefine });
    const job = { type: 'refine-apply', runId: '11111111-2222-4333-8444-555555555555', nonce: '11111111-2222-4333-8444-666666666666' };
    await expect(photoModelQueueProcessor(d, 'photo-model')({ id: 'r', data: job })).resolves.toBe('refine');
    expect(handleRefine).toHaveBeenCalledWith(job, expect.anything());
    expect(d.handlePhotoModel).not.toHaveBeenCalled();
    // Without a refine handler a refine job is refused like any stranger.
    await expect(photoModelQueueProcessor(deps(), 'photo-model')({ id: 'r', data: job })).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('runs the two photo-model jobs with the payload as queued', async () => {
    const d = deps();
    const process = photoModelQueueProcessor(d, 'photo-model');
    await expect(process({ id: 'pm-render-1', data: RENDER })).resolves.toBe('photo-model');
    await expect(process({ id: 'pm-scan-1', data: SCAN })).resolves.toBe('photo-model');
    expect(d.handlePhotoModel).toHaveBeenNthCalledWith(1, RENDER, d.log);
    expect(d.handlePhotoModel).toHaveBeenNthCalledWith(2, SCAN, d.log);
    expect(d.handleAsset).not.toHaveBeenCalled();
  });

  it.each([['an asset job', REPAIR], ['no type', {}], ['not an object', 'x'], ['null', null]])('fails %s at once, never retried, and runs nothing', async (_name, data) => {
    const d = deps();
    const error = await photoModelQueueProcessor(d, 'photo-model')({ id: 'j', data }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnrecoverableError);
    expect(d.handlePhotoModel).not.toHaveBeenCalled();
    expect(d.handleAsset).not.toHaveBeenCalled();
  });
});

describe('the asset queue', () => {
  it('runs asset jobs as before, and drains a photo-model job an API from before the split left there', async () => {
    const d = deps();
    const process = assetQueueProcessor(d, 'asset-pipeline');
    await expect(process({ id: 'repair-a1', data: REPAIR })).resolves.toBe('asset');
    expect(d.handleAsset).toHaveBeenCalledWith(REPAIR, d.log);
    await expect(process({ id: 'pm-render-1', data: RENDER })).resolves.toBe('photo-model');
    expect(d.handlePhotoModel).toHaveBeenCalledWith(RENDER, d.log);
  });
});

describe('the gate between the two queues (one Blender, clocks over several runs)', () => {
  it('a photo-model job waits while an asset job is in flight and starts when it ends', async () => {
    const asset = held();
    const d = deps({ handleAsset: asset.fn });
    const assetDone = assetQueueProcessor(d, 'asset-pipeline')({ id: 'repair-a1', data: REPAIR });
    await vi.advanceTimersByTimeAsync(0);
    const photo = photoModelQueueProcessor(d, 'photo-model')({ id: 'pm-render-1', data: RENDER });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(d.handlePhotoModel).not.toHaveBeenCalled();
    expect(d.gate.inFlight).toEqual({ assets: 1, photoModels: 0 });
    asset.release();
    await assetDone;
    await expect(photo).resolves.toBe('photo-model');
    expect(d.log.info).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'pm-render-1', waited: 'WAITED' }), 'job started');
    expect(d.gate.inFlight).toEqual({ assets: 0, photoModels: 0 });
  });

  it('a photo-model job goes at its cap beside an asset job that is still in flight (no starvation), and says so', async () => {
    const asset = held();
    const d = deps({ handleAsset: asset.fn });
    void assetQueueProcessor(d, 'asset-pipeline')({ id: 'repair-a1', data: REPAIR });
    await vi.advanceTimersByTimeAsync(0);
    const photo = photoModelQueueProcessor(d, 'photo-model')({ id: 'pm-render-1', data: RENDER });
    await vi.advanceTimersByTimeAsync(899_999);
    expect(d.handlePhotoModel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(photo).resolves.toBe('photo-model');
    expect(d.log.warn).toHaveBeenCalledWith(expect.objectContaining({ queue: 'photo-model' }), expect.stringContaining('cap'));
    asset.release();
  });

  it('an asset job never waits for a photo-model job that has not started, and one that arrives keeps any new photo-model job out', async () => {
    const asset = held();
    const d = deps({ handleAsset: asset.fn });
    const assetDone = assetQueueProcessor(d, 'asset-pipeline')({ id: 'repair-a1', data: REPAIR });
    await vi.advanceTimersByTimeAsync(0);
    expect(asset.fn).toHaveBeenCalledOnce();
    const photo = photoModelQueueProcessor(d, 'photo-model')({ id: 'pm-scan-1', data: SCAN });
    // A second asset job while the photo-model job waits: it starts at once too, ahead of the waiting photo-model job.
    const secondDone = assetQueueProcessor(d, 'asset-pipeline')({ id: 'process-1', data: { ...REPAIR, type: 'process-asset' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(asset.fn).toHaveBeenCalledTimes(2);
    expect(d.handlePhotoModel).not.toHaveBeenCalled();
    asset.release();
    await assetDone;
    await vi.advanceTimersByTimeAsync(0);
    expect(d.handlePhotoModel).not.toHaveBeenCalled();
    asset.release();
    await secondDone;
    await expect(photo).resolves.toBe('photo-model');
  });

  it('an asset job that arrives while a photo-model job runs waits for that one only, and its own work starts after it', async () => {
    const render = held();
    const d = deps({ handlePhotoModel: render.fn });
    const photo = photoModelQueueProcessor(d, 'photo-model')({ id: 'pm-render-1', data: RENDER });
    await vi.advanceTimersByTimeAsync(0);
    expect(d.gate.inFlight).toEqual({ assets: 0, photoModels: 1 });
    const assetDone = assetQueueProcessor(d, 'asset-pipeline')({ id: 'repair-a1', data: REPAIR });
    // A second photo-model job behind it does not start: the asset job is counted from the moment it arrived.
    const second = photoModelQueueProcessor(d, 'photo-model')({ id: 'pm-scan-1', data: SCAN });
    await vi.advanceTimersByTimeAsync(300_000);
    expect(d.handleAsset).not.toHaveBeenCalled();
    expect(render.fn).toHaveBeenCalledOnce();
    render.release();
    await photo;
    await expect(assetDone).resolves.toBe('asset');
    // The second photo-model job started only after the asset job had ended.
    expect((d.handleAsset as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]!).toBeLessThan(render.fn.mock.invocationCallOrder[1]!);
    render.release();
    await second;
  });

  it('an asset job waits for a photo-model job in flight at most its cap, then goes', async () => {
    const render = held();
    const d = deps({ handlePhotoModel: render.fn });
    void photoModelQueueProcessor(d, 'photo-model')({ id: 'pm-render-1', data: RENDER });
    await vi.advanceTimersByTimeAsync(0);
    const assetDone = assetQueueProcessor(d, 'asset-pipeline')({ id: 'repair-a1', data: REPAIR });
    await vi.advanceTimersByTimeAsync(659_999);
    expect(d.handleAsset).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(assetDone).resolves.toBe('asset');
    expect(d.log.info).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'repair-a1', waited: 'CAPPED' }), 'job started');
    render.release();
  });

  it('a failing job leaves the gate open; no timer is left behind', async () => {
    const d = deps({ handleAsset: vi.fn(async () => { throw new Error('boom'); }) });
    await expect(assetQueueProcessor(d, 'asset-pipeline')({ id: 'repair-a1', data: REPAIR })).rejects.toThrow('boom');
    await expect(photoModelQueueProcessor(d, 'photo-model')({ id: 'pm-render-1', data: RENDER })).resolves.toBe('photo-model');
    expect(d.gate.inFlight).toEqual({ assets: 0, photoModels: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });
});
