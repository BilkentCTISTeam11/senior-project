import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import type { Prisma } from '../generated/prisma/client';
import type { StorageService } from '../storage/storage.service';
import { PhotoModelPause } from './photo-model.pause';
import { PhotoSetRunGuard } from './photo-set-run.guard';
import type { PhotoModelRoundStore, QueueRoundOutcome } from './round-store';
import type { PhotoModelRunStatus } from './run-state';
import type { PhotoModelRunStore } from './run-store';

/** OC-10a parts 7 and 9: what a run says when its photo set is replaced or grows (the seam of `ProductPhotoSetService`). */
const tx = { marker: 'tx' } as unknown as Prisma.TransactionClient;
const set = { productId: 'p', evidenceId: 'e' };
/** The settings the gate reads; each test gets its own copy (no state shared between tests). */
const configOf = (over: { enabled?: boolean; build?: bigint; key?: string } = {}) => ({
  photoModel: { enabled: over.enabled ?? true, maxRounds: 6, productBudgetMicroUsd: 6_000_000n },
  ai: { key: over.key ?? 'a-key' },
  aiCapture: { monthlyBudgetMicroUsd: 200_000_000n, vendorMonthlyBudgetMicroUsd: 20_000_000n, buildMonthlyBudgetMicroUsd: over.build ?? 160_000_000n },
}) as unknown as AppConfigService;
function setup(run: { id: string; status: PhotoModelRunStatus; engine?: 'FAST' | 'DETAILED' } | null, options: {
  inReview?: boolean; usage?: { roundsUsed: number; spentMicroUsd: bigint }; queued?: QueueRoundOutcome; config?: AppConfigService; review?: boolean;
} = {}) {
  const runs = {
    liveRunOfEvidenceUnscoped: vi.fn(async () => (run ? { ...run, vendorId: 'vendor-1' } : null)),
    hasAssetInReview: vi.fn(async () => options.inReview ?? false),
    cancelUnscoped: vi.fn(async () => (run ? [run.id] : [])),
    productUsage: vi.fn(async () => options.usage ?? { roundsUsed: 0, spentMicroUsd: 0n }),
    versionsOfRunUnscoped: vi.fn(async () => [{ id: 'v1', n: 1, status: 'READY' }, { id: 'v2', n: 2, status: 'READY' }, { id: 'v3', n: 3, status: 'FAILED' }]),
  };
  const rounds = { queueRound: vi.fn(async (): Promise<QueueRoundOutcome> => options.queued ?? { kind: 'QUEUED', roundId: 'round-1' }) };
  const pause = new PhotoModelPause();
  const storage = { reviewStorageConfigured: options.review ?? true } as unknown as StorageService;
  const guard = new PhotoSetRunGuard(runs as unknown as PhotoModelRunStore, rounds as unknown as PhotoModelRoundStore, options.config ?? configOf(), storage, pause);
  return { guard, runs, rounds, pause };
}
const append = { ...set, frameCount: 3, added: 1 };

describe('PhotoSetRunGuard', () => {
  it('OC-17: photos are never added to a live DETAILED run (409 PHOTO_MODEL_ENGINE_NO_APPEND), whatever it is doing; nothing is asked or queued; replacing still works', async () => {
    for (const status of ['READY', 'ACCEPTED', 'PENDING', 'RUNNING', 'WAITING_WORKER'] as const) {
      const t = setup({ id: 'run-1', status, engine: 'DETAILED' }, { inReview: true });
      await expect(t.guard.mayAppend(tx, append)).rejects.toMatchObject({ status: 409, response: { code: 'PHOTO_MODEL_ENGINE_NO_APPEND' } });
      // Again under the run's lock, so the frames are rolled back with it.
      await expect(t.guard.onAppended(tx, { ...append, frameCount: 4, addedById: 'u' })).rejects.toMatchObject({ response: { code: 'PHOTO_MODEL_ENGINE_NO_APPEND' } });
      expect(t.runs.productUsage).not.toHaveBeenCalled();
      expect(t.rounds.queueRound).not.toHaveBeenCalled();
    }
    const t = setup({ id: 'run-1', status: 'READY', engine: 'DETAILED' });
    await t.guard.beforeReplace(tx, { ...set, replacedById: 'n' });
    expect(t.runs.cancelUnscoped).toHaveBeenCalledWith({ evidenceId: 'e' }, 'SET_REPLACED', tx);
    // A FAST run (and a row without an engine) takes added photos as before.
    for (const engine of ['FAST', undefined] as const) {
      const fast = setup({ id: 'run-1', status: 'READY', engine });
      await fast.guard.mayAppend(tx, append);
      await fast.guard.onAppended(tx, { ...append, frameCount: 4, addedById: 'u' });
      expect(fast.rounds.queueRound).toHaveBeenCalledOnce();
    }
  });

  it('OC-25 (F1): refusesPhotos answers 409 PHOTO_MODEL_ENGINE_NO_APPEND for a live DETAILED run only; nothing else is asked', async () => {
    for (const status of ['READY', 'RUNNING'] as const) {
      const t = setup({ id: 'run-1', status, engine: 'DETAILED' });
      await expect(t.guard.refusesPhotos(tx, set)).rejects.toMatchObject({ status: 409, response: { code: 'PHOTO_MODEL_ENGINE_NO_APPEND' } });
      expect(t.runs.liveRunOfEvidenceUnscoped).toHaveBeenCalledWith('e', tx);
      expect(t.runs.hasAssetInReview).not.toHaveBeenCalled();
    }
    for (const run of [{ id: 'run-1', status: 'RUNNING' as const, engine: 'FAST' as const }, { id: 'run-1', status: 'READY' as const }, null]) {
      await expect(setup(run).guard.refusesPhotos(tx, set)).resolves.toBeUndefined();
    }
  });

  it('a set no run uses may be replaced and may grow; nothing is cancelled or queued', async () => {
    const t = setup(null);
    await t.guard.mayReplace(tx, set);
    await t.guard.beforeReplace(tx, { ...set, replacedById: 'n' });
    await t.guard.mayAppend(tx, append);
    await t.guard.onAppended(tx, { ...append, frameCount: 4, addedById: 'u' });
    expect(t.runs.cancelUnscoped).not.toHaveBeenCalled();
    expect(t.rounds.queueRound).not.toHaveBeenCalled();
  });

  it('replacing cancels the run that uses the set, in the caller\'s transaction, as SET_REPLACED; asking first changes nothing', async () => {
    const t = setup({ id: 'run-1', status: 'READY' });
    await t.guard.mayReplace(tx, set);
    expect(t.runs.cancelUnscoped).not.toHaveBeenCalled();
    await t.guard.beforeReplace(tx, { ...set, replacedById: 'n' });
    expect(t.runs.liveRunOfEvidenceUnscoped).toHaveBeenLastCalledWith('e', tx, true);
    expect(t.runs.cancelUnscoped).toHaveBeenCalledWith({ evidenceId: 'e' }, 'SET_REPLACED', tx);
  });

  it('while an asset of the run waits for an admin the set is not replaced: 409 at the question and again at the replace, whatever the run\'s status', async () => {
    for (const status of ['ACCEPTED', 'READY', 'PENDING'] as const) {
      const t = setup({ id: 'run-1', status }, { inReview: true });
      await expect(t.guard.mayReplace(tx, set)).rejects.toMatchObject({ status: 409, response: { code: 'PHOTO_MODEL_IN_REVIEW' } });
      await expect(t.guard.beforeReplace(tx, { ...set, replacedById: 'n' })).rejects.toMatchObject({ status: 409 });
      expect(t.runs.hasAssetInReview).toHaveBeenCalledWith('run-1', tx);
      expect(t.runs.cancelUnscoped).not.toHaveBeenCalled();
    }
  });

  it('part 9: no photo is added while the run works on a round', async () => {
    for (const status of ['PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET'] as const) {
      await expect(setup({ id: 'r', status }).guard.mayAppend(tx, append)).rejects.toMatchObject({ status: 409, response: { code: 'PHOTO_MODEL_WORKING' } });
    }
  });

  it('part 9: an idle run takes added photos within the caps; at a cap the append is refused with the reason and what the vendor can do', async () => {
    for (const status of ['READY', 'ACCEPTED'] as const) await expect(setup({ id: 'r', status }).guard.mayAppend(tx, append)).resolves.toBeUndefined();
    await expect(setup({ id: 'r', status: 'READY' }, { usage: { roundsUsed: 6, spentMicroUsd: 0n } }).guard.mayAppend(tx, append))
      .rejects.toMatchObject({ status: 409, response: { code: 'PHOTO_MODEL_CAP_REACHED', details: { reason: 'ROUNDS', options: ['ACCEPT_EXISTING', 'ASK_TEAM'] } } });
    await expect(setup({ id: 'r', status: 'READY' }, { usage: { roundsUsed: 0, spentMicroUsd: 5_340_001n } }).guard.mayAppend(tx, append))
      .rejects.toMatchObject({ status: 409, response: { code: 'PHOTO_MODEL_CAP_REACHED', details: { reason: 'SPEND' } } });
  });

  it('part 9: the PHOTOS_ADDED round is queued in the transaction that added the photos, on the newest rendered version, by the uploader', async () => {
    const t = setup({ id: 'run-1', status: 'READY' });
    await t.guard.onAppended(tx, { ...append, frameCount: 4, addedById: 'uploader' });
    expect(t.runs.liveRunOfEvidenceUnscoped).toHaveBeenLastCalledWith('e', tx, true);
    expect(t.rounds.queueRound).toHaveBeenCalledWith({
      vendorId: 'vendor-1', runId: 'run-1', createdById: 'uploader', caps: { maxRounds: 6, productBudgetMicroUsd: 6_000_000n }, round: { origin: 'PHOTOS_ADDED', baseVersionId: 'v2' },
    }, tx);
  });

  it('part 9: a refusal at the last moment throws, so the photos are rolled back with it (a round queued meanwhile, a cap, an ending run)', async () => {
    const cases: [QueueRoundOutcome, string][] = [
      [{ kind: 'NOT_IDLE', status: 'PENDING' }, 'PHOTO_MODEL_WORKING'], [{ kind: 'CAPPED', reason: 'SPEND' }, 'PHOTO_MODEL_CAP_REACHED'], [{ kind: 'RUN_ENDING' }, 'PHOTO_MODEL_RUN_ENDING'],
    ];
    for (const [queued, code] of cases) {
      await expect(setup({ id: 'run-1', status: 'READY' }, { queued }).guard.onAppended(tx, { ...append, frameCount: 4, addedById: 'u' })).rejects.toMatchObject({ status: 409, response: { code } });
    }
    await expect(setup({ id: 'run-1', status: 'RUNNING' }).guard.onAppended(tx, { ...append, frameCount: 4, addedById: 'u' })).rejects.toMatchObject({ response: { code: 'PHOTO_MODEL_WORKING' } });
    await expect(setup({ id: 'run-1', status: 'READY' }, { queued: { kind: 'IN_REVIEW' } }).guard.onAppended(tx, { ...append, frameCount: 4, addedById: 'u' }))
      .rejects.toMatchObject({ status: 409, response: { code: 'PHOTO_MODEL_IN_REVIEW' } });
    // OC-36: the vendor's day (three failed rounds, or its daily ceiling).
    await expect(setup({ id: 'run-1', status: 'READY' }, { queued: { kind: 'DAY_PAUSED' } }).guard.onAppended(tx, { ...append, frameCount: 4, addedById: 'u' }))
      .rejects.toMatchObject({ status: 503, response: { code: 'PHOTO_MODEL_PAUSED' } });
  });

  it('review of part 9, M5: no photo is added to a run whose accepted model waits for an admin; nothing is queued', async () => {
    for (const status of ['READY', 'ACCEPTED'] as const) {
      const t = setup({ id: 'run-1', status }, { inReview: true });
      await expect(t.guard.mayAppend(tx, append)).rejects.toMatchObject({ status: 409, response: { code: 'PHOTO_MODEL_IN_REVIEW' } });
      expect(t.runs.hasAssetInReview).toHaveBeenCalledWith('run-1', tx);
    }
  });

  it('review of part 9, minor 11: an append that would queue a round asks the gate and the start pause; a set no run uses does not', async () => {
    for (const change of [{ config: configOf({ enabled: false }) }, { config: configOf({ build: 0n }) }, { config: configOf({ key: ' ' }) }, { review: false }]) {
      const t = setup({ id: 'run-1', status: 'READY' }, change);
      await expect(t.guard.mayAppend(tx, append)).rejects.toMatchObject({ status: 503, response: { code: 'PHOTO_MODEL_UNAVAILABLE' } });
      await expect(t.guard.onAppended(tx, { ...append, frameCount: 4, addedById: 'u' })).rejects.toMatchObject({ status: 503 });
      expect(t.rounds.queueRound).not.toHaveBeenCalled();
    }
    const paused = setup({ id: 'run-1', status: 'READY' });
    paused.pause.pauseStarts(60_000);
    await expect(paused.guard.mayAppend(tx, append)).rejects.toMatchObject({ status: 503, response: { code: 'PHOTO_MODEL_PAUSED' } });
    await expect(setup(null, { config: configOf({ enabled: false }) }).guard.mayAppend(tx, append)).resolves.toBeUndefined();
  });
});
