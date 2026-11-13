import { describe, expect, it, vi } from 'vitest';
import { FakeJudgeStore } from './__fixtures__/fake-store';
import { childFacts, childOf, CHILD, evidenceSet, rootLineage, ROOT, VENDOR } from './__fixtures__/judge';
import { CaptureJudgeService } from './capture-judge.service';

/** OC-08 08b-1: enrolment rules (AUTO) and the admin's re-judge, with an in-memory store and fake evidence and storage. */
function harness(over: { required?: number; enabled?: boolean } = {}) {
  const store = new FakeJudgeStore();
  store.lineages.set(ROOT, rootLineage());
  store.candidateIds = [ROOT];
  const set = evidenceSet();
  const evidence = { enabled: true, forAsset: vi.fn(async () => [set] as unknown[]), readFrames: vi.fn() };
  const reader = { reviewStorageConfigured: true, getReviewObject: vi.fn() };
  const config = {
    captureJudgeEnabled: over.enabled ?? true, ai: { model: 'claude-haiku-5-5', leaseTtlSeconds: 120 },
    aiCapture: { judgeModel: 'claude-opus-5-5', monthlyBudgetMicroUsd: 180_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n },
  };
  const policy = { required: { OBJECT_CAPTURE: over.required ?? 1 }, latest: { OBJECT_CAPTURE: 1 } };
  const audit = { record: vi.fn(async () => undefined) };
  const service = new CaptureJudgeService(store as never, evidence as never, reader as never, config as never, policy as never, audit as never);
  return { store, set, evidence, reader, config, policy, audit, service };
}

describe('CaptureJudgeService.enrolAuto', () => {
  it('enrols a reviewable root with a live set at the required consent version, once per set and prompt version', async () => {
    const h = harness();
    expect(await h.service.enrolAuto()).toBe(1);
    expect(h.store.rows[0]).toMatchObject({ assetId: ROOT, rootAssetId: ROOT, evidenceId: h.set.id, trigger: 'AUTO', status: 'PENDING', promptVersion: 'judge-v1', vendorId: VENDOR });
    expect(await h.service.enrolAuto()).toBe(0);
  });
  it.each([
    ['a set below the required consent version', (h: ReturnType<typeof harness>) => { h.policy.required.OBJECT_CAPTURE = 2; }],
    ['no live set', (h: ReturnType<typeof harness>) => { h.evidence.forAsset.mockResolvedValue([]); }],
    ['no review bucket', (h: ReturnType<typeof harness>) => { h.reader.reviewStorageConfigured = false; }],
    ['the switch off', (h: ReturnType<typeof harness>) => { h.config.captureJudgeEnabled = false; }],
    ['a capture ceiling of 0', (h: ReturnType<typeof harness>) => { h.config.aiCapture.vendorMonthlyBudgetMicroUsd = 0n; }],
    ['evidence storage off', (h: ReturnType<typeof harness>) => { h.evidence.enabled = false; }],
    ['a worker-rejected root (no renders)', (h: ReturnType<typeof harness>) => { h.store.lineages.set(ROOT, rootLineage([], { status: 'REJECTED', repairMetadata: null })); }],
    ['a vendor not approved', (h: ReturnType<typeof harness>) => { h.store.lineages.set(ROOT, rootLineage([], { vendorStatus: 'PENDING' })); }],
    ['a child still processing', (h: ReturnType<typeof harness>) => { h.store.lineages.set(ROOT, rootLineage([childOf('PENDING')])); }],
    ['a child in review with renders (it is judged instead)', (h: ReturnType<typeof harness>) => { h.store.lineages.set(ROOT, rootLineage([childOf('ADMIN_REVIEW')])); }],
  ])('enrols nothing with %s', async (_name, change) => {
    const h = harness();
    change(h);
    expect(await h.service.enrolAuto()).toBe(0);
    expect(h.store.rows).toHaveLength(0);
  });
  it('enrols a repair child with its root as the lineage root', async () => {
    const h = harness();
    h.store.lineages.set(CHILD, { asset: childFacts(), children: [] });
    h.store.candidateIds = [CHILD];
    expect(await h.service.enrolAuto()).toBe(1);
    expect(h.store.rows[0]).toMatchObject({ assetId: CHILD, rootAssetId: ROOT });
  });
});

describe('CaptureJudgeService.requestByAdmin', () => {
  it('enrols an ADMIN row with an audit row and returns the admin projection', async () => {
    const h = harness();
    const review = await h.service.requestByAdmin(ROOT, 'admin-1');
    expect(review).toMatchObject({ status: 'PENDING', trigger: 'ADMIN', waiting: null, result: null });
    expect(h.store.rows[0]).toMatchObject({ trigger: 'ADMIN', assetId: ROOT });
    expect(h.audit.record).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'admin-1', action: 'asset.judge_request', targetType: 'asset', targetId: ROOT,
      metadata: expect.objectContaining({ judgementId: h.store.rows[0]!.id, evidenceId: h.set.id }) }), undefined);
  });
  it('refuses while the judge is off (503), for a version that cannot be judged (409), while one waits (409), over 3 a day (429)', async () => {
    const off = harness({ enabled: false });
    await expect(off.service.requestByAdmin(ROOT, 'a')).rejects.toMatchObject({ status: 503, response: { code: 'CAPTURE_JUDGE_OFF' } });
    const below = harness({ required: 2 });
    await expect(below.service.requestByAdmin(ROOT, 'a')).rejects.toMatchObject({ status: 409, response: { code: 'JUDGE_NOT_ELIGIBLE', details: { reason: 'EVIDENCE_GONE' } } });
    const decided = harness();
    decided.store.lineages.set(ROOT, rootLineage([], { status: 'VALIDATED' }));
    await expect(decided.service.requestByAdmin(ROOT, 'a')).rejects.toMatchObject({ status: 409, response: { details: { reason: 'ASSET_DECIDED' } } });
    const missing = harness();
    await expect(missing.service.requestByAdmin('nope', 'a')).rejects.toMatchObject({ status: 404 });
    const h = harness();
    await h.service.requestByAdmin(ROOT, 'a');
    await expect(h.service.requestByAdmin(ROOT, 'a')).rejects.toMatchObject({ status: 409, response: { code: 'JUDGEMENT_PENDING' } });
    for (const row of h.store.rows) row.status = 'DONE';
    await h.service.requestByAdmin(ROOT, 'a');
    for (const row of h.store.rows) row.status = 'DONE';
    await h.service.requestByAdmin(ROOT, 'a');
    for (const row of h.store.rows) row.status = 'DONE';
    await expect(h.service.requestByAdmin(ROOT, 'a')).rejects.toMatchObject({ status: 429, response: { code: 'JUDGE_LIMIT' } });
    expect(h.audit.record).toHaveBeenCalledTimes(3);
  });
});

describe('CaptureJudgeService projections', () => {
  it('reads a whole page in one store call', async () => {
    const h = harness();
    const forAssets = vi.spyOn(h.store, 'forAssets');
    await h.service.adminReviews(['a', 'b', 'c']);
    await h.service.vendorReviews([{ id: 'a', status: 'ADMIN_REVIEW' }, { id: 'b', status: 'VALIDATED' }]);
    expect(forAssets).toHaveBeenCalledTimes(2);
    expect(forAssets.mock.calls[0]![0]).toEqual(['a', 'b', 'c']);
  });
});
