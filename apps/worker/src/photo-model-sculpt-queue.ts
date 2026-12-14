/**
 * OC-17 part B1: the sculpt queue (`PHOTO_MODEL_SCULPT_QUEUE`), with its own Worker and NO `QueueGate`: a build runs no
 * Blender, so it neither waits for the asset or photo-model queues nor holds them up (`photo-model-queue.ts` is not
 * touched and knows nothing of this job). Anything but the build job fails at once, never retried.
 */
import { isPhotoModelSculptJobType } from '@keyif/jobs/photo-model';
import { UnrecoverableError } from 'bullmq';
import { handleSculptJob, type SculptJobDeps, type SculptJobResult, type SculptLog } from './photo-model/sculpt-job.js';

interface QueueLog<L> extends SculptLog {
  child(bindings: Record<string, unknown>): L;
}
interface QueuedJob {
  id?: string | undefined;
  data: unknown;
}
const typeOf = (data: unknown): unknown => (typeof data === 'object' && data !== null ? (data as { type?: unknown }).type : undefined);

export function sculptQueueProcessor<L extends QueueLog<L>>(context: { log: L; deps: SculptJobDeps; signal?: AbortSignal }, queue: string): (job: QueuedJob) => Promise<SculptJobResult> {
  return async (job) => {
    if (!isPhotoModelSculptJobType(typeOf(job.data))) throw new UnrecoverableError(`not a sculpt job on the ${queue} queue`);
    context.log.info({ jobId: job.id, type: typeOf(job.data), queue }, 'job started');
    // `signal` is the worker's shutdown: a step in flight is stopped and its container removed before the process goes.
    return handleSculptJob(job.data, context.log.child({ jobId: job.id }), context.deps, context.signal);
  };
}
