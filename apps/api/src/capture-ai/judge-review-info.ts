import type { EvidenceSet } from '../capture-evidence/capture-evidence.service';
import { reviewManifestEntries } from '../storage/review-keys';
import type { AdminAiReview } from './judge-projection';
import { judgeEvidence, judgeTarget, type JudgeGate, type JudgeLineage, type JudgeSkipReason } from './judge-rules';

/**
 * OC-09 A1: why an asset has no judgement to show, for the admin detail only (`GET admin/assets/:id`). It never reaches a
 * vendor route: the vendor projection (`vendorAiReview`) is built from other inputs and carries none of this.
 *
 * `EXPECTED`: a judgement will come without anyone acting on this version; `reason` says what it waits for.
 * `NONE`: none will come as things stand; `reason` says why. Null when the newest row is a judgement (nothing to explain).
 *
 * It is a reading of the same rules the runner uses (`judgeTarget`, `judgeEvidence`, the gate), never a second set of them:
 * `EXPECTED / ENROLMENT` is exactly the vendor's `expected` rule (`CaptureJudgeService.vendorReviews`).
 */
export type AiReviewExpectedReason =
  /** No row yet; it meets the enrolment rules, so the runner enrols it at its next pass (the day's caps can move that to tomorrow). */
  | 'ENROLMENT'
  /** A root whose repair child is still processing: the child is judged when it reaches review, the root alone if it fails. */
  | 'REPAIR_CHILD'
  /** A row waits for the runner. */
  | 'QUEUED'
  /** A row waits for its second attempt after a failed call (`failureCode` says which). */
  | 'RETRY'
  /** A row waits for budget (a ceiling is 0 or was reached); `nextAttemptAt` when it is known. */
  | 'BUDGET'
  /** A row waits while the judge is switched off or not set up (`gate`). */
  | 'OFF';

export type AiReviewNoneReason =
  /** The judge is switched off or not set up (`gate`: DISABLED, NO_REVIEW_STORAGE, NO_EVIDENCE_STORAGE, TIMEOUT_TOO_SHORT). */
  | 'OFF'
  /** A capture ceiling is 0. */
  | 'BUDGET'
  /** Not a vendor scan of an object product (a team-made or parametric model, a photo model). */
  | 'NOT_A_SCAN'
  /** Still being converted or validated: it is looked at again once it reaches review. */
  | 'PROCESSING'
  /** Approved, rejected by an admin, or its repair child was approved. */
  | 'DECIDED'
  /** In review without a valid manifest of the renders the judge needs (a root its `before`, a repair child its `after`). */
  | 'NO_RENDERS'
  /** No live photo set at the required consent version (never uploaded, not consented, withdrawn, expired). */
  | 'NO_EVIDENCE'
  /** A root whose repair child is in review with renders: the child is judged instead (`judgedAssetId`). */
  | 'SUPERSEDED'
  /** Rejected by the automatic checks or failed; or the vendor is not approved now, or the product is deleted. */
  | 'NOT_REVIEWABLE'
  /** The newest row failed (`failureCode`). */
  | 'FAILED'
  /** The newest row was skipped (`skipReason`). */
  | 'SKIPPED';

interface InfoDetails {
  /** The runner's gate now. */
  gate: JudgeGate;
  failureCode: string | null;
  skipReason: JudgeSkipReason | null;
  /** With SUPERSEDED: the repair child that is judged instead. */
  judgedAssetId: string | null;
  nextAttemptAt: string | null;
}

export type AdminAiReviewInfo =
  | ({ state: 'EXPECTED'; reason: AiReviewExpectedReason } & InfoDetails)
  | ({ state: 'NONE'; reason: AiReviewNoneReason } & InfoDetails);

export const AI_REVIEW_INFO_STATES = ['EXPECTED', 'NONE'] as const;
export const AI_REVIEW_EXPECTED_REASONS = ['ENROLMENT', 'REPAIR_CHILD', 'QUEUED', 'RETRY', 'BUDGET', 'OFF'] as const satisfies readonly AiReviewExpectedReason[];
export const AI_REVIEW_NONE_REASONS = [
  'OFF', 'BUDGET', 'NOT_A_SCAN', 'PROCESSING', 'DECIDED', 'NO_RENDERS', 'NO_EVIDENCE', 'SUPERSEDED', 'NOT_REVIEWABLE', 'FAILED', 'SKIPPED',
] as const satisfies readonly AiReviewNoneReason[];

const PROCESSING = ['PENDING', 'CONVERTING', 'VALIDATING'];

export interface AiReviewInfoInput {
  /** The admin projection of the asset's rows (`adminAiReview`), null when it has none. */
  review: AdminAiReview | null;
  lineage: JudgeLineage;
  gate: JudgeGate;
  /** The live evidence sets of the asset's root scan, newest first (`CaptureEvidenceService.forAsset`). */
  sets: readonly EvidenceSet[];
  requiredConsentVersion: number;
}

export function adminAiReviewInfo(input: AiReviewInfoInput): AdminAiReviewInfo | null {
  const { review, lineage, gate } = input;
  const details: InfoDetails = { gate, failureCode: null, skipReason: null, judgedAssetId: null, nextAttemptAt: null };
  const expected = (reason: AiReviewExpectedReason, more: Partial<InfoDetails> = {}): AdminAiReviewInfo => ({ state: 'EXPECTED', reason, ...details, ...more });
  const none = (reason: AiReviewNoneReason, more: Partial<InfoDetails> = {}): AdminAiReviewInfo => ({ state: 'NONE', reason, ...details, ...more });
  // The review bucket missing is the gate's matter (OFF below), so the lineage is read as if it were there.
  const target = judgeTarget(lineage, { reviewStorage: true });

  if (review) {
    if (review.status === 'DONE') return null;
    if (review.status === 'FAILED') return none('FAILED', { failureCode: review.failureCode });
    if (review.status === 'SKIPPED') return none('SKIPPED', { skipReason: review.skipReason });
    const waits = { failureCode: review.failureCode, nextAttemptAt: review.nextAttemptAt };
    if (review.waiting === 'BUDGET') return expected('BUDGET', waits);
    if (review.waiting === 'OFF') return expected('OFF', waits);
    if (target.kind === 'wait') return expected('REPAIR_CHILD', waits);
    return expected(review.attempts > 0 && review.failureCode ? 'RETRY' : 'QUEUED', waits);
  }

  const asset = lineage.asset;
  if (target.kind === 'skip' && target.reason === 'ASSET_DECIDED') return none('DECIDED');
  if (asset.tier !== 'TIER3_VENDOR_SCAN' || asset.productKind !== 'OBJECT') return none('NOT_A_SCAN');
  if (gate === 'BUDGET_ZERO') return none('BUDGET');
  if (gate !== 'ON') return none('OFF');
  if (PROCESSING.includes(asset.status)) return none('PROCESSING');
  if (target.kind === 'skip' && target.reason === 'SUPERSEDED') {
    const judged = lineage.children.find((child) => child.repairSourceAssetId === asset.id && child.status === 'ADMIN_REVIEW' && reviewManifestEntries(child, 'after'));
    return none('SUPERSEDED', { judgedAssetId: judged?.id ?? null });
  }
  if (target.kind === 'skip') {
    const needed = asset.repairSourceAssetId === null ? 'before' : 'after';
    return none(asset.status === 'ADMIN_REVIEW' && !reviewManifestEntries(asset, needed) ? 'NO_RENDERS' : 'NOT_REVIEWABLE');
  }
  if (target.kind === 'hold') return none('NOT_REVIEWABLE');
  if (!judgeEvidence(input.sets, input.requiredConsentVersion)) return none('NO_EVIDENCE');
  return expected(target.kind === 'wait' ? 'REPAIR_CHILD' : 'ENROLMENT');
}
