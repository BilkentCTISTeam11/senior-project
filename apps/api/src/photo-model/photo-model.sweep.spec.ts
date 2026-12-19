import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import type { StorageService } from '../storage/storage.service';
import { PhotoModelPurgeSweep } from './photo-model.sweep';
import type { PhotoModelRunStore } from './run-store';
import { PHOTO_MODEL_PURGE_BATCH } from './runner-rules';

/** OC-10a part 7 (spec D8): the purge sweep's order and what a failed deletion leaves. The statements are proven on a database. */
function setup(options: { claimed?: string[]; review?: boolean; failFor?: string[]; marked?: 'KEPT' | 'DELETED' | null } = {}) {
  const order: string[] = [];
  const store = {
    endDueRuns: vi.fn(async (_limit: number) => { order.push('endDueRuns'); return [{ id: 'due-1' }]; }),
    claimPurge: vi.fn(async (..._args: unknown[]) => { order.push('claimPurge'); return (options.claimed ?? []).map((id) => ({ id })); }),
    markPurged: vi.fn(async (id: string) => { order.push(`markPurged:${id}`); return options.marked === undefined ? 'KEPT' : options.marked; }),
    deleteRunsOfDeletedProducts: vi.fn(async () => { order.push('deleteRunsOfDeletedProducts'); return 2; }),
  };
  const storage = {
    reviewStorageConfigured: options.review ?? true,
    deletePhotoModelRun: vi.fn(async (id: string) => { order.push(`delete:${id}`); if (options.failFor?.includes(id)) throw new Error('storage down'); return 7; }),
  };
  const sweep = new PhotoModelPurgeSweep(store as unknown as PhotoModelRunStore, storage as unknown as StorageService, { isTest: true } as AppConfigService);
  return { sweep, store, storage, order };
}

describe('PhotoModelPurgeSweep', () => {
  it('ends due runs, claims ended ones with the default grace, deletes each prefix, marks it purged, then removes runs of deleted products', async () => {
    const t = setup({ claimed: ['a', 'b'] });
    expect(await t.sweep.runOnce()).toEqual({ ended: 1, claimed: 2, purged: 2, failed: 0, removed: 2 });
    expect(t.order).toEqual(['endDueRuns', 'claimPurge', 'delete:a', 'markPurged:a', 'delete:b', 'markPurged:b', 'deleteRunsOfDeletedProducts']);
    // The grace is the store's default (30 minutes, above a render job's deadline): no second argument.
    expect(t.store.claimPurge).toHaveBeenCalledWith(PHOTO_MODEL_PURGE_BATCH);
    expect(t.store.endDueRuns).toHaveBeenCalledWith(PHOTO_MODEL_PURGE_BATCH);
  });

  it('a run whose files could not be deleted is NOT marked purged; the others are', async () => {
    const t = setup({ claimed: ['a', 'b', 'c'], failFor: ['b'] });
    expect(await t.sweep.runOnce()).toMatchObject({ claimed: 3, purged: 2, failed: 1 });
    expect(t.store.markPurged.mock.calls.map((call) => call[0])).toEqual(['a', 'c']);
  });

  it('without a review bucket nothing is claimed or deleted, but due runs are still ended', async () => {
    const t = setup({ claimed: ['a'], review: false });
    expect(await t.sweep.runOnce()).toEqual({ ended: 1, claimed: 0, purged: 0, failed: 0, removed: 2 });
    expect(t.store.claimPurge).not.toHaveBeenCalled();
    expect(t.storage.deletePhotoModelRun).not.toHaveBeenCalled();
  });

  it('a run that was not an ended, unpurged run any more is not counted; a stopped sweep deletes nothing more', async () => {
    const gone = setup({ claimed: ['a'], marked: null });
    expect(await gone.sweep.runOnce()).toMatchObject({ claimed: 1, purged: 0 });
    const stopped = setup({ claimed: ['a'] });
    await stopped.sweep.onModuleDestroy();
    expect(await stopped.sweep.runOnce()).toMatchObject({ claimed: 0, purged: 0 });
    expect(stopped.storage.deletePhotoModelRun).not.toHaveBeenCalled();
  });

  it('two calls at once are one pass', async () => {
    const t = setup({ claimed: ['a'] });
    const [first, second] = await Promise.all([t.sweep.runOnce(), t.sweep.runOnce()]);
    expect(first).toBe(second);
    expect(t.store.endDueRuns).toHaveBeenCalledTimes(1);
  });
});
