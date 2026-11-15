import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { StorageService } from '../storage/storage.service';
import { PhotoModelRunStore } from './run-store';
import { PHOTO_MODEL_PURGE_BATCH, PHOTO_MODEL_PURGE_TICK_MS } from './runner-rules';

export interface PhotoModelSweepResult {
  /** Live runs whose files became due and that were ended (EXPIRED) in this pass. */
  ended: number;
  /** Ended runs claimed for deletion (their end is older than the grace). */
  claimed: number;
  /** Runs whose prefix is empty now: marked purged, or deleted with their product gone. */
  purged: number;
  /** Runs whose deletion failed; their purge lease lapses and a later pass takes them again. */
  failed: number;
  /** Purged runs deleted because their product has been deleted for 30 days. */
  removed: number;
}

/**
 * OC-10a part 7 (spec D8, review B1): the one path that deletes a run's files. A run's renders and models hold photo
 * pixels, so they follow the photo set. On its own timer (60 s; off under NODE_ENV=test, where tests call `runOnce`), in
 * this order:
 *  1. `endDueRuns`: live runs whose files are due (the set expired or was withdrawn, the product or the vendor is gone,
 *     the run's own date passed) are ENDED. Nothing is deleted yet.
 *  2. `claimPurge` with the default grace (30 minutes, above a render job's whole deadline): ended runs whose end is that
 *     old. Until then a worker job or a runner may still be writing under the prefix.
 *  3. every object under `review/photo-model/<runId>/` is deleted, outside any transaction;
 *  4. `markPurged`: the run keeps its row and texts without files, or goes entirely when its product is gone;
 *  5. `deleteRunsOfDeletedProducts`: the texts of purged runs whose product has been deleted for 30 days.
 *
 * It runs whatever `PHOTO_MODEL_ENABLED` says: switching the feature off must not keep files that are due. Step 1, 2 and 5
 * need only the database. Without a review bucket nothing can be deleted, so nothing is claimed (`purgeOverdueCount` then
 * shows the runs that wait). Runs never overlap in this process; across processes the purge lease and SKIP LOCKED keep
 * two sweeps off the same run.
 */
@Injectable()
export class PhotoModelPurgeSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(PhotoModelPurgeSweep.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<PhotoModelSweepResult> | null = null;
  private stopped = false;

  constructor(
    private readonly store: PhotoModelRunStore,
    private readonly storage: StorageService,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    this.timer = setInterval(() => void this.tick(), PHOTO_MODEL_PURGE_TICK_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }

  /** One pass; a call while one runs joins it. */
  runOnce(): Promise<PhotoModelSweepResult> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async tick(): Promise<void> {
    try {
      await this.runOnce();
    } catch (error) {
      this.log.error(`Photo model purge failed: ${(error as Error)?.name ?? 'error'}`);
    }
  }

  private async run(): Promise<PhotoModelSweepResult> {
    const result: PhotoModelSweepResult = { ended: 0, claimed: 0, purged: 0, failed: 0, removed: 0 };
    result.ended = (await this.store.endDueRuns(PHOTO_MODEL_PURGE_BATCH)).length;
    if (this.storage.reviewStorageConfigured && !this.stopped) {
      const claimed = await this.store.claimPurge(PHOTO_MODEL_PURGE_BATCH);
      result.claimed = claimed.length;
      for (const { id } of claimed) {
        if (this.stopped) break;
        try {
          await this.storage.deletePhotoModelRun(id);
          if ((await this.store.markPurged(id)) !== null) result.purged++;
        } catch (error) {
          // The run keeps its purge lease (300 s) and comes again behind the others. No key and no bucket in the log.
          result.failed++;
          this.log.warn(`Photo model purge: the files of run ${id} could not be deleted (${(error as Error)?.name ?? 'error'}); it is tried again.`);
        }
      }
    }
    result.removed = await this.store.deleteRunsOfDeletedProducts();
    return result;
  }
}
