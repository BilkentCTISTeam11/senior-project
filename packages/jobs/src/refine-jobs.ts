/**
 * OC-11 slice 2a: the two worker jobs of an AI refinement run, on the photo-model queue (`PHOTO_MODEL_QUEUE`), behind the
 * asset jobs (R6.5: a new upload never waits behind a loop; `apps/worker/src/photo-model-queue.ts`). The run's PREPARE is the
 * `repair-asset` job of its `refine-v1` child, on the asset queue.
 *
 *   refine-apply    { runId, nonce }  applies the plan of the run's newest APPLY step to its accepted candidate
 *   refine-finalise { runId, nonce }  makes the child from the run's final candidate (or ends it as the raw scan)
 *
 * A payload carries ids and the wait's nonce only: no storage key, no plan, no text. The worker reads everything else from
 * the rows, and writes only while the run still waits for exactly this nonce (`capture_refine_runs.worker_nonce`), so a late
 * or doubled delivery changes nothing. A re-enqueue gets a new nonce (and so a new job id).
 */
import { z } from 'zod';

export const REFINE_APPLY_JOB = 'refine-apply';
export const REFINE_FINALISE_JOB = 'refine-finalise';
export const REFINE_JOB_TYPES = [REFINE_APPLY_JOB, REFINE_FINALISE_JOB] as const;
export type RefineJobType = (typeof REFINE_JOB_TYPES)[number];

/** A run id (uuid) and a nonce (uuid): both safe in a job id. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const refineJobSchema = z.strictObject({
  type: z.enum(REFINE_JOB_TYPES),
  runId: z.string().regex(UUID),
  nonce: z.string().regex(UUID),
});
export type RefineJob = z.infer<typeof refineJobSchema>;

export const isRefineJobType = (type: unknown): type is RefineJobType =>
  typeof type === 'string' && (REFINE_JOB_TYPES as readonly string[]).includes(type);

/** One job per wait: the nonce changes with every enqueue. No colon (BullMQ). */
export const refineJobId = (job: Pick<RefineJob, 'type' | 'runId' | 'nonce'>): string => `${job.type}-${job.runId}-${job.nonce}`;

/** As the photo-model jobs: one attempt per delivery; the API (or the worker's sweep) decides about a second one. */
export const REFINE_JOB_OPTIONS = {
  attempts: 1,
  removeOnComplete: { age: 24 * 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600, count: 1000 },
} as const;
