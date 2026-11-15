/**
 * OC-10a part 3c (spec D1, review B4): the two worker jobs of a photo-model run, on the asset queue. Imported as
 * `@keyif/jobs/photo-model`, with the key scheme of a run's files (`photo-model-keys.ts`).
 *
 *   photo-model-scan   { runId, tries }      measures the run's scan; writes `scan_measure` or a failure code on the run
 *   photo-model-render { versionId, tries }  validates and renders a version; writes the version's result and the run
 *
 * A payload carries ids and the try number only: no storage key, no size, no text. The worker reads everything else
 * from the rows, and writes only while the run still waits for exactly this try (`worker_tries`), so a late or doubled
 * delivery changes nothing.
 */
import { z } from 'zod';
import type { AssetBudget } from './index.js';
import { PHOTO_MODEL_RUN_ID } from './photo-model-keys.js';

export * from './photo-model-keys.js';
/** The budget a rendered version is validated against: the one `process-asset` applies when it is accepted. */
export type { AssetBudget };

export const PHOTO_MODEL_SCAN_JOB = 'photo-model-scan';
export const PHOTO_MODEL_RENDER_JOB = 'photo-model-render';
export const PHOTO_MODEL_JOB_TYPES = [PHOTO_MODEL_SCAN_JOB, PHOTO_MODEL_RENDER_JOB] as const;
export type PhotoModelJobType = (typeof PHOTO_MODEL_JOB_TYPES)[number];

/** The row's `worker_tries`: 1 for the first enqueue, 2 for the one re-enqueue (database CHECK 0..2). */
export const PHOTO_MODEL_WORKER_MAX_TRIES = 2;

/** Run and version ids are UUIDs (`randomUUID`; the database checks the run's). */
const id = z.string().regex(PHOTO_MODEL_RUN_ID);
const tries = z.number().int().min(1).max(PHOTO_MODEL_WORKER_MAX_TRIES);

export const photoModelScanJobSchema = z.strictObject({ type: z.literal(PHOTO_MODEL_SCAN_JOB), runId: id, tries });
export const photoModelRenderJobSchema = z.strictObject({ type: z.literal(PHOTO_MODEL_RENDER_JOB), versionId: id, tries });
export const photoModelJobSchema = z.discriminatedUnion('type', [photoModelScanJobSchema, photoModelRenderJobSchema]);

export type PhotoModelScanJob = z.infer<typeof photoModelScanJobSchema>;
export type PhotoModelRenderJob = z.infer<typeof photoModelRenderJobSchema>;
export type PhotoModelJob = z.infer<typeof photoModelJobSchema>;

/** Whether a queued payload says it is one of the two jobs (the worker then parses it with `photoModelJobSchema`). */
export const isPhotoModelJobType = (type: unknown): type is PhotoModelJobType =>
  typeof type === 'string' && (PHOTO_MODEL_JOB_TYPES as readonly string[]).includes(type);

/**
 * The BullMQ job id (BullMQ refuses a colon): `pm-scan-<runId>-<try>`, `pm-render-<versionId>-<try>`. One id per try,
 * so the re-enqueue after a deadline is a new job and a doubled enqueue of the same try is not.
 */
export function photoModelJobId(job: PhotoModelJob): string {
  const parsed = photoModelJobSchema.parse(job);
  return parsed.type === PHOTO_MODEL_SCAN_JOB ? `pm-scan-${parsed.runId}-${parsed.tries}` : `pm-render-${parsed.versionId}-${parsed.tries}`;
}

/**
 * What the runner passes as a waiting row's deadline, in seconds from the enqueue. The wait in the queue counts, and the
 * two jobs share the asset queue's one slot (orchestrator's choices of part 3c, 2026-11-15):
 *  - render: 1500 s. One try needs Blender's limit (480 s) and the runner link's margin (120 s); "2 x measured" is
 *    282 s (six views of the chair took 141 s on the live server, `OC-10a-server-measurements.md`). On top of those
 *    600 s the deadline covers one repair job in front in the queue (`REPAIR_TASK_TIMEOUT_MS`, 900 s). This is for the
 *    first opening: before the route opens beyond the owner's vendor the two jobs get a queue of their own.
 *  - scan: 600 s. A USDZ or FBX scan is converted by Blender within 180 s plus the link's 120 s; the rest is queue wait.
 * The API's purge grace (`PHOTO_MODEL_PURGE_GRACE_SECONDS`, 1800 s) must stay above the render deadline.
 */
export const PHOTO_MODEL_WORKER_DEADLINE_SECONDS = { scan: 600, render: 1500 } as const;

/**
 * Options for both jobs. Two attempts: a database or storage fault is tried once more at once; everything slower is
 * the runner's deadline and its one re-enqueue. A finished job is kept for a while so that a doubled enqueue of the
 * same try is refused by its id.
 */
export const PHOTO_MODEL_JOB_OPTIONS = {
  attempts: 2,
  backoff: { type: 'fixed' as const, delay: 5_000 },
  removeOnComplete: { age: 3600, count: 500 },
  removeOnFail: { age: 24 * 3600 },
};

/** What a job writes instead of a result (D1); the same list as `PHOTO_MODEL_WORKER_FAILURE_CODES` of the API. */
export const PHOTO_MODEL_WORKER_FAILURE_CODES = ['BLENDER_UNAVAILABLE', 'RENDER_FAILED', 'VALIDATION', 'SCAN_UNREADABLE'] as const;
export type PhotoModelWorkerFailureCode = (typeof PHOTO_MODEL_WORKER_FAILURE_CODES)[number];
/** Failures that are the model's own: the render job's write ends the version (FAILED) with them. */
export const PHOTO_MODEL_VERSION_FAILURE_CODES = ['RENDER_FAILED', 'VALIDATION'] as const;

/**
 * What a job did, for the queue's log. Only `WRITTEN` changed a row.
 *  - `STALE`: the run no longer waits for this try (ended, cancelled, re-enqueued, already answered): nothing was done.
 *  - `REFUSED`: the work was done but the row write found the run no longer waiting; nothing is deleted.
 *  - `NO_RESULT`: the try stays open (the job's deadline, Blender's time limit): the runner's deadline decides.
 */
export interface PhotoModelJobResult {
  status: 'WRITTEN' | 'STALE' | 'REFUSED' | 'NO_RESULT';
  failureCode?: PhotoModelWorkerFailureCode;
  reason?: string;
  processingMs: number;
}
