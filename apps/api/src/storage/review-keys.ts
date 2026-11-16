/**
 * AI-08 / OC-08: the one definition of a review render the API may touch. The worker writes six PNG views per phase into the
 * private review bucket (`review/scan-repair/<assetId>/<phase>/<sha256>-<view>.png`) and a manifest of them into the asset's
 * `repairMetadata`. Everything that presigns or reads such an object goes through this file: `repairReviewMetadata` (links for
 * admins and the owner), `StorageService.presignReviewGet` and `StorageService.getReviewObject` (the judge's read).
 */
export const REVIEW_VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
export type ReviewView = (typeof REVIEW_VIEWS)[number];
export type ReviewPhase = 'before' | 'after';
/** The size the worker renders today. Changing it is a separate, later step (OC-08 results: 512 px). */
export const REVIEW_RENDER_SIZE = 256;

const REVIEW_KEY = /^review\/scan-repair\/[A-Za-z0-9-]+\/(before|after)\/([a-f0-9]{64})-(front|back|left|right|top|bottom)\.png$/;
/**
 * OC-11 slice 2a: a refinement run's candidate view (`review/refine/<child id>/<sha256>-<view>.png`, 512 px, the worker's
 * `refineRenderKey`). Read by the refine runner (INSPECT) and presigned for the admin's before/after per step.
 */
const REFINE_RENDER_KEY = /^review\/refine\/[A-Za-z0-9-]+\/([a-f0-9]{64})-(front|back|left|right|top|bottom)\.png$/;
const SHA256 = /^[a-f0-9]{64}$/;

/** True only for a key of the review layouts above: no other prefix, no `..`, a known phase and view, a sha256. */
export function isReviewObjectKey(key: unknown): key is string {
  return typeof key === 'string' && (REVIEW_KEY.test(key) || REFINE_RENDER_KEY.test(key));
}

/** True only for a refinement candidate's view (OC-11 slice 2a). */
export function isRefineRenderKey(key: unknown): key is string {
  return typeof key === 'string' && REFINE_RENDER_KEY.test(key);
}

/** The sha256 a review key names, or null when it is not a review key. */
export function reviewKeySha256(key: unknown): string | null {
  if (typeof key !== 'string') return null;
  return REVIEW_KEY.exec(key)?.[2] ?? REFINE_RENDER_KEY.exec(key)?.[1] ?? null;
}

/**
 * The private review bucket, or null when it is unset or the same as the public asset bucket (then no review object is ever
 * presigned or read, and no scan has renders to judge). Read from the environment on each call, as the presign always did.
 */
export function reviewBucket(publicBucket: string): string | null {
  const bucket = process.env.S3_REVIEW_BUCKET?.trim();
  return bucket && bucket !== publicBucket ? bucket : null;
}

export interface ReviewEntry {
  view: ReviewView;
  objectKey: string;
  sha256: string;
  width: number;
  height: number;
  contentType: 'image/png';
}

const jsonObject = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/**
 * The six entries of one phase's manifest in view order, or null when the manifest is missing or anything about it is off.
 * Each key is bound to its asset, phase, view and sha: a `before` manifest belongs to the root scan (a repair child's `before`
 * is the root's, re-rendered in the child's frame), an `after` manifest to the asset itself.
 */
export function reviewManifestEntries(
  asset: { id: string; repairSourceAssetId?: string | null; repairMetadata?: unknown },
  phase: ReviewPhase,
): ReviewEntry[] | null {
  const manifest = jsonObject(jsonObject(asset.repairMetadata)?.[phase]);
  if (!manifest || manifest.schemaVersion !== 1 || manifest.phase !== phase || !Array.isArray(manifest.entries) || manifest.entries.length !== 6) return null;
  const expectedId = phase === 'before' ? asset.repairSourceAssetId ?? asset.id : asset.id;
  if (manifest.assetId !== expectedId || !SHA256.test(String(manifest.inputHash))) return null;
  const entries: unknown[] = manifest.entries;
  const result: ReviewEntry[] = [];
  for (const view of REVIEW_VIEWS) {
    const entry = jsonObject(entries.find((candidate) => jsonObject(candidate)?.view === view));
    if (!entry || entry.width !== REVIEW_RENDER_SIZE || entry.height !== REVIEW_RENDER_SIZE || entry.contentType !== 'image/png'
      || !SHA256.test(String(entry.sha256))
      || entry.objectKey !== `review/scan-repair/${expectedId}/${phase}/${entry.sha256}-${view}.png`
      || !isReviewObjectKey(entry.objectKey)) return null;
    result.push({ view, objectKey: entry.objectKey, sha256: entry.sha256 as string, width: REVIEW_RENDER_SIZE, height: REVIEW_RENDER_SIZE, contentType: 'image/png' });
  }
  return result;
}
