import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeJudgeStore } from './__fixtures__/fake-store';
import { childFacts, childOf, CHILD, evidenceSet, manifest, rootLineage, ROOT, VENDOR } from './__fixtures__/judge';
import { CaptureJudgeService, JUDGE_ENROL_BATCH } from './capture-judge.service';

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

describe('M3: enrolment cannot be starved by the oldest candidates', () => {
  const OTHER = '0192f3a4-5b6c-7d8e-9f01-bbbbbbbbbbbb';
  const id = (n: number) => `0192f3a4-5b6c-7d8e-9f01-${String(n).padStart(12, '0')}`;
  function scans(h: ReturnType<typeof harness>, from: number, count: number, over: Parameters<typeof rootLineage>[1] = {}) {
    const ids = Array.from({ length: count }, (_, i) => id(from + i));
    for (const asset of ids) h.store.lineages.set(asset, rootLineage([], { id: asset, productId: `p-${asset}`, repairMetadata: { before: manifest(asset, 'before') }, ...over }));
    h.store.candidateIds.push(...ids);
    return ids;
  }

  it('a vendor at its daily cap is left out in the candidates query, so another vendor\'s scan behind 50 of its scans is enrolled at once', async () => {
    const h = harness();
    h.store.candidateIds = [];
    h.store.lineages.delete(ROOT);
    // VENDOR already has 10 AUTO rows today; 60 more of its scans are older than OTHER's one.
    for (let i = 0; i < 10; i++) {
      await h.store.enrol({ assetId: `done-${i}`, rootAssetId: `done-${i}`, evidenceId: `e${i}`, trigger: 'AUTO', promptVersion: 'judge-v1', vendorId: VENDOR, productId: `q${i}` });
      h.store.rows.at(-1)!.status = 'DONE';
    }
    scans(h, 1, 60);
    const [other] = scans(h, 900, 1, { vendorId: OTHER });
    expect(await h.service.enrolAuto()).toBe(1);
    expect(h.store.rows.at(-1)).toMatchObject({ assetId: other, vendorId: OTHER });
  });

  it('a product at its daily cap is left out the same way (3 a day; SKIPPED rows do not count)', async () => {
    const h = harness();
    h.store.candidateIds = [];
    h.store.lineages.delete(ROOT);
    for (let i = 0; i < 4; i++) {
      await h.store.enrol({ assetId: `old-${i}`, rootAssetId: `old-${i}`, evidenceId: `e${i}`, trigger: 'AUTO', promptVersion: 'judge-v1', vendorId: VENDOR, productId: 'busy' });
      h.store.rows.at(-1)!.status = i === 0 ? 'SKIPPED' : 'FAILED';
    }
    scans(h, 1, 55, { productId: 'busy' });
    const [free] = scans(h, 900, 1);
    expect(await h.service.enrolAuto()).toBe(1);
    expect(h.store.rows.at(-1)!.assetId).toBe(free);
  });

  it('candidates the rules refuse do not hold their place: the next pass continues after them (keyset), then starts again', async () => {
    const h = harness();
    h.store.candidateIds = [];
    h.store.lineages.delete(ROOT);
    // 50 older scans whose manifest fails validation (the SQL only sees a JSON object), then a good one.
    scans(h, 1, JUDGE_ENROL_BATCH, { repairMetadata: { before: { schemaVersion: 1, entries: [] } } });
    const [good] = scans(h, 900, 1);
    expect(await h.service.enrolAuto()).toBe(0);
    expect(await h.service.enrolAuto()).toBe(1);
    expect(h.store.rows.map((row) => row.assetId)).toEqual([good]);
    // The first pass started at the beginning, the second after the 50th, the third (short page before) at the beginning again.
    await h.service.enrolAuto();
    expect(h.store.candidateCursors).toEqual([null, id(JUDGE_ENROL_BATCH), null]);
  });
});

describe('m10: the status page counts only rows the runner should have taken', () => {
  beforeEach(() => { vi.useFakeTimers({ now: Date.parse('2026-11-14T12:00:00Z'), toFake: ['Date'] }); });
  afterEach(() => { vi.useRealTimers(); });
  it('PENDING, older than 10 minutes, due and not leased', async () => {
    const h = harness();
    for (let i = 0; i < 4; i++) {
      await h.store.enrol({ assetId: `a${i}`, rootAssetId: `a${i}`, evidenceId: 'e', trigger: 'ADMIN', promptVersion: 'judge-v1', vendorId: VENDOR, productId: `p${i}` });
    }
    vi.setSystemTime(Date.now() + 11 * 60_000);
    const [due, later, leased, recent] = h.store.rows;
    later!.nextAttemptAt = Date.now() + 60_000;
    leased!.leaseUntil = Date.now() + 60_000;
    recent!.createdAt = Date.now() - 60_000;
    expect(await h.service.stalePendingCount()).toBe(1);
    due!.nextAttemptAt = Date.now() - 1;
    expect(await h.service.stalePendingCount()).toBe(1);
  });
});

describe('m3, m11: the vendor projection reads the lineage', () => {
  it('PENDING for a scan with no row yet that will be judged; null when it cannot be (judge off, no live set, lineage not settled)', async () => {
    const h = harness();
    expect((await h.service.vendorReviews([{ id: ROOT, status: 'ADMIN_REVIEW' }])).get(ROOT)).toEqual({ status: 'PENDING' });
    const off = harness({ enabled: false });
    expect((await off.service.vendorReviews([{ id: ROOT, status: 'ADMIN_REVIEW' }])).get(ROOT)).toBeNull();
    const noSet = harness();
    noSet.evidence.forAsset.mockResolvedValue([]);
    expect((await noSet.service.vendorReviews([{ id: ROOT, status: 'ADMIN_REVIEW' }])).get(ROOT)).toBeNull();
    const childProcessing = harness();
    childProcessing.store.lineages.set(ROOT, rootLineage([childOf('CONVERTING')]));
    expect((await childProcessing.service.vendorReviews([{ id: ROOT, status: 'ADMIN_REVIEW' }])).get(ROOT)).toBeNull();
    const suspended = harness();
    suspended.store.lineages.set(ROOT, rootLineage([], { vendorStatus: 'SUSPENDED' }));
    expect((await suspended.service.vendorReviews([{ id: ROOT, status: 'ADMIN_REVIEW' }])).get(ROOT)).toBeNull();
  });

  it('null once an admin decided the scan, or approved its repair child, even while a PENDING row lingers', async () => {
    const h = harness();
    await h.store.enrol({ assetId: ROOT, rootAssetId: ROOT, evidenceId: h.set.id, trigger: 'ADMIN', promptVersion: 'judge-v1', vendorId: VENDOR, productId: 'p' });
    expect((await h.service.vendorReviews([{ id: ROOT, status: 'ADMIN_REVIEW' }])).get(ROOT)).toEqual({ status: 'PENDING' });
    h.store.lineages.set(ROOT, rootLineage([childOf('VALIDATED')]));
    expect((await h.service.vendorReviews([{ id: ROOT, status: 'ADMIN_REVIEW' }])).get(ROOT)).toBeNull();
    h.store.lineages.set(ROOT, rootLineage([], { status: 'REJECTED', reviewedById: 'admin-1' }));
    expect((await h.service.vendorReviews([{ id: ROOT, status: 'REJECTED' }])).get(ROOT)).toBeNull();
  });
});
