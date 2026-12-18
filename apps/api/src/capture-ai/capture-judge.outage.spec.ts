import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiError } from '../ai/ai.errors';
import type { AiRequest } from '../ai/ai.types';
import { FakeJudgeStore } from './__fixtures__/fake-store';
import { evidenceSet, manifest, renderPng, rootLineage } from './__fixtures__/judge';
import { CaptureJudgeRunner } from './capture-judge.runner';
import { CaptureJudgeService } from './capture-judge.service';
import type { StoredJudgement } from './judge-answer';
import { JUDGE_TRANSIENT_PAUSE_MS, JUDGE_TRANSIENT_RETRY_MS } from './judge-rules';

/**
 * OC-08 08b-1 review M2: a long provider outage. Before the fix the transient streak started again after every 15-minute pause,
 * so each pause ended with two more billed failures, the backlog drained into permanent FAILED rows and each was booked at its
 * worst case. Now the streak survives pauses, each streak pause doubles (15 min, 30 min, 1 h, ... at most 6 h), only a successful
 * call resets it, and the row whose failure starts a pause gets its attempt back.
 *
 * Adapted from the reviewer's proof (/tmp/claude-08b1-review/outage.test.ts): 20 waiting rows, a 3-hour outage, a 15 s tick.
 */
const V = '0192f3a4-5b6c-7d8e-9f01-aaaaaaaaaaaa';
const asset = (n: number) => `0192f3a4-5b6c-7d8e-9f01-${String(n).padStart(12, '0')}`;
const ANSWER = { score: 50, flaws: [], advice: [], noteTr: 'x' };

beforeEach(() => { vi.useFakeTimers({ now: Date.parse('2026-11-14T12:00:00Z'), toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); });

async function build(rows: number) {
  const store = new FakeJudgeStore();
  const set = evidenceSet();
  for (let i = 1; i <= rows; i++) {
    const id = asset(i);
    store.lineages.set(id, rootLineage([], { id, vendorId: V, productId: `p${i}`, repairMetadata: { schemaVersion: 1, before: manifest(id, 'before') } }));
    await store.enrol({ assetId: id, rootAssetId: id, evidenceId: set.id, trigger: 'ADMIN', promptVersion: 'judge-v1', vendorId: V, productId: `p${i}` });
    vi.setSystemTime(Date.now() + 1);
  }
  const evidence = { enabled: true, forAsset: vi.fn(async () => [set]), readFrames: vi.fn(async () => set.data), assertObjectCaptureConsent: vi.fn(async () => 1) };
  const reader = {
    reviewStorageConfigured: true,
    getReviewObject: vi.fn(async (key: string) => {
      const [, , owner, phase, file] = key.split('/');
      return { data: renderPng(owner!, phase as 'before', file!.slice(65, -4)), width: 256, height: 256 };
    }),
  };
  const config = {
    isTest: true, captureJudgeEnabled: true, ai: { model: 'claude-haiku-5-5', leaseTtlSeconds: 120 },
    aiCapture: { precheckModel: 'x', buildModel: 'claude-opus-5-5', judgeModel: 'claude-opus-5-5', monthlyBudgetMicroUsd: 180_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n },
  };
  const policy = { required: { OBJECT_CAPTURE: 1 }, latest: { OBJECT_CAPTURE: 1 } };
  const generate = vi.fn(async (_request: AiRequest<StoredJudgement>): Promise<unknown> => { throw new AiError('AI_UNAVAILABLE'); });
  const captureCeilings = vi.fn(async () => ({ app: false, capture: false, vendor: false }));
  const service = new CaptureJudgeService(store as never, evidence as never, reader as never, config as never, policy as never, { record: vi.fn() } as never);
  const runner = new CaptureJudgeRunner(store as never, service, { generate, captureCeilings } as never, evidence as never, reader as never, config as never);
  const tick = async (n: number) => {
    for (let t = 0; t < n; t++) { await runner.runOnce(); vi.setSystemTime(Date.now() + 15_000); }
  };
  return { store, generate, runner, tick };
}

describe('M2: a 3-hour provider outage', () => {
  it('fails no row for good and makes 5 calls (one probe per doubling pause) instead of two per 15 minutes', async () => {
    const h = await build(20);
    await h.tick((3 * 3600) / 15);
    const failed = h.store.rows.filter((r) => r.status === 'FAILED').length;
    // 12:00 two failures (the second starts a 15 min pause), then one probe each at 12:15, 12:45 and 13:45; the next is 15:45.
    expect(h.generate).toHaveBeenCalledTimes(5);
    expect(failed).toBe(0);
    expect(h.store.rows.every((r) => r.status === 'PENDING' && r.attempts <= 1)).toBe(true);
    // Only the first failure (before any streak) kept its attempt; every probe that started a pause gave its attempt back.
    expect(h.store.rows.filter((r) => r.attempts === 1)).toHaveLength(1);
  });

  it('the pauses double up to 6 hours and a successful call starts them at 15 minutes again', async () => {
    const h = await build(20);
    const pauses: number[] = [];
    for (let probe = 0; probe < 9; probe++) {
      await h.runner.runOnce();
      pauses.push((h.runner.pausedUntilMs - Date.now()) / 60_000);
      vi.setSystemTime(h.runner.pausedUntilMs);
    }
    expect(pauses).toEqual([15, 30, 60, 120, 240, 360, 360, 360, 360]);
    expect(h.store.rows.filter((r) => r.status === 'FAILED')).toHaveLength(0);

    // The provider is back: the probe succeeds and the streak is over; one later failure no longer pauses.
    h.generate.mockImplementationOnce(async (request: AiRequest<StoredJudgement>) => ({ data: request.parse(ANSWER), callId: 'c', model: 'claude-opus-5-5', durationMs: 1 }));
    const back = await h.runner.runOnce();
    expect(back.outcomes.slice(0, 2)).toEqual(['done', 'delayed']);
    // The failure right after the success was the first of a new streak; the second one paused for 15 minutes again.
    expect(h.runner.pausedUntilMs - Date.now()).toBe(JUDGE_TRANSIENT_PAUSE_MS);
  });

  it('the row whose failure starts a pause gets its attempt back and is due when the pause ends', async () => {
    const h = await build(3);
    expect((await h.runner.runOnce()).outcomes).toEqual(['delayed', 'delayed']);
    expect(h.store.rows[0]).toMatchObject({ attempts: 1, nextAttemptAt: Date.now() + JUDGE_TRANSIENT_RETRY_MS });
    expect(h.store.rows[1]).toMatchObject({ attempts: 0, failureCode: 'AI_UNAVAILABLE', nextAttemptAt: Date.now() + JUDGE_TRANSIENT_PAUSE_MS });
    expect(h.store.rows[2]).toMatchObject({ attempts: 0, failureCode: null });
  });
});
