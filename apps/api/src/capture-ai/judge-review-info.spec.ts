import { describe, expect, it, vi } from 'vitest';
import { FakeJudgeStore } from './__fixtures__/fake-store';
import { assetFacts, CHILD, childFacts, childOf, evidenceSet, manifest, PRODUCT, ROOT, rootLineage, VENDOR } from './__fixtures__/judge';
import { CaptureJudgeService } from './capture-judge.service';
import type { AdminAiReview } from './judge-projection';
import { JUDGE_PROMPT_VERSION } from './judge-prompt';
import { adminAiReviewInfo, AI_REVIEW_EXPECTED_REASONS, AI_REVIEW_NONE_REASONS, type AiReviewInfoInput } from './judge-review-info';
import { JUDGE_PRODUCT_DAILY, JUDGE_VENDOR_BUDGET_CODE, JUDGE_VENDOR_DAILY, type JudgeGate, type JudgeLineage } from './judge-rules';
import type { JudgeEnrolmentFacts } from './judge-store';

/** OC-09 A1: why an asset has no judgement to show, each reason from a fixture lineage (no database). */
const SET = evidenceSet().id;
const NEXT_DAY = new Date('2026-11-16T00:00:00.000Z');
const facts = (over: Partial<JudgeEnrolmentFacts> = {}): JudgeEnrolmentFacts =>
  ({ pendingEvidenceId: SET, hasAutoRow: false, today: { vendor: 0, product: 0 }, nextUtcDay: NEXT_DAY, vendorBudgetUntil: null, ...over });
const info = (over: Partial<AiReviewInfoInput> = {}) =>
  adminAiReviewInfo({ review: null, lineage: rootLineage(), gate: 'ON', sets: [evidenceSet()], requiredConsentVersion: 1, facts: facts(), ...over });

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

  it('at the day\'s AUTO cap of the vendor or the product: EXPECTED / DAILY_CAP, from the next UTC midnight', () => {
    for (const today of [{ vendor: JUDGE_VENDOR_DAILY, product: 0 }, { vendor: 4, product: JUDGE_PRODUCT_DAILY }]) {
      expect(info({ facts: facts({ today }) })).toMatchObject({ state: 'EXPECTED', reason: 'DAILY_CAP', nextAttemptAt: '2026-11-16T00:00:00.000Z' });
    }
    expect(info({ facts: facts({ today: { vendor: JUDGE_VENDOR_DAILY - 1, product: JUDGE_PRODUCT_DAILY - 1 } }) })).toMatchObject({ reason: 'ENROLMENT', nextAttemptAt: null });
  });

  it('the vendor at its own monthly ceiling (a row of theirs is deferred to next month): EXPECTED / VENDOR_BUDGET, from that month; it comes before the day\'s cap', () => {
    const vendorBudgetUntil = new Date('2026-12-01T00:00:00.000Z');
    expect(info({ facts: facts({ vendorBudgetUntil }) })).toMatchObject({ state: 'EXPECTED', reason: 'VENDOR_BUDGET', nextAttemptAt: '2026-12-01T00:00:00.000Z' });
    expect(info({ facts: facts({ vendorBudgetUntil, today: { vendor: 99, product: 99 } }) })).toMatchObject({ reason: 'VENDOR_BUDGET' });
    // The caps only qualify an enrolment: a version that would not be enrolled keeps its own reason.
    expect(info({ facts: facts({ vendorBudgetUntil, today: { vendor: 99, product: 99 } }), sets: [] })).toMatchObject({ state: 'NONE', reason: 'NO_EVIDENCE' });
  });

  it('a root whose repair child is still processing: EXPECTED / REPAIR_CHILD (this version, or its repaired child, will be judged)', () => {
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

  it('not a vendor scan, or not an object: NONE / NOT_A_SCAN, whatever the gate and before DECIDED (an approved team model is not a scan)', () => {
    expect(info({ lineage: rootLineage([], { tier: 'TIER1_TEAM_MODEL' }) })).toMatchObject({ state: 'NONE', reason: 'NOT_A_SCAN' });
    expect(info({ lineage: rootLineage([], { tier: 'TIER2_PARAMETRIC' }), gate: 'DISABLED' })).toMatchObject({ state: 'NONE', reason: 'NOT_A_SCAN' });
    expect(info({ lineage: rootLineage([], { productKind: 'SURFACE' }) })).toMatchObject({ state: 'NONE', reason: 'NOT_A_SCAN' });
    expect(info({ lineage: rootLineage([], { tier: 'TIER1_TEAM_MODEL', status: 'VALIDATED' }) })).toMatchObject({ state: 'NONE', reason: 'NOT_A_SCAN' });
    expect(info({ lineage: rootLineage([], { tier: 'TIER2_PARAMETRIC', status: 'REJECTED', reviewedById: 'admin-1' }) })).toMatchObject({ state: 'NONE', reason: 'NOT_A_SCAN' });
  });

  it('a scan decided by an admin (approved, rejected by an admin, an approved repair child): NONE / DECIDED, whatever the gate', () => {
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

describe('OC-09 A1 aiReviewInfo: a waiting row', () => {
  it('the newest row is a judgement: null (nothing to explain)', () => {
    expect(info({ review: row({ status: 'DONE' }) })).toBeNull();
  });

  it('EXPECTED with what it waits for, while the runner would still judge it', () => {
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

  it('held by a condition that may pass (vendor not approved now, product deleted now, back in processing): EXPECTED / HELD', () => {
    for (const over of [{ vendorStatus: 'SUSPENDED' }, { productDeleted: true }, { status: 'CONVERTING' }]) {
      expect(info({ review: row({ failureCode: 'NOT_REVIEWABLE', nextAttemptAt: '2026-11-14T14:00:00.000Z' }), lineage: rootLineage([], over) }), JSON.stringify(over))
        .toMatchObject({ state: 'EXPECTED', reason: 'HELD', nextAttemptAt: '2026-11-14T14:00:00.000Z' });
    }
  });

  it.each<[string, Partial<AdminAiReview>, JudgeGate]>([
    ['queued', {}, 'ON'],
    ['deferred to next month', { waiting: 'BUDGET', failureCode: JUDGE_VENDOR_BUDGET_CODE, nextAttemptAt: '2026-12-01T00:00:00.000Z' }, 'ON'],
    ['waiting while the judge is off', { waiting: 'OFF' }, 'DISABLED'],
  ])('approved or rejected by an admin while its row is %s: NONE / DECIDED, with the reason the runner will write', (_label, over, gate) => {
    const decided: JudgeLineage[] = [
      rootLineage([], { status: 'VALIDATED', reviewedById: 'admin-1' }), rootLineage([], { status: 'REJECTED', reviewedById: 'admin-1' }), rootLineage([childOf('VALIDATED')]),
    ];
    for (const lineage of decided) {
      expect(info({ review: row(over), gate, lineage })).toMatchObject({ state: 'NONE', reason: 'DECIDED', skipReason: 'ASSET_DECIDED', gate });
    }
  });

  it('its photo set withdrawn, expired or approved away while it waits: NONE / NO_EVIDENCE (the runner will write EVIDENCE_GONE)', () => {
    const waits: Partial<AdminAiReview>[] = [{}, { waiting: 'BUDGET', failureCode: JUDGE_VENDOR_BUDGET_CODE }, { waiting: 'OFF' }];
    for (const over of waits) expect(info({ review: row(over), sets: [] })).toMatchObject({ state: 'NONE', reason: 'NO_EVIDENCE', skipReason: 'EVIDENCE_GONE' });
    // The row's own set counts, not the newest: a newer upload replaced it (the old one expired), so this row will be skipped.
    const newer = evidenceSet({ id: '0192f3a4-5b6c-7d8e-9f01-0000000000e9' });
    expect(info({ review: row({}), sets: [newer] })).toMatchObject({ state: 'NONE', reason: 'NO_EVIDENCE', skipReason: 'EVIDENCE_GONE' });
    expect(info({ review: row({}), sets: [newer], facts: facts({ pendingEvidenceId: newer.id }) })).toMatchObject({ state: 'EXPECTED', reason: 'QUEUED' });
    // The set's row is gone altogether (evidence_id was set to NULL), or its consent version is below the required one now.
    expect(info({ review: row({}), facts: facts({ pendingEvidenceId: null }) })).toMatchObject({ state: 'NONE', reason: 'NO_EVIDENCE' });
    expect(info({ review: row({}), requiredConsentVersion: 2 })).toMatchObject({ state: 'NONE', reason: 'NO_EVIDENCE' });
    // Also for a root that waits for its child: neither can be judged without the photos.
    expect(info({ review: row({}), sets: [], lineage: rootLineage([childOf('CONVERTING', false)]) })).toMatchObject({ state: 'NONE', reason: 'NO_EVIDENCE' });
  });

  it('a root whose repair child reached review while its row waits: NONE / SUPERSEDED, the child is named', () => {
    for (const over of [{}, { waiting: 'BUDGET' as const }, { failureCode: 'LINEAGE_PROCESSING' }]) {
      expect(info({ review: row(over), lineage: rootLineage([childOf('ADMIN_REVIEW')]) }))
        .toMatchObject({ state: 'NONE', reason: 'SUPERSEDED', skipReason: 'SUPERSEDED', judgedAssetId: CHILD });
    }
  });

  it('what cannot come back while its row waits (failed, rejected by the checks, its renders gone): NONE, the runner will write NOT_REVIEWABLE', () => {
    expect(info({ review: row({}), lineage: rootLineage([], { status: 'FAILED' }) })).toMatchObject({ state: 'NONE', reason: 'NOT_REVIEWABLE', skipReason: 'NOT_REVIEWABLE' });
    expect(info({ review: row({}), lineage: rootLineage([], { status: 'REJECTED', reviewedById: null }) })).toMatchObject({ state: 'NONE', reason: 'NOT_REVIEWABLE' });
    expect(info({ review: row({}), lineage: rootLineage([], { repairMetadata: null }) })).toMatchObject({ state: 'NONE', reason: 'NO_RENDERS', skipReason: 'NOT_REVIEWABLE' });
  });
});

describe('OC-09 A1 aiReviewInfo: a failed or skipped newest row', () => {
  const failed = row({ status: 'FAILED', failureCode: 'AI_REFUSAL', attempts: 1 });
  const skipped = row({ status: 'SKIPPED', skipReason: 'EVIDENCE_GONE' });

  it('NONE with the failure code or the skip reason while nothing new would be enrolled (the set already has its AUTO row)', () => {
    expect(info({ review: failed, facts: facts({ hasAutoRow: true }) })).toMatchObject({ state: 'NONE', reason: 'FAILED', failureCode: 'AI_REFUSAL' });
    expect(info({ review: skipped, facts: facts({ hasAutoRow: true }) })).toMatchObject({ state: 'NONE', reason: 'SKIPPED', skipReason: 'EVIDENCE_GONE' });
    // No live set, the judge off, a decided or superseded version: nothing is enrolled either.
    expect(info({ review: skipped, sets: [] })).toMatchObject({ state: 'NONE', reason: 'SKIPPED' });
    expect(info({ review: failed, gate: 'DISABLED' })).toMatchObject({ state: 'NONE', reason: 'FAILED' });
    expect(info({ review: row({ status: 'SKIPPED', skipReason: 'ASSET_DECIDED' }), lineage: rootLineage([], { status: 'VALIDATED' }) })).toMatchObject({ state: 'NONE', reason: 'SKIPPED' });
    expect(info({ review: row({ status: 'SKIPPED', skipReason: 'SUPERSEDED' }), lineage: rootLineage([childOf('ADMIN_REVIEW')]) })).toMatchObject({ state: 'NONE', reason: 'SKIPPED' });
  });

  it('EXPECTED again when the enrolment rule holds for a set without an AUTO row (the vendor uploaded new photos); the old row\'s code stays', () => {
    expect(info({ review: skipped })).toMatchObject({ state: 'EXPECTED', reason: 'ENROLMENT', skipReason: 'EVIDENCE_GONE' });
    expect(info({ review: failed })).toMatchObject({ state: 'EXPECTED', reason: 'ENROLMENT', failureCode: 'AI_REFUSAL' });
    expect(info({ review: failed, facts: facts({ today: { vendor: JUDGE_VENDOR_DAILY, product: 0 } }) })).toMatchObject({ state: 'EXPECTED', reason: 'DAILY_CAP', nextAttemptAt: NEXT_DAY.toISOString() });
    expect(info({ review: failed, facts: facts({ vendorBudgetUntil: new Date('2026-12-01T00:00:00.000Z') }) })).toMatchObject({ state: 'EXPECTED', reason: 'VENDOR_BUDGET' });
  });

  it('the reason lists are the contract the web types', () => {
    expect(AI_REVIEW_EXPECTED_REASONS).toEqual(['ENROLMENT', 'DAILY_CAP', 'VENDOR_BUDGET', 'REPAIR_CHILD', 'QUEUED', 'RETRY', 'HELD', 'BUDGET', 'OFF']);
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
  const enrol = (store: FakeJudgeStore, assetId: string, evidenceId = SET, productId = PRODUCT) =>
    store.enrol({ assetId, rootAssetId: assetId, evidenceId, trigger: 'AUTO', promptVersion: JUDGE_PROMPT_VERSION, vendorId: VENDOR, productId });
  const review = async (judgements: CaptureJudgeService, id = ROOT) => (await judgements.adminReviews([id])).get(id) ?? null;

  it('without a row, EXPECTED / ENROLMENT is the case in which the vendor sees PENDING; NO_EVIDENCE the one in which the vendor sees nothing', async () => {
    const store = new FakeJudgeStore();
    store.lineages.set(ROOT, rootLineage());
    const { judgements } = service(store);
    expect(await judgements.adminReviewInfo(ROOT, null)).toMatchObject({ state: 'EXPECTED', reason: 'ENROLMENT' });
    expect((await judgements.vendorReviews([{ id: ROOT, status: 'ADMIN_REVIEW' }])).get(ROOT)).toEqual({ status: 'PENDING' });
    const bare = service(store, []);
    expect(await bare.judgements.adminReviewInfo(ROOT, null)).toMatchObject({ state: 'NONE', reason: 'NO_EVIDENCE' });
    expect((await bare.judgements.vendorReviews([{ id: ROOT, status: 'ADMIN_REVIEW' }])).get(ROOT)).toBeNull();
  });

  it('a waiting row whose own photo set is gone: NONE / NO_EVIDENCE (the live sets are read for a waiting row too)', async () => {
    const store = new FakeJudgeStore();
    store.lineages.set(ROOT, rootLineage());
    await enrol(store, ROOT);
    const live = service(store);
    expect(await live.judgements.adminReviewInfo(ROOT, await review(live.judgements))).toMatchObject({ state: 'EXPECTED', reason: 'QUEUED' });
    expect(live.forAsset).toHaveBeenCalledWith(ROOT);
    const gone = service(store, []);
    expect(await gone.judgements.adminReviewInfo(ROOT, await review(gone.judgements))).toMatchObject({ state: 'NONE', reason: 'NO_EVIDENCE', skipReason: 'EVIDENCE_GONE' });
    // A newer set is live, but the row is for the old one.
    const replaced = service(store, [evidenceSet({ id: '0192f3a4-5b6c-7d8e-9f01-0000000000e9' })]);
    expect(await replaced.judgements.adminReviewInfo(ROOT, await review(replaced.judgements))).toMatchObject({ state: 'NONE', reason: 'NO_EVIDENCE' });
  });

  it('approved while its row waits with the judge switched off: NONE / DECIDED, not EXPECTED / OFF', async () => {
    const store = new FakeJudgeStore();
    store.lineages.set(ROOT, rootLineage());
    await enrol(store, ROOT);
    const off = service(store, [evidenceSet()], false);
    expect(await off.judgements.adminReviewInfo(ROOT, await review(off.judgements))).toMatchObject({ state: 'EXPECTED', reason: 'OFF' });
    store.lineages.set(ROOT, rootLineage([], { status: 'VALIDATED', reviewedById: 'admin-1' }));
    expect(await off.judgements.adminReviewInfo(ROOT, await review(off.judgements))).toMatchObject({ state: 'NONE', reason: 'DECIDED', skipReason: 'ASSET_DECIDED' });
  });

  it('the day\'s caps and the vendor\'s monthly ceiling come from the store, counted as the enrolment counts them', async () => {
    const store = new FakeJudgeStore();
    store.lineages.set(ROOT, rootLineage());
    const { judgements } = service(store);
    // Three AUTO rows of today for this product (other versions): the product's cap.
    for (const other of ['v1', 'v2', 'v3']) { await enrol(store, other); Object.assign(store.rows.at(-1)!, { status: 'DONE', finishedAt: Date.now() }); }
    const capped = await judgements.adminReviewInfo(ROOT, null);
    expect(capped).toMatchObject({ state: 'EXPECTED', reason: 'DAILY_CAP' });
    expect(new Date(capped!.nextAttemptAt!).getTime()).toBe(new Date().setUTCHours(24, 0, 0, 0));
    // Skipped rows do not count.
    store.rows.forEach((stored) => Object.assign(stored, { status: 'SKIPPED' }));
    expect(await judgements.adminReviewInfo(ROOT, null)).toMatchObject({ state: 'EXPECTED', reason: 'ENROLMENT' });
    // Another version of the vendor is deferred to next month: this one waits for the same month.
    await enrol(store, 'v4', SET, 'other-product');
    const until = Date.now() + 10 * 86_400_000;
    Object.assign(store.rows.at(-1)!, { failureCode: JUDGE_VENDOR_BUDGET_CODE, nextAttemptAt: until });
    expect(await judgements.adminReviewInfo(ROOT, null)).toMatchObject({ state: 'EXPECTED', reason: 'VENDOR_BUDGET', nextAttemptAt: new Date(until).toISOString() });
  });

  it('a failed row and new photos: EXPECTED / ENROLMENT; the same photos: NONE / FAILED', async () => {
    const store = new FakeJudgeStore();
    store.lineages.set(ROOT, rootLineage());
    await enrol(store, ROOT);
    Object.assign(store.rows[0]!, { status: 'FAILED', failureCode: 'AI_REFUSAL', attempts: 1, finishedAt: Date.now() });
    const same = service(store);
    expect(await same.judgements.adminReviewInfo(ROOT, await review(same.judgements))).toMatchObject({ state: 'NONE', reason: 'FAILED', failureCode: 'AI_REFUSAL' });
    const fresh = service(store, [evidenceSet({ id: '0192f3a4-5b6c-7d8e-9f01-0000000000e9' })]);
    expect(await fresh.judgements.adminReviewInfo(ROOT, await review(fresh.judgements))).toMatchObject({ state: 'EXPECTED', reason: 'ENROLMENT', failureCode: 'AI_REFUSAL' });
  });

  it('switched off: NONE / OFF with the gate; an unknown asset or a finished judgement: null, with no read at all', async () => {
    const store = new FakeJudgeStore();
    store.lineages.set(ROOT, { asset: assetFacts(), children: [] });
    const off = service(store, [evidenceSet()], false);
    expect(await off.judgements.adminReviewInfo(ROOT, null)).toMatchObject({ state: 'NONE', reason: 'OFF', gate: 'DISABLED' });
    const on = service(store);
    expect(await on.judgements.adminReviewInfo('missing', null)).toBeNull();
    expect(await on.judgements.adminReviewInfo(ROOT, row({ status: 'DONE' }))).toBeNull();
    expect(on.forAsset).not.toHaveBeenCalled();
  });
});
