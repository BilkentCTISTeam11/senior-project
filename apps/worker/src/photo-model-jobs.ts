/**
 * OC-10a part 3c (spec D1, D8; review B4, M6, M8; the notes of the database review of part 2b) — the two worker jobs of
 * a photo-model run, and their one write each.
 *
 *   photo-model-scan    the run's scan asset, from its raw upload, as a measure   -> photo_model_runs.scan_measure
 *   photo-model-render  a version's built GLB: normalised, validated, six views   -> photo_model_versions + its run
 *
 * The rules both follow:
 *  - A payload carries ids and the try number. Keys, sizes and the declared size are read from the rows.
 *  - The worker never reads a vendor photo, an evidence key or evidence credentials. It reads two objects only: the
 *    scan asset's raw upload (asset bucket) and the version's `build.glb` (review bucket, written by the API).
 *  - It writes once, under the API's own guards (`recordScanResult`, `recordRenderResult` in
 *    `apps/api/src/photo-model/run-store.ts`; a test compares the statements): only while the run still waits for
 *    this step and this try and has no result. A late or doubled delivery changes nothing.
 *  - Immediately before every upload it asks again whether the run still waits for it (`workerMayWrite`), and uploads
 *    nothing when it does not.
 *  - When a write is refused it DELETES NOTHING. Objects are named by their content, so a second delivery has stored
 *    the very objects the first one's row points at. There is no delete in this file or among its dependencies; what
 *    nobody points at goes with the run's prefix at the purge.
 *  - What is not the model's or the scan's fault is never written as a verdict: the job's own stop, the row's
 *    deadline, Blender's time limit, a storage or database fault. The try stays open and the runner's deadline and
 *    its one re-enqueue decide (`WORKER_TIMEOUT` after the second for a render; a scan then goes on unmeasured).
 *  - Blender's plumbing (no runner, a lost connection) uses a try up the same way; only on the last try is it written
 *    as `BLENDER_UNAVAILABLE`. Blender switched off is written at once.
 *  - Where the job knows at once that its try is spent without a result (Blender's time limit or plumbing, a build or
 *    a scan file that is not there) it gives the try back: the wait's deadline is moved to now under the same guard
 *    (`expireWorkerDeadline`), so the runner acts at its next tick instead of after the rest of the deadline. A thrown
 *    fault (storage, the database) is not given back: the queue tries the job again first.
 *  - A build that parses but cannot be normalised, written, inspected or validated is the file's fault and ends the
 *    version as `VALIDATION` at once.
 *
 * Nothing here opens a connection: the database client, storage, the scan measurement and Blender are handed in
 * (`photo-model-wiring.ts` binds the worker's own; tests bind fakes).
 */
import { createHash } from 'node:crypto';
import {
  PHOTO_MODEL_GLB_MAX_BYTES, PHOTO_MODEL_RENDER_MAX_BYTES, PHOTO_MODEL_VERSION_FAILURE_CODES, PHOTO_MODEL_VIEWS, PHOTO_MODEL_WORKER_MAX_TRIES,
  isGlbKeyOf, parseRenders, photoModelBuildKey, photoModelGlbKey, photoModelJobSchema, photoModelRenderKey,
  type AssetBudget, type PhotoModelJobResult, type PhotoModelRender, type PhotoModelRenderJob, type PhotoModelScanJob,
  type PhotoModelView, type PhotoModelWorkerFailureCode,
} from '@keyif/jobs/photo-model';
import { BlenderInfrastructureError, ConversionError, plumbingFailure } from './convert.js';
import { inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb } from './glb.js';
import { photoModelLightOf, photoModelRenderFailure, type PhotoModelLightCandidate } from './photo-model-render.js';
import type { RawScanMeasure } from './photo-model-scan.js';

// ------------------------------------------------------------------------------------------------------------------ SQL

/**
 * `workerMayWrite` of the API's run store, as the worker's own statement: does the run still wait for this step and
 * this try, without a result? ($1 run id, $2 step, $3 try.)
 */
export const WORKER_MAY_WRITE_SQL = `
  SELECT id FROM photo_model_runs
  WHERE id = $1 AND status = 'WAITING_WORKER' AND step = $2 AND worker_tries = $3::int AND worker_result_at IS NULL`;

/** `recordScanResult`: the measure or a failure code, once. ($1 measure JSON or null, $2 failure code or null, $3 run id, $4 try.) */
export const RECORD_SCAN_RESULT_SQL = `
  UPDATE photo_model_runs SET scan_measure = $1::jsonb, worker_failure_code = $2, worker_result_at = now()
  WHERE id = $3 AND status = 'WAITING_WORKER' AND step = 'SCAN_MEASURE' AND worker_tries = $4::int AND worker_result_at IS NULL`;

/**
 * `recordRenderResult`: the run (result time, failure code) and the version (status and files), in one statement, once.
 * $1 failure code or null, $2 version id, $3 run id, $4 n, $5 try, $6 the version's new status (READY, FAILED, or
 * RENDERING when the failure does not end the version), $7 the version's failure code (only with FAILED), $8 GLB key,
 * $9 renders JSON, $10 validation JSON.
 */
export const RECORD_RENDER_RESULT_SQL = `
  WITH run AS (
    UPDATE photo_model_runs r SET worker_result_at = now(), worker_failure_code = $1
    FROM photo_model_versions v
    WHERE v.id = $2 AND v.run_id = $3 AND v.n = $4::int AND v.status = 'RENDERING' AND v.round_id = r.round_id
      AND r.id = v.run_id AND r.status = 'WAITING_WORKER' AND r.step = 'RENDER' AND r.worker_tries = $5::int AND r.worker_result_at IS NULL
    RETURNING r.id),
  version AS (
    UPDATE photo_model_versions v SET status = $6, failure_code = $7, glb_key = $8, renders = $9::jsonb,
      validation = $10::jsonb, rendered_at = now()
    FROM run
    WHERE v.id = $2 AND v.run_id = run.id AND v.status = 'RENDERING' AND $6::text <> 'RENDERING'
    RETURNING v.id)
  SELECT (SELECT count(*) FROM run)::int AS written, (SELECT count(*) FROM version)::int AS ended`;

/**
 * `expireWorkerDeadline`: the job gives its try back. Under the result writes' guard (this run, this step, this try, no
 * result) the wait's deadline becomes now, so the runner's next tick sends the job again (or ends the round when no
 * try is left) instead of the run idling until the deadline. It only ever moves a deadline EARLIER
 * (`worker_deadline_at > now()`), and never one of another try or step. Truncated to the millisecond, so the stored
 * moment is never ahead of the clock. ($1 run id, $2 step, $3 try.)
 */
export const EXPIRE_WORKER_DEADLINE_SQL = `
  UPDATE photo_model_runs SET worker_deadline_at = date_trunc('milliseconds', now())
  WHERE id = $1 AND status = 'WAITING_WORKER' AND step = $2 AND worker_tries = $3::int AND worker_result_at IS NULL AND worker_deadline_at > now()`;

/** How long the run still waits, in milliseconds, by the database's clock (the worker's own clock is never compared). */
const DEADLINE_MS = `(EXTRACT(EPOCH FROM (r.worker_deadline_at - now())) * 1000)::float8 AS deadline_ms`;

/**
 * What a scan job reads: the waiting run, the product's declared size, and the scan asset the RUN names (never an id
 * from the queue), only when it is a root vendor scan of the run's own product. `work.scanSliceHeights` is the
 * runner's optional list of slice heights in metres (D4); without it the measure slices every 40 mm up to 0.44 m.
 */
export const SCAN_TARGET_SQL = `
  SELECT r.id AS run_id, r.product_id, r.status, r.step, r.worker_tries, (r.worker_result_at IS NOT NULL) AS done, ${DEADLINE_MS},
    r.work -> 'scanSliceHeights' AS slice_heights, p.kind, p.width, p.depth, p.height, (p.deleted_at IS NOT NULL) AS product_deleted,
    a.id AS asset_id, a.tier, a.source_format, a.raw_object_key, a.repair_source_asset_id
  FROM photo_model_runs r
  LEFT JOIN products p ON p.id = r.product_id
  LEFT JOIN assets_3d a ON a.id = r.scan_asset_id AND a.product_id = r.product_id
  WHERE r.id = $1`;

/** What a render job reads: the version, its run, and the product's declared size. The input key follows from run id and n. */
export const RENDER_TARGET_SQL = `
  SELECT v.id AS version_id, v.run_id, v.n, v.status AS version_status, v.engine, v.build_report->'finish'->>'version' AS finish_version, (v.round_id = r.round_id) AS current_round,
    r.status, r.step, r.worker_tries, (r.worker_result_at IS NOT NULL) AS done, ${DEADLINE_MS}, p.kind, p.width, p.depth, p.height
  FROM photo_model_versions v
  JOIN photo_model_runs r ON r.id = v.run_id
  LEFT JOIN products p ON p.id = r.product_id
  WHERE v.id = $1`;

// --------------------------------------------------------------------------------------------------------- dependencies

/** The database client: `pg`'s pool in the worker, a fake in tests. */
export interface PhotoModelDb {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
}
/** The bytes, or why there are none. Any other fault is thrown and the job is tried again. */
export type PhotoModelObject = Buffer | 'MISSING' | 'TOO_LARGE';
export type ScanFormat = 'GLB' | 'GLTF' | 'OBJ' | 'FBX' | 'USDZ';
export interface PhotoModelLog {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

/** Everything the two jobs touch. There is no delete among them, on purpose. */
export interface PhotoModelJobDeps {
  db: PhotoModelDb;
  /** The scan asset's raw upload, from the asset bucket. */
  getScanRaw(key: string, signal: AbortSignal): Promise<PhotoModelObject>;
  /** A version's `build.glb`, from the review bucket. */
  getBuild(key: string, signal: AbortSignal): Promise<PhotoModelObject>;
  /** A normalised GLB or a render into the review bucket, under a key that names its bytes. */
  putObject(key: string, body: Buffer, signal: AbortSignal): Promise<void>;
  /** `measureRawScan` (part 3a). `signal` reaches the converter, so a conversion leaves Blender's line when the job stops. */
  measure(raw: Buffer, format: ScanFormat, declared: Declared, options: { sliceHeights?: readonly number[]; signal?: AbortSignal }): Promise<RawScanMeasure>;
  /** `renderPhotoModelViews` (part 3b). OC-22: `engine` is the version's (a DETAILED version has its own look). OC-30: `light`, the look of finish `f4` once chosen. */
  render(glb: Buffer, size: Declared, signal: AbortSignal, engine: 'FAST' | 'DETAILED', light?: PhotoModelLightCandidate): Promise<Record<PhotoModelView, Buffer>>;
  /** The asset budget `process-asset` applies when the version is accepted. */
  budget: AssetBudget;
}

interface Declared { width: number; depth: number; height: number }

// -------------------------------------------------------------------------------------------------------------- helpers

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const SCAN_FORMATS: readonly ScanFormat[] = ['GLB', 'GLTF', 'OBJ', 'FBX', 'USDZ'];

/**
 * The only shape of key a scan's raw upload has: what the API's upload routes make (`storage.newKey` under
 * `products/<productId>/raw`), for the run's own product. An allow-list, so no evidence key, review key or any other
 * object can be read through a row, whatever it says (OC-05).
 */
const RAW_UPLOAD_NAME = /^[0-9a-z]{1,16}-[0-9a-f]{12}\.(glb|gltf|obj|fbx|usdz)$/;
export function isScanRawKey(key: unknown, productId: unknown): key is string {
  if (typeof key !== 'string' || typeof productId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(productId)) return false;
  const prefix = `products/${productId}/raw/`;
  return key.startsWith(prefix) && RAW_UPLOAD_NAME.test(key.slice(prefix.length));
}

/** Plan rule 21, as the API's stores check it (`hasScoreKey`): nothing the worker stores holds a "score" key, at any depth. */
export function hasScoreKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasScoreKey);
  if (value === null || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, inner]) => key.toLowerCase() === 'score' || hasScoreKey(inner));
}
/** The JSON text of what a job stores, refused when it holds a score key (a programming error: thrown, never stored). */
function storedJson(value: Record<string, unknown>, name: string): string {
  if (hasScoreKey(value)) throw new Error(`photo-model job: ${name} holds a "score" key (plan rule 21)`);
  return JSON.stringify(value);
}

/** The reason the job's own clock aborts with: the row's deadline has come. */
class WorkerDeadline extends Error {
  constructor() { super('The photo-model job reached its row deadline'); this.name = 'WorkerDeadline'; }
}

/**
 * `work`, but it settles as soon as `signal` aborts (with the signal's reason). The abandoned work keeps running to
 * its own end and its outcome is dropped: a Blender job that waits in the line sees the aborted signal when its turn
 * comes and does not start.
 */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true });
    work.then((value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
      (error: unknown) => { signal.removeEventListener('abort', onAbort); reject(error); });
  });
}

/** The product's size as three positive numbers of metres, or null. */
function declaredOf(row: Record<string, unknown>): Declared | null {
  if (row.kind !== 'OBJECT') return null;
  const size = { width: Number(row.width), depth: Number(row.depth), height: Number(row.height) };
  const usable = [row.width, row.depth, row.height].every((value) => value !== null && value !== undefined)
    && [size.width, size.depth, size.height].every((value) => Number.isFinite(value) && value > 0);
  return usable ? size : null;
}

/** The runner's slice heights, when the row holds a plain list of them (metres, up to 3 m); otherwise the default. */
function sliceHeightsOf(value: unknown): number[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > 64) return undefined;
  return value.every((height) => typeof height === 'number' && Number.isFinite(height) && height > 0 && height <= 3) ? (value as number[]) : undefined;
}

const waitsFor = (row: Record<string, unknown>, step: 'SCAN_MEASURE' | 'RENDER', tries: number): boolean =>
  row.status === 'WAITING_WORKER' && row.step === step && Number(row.worker_tries) === tries && row.done !== true;

/** A Blender run that was ended at its time limit (in any mode, wrapped by a converter or not). */
const isBlenderTimeLimit = (error: unknown): boolean =>
  (error instanceof ConversionError && error.plumbing ? error.plumbing : plumbingFailure(error)) === 'TIMEOUT';

/** Blender is switched off here (`BLENDER_MODE=off`): `blenderWorkspace` says so before it does anything. */
const isBlenderOff = (error: unknown): boolean => error instanceof ConversionError && error.code === 'BLENDER_UNAVAILABLE';

/** Blender could not do the work for a reason that is neither the file's nor the job's own stop. */
const isBlenderPlumbing = (error: unknown): boolean =>
  error instanceof BlenderInfrastructureError || (error instanceof ConversionError && error.plumbing !== undefined && error.plumbing !== 'ABORTED');

/**
 * The job's clock: aborts at the row's deadline (after it the runner re-enqueues or fails the round, and this try's
 * write would be refused), and when the caller's own signal does. `expired()` tells the two apart.
 */
function jobClock(deadlineMs: number, outer?: AbortSignal): { signal: AbortSignal; expired: () => boolean; stop: () => void } {
  const controller = new AbortController();
  const reason = new WorkerDeadline();
  const timer = setTimeout(() => controller.abort(reason), Math.min(Math.max(1, Math.ceil(deadlineMs)), 3_600_000));
  timer.unref();
  const signal = outer ? AbortSignal.any([outer, controller.signal]) : controller.signal;
  return { signal, expired: () => controller.signal.aborted, stop: () => clearTimeout(timer) };
}

// ---------------------------------------------------------------------------------------------------------------- entry

/** Both jobs. `payload` is what the queue delivered; `signal` is the caller's own stop, if it has one. */
export async function handlePhotoModelJob(payload: unknown, log: PhotoModelLog, deps: PhotoModelJobDeps, signal?: AbortSignal): Promise<PhotoModelJobResult> {
  const started = Date.now();
  const parsed = photoModelJobSchema.safeParse(payload);
  // A payload that is not ours can never become one: no retry, no write.
  if (!parsed.success) {
    log.warn({ issues: parsed.error.issues.map((issue) => issue.path.join('.')) }, 'photo-model job refused: invalid payload');
    return { status: 'STALE', reason: 'PAYLOAD_INVALID', processingMs: 0 };
  }
  const job = parsed.data;
  const outcome = job.type === 'photo-model-scan' ? await scanJob(job, log, deps, signal) : await renderJob(job, log, deps, signal);
  const result: PhotoModelJobResult = { ...outcome, processingMs: Date.now() - started };
  log.info({ type: job.type, tries: job.tries, status: result.status, failureCode: result.failureCode, reason: result.reason, ms: result.processingMs }, 'photo-model job done');
  return result;
}

type Outcome = Omit<PhotoModelJobResult, 'processingMs'>;
const stale = (reason: string): Outcome => ({ status: 'STALE', reason });
const noResult = (reason: string): Outcome => ({ status: 'NO_RESULT', reason });

/**
 * Nothing is written and the try is used up NOW: the wait's deadline is moved to this moment under the result writes'
 * guard, so the runner's next tick sends the job again or, with no try left, ends the round (`WORKER_TIMEOUT` for a
 * render; a scan goes on unmeasured). Without this a failure of seconds would leave the run idle for the rest of its
 * deadline. A refused write (the run no longer waits for this try) changes nothing, as with a result.
 */
async function giveTryBack(deps: PhotoModelJobDeps, log: PhotoModelLog, job: { runId: string; step: 'SCAN_MEASURE' | 'RENDER'; tries: number }, reason: string): Promise<Outcome> {
  const given = await deps.db.query(EXPIRE_WORKER_DEADLINE_SQL, [job.runId, job.step, job.tries]);
  log.warn({ runId: job.runId, step: job.step, tries: job.tries, reason, deadlineMoved: given.rowCount === 1 }, 'photo-model job gives its try back');
  return noResult(reason);
}

// ----------------------------------------------------------------------------------------------------------------- scan

async function scanJob(job: PhotoModelScanJob, log: PhotoModelLog, deps: PhotoModelJobDeps, outer?: AbortSignal): Promise<Outcome> {
  const { rows } = await deps.db.query(SCAN_TARGET_SQL, [job.runId]);
  const row = rows[0];
  if (!row || !waitsFor(row, 'SCAN_MEASURE', job.tries)) return stale('RUN_NOT_WAITING');
  const deadlineMs = Number(row.deadline_ms);
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) return noResult('DEADLINE_PASSED');

  const write = async (result: { measure: Record<string, unknown> } | { failureCode: PhotoModelWorkerFailureCode; reason: string }): Promise<Outcome> => {
    const measure = 'measure' in result ? storedJson(result.measure, 'scan_measure') : null;
    const failure = 'failureCode' in result ? result.failureCode : null;
    const written = await deps.db.query(RECORD_SCAN_RESULT_SQL, [measure, failure, job.runId, job.tries]);
    // Refused: the run ended, was re-enqueued or already has its answer. Nothing to undo: a scan job stores no object.
    if (written.rowCount !== 1) return { status: 'REFUSED', ...('failureCode' in result ? { failureCode: result.failureCode, reason: result.reason } : {}) };
    return 'failureCode' in result ? { status: 'WRITTEN', failureCode: result.failureCode, reason: result.reason } : { status: 'WRITTEN' };
  };
  const unreadable = (reason: string): Promise<Outcome> => write({ failureCode: 'SCAN_UNREADABLE', reason });
  const giveBack = (reason: string): Promise<Outcome> => giveTryBack(deps, log, { runId: job.runId, step: 'SCAN_MEASURE', tries: job.tries }, reason);

  const declared = declaredOf(row);
  if (!declared) return unreadable('DECLARED_SIZE_MISSING');
  // A deleted product's run is on its way to the purge: nothing of it is read.
  if (row.product_deleted === true) return unreadable('PRODUCT_DELETED');
  const format = SCAN_FORMATS.find((name) => name === row.source_format);
  const key = row.raw_object_key;
  // The run's scan must be a root vendor scan of the run's own product (D4); anything else is not measured.
  if (!row.asset_id || row.tier !== 'TIER3_VENDOR_SCAN' || row.repair_source_asset_id || !format || typeof key !== 'string' || key === '') return unreadable('SCAN_ASSET_UNUSABLE');
  // OC-05: only a raw upload of this product is ever read here, whatever a row says.
  if (!isScanRawKey(key, row.product_id)) return unreadable('SCAN_KEY_REFUSED');

  const clock = jobClock(deadlineMs, outer);
  try {
    const raw = await deps.getScanRaw(key, clock.signal);
    // The row names a file that is not there: not a verdict on the scan. The try is given back; after the last one
    // the run goes on unmeasured (`workerDeadlineEffect`).
    if (raw === 'MISSING') return await giveBack('SCAN_FILE_MISSING');
    if (raw === 'TOO_LARGE') return await unreadable('SCAN_FILE_TOO_LARGE');
    clock.signal.throwIfAborted();
    const sliceHeights = sliceHeightsOf(row.slice_heights);
    let measured: RawScanMeasure;
    try {
      measured = await abortable(deps.measure(raw, format, declared, { ...(sliceHeights ? { sliceHeights } : {}), signal: clock.signal }), clock.signal);
    } catch (error) {
      if (clock.signal.aborted) throw error;
      if (isBlenderPlumbing(error)) {
        log.warn({ runId: job.runId, tries: job.tries, err: (error as Error).message.split('\n')[0] }, 'scan conversion failed for a reason that is not the scan\'s');
        // The measure is optional (D1: an unavailable Blender lets the run go on unmeasured). On the last try a
        // Blender that cannot do the conversion is written as that; before it the try is given back at once.
        if (job.tries >= PHOTO_MODEL_WORKER_MAX_TRIES) return await write({ failureCode: 'BLENDER_UNAVAILABLE', reason: 'BLENDER_PLUMBING_LAST_TRY' });
        return await giveBack(isBlenderTimeLimit(error) ? 'BLENDER_TIME_LIMIT' : 'BLENDER_PLUMBING');
      }
      throw error;
    }
    if (!measured.ok) return await write({ failureCode: measured.code, reason: measured.message.slice(0, 200) });
    return await write({ measure: { schemaVersion: 1, scanAssetId: row.asset_id, sourceFormat: format, inputSha256: sha256(raw), measure: measured.measure } });
  } catch (error) {
    // The row's deadline came: the try stays open and the runner decides. Anything else (the caller's stop, storage,
    // the database, Blender plumbing before the last try) is thrown so that the queue tries the job again.
    if (clock.expired()) return noResult('DEADLINE');
    throw error;
  } finally {
    clock.stop();
  }
}

// --------------------------------------------------------------------------------------------------------------- render

type Validation = Record<string, unknown>;
const issue = (code: string, params: Record<string, number | string> = {}): { code: string; params: Record<string, number | string> } => ({ code, params });

async function renderJob(job: PhotoModelRenderJob, log: PhotoModelLog, deps: PhotoModelJobDeps, outer?: AbortSignal): Promise<Outcome> {
  const { rows } = await deps.db.query(RENDER_TARGET_SQL, [job.versionId]);
  const row = rows[0];
  if (!row || !waitsFor(row, 'RENDER', job.tries) || row.version_status !== 'RENDERING' || row.current_round !== true) return stale('RUN_NOT_WAITING');
  const deadlineMs = Number(row.deadline_ms);
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) return noResult('DEADLINE_PASSED');
  const runId = String(row.run_id);
  const n = Number(row.n);
  const version = { runId, n };

  /** The one write. A failure that is the model's ends the version; any other leaves it RENDERING for the runner. */
  const write = async (result: { glbKey: string; renders: PhotoModelRender[]; validation: Validation }
    | { failureCode: PhotoModelWorkerFailureCode; reason: string; validation?: Validation }): Promise<Outcome> => {
    let status: 'READY' | 'FAILED' | 'RENDERING';
    let failure: string | null = null;
    let glbKey: string | null = null;
    let renders: string | null = null;
    if ('failureCode' in result) {
      failure = result.failureCode;
      status = (PHOTO_MODEL_VERSION_FAILURE_CODES as readonly string[]).includes(failure) ? 'FAILED' : 'RENDERING';
    } else {
      const checked = parseRenders(result.renders, version);
      if (!checked || !isGlbKeyOf(result.glbKey, version)) throw new Error('photo-model render: the keys do not lie under this run and version');
      status = 'READY';
      glbKey = result.glbKey;
      renders = JSON.stringify(checked);
    }
    const validation = result.validation === undefined ? null : storedJson(result.validation, 'validation');
    const written = await deps.db.query(RECORD_RENDER_RESULT_SQL,
      [failure, job.versionId, runId, n, job.tries, status, status === 'FAILED' ? failure : null, glbKey, renders, validation]);
    const failed = 'failureCode' in result ? { failureCode: result.failureCode, reason: result.reason } : {};
    // Refused: late, doubled, cancelled or ended. NOTHING IS DELETED: the stored objects may be the winner's.
    if (Number(written.rows[0]?.written) !== 1) return { status: 'REFUSED', ...failed };
    return { status: 'WRITTEN', ...failed };
  };
  const mayWrite = async (): Promise<boolean> => (await deps.db.query(WORKER_MAY_WRITE_SQL, [runId, 'RENDER', job.tries])).rows.length === 1;
  const giveBack = (reason: string): Promise<Outcome> => giveTryBack(deps, log, { runId, step: 'RENDER', tries: job.tries }, reason);
  /** The file itself cannot be used: the version ends as VALIDATION, with the step that refused it as the issue. */
  const invalid = (code: string, error?: unknown): Promise<Outcome> => {
    if (error !== undefined) log.warn({ versionId: job.versionId, code, err: (error as Error).message?.split('\n')[0] }, 'photo-model build refused');
    return write({ failureCode: 'VALIDATION', reason: code, validation: { schemaVersion: 1, issues: [issue(code)] } });
  };

  // A product without a size cannot be validated or framed. Not the model's doing, but no later try changes it.
  const declared = declaredOf(row);
  if (!declared) return invalid('DECLARED_SIZE_MISSING');

  const clock = jobClock(deadlineMs, outer);
  const { signal } = clock;
  try {
    // The input: the version's own build, by the key its run id and number give. No key comes from the queue.
    const build = await deps.getBuild(photoModelBuildKey(runId, n), signal);
    // The API wrote no build, or it is gone: not the model's fault, so no verdict on the version. The try is given
    // back; after the last one the round ends as WORKER_TIMEOUT.
    if (build === 'MISSING') return await giveBack('BUILD_MISSING');
    // The build's own size: over what the worker reads at all.
    if (build === 'TOO_LARGE') return await invalid('BUILD_TOO_LARGE');
    signal.throwIfAborted();

    // The package's GLB writer is unchecked: the worker's own reader, normaliser and validator decide. Each of them is
    // deterministic on the same bytes, so a throw from any is a verdict on the file, written at once; left thrown it
    // would cost every try and its deadline and end as a timeout that says nothing.
    let doc;
    try { doc = await readGlb(build); } catch (error) { return await invalid('GLB_INVALID', error); }
    try { doc = await normalizeGlb(doc); } catch (error) { return await invalid('GLB_NORMALISE_FAILED', error); }
    let glb: Buffer;
    try { glb = await writeGlb(doc); } catch (error) { return await invalid('GLB_WRITE_FAILED', error); }
    let report;
    try { report = await inspectGlb(doc); } catch (error) { return await invalid('GLB_INSPECT_FAILED', error); }
    let issues;
    try {
      issues = validateGlb(report, glb.length, deps.budget, declared).map((found) => issue(found.code, found.params ?? {}));
    } catch (error) { return await invalid('GLB_VALIDATE_FAILED', error); }
    if (glb.length > PHOTO_MODEL_GLB_MAX_BYTES && !issues.some((found) => found.code === 'FILE_OVER_BUDGET')) {
      issues.push(issue('FILE_OVER_BUDGET', { bytes: glb.length, limit: PHOTO_MODEL_GLB_MAX_BYTES }));
    }
    const glbSha = sha256(glb);
    const validation: Validation = { schemaVersion: 1, issues, sha256: glbSha, fileSize: glb.length, triangleCount: report.triangleCount,
      bounds: report.size, declared };
    if (issues.length > 0) return await write({ failureCode: 'VALIDATION', reason: issues.map((found) => found.code).join(','), validation });
    signal.throwIfAborted();

    let views: Record<PhotoModelView, Buffer>;
    try {
      views = await abortable(deps.render(glb, declared, signal, row.engine === 'DETAILED' ? 'DETAILED' : 'FAST', photoModelLightOf(row.engine, row.finish_version)), signal);
    } catch (error) {
      if (signal.aborted) throw error;
      // Part 3c's decision: Blender's time limit is not a verdict and does not pause enrolment. It uses this try up:
      // nothing is written, the try is given back, and the runner sends the job once more, then WORKER_TIMEOUT.
      if (isBlenderTimeLimit(error)) return await giveBack('BLENDER_TIME_LIMIT');
      const failureCode = photoModelRenderFailure(error, signal); // throws the job's own stop on
      log.warn({ versionId: job.versionId, failureCode, tries: job.tries, err: (error as Error).message.split('\n')[0] }, 'photo-model render failed');
      if (failureCode === 'RENDER_FAILED') return await write({ failureCode, reason: 'BLENDER_VERDICT', validation });
      // Blender switched off is a setting no later try changes: written at once.
      if (isBlenderOff(error)) return await write({ failureCode, reason: 'BLENDER_OFF', validation });
      // A runner that is gone, a lost connection, a binary that cannot start (a deploy restarts the runner): the try is
      // given back and nothing is written, so the runner sends the job once more at its next tick. Only on the last
      // try is it written; the round then fails with BLENDER_UNAVAILABLE and enrolment pauses (orchestrator's choice,
      // 2026-11-15).
      if (job.tries < PHOTO_MODEL_WORKER_MAX_TRIES) return await giveBack('BLENDER_PLUMBING');
      return await write({ failureCode, reason: 'BLENDER_PLUMBING_LAST_TRY', validation });
    }

    // Every view, within the cap, before anything is stored.
    const objects: { key: string; bytes: Buffer }[] = [{ key: photoModelGlbKey(runId, n, glbSha), bytes: glb }];
    const renders: PhotoModelRender[] = [];
    for (const view of PHOTO_MODEL_VIEWS) {
      const png = views[view];
      if (!Buffer.isBuffer(png) || png.length < 1 || png.length > PHOTO_MODEL_RENDER_MAX_BYTES) {
        return await write({ failureCode: 'RENDER_FAILED', reason: `RENDER_SIZE_${view}`, validation });
      }
      const key = photoModelRenderKey(runId, n, sha256(png), view);
      objects.push({ key, bytes: png });
      renders.push({ view, key, bytes: png.length });
    }

    // Review B1 of part 2b: ask immediately before each upload, and store nothing once the run no longer waits.
    for (const object of objects) {
      if (!(await mayWrite())) return stale('RUN_NOT_WAITING_BEFORE_UPLOAD');
      signal.throwIfAborted();
      await deps.putObject(object.key, object.bytes, signal);
    }
    return await write({ glbKey: objects[0]!.key, renders, validation });
  } catch (error) {
    // The row's deadline: the try stays open, the runner decides. Everything else is thrown for the queue to retry:
    // the caller's stop, storage, the database. None of it is the model's fault and none of it is written.
    if (clock.expired()) return noResult('DEADLINE');
    throw error;
  } finally {
    clock.stop();
  }
}
