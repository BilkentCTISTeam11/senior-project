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
