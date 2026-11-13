import { ConflictException, HttpException, HttpStatus, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import { AppConfigService } from '../config/app-config.service';
import type { StorageService } from '../storage/storage.service';
import { CONSENT_POLICY, type ConsentPolicy } from '../users/consent';
import { adminAiReview, vendorAiReview, type AdminAiReview, type VendorAiReview } from './judge-projection';
import { JUDGE_PROMPT_VERSION } from './judge-prompt';
import { judgeEvidence, judgeGate, judgeTarget, type JudgeGate } from './judge-rules';
import { CaptureJudgeStore } from './judge-store';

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
  constructor(
    private readonly store: CaptureJudgeStore,
    private readonly evidence: CaptureEvidenceService,
    @Inject(JUDGE_REVIEW_READER) private readonly reviews: JudgeReviewReader,
    private readonly config: AppConfigService,
    @Inject(CONSENT_POLICY) private readonly policy: ConsentPolicy,
    private readonly audit: AuditService,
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

  /** The OBJECT_CAPTURE version an evidence set needs to be judged: the consent policy's current `required` version. */
  get requiredConsentVersion(): number {
    return this.policy.required.OBJECT_CAPTURE;
  }

  /** One enrolment pass (the runner's): AUTO rows for the scans that qualify now. Returns how many were enrolled. */
  async enrolAuto(): Promise<number> {
    if (this.gate() !== 'ON') return 0;
    const required = this.requiredConsentVersion;
    let enrolled = 0;
    for (const { id } of await this.store.candidates(JUDGE_PROMPT_VERSION, required, JUDGE_ENROL_BATCH)) {
      const lineage = await this.store.lineage(id);
      if (!lineage) continue;
      const target = judgeTarget(lineage, { reviewStorage: this.reviews.reviewStorageConfigured, now: Date.now() });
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
    const target = judgeTarget(lineage, { reviewStorage: this.reviews.reviewStorageConfigured, now: Date.now() });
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
    return new Map(assetIds.map((id) => [id, adminAiReview(rows.get(id) ?? [], gate)]));
  }

  /** The vendor projection of a page of assets: one query. */
  async vendorReviews(assets: readonly { id: string; status: string }[]): Promise<Map<string, VendorAiReview>> {
    const rows = await this.store.forAssets(assets.map((asset) => asset.id));
    return new Map(assets.map((asset) => [asset.id, vendorAiReview(rows.get(asset.id) ?? [], asset)]));
  }

  stalePendingCount(): Promise<number> {
    return this.store.stalePendingCount();
  }
}
