/**
 * OC-10a: the photo-model jobs on a queue of their own (`PHOTO_MODEL_QUEUE`), and how they share this process's one Blender
 * with the asset queue (owner's rule before the route opens beyond his own vendor: a photo-model job must not delay an
 * ordinary scan conversion, nor the other way round).
 *
 * Two Blender runs never overlap: every run of this process goes through one line (`convert.ts` `blenderWorkspace`,
 * `blenderTail`), and the runner link refuses a second call while one is open. What the separate queue alone would not give:
 * the asset queue's jobs have clocks over several Blender runs (a repair's `REPAIR_TASK_TIMEOUT_MS` covers up to five, a
 * scan checkpoint's `SCAN_CHECKPOINT_TIMEOUT_MS` starts after `blenderLineIdle`, which reserves nothing). On the shared queue
 * at concurrency 1 no render could slip between those runs; on two queues it could. `QueueGate` keeps it from happening:
 *  - a photo-model job starts only while no asset job is in flight (at most `photoModelMaxWaitMs`, then it goes anyway, so a
 *    steady stream of asset jobs cannot starve it past its deadline; the render deadline counts one repair in front);
 *  - an asset job never waits for a photo-model job that has not started; it is counted at once (so none starts after it),
 *    and waits for the one already in flight, at most `assetMaxWaitMs` (one render at Blender's limit plus the link's
 *    margin), before its own clocks start. A photo-model job makes one Blender run at the most.
 */
import type { AssetJob } from '@keyif/jobs';
import { isPhotoModelJobType, isRefineJobType } from '@keyif/jobs/photo-model';
import { UnrecoverableError } from 'bullmq';

export class QueueGate {
  private assets = 0;
  private photoModels = 0;
  private readonly waiters = new Set<() => void>();

  /** Asset jobs in flight (counted from the moment they arrive) and photo-model jobs that have started. */
  get inFlight(): { assets: number; photoModels: number } {
    return { assets: this.assets, photoModels: this.photoModels };
  }

  /** An asset job: counted at once, then it waits for the photo-model job already in flight, at most `maxWaitMs`. */
  async asset<T>(work: (waited: GateWait) => Promise<T>, maxWaitMs: number): Promise<T> {
    this.assets += 1;
    try {
      const waited = await this.until(() => this.photoModels === 0, () => {}, maxWaitMs);
      return await work(waited);
    } finally {
      this.assets -= 1;
      this.wake();
    }
  }

  /** A photo-model job: it starts once no asset job is in flight, or after `maxWaitMs`; counted from the moment it starts. */
  async photoModel<T>(work: (waited: GateWait) => Promise<T>, maxWaitMs: number): Promise<T> {
    // Counted in the same turn as the check, so no asset job can arrive between "none in flight" and "started".
    const waited = await this.until(() => this.assets === 0, () => { this.photoModels += 1; }, maxWaitMs);
    try {
      return await work(waited);
    } finally {
      this.photoModels -= 1;
      this.wake();
    }
  }

  private until(ready: () => boolean, take: () => void, maxWaitMs: number): Promise<GateWait> {
    if (ready()) {
      take();
      return Promise.resolve('NONE');
    }
    return new Promise<GateWait>((resolve) => {
      const finish = (how: GateWait) => {
        clearTimeout(timer);
        this.waiters.delete(check);
        take();
        resolve(how);
      };
      const check = () => { if (ready()) finish('WAITED'); };
      const timer = setTimeout(() => finish('CAPPED'), maxWaitMs);
      timer.unref?.();
      this.waiters.add(check);
    });
  }

  private wake(): void {
    for (const check of [...this.waiters]) check();
  }
}

/** How a job got past the gate: at once, after the other queue's job in flight ended, or at its cap (it went anyway). */
export type GateWait = 'NONE' | 'WAITED' | 'CAPPED';

interface QueueLog<L> {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
  child(bindings: Record<string, unknown>): L;
}

export interface QueueProcessorDeps<L extends QueueLog<L>> {
  gate: QueueGate;
  log: L;
  handleAsset(job: AssetJob, log: L): Promise<unknown>;
  handlePhotoModel(payload: unknown, log: L): Promise<unknown>;
  /** OC-11 slice 2a: the refinement layer's two jobs (`refine-apply`, `refine-finalise`), behind the same gate. */
  handleRefine?(payload: unknown, log: L): Promise<unknown>;
  /** Cap of an asset job's wait for the photo-model job in flight (convert.ts `BLENDER_LINE_WAIT_MS`). */
  assetMaxWaitMs: number;
  /** Cap of a photo-model job's wait for the asset jobs in flight (`REPAIR_TASK_TIMEOUT_MS`). */
  photoModelMaxWaitMs: number;
}

interface QueuedJob {
  id?: string | undefined;
  data: unknown;
}
const typeOf = (data: unknown): unknown => (typeof data === 'object' && data !== null ? (data as { type?: unknown }).type : undefined);

function runPhotoModel<L extends QueueLog<L>>(deps: QueueProcessorDeps<L>, job: QueuedJob, queue: string): Promise<unknown> {
  const log = deps.log.child({ jobId: job.id });
  return deps.gate.photoModel(async (waited) => {
    if (waited === 'CAPPED') log.warn({ queue, waitedMs: deps.photoModelMaxWaitMs }, 'photo-model job starts beside an asset job in flight (its wait reached the cap)');
    deps.log.info({ jobId: job.id, type: typeOf(job.data), queue, waited }, 'job started');
    return deps.handlePhotoModel(job.data, log);
  }, deps.photoModelMaxWaitMs);
}

/**
 * The asset queue (`ASSET_QUEUE`). Its photo-model branch stays for the jobs an API from before the split left in it (and
 * for one rolled back alone): they are run as photo-model jobs, behind the gate. It can go once that queue holds no `pm-*`
 * job (waiting, delayed or active) after every API produces to `PHOTO_MODEL_QUEUE`.
 */
export function assetQueueProcessor<L extends QueueLog<L>>(deps: QueueProcessorDeps<L>, queue: string): (job: QueuedJob) => Promise<unknown> {
  return async (job) => {
    if (isPhotoModelJobType(typeOf(job.data))) return runPhotoModel(deps, job, queue);
    const data = job.data as AssetJob;
    return deps.gate.asset(async (waited) => {
      deps.log.info({ jobId: job.id, type: data.type, assetId: data.assetId, queue, ...(waited === 'NONE' ? {} : { waited }) }, 'job started');
      return deps.handleAsset(data, deps.log.child({ jobId: job.id }));
    }, deps.assetMaxWaitMs);
  };
}

/**
 * The photo-model queue (`PHOTO_MODEL_QUEUE`): the two photo-model jobs and (OC-11 slice 2a) the refinement layer's two jobs,
 * which take the same place behind asset jobs (a new upload never waits behind a refinement loop, R6.5). Anything else fails
 * at once, never retried.
 */
export function photoModelQueueProcessor<L extends QueueLog<L>>(deps: QueueProcessorDeps<L>, queue: string): (job: QueuedJob) => Promise<unknown> {
  return async (job) => {
    const handleRefine = deps.handleRefine;
    if (isRefineJobType(typeOf(job.data)) && handleRefine) {
      const log = deps.log.child({ jobId: job.id });
      return deps.gate.photoModel(async (waited) => {
        deps.log.info({ jobId: job.id, type: typeOf(job.data), queue, waited }, 'job started');
        return handleRefine(job.data, log);
      }, deps.photoModelMaxWaitMs);
    }
    if (!isPhotoModelJobType(typeOf(job.data))) throw new UnrecoverableError(`not a photo-model job on the ${queue} queue`);
    return runPhotoModel(deps, job, queue);
  };
}
