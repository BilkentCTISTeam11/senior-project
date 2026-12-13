import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiError } from '../ai/ai.errors';
import type { AiRequest } from '../ai/ai.types';
import { realConsentCheck } from '../capture-evidence/__fixtures__/consent-check';
import { ReviewObjectError } from '../storage/storage.service';
import { DRAFT_ERA_SHA, objectCaptureTextSha } from '../../test/helpers/object-capture-texts';
import { FakeJudgeStore } from './__fixtures__/fake-store';
import { childFacts, childOf, CHILD, evidenceSet, manifest, renderPng, rootLineage, ROOT, sha256, VENDOR } from './__fixtures__/judge';
import { CaptureJudgeRunner } from './capture-judge.runner';
import { CaptureJudgeService } from './capture-judge.service';
import type { StoredJudgement } from './judge-answer';
import { JUDGE_SYSTEM } from './judge-prompt';
import {
  JUDGE_BUDGET_PAUSE_MS, JUDGE_BUDGET_RETRY_MS, JUDGE_CHILD_WAIT_LIMIT_MS, JUDGE_CHILD_WAIT_MS, JUDGE_CONFIG_PAUSE_MS, JUDGE_HOLD_RETRY_MS,
  JUDGE_TRANSIENT_PAUSE_MS, JUDGE_TRANSIENT_RETRY_MS, judgeInputsHash,
} from './judge-rules';
import { JUDGE_SCHEMA } from './judge-schema';

/**
 * OC-08 08b-1: the runner with a fake AiClient, fake storage (review renders and evidence) and an in-memory store with the
 * SQL's semantics. Nothing reaches a provider, a bucket or a database.
 */
const NOW = Date.parse('2026-11-14T12:00:00Z');
const ANSWER = {
  score: 71, layout: 76, detail: 66, materials: 76,
  flaws: [{ code: 'SURROUNDINGS_FUSED', view: 'bottom', severity: 'major' }],
  advice: [{ code: 'RESHOOT_CLEAR_SURROUNDINGS', part: null }, { code: 'ADD_CLOSEUP', part: 'HANDLE' }],
  noteTr: 'Biçim doğru. Tabanda zemin parçası var.',
};

type GenerateRequest = AiRequest<StoredJudgement>;

function harness(over: { required?: number; ttl?: number; enabled?: boolean; captureBudget?: bigint } = {}) {
  const store = new FakeJudgeStore();
  store.lineages.set(ROOT, rootLineage());
  store.candidateIds = [ROOT];
  const set = evidenceSet();
  const evidence = {
    enabled: true,
    forAsset: vi.fn(async (_id: string) => [set] as unknown[]),
    readFrames: vi.fn(async (_id: string) => set.data),
    // OC-08d consent review: the runner re-reads the uploader's consent before anything is spent (the real check is tested below).
    assertObjectCaptureConsent: vi.fn(async (_userId: string, _purpose?: 'SCAN_FRAMES' | 'PRODUCT_PHOTOS'): Promise<number> => 1),
  };
  const reader = {
    reviewStorageConfigured: true,
    getReviewObject: vi.fn(async (key: string, sha: string) => {
      const [, , owner, phase, file] = key.split('/');
      const view = file!.slice(65, -4);
      const data = renderPng(owner!, phase as 'before' | 'after', view);
      if (sha256(data) !== sha) throw new ReviewObjectError('REVIEW_OBJECT_MISMATCH');
      return { data, width: 256, height: 256 };
    }),
  };
  const config = {
    isTest: true,
    captureJudgeEnabled: over.enabled ?? true,
    ai: { model: 'claude-haiku-5-5', leaseTtlSeconds: over.ttl ?? 120 },
    aiCapture: { precheckModel: 'claude-haiku-5-5', buildModel: 'claude-opus-5-5', judgeModel: 'claude-opus-5-5', monthlyBudgetMicroUsd: over.captureBudget ?? 180_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n },
  };
  const policy = { required: { OBJECT_CAPTURE: over.required ?? 1 }, latest: { OBJECT_CAPTURE: over.required ?? 1 } };
  const audit = { record: vi.fn(async () => undefined) };
  const generate = vi.fn(async (request: GenerateRequest) => ({ data: request.parse(ANSWER), callId: 'call-1', model: 'claude-opus-5-5', durationMs: 5 }));
  // M1: the client's look-ahead; no ceiling crossed unless a test says so.
  const captureCeilings = vi.fn(async (_feature: string, _vendorId: string, _maxTokens: number) => ({ app: false, capture: false, vendor: false }));
  const service = new CaptureJudgeService(store as never, evidence as never, reader as never, config as never, policy as never, audit as never);
  const runner = new CaptureJudgeRunner(store as never, service, { generate, captureCeilings } as never, evidence as never, reader as never, config as never);
  const sent = () => generate.mock.calls.map(([request]) => request);
  const images = (request: GenerateRequest) => request.messages[0]!.content.filter((block) => block.type === 'image');
  return { store, set, evidence, reader, config, policy, audit, generate, captureCeilings, service, runner, sent, images };
}

beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); });
const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
const asset = (n: number) => (n === 0 ? ROOT : `0192f3a4-5b6c-7d8e-9f01-${String(n + 100).padStart(12, '0')}`);

/** `n` waiting AUTO rows of one vendor, oldest first (ROOT first), one product each; nothing left for enrolment. */
async function enrolRows(h: ReturnType<typeof harness>, n: number, vendorOf: (i: number) => string = () => VENDOR): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = asset(i);
    h.store.lineages.set(id, rootLineage([], { id, vendorId: vendorOf(i), productId: `p${i}`, repairMetadata: { before: manifest(id, 'before') } }));
    await h.store.enrol({ assetId: id, rootAssetId: id, evidenceId: h.set.id, trigger: 'AUTO', promptVersion: 'judge-v1', vendorId: vendorOf(i), productId: `p${i}` });
    ids.push(id);
    advance(1000);
  }
  h.store.candidateIds = [];
  return ids;
}

describe('CaptureJudgeRunner: switch, budget and start-up', () => {
  it.each([
    ['switched off', { enabled: false }, 'DISABLED'],
    ['with a capture ceiling of 0', { captureBudget: 0n }, 'BUDGET_ZERO'],
  ] as const)('%s: nothing is enrolled or claimed, PENDING rows wait', async (_name, over, gate) => {
    const h = harness(over);
    await h.store.enrol({ assetId: ROOT, rootAssetId: ROOT, evidenceId: h.set.id, trigger: 'ADMIN', promptVersion: 'judge-v1', vendorId: VENDOR, productId: 'p' });
    const result = await h.runner.runOnce();
    expect(result).toMatchObject({ gate, enrolled: 0, claimed: 0 });
    expect(h.store.rows).toHaveLength(1);
    expect(h.store.rows[0]).toMatchObject({ status: 'PENDING', attempts: 0 });
    expect(h.generate).not.toHaveBeenCalled();
  });

  it('refuses to start when min(100 s, TTL - 5 s) is under 60 s, and starts nothing under NODE_ENV=test', () => {
    const short = harness({ ttl: 60 });
    (short.config as { isTest: boolean }).isTest = false;
    const interval = vi.spyOn(globalThis, 'setInterval');
    short.runner.onApplicationBootstrap();
    expect(interval).not.toHaveBeenCalled();
    const test = harness();
    test.runner.onApplicationBootstrap();
    expect(interval).not.toHaveBeenCalled();
    interval.mockRestore();
  });
});

describe('CaptureJudgeRunner: enrol, claim and run', () => {
  it('judges a root: 12 frames and 6 renders under its own lease scope, operation id judge-<id>, stored as DONE', async () => {
    const h = harness();
    const result = await h.runner.runOnce();
    expect(result).toMatchObject({ gate: 'ON', enrolled: 1, claimed: 1, outcomes: ['done'] });
    const [row] = h.store.rows;
    const request = h.sent()[0]!;
    expect(request).toMatchObject({
      feature: 'capture-judge', vendorId: VENDOR, leaseScope: 'judge', operationId: `judge-${row!.id}`, systemPrefix: JUDGE_SYSTEM,
      schema: JUDGE_SCHEMA, effort: 'medium', maxTokens: 6000, timeoutMs: 100_000,
    });
    expect(request).not.toHaveProperty('userId');
    expect(request.signal).toBeInstanceOf(AbortSignal);
    expect(h.images(request)).toHaveLength(18);
    expect(h.images(request).some((block) => block.type === 'image' && 'cache' in block && block.cache)).toBe(false);
    // The frames sent are the evidence set's own bytes, in index order.
    expect(h.images(request).slice(0, 12).map((block) => (block.type === 'image' && 'data' in block ? block.data : ''))).toEqual(h.set.data.map((frame) => frame.toString('base64')));
    expect(row).toMatchObject({ status: 'DONE', attempts: 1, model: 'claude-opus-5-5', aiCallId: 'call-1', leaseToken: null, evidenceId: h.set.id, trigger: 'AUTO' });
    expect(row!.answer).toMatchObject({ score: 71, advice: [{ code: 'RESHOOT_CLEAR_SURROUNDINGS', params: {} }, { code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } }] });
    // The stored hash is the one of exactly these inputs.
    const renderShas = h.store.lineages.get(ROOT)!.asset.repairMetadata as { before: { entries: { sha256: string }[] } };
    expect(row!.inputsHash).toBe(judgeInputsHash({
      model: 'claude-opus-5-5', evidenceId: h.set.id, frameSha256: h.set.frames.map((frame) => frame.sha256),
      renderSha256: renderShas.before.entries.map((entry) => entry.sha256), sizeMm: [1290, 510, 1910], name: 'Gardırop', categoryId: '0192f3a4-5b6c-7d8e-9f01-000000000004',
    }));
    // One AUTO row per (asset, evidence set, prompt version): the next run enrols nothing and calls nothing.
    expect(await h.runner.runOnce()).toMatchObject({ enrolled: 0, claimed: 0 });
    expect(h.generate).toHaveBeenCalledOnce();
  });

  it('a new evidence set enrols the same scan again', async () => {
    const h = harness();
    await h.runner.runOnce();
    const newer = evidenceSet({ id: '0192f3a4-5b6c-7d8e-9f01-0000000000e2' });
    h.evidence.forAsset.mockResolvedValue([newer]);
    h.evidence.readFrames.mockResolvedValue(newer.data);
    expect(await h.runner.runOnce()).toMatchObject({ enrolled: 1, outcomes: ['done'] });
  });

  it('a repair child is judged once with before and after (8 frames, 12 renders); the root\'s waiting row is superseded', async () => {
    const h = harness();
    // The root was enrolled while the child was processing.
    h.store.lineages.set(ROOT, rootLineage([childOf('CONVERTING')]));
    await h.store.enrol({ assetId: ROOT, rootAssetId: ROOT, evidenceId: h.set.id, trigger: 'AUTO', promptVersion: 'judge-v1', vendorId: VENDOR, productId: 'p' });
    expect(await h.runner.runOnce()).toMatchObject({ outcomes: ['delayed'] });
    // The child is done: it is enrolled, and the root's row (not leased) goes SKIPPED/SUPERSEDED at once.
    h.store.lineages.set(ROOT, rootLineage([childOf('ADMIN_REVIEW')]));
    h.store.lineages.set(CHILD, { asset: childFacts(), children: [] });
    h.store.candidateIds = [CHILD];
    const result = await h.runner.runOnce();
    expect(result).toMatchObject({ enrolled: 1, outcomes: ['done'] });
    const request = h.sent()[0]!;
    expect(h.images(request)).toHaveLength(20);
    const labels = request.messages[0]!.content.filter((block) => block.type === 'text').map((block) => (block.type === 'text' ? block.text : ''));
    expect(labels.filter((label) => label.startsWith('Reference photo'))).toHaveLength(8);
    expect(labels.filter((label) => label.startsWith('Render before repair'))).toHaveLength(6);
    expect(labels.filter((label) => label.startsWith('Render after repair'))).toHaveLength(6);
    expect(h.store.rows.find((row) => row.assetId === ROOT)).toMatchObject({ status: 'SKIPPED', skipReason: 'SUPERSEDED' });
    expect(h.store.rows.find((row) => row.assetId === CHILD)).toMatchObject({ status: 'DONE', rootAssetId: ROOT });
    expect(h.generate).toHaveBeenCalledOnce();
  });

  it('a root claimed after its child came into review is SUPERSEDED without a call', async () => {
    const h = harness();
    await h.store.enrol({ assetId: ROOT, rootAssetId: ROOT, evidenceId: h.set.id, trigger: 'AUTO', promptVersion: 'judge-v1', vendorId: VENDOR, productId: 'p' });
    h.store.candidateIds = [];
    h.store.lineages.set(ROOT, rootLineage([childOf('ADMIN_REVIEW')]));
    expect(await h.runner.runOnce()).toMatchObject({ outcomes: ['skipped'] });
    expect(h.store.rows[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'SUPERSEDED' });
    expect(h.generate).not.toHaveBeenCalled();
  });

  it('a root whose child still processes is released without counting the attempt, tried again in 2 minutes, judged alone after 20', async () => {
    const h = harness();
    await h.store.enrol({ assetId: ROOT, rootAssetId: ROOT, evidenceId: h.set.id, trigger: 'AUTO', promptVersion: 'judge-v1', vendorId: VENDOR, productId: 'p' });
    h.store.candidateIds = [];
    h.store.lineages.set(ROOT, rootLineage([childOf('VALIDATING')]));
    expect(await h.runner.runOnce()).toMatchObject({ outcomes: ['delayed'] });
    expect(h.store.rows[0]).toMatchObject({ status: 'PENDING', attempts: 0, failureCode: 'LINEAGE_PROCESSING', nextAttemptAt: NOW + JUDGE_CHILD_WAIT_MS });
    expect(await h.runner.runOnce()).toMatchObject({ claimed: 0 });
    advance(JUDGE_CHILD_WAIT_LIMIT_MS);
    expect(await h.runner.runOnce()).toMatchObject({ outcomes: ['done'] });
    expect(h.store.rows[0]).toMatchObject({ status: 'DONE', attempts: 1 });
  });

  describe('re-checks after the claim', () => {
    async function claimedAfter(change: (h: ReturnType<typeof harness>) => void) {
      const h = harness();
      await h.store.enrol({ assetId: ROOT, rootAssetId: ROOT, evidenceId: h.set.id, trigger: 'AUTO', promptVersion: 'judge-v1', vendorId: VENDOR, productId: 'p' });
      h.store.candidateIds = [];
      change(h);
      const result = await h.runner.runOnce();
      return { h, result, row: h.store.rows[0]! };
    }
    it('OC-08d consent review: an uploader whose grant no longer counts (a draft-era sha, or none) is SKIPPED/EVIDENCE_GONE; nothing read or sent', async () => {
      for (const rows of [[{ textVersion: 1, textSha256: DRAFT_ERA_SHA }], [{ textVersion: 2, locale: 'en' as const, textSha256: objectCaptureTextSha(2, 'tr') }], []]) {
        const { h, row } = await claimedAfter((x) => { x.evidence.assertObjectCaptureConsent.mockImplementation(realConsentCheck({ 'user-uploader': rows }).assertObjectCaptureConsent); });
        expect(row).toMatchObject({ status: 'SKIPPED', skipReason: 'EVIDENCE_GONE' });
        expect(h.evidence.assertObjectCaptureConsent).toHaveBeenCalledWith('user-uploader', 'SCAN_FRAMES');
        expect(h.captureCeilings).not.toHaveBeenCalled();
        expect(h.reader.getReviewObject).not.toHaveBeenCalled();
        expect(h.evidence.readFrames).not.toHaveBeenCalled();
        expect(h.generate).not.toHaveBeenCalled();
      }
      // The shipped text's grant is judged.
      const { h, row } = await claimedAfter((x) => { x.evidence.assertObjectCaptureConsent.mockImplementation(realConsentCheck({ 'user-uploader': [{ textVersion: 1 }] }).assertObjectCaptureConsent); });
      expect(row).toMatchObject({ status: 'DONE' });
      expect(h.generate).toHaveBeenCalledOnce();
      // A set whose uploader is gone is never judged either.
      const gone = await claimedAfter((x) => { x.evidence.forAsset.mockResolvedValue([{ ...x.set, uploadedById: null }]); });
      expect(gone.row).toMatchObject({ status: 'SKIPPED', skipReason: 'EVIDENCE_GONE' });
      expect(gone.h.generate).not.toHaveBeenCalled();
    });
    it.each([
      ['approved', { status: 'VALIDATED' }, 'ASSET_DECIDED'],
      ['rejected by an admin', { status: 'REJECTED', reviewedById: 'admin-1' }, 'ASSET_DECIDED'],
      ['failed', { status: 'FAILED' }, 'NOT_REVIEWABLE'],
      ['rejected by the worker', { status: 'REJECTED' }, 'NOT_REVIEWABLE'],
    ] as const)('%s: SKIPPED/%s, nothing read or sent', async (_name, over, reason) => {
      const { h, row } = await claimedAfter((x) => x.store.lineages.set(ROOT, rootLineage([], over)));
      expect(row).toMatchObject({ status: 'SKIPPED', skipReason: reason, leaseToken: null });
      expect(h.evidence.readFrames).not.toHaveBeenCalled();
      expect(h.generate).not.toHaveBeenCalled();
    });
    // m8: a condition that may pass delays the row (6 h, attempt given back) instead of ending it for good.
    it.each([
      ['product deleted for now', { productDeleted: true }],
      ['vendor suspended for now', { vendorStatus: 'SUSPENDED' }],
      ['asset back in processing', { status: 'CONVERTING' }],
    ] as const)('%s: held, retried in 6 h without counting; judged once it passes; nothing read or sent meanwhile', async (_name, over) => {
      const { h, row } = await claimedAfter((x) => x.store.lineages.set(ROOT, rootLineage([], over)));
      expect(row).toMatchObject({ status: 'PENDING', attempts: 0, failureCode: 'NOT_REVIEWABLE', nextAttemptAt: NOW + JUDGE_HOLD_RETRY_MS, leaseToken: null });
      expect(h.evidence.readFrames).not.toHaveBeenCalled();
      expect(h.reader.getReviewObject).not.toHaveBeenCalled();
      expect(h.generate).not.toHaveBeenCalled();
      h.store.lineages.set(ROOT, rootLineage());
      advance(JUDGE_HOLD_RETRY_MS);
      expect(await h.runner.runOnce()).toMatchObject({ outcomes: ['done'] });
      expect(row).toMatchObject({ status: 'DONE', attempts: 1 });
    });
    it('a held row ends when its evidence set is gone (SKIPPED/EVIDENCE_GONE), so a hold never lasts beyond the set', async () => {
      const { h, row } = await claimedAfter((x) => x.store.lineages.set(ROOT, rootLineage([], { vendorStatus: 'SUSPENDED' })));
      expect(row).toMatchObject({ status: 'PENDING', failureCode: 'NOT_REVIEWABLE' });
      h.evidence.forAsset.mockResolvedValue([]);
      advance(JUDGE_HOLD_RETRY_MS);
      await h.runner.runOnce();
      expect(row).toMatchObject({ status: 'SKIPPED', skipReason: 'EVIDENCE_GONE' });
    });
    it('evidence expired, withdrawn or replaced: SKIPPED/EVIDENCE_GONE', async () => {
      const { h, row } = await claimedAfter((x) => x.evidence.forAsset.mockResolvedValue([evidenceSet({ id: 'a-newer-set' })]));
      expect(row).toMatchObject({ status: 'SKIPPED', skipReason: 'EVIDENCE_GONE' });
      expect(h.generate).not.toHaveBeenCalled();
    });
    it('a set below the required OBJECT_CAPTURE version is never read or sent: SKIPPED/EVIDENCE_GONE', async () => {
      const { h, row } = await claimedAfter((x) => { x.policy.required.OBJECT_CAPTURE = 2; });
      expect(row).toMatchObject({ status: 'SKIPPED', skipReason: 'EVIDENCE_GONE' });
      expect(h.evidence.readFrames).not.toHaveBeenCalled();
      expect(h.reader.getReviewObject).not.toHaveBeenCalled();
      expect(h.generate).not.toHaveBeenCalled();
    });
    it('expired while its frames were read (404 from the reader): SKIPPED/EVIDENCE_GONE', async () => {
      const { h, row } = await claimedAfter((x) => x.evidence.readFrames.mockRejectedValue(new NotFoundException()));
      expect(row).toMatchObject({ status: 'SKIPPED', skipReason: 'EVIDENCE_GONE' });
      expect(h.generate).not.toHaveBeenCalled();
    });
    it('evidence storage off for now: released without counting', async () => {
      // Switched off between the claim and the read (the runner checks the switch before it claims).
      const { row } = await claimedAfter((x) => x.evidence.readFrames.mockImplementation(async () => { x.evidence.enabled = false; throw new ServiceUnavailableException(); }));
      expect(row).toMatchObject({ status: 'PENDING', attempts: 0, failureCode: 'EVIDENCE_UNAVAILABLE' });
    });
    it('a frame object that cannot be read while storage is on (503 from readFrames): counted, retried once, then FAILED/INPUTS_UNREADABLE; nothing sent', async () => {
      const { h, row } = await claimedAfter((x) => x.evidence.readFrames.mockRejectedValue(new ServiceUnavailableException({ code: 'EVIDENCE_STORAGE_UNAVAILABLE' })));
      expect(row).toMatchObject({ status: 'PENDING', attempts: 1, failureCode: 'INPUTS_UNREADABLE', nextAttemptAt: NOW + JUDGE_TRANSIENT_RETRY_MS });
      advance(JUDGE_TRANSIENT_RETRY_MS);
      await h.runner.runOnce();
      expect(row).toMatchObject({ status: 'FAILED', failureCode: 'INPUTS_UNREADABLE', attempts: 2 });
      expect(h.evidence.readFrames).toHaveBeenCalledTimes(2);
      expect(h.generate).not.toHaveBeenCalled();
    });
    it('a render that cannot be read or does not match: counted, retried once, then FAILED/INPUTS_UNREADABLE; nothing sent', async () => {
      const { h, row } = await claimedAfter((x) => x.reader.getReviewObject.mockRejectedValue(new ReviewObjectError('REVIEW_OBJECT_MISMATCH')));
      expect(row).toMatchObject({ status: 'PENDING', attempts: 1, failureCode: 'INPUTS_UNREADABLE', nextAttemptAt: NOW + JUDGE_TRANSIENT_RETRY_MS });
      advance(JUDGE_TRANSIENT_RETRY_MS);
      h.reader.getReviewObject.mockResolvedValue({ data: renderPng(ROOT, 'before', 'front'), width: 512, height: 512 });
      await h.runner.runOnce();
      expect(row).toMatchObject({ status: 'FAILED', failureCode: 'INPUTS_UNREADABLE', attempts: 2 });
      expect(h.generate).not.toHaveBeenCalled();
    });
  });
});

describe('CaptureJudgeRunner: the failure table', () => {
  async function failingWith(error: unknown, rows = 1) {
    const h = harness();
    for (let i = 0; i < rows; i++) {
      const asset = i === 0 ? ROOT : `0192f3a4-5b6c-7d8e-9f01-00000000010${i}`;
      if (i > 0) h.store.lineages.set(asset, rootLineage([], { id: asset, repairMetadata: { before: manifest(asset, 'before') } }));
      await h.store.enrol({ assetId: asset, rootAssetId: asset, evidenceId: h.set.id, trigger: 'AUTO', promptVersion: 'judge-v1', vendorId: VENDOR, productId: `p${i}` });
      advance(1);
    }
    h.store.candidateIds = [];
    h.generate.mockRejectedValue(error);
    const result = await h.runner.runOnce();
    return { h, result };
  }

  it('budget: stays PENDING with its attempt given back, next attempt in 6 h, the runner pauses 10 minutes', async () => {
    const { h, result } = await failingWith(new AiError('AI_BUDGET_EXCEEDED'), 2);
    expect(result.outcomes).toEqual(['delayed']);
    expect(h.store.rows[0]).toMatchObject({ status: 'PENDING', attempts: 0, failureCode: 'AI_BUDGET_EXCEEDED' });
    expect(h.store.rows[0]!.nextAttemptAt).toBe(Date.now() + JUDGE_BUDGET_RETRY_MS);
    // Paused: the second row waits though it is due.
    expect(h.runner.pausedUntilMs).toBe(Date.now() + JUDGE_BUDGET_PAUSE_MS);
    expect((await h.runner.runOnce()).claimed).toBe(0);
    advance(JUDGE_BUDGET_PAUSE_MS);
    expect((await h.runner.runOnce()).claimed).toBe(1);
  });

  it.each([['AI_BUSY', new AiError('AI_BUSY')], ['AI_RATE_LIMITED', new AiError('AI_RATE_LIMITED', 120)]])('%s: delayed, the attempt is not counted', async (_name, error) => {
    const { h } = await failingWith(error);
    expect(h.store.rows[0]).toMatchObject({ status: 'PENDING', attempts: 0 });
    expect(h.runner.pausedUntilMs).toBe(0);
  });

  it.each(['AI_TIMEOUT', 'AI_UNAVAILABLE', 'AI_ABORTED'] as const)('%s: one more attempt after 15 minutes, then FAILED: a row is billed at most twice', async (code) => {
    // Another row succeeds between the two failures (no outage): the second failure is this row's second strike, not a streak.
    const h = harness();
    await enrolRows(h, 2);
    h.generate.mockRejectedValueOnce(new AiError(code))
      .mockImplementationOnce(async (request: GenerateRequest) => ({ data: request.parse(ANSWER), callId: 'c', model: 'claude-opus-5-5', durationMs: 1 }))
      .mockRejectedValueOnce(new AiError(code));
    expect((await h.runner.runOnce()).outcomes).toEqual(['delayed', 'done']);
    expect(h.store.rows[0]).toMatchObject({ status: 'PENDING', attempts: 1, failureCode: code, nextAttemptAt: Date.now() + JUDGE_TRANSIENT_RETRY_MS });
    expect((await h.runner.runOnce()).claimed).toBe(0);
    advance(JUDGE_TRANSIENT_RETRY_MS);
    await h.runner.runOnce();
    expect(h.store.rows[0]).toMatchObject({ status: 'FAILED', attempts: 2, failureCode: code });
    advance(24 * 60 * 60_000);
    await h.runner.runOnce();
    expect(h.generate).toHaveBeenCalledTimes(3);
  });

  it('the same inputs hash on the second attempt', async () => {
    const { h } = await failingWith(new AiError('AI_TIMEOUT'));
    const first = h.store.rows[0]!.inputsHash;
    advance(JUDGE_TRANSIENT_RETRY_MS);
    h.generate.mockImplementation(async (request: GenerateRequest) => ({ data: request.parse(ANSWER), callId: 'call-2', model: 'claude-opus-5-5', durationMs: 5 }));
    await h.runner.runOnce();
    expect(h.store.rows[0]).toMatchObject({ status: 'DONE', inputsHash: first });
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  });

  it('two transient failures in a row across rows pause the runner 15 minutes', async () => {
    const { h, result } = await failingWith(new AiError('AI_UNAVAILABLE'), 3);
    expect(result.outcomes).toEqual(['delayed', 'delayed']);
    expect(h.runner.pausedUntilMs).toBe(Date.now() + JUDGE_TRANSIENT_PAUSE_MS);
    expect(h.store.rows[2]).toMatchObject({ attempts: 0 });
  });

  it('a success between two transient failures resets the count', async () => {
    const h = harness();
    for (const [i, asset] of [ROOT, '0192f3a4-5b6c-7d8e-9f01-000000000101', '0192f3a4-5b6c-7d8e-9f01-000000000102'].entries()) {
      if (i > 0) h.store.lineages.set(asset, rootLineage([], { id: asset, repairMetadata: { before: manifest(asset, 'before') } }));
      await h.store.enrol({ assetId: asset, rootAssetId: asset, evidenceId: h.set.id, trigger: 'AUTO', promptVersion: 'judge-v1', vendorId: VENDOR, productId: `p${i}` });
      advance(1);
    }
    h.store.candidateIds = [];
    h.generate.mockRejectedValueOnce(new AiError('AI_TIMEOUT'))
      .mockImplementationOnce(async (request: GenerateRequest) => ({ data: request.parse(ANSWER), callId: 'c', model: 'claude-opus-5-5', durationMs: 1 }))
      .mockRejectedValueOnce(new AiError('AI_TIMEOUT'));
    expect((await h.runner.runOnce()).outcomes).toEqual(['delayed', 'done', 'delayed']);
    expect(h.runner.pausedUntilMs).toBe(0);
  });

  it.each(['AI_REFUSAL', 'AI_MAX_TOKENS', 'AI_INVALID_OUTPUT'] as const)('%s: FAILED at once, never retried, no pause', async (code) => {
    const { h } = await failingWith(new AiError(code));
    expect(h.store.rows[0]).toMatchObject({ status: 'FAILED', attempts: 1, failureCode: code });
    expect(h.runner.pausedUntilMs).toBe(0);
    advance(24 * 60 * 60_000);
    await h.runner.runOnce();
    expect(h.generate).toHaveBeenCalledOnce();
  });

  it.each(['AI_PROVIDER_AUTH', 'AI_MODEL_UNPRICED', 'AI_REQUEST_INVALID', 'AI_PROVIDER_REQUEST'] as const)('%s: FAILED and the runner pauses (configuration)', async (code) => {
    const { h, result } = await failingWith(new AiError(code), 2);
    expect(result.outcomes).toEqual(['failed']);
    expect(h.store.rows[0]).toMatchObject({ status: 'FAILED', failureCode: code });
    expect(h.runner.pausedUntilMs).toBe(Date.now() + JUDGE_CONFIG_PAUSE_MS);
    expect(h.store.rows[1]).toMatchObject({ status: 'PENDING', attempts: 0 });
  });

  it('an answer without a usable score is an invalid answer to the client (parse gives undefined), not a stored judgement', async () => {
    const h = harness();
    await h.runner.runOnce();
    const parse = h.sent()[0]!.parse;
    expect(parse({ noteTr: 'x' })).toBeUndefined();
    expect(parse(null)).toBeUndefined();
    expect(parse(ANSWER)).toMatchObject({ score: 71 });
  });

  it('a lost lease discards the answer (the ledger keeps the spend)', async () => {
    const h = harness();
    h.store.beforeFinish = (row) => { row.leaseToken = 'taken-by-another-runner'; };
    expect((await h.runner.runOnce()).outcomes).toEqual(['lost']);
    expect(h.generate).toHaveBeenCalledOnce();
    expect(h.store.rows[0]).toMatchObject({ status: 'PENDING', answer: null });
  });

  it('a lapsed lease after the second attempt becomes FAILED/INTERRUPTED', async () => {
    const h = harness();
    await h.store.enrol({ assetId: ROOT, rootAssetId: ROOT, evidenceId: h.set.id, trigger: 'AUTO', promptVersion: 'judge-v1', vendorId: VENDOR, productId: 'p' });
    h.store.candidateIds = [];
    Object.assign(h.store.rows[0]!, { attempts: 2, leaseToken: 'dead', leaseUntil: Date.now() - 1 });
    expect(await h.runner.runOnce()).toMatchObject({ interrupted: 1, claimed: 0 });
    expect(h.store.rows[0]).toMatchObject({ status: 'FAILED', failureCode: 'INTERRUPTED' });
  });

  it('shutdown: stops claiming and aborts the call in flight through its signal', async () => {
    const h = harness();
    let seen: AbortSignal | undefined;
    h.generate.mockImplementation((request: GenerateRequest) => new Promise((_, reject) => {
      seen = request.signal;
      request.signal!.addEventListener('abort', () => reject(new AiError('AI_ABORTED')));
    }));
    const run = h.runner.runOnce();
    await vi.waitFor(() => expect(seen).toBeDefined());
    await h.runner.onModuleDestroy();
    await run;
    expect(seen!.aborted).toBe(true);
    // The aborted call may have been billed: the attempt counts, one is left; no pause for it.
    expect(h.store.rows[0]).toMatchObject({ status: 'PENDING', attempts: 1, failureCode: 'AI_ABORTED' });
    expect(h.runner.pausedUntilMs).toBe(0);
    expect((await h.runner.runOnce()).claimed).toBe(0);
  });
});

describe('CaptureJudgeRunner: the 08b-1 review\'s minor findings', () => {
  it('m1: the lease is renewed right before the call (300 s from then)', async () => {
    const h = harness();
    let leaseAtCall: number | null = null;
    h.evidence.readFrames.mockImplementation(async () => { advance(200_000); return h.set.data; });
    h.generate.mockImplementation(async (request: GenerateRequest) => {
      leaseAtCall = h.store.rows[0]!.leaseUntil;
      return { data: request.parse(ANSWER), callId: 'c', model: 'claude-opus-5-5', durationMs: 1 };
    });
    expect(await h.runner.runOnce()).toMatchObject({ outcomes: ['done'] });
    expect(leaseAtCall).toBe(Date.now() + 300_000);
  });

  it('m1: a lease that lapsed while the images were read is not used: nothing is sent, the row is left to its new holder', async () => {
    const h = harness();
    // Reading took longer than the lease; another runner claimed the row meanwhile.
    let other: Awaited<ReturnType<typeof h.store.claim>> = null;
    h.evidence.readFrames.mockImplementationOnce(async () => { advance(301_000); other = await h.store.claim(); return h.set.data; });
    expect(await h.runner.runOnce()).toMatchObject({ outcomes: ['lost'] });
    expect(h.generate).not.toHaveBeenCalled();
    expect(h.store.rows[0]).toMatchObject({ status: 'PENDING', inputsHash: null, attempts: 2, leaseToken: other!.leaseToken });
    // A lapsed lease that nobody took yet is not renewed either.
    const g = harness();
    g.evidence.readFrames.mockImplementation(async () => { g.store.rows[0]!.leaseUntil = Date.now(); return g.set.data; });
    expect(await g.runner.runOnce()).toMatchObject({ outcomes: ['lost'] });
    expect(g.generate).not.toHaveBeenCalled();
  });

  it('m2: the renders are read first and the frames last, right before the call', async () => {
    const h = harness();
    const order: string[] = [];
    h.reader.getReviewObject.mockImplementation(async (key: string) => {
      order.push('render');
      const [, , owner, phase, file] = key.split('/');
      return { data: renderPng(owner!, phase as 'before', file!.slice(65, -4)), width: 256, height: 256 };
    });
    h.evidence.readFrames.mockImplementation(async () => { order.push('frames'); return h.set.data; });
    h.generate.mockImplementation(async (request: GenerateRequest) => { order.push('call'); return { data: request.parse(ANSWER), callId: 'c', model: 'claude-opus-5-5', durationMs: 1 }; });
    await h.runner.runOnce();
    expect(order).toEqual([...Array.from({ length: 6 }, () => 'render'), 'frames', 'call']);
  });

  it('m4: an answer the store cannot write ends the row FAILED/STORE_FAILED (lease dropped), so it is never billed again', async () => {
    const h = harness();
    const finish = vi.spyOn(h.store, 'finish').mockRejectedValueOnce(new Error('invalid byte sequence'));
    expect(await h.runner.runOnce()).toMatchObject({ outcomes: ['failed'] });
    expect(finish).toHaveBeenCalledOnce();
    expect(h.store.rows[0]).toMatchObject({ status: 'FAILED', failureCode: 'STORE_FAILED', leaseToken: null, leaseUntil: null, attempts: 1 });
    advance(24 * 60 * 60_000);
    await h.runner.runOnce();
    expect(h.generate).toHaveBeenCalledOnce();
  });

  it('m4: if even that write fails, the run goes on and reports the row as lost', async () => {
    const h = harness();
    vi.spyOn(h.store, 'finish').mockRejectedValueOnce(new Error('down'));
    vi.spyOn(h.store, 'fail').mockRejectedValueOnce(new Error('down'));
    expect(await h.runner.runOnce()).toMatchObject({ outcomes: ['lost'] });
  });
});

describe('CaptureJudgeRunner: daily caps', () => {
  it('10 AUTO judgements per vendor and 3 per product per UTC day; the rest wait for the next day', async () => {
    const h = harness();
    const ids = Array.from({ length: 5 }, (_, i) => `0192f3a4-5b6c-7d8e-9f01-00000000020${i}`);
    for (const id of ids) h.store.lineages.set(id, rootLineage([], { id, repairMetadata: { before: manifest(id, 'before') } }));
    h.store.candidateIds = ids;
    h.store.lineages.delete(ROOT);
    expect((await h.runner.runOnce()).enrolled).toBe(3);
    expect(await h.runner.runOnce()).toMatchObject({ enrolled: 0 });
    vi.setSystemTime(Date.parse('2026-11-15T00:00:01Z'));
    expect((await h.runner.runOnce()).enrolled).toBe(2);
  });
});
