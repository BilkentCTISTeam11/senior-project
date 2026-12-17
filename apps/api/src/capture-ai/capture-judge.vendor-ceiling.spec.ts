import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiError } from '../ai/ai.errors';
import type { AiRequest } from '../ai/ai.types';
import { FakeJudgeStore } from './__fixtures__/fake-store';
import { evidenceSet, manifest, renderPng, rootLineage, sha256 } from './__fixtures__/judge';
import { CaptureJudgeRunner } from './capture-judge.runner';
import { CaptureJudgeService } from './capture-judge.service';
import type { StoredJudgement } from './judge-answer';
import { JUDGE_BUDGET_PAUSE_MS, JUDGE_BUDGET_RETRY_MS } from './judge-rules';

/**
 * OC-08 08b-1 review M1 (and m5): one vendor at its own monthly capture ceiling must not pause the judge for everyone. Before
 * anything is read, the runner asks the client which ceiling one worst-case judge call would cross (`captureCeilings`). The
 * vendor's ceiling alone: the row waits for the next UTC month with its attempt given back, the runner does not pause, and the
 * vendor's other scans are left out of enrolment for the rest of the month. The capture or app ceiling: the runner pauses as
 * the failure table says. Either way no photo or render is read, so none is uploaded by the client's count (m5).
 *
 * Adapted from the reviewer's proof (/tmp/claude-08b1-review/vendor-ceiling.test.ts), which measured vendor B waiting K x 10
 * minutes behind K rows of vendor A; here B is judged in the first run.
 */
const A = '0192f3a4-5b6c-7d8e-9f01-aaaaaaaaaaaa';
const B = '0192f3a4-5b6c-7d8e-9f01-bbbbbbbbbbbb';
const asset = (n: number) => `0192f3a4-5b6c-7d8e-9f01-${String(n).padStart(12, '0')}`;
const ANSWER = { score: 50, flaws: [], advice: [], noteTr: 'x' };

beforeEach(() => { vi.useFakeTimers({ now: Date.parse('2026-11-14T12:00:00Z'), toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); });

function build(over: { ceilings?: (vendorId: string) => { app: boolean; capture: boolean; vendor: boolean } } = {}) {
  const store = new FakeJudgeStore();
  const set = evidenceSet();
  const evidence = { enabled: true, forAsset: vi.fn(async () => [set]), readFrames: vi.fn(async () => set.data), assertObjectCaptureConsent: vi.fn(async () => 1) };
  const reader = {
    reviewStorageConfigured: true,
    getReviewObject: vi.fn(async (key: string, sha: string) => {
      const [, , owner, phase, file] = key.split('/');
      const data = renderPng(owner!, phase as 'before', file!.slice(65, -4));
      expect(sha256(data)).toBe(sha);
      return { data, width: 256, height: 256 };
    }),
  };
  const config = {
    isTest: true, captureJudgeEnabled: true, ai: { model: 'claude-haiku-5-5', leaseTtlSeconds: 120 },
    aiCapture: { precheckModel: 'x', buildModel: 'claude-opus-5-5', judgeModel: 'claude-opus-5-5', monthlyBudgetMicroUsd: 180_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n },
  };
  const policy = { required: { OBJECT_CAPTURE: 1 }, latest: { OBJECT_CAPTURE: 1 } };
  // The reviewer's client: vendor A's calls are refused by its own ceiling.
  const generate = vi.fn(async (request: AiRequest<StoredJudgement>) => {
    if (request.vendorId === A) throw new AiError('AI_BUDGET_EXCEEDED');
    return { data: request.parse(ANSWER), callId: 'c', model: 'claude-opus-5-5', durationMs: 1 };
  });
  const captureCeilings = vi.fn(async (_feature: string, vendorId: string) =>
    over.ceilings?.(vendorId) ?? { app: false, capture: false, vendor: vendorId === A });
  const service = new CaptureJudgeService(store as never, evidence as never, reader as never, config as never, policy as never, { record: vi.fn() } as never);
  const runner = new CaptureJudgeRunner(store as never, service, { generate, captureCeilings } as never, evidence as never, reader as never, config as never);
  const scan = (n: number, vendorId: string) => {
    const id = asset(n);
    store.lineages.set(id, rootLineage([], { id, vendorId, productId: `p${n}`, repairMetadata: { schemaVersion: 1, before: manifest(id, 'before') } }));
    return id;
  };
  return { store, set, evidence, reader, generate, captureCeilings, runner, scan };
}

describe('M1: one vendor at its own capture ceiling', () => {
  it('another vendor is judged at once, without waiting behind the capped vendor\'s rows (the reviewer\'s case, K = 6)', async () => {
    const h = build();
    const K = 6;
    for (let i = 1; i <= K + 1; i++) {
      const vendorId = i <= K ? A : B;
      const id = h.scan(i, vendorId);
      await h.store.enrol({ assetId: id, rootAssetId: id, evidenceId: h.set.id, trigger: 'ADMIN', promptVersion: 'judge-v1', vendorId, productId: `p${i}` });
      vi.setSystemTime(Date.now() + 1000);
    }
    const start = Date.now();
    let bDoneAt: number | null = null;
    for (let tick = 0; tick < 3000 && bDoneAt === null; tick++) {
      await h.runner.runOnce();
      if (h.store.rows.find((r) => r.assetId === asset(K + 1))?.status === 'DONE') bDoneAt = Date.now();
      vi.setSystemTime(Date.now() + 15_000);
    }
    // Five rows per run: A's first five, then (next tick) A's sixth and B. Before the fix: at least (K - 1) x 10 minutes.
    expect(bDoneAt).not.toBeNull();
    expect((bDoneAt! - start) / 60_000).toBeLessThan(1);
    expect(h.runner.pausedUntilMs).toBe(0);
    // Vendor A's rows wait for the start of the next UTC month, their attempts given back; nothing of A was read or sent.
    const next = Date.parse('2026-12-01T00:00:00Z');
    for (const row of h.store.rows.filter((r) => r.vendorId === A)) {
      expect(row).toMatchObject({ status: 'PENDING', attempts: 0, failureCode: 'VENDOR_BUDGET', nextAttemptAt: next, leaseToken: null });
    }
    expect(h.generate.mock.calls.map(([request]) => request.vendorId)).toEqual([B]);
    expect(h.evidence.readFrames).toHaveBeenCalledTimes(1);
    expect(h.reader.getReviewObject.mock.calls.every(([key]) => key.includes(`/${asset(K + 1)}/`))).toBe(true);
  });

  it('the capped vendor\'s other scans are left out of enrolment for the rest of the month, and come back when it turns', async () => {
    const h = build();
    const first = h.scan(1, A);
    const later = h.scan(2, A);
    const other = h.scan(3, B);
    h.store.candidateIds = [first];
    await h.runner.runOnce();
    expect(h.store.rows).toEqual([expect.objectContaining({ assetId: first, status: 'PENDING', failureCode: 'VENDOR_BUDGET' })]);
    // A's next scan is not enrolled while A waits; B's is, and is judged.
    h.store.candidateIds = [later, other];
    expect(await h.runner.runOnce()).toMatchObject({ enrolled: 1, outcomes: ['done'] });
    expect(h.store.rows.map((r) => r.assetId)).toEqual([first, other]);
    // December: A's ceiling is a new month's; its waiting row is due and its next scan is enrolled again.
    vi.setSystemTime(Date.parse('2026-12-01T00:00:01Z'));
    h.captureCeilings.mockImplementation(async () => ({ app: false, capture: false, vendor: false }));
    h.generate.mockImplementation(async (request: AiRequest<StoredJudgement>) => ({ data: request.parse(ANSWER), callId: 'c', model: 'claude-opus-5-5', durationMs: 1 }));
    const result = await h.runner.runOnce();
    expect(result.enrolled).toBe(1);
    expect(h.store.rows.find((r) => r.assetId === first)).toMatchObject({ status: 'DONE', attempts: 1 });
    expect(h.store.rows.find((r) => r.assetId === later)).toMatchObject({ status: 'DONE' });
  });

  it('the capture or app ceiling reached pauses the runner as before (6 h, 10 minutes), and nothing is read or uploaded (m5)', async () => {
    for (const crossed of [{ app: false, capture: true, vendor: false }, { app: true, capture: false, vendor: true }]) {
      const h = build({ ceilings: () => crossed });
      const one = h.scan(1, B);
      const two = h.scan(2, B);
      h.store.candidateIds = [one, two];
      const result = await h.runner.runOnce();
      expect(result.outcomes).toEqual(['delayed']);
      expect(h.store.rows[0]).toMatchObject({ status: 'PENDING', attempts: 0, failureCode: 'AI_BUDGET_EXCEEDED', nextAttemptAt: Date.now() + JUDGE_BUDGET_RETRY_MS });
      expect(h.runner.pausedUntilMs).toBe(Date.now() + JUDGE_BUDGET_PAUSE_MS);
      expect(h.reader.getReviewObject).not.toHaveBeenCalled();
      expect(h.evidence.readFrames).not.toHaveBeenCalled();
      expect(h.generate).not.toHaveBeenCalled();
    }
  });

  it('a refusal by the client after the look-ahead passed is sorted by ceiling: the vendor\'s alone defers, any other pauses', async () => {
    const h = build();
    const id = h.scan(1, A);
    h.store.candidateIds = [id];
    // The look-ahead passes, then A's spend from another process makes the client refuse; asked again, only A's ceiling is crossed.
    h.captureCeilings.mockResolvedValueOnce({ app: false, capture: false, vendor: false }).mockResolvedValueOnce({ app: false, capture: false, vendor: true });
    expect(await h.runner.runOnce()).toMatchObject({ outcomes: ['delayed'] });
    expect(h.store.rows[0]).toMatchObject({ failureCode: 'VENDOR_BUDGET', attempts: 0 });
    expect(h.runner.pausedUntilMs).toBe(0);

    const g = build();
    const other = g.scan(1, A);
    g.store.candidateIds = [other];
    g.captureCeilings.mockResolvedValueOnce({ app: false, capture: false, vendor: false }).mockResolvedValueOnce({ app: false, capture: true, vendor: true });
    await g.runner.runOnce();
    expect(g.store.rows[0]).toMatchObject({ failureCode: 'AI_BUDGET_EXCEEDED', attempts: 0, nextAttemptAt: Date.now() + JUDGE_BUDGET_RETRY_MS });
    expect(g.runner.pausedUntilMs).toBe(Date.now() + JUDGE_BUDGET_PAUSE_MS);
  });

  it('a look-ahead that cannot read the ledger gives the attempt back and tries again later; nothing is read', async () => {
    const h = build();
    const id = h.scan(1, B);
    h.store.candidateIds = [id];
    h.captureCeilings.mockRejectedValueOnce(new AiError('AI_ACCOUNTING_FAILED'));
    expect(await h.runner.runOnce()).toMatchObject({ outcomes: ['delayed'] });
    expect(h.store.rows[0]).toMatchObject({ status: 'PENDING', attempts: 0, failureCode: 'AI_ACCOUNTING_FAILED' });
    expect(h.reader.getReviewObject).not.toHaveBeenCalled();
  });
});
