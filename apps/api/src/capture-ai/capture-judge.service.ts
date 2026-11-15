import { ConflictException, HttpException, HttpStatus, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import { AppConfigService } from '../config/app-config.service';
import type { StorageService } from '../storage/storage.service';
import { CONSENT_POLICY, type ConsentPolicy } from '../users/consent';
import type { JudgeBandLimits } from './judge-band';
import { adminAiReview, lineageDecided, vendorAiReview, vendorBandOf, type AdminAiReview, type VendorAiReview } from './judge-projection';
import { adminAiReviewInfo, type AdminAiReviewInfo } from './judge-review-info';
import { JUDGE_PROMPT_VERSION } from './judge-prompt';
import { judgeEvidence, judgeGate, judgeTarget, type JudgeGate } from './judge-rules';
import { CaptureJudgeStore, type CandidateCursor } from './judge-store';
import { vendorHoldOf } from './review-gate';
import { ReviewGateStore } from './review-gate-store';

/** The judge reads review renders through this narrow seam (provided by `StorageService`; tests and e2e put a fake in). */
export const JUDGE_REVIEW_READER = Symbol('JUDGE_REVIEW_READER');
export type JudgeReviewReader = Pick<StorageService, 'getReviewObject' | 'reviewStorageConfigured'>;

/** Candidates looked at in one enrolment pass. */
export const JUDGE_ENROL_BATCH = 50;

/**
 * OC-08 08b-1: everything about capture judgements that is not the runner's timer and call: whether the judge may work at all,
 * enrolment (AUTO by the runner, ADMIN by `POST admin/assets/:id/judge`), and the two projections for responses.
 */
@Injectable()
export class CaptureJudgeService {
  /** Where the last enrolment pass stopped (see `enrolAuto`). */
  private cursor: CandidateCursor = null;

  constructor(
    private readonly store: CaptureJudgeStore,
    private readonly evidence: CaptureEvidenceService,
    @Inject(JUDGE_REVIEW_READER) private readonly reviews: JudgeReviewReader,
    private readonly config: AppConfigService,
    @Inject(CONSENT_POLICY) private readonly policy: ConsentPolicy,
    private readonly audit: AuditService,
    // OC-11 A: the score gate's holds, for the vendor projection. Required by Nest DI; optional only for TypeScript, so the
    // existing hand-built services in specs keep their six arguments (they then never show a hold).
    private readonly holds?: ReviewGateStore,
  ) {}

  /** ON only when switched on, both capture ceilings above 0, the call deadline long enough and both private buckets set. */
  gate(): JudgeGate {
    return judgeGate({
      enabled: this.config.captureJudgeEnabled,
      captureBudgetMicroUsd: this.config.aiCapture.monthlyBudgetMicroUsd,
      vendorBudgetMicroUsd: this.config.aiCapture.vendorMonthlyBudgetMicroUsd,
      leaseTtlSeconds: this.config.ai.leaseTtlSeconds,
      reviewStorage: this.reviews.reviewStorageConfigured,
      evidenceStorage: this.evidence.enabled,
    });
  }

  /** 08b-2: the limits of the vendor's three-step band; null (the default) while the owner has not set them: no band is shown. */
  get bandLimits(): JudgeBandLimits | null {
    return this.config.captureJudgeBandLimits ?? null;
  }

  /** The OBJECT_CAPTURE version an evidence set needs to be judged: the consent policy's current `required` version. */
  get requiredConsentVersion(): number {
    return this.policy.required.OBJECT_CAPTURE;
  }

  /**
   * One enrolment pass (the runner's): AUTO rows for the scans that qualify now. Returns how many were enrolled.
   *
   * M3: each pass reads the page of candidates after the last one the previous pass looked at (a keyset cursor kept in this
   * process; it goes back to the start after a short page), so a candidate the rules below refuse (a manifest that fails
   * validation, a newest set that already has its AUTO row, ...) is passed over once per round instead of holding a place in
   * every page and starving the scans behind it. The day's caps and vendors at their own ceiling are already left out in SQL.
   */
  async enrolAuto(): Promise<number> {
    if (this.gate() !== 'ON') return 0;
    const required = this.requiredConsentVersion;
    let enrolled = 0;
    const page = await this.store.candidates(JUDGE_PROMPT_VERSION, required, JUDGE_ENROL_BATCH, this.cursor);
    this.cursor = page.length < JUDGE_ENROL_BATCH ? null : page.at(-1)!.id;
    for (const { id } of page) {
      const lineage = await this.store.lineage(id);
      if (!lineage) continue;
      const target = judgeTarget(lineage, { reviewStorage: this.reviews.reviewStorageConfigured });
      if (target.kind !== 'judge') continue;
      const set = judgeEvidence(await this.evidence.forAsset(id), required);
      if (!set || await this.store.hasAutoRow(id, set.id, JUDGE_PROMPT_VERSION)) continue;
      const outcome = await this.store.enrol({
        assetId: id, rootAssetId: lineage.asset.repairSourceAssetId ?? id, evidenceId: set.id, trigger: 'AUTO', promptVersion: JUDGE_PROMPT_VERSION,
        vendorId: lineage.asset.vendorId!, productId: lineage.asset.productId,
      });
      if (outcome.kind === 'INSERTED') enrolled++;
    }
    return enrolled;
  }

  /** `POST admin/assets/:id/judge`: an ADMIN row (at most 3 per asset and UTC day), with its audit row in the same transaction. */
  async requestByAdmin(assetId: string, adminId: string): Promise<AdminAiReview> {
    const gate = this.gate();
    if (gate !== 'ON') throw new ServiceUnavailableException({ code: 'CAPTURE_JUDGE_OFF', message: 'The AI judge is not available now.', details: { gate } });
    const lineage = await this.store.lineage(assetId);
    if (!lineage || lineage.asset.productKind !== 'OBJECT') throw new NotFoundException({ code: 'NOT_FOUND', message: 'Asset not found.' });
    const required = this.requiredConsentVersion;
    const target = judgeTarget(lineage, { reviewStorage: this.reviews.reviewStorageConfigured });
    if (target.kind !== 'judge') {
      const reason = target.kind === 'wait' ? 'LINEAGE_PROCESSING' : target.reason;
      throw new ConflictException({ code: 'JUDGE_NOT_ELIGIBLE', message: 'This version cannot be judged now.', details: { reason } });
    }
    const set = judgeEvidence(await this.evidence.forAsset(assetId), required);
    if (!set) throw new ConflictException({ code: 'JUDGE_NOT_ELIGIBLE', message: 'This version cannot be judged now.', details: { reason: 'EVIDENCE_GONE' } });
    const outcome = await this.store.enrol({
      assetId, rootAssetId: lineage.asset.repairSourceAssetId ?? assetId, evidenceId: set.id, trigger: 'ADMIN', promptVersion: JUDGE_PROMPT_VERSION,
      vendorId: lineage.asset.vendorId!, productId: lineage.asset.productId, requestedById: adminId,
      onInserted: async (tx, judgementId) => {
        await this.audit.record({
          actorId: adminId, action: 'asset.judge_request', targetType: 'asset', targetId: assetId, targetLabel: lineage.asset.productName,
          metadata: { judgementId, productId: lineage.asset.productId, evidenceId: set.id, promptVersion: JUDGE_PROMPT_VERSION },
        }, tx);
      },
    });
    if (outcome.kind === 'CAPPED') {
      throw new HttpException({ statusCode: 429, code: 'JUDGE_LIMIT', message: 'This version was judged again too often today.' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    if (outcome.kind === 'CONFLICT') throw new ConflictException({ code: 'JUDGEMENT_PENDING', message: 'A judgement of this version is already waiting.' });
    return (await this.adminReviews([assetId])).get(assetId)!;
  }

  /** The admin projection of a page of assets: one query. */
  async adminReviews(assetIds: readonly string[]): Promise<Map<string, AdminAiReview | null>> {
    const rows = await this.store.forAssets(assetIds);
    const gate = this.gate();
    // 08b-2: the band the vendor sees now. Only while limits are set does it cost the page's one lineage query.
    const limits = this.bandLimits;
    const lineages = limits ? await this.store.vendorLineages(assetIds) : null;
    return new Map(assetIds.map((id) => {
      const own = rows.get(id) ?? [];
      const lineage = lineages?.get(id);
      return [id, adminAiReview(own, gate, limits && lineage ? vendorBandOf(own, lineage, limits) : null)];
    }));
  }

  /**
   * OC-09 A1: why one asset has no judgement to show (`judge-review-info.ts`), for the admin detail. `review` is that asset's
   * admin projection (`adminReviews`). Three reads (the lineage, the live evidence sets, one statement on the judgement table);
   * none when the newest row is a judgement, null then and when the asset is gone. The sets are read for a waiting row too:
   * a row whose own set is gone will be skipped, not judged. Admin routes only: no vendor route calls this.
   */
  async adminReviewInfo(assetId: string, review: AdminAiReview | null): Promise<AdminAiReviewInfo | null> {
    if (review?.status === 'DONE') return null;
    const lineage = await this.store.lineage(assetId);
    if (!lineage) return null;
    const required = this.requiredConsentVersion;
    const sets = await this.evidence.forAsset(assetId);
    const facts = await this.store.enrolmentFacts({
      assetId, vendorId: lineage.asset.vendorId, productId: lineage.asset.productId, evidenceId: judgeEvidence(sets, required)?.id ?? null, promptVersion: JUDGE_PROMPT_VERSION,
    });
    return adminAiReviewInfo({ review, lineage, gate: this.gate(), sets, requiredConsentVersion: required, facts });
  }

  /**
   * The vendor projection of a page of assets: one query for the rows and one for the lineages (m3: an approved repair child
   * decides its root). m11: an asset in review with no row yet is looked at once more, with the enrolment rules that do not
   * depend on the day's caps (judge on, lineage settled, a live set at the required consent version); if it meets them a
   * judgement is expected and the vendor sees PENDING. Only such assets cost the extra reads (two lineage queries and one
   * evidence query each); a page's other assets cost nothing more.
   */
  async vendorReviews(assets: readonly { id: string; status: string; repairSourceAssetId?: string | null }[]): Promise<Map<string, VendorAiReview>> {
    const ids = assets.map((asset) => asset.id);
    const rows = await this.store.forAssets(ids);
    const lineages = await this.store.vendorLineages(ids);
    // OC-11 A: the holds of the page's lineages, read only while the gate is on (one query); otherwise no vendor sees a hold.
    const mode = this.holds ? this.config.captureReviewGate.mode : 'off';
    const rootOf = (asset: { id: string; repairSourceAssetId?: string | null }) => asset.repairSourceAssetId ?? asset.id;
    const holds = mode === 'on' && this.holds ? await this.holds.holdsFor(assets.map(rootOf)) : null;
    const reviews = new Map<string, VendorAiReview>();
    const limits = this.bandLimits;
    for (const asset of assets) {
      const own = rows.get(asset.id) ?? [];
      const lineage = lineages.get(asset.id) ?? { status: asset.status, reviewedById: null, childStatuses: [] };
      const facts = { ...lineage, expected: false, hold: vendorHoldOf(holds?.get(rootOf(asset)), mode) };
      if (own.length === 0 && lineage.status === 'ADMIN_REVIEW' && !lineageDecided(lineage)) facts.expected = await this.expected(asset.id);
      reviews.set(asset.id, vendorAiReview(own, facts, limits));
    }
    return reviews;
  }

  /** Whether an AUTO judgement of this asset is expected, the day's caps aside. */
  private async expected(assetId: string): Promise<boolean> {
    if (this.gate() !== 'ON') return false;
    const lineage = await this.store.lineage(assetId);
    if (!lineage || judgeTarget(lineage, { reviewStorage: this.reviews.reviewStorageConfigured }).kind !== 'judge') return false;
    return judgeEvidence(await this.evidence.forAsset(assetId), this.requiredConsentVersion) !== null;
  }

  stalePendingCount(): Promise<number> {
    return this.store.stalePendingCount();
  }
}
