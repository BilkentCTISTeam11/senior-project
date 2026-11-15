import { describe, expect, it, vi } from 'vitest';
import { FakeJudgeStore } from './__fixtures__/fake-store';
import { assetFacts, CHILD, childFacts, childOf, evidenceSet, manifest, ROOT, rootLineage } from './__fixtures__/judge';
import { CaptureJudgeService } from './capture-judge.service';
import type { AdminAiReview } from './judge-projection';
import { adminAiReviewInfo, AI_REVIEW_EXPECTED_REASONS, AI_REVIEW_NONE_REASONS, type AiReviewInfoInput } from './judge-review-info';
import type { JudgeGate, JudgeLineage } from './judge-rules';

/** OC-09 A1: why an asset has no judgement to show, each reason from a fixture lineage (no database). */
const info = (over: Partial<AiReviewInfoInput> = {}) =>
  adminAiReviewInfo({ review: null, lineage: rootLineage(), gate: 'ON', sets: [evidenceSet()], requiredConsentVersion: 1, ...over });

const row = (over: Partial<AdminAiReview>): AdminAiReview => ({
  judgementId: 'j', status: 'PENDING', trigger: 'AUTO', skipReason: null, failureCode: null, attempts: 0, waiting: null, nextAttemptAt: null,
  requestedAt: '2026-11-14T08:00:00.000Z', finishedAt: null, result: null, ...over,
});

describe('OC-09 A1 aiReviewInfo: no row yet', () => {
  it('a root in review with renders and a live photo set: EXPECTED, the runner enrols it', () => {
    expect(info()).toEqual({ state: 'EXPECTED', reason: 'ENROLMENT', gate: 'ON', failureCode: null, skipReason: null, judgedAssetId: null, nextAttemptAt: null });
  });

  it('a repair child in review with its after renders: EXPECTED', () => {
    expect(info({ lineage: { asset: childFacts(), children: [] } })).toMatchObject({ state: 'EXPECTED', reason: 'ENROLMENT' });
  });

  it('a root whose repair child is still processing: EXPECTED, waiting for the child', () => {
    for (const status of ['PENDING', 'CONVERTING', 'VALIDATING']) {
      expect(info({ lineage: rootLineage([childOf(status, false)]) })).toMatchObject({ state: 'EXPECTED', reason: 'REPAIR_CHILD' });
    }
  });

  it('a root whose child is in review with renders: NONE, the child is judged instead and is named', () => {
    expect(info({ lineage: rootLineage([childOf('ADMIN_REVIEW')]) })).toMatchObject({ state: 'NONE', reason: 'SUPERSEDED', judgedAssetId: CHILD });
  });

  it('a root whose child failed or was rejected is judged alone: EXPECTED', () => {
    for (const status of ['FAILED', 'REJECTED']) expect(info({ lineage: rootLineage([childOf(status)]) })).toMatchObject({ state: 'EXPECTED', reason: 'ENROLMENT' });
  });

  it.each<[JudgeGate, string]>([
    ['DISABLED', 'OFF'], ['NO_REVIEW_STORAGE', 'OFF'], ['NO_EVIDENCE_STORAGE', 'OFF'], ['TIMEOUT_TOO_SHORT', 'OFF'], ['BUDGET_ZERO', 'BUDGET'],
  ])('gate %s: NONE / %s, with the gate', (gate, reason) => {
    expect(info({ gate })).toMatchObject({ state: 'NONE', reason, gate });
  });

  it('not a vendor scan, or not an object: NONE / NOT_A_SCAN, whatever the gate', () => {
    expect(info({ lineage: rootLineage([], { tier: 'TIER1_TEAM_MODEL' }) })).toMatchObject({ state: 'NONE', reason: 'NOT_A_SCAN' });
    expect(info({ lineage: rootLineage([], { tier: 'TIER2_PARAMETRIC' }), gate: 'DISABLED' })).toMatchObject({ state: 'NONE', reason: 'NOT_A_SCAN' });
    expect(info({ lineage: rootLineage([], { productKind: 'SURFACE' }) })).toMatchObject({ state: 'NONE', reason: 'NOT_A_SCAN' });
  });

  it('decided by an admin (approved, rejected by an admin, an approved repair child): NONE / DECIDED, before every other reason', () => {
    expect(info({ lineage: rootLineage([], { status: 'VALIDATED' }), gate: 'DISABLED' })).toMatchObject({ state: 'NONE', reason: 'DECIDED' });
    expect(info({ lineage: rootLineage([], { status: 'REJECTED', reviewedById: 'admin-1' }) })).toMatchObject({ state: 'NONE', reason: 'DECIDED' });
    expect(info({ lineage: rootLineage([childOf('VALIDATED')]) })).toMatchObject({ state: 'NONE', reason: 'DECIDED' });
  });

  it('still converting or validating: NONE / PROCESSING', () => {
    for (const status of ['PENDING', 'CONVERTING', 'VALIDATING']) expect(info({ lineage: rootLineage([], { status }) })).toMatchObject({ state: 'NONE', reason: 'PROCESSING' });
  });

  it('in review without the renders it needs: NONE / NO_RENDERS (a root its before, a child its after)', () => {
    expect(info({ lineage: rootLineage([], { repairMetadata: null }) })).toMatchObject({ state: 'NONE', reason: 'NO_RENDERS' });
    expect(info({ lineage: rootLineage([], { repairMetadata: { before: { ...manifest(ROOT, 'before'), entries: [] } } }) })).toMatchObject({ reason: 'NO_RENDERS' });
    expect(info({ lineage: { asset: childFacts({ repairMetadata: { before: manifest(ROOT, 'before') } }), children: [] } })).toMatchObject({ state: 'NONE', reason: 'NO_RENDERS' });
  });

  it('no live photo set, or one below the required consent version: NONE / NO_EVIDENCE (also for a root that waits for its child)', () => {
    expect(info({ sets: [] })).toMatchObject({ state: 'NONE', reason: 'NO_EVIDENCE' });
    expect(info({ sets: [evidenceSet({ consentVersion: 1 })], requiredConsentVersion: 2 })).toMatchObject({ state: 'NONE', reason: 'NO_EVIDENCE' });
    expect(info({ sets: [], lineage: rootLineage([childOf('CONVERTING', false)]) })).toMatchObject({ state: 'NONE', reason: 'NO_EVIDENCE' });
  });

  it('rejected by the automatic checks, failed, vendor not approved, product deleted: NONE / NOT_REVIEWABLE', () => {
    const cases: Partial<JudgeLineage['asset']>[] = [
      { status: 'REJECTED', reviewedById: null }, { status: 'FAILED' }, { vendorStatus: 'SUSPENDED' }, { productDeleted: true }, { vendorId: 'not-a-profile-id' },
    ];
    for (const over of cases) expect(info({ lineage: rootLineage([], over) }), JSON.stringify(over)).toMatchObject({ state: 'NONE', reason: 'NOT_REVIEWABLE' });
  });
});

describe('OC-09 A1 aiReviewInfo: with rows', () => {
  it('the newest row is a judgement: null (nothing to explain)', () => {
    expect(info({ review: row({ status: 'DONE' }) })).toBeNull();
  });

  it('a waiting row: EXPECTED with what it waits for', () => {
    expect(info({ review: row({}) })).toMatchObject({ state: 'EXPECTED', reason: 'QUEUED' });
    expect(info({ review: row({ attempts: 1, failureCode: 'AI_TIMEOUT', nextAttemptAt: '2026-11-14T08:15:00.000Z' }) }))
      .toMatchObject({ state: 'EXPECTED', reason: 'RETRY', failureCode: 'AI_TIMEOUT', nextAttemptAt: '2026-11-14T08:15:00.000Z' });
    // A delay that billed nothing (busy, rate limit) is not a second attempt.
    expect(info({ review: row({ attempts: 0, failureCode: 'AI_BUSY' }) })).toMatchObject({ state: 'EXPECTED', reason: 'QUEUED', failureCode: 'AI_BUSY' });
    expect(info({ review: row({ waiting: 'BUDGET', failureCode: 'VENDOR_BUDGET', nextAttemptAt: '2026-12-01T00:00:00.000Z' }) }))
      .toMatchObject({ state: 'EXPECTED', reason: 'BUDGET', nextAttemptAt: '2026-12-01T00:00:00.000Z' });
    expect(info({ review: row({ waiting: 'OFF' }), gate: 'DISABLED' })).toMatchObject({ state: 'EXPECTED', reason: 'OFF', gate: 'DISABLED' });
    expect(info({ review: row({}), lineage: rootLineage([childOf('CONVERTING', false)]) })).toMatchObject({ state: 'EXPECTED', reason: 'REPAIR_CHILD' });
  });

  it('a failed row carries its failure code, a skipped one its reason: NONE', () => {
    expect(info({ review: row({ status: 'FAILED', failureCode: 'AI_REFUSAL', attempts: 1 }) })).toMatchObject({ state: 'NONE', reason: 'FAILED', failureCode: 'AI_REFUSAL' });
    expect(info({ review: row({ status: 'SKIPPED', skipReason: 'EVIDENCE_GONE' }) })).toMatchObject({ state: 'NONE', reason: 'SKIPPED', skipReason: 'EVIDENCE_GONE' });
  });

  it('every reason has a case above (the lists are the contract the web types)', () => {
    expect(AI_REVIEW_EXPECTED_REASONS).toEqual(['ENROLMENT', 'REPAIR_CHILD', 'QUEUED', 'RETRY', 'BUDGET', 'OFF']);
    expect(AI_REVIEW_NONE_REASONS).toEqual(['OFF', 'BUDGET', 'NOT_A_SCAN', 'PROCESSING', 'DECIDED', 'NO_RENDERS', 'NO_EVIDENCE', 'SUPERSEDED', 'NOT_REVIEWABLE', 'FAILED', 'SKIPPED']);
  });
});

describe('OC-09 A1 CaptureJudgeService.adminReviewInfo', () => {
  function service(store: FakeJudgeStore, sets = [evidenceSet()], enabled = true) {
    const config = { captureJudgeBandLimits: null, captureJudgeEnabled: enabled, ai: { leaseTtlSeconds: 120 }, aiCapture: { monthlyBudgetMicroUsd: 1n, vendorMonthlyBudgetMicroUsd: 1n } };
    const forAsset = vi.fn(async () => sets);
    const judgements = new CaptureJudgeService(store as never, { enabled: true, forAsset } as never, { reviewStorageConfigured: true } as never, config as never,
      { required: { OBJECT_CAPTURE: 1 } } as never, { record: vi.fn() } as never);
    return { judgements, forAsset };
  }

  it('EXPECTED / ENROLMENT is exactly the case in which the vendor sees PENDING without a row (one rule, two readers)', async () => {
    const store = new FakeJudgeStore();
    store.lineages.set(ROOT, rootLineage());
    const { judgements } = service(store);
    expect(await judgements.adminReviewInfo(ROOT, null)).toMatchObject({ state: 'EXPECTED', reason: 'ENROLMENT' });
    expect((await judgements.vendorReviews([{ id: ROOT, status: 'ADMIN_REVIEW' }])).get(ROOT)).toEqual({ status: 'PENDING' });
    // No photos: the admin is told why, the vendor sees nothing.
    const bare = service(store, []);
    expect(await bare.judgements.adminReviewInfo(ROOT, null)).toMatchObject({ state: 'NONE', reason: 'NO_EVIDENCE' });
    expect((await bare.judgements.vendorReviews([{ id: ROOT, status: 'ADMIN_REVIEW' }])).get(ROOT)).toBeNull();
  });

  it('switched off: NONE / OFF with the gate; an unknown asset or a finished judgement: null, with no read of the photos', async () => {
    const store = new FakeJudgeStore();
    store.lineages.set(ROOT, { asset: assetFacts(), children: [] });
    const off = service(store, [evidenceSet()], false);
    expect(await off.judgements.adminReviewInfo(ROOT, null)).toMatchObject({ state: 'NONE', reason: 'OFF', gate: 'DISABLED' });
    const on = service(store);
    expect(await on.judgements.adminReviewInfo('missing', null)).toBeNull();
    expect(await on.judgements.adminReviewInfo(ROOT, row({ status: 'DONE' }))).toBeNull();
    expect(await on.judgements.adminReviewInfo(ROOT, row({ status: 'FAILED', failureCode: 'AI_MAX_TOKENS' }))).toMatchObject({ reason: 'FAILED', failureCode: 'AI_MAX_TOKENS' });
    expect(on.forAsset).not.toHaveBeenCalled();
  });
});
