import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../generated/prisma/client';
import { PhotoSetRunGuard } from './photo-set-run.guard';
import type { PhotoModelRunStatus } from './run-state';
import type { PhotoModelRunStore } from './run-store';

/** OC-10a part 7: what a run says when its photo set is replaced or grows (the seam of `ProductPhotoSetService`). */
const tx = { marker: 'tx' } as unknown as Prisma.TransactionClient;
const set = { productId: 'p', evidenceId: 'e' };
function setup(run: { id: string; status: PhotoModelRunStatus } | null, inReview = false) {
  const runs = {
    liveRunOfEvidenceUnscoped: vi.fn(async () => run),
    hasAssetInReview: vi.fn(async () => inReview),
    cancelUnscoped: vi.fn(async () => (run ? [run.id] : [])),
  };
  return { guard: new PhotoSetRunGuard(runs as unknown as PhotoModelRunStore), runs };
}

describe('PhotoSetRunGuard', () => {
  it('a set no run uses may be replaced and may grow; nothing is cancelled', async () => {
    const t = setup(null);
    await t.guard.mayReplace(tx, set);
    await t.guard.beforeReplace(tx, { ...set, replacedById: 'n' });
    await t.guard.mayAppend(tx, { ...set, frameCount: 3, added: 1 });
    await t.guard.onAppended();
    expect(t.runs.cancelUnscoped).not.toHaveBeenCalled();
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
      const t = setup({ id: 'run-1', status }, true);
      await expect(t.guard.mayReplace(tx, set)).rejects.toMatchObject({ status: 409, response: { code: 'PHOTO_MODEL_IN_REVIEW' } });
      await expect(t.guard.beforeReplace(tx, { ...set, replacedById: 'n' })).rejects.toMatchObject({ status: 409 });
      expect(t.runs.hasAssetInReview).toHaveBeenCalledWith('run-1', tx);
      expect(t.runs.cancelUnscoped).not.toHaveBeenCalled();
    }
  });

  it('photos are not added to a set a live run uses: while it works on a round, and while it is idle (until part 9 queues the round)', async () => {
    for (const status of ['PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET'] as const) {
      await expect(setup({ id: 'r', status }).guard.mayAppend(tx, { ...set, frameCount: 3, added: 1 })).rejects.toMatchObject({ status: 409, response: { code: 'PHOTO_MODEL_WORKING' } });
    }
    for (const status of ['READY', 'ACCEPTED'] as const) {
      await expect(setup({ id: 'r', status }).guard.mayAppend(tx, { ...set, frameCount: 3, added: 1 })).rejects.toMatchObject({ status: 409, response: { code: 'PHOTO_SET_IN_USE' } });
    }
  });
});
