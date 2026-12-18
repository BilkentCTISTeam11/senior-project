import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiRequest } from '../ai/ai.types';
import { FakeJudgeStore } from './__fixtures__/fake-store';
import { evidenceSet, renderPng, rootLineage, ROOT, sha256, VENDOR } from './__fixtures__/judge';
import { CaptureJudgeRunner } from './capture-judge.runner';
import { CaptureJudgeService } from './capture-judge.service';
import type { StoredJudgement } from './judge-answer';
import { ReviewObjectError } from '../storage/storage.service';
import { REVIEW_GATE_RULE_VERSION, type ReviewGateMode, type ReviewHold, type ReviewHoldMode } from './review-gate';
import type { JudgeFlawCode } from './codes';
import { CaptureReviewGate } from './review-gate.service';

/**
 * OC-11 part A: the score gate behind the judge's runner, with a fake AiClient (a script of answers: no call leaves the
 * process, nothing is billed), fake renders and evidence, the in-memory judgement store and an in-memory hold store with the
 * SQL's semantics (one hold per root; only while the judged version is in review and its lineage undecided). The SQL itself
 * runs in test/capture-review-gate.db-check.ts.
 */
const NOW = Date.parse('2026-11-16T12:00:00Z');
const answer = (score: number, flaws: { code: string; view: string; severity: string }[]) => ({
  score, layout: score, detail: score, materials: score, flaws, advice: [{ code: 'RESHOOT_SIDE_PASS', part: 'BACK' }], noteTr: 'Arka taraf uydurulmuş görünüyor.',
});
const HOLE = { code: 'HOLE', view: 'back', severity: 'major' };
const MELTED = { code: 'MELTED_SURFACE', view: 'left', severity: 'major' };
const BLUR = { code: 'BLURRY_TEXTURE', view: 'front', severity: 'major' };

class FakeHoldStore {
  holds: ReviewHold[] = [];
  failing = false;
  constructor(private readonly judges: FakeJudgeStore) {}
  async insertHold(input: { rootAssetId: string; assetId: string; judgementId: string; confirmJudgementId: string | null; mode: ReviewHoldMode; score: number; confirmScore: number | null; flaws: readonly JudgeFlawCode[] }) {
    if (this.failing) throw new Error('database down');
    const lineage = this.judges.lineages.get(input.assetId);
    if (lineage?.asset.status !== 'ADMIN_REVIEW' || this.holds.some((hold) => hold.rootAssetId === input.rootAssetId)) return null;
    const id = randomUUID();
    this.holds.push({
      id, rootAssetId: input.rootAssetId, judgementId: input.judgementId, confirmJudgementId: input.confirmJudgementId, ruleVersion: REVIEW_GATE_RULE_VERSION,
      mode: input.mode, score: input.score, confirmScore: input.confirmScore, flaws: [...input.flaws], createdAt: new Date(), releasedAt: null, releaseReason: null,
    });
    return id;
  }
  async hasHold(root: string) { return this.holds.some((hold) => hold.rootAssetId === root); }
  async firstJudgement(assetId: string) {
    const row = this.judges.rows.filter((r) => r.assetId === assetId && r.trigger === 'AUTO' && r.status === 'DONE').sort((a, b) => b.createdAt - a.createdAt)[0];
    return row?.answer ? { id: row.id, score: row.answer.score, flaws: row.answer.flaws } : null;
  }
  async holdsFor(roots: readonly string[]) { return new Map(this.holds.filter((hold) => roots.includes(hold.rootAssetId)).map((hold) => [hold.rootAssetId, hold])); }
}

function harness(mode: ReviewGateMode, answers: ReturnType<typeof answer>[]) {
  const store = new FakeJudgeStore();
  store.lineages.set(ROOT, rootLineage());
  store.candidateIds = [ROOT];
  const set = evidenceSet();
  const evidence = {
    enabled: true,
    forAsset: vi.fn(async () => [set] as unknown[]),
    readFrames: vi.fn(async () => set.data),
    assertObjectCaptureConsent: vi.fn(async (): Promise<number> => 1),
  };
  const reader = {
    reviewStorageConfigured: true,
    getReviewObject: vi.fn(async (key: string, sha: string) => {
      const [, , owner, phase, file] = key.split('/');
      const data = renderPng(owner!, phase as 'before' | 'after', file!.slice(65, -4));
      if (sha256(data) !== sha) throw new ReviewObjectError('REVIEW_OBJECT_MISMATCH');
      return { data, width: 256, height: 256 };
    }),
  };
  const config = {
    isTest: true,
    captureJudgeEnabled: true,
    ai: { model: 'claude-haiku-5-5', leaseTtlSeconds: 120 },
    aiCapture: { precheckModel: 'claude-haiku-5-5', buildModel: 'claude-opus-5-5', judgeModel: 'claude-opus-5-5', monthlyBudgetMicroUsd: 180_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n },
    captureReviewGate: { mode, scoreLine: 50, waitMinutes: 15 },
  };
  const policy = { required: { OBJECT_CAPTURE: 1 }, latest: { OBJECT_CAPTURE: 1 } };
  const audit = { record: vi.fn(async () => undefined) };
  const script = [...answers];
  const generate = vi.fn(async (request: AiRequest<StoredJudgement>) => ({ data: request.parse(script.shift()), callId: `call-${generate.mock.calls.length}`, model: 'claude-opus-5-5', durationMs: 5 }));
  const captureCeilings = vi.fn(async () => ({ app: false, capture: false, vendor: false }));
  const holds = new FakeHoldStore(store);
  const service = new CaptureJudgeService(store as never, evidence as never, reader as never, config as never, policy as never, audit as never, holds as never);
  const gate = new CaptureReviewGate({} as never, holds as never, store as never, service, config as never, audit as never);
  const runner = new CaptureJudgeRunner(store as never, service, { generate, captureCeilings } as never, evidence as never, reader as never, config as never, gate);
  const operationIds = () => generate.mock.calls.map(([request]) => request.operationId);
  return { store, set, holds, gate, service, runner, generate, operationIds, config };
}

beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); });

describe('the runner hook (gate on)', () => {
  it('a score under the band with a major structural flaw is held at once, without a second call; the vendor is told', async () => {
    const h = harness('on', [answer(30, [HOLE, BLUR])]);
    expect((await h.runner.runOnce()).outcomes).toEqual(['done']);
    expect(h.generate).toHaveBeenCalledTimes(1);
    expect(h.holds.holds).toEqual([expect.objectContaining({ rootAssetId: ROOT, mode: 'ENFORCED', score: 30, confirmScore: null, flaws: ['HOLE'], confirmJudgementId: null })]);
    const review = (await h.service.vendorReviews([{ id: ROOT, status: 'ADMIN_REVIEW', repairSourceAssetId: null }])).get(ROOT);
    expect(review).toEqual({ status: 'DONE', advice: [{ code: 'RESHOOT_SIDE_PASS', params: { part: 'BACK' } }], hold: { reason: 'LOW_SCORE' } });
  });

  it('the owner\'s chair: 48 with a hole asks for one confirming judgement (a CONFIRM row, its own ledger id), which holds when it agrees', async () => {
    const h = harness('on', [answer(48, [HOLE, MELTED]), answer(46, [MELTED])]);
    let waiting: unknown;
    h.store.beforeFinish = (row) => {
      // While the confirming row is being judged, the vendor's tips say PENDING (as for any waiting row); nothing is held yet.
      if (row.trigger === 'CONFIRM') waiting = { holds: h.holds.holds.length, review: h.service.vendorReviews([{ id: ROOT, status: 'ADMIN_REVIEW' }]) };
    };
    // The run claims the confirming row right after enrolling it: both calls in one tick.
    expect((await h.runner.runOnce()).outcomes).toEqual(['done', 'done']);
    const confirm = h.store.rows.find((row) => row.trigger === 'CONFIRM');
    expect(confirm).toMatchObject({ status: 'DONE', assetId: ROOT, rootAssetId: ROOT, evidenceId: h.set.id });
    const seen = waiting as { holds: number; review: Promise<Map<string, unknown>> };
    expect(seen.holds).toBe(0);
    expect((await seen.review).get(ROOT)).toEqual({ status: 'PENDING' });
    expect(h.operationIds()).toEqual([`judge-${h.store.rows[0]!.id}`, `judge-${confirm!.id}`]);
    expect(h.holds.holds).toEqual([expect.objectContaining({ judgementId: h.store.rows[0]!.id, confirmJudgementId: confirm!.id, score: 48, confirmScore: 46, flaws: ['HOLE', 'MELTED_SURFACE'] })]);
  });

  it('a confirming judgement that disagrees leaves the scan open; no third call, and never a second CONFIRM row for the lineage', async () => {
    const h = harness('on', [answer(48, [HOLE]), answer(60, []), answer(47, [HOLE])]);
    await h.runner.runOnce();
    await h.runner.runOnce();
    expect(h.holds.holds).toEqual([]);
    expect(h.generate).toHaveBeenCalledTimes(2);
    // A new photo set judged again near the line: the lineage had its confirming judgement already.
    expect(await h.gate.afterJudgement({
      judgementId: randomUUID(), trigger: 'AUTO', assetId: ROOT, rootAssetId: ROOT, evidenceId: h.set.id, vendorId: VENDOR, productId: 'p', answer: { score: 47, flaws: [HOLE] },
    })).toBe('OPEN');
    expect(h.store.rows.filter((row) => row.trigger === 'CONFIRM')).toHaveLength(1);
  });

  it('a lineage decided by an admin meanwhile is not held', async () => {
    const h = harness('on', [answer(30, [HOLE])]);
    h.store.beforeFinish = () => { h.store.lineages.set(ROOT, rootLineage([], { status: 'VALIDATED' })); };
    await h.runner.runOnce();
    expect(h.holds.holds).toEqual([]);
  });

  it('an admin\'s re-judge never holds (an admin is already looking); a lineage held once is not decided again', async () => {
    const h = harness('on', []);
    const base = { assetId: ROOT, rootAssetId: ROOT, evidenceId: h.set.id, vendorId: VENDOR, productId: 'p', answer: { score: 10, flaws: [HOLE] } };
    expect(await h.gate.afterJudgement({ ...base, judgementId: randomUUID(), trigger: 'ADMIN' })).toBe('ADMIN');
    expect(await h.gate.afterJudgement({ ...base, judgementId: randomUUID(), trigger: 'AUTO' })).toBe('HELD');
    expect(await h.gate.afterJudgement({ ...base, judgementId: randomUUID(), trigger: 'AUTO' })).toBe('DECIDED');
    expect(h.holds.holds).toHaveLength(1);
  });

  it('never blocks: an error of the gate leaves the paid answer stored and the scan open', async () => {
    const h = harness('on', [answer(30, [HOLE])]);
    h.holds.failing = true;
    expect((await h.runner.runOnce()).outcomes).toEqual(['done']);
    expect(h.store.rows[0]).toMatchObject({ status: 'DONE' });
    expect(h.holds.holds).toEqual([]);
  });

  it('a texture-only low score is open', async () => {
    const h = harness('on', [answer(20, [BLUR])]);
    await h.runner.runOnce();
    expect(h.holds.holds).toEqual([]);
    expect(h.store.rows.filter((row) => row.trigger === 'CONFIRM')).toEqual([]);
  });
});

describe('modes', () => {
  it('off: nothing is held and no confirming judgement is asked for', async () => {
    const h = harness('off', [answer(48, [HOLE])]);
    await h.runner.runOnce();
    expect(h.holds.holds).toEqual([]);
    expect(h.store.rows.map((row) => row.trigger)).toEqual(['AUTO']);
  });

  it('watch: the hold is recorded as WATCH (the confirming judgement is made for real); the vendor sees nothing new', async () => {
    const h = harness('watch', [answer(48, [HOLE]), answer(45, [HOLE])]);
    await h.runner.runOnce();
    await h.runner.runOnce();
    expect(h.generate).toHaveBeenCalledTimes(2);
    expect(h.holds.holds).toEqual([expect.objectContaining({ mode: 'WATCH', score: 48, confirmScore: 45 })]);
    expect((await h.service.vendorReviews([{ id: ROOT, status: 'ADMIN_REVIEW' }])).get(ROOT)).toEqual({ status: 'DONE', advice: [{ code: 'RESHOOT_SIDE_PASS', params: { part: 'BACK' } }] });
  });

  it('a hold made in on mode is not shown to the vendor once the gate is switched off', async () => {
    const h = harness('on', [answer(30, [HOLE])]);
    await h.runner.runOnce();
    h.config.captureReviewGate.mode = 'off';
    expect((await h.service.vendorReviews([{ id: ROOT, status: 'ADMIN_REVIEW' }])).get(ROOT)).not.toHaveProperty('hold');
  });

  it('the queues, gate on but the judge not working (off, budget 0): nothing waits and the waiting query is never run', async () => {
    const h = harness('on', []);
    h.config.captureJudgeEnabled = false;
    const waitingAssetIds = vi.fn(async () => ['x']);
    Object.assign(h.holds, { waitingAssetIds });
    expect(await h.gate.queueWhere('waiting')).toEqual({ id: { in: [] } });
    expect(await h.gate.queueWhere('open')).toEqual({ AND: [{ NOT: expect.objectContaining({ OR: expect.any(Array) }) }] });
    expect(waitingAssetIds).not.toHaveBeenCalled();
    h.config.captureJudgeEnabled = true;
    expect(await h.gate.queueWhere('waiting')).toEqual({ id: { in: ['x'] } });
    expect(waitingAssetIds).toHaveBeenCalledWith(15, 1);
  });

  it('the queues: while the gate is not on nothing is hidden and nothing waits', async () => {
    for (const mode of ['off', 'watch'] as const) {
      const h = harness(mode, []);
      expect(await h.gate.queueWhere('open')).toEqual({});
      expect(await h.gate.queueWhere('waiting')).toEqual({ id: { in: [] } });
    }
  });
});
