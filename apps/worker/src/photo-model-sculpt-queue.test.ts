/** OC-17 part B1: the sculpt queue's processor: its own job only, and no part in the Blender gate. */
import { UnrecoverableError } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import { QueueGate } from './photo-model-queue.js';
import { sculptQueueProcessor } from './photo-model-sculpt-queue.js';

describe('the sculpt queue', () => {
  const log = { info: vi.fn(), warn: vi.fn(), child: () => log };
  const deps = { db: { query: vi.fn(async () => ({ rows: [] })) }, getSource: vi.fn(), putOutput: vi.fn(), runner: vi.fn() };
  it('refuses anything but the build job at once, never retried', async () => {
    const process = sculptQueueProcessor({ log, deps }, 'photo-model-sculpt');
    for (const data of [{ type: 'photo-model-render', versionId: 'x', tries: 1 }, { type: 'process-asset' }, null]) await expect(process({ id: 'j', data })).rejects.toBeInstanceOf(UnrecoverableError);
    expect(deps.db.query).not.toHaveBeenCalled();
  });
  it('a build runs while an asset job holds the Blender gate, and a waiting photo-model job does not hold it up', async () => {
    const gate = new QueueGate();
    let release!: () => void;
    const asset = gate.asset(() => new Promise<void>((resolve) => { release = resolve; }), 60_000);
    const render = gate.photoModel(async () => 'rendered', 60_000);
    const process = sculptQueueProcessor({ log, deps }, 'photo-model-sculpt');
    const waitMs = 1_800_000_000_000;
    const done = await process({ id: 'j', data: { type: 'photo-model-sculpt', runId: '0b8f6d0e-6c1e-4d0a-9d55-0c5a3f1f2a01', roundId: '7a4d1c22-93b5-4a59-8f0e-5b1d6e7c8f02', build: 1,
      wait: waitMs.toString(36), waitMs, tries: 1, language: 'python' } });
    expect(done.status).toBe('STALE');
    expect(gate.inFlight).toEqual({ assets: 1, photoModels: 0 });
    release();
    await asset;
    expect(await render).toBe('rendered');
  });
  it('hands the build job to its handler, with no gate in between', async () => {
    const waitMs = 1_800_000_000_000;
    const process = sculptQueueProcessor({ log, deps }, 'photo-model-sculpt');
    const job = { type: 'photo-model-sculpt', runId: '0b8f6d0e-6c1e-4d0a-9d55-0c5a3f1f2a01', roundId: '7a4d1c22-93b5-4a59-8f0e-5b1d6e7c8f02', build: 1, wait: waitMs.toString(36), waitMs, tries: 1, language: 'forma' };
    expect(await process({ id: 'j', data: job })).toMatchObject({ status: 'STALE', reason: 'RUN_NOT_WAITING' });
    expect(deps.db.query).toHaveBeenCalled();
  });
});
