/**
 * OC-00 rule 23 (a), owner 2026-11-15: a turned-down model tells the vendor which of the three causes it was. Read from what
 * the asset row already stores, without a new column (pure: the web's parser test imports `vendor-projection.ts`, which
 * imports this file):
 *  - TEAM: an admin rejected it (`admin-assets.controller` `reject`: `reviewed_at` and `reviewed_by_id` are set, with an
 *    `asset.reject` audit entry). No other path sets `reviewed_at` on a REJECTED asset.
 *  - CONSENT_GONE: the accept sweep rejected it because its photos or a consent were withdrawn (`accept.sweep.ts`: no
 *    `reviewed_at`, `rejection_reason` is exactly `CONSENT_GONE_REJECTION`, audit `asset.reject_auto` with
 *    `PHOTO_MODEL_CONSENT_GONE`).
 *  - CHECKS: the worker's automatic file checks rejected it (`apps/worker/src/pipeline.ts`: no `reviewed_at`,
 *    `rejection_reason` is the worker's `issueReason` JSON, `{"issues":[{"code":…}],"text":…}`, for a validation issue and
 *    for a file that could not be converted alike).
 * Anything else (a row none of these wrote) is null: the vendor reads the neutral MODEL_TURNED_DOWN. The admin's note and
 * the worker's issues never leave here; only the cause does.
 */

/** The asset's reason when its photos or a consent were withdrawn while it waited for the team (M3); the admin and the vendor read it. */
export const CONSENT_GONE_REJECTION = 'Fotoğraflar ya da kullanım izni geri çekildi; bu model yayımlanamaz. (PHOTO_MODEL_CONSENT_GONE)';
/** Review of 82ad7418 (m1): the reason code of that automatic rejection, in its audit entry's metadata. */
export const CONSENT_GONE_CODE = 'PHOTO_MODEL_CONSENT_GONE';

export const TURNED_DOWN_CAUSES = ['TEAM', 'CHECKS', 'CONSENT_GONE'] as const;
export type TurnedDownCause = (typeof TURNED_DOWN_CAUSES)[number];

/** The worker's `issueReason` (apps/worker/src/reason.ts): a JSON object whose `issues` is a non-empty list of coded rows. */
function isWorkerIssueReason(reason: string): boolean {
  if (!reason.startsWith('{')) return false;
  try {
    const parsed: unknown = JSON.parse(reason);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false;
    const { issues } = parsed as { issues?: unknown };
    return Array.isArray(issues) && issues.length > 0
      && issues.every((issue) => typeof issue === 'object' && issue !== null && typeof (issue as { code?: unknown }).code === 'string');
  } catch {
    return false;
  }
}

/**
 * Who turned a REJECTED asset down, in this order: a person's review (whatever its note says), the sweep's exact reason, the
 * worker's issue JSON. Null for an asset that is not REJECTED, or whose row says none of these.
 */
export function turnedDownCauseOf(asset: {
  status: string; reviewedAt: Date | null; reviewedById: string | null; rejectionReason: string | null;
}): TurnedDownCause | null {
  if (asset.status !== 'REJECTED') return null;
  if (asset.reviewedAt !== null || asset.reviewedById !== null) return 'TEAM';
  if (asset.rejectionReason === null) return null;
  if (asset.rejectionReason === CONSENT_GONE_REJECTION) return 'CONSENT_GONE';
  return isWorkerIssueReason(asset.rejectionReason) ? 'CHECKS' : null;
}
