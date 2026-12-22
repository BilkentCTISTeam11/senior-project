/**
 * OC-17 part S0: the shared contracts of the DETAILED engine's build job, part of the entry `@keyif/jobs/photo-model`.
 *
 *   photo-model-sculpt { runId, roundId, build, wait, waitMs, tries, language[, mode][, prelude] }
 *
 * The API writes the agent's source of build `build` under the round's `b<build>/` (`photo-model-keys.ts`), waits at
 * AGENT_BUILD and enqueues this job; the worker runs it in the sandbox and writes the build's files and `report.json`
 * (`photoModelSculptReportSchema`) under `b<build>/w<wait>-<try>/`, a directory only this try of this wait writes. As the
 * other two jobs, the payload carries ids and numbers only: no storage key, no code, no text.
 *
 * The job has a queue of its own (`PHOTO_MODEL_SCULPT_QUEUE`) and is NOT one of `PHOTO_MODEL_JOB_TYPES`: the photo-model
 * queue's processor and `handlePhotoModelJob` keep refusing it, so nothing of the FAST path changes.
 *
 * `wait` is the wait's nonce as on a scan job (the job id). `waitMs` is the same wait as the number the row holds
 * (`worker_deadline_at` in whole milliseconds): `waitForWorker` starts every wait at try 1, so the try alone cannot tell
 * build k from build k-1, and the worker's writes also match the row's deadline against `waitMs` (spec §5.6b).
 */
import { z } from 'zod';
import { PHOTO_MODEL_PREVIEW_VIEWS, PHOTO_MODEL_RUN_ID, PHOTO_MODEL_SCULPT_MAX_BUILD } from './photo-model-keys.js';
import { PHOTO_MODEL_SCULPT_PRELUDES } from './photo-model-prelude.js';

/** The queue of the build job: its own Worker and no `QueueGate`, so a build never waits behind Blender. No colon. */
export const PHOTO_MODEL_SCULPT_QUEUE = 'photo-model-sculpt';
export const PHOTO_MODEL_SCULPT_JOB = 'photo-model-sculpt';

/** What the agent's `build` tool hands over: a Python program that prints a forma script, or the forma script itself. */
export const PHOTO_MODEL_SCULPT_LANGUAGES = ['python', 'forma'] as const;
export type PhotoModelSculptLanguage = (typeof PHOTO_MODEL_SCULPT_LANGUAGES)[number];

/**
 * OC-27 step 2 part 1 (spec §5.0, architect review): how the worker treats a built model. Absent (every run before `sc-4b`,
 * byte-identical payloads): the same-material union and the three previews as before. `plan`: the parts are the agent's
 * construction parts, so the union is not tried (and its "join them with add()" note is not written), and the three previews
 * are clay renders (one light tone per material, the edge lines kept) under the same file names. The report is unchanged.
 * A worker that does not know the key refuses the payload (`strictObject`): the worker deploys before the API that sends it.
 */
export const PHOTO_MODEL_SCULPT_MODES = ['plan'] as const;
export type PhotoModelSculptMode = (typeof PHOTO_MODEL_SCULPT_MODES)[number];

const id = z.string().regex(PHOTO_MODEL_RUN_ID);
/** The same shape as `PHOTO_MODEL_WAIT_NONCE` and the try bound of `photo-model.ts` (which imports this file). */
const wait = z.string().regex(/^[0-9a-z]{1,16}$/);
const tries = z.number().int().min(1).max(2);
const build = z.number().int().min(1).max(PHOTO_MODEL_SCULPT_MAX_BUILD);

export const photoModelSculptJobSchema = z
  .strictObject({
    type: z.literal(PHOTO_MODEL_SCULPT_JOB),
    runId: id,
    roundId: id,
    build,
    wait,
    /** The wait's deadline in whole milliseconds: a JSON number, so a safe integer. */
    waitMs: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    tries,
    language: z.enum(PHOTO_MODEL_SCULPT_LANGUAGES),
    mode: z.enum(PHOTO_MODEL_SCULPT_MODES).optional(),
    /**
     * OC-27 §5.0c B (architect review item 6): the helper prelude the worker runs a Python build's source with
     * (`photo-model-prelude.ts`). Sent only on `sc-4c` Python builds, so every earlier payload is byte-identical; a forma build
     * ignores it. A worker that does not know the key refuses the payload (`strictObject`): the worker deploys before the API.
     */
    prelude: z.enum(PHOTO_MODEL_SCULPT_PRELUDES).optional(),
  })
  // One wait, said twice: the nonce is the deadline in base 36 (`waitNonce` of the API's run store).
  .refine((job) => job.wait === job.waitMs.toString(36), { path: ['wait'], message: 'wait must be waitMs in base 36' });
export type PhotoModelSculptJob = z.infer<typeof photoModelSculptJobSchema>;

export const isPhotoModelSculptJobType = (type: unknown): type is typeof PHOTO_MODEL_SCULPT_JOB => type === PHOTO_MODEL_SCULPT_JOB;

/** `pm-sculpt-<runId>-<wait>-<try>`: every build waits anew, so a later build and a re-enqueue are new jobs. */
export function photoModelSculptJobId(job: PhotoModelSculptJob): string {
  const parsed = photoModelSculptJobSchema.parse(job);
  return `pm-sculpt-${parsed.runId}-${parsed.wait}-${parsed.tries}`;
}

/** The waiting row's deadline in seconds from the enqueue: one job budget of 150 s and up to 30 s in the queue. */
export const PHOTO_MODEL_SCULPT_DEADLINE_SECONDS = 180;
/** The one wall budget a job's steps share (python, eval, union, three previews). */
export const PHOTO_MODEL_SCULPT_JOB_BUDGET_MS = 150_000;

// --------------------------------------------------------------------------------------------------------- report.json

/**
 * How a build ended. Only `BUILT` has an `out.glb`. Every other status is a tool result with `is_error`, never a job
 * failure (an unavailable sandbox is the job's failure code, not a report).
 *  - `PYTHON_FAILED`: the program exited non-zero, was killed, or printed no usable script.
 *  - `EVAL_FAILED`: forma exit 1 (script error). `STRICT_FAILED`: forma exit 3 (strict manifold check).
 *  - `TOO_SLOW`: a step ran out of its time or of the job's budget.
 */
export const PHOTO_MODEL_SCULPT_STATUSES = ['BUILT', 'PYTHON_FAILED', 'EVAL_FAILED', 'STRICT_FAILED', 'TOO_SLOW'] as const;
export type PhotoModelSculptStatus = (typeof PHOTO_MODEL_SCULPT_STATUSES)[number];

/** Why the sandbox ended a step itself (`SculptRunner` of the worker). */
export const PHOTO_MODEL_SCULPT_KILLS = ['TIMEOUT', 'OUTPUT_TOO_LARGE', 'RLIMIT'] as const;
export type PhotoModelSculptKill = (typeof PHOTO_MODEL_SCULPT_KILLS)[number];

/**
 * What the same-material union did after a strict eval passed (spec §6.1): nothing to join, joined (`merged` says what),
 * or the joined script failed strict and the build is the un-joined one (a note names the overlapping parts).
 */
export const PHOTO_MODEL_SCULPT_UNIONS = ['NONE', 'MERGED', 'KEPT_SEPARATE'] as const;

export const PHOTO_MODEL_SCULPT_REPORT_VERSION = 1;
/**
 * Caps of the report's lists and texts, chosen so that every report the schema accepts is smaller than the cap of
 * `report.json` (`PHOTO_MODEL_SCULPT_FILE_MAX_BYTES`, 256 KiB) even when every character needs a six-byte JSON escape; a
 * test builds that largest report. The job cuts longer lists and texts before it writes.
 */
export const PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS = 128;
export const PHOTO_MODEL_SCULPT_REPORT_MAX_MATERIALS = 64;
export const PHOTO_MODEL_SCULPT_REPORT_MAX_FINDINGS = 128;
export const PHOTO_MODEL_SCULPT_REPORT_MAX_MESSAGE = 4000;
export const PHOTO_MODEL_SCULPT_REPORT_MAX_NOTES = 16;
export const PHOTO_MODEL_SCULPT_REPORT_MAX_NOTE = 400;

const count = z.number().int().min(0).max(100_000_000);
const finite = z.number().refine(Number.isFinite);
const vec3 = z.tuple([finite, finite, finite]);
/**
 * A part or material name as the script gives it: printable ASCII (two JSON bytes a character at most). It goes back to
 * the agent as text and is never a path. A build with any other name cannot be reported as `BUILT` (part B1 decides how
 * the job says so).
 */
const name = z.string().regex(/^[\x20-\x7e]{1,64}$/);
const text = z.string().max(PHOTO_MODEL_SCULPT_REPORT_MAX_MESSAGE);
const note = z.string().max(PHOTO_MODEL_SCULPT_REPORT_MAX_NOTE);

const stepSchema = z.strictObject({
  /** The process's exit code; null when it was killed or never started. */
  exit: z.number().int().min(0).max(255).nullable(),
  killed: z.enum(PHOTO_MODEL_SCULPT_KILLS).nullable(),
  ms: count,
});

const partSchema = z.strictObject({
  name,
  /** The glTF material of the part's node, read from `out.glb` (forma's observation carries none). */
  material: name.nullable(),
  tris: count,
  watertight: z.boolean(),
  nonManifoldEdges: count,
  boundaryEdges: count,
  components: count,
  /** In the script's unit (millimetres, `--unit mm`): X width, Y depth, Z height. */
  volume: finite,
  bboxMin: vec3,
  bboxMax: vec3,
});

export const photoModelSculptReportSchema = z
  .strictObject({
    v: z.literal(PHOTO_MODEL_SCULPT_REPORT_VERSION),
    build,
    /** The wait and the try of the job that wrote this report: the same two as in its payload and its directory. */
    wait,
    tries,
    language: z.enum(PHOTO_MODEL_SCULPT_LANGUAGES),
    status: z.enum(PHOTO_MODEL_SCULPT_STATUSES),
    /** The steps that ran, in the job's order. `python` only on a Python build; `union` only when there was one to try. */
    steps: z.strictObject({ python: stepSchema.optional(), eval: stepSchema.optional(), union: stepSchema.optional() }),
    /** What the agent reads when the build failed: forma's `error`, or the tail of the program's stderr. */
    message: text.nullable(),
    /** After the union, as the build's `out.glb` holds them. Empty unless `BUILT`. */
    parts: z.array(partSchema).max(PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS),
    materials: z.array(name).max(PHOTO_MODEL_SCULPT_REPORT_MAX_MATERIALS),
    /** The sum of the parts' triangles. */
    tris: count,
    /** The whole model's box in millimetres; null unless `BUILT`. The API compares it with the declared size. */
    bounds: z.strictObject({ min: vec3, max: vec3 }).nullable(),
    union: z.enum(PHOTO_MODEL_SCULPT_UNIONS),
    /** Each group names its members before the union (`keep` among them); all groups together at most the parts' cap. */
    merged: z.array(z.strictObject({ keep: name, members: z.array(name).min(2).max(PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS) })).max(PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS / 2),
    /** forma's `lint.findings` of the final eval (`DISJOINT`, `NEAR_GAP`, …). */
    findings: z.array(z.strictObject({ code: name, part: name.nullable(), severity: z.string().regex(/^[\x20-\x7e]{1,32}$/) })).max(PHOTO_MODEL_SCULPT_REPORT_MAX_FINDINGS),
    /** forma's warnings and the job's own lines ("parts a, b (material m) overlap; …", "preview iso left out"). */
    notes: z.array(note).max(PHOTO_MODEL_SCULPT_REPORT_MAX_NOTES),
    /** The previews that were written, in the order of `PHOTO_MODEL_PREVIEW_VIEWS`; one that did not fit the budget is absent. */
    previews: z.array(z.strictObject({ view: z.enum(PHOTO_MODEL_PREVIEW_VIEWS), bytes: z.number().int().min(1) })).max(PHOTO_MODEL_PREVIEW_VIEWS.length),
    /** The sizes of `script.forma` (null when a Python build printed none) and of `out.glb` (null unless `BUILT`). */
    scriptBytes: z.number().int().min(1).nullable(),
    glbBytes: z.number().int().min(1).nullable(),
    ms: count,
    /**
     * OC-27 §5.0c B: the prelude the program ran with (a Python build of a payload that named one). Absent otherwise, so a
     * report of a payload without one is as before (an older API never sends a prelude, so never reads this key).
     */
    prelude: z.enum(PHOTO_MODEL_SCULPT_PRELUDES).optional(),
  })
  .superRefine((report, ctx) => {
    const built = report.status === 'BUILT';
    if (built !== (report.glbBytes !== null)) ctx.addIssue({ code: 'custom', path: ['glbBytes'], message: 'a GLB exactly when the build is BUILT' });
    if (built !== (report.bounds !== null)) ctx.addIssue({ code: 'custom', path: ['bounds'], message: 'bounds exactly when the build is BUILT' });
    if (built !== report.parts.length > 0) ctx.addIssue({ code: 'custom', path: ['parts'], message: 'parts exactly when the build is BUILT' });
    if (built && report.scriptBytes === null) ctx.addIssue({ code: 'custom', path: ['scriptBytes'], message: 'a built model has its script' });
    if (!built && report.previews.length > 0) ctx.addIssue({ code: 'custom', path: ['previews'], message: 'no preview without a build' });
    if (report.merged.reduce((sum, group) => sum + group.members.length, 0) > PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS) ctx.addIssue({ code: 'custom', path: ['merged'], message: 'more merged members than parts' });
    if ((report.union === 'MERGED') !== report.merged.length > 0) ctx.addIssue({ code: 'custom', path: ['merged'], message: 'merged parts exactly when the union is MERGED' });
    if ((report.language === 'python') !== (report.steps.python !== undefined)) ctx.addIssue({ code: 'custom', path: ['steps', 'python'], message: 'a python step exactly on a python build' });
    if (report.prelude !== undefined && report.language !== 'python') ctx.addIssue({ code: 'custom', path: ['prelude'], message: 'a prelude only on a python build' });
    const order = report.previews.map((preview) => PHOTO_MODEL_PREVIEW_VIEWS.indexOf(preview.view));
    if (order.some((index, at) => at > 0 && index <= order[at - 1]!)) ctx.addIssue({ code: 'custom', path: ['previews'], message: 'previews in view order, each once' });
  });
export type PhotoModelSculptReport = z.infer<typeof photoModelSculptReportSchema>;

/**
 * `report.json` as the API reads it: the parsed report of exactly this build, wait and try, or null for anything else.
 * A job writes only into its own try's directory, and this is the guard on top: a report that a late job of another
 * try or of the previous build wrote is never taken as the answer of the try the row waits for.
 */
export function parsePhotoModelSculptReport(value: unknown, expected: { build: number; wait: string; tries: number }): PhotoModelSculptReport | null {
  const parsed = photoModelSculptReportSchema.safeParse(value);
  if (!parsed.success) return null;
  const report = parsed.data;
  return report.build === expected.build && report.wait === expected.wait && report.tries === expected.tries ? report : null;
}
