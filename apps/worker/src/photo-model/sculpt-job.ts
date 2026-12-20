/**
 * OC-17 part B1 (spec §5.6b, §6.1, §8): the DETAILED engine's build job, `photo-model-sculpt`, on its own queue.
 *
 *   read the build's source -> python (a Python build) -> eval -> same-material union -> three previews
 *     -> the files and `report.json` under `b<build>/w<wait>-<try>/` -> the row's write-back
 *
 * OC-27 step 2 part 1: a payload with `mode: 'plan'` (sent only on `sc-4b` runs) skips the union (the parts are the agent's
 * construction parts, so neither the join nor its "join them with add()" note) and renders the three previews in clay
 * (`clayEpilogue`: one light tone per material, the edge lines kept) under the same file names. The stored script,
 * `out.glb` and the report's shape are as without the mode.
 *
 * OC-27 §5.0c B (architect review item 6): a Python build whose payload names a prelude (`prelude: 'p1'`, or `'p2'` since §5.0f; sent only on `sc-4c`
 * runs) runs `photoModelPreludeProgram(prelude, source)` (the pinned helper prelude, then the source from base64, run as
 * `exec(compile(src, 'program', 'exec'))`) instead of the source; the stored source stays the agent's own (the API wrote it),
 * and the report names the prelude. The input cap of the step applies to that program, which every source within its own cap
 * (`source.py`, 64 KiB) fits; the script cap applies to what the program printed, as before.
 *
 * Its rules:
 *  - The payload carries ids and numbers. The source is read from the one key they name; nothing else of a run is read,
 *    and no vendor photo ever reaches the worker.
 *  - Model-written code runs only inside the `SculptRunner` (sandbox). Nothing of it is logged: the log holds exit codes,
 *    durations, counts and the kill reason.
 *  - ONE wall budget of 150 s for all steps, inside the row's deadline. A step gets `min(its cap, what is left)`.
 *  - Whatever the script causes is a REPORT: a Python error, a forma error, a timeout, an output over its cap, a killed
 *    process. The run's write-back then carries no failure code, and the agent reads the report as a failed tool result.
 *    Only a sandbox that is not there is a job failure (`SCULPT_UNAVAILABLE`).
 *  - Stale results (§5.6b): every wait starts at try 1, so the try cannot tell build k from build k-1. The target read,
 *    the check before each upload, the write-back and the give-back all also match the row's round and the wait
 *    itself, `(EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint = waitMs`, the number the wait's nonce is made of.
 *  - It writes only under its own try's directory and deletes nothing.
 *
 * TODO(A2, spec §5.6b): `build` and `language` come from the payload alone. The row does not hold the build number yet, so
 * the guards cannot match them; once `work.lastBuild` is written by the API's loop, the target read must compare both.
 */
import {
  PHOTO_MODEL_PREVIEW_VIEWS, PHOTO_MODEL_SCULPT_FILE_MAX_BYTES, PHOTO_MODEL_SCULPT_JOB_BUDGET_MS, PHOTO_MODEL_SCULPT_REPORT_VERSION,
  photoModelPreludeProgram, photoModelPreviewFile, photoModelSculptJobSchema, photoModelSculptOutputKey, photoModelSculptReportSchema, photoModelSculptSourceKey,
  type PhotoModelPreviewView, type PhotoModelSculptJob, type PhotoModelSculptOutputFile, type PhotoModelSculptPrelude, type PhotoModelSculptReport, type PhotoModelSculptStatus,
} from '@keyif/jobs/photo-model';
import {
  clayEpilogue, describeBuilt, glbMaterials, isPreviewPng, overlapNote, parseObservation, planUnion, reportMessage, reportNotes, unionEpilogue, unionHeld,
  type BuiltModel, type UnionGroup,
} from './sculpt-report.js';
import { bakeNodeTransforms } from './sculpt-glb.js';
import { SCULPT_INPUT_MAX_BYTES, SCULPT_LIMITS, SCULPT_PREVIEW_SIZE, SCULPT_UNION_WALL_MS, SculptUnavailableError, type SculptJob, type SculptResult, type SculptRunner } from './sculpt-types.js';

/**
 * The one failure code of the job. NOT yet in `PHOTO_MODEL_WORKER_FAILURE_CODES` of `@keyif/jobs` nor in the API's list
 * (spec §5.7 adds it to both, part A1); the column's CHECK takes any upper-case code.
 */
export const SCULPT_UNAVAILABLE = 'SCULPT_UNAVAILABLE';
export const SCULPT_STEP = 'AGENT_BUILD';

// ------------------------------------------------------------------------------------------------------------------ SQL

/** The wait itself, as the API's run store spells it (`WAIT_MS`, `run-store.ts`): the row's deadline in whole milliseconds. */
const WAIT_IS = (parameter: string): string => `(EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint = ${parameter}::bigint`;
/** This run waits at AGENT_BUILD for this round, this try and this wait, without a result. ($1 run, $2 round, $3 try, $4 waitMs.) */
const WAITS_FOR_THIS = `id = $1 AND status = 'WAITING_WORKER' AND step = '${SCULPT_STEP}' AND round_id = $2 AND worker_tries = $3::int AND worker_result_at IS NULL AND ${WAIT_IS('$4')}`;

/** What the job reads first: is it still awaited, and for how long (by the database's clock). */
export const SCULPT_TARGET_SQL = `
  SELECT id, (EXTRACT(EPOCH FROM (worker_deadline_at - now())) * 1000)::float8 AS deadline_ms
  FROM photo_model_runs
  WHERE ${WAITS_FOR_THIS}`;

/** Before every upload. */
export const SCULPT_MAY_WRITE_SQL = `
  SELECT id FROM photo_model_runs
  WHERE ${WAITS_FOR_THIS}`;

/** The write-back, once: the result time and a failure code or null. ($5 failure code.) */
export const RECORD_SCULPT_RESULT_SQL = `
  UPDATE photo_model_runs SET worker_result_at = now(), worker_failure_code = $5
  WHERE ${WAITS_FOR_THIS}`;

/** The give-back: this wait's deadline becomes now, and only ever earlier. After it the wait is another one. */
export const EXPIRE_SCULPT_DEADLINE_SQL = `
  UPDATE photo_model_runs SET worker_deadline_at = date_trunc('milliseconds', now())
  WHERE ${WAITS_FOR_THIS} AND worker_deadline_at > now()`;

// --------------------------------------------------------------------------------------------------------- dependencies

export interface SculptDb {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
}
export interface SculptLog {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}
export type SculptObject = Buffer | 'MISSING' | 'TOO_LARGE';

/** Everything the job touches. No delete among them. */
export interface SculptJobDeps {
  db: SculptDb;
  /** The build's source (`b<k>/source.py` or `b<k>/script.forma`), capped by its name. */
  getSource(key: string, signal: AbortSignal): Promise<SculptObject>;
  /** One file of this try's directory. */
  putOutput(key: string, body: Buffer, signal: AbortSignal): Promise<void>;
  /** The sandbox, checked. Rejects with `SculptUnavailableError`, or with `signal`'s reason when the job's clock ends first. */
  runner(signal?: AbortSignal): Promise<SculptRunner>;
  /** For tests: the job's budget (default `PHOTO_MODEL_SCULPT_JOB_BUDGET_MS`). */
  budgetMs?: number;
}

export interface SculptJobResult {
  status: 'WRITTEN' | 'STALE' | 'REFUSED' | 'NO_RESULT';
  failureCode?: typeof SCULPT_UNAVAILABLE;
  /** The report's status, when one was written. */
  build?: PhotoModelSculptStatus;
  reason?: string;
  processingMs: number;
}
type Outcome = Omit<SculptJobResult, 'processingMs'>;

/** What is kept of the row's deadline for the uploads and the write-back. */
const WRITE_RESERVE_MS = 5_000;
/** A step is not started with less than this left. */
const MIN_STEP_MS = 1_000;

class RowDeadline extends Error {
  constructor() { super('The sculpt job reached its row deadline'); this.name = 'RowDeadline'; }
}
const STEP_BUDGET = new Error('The sculpt step reached its share of the job budget');

type Step = NonNullable<PhotoModelSculptReport['steps']['eval']>;
type Ran = { result: SculptResult; step: Step } | { result: null; step: Step };

// ---------------------------------------------------------------------------------------------------------------- entry

export async function handleSculptJob(payload: unknown, log: SculptLog, deps: SculptJobDeps, outer?: AbortSignal): Promise<SculptJobResult> {
  const started = Date.now();
  const parsed = photoModelSculptJobSchema.safeParse(payload);
  if (!parsed.success) {
    log.warn({ issues: parsed.error.issues.map((issue) => issue.path.join('.')) }, 'sculpt job refused: invalid payload');
    return { status: 'STALE', reason: 'PAYLOAD_INVALID', processingMs: 0 };
  }
  const outcome = await sculptJob(parsed.data, log, deps, started, outer);
  const result: SculptJobResult = { ...outcome, processingMs: Date.now() - started };
  log.info({ runId: parsed.data.runId, build: parsed.data.build, tries: parsed.data.tries, status: result.status, built: result.build, failureCode: result.failureCode,
    reason: result.reason, ms: result.processingMs }, 'sculpt job done');
  return result;
}

async function sculptJob(job: PhotoModelSculptJob, log: SculptLog, deps: SculptJobDeps, started: number, outer?: AbortSignal): Promise<Outcome> {
  const guard = [job.runId, job.roundId, job.tries, job.waitMs];
  const { rows } = await deps.db.query(SCULPT_TARGET_SQL, guard);
  if (!rows[0]) return { status: 'STALE', reason: 'RUN_NOT_WAITING' };
  const deadlineMs = Number(rows[0].deadline_ms);
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) return { status: 'NO_RESULT', reason: 'DEADLINE_PASSED' };
  // Picked up too late to run even one step and write: that is the queue's time, not the script's. The try is given back
  // (the runner sends the job again once); telling the agent "took too long; simplify" would blame its script.
  if (deadlineMs < WRITE_RESERVE_MS + MIN_STEP_MS) {
    const given = await deps.db.query(EXPIRE_SCULPT_DEADLINE_SQL, guard);
    log.warn({ runId: job.runId, build: job.build, tries: job.tries, deadlineMoved: given.rowCount === 1 }, 'sculpt job gives its try back: picked up too late');
    return { status: 'NO_RESULT', reason: 'PICKED_UP_TOO_LATE' };
  }

  // The job's clock: the row's deadline (after it this try's write would be refused), and the caller's own stop.
  const rowClock = new AbortController();
  const rowTimer = setTimeout(() => rowClock.abort(new RowDeadline()), Math.min(Math.ceil(deadlineMs), 3_600_000));
  rowTimer.unref();
  const signal = outer ? AbortSignal.any([outer, rowClock.signal]) : rowClock.signal;
  const end = Math.min(started + (deps.budgetMs ?? PHOTO_MODEL_SCULPT_JOB_BUDGET_MS), started + deadlineMs - WRITE_RESERVE_MS);
  const left = (): number => end - Date.now();

  const attempt = { build: job.build, wait: job.wait, tries: job.tries };
  const mayWrite = async (): Promise<boolean> => (await deps.db.query(SCULPT_MAY_WRITE_SQL, guard)).rows.length === 1;
  const record = async (failureCode: typeof SCULPT_UNAVAILABLE | null): Promise<boolean> => (await deps.db.query(RECORD_SCULPT_RESULT_SQL, [...guard, failureCode])).rowCount === 1;

  try {
    let runner: SculptRunner;
    try {
      runner = await deps.runner(signal);
    } catch (error) {
      if (error instanceof SculptUnavailableError) return await unavailable(error);
      throw error;
    }

    /** One step with `min(cap, what is left)`. `result: null`: it was not started, or it ran out of its time. */
    const run = async (step: SculptJob, capMs: number): Promise<Ran> => {
      const wall = Math.min(capMs, left());
      if (wall < MIN_STEP_MS) return { result: null, step: { exit: null, killed: 'TIMEOUT', ms: 0 } };
      const budget = new AbortController();
      // Until the step has the sandbox, only the job's budget runs; the step's own wall starts when the step does.
      let timer = setTimeout(() => budget.abort(STEP_BUDGET), left());
      let at = Date.now();
      const onStart = (): void => {
        clearTimeout(timer);
        at = Date.now();
        timer = setTimeout(() => budget.abort(STEP_BUDGET), Math.max(0, Math.min(capMs, left())));
      };
      try {
        const result = await runner.run(step, AbortSignal.any([signal, budget.signal]), onStart);
        return { result: result.killed === 'TIMEOUT' ? null : result, step: { exit: result.killed ? null : result.exit, killed: result.killed, ms: Date.now() - at } } as Ran;
      } catch (error) {
        if (error === STEP_BUDGET && !signal.aborted) return { result: null, step: { exit: null, killed: 'TIMEOUT', ms: Date.now() - at } };
        throw error;
      } finally {
        clearTimeout(timer);
      }
    };

    const built = await build(job, deps, run, left, signal);
    if (built === 'SOURCE_MISSING') {
      // The row names a source that is not there: not the build's fault. The try is given back (the runner sends it again).
      const given = await deps.db.query(EXPIRE_SCULPT_DEADLINE_SQL, guard);
      log.warn({ runId: job.runId, build: job.build, tries: job.tries, deadlineMoved: given.rowCount === 1 }, 'sculpt job gives its try back: no source');
      return { status: 'NO_RESULT', reason: 'SOURCE_MISSING' };
    }

    const report = finishReport(job, built, Date.now() - started);
    log.info({ runId: job.runId, build: job.build, tries: job.tries, mode: job.mode, prelude: report.prelude, status: report.status, steps: report.steps, parts: report.parts.length, tris: report.tris,
      union: report.union, merged: report.merged.length, previews: report.previews.length, glbBytes: report.glbBytes }, 'sculpt build');
    const files: [PhotoModelSculptOutputFile, Buffer][] = [];
    if (built.script) files.push(['script.forma', built.script]);
    if (report.status === 'BUILT' && built.glb) {
      files.push(['out.glb', built.glb]);
      for (const preview of built.previews) files.push([photoModelPreviewFile(preview.view), preview.png]);
    }
    // The report last: a directory with a report is a finished one.
    files.push(['report.json', Buffer.from(JSON.stringify(report), 'utf8')]);
    for (const [file, body] of files) {
      signal.throwIfAborted();
      if (!(await mayWrite())) return { status: 'REFUSED', build: report.status, reason: 'RUN_NOT_WAITING' };
      await deps.putOutput(photoModelSculptOutputKey(job.runId, job.roundId, attempt, file), body, signal);
    }
    return (await record(null)) ? { status: 'WRITTEN', build: report.status } : { status: 'REFUSED', build: report.status, reason: 'RUN_NOT_WAITING' };
  } catch (error) {
    // The sandbox went away in the middle of the job.
    if (error instanceof SculptUnavailableError && !signal.aborted) return await unavailable(error);
    // The row's deadline: nothing is written, the runner's deadline decides. The caller's own stop is the caller's.
    if (rowClock.signal.aborted && !outer?.aborted) return { status: 'NO_RESULT', reason: 'ROW_DEADLINE' };
    throw error;
  } finally {
    clearTimeout(rowTimer);
  }

  async function unavailable(error: SculptUnavailableError): Promise<Outcome> {
    log.warn({ runId: job.runId, build: job.build, tries: job.tries, err: error.message }, 'sculpt sandbox unavailable');
    return (await record(SCULPT_UNAVAILABLE)) ? { status: 'WRITTEN', failureCode: SCULPT_UNAVAILABLE, reason: error.message }
      : { status: 'REFUSED', failureCode: SCULPT_UNAVAILABLE, reason: 'RUN_NOT_WAITING' };
  }
}

// ---------------------------------------------------------------------------------------------------------------- build

export interface Built {
  status: PhotoModelSculptStatus;
  message: string | null;
  steps: PhotoModelSculptReport['steps'];
  /** The script that was evaluated last (with the union's lines when they were kept). */
  script: Buffer | null;
  glb: Buffer | null;
  model: BuiltModel | null;
  union: PhotoModelSculptReport['union'];
  merged: UnionGroup[];
  notes: string[];
  previews: { view: PhotoModelPreviewView; png: Buffer }[];
  /** OC-27 §5.0c B: the prelude the program ran with (a Python build of a payload that named one). */
  prelude?: PhotoModelSculptPrelude;
}

const TOO_SLOW_MESSAGE = 'build took too long; simplify';
const decode = (bytes: Buffer): string | null => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return null; }
};
/** Why a killed step ended, as the agent reads it. */
const killedMessage = (what: string, result: SculptResult): string =>
  result.killed === 'OUTPUT_TOO_LARGE' ? `${what} printed more than it may; print less` : `${what} used more memory, CPU time or disk than it may; simplify`;

async function build(job: PhotoModelSculptJob, deps: SculptJobDeps, run: (step: SculptJob, capMs: number) => Promise<Ran>, left: () => number,
  signal: AbortSignal): Promise<Built | 'SOURCE_MISSING'> {
  const built: Built = { status: 'EVAL_FAILED', message: null, steps: {}, script: null, glb: null, model: null, union: 'NONE', merged: [], notes: [], previews: [] };
  const failed = (status: PhotoModelSculptStatus, message: string): Built => ({ ...built, status, message: reportMessage(message), glb: null, model: null, previews: [] });

  const sourceFile = job.language === 'python' ? 'source.py' : 'script.forma';
  const source = await deps.getSource(photoModelSculptSourceKey(job.runId, job.roundId, job.build, sourceFile), signal);
  if (source === 'MISSING') return 'SOURCE_MISSING';
  const sourceText = source === 'TOO_LARGE' ? null : decode(source);
  if (sourceText === null || source === 'TOO_LARGE' || source.length < 1) {
    // A Python build's report has a python step (S0), so one that never ran is recorded as such.
    if (job.language === 'python') built.steps.python = { exit: null, killed: null, ms: 0 };
    return failed(job.language === 'python' ? 'PYTHON_FAILED' : 'EVAL_FAILED', `the ${sourceFile} of this build is too large or not UTF-8 text`);
  }

  let script = sourceText;
  if (job.language === 'python') {
    // OC-27 §5.0c B: the payload's prelude, then the source. Every source within its cap fits the step's input cap with it; the
    // check keeps a future larger prelude from ever reaching the adapters' own cap (which throws instead of reporting).
    const code = job.prelude ? photoModelPreludeProgram(job.prelude, sourceText) : sourceText;
    if (Buffer.byteLength(code, 'utf8') > SCULPT_INPUT_MAX_BYTES) {
      built.steps.python = { exit: null, killed: null, ms: 0 };
      return failed('PYTHON_FAILED', 'the source.py of this build is too large; make it shorter');
    }
    if (job.prelude) built.prelude = job.prelude;
    const python = await run({ kind: 'python', code }, SCULPT_LIMITS.python.wallMs);
    built.steps.python = python.step;
    if (!python.result) return failed('TOO_SLOW', `the Python program ran out of time (${SCULPT_LIMITS.python.wallMs / 1000} s); ${TOO_SLOW_MESSAGE}`);
    if (python.result.killed) return failed('PYTHON_FAILED', `${killedMessage('the Python program', python.result)}\n${python.result.stderrTail}`);
    if (python.result.exit !== 0) return failed('PYTHON_FAILED', `python failed (exit ${python.result.exit}):\n${python.result.stderrTail}`);
    const printed = decode(python.result.stdout);
    if (printed === null || printed.trim() === '') return failed('PYTHON_FAILED', 'the Python program printed no forma script (print the script to stdout as UTF-8 text)');
    script = printed;
  }
  const scriptBytes = Buffer.from(script, 'utf8');
  if (scriptBytes.length > Math.min(SCULPT_INPUT_MAX_BYTES, PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['script.forma'])) {
    return failed(job.language === 'python' ? 'PYTHON_FAILED' : 'EVAL_FAILED', 'the forma script is longer than 256 KiB; make it shorter');
  }
  built.script = scriptBytes;

  const evaluated = await run({ kind: 'eval', script }, SCULPT_LIMITS.eval.wallMs);
  built.steps.eval = evaluated.step;
  if (!evaluated.result) return failed('TOO_SLOW', TOO_SLOW_MESSAGE);
  const first = await readEval(evaluated.result);
  if ('status' in first) return failed(first.status, first.message);

  let { glb, model } = first;
  // OC-27 `plan`: no union and no overlap note (the parts stay the agent's parts; pieces of one part are checked as one by the API).
  const { groups, dropped } = job.mode === 'plan' ? { groups: [], dropped: [] } : planUnion(model.observation.parts, model.observation.contacts, model.materials.byPart);
  const separate = (): void => { built.union = 'KEPT_SEPARATE'; built.notes.push(...groups.map(overlapNote)); };
  if (groups.length > 0) {
    const joined = `${script.endsWith('\n') ? script : `${script}\n`}${unionEpilogue(groups)}`;
    const joinedBytes = Buffer.from(joined, 'utf8');
    if (joinedBytes.length > Math.min(SCULPT_INPUT_MAX_BYTES, PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['script.forma'])) {
      separate();
    } else {
      const union = await run({ kind: 'eval', script: joined }, SCULPT_UNION_WALL_MS);
      built.steps.union = union.step;
      // The join is the worker's own addition. When it cannot start or runs out of time, the script's valid build stays
      // (code review of B1; spec §8 read it as "took too long", which would throw a good build away for our own step).
      const second = union.result ? await readEval(union.result) : null;
      if (second && !('status' in second) && unionHeld(groups, second.model.observation, second.model.materials)) {
        ({ glb, model } = second);
        script = joined;
        built.script = joinedBytes;
        built.union = 'MERGED';
        built.merged = groups;
      } else {
        // §6.1: the joined script failed strict (or did not give what was planned): the un-joined build stays.
        separate();
      }
    }
  }
  // Overlaps that did not fit the report's caps were never joined: the agent is told about them all the same.
  built.notes.push(...dropped.map(overlapNote));
  built.status = 'BUILT';
  built.glb = glb;
  built.model = model;

  // OC-27 `plan`: the previews are clay renders of the same script (an epilogue for the render steps only). A script that the
  // epilogue would take over the input cap keeps its own colours, and the report says so.
  let previewScript = script;
  if (job.mode === 'plan') {
    const clay = clayEpilogue(model.observation.parts.map((part) => part.name), model.materials.byPart);
    const clayed = `${script.endsWith('\n') ? script : `${script}\n`}${clay}`;
    if (clay === '') built.notes.push('previews in the model\'s own colours (no part name to recolour)');
    else if (Buffer.byteLength(clayed, 'utf8') > Math.min(SCULPT_INPUT_MAX_BYTES, PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['script.forma'])) built.notes.push('previews in the model\'s own colours (the script is too long for the clay lines)');
    else previewScript = clayed;
  }
  for (const view of PHOTO_MODEL_PREVIEW_VIEWS) {
    const preview = left() < MIN_STEP_MS ? null : await run({ kind: 'render', script: previewScript, view }, SCULPT_LIMITS.render.wallMs);
    const png = preview?.result?.files.png;
    if (png && preview.result?.exit === 0 && png.length <= PHOTO_MODEL_SCULPT_FILE_MAX_BYTES[photoModelPreviewFile(view)] && isPreviewPng(png, SCULPT_PREVIEW_SIZE)) built.previews.push({ view, png });
    else built.notes.push(`preview ${view} left out${preview && preview.result ? '' : ' (no time left)'}`);
  }
  return built;
}

/**
 * A finished eval as a model, or the failed build it is. The model's GLB is the one with forma's instancing baked out
 * (OC-26, `sculpt-glb.ts`): every later reader of `out.glb` takes each node's mesh as already in place.
 */
async function readEval(result: SculptResult): Promise<{ glb: Buffer; model: BuiltModel } | { status: PhotoModelSculptStatus; message: string }> {
  if (result.killed) return { status: 'EVAL_FAILED', message: killedMessage('forma', result) };
  const observation = parseObservation(result.stdout);
  const said = observation?.error ?? result.stderrTail;
  // forma's exit codes: 3 is the strict manifold check; 1 (script or I/O error), 2 (usage) and anything else is a failed eval.
  if (result.exit === 3) return { status: 'STRICT_FAILED', message: `forma strict check failed (exit 3):\n${said}` };
  if (result.exit !== 0) return { status: 'EVAL_FAILED', message: `forma failed (exit ${result.exit}):\n${said}` };
  if (!observation || !observation.ok || !result.files.glb) return { status: 'EVAL_FAILED', message: 'forma gave no model for this script' };
  if (observation.parts.length < 1 && observation.namesOk) return { status: 'EVAL_FAILED', message: 'the script made no named part' };
  // The file is checked as forma wrote it before anything opens it whole (one file, no outside reference, sane counts).
  if (!glbMaterials(result.files.glb)) return { status: 'EVAL_FAILED', message: 'forma gave no readable model for this script' };
  const baked = await bakeNodeTransforms(result.files.glb, PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['out.glb']);
  if ('error' in baked) {
    return { status: 'EVAL_FAILED', message: baked.error === 'TOO_LARGE'
      ? 'the model is too large once its repeated parts are written out one by one; use fewer triangles'
      : 'forma gave no readable model for this script' };
  }
  const materials = glbMaterials(baked.glb);
  if (!materials) return { status: 'EVAL_FAILED', message: 'forma gave no readable model for this script' };
  if (!observation.namesOk || !materials.namesOk) {
    return { status: 'EVAL_FAILED', message: 'every part and every material needs a name of 1 to 64 printable ASCII characters (name each material in mat("name", ...))' };
  }
  return { glb: baked.glb, model: { observation, materials } };
}

// --------------------------------------------------------------------------------------------------------------- report

/** The report of this build, wait and try: checked by the shared schema; one that does not pass becomes a failed build. */
export function finishReport(job: PhotoModelSculptJob, built: Built, ms: number): PhotoModelSculptReport {
  const base = { v: PHOTO_MODEL_SCULPT_REPORT_VERSION, build: job.build, wait: job.wait, tries: job.tries, language: job.language, steps: built.steps,
    scriptBytes: built.script ? built.script.length : null, ms: Math.max(0, Math.round(ms)), ...(built.prelude ? { prelude: built.prelude } : {}) } as const;
  const empty: Pick<PhotoModelSculptReport, 'parts' | 'materials' | 'tris' | 'bounds' | 'union' | 'merged' | 'findings' | 'previews' | 'glbBytes'> =
    { parts: [], materials: [], tris: 0, bounds: null, union: 'NONE', merged: [], findings: [], previews: [], glbBytes: null };
  const failure = (status: PhotoModelSculptStatus, message: string | null, notes: string[]): PhotoModelSculptReport =>
    ({ ...base, ...empty, status, message, notes: reportNotes(notes, []) });
  if (built.status !== 'BUILT' || !built.model || !built.glb || !built.script) {
    const report = failure(built.status === 'BUILT' ? 'EVAL_FAILED' : built.status, built.message ?? 'the build gave no model', built.notes);
    const checked = photoModelSculptReportSchema.safeParse(report);
    return checked.success ? checked.data : failure(report.status, 'the build failed', []);
  }
  const notes = [...built.notes];
  const described = describeBuilt(built.model, notes);
  const report: PhotoModelSculptReport = { ...base, ...described, status: 'BUILT', message: null, union: built.union,
    merged: built.merged.map((group) => ({ keep: group.keep, members: group.members })), notes: reportNotes(notes, built.model.observation.warnings),
    previews: built.previews.map((preview) => ({ view: preview.view, bytes: preview.png.length })), glbBytes: built.glb.length };
  const checked = photoModelSculptReportSchema.safeParse(report);
  if (checked.success) return checked.data;
  built.status = 'EVAL_FAILED';
  return failure('EVAL_FAILED', 'the build could not be described (a number out of range or a name that cannot be reported); simplify', []);
}
