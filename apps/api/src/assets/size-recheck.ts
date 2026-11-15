import { AssetStatus, AssetTier } from '../generated/prisma/client';

/**
 * OC-00 rule 28 (b): a vendor re-checks a scan the worker turned down for its size alone against the product's current
 * listed size, without scanning again: a new version of the product from the same stored raw file runs the normal
 * pipeline (`VendorAssetsController.sizeRecheck`). This file is the one rule for whether that is allowed; the asset routes
 * show its answer as `sizeRecheck` and the action applies it under the product lock. Whether the raw object still exists
 * in storage is asked by the action only (a storage call per listed version would be too costly for a read).
 */

/** Why a re-check is not offered; null: it is. */
export type SizeRecheckBlock =
  /** Not a root vendor scan turned down by the worker with SCALE_MISMATCH as its only issue (an admin's decision is final). */
  | 'NOT_A_SIZE_REJECTION'
  /** The worker's size check for partial scans is still running on this root: a repair child may still come. */
  | 'CHECK_RUNNING'
  /** No stored raw file. */
  | 'FILE_GONE'
  /** The listed size is still the one the rejection names (or the rejection names none this build can read). */
  | 'SIZE_UNCHANGED'
  /** A newer version of the product is being processed or waits for review. */
  | 'BUSY'
  /**
   * A newer root of the product from the same raw file has been checked already (rejected again, approved): that one is
   * the scan's latest check, and only it may be re-checked. A FAILED one (a refused enqueue) does not count.
   */
  | 'SUPERSEDED';

/** A version is on its way or waits for an admin. */
export const IN_PROGRESS_STATUSES: readonly string[] = [AssetStatus.PENDING, AssetStatus.CONVERTING, AssetStatus.VALIDATING, AssetStatus.ADMIN_REVIEW];

/** The worker's way of writing a size (`apps/worker/src/glb.ts` `fmt`): metres with two decimals. */
const fmt = (metres: number) => metres.toFixed(2);
export const listingOf = (size: { width: number; depth: number; height: number }) => `${fmt(size.width)} × ${fmt(size.depth)} × ${fmt(size.height)}`;

/**
 * The listed size the worker checked the scan against, as the rejection names it (`params.listing` of its only issue), when
 * the reason is the worker's structured one with SCALE_MISMATCH as its only issue; null otherwise.
 */
export function sizeOnlyRejection(reason: string | null | undefined): { listing: string | null } | null {
  if (!reason || !reason.trimStart().startsWith('{')) return null;
  try {
    const parsed = JSON.parse(reason) as { issues?: unknown };
    if (!Array.isArray(parsed.issues) || parsed.issues.length !== 1) return null;
    const issue = parsed.issues[0] as { code?: unknown; params?: { listing?: unknown } } | null;
    if (!issue || issue.code !== 'SCALE_MISMATCH') return null;
    return { listing: typeof issue.params?.listing === 'string' ? issue.params.listing : null };
  } catch {
    return null;
  }
}

export interface RecheckSource {
  id: string;
  version: number;
  tier: string;
  sourceFormat: string;
  status: string;
  reviewedAt: Date | null;
  repairSourceAssetId: string | null;
  rawObjectKey: string | null;
  rejectionReason: string | null;
  repairMetadata?: unknown;
}

export function sizeRecheckBlock(
  asset: RecheckSource,
  product: { width: number; depth: number; height: number },
  versions: readonly { id: string; version: number; status: string; rawObjectKey?: string | null; repairSourceAssetId?: string | null }[],
): SizeRecheckBlock | null {
  const rejection = sizeOnlyRejection(asset.rejectionReason);
  if (asset.tier !== AssetTier.TIER3_VENDOR_SCAN || asset.repairSourceAssetId !== null || asset.sourceFormat === 'GENERATED'
    || asset.status !== AssetStatus.REJECTED || asset.reviewedAt !== null || !rejection) return 'NOT_A_SIZE_REJECTION';
  const metadata = asset.repairMetadata;
  if (metadata !== null && typeof metadata === 'object' && !Array.isArray(metadata) && (metadata as { sizeCheck?: unknown }).sizeCheck === 'RUNNING') return 'CHECK_RUNNING';
  if (!asset.rawObjectKey) return 'FILE_GONE';
  if (rejection.listing === null || rejection.listing === listingOf(product)) return 'SIZE_UNCHANGED';
  const newer = versions.filter((other) => other.id !== asset.id && other.version > asset.version);
  if (newer.some((other) => IN_PROGRESS_STATUSES.includes(other.status))) return 'BUSY';
  if (newer.some((other) => other.repairSourceAssetId === null && other.rawObjectKey === asset.rawObjectKey && other.status !== AssetStatus.FAILED)) return 'SUPERSEDED';
  return null;
}
