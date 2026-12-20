/**
 * OC-10a part 3c (spec D1, review B4): the two worker jobs of a photo-model run, on a queue of their own
 * (`PHOTO_MODEL_QUEUE`). Imported as `@keyif/jobs/photo-model`, with the key scheme of a run's files (`photo-model-keys.ts`).
 *
 *   photo-model-scan   { runId, wait, tries }  measures the run's scan; writes `scan_measure` or a failure code on the run
 *   photo-model-render { versionId, tries }    validates and renders a version; writes the version's result and the run
 *
 * A payload carries ids, the try number and (scan) the wait's nonce only: no storage key, no size, no text. The worker
 * reads everything else from the rows, and writes only while the run still waits for exactly this try
 * (`worker_tries`), so a late or doubled delivery changes nothing.
 *
 * `wait` names one wait of a run at SCAN_MEASURE: a run can wait there more than once (`waitForWorker` starts again at
 * try 1), and without it the second wait's job would carry the id of the first, which the queue still remembers and
 * would silently drop. It is what `waitForWorker` and `enqueueAgain` of the API's run store return: the wait's deadline
 * in milliseconds, in base 36. It is used for the job id only; the worker's guard does not read it. A render job needs
 * none: every wait at RENDER has a version of its own, and its id is in the job id.
 */
import { z } from 'zod';
import type { AssetBudget } from './index.js';
import { PHOTO_MODEL_RUN_ID } from './photo-model-keys.js';
import { PHOTO_MODEL_SCULPT_JOB, photoModelSculptJobId, type PhotoModelSculptJob } from './photo-model-sculpt.js';

export * from './photo-model-keys.js';
/** OC-11 slice 2a: the refinement layer's two jobs share this queue (and this entry, which already carries zod). */
export * from './refine-jobs.js';
/** OC-17 part S0: the DETAILED engine's build job (a queue of its own) and its `report.json` share this entry too. */
export * from './photo-model-sculpt.js';
/** OC-27 §5.0c B: the helper preludes a build job may name (their texts pinned by sha256; the worker prepends them). */
export * from './photo-model-prelude.js';
/** The budget a rendered version is validated against: the one `process-asset` applies when it is accepted. */
export type { AssetBudget };

/**
 * The queue of the two jobs (owner's rule before the route opens beyond his own vendor: a photo-model job must not delay an
 * ordinary scan conversion, nor the other way round). Until this queue they shared `ASSET_QUEUE` (`asset-pipeline`) and its
 * one slot; the worker still drains photo-model jobs left there by an API from before (`apps/worker/src/photo-model-queue.ts`).
 * Exported here, not from the root entry: that one is bundled alone into the offline catalogue inspector. No colon (a BullMQ
 * queue name is part of its Redis keys, `bull:<name>:…`).
 */
export const PHOTO_MODEL_QUEUE = 'photo-model';

export const PHOTO_MODEL_SCAN_JOB = 'photo-model-scan';
export const PHOTO_MODEL_RENDER_JOB = 'photo-model-render';
export const PHOTO_MODEL_JOB_TYPES = [PHOTO_MODEL_SCAN_JOB, PHOTO_MODEL_RENDER_JOB] as const;
export type PhotoModelJobType = (typeof PHOTO_MODEL_JOB_TYPES)[number];

/** The row's `worker_tries`: 1 for the first enqueue, 2 for the one re-enqueue (database CHECK 0..2). */
export const PHOTO_MODEL_WORKER_MAX_TRIES = 2;

/** Run and version ids are UUIDs (`randomUUID`; the database checks the run's). */
const id = z.string().regex(PHOTO_MODEL_RUN_ID);
const tries = z.number().int().min(1).max(PHOTO_MODEL_WORKER_MAX_TRIES);
/** A wait's nonce: lower-case base 36, so it is safe in a job id (no colon). */
export const PHOTO_MODEL_WAIT_NONCE = /^[0-9a-z]{1,16}$/;
const wait = z.string().regex(PHOTO_MODEL_WAIT_NONCE);

export const photoModelScanJobSchema = z.strictObject({ type: z.literal(PHOTO_MODEL_SCAN_JOB), runId: id, wait, tries });
export const photoModelRenderJobSchema = z.strictObject({ type: z.literal(PHOTO_MODEL_RENDER_JOB), versionId: id, tries });
export const photoModelJobSchema = z.discriminatedUnion('type', [photoModelScanJobSchema, photoModelRenderJobSchema]);

export type PhotoModelScanJob = z.infer<typeof photoModelScanJobSchema>;
export type PhotoModelRenderJob = z.infer<typeof photoModelRenderJobSchema>;
export type PhotoModelJob = z.infer<typeof photoModelJobSchema>;

/** Whether a queued payload says it is one of the two jobs (the worker then parses it with `photoModelJobSchema`). */
export const isPhotoModelJobType = (type: unknown): type is PhotoModelJobType =>
  typeof type === 'string' && (PHOTO_MODEL_JOB_TYPES as readonly string[]).includes(type);

/**
 * The BullMQ job id (BullMQ refuses a colon): `pm-scan-<runId>-<wait>-<try>`, `pm-render-<versionId>-<try>`. One id
 * per wait and try, so the re-enqueue after a deadline and a later wait of the same run are new jobs, and a doubled
 * enqueue of the same try is not.
 */
export function photoModelJobId(job: PhotoModelJob | PhotoModelSculptJob): string {
  // OC-17: the build job is not one of this queue's two (`photo-model-sculpt.ts`); its id is `pm-sculpt-<runId>-<wait>-<try>`.
  if (job.type === PHOTO_MODEL_SCULPT_JOB) return photoModelSculptJobId(job);
  const parsed = photoModelJobSchema.parse(job);
  return parsed.type === PHOTO_MODEL_SCAN_JOB ? `pm-scan-${parsed.runId}-${parsed.wait}-${parsed.tries}` : `pm-render-${parsed.versionId}-${parsed.tries}`;
}

/**
 * What the runner passes as a waiting row's deadline, in seconds from the enqueue. The wait in the queue counts
 * (orchestrator's choices of part 3c, 2026-11-15):
 *  - render: 1500 s. One try needs Blender's limit (480 s) and the runner link's margin (120 s); "2 x measured" is
 *    282 s (six views of the chair took 141 s on the live server, `OC-10a-server-measurements.md`). On top of those
 *    600 s the deadline covers one repair job in front (`REPAIR_TASK_TIMEOUT_MS`, 900 s): the jobs have their own queue
 *    now, but the worker's one Blender is shared, and a photo-model job waits until no asset job is in flight, at most
 *    that long (`QueueGate` of the worker).
 *  - scan: 600 s. A USDZ or FBX scan is converted by Blender within 180 s plus the link's 120 s; the rest is queue wait
 *    (a scan whose wait behind a repair passes it goes on unmeasured, as before).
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
export const PHOTO_MODEL_WORKER_FAILURE_CODES = ['BLENDER_UNAVAILABLE', 'RENDER_FAILED', 'VALIDATION', 'SCAN_UNREADABLE', 'SCULPT_UNAVAILABLE'] as const;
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
