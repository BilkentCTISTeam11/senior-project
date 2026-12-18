import type { EvidenceSet } from '../capture-evidence/capture-evidence.service';
import { reviewManifestEntries } from '../storage/review-keys';
import type { AdminAiReview } from './judge-projection';
import { judgeEvidence, judgeTarget, underDailyCaps, type JudgeGate, type JudgeLineage, type JudgeSkipReason } from './judge-rules';
import type { JudgeEnrolmentFacts } from './judge-store';

/**
 * OC-09 A1: why an asset has no judgement to show, for the admin detail only (`GET admin/assets/:id`). It never reaches a
 * vendor route: the vendor projection (`vendorAiReview`) is built from other inputs and carries none of this.
 *
 * `EXPECTED`: a judgement will come without anyone acting on this version; `reason` says what it waits for.
 * `NONE`: none will come as things stand; `reason` says why. Null when the newest row is a judgement (nothing to explain).
 *
 * It is a reading of the rules the runner uses (`judgeTarget`, `judgeEvidence`, the gate, the caps of `enrol`), never a second
 * set of them. A waiting row is read as the runner will read it at its next claim: what the runner would skip is `NONE` now,
 * with the skip reason it will write, even while the row is still PENDING (deferred, or the judge off).
 *
 * Against the vendor's rule (`CaptureJudgeService.vendorReviews`, `expected`): without a row the vendor sees PENDING exactly
 * when this says EXPECTED with ENROLMENT, DAILY_CAP or VENDOR_BUDGET (the vendor's rule leaves the caps aside). It does not
 * mirror it otherwise: EXPECTED / REPAIR_CHILD without a row is not PENDING for the vendor.
 */
export type AiReviewExpectedReason =
  /** No waiting row; it meets the enrolment rules and is under the caps, so the runner enrols it at its next pass. */
  | 'ENROLMENT'
  /** As ENROLMENT, but the vendor or the product is at its AUTO cap of today: enrolled after `nextAttemptAt` (the next UTC midnight). */
  | 'DAILY_CAP'
  /** As ENROLMENT, but the vendor is at its own monthly ceiling (a row of theirs is deferred): enrolled after `nextAttemptAt` (the next UTC month). */
  | 'VENDOR_BUDGET'
  /**
   * A root whose repair child is still processing: **this version, or its repaired child, will be judged**. The child is judged
   * when it reaches review with renders (this version then reads NONE / SUPERSEDED); this version alone if the child fails or
   * is rejected, or 20 minutes after its row was enrolled. With or without a row.
   */
  | 'REPAIR_CHILD'
  /** A row waits for the runner. */
  | 'QUEUED'
  /** A row waits for its second attempt after a failed call (`failureCode` says which). */
  | 'RETRY'
  /** A row is held by a condition that may pass (vendor not approved now, product deleted now, version back in processing); tried again at `nextAttemptAt`. */
  | 'HELD'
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
  /** A scan that was approved, rejected by an admin, or whose repair child was approved (also while a row still waits). */
  | 'DECIDED'
  /** In review without a valid manifest of the renders the judge needs (a root its `before`, a repair child its `after`). */
  | 'NO_RENDERS'
  /** No live photo set at the required consent version (never uploaded, not consented, withdrawn, expired); for a waiting row: its own set is gone. */
  | 'NO_EVIDENCE'
  /** A root whose repair child is in review with renders: the child is judged instead (`judgedAssetId`). */
  | 'SUPERSEDED'
  /** Rejected by the automatic checks or failed; or the vendor is not approved now, or the product is deleted. */
  | 'NOT_REVIEWABLE'
  /** The newest row failed (`failureCode`) and nothing new would be enrolled. */
  | 'FAILED'
  /** The newest row was skipped (`skipReason`) and nothing new would be enrolled. */
  | 'SKIPPED';

interface InfoDetails {
  /** The runner's gate now. */
  gate: JudgeGate;
  /** The newest row's failure code (FAILED, RETRY, a delayed row), also kept when a new enrolment is expected after it. */
  failureCode: string | null;
  /** The newest row's skip reason; for a row that still waits, the reason the runner will write when it claims it. */
  skipReason: JudgeSkipReason | null;
  /** With SUPERSEDED: the repair child that is judged instead. */
  judgedAssetId: string | null;
  /** When the wait ends at the earliest: a row's next attempt, the next UTC midnight (DAILY_CAP), the next UTC month (VENDOR_BUDGET). */
  nextAttemptAt: string | null;
}

export type AdminAiReviewInfo =
  | ({ state: 'EXPECTED'; reason: AiReviewExpectedReason } & InfoDetails)
  | ({ state: 'NONE'; reason: AiReviewNoneReason } & InfoDetails);

export const AI_REVIEW_INFO_STATES = ['EXPECTED', 'NONE'] as const;
export const AI_REVIEW_EXPECTED_REASONS = ['ENROLMENT', 'DAILY_CAP', 'VENDOR_BUDGET', 'REPAIR_CHILD', 'QUEUED', 'RETRY', 'HELD', 'BUDGET', 'OFF'] as const satisfies readonly AiReviewExpectedReason[];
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
  /** What only the judgement table knows (`CaptureJudgeStore.enrolmentFacts`, asked for the newest usable set of `sets`). */
  facts: JudgeEnrolmentFacts;
}

const ENROLMENT_REASONS: readonly AiReviewExpectedReason[] = ['ENROLMENT', 'DAILY_CAP', 'VENDOR_BUDGET'];

export function adminAiReviewInfo(input: AiReviewInfoInput): AdminAiReviewInfo | null {
  const { review, lineage, gate, facts } = input;
  const asset = lineage.asset;
  const details: InfoDetails = { gate, failureCode: review?.failureCode ?? null, skipReason: review?.skipReason ?? null, judgedAssetId: null, nextAttemptAt: null };
  const expected = (reason: AiReviewExpectedReason, more: Partial<InfoDetails> = {}): AdminAiReviewInfo => ({ state: 'EXPECTED', reason, ...details, ...more });
  const none = (reason: AiReviewNoneReason, more: Partial<InfoDetails> = {}): AdminAiReviewInfo => ({ state: 'NONE', reason, ...details, ...more });
  // The review bucket missing is the gate's matter (OFF), so the lineage is read as if it were there.
  const target = judgeTarget(lineage, { reviewStorage: true });

  /** A lineage the runner skips, in the admin's words. */
  const skipped = (reason: JudgeSkipReason, more: Partial<InfoDetails> = {}): AdminAiReviewInfo => {
    if (asset.tier !== 'TIER3_VENDOR_SCAN' || asset.productKind !== 'OBJECT') return none('NOT_A_SCAN', more);
    if (reason === 'ASSET_DECIDED') return none('DECIDED', more);
    if (reason === 'SUPERSEDED') {
      const judged = lineage.children.find((child) => child.repairSourceAssetId === asset.id && child.status === 'ADMIN_REVIEW' && reviewManifestEntries(child, 'after'));
      return none('SUPERSEDED', { judgedAssetId: judged?.id ?? null, ...more });
    }
    const needed = asset.repairSourceAssetId === null ? 'before' : 'after';
    return none(asset.status === 'ADMIN_REVIEW' && !reviewManifestEntries(asset, needed) ? 'NO_RENDERS' : 'NOT_REVIEWABLE', more);
  };

  /** Whether, and when, the runner enrols this version: the rules of `enrolAuto` and the caps of `enrol`, in the candidates' order. */
  const enrolment = (): AdminAiReviewInfo => {
    if (asset.tier !== 'TIER3_VENDOR_SCAN' || asset.productKind !== 'OBJECT') return none('NOT_A_SCAN');
    if (target.kind === 'skip' && target.reason === 'ASSET_DECIDED') return none('DECIDED');
    if (gate === 'BUDGET_ZERO') return none('BUDGET');
    if (gate !== 'ON') return none('OFF');
    if (PROCESSING.includes(asset.status)) return none('PROCESSING');
    if (target.kind === 'skip') return skipped(target.reason);
    if (target.kind === 'hold') return none('NOT_REVIEWABLE');
    if (!judgeEvidence(input.sets, input.requiredConsentVersion)) return none('NO_EVIDENCE');
    if (target.kind === 'wait') return expected('REPAIR_CHILD');
    if (facts.vendorBudgetUntil) return expected('VENDOR_BUDGET', { nextAttemptAt: facts.vendorBudgetUntil.toISOString() });
    if (!underDailyCaps(facts.today)) return expected('DAILY_CAP', { nextAttemptAt: facts.nextUtcDay.toISOString() });
    return expected('ENROLMENT');
  };

  if (!review) return enrolment();
  if (review.status === 'DONE') return null;

  if (review.status === 'FAILED' || review.status === 'SKIPPED') {
    // The row is over. A new one comes only for a set that has no AUTO row yet (new photos), under the enrolment rules.
    const next = enrolment();
    if (next.state === 'EXPECTED' && ENROLMENT_REASONS.includes(next.reason) && !facts.hasAutoRow) return next;
    return none(review.status);
  }

  // PENDING: read as the runner reads it at its next claim, whatever keeps the row waiting now (a deferral, the judge off).
  // The runner's own order is skip, wait, evidence; here a gone set comes before the wait, since neither the root nor its
  // child can be judged without the photos.
  const waits = { nextAttemptAt: review.nextAttemptAt };
  if (target.kind === 'skip') return skipped(target.reason, { skipReason: target.reason });
  if (!judgeEvidence(input.sets, input.requiredConsentVersion, facts.pendingEvidenceId)) return none('NO_EVIDENCE', { skipReason: 'EVIDENCE_GONE' });
  if (review.waiting === 'BUDGET') return expected('BUDGET', waits);
  if (review.waiting === 'OFF') return expected('OFF', waits);
  if (target.kind === 'wait') return expected('REPAIR_CHILD', waits);
  if (target.kind === 'hold') return expected('HELD', waits);
  return expected(review.attempts > 0 && review.failureCode ? 'RETRY' : 'QUEUED', waits);
}
