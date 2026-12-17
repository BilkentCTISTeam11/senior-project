/**
 * OC-10a D8 (review B3): the keys of a photo-model run's files in the review bucket, as pure functions, in the package
 * the API and the worker share. Everything a run stores lies under one prefix, `review/photo-model/<runId>/`, so the
 * purge deletes by prefix and a version's keys can be checked against its own run (the database CHECK on
 * `photo_model_versions.glb_key` says the same).
 *
 *   review/photo-model/<runId>/<n>/build.glb                 the unnormalised GLB, the render job's input (written by the API)
 *   review/photo-model/<runId>/<n>/model-<sha256>.glb        the normalised GLB (written by the worker)
 *   review/photo-model/<runId>/<n>/<sha256>-<view>.png       one of the six renders (written by the worker)
 *
 * Part 3c: this is a copy of `apps/api/src/photo-model/storage-keys.ts` (which part 7 replaces by an import of this
 * file). Until then a worker test (`photo-model-contract.test.ts`) runs both against the same inputs, so the two
 * cannot drift. Nothing here reads or writes storage.
 */

/** The six views of a render job, in the order of `VIEW_NAMES` of `@keyif/photo-model` (a worker test compares the two lists). */
export const PHOTO_MODEL_VIEWS = ['front', 'front_left', 'front_right', 'left', 'top_front', 'back_left'] as const;
export type PhotoModelView = (typeof PHOTO_MODEL_VIEWS)[number];

/** A run id as the database holds it (a UUID): safe in a key and in the ledger's `pm-<runId>`. */
export const PHOTO_MODEL_RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const ROOT = 'review/photo-model/';
/** D8's byte caps: the normalised GLB (the asset budget is 5 MiB) and one render at 768 px. */
export const PHOTO_MODEL_GLB_MAX_BYTES = 6 * 1024 * 1024;
export const PHOTO_MODEL_RENDER_MAX_BYTES = 1_572_864;
/**
 * The most the worker reads as a version's `build.glb` (not in the API's file: the API writes that object and part 7
 * should refuse to write a larger one). The unnormalised build may hold larger textures than the normalised model.
 */
export const PHOTO_MODEL_BUILD_MAX_BYTES = 32 * 1024 * 1024;

const versionNumber = (n: number): boolean => Number.isInteger(n) && n >= 1 && n <= 9999;

function versionPrefix(runId: string, n: number): string {
  if (!PHOTO_MODEL_RUN_ID.test(runId)) throw new Error('photo-model key: the run id must be a UUID');
  if (!versionNumber(n)) throw new Error('photo-model key: the version number must be 1 to 9999');
  return `${ROOT}${runId}/${n}/`;
}

/** Everything of one run; the purge deletes by this prefix. */
export function photoModelRunPrefix(runId: string): string {
  if (!PHOTO_MODEL_RUN_ID.test(runId)) throw new Error('photo-model key: the run id must be a UUID');
  return `${ROOT}${runId}/`;
}

export const photoModelBuildKey = (runId: string, n: number): string => `${versionPrefix(runId, n)}build.glb`;

export function photoModelGlbKey(runId: string, n: number, sha256: string): string {
  if (!SHA256.test(sha256)) throw new Error('photo-model key: sha256 must be 64 hex characters');
  return `${versionPrefix(runId, n)}model-${sha256}.glb`;
}

export function photoModelRenderKey(runId: string, n: number, sha256: string, view: PhotoModelView): string {
  if (!SHA256.test(sha256)) throw new Error('photo-model key: sha256 must be 64 hex characters');
  if (!PHOTO_MODEL_VIEWS.includes(view)) throw new Error('photo-model key: unknown view');
  return `${versionPrefix(runId, n)}${sha256}-${view}.png`;
}

export type PhotoModelKey =
  | { kind: 'build'; runId: string; n: number }
  | { kind: 'glb'; runId: string; n: number; sha256: string }
  | { kind: 'render'; runId: string; n: number; sha256: string; view: PhotoModelView };

const KEY = /^review\/photo-model\/([0-9a-f-]{36})\/([1-9][0-9]{0,3})\/(build\.glb|model-([0-9a-f]{64})\.glb|([0-9a-f]{64})-([a-z_]+)\.png)$/;

/** The one validator: what a key is, or null for anything that is not exactly one of the three forms above. */
export function parsePhotoModelKey(key: unknown): PhotoModelKey | null {
  if (typeof key !== 'string' || key.length > 200) return null;
  const match = KEY.exec(key);
  if (!match || !PHOTO_MODEL_RUN_ID.test(match[1]!)) return null;
  const runId = match[1]!;
  const n = Number(match[2]);
  if (match[3] === 'build.glb') return { kind: 'build', runId, n };
  if (match[4]) return { kind: 'glb', runId, n, sha256: match[4] };
  const view = PHOTO_MODEL_VIEWS.find((name) => name === match[6]);
  return view ? { kind: 'render', runId, n, sha256: match[5]!, view } : null;
}

/** One stored render of a version: the worker writes six, one per view. */
export interface PhotoModelRender {
  view: PhotoModelView;
  key: string;
  bytes: number;
}

/**
 * The `renders` a worker may write on a version: exactly the six views, in order, each key a render key of this run and
 * version for that view, each size within the cap. Null for anything else.
 */
export function parseRenders(value: unknown, version: { runId: string; n: number }): PhotoModelRender[] | null {
  if (!Array.isArray(value) || value.length !== PHOTO_MODEL_VIEWS.length) return null;
  const renders: PhotoModelRender[] = [];
  for (const [index, view] of PHOTO_MODEL_VIEWS.entries()) {
    const entry = value[index] as { view?: unknown; key?: unknown; bytes?: unknown } | null;
    if (entry === null || typeof entry !== 'object') return null;
    const key = parsePhotoModelKey(entry.key);
    if (!key || key.kind !== 'render' || key.runId !== version.runId || key.n !== version.n || key.view !== view || entry.view !== view) return null;
    if (typeof entry.bytes !== 'number' || !Number.isInteger(entry.bytes) || entry.bytes < 1 || entry.bytes > PHOTO_MODEL_RENDER_MAX_BYTES) return null;
    renders.push({ view, key: entry.key as string, bytes: entry.bytes });
  }
  return renders;
}

/** Whether `key` is the normalised GLB of this run and version. */
export function isGlbKeyOf(key: unknown, version: { runId: string; n: number }): boolean {
  const parsed = parsePhotoModelKey(key);
  return parsed?.kind === 'glb' && parsed.runId === version.runId && parsed.n === version.n;
}

// ------------------------------------------------------------------------------------------- OC-17: the DETAILED engine

/**
 * OC-17 part S0: what a DETAILED round stores, all under the run's prefix, so the purge takes it with the run:
 *
 *   review/photo-model/<runId>/a/<roundId>/t-<seq>-<callId>.json          the agent's transcript after a paid call (API)
 *   review/photo-model/<runId>/a/<roundId>/t-<seq>-r<toolUseId>-<writer>.json   the same after tool results (API)
 *   review/photo-model/<runId>/a/<roundId>/c<j>-<seq>-<callId>.json       the reviewer's transcript of check j (API)
 *   review/photo-model/<runId>/a/<roundId>/c<j>-<seq>-r<toolUseId>-<writer>.json
 *   review/photo-model/<runId>/a/<roundId>/b<k>/source.py                 build k's Python program (API)
 *   review/photo-model/<runId>/a/<roundId>/b<k>/script.forma              build k's forma script, when the agent wrote forma (API)
 *   review/photo-model/<runId>/a/<roundId>/b<k>/w<wait>-<try>/script.forma|out.glb|front.png|left.png|iso.png|report.json
 *                                                                         what one try of build k's job made (worker)
 *   review/photo-model/<runId>/<n>/script.forma|source.py                 the version's final script and source (API)
 *
 * Write-once without a conditional put (the review bucket's storage has none):
 *  - a transcript after a call is named by the call's id, which only that call's writer holds; one after tool results
 *    carries `<writer>`, a UUID the writing claim makes, so two claims after a lease loss never write one object. The
 *    row's compare-and-set on `work.seq` and `work.transcriptSha` picks the one that counts; the other is an orphan.
 *  - a job writes only under the directory of its own wait and try, so a late try 1 cannot overwrite try 2's files, nor
 *    build k-1's job build k's. The API reads the directory of the wait and try the row answered with, and the report in
 *    it names its build, wait and try once more (`parsePhotoModelSculptReport`).
 *
 * These forms have a validator of their own, `parsePhotoModelAgentKey`. `parsePhotoModelKey` still knows exactly its three
 * forms: its callers treat "not a build" as "a file named by its sha256", which none of these is. No photo-derived object
 * has a key here: zoom crops and overviews are never stored in this prefix, which the worker can read.
 */

/** The three flat previews of a build, in the order the worker renders them. Not `PHOTO_MODEL_VIEWS` (Blender's six). */
export const PHOTO_MODEL_PREVIEW_VIEWS = ['front', 'left', 'iso'] as const;
export type PhotoModelPreviewView = (typeof PHOTO_MODEL_PREVIEW_VIEWS)[number];

/** Every file name of a build, the API's and the worker's (the byte caps below are per name). */
export const PHOTO_MODEL_SCULPT_FILES = ['source.py', 'script.forma', 'out.glb', 'front.png', 'left.png', 'iso.png', 'report.json'] as const;
export type PhotoModelSculptFile = (typeof PHOTO_MODEL_SCULPT_FILES)[number];
/** What the API writes into `b<k>/`: exactly one of the two, by the build's language. */
export const PHOTO_MODEL_SCULPT_SOURCE_FILES = ['source.py', 'script.forma'] as const;
export type PhotoModelSculptSourceFile = (typeof PHOTO_MODEL_SCULPT_SOURCE_FILES)[number];
/** What one try of the job writes into `b<k>/w<wait>-<try>/` (`script.forma` there is the script that was evaluated). */
export const PHOTO_MODEL_SCULPT_OUTPUT_FILES = ['script.forma', 'out.glb', 'front.png', 'left.png', 'iso.png', 'report.json'] as const;
export type PhotoModelSculptOutputFile = (typeof PHOTO_MODEL_SCULPT_OUTPUT_FILES)[number];
/** One try of one wait of a build: what a job's payload says, and what the row answered with. */
export interface PhotoModelSculptAttempt {
  build: number;
  wait: string;
  tries: number;
}
/** The two files a version keeps beside its `build.glb`. */
export const PHOTO_MODEL_VERSION_SCRIPT_FILES = ['script.forma', 'source.py'] as const;
export type PhotoModelVersionScriptFile = (typeof PHOTO_MODEL_VERSION_SCRIPT_FILES)[number];

/** The file of a preview view (`front.png`, …). */
export const photoModelPreviewFile = (view: PhotoModelPreviewView): PhotoModelSculptOutputFile => `${view}.png`;

/** Builds of one round are numbered from 1; the bound is the hard backstop of a round's paid calls (`round_calls` <= 64). */
export const PHOTO_MODEL_SCULPT_MAX_BUILD = 64;
/** A transcript's sequence number: 0 is the round's first message; every call and every set of tool results adds one. */
export const PHOTO_MODEL_TRANSCRIPT_MAX_SEQ = 999;
/** Reviewer conversations of one round are numbered from 1. */
export const PHOTO_MODEL_MAX_CHECK = 9;

/** The byte caps of a build's files (spec §5.3, §8): the worker refuses to write, and the API to read, more. */
export const PHOTO_MODEL_SCULPT_FILE_MAX_BYTES: Readonly<Record<PhotoModelSculptFile, number>> = {
  'source.py': 64 * 1024,
  'script.forma': 256 * 1024,
  'out.glb': 16 * 1024 * 1024,
  'front.png': 2 * 1024 * 1024,
  'left.png': 2 * 1024 * 1024,
  'iso.png': 2 * 1024 * 1024,
  'report.json': 256 * 1024,
};

/** A provider tool-use id (`toolu_…`). A paid call's id (`ai_calls.id`) is a UUID, which never starts with `r`. */
const TOOL_USE_ID = /^[0-9A-Za-z_]{1,64}$/;
/** The same shape as `PHOTO_MODEL_WAIT_NONCE` of `photo-model.ts`. */
const WAIT_NONCE = /^[0-9a-z]{1,16}$/;
/**
 * What a transcript object follows: the paid call that answered, or the tool use whose results it adds (the first one of
 * the turn; the round's opening message has none and takes a fixed word). `writer` is a UUID the writing claim makes.
 */
export type PhotoModelTranscriptAfter = { callId: string } | { toolUseId: string; writer: string };
/** The longest key of these forms is 209 characters (a reviewer transcript after a 64-character tool-use id). */
export const PHOTO_MODEL_AGENT_KEY_MAX_LENGTH = 256;

const inRange = (value: number, min: number, max: number): boolean => Number.isInteger(value) && value >= min && value <= max;

function roundPrefix(runId: string, roundId: string): string {
  if (!PHOTO_MODEL_RUN_ID.test(roundId)) throw new Error('photo-model key: the round id must be a UUID');
  return `${photoModelRunPrefix(runId)}a/${roundId}/`;
}

function transcriptSuffix(after: PhotoModelTranscriptAfter): string {
  if ('callId' in after) {
    if (!PHOTO_MODEL_RUN_ID.test(after.callId)) throw new Error('photo-model key: the call id must be a UUID');
    return after.callId;
  }
  if (!TOOL_USE_ID.test(after.toolUseId)) throw new Error('photo-model key: the tool-use id must be 1 to 64 letters, digits or underscores');
  if (!PHOTO_MODEL_RUN_ID.test(after.writer)) throw new Error('photo-model key: the writer nonce must be a UUID');
  return `r${after.toolUseId}-${after.writer}`;
}

function transcriptSeq(seq: number): number {
  if (!inRange(seq, 0, PHOTO_MODEL_TRANSCRIPT_MAX_SEQ)) throw new Error(`photo-model key: the transcript seq must be 0 to ${PHOTO_MODEL_TRANSCRIPT_MAX_SEQ}`);
  return seq;
}

/** Everything of one DETAILED round (transcripts and builds). */
export const photoModelRoundPrefix = (runId: string, roundId: string): string => roundPrefix(runId, roundId);

/** The agent's transcript at `seq`, write-once. */
export const photoModelTranscriptKey = (runId: string, roundId: string, seq: number, after: PhotoModelTranscriptAfter): string =>
  `${roundPrefix(runId, roundId)}t-${transcriptSeq(seq)}-${transcriptSuffix(after)}.json`;

/** The reviewer's transcript of check `check` at `seq`, write-once. */
export function photoModelCheckTranscriptKey(runId: string, roundId: string, check: number, seq: number, after: PhotoModelTranscriptAfter): string {
  if (!inRange(check, 1, PHOTO_MODEL_MAX_CHECK)) throw new Error(`photo-model key: the check number must be 1 to ${PHOTO_MODEL_MAX_CHECK}`);
  return `${roundPrefix(runId, roundId)}c${check}-${transcriptSeq(seq)}-${transcriptSuffix(after)}.json`;
}

/** Everything of build `build` of a round. */
export function photoModelSculptBuildPrefix(runId: string, roundId: string, build: number): string {
  if (!inRange(build, 1, PHOTO_MODEL_SCULPT_MAX_BUILD)) throw new Error(`photo-model key: the build number must be 1 to ${PHOTO_MODEL_SCULPT_MAX_BUILD}`);
  return `${roundPrefix(runId, roundId)}b${build}/`;
}

/** The build's source as the API writes it: `source.py` or `script.forma`. */
export function photoModelSculptSourceKey(runId: string, roundId: string, build: number, file: PhotoModelSculptSourceFile): string {
  if (!PHOTO_MODEL_SCULPT_SOURCE_FILES.includes(file)) throw new Error('photo-model key: unknown source file');
  return `${photoModelSculptBuildPrefix(runId, roundId, build)}${file}`;
}

/** Everything one try of a build's job writes. */
export function photoModelSculptOutputPrefix(runId: string, roundId: string, attempt: PhotoModelSculptAttempt): string {
  if (!WAIT_NONCE.test(attempt.wait)) throw new Error('photo-model key: the wait must be 1 to 16 digits or lower-case letters');
  if (!inRange(attempt.tries, 1, 2)) throw new Error('photo-model key: the try must be 1 or 2');
  return `${photoModelSculptBuildPrefix(runId, roundId, attempt.build)}w${attempt.wait}-${attempt.tries}/`;
}

/** One file of one try of a build's job. */
export function photoModelSculptOutputKey(runId: string, roundId: string, attempt: PhotoModelSculptAttempt, file: PhotoModelSculptOutputFile): string {
  if (!PHOTO_MODEL_SCULPT_OUTPUT_FILES.includes(file)) throw new Error('photo-model key: unknown output file');
  return `${photoModelSculptOutputPrefix(runId, roundId, attempt)}${file}`;
}

/** A version's final forma script or the Python source that printed it, beside its `build.glb`. */
export function photoModelVersionScriptKey(runId: string, n: number, file: PhotoModelVersionScriptFile): string {
  if (!PHOTO_MODEL_VERSION_SCRIPT_FILES.includes(file)) throw new Error('photo-model key: unknown version file');
  return `${versionPrefix(runId, n)}${file}`;
}

export type PhotoModelAgentKey =
  | { kind: 'transcript'; runId: string; roundId: string; seq: number; after: PhotoModelTranscriptAfter }
  | { kind: 'check-transcript'; runId: string; roundId: string; check: number; seq: number; after: PhotoModelTranscriptAfter }
  | { kind: 'sculpt-source'; runId: string; roundId: string; build: number; file: PhotoModelSculptSourceFile }
  | { kind: 'sculpt-output'; runId: string; roundId: string; build: number; wait: string; tries: number; file: PhotoModelSculptOutputFile }
  | { kind: 'version-script'; runId: string; n: number; file: PhotoModelVersionScriptFile };

const UUID_PART = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const NUMBER_PART = '0|[1-9][0-9]{0,3}';
const ROUND_KEY = new RegExp(
  `^review/photo-model/(${UUID_PART})/a/(${UUID_PART})/(?:(t|c[1-9])-(${NUMBER_PART})-(${UUID_PART}|r[0-9A-Za-z_]{1,64}-${UUID_PART})\\.json|b([1-9][0-9]?)/(?:w([0-9a-z]{1,16})-([12])/)?([a-z]+\\.[a-z]+))$`,
);
const VERSION_SCRIPT_KEY = new RegExp(`^review/photo-model/(${UUID_PART})/([1-9][0-9]{0,3})/(script\\.forma|source\\.py)$`);

/** The one validator of the forms above: what a key is, or null for anything that is not exactly one of them. */
export function parsePhotoModelAgentKey(key: unknown): PhotoModelAgentKey | null {
  if (typeof key !== 'string' || key.length > PHOTO_MODEL_AGENT_KEY_MAX_LENGTH) return null;
  const version = VERSION_SCRIPT_KEY.exec(key);
  if (version) return { kind: 'version-script', runId: version[1]!, n: Number(version[2]), file: version[3] as PhotoModelVersionScriptFile };
  const match = ROUND_KEY.exec(key);
  if (!match) return null;
  const runId = match[1]!;
  const roundId = match[2]!;
  if (match[6]) {
    const build = Number(match[6]);
    if (build > PHOTO_MODEL_SCULPT_MAX_BUILD) return null;
    if (match[7]) {
      const file = PHOTO_MODEL_SCULPT_OUTPUT_FILES.find((name) => name === match[9]);
      return file ? { kind: 'sculpt-output', runId, roundId, build, wait: match[7], tries: Number(match[8]), file } : null;
    }
    const file = PHOTO_MODEL_SCULPT_SOURCE_FILES.find((name) => name === match[9]);
    return file ? { kind: 'sculpt-source', runId, roundId, build, file } : null;
  }
  const seq = Number(match[4]);
  if (seq > PHOTO_MODEL_TRANSCRIPT_MAX_SEQ) return null;
  const suffix = match[5]!;
  // The writer nonce is the last 36 characters; a tool-use id has no hyphen, so the split is exact.
  const after: PhotoModelTranscriptAfter = suffix.startsWith('r') ? { toolUseId: suffix.slice(1, -37), writer: suffix.slice(-36) } : { callId: suffix };
  return match[3] === 't' ? { kind: 'transcript', runId, roundId, seq, after } : { kind: 'check-transcript', runId, roundId, check: Number(match[3]!.slice(1)), seq, after };
}

/** Whether `key` is `file` of this run, round, build, wait and try: what the worker checks before a write and the API before a read. */
export function isSculptOutputKeyOf(key: unknown, owner: { runId: string; roundId: string } & PhotoModelSculptAttempt, file: PhotoModelSculptOutputFile): boolean {
  const parsed = parsePhotoModelAgentKey(key);
  return parsed?.kind === 'sculpt-output' && parsed.runId === owner.runId && parsed.roundId === owner.roundId && parsed.build === owner.build
    && parsed.wait === owner.wait && parsed.tries === owner.tries && parsed.file === file;
}
