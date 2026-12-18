import { describe, expect, it } from 'vitest';
import { AiError, type AiErrorCode } from '../ai/ai.errors';
import { AI_HTTP_TABLE } from '../ai/ai-http';
import { assetFacts, childFacts, childOf, CHILD, evidenceSet, rootLineage, ROOT } from './__fixtures__/judge';
import { JUDGE_PROMPT_VERSION } from './judge-prompt';
import {
  JUDGE_BUDGET_PAUSE_MS, JUDGE_BUDGET_RETRY_MS, JUDGE_CONFIG_PAUSE_MS, JUDGE_FAILURES, JUDGE_TRANSIENT_RETRY_MS,
  judgeCallTimeoutMs, judgeEvidence, judgeFailureOf, judgeGate, judgeInputsHash, judgeMessage, judgeRowChange, judgeTarget, judgeTransientPauseMs, sizeMm,
  underAdminCap, underDailyCaps,
} from './judge-rules';

const on = { reviewStorage: true };

describe('OC-08 judge gate', () => {
  const base = { enabled: true, captureBudgetMicroUsd: 1n, vendorBudgetMicroUsd: 1n, reviewStorage: true, evidenceStorage: true, leaseTtlSeconds: 120 };
  it('is ON only with the switch, both ceilings, a long enough deadline and both private buckets', () => {
    expect(judgeGate(base)).toBe('ON');
    expect(judgeGate({ ...base, enabled: false })).toBe('DISABLED');
    expect(judgeGate({ ...base, captureBudgetMicroUsd: 0n })).toBe('BUDGET_ZERO');
    expect(judgeGate({ ...base, vendorBudgetMicroUsd: 0n })).toBe('BUDGET_ZERO');
    expect(judgeGate({ ...base, reviewStorage: false })).toBe('NO_REVIEW_STORAGE');
    expect(judgeGate({ ...base, evidenceStorage: false })).toBe('NO_EVIDENCE_STORAGE');
    expect(judgeGate({ ...base, leaseTtlSeconds: 64 })).toBe('TIMEOUT_TOO_SHORT');
    expect(judgeGate({ ...base, leaseTtlSeconds: 65 })).toBe('ON');
  });
  it('the call deadline is min(100 s, TTL - 5 s)', () => {
    expect(judgeCallTimeoutMs(120)).toBe(100_000);
    expect(judgeCallTimeoutMs(90)).toBe(85_000);
    expect(judgeCallTimeoutMs(65)).toBe(60_000);
    expect(judgeCallTimeoutMs(900)).toBe(100_000);
  });
});

describe('OC-08 enrolment and re-check: judgeTarget', () => {
  it('judges a root in review with its before manifest, alone', () => {
    const target = judgeTarget(rootLineage(), on);
    expect(target).toMatchObject({ kind: 'judge', judgeKind: 'ROOT' });
    if (target.kind === 'judge') {
      expect(target.renders.before?.map((entry) => entry.view)).toEqual(['front', 'back', 'left', 'right', 'top', 'bottom']);
      expect(target.renders.after).toBeNull();
    }
  });

  it.each([
    ['approved', { status: 'VALIDATED' }, 'ASSET_DECIDED'],
    ['rejected by an admin', { status: 'REJECTED', reviewedById: 'admin' }, 'ASSET_DECIDED'],
    ['rejected by the worker', { status: 'REJECTED' }, 'NOT_REVIEWABLE'],
    ['failed', { status: 'FAILED' }, 'NOT_REVIEWABLE'],
    ['not a vendor scan', { tier: 'TIER2_PARAMETRIC' }, 'NOT_REVIEWABLE'],
    ['of a surface product', { productKind: 'SURFACE' }, 'NOT_REVIEWABLE'],
    ['of a vendor whose id the client would refuse (not a uuid v7)', { vendorId: '00000000-0000-4000-8000-000000000000' }, 'NOT_REVIEWABLE'],
    ['without a before manifest', { repairMetadata: { state: 'SKIPPED_BLENDER_UNAVAILABLE', before: null } }, 'NOT_REVIEWABLE'],
    ['with a manifest of another asset', { id: '0192f3a4-5b6c-7d8e-9f01-000000000009' }, 'NOT_REVIEWABLE'],
  ] as const)('skips an asset %s', (_name, over, reason) => {
    expect(judgeTarget(rootLineage([], over), on)).toEqual({ kind: 'skip', reason });
  });

  // m8: what may pass holds the row (tried again later) instead of ending it.
  it.each([
    ['still processing', { status: 'CONVERTING' }],
    ['of a deleted product', { productDeleted: true }],
    ['of a suspended vendor', { vendorStatus: 'SUSPENDED' }],
    ['of a vendor waiting for approval', { vendorStatus: 'PENDING' }],
  ] as const)('holds an asset %s (a condition that may pass)', (_name, over) => {
    expect(judgeTarget(rootLineage([], over), on)).toEqual({ kind: 'hold', reason: 'NOT_REVIEWABLE' });
  });
  it('an admin decision wins over a passing condition', () => {
    expect(judgeTarget(rootLineage([], { status: 'VALIDATED', vendorStatus: 'SUSPENDED' }), on)).toEqual({ kind: 'skip', reason: 'ASSET_DECIDED' });
  });

  it('no review bucket means no manifest: nothing is judged', () => {
    expect(judgeTarget(rootLineage(), { ...on, reviewStorage: false })).toEqual({ kind: 'skip', reason: 'NOT_REVIEWABLE' });
  });

  describe('one judgement per lineage', () => {
    it('a repair child in review with an after manifest is judged with before and after; its root is SUPERSEDED', () => {
      const child = judgeTarget({ asset: childFacts(), children: [] }, on);
      expect(child).toMatchObject({ kind: 'judge', judgeKind: 'CHILD' });
      if (child.kind === 'judge') {
        expect(child.renders.before?.[0]?.objectKey).toContain(`/${ROOT}/before/`);
        expect(child.renders.after?.[0]?.objectKey).toContain(`/${CHILD}/after/`);
      }
      expect(judgeTarget(rootLineage([childOf('ADMIN_REVIEW')]), on)).toEqual({ kind: 'skip', reason: 'SUPERSEDED' });
    });
    it('a child without an after manifest is not judged, and does not supersede its root', () => {
      expect(judgeTarget({ asset: childFacts({ repairMetadata: { before: assetFacts().repairMetadata } }), children: [] }, on)).toEqual({ kind: 'skip', reason: 'NOT_REVIEWABLE' });
      expect(judgeTarget(rootLineage([childOf('ADMIN_REVIEW', false)]), on)).toMatchObject({ kind: 'judge', judgeKind: 'ROOT' });
    });
    it('a child without a before manifest is judged on its after renders', () => {
      const target = judgeTarget({ asset: childFacts({ repairMetadata: { after: childFacts().repairMetadata && (childFacts().repairMetadata as { after: unknown }).after } }), children: [] }, on);
      expect(target).toMatchObject({ kind: 'judge', judgeKind: 'CHILD', renders: { before: null } });
    });
    it.each(['REJECTED', 'FAILED'])('a root whose child is %s is judged alone', (status) => {
      expect(judgeTarget(rootLineage([childOf(status)]), on)).toMatchObject({ kind: 'judge', judgeKind: 'ROOT' });
    });
    it('a root whose child was approved is decided', () => {
      expect(judgeTarget(rootLineage([childOf('VALIDATED')]), on)).toEqual({ kind: 'skip', reason: 'ASSET_DECIDED' });
    });
    it.each(['PENDING', 'CONVERTING', 'VALIDATING'])('a root whose child is %s waits (not enrolled; after a claim released) until the claim says 20 minutes are over', (status) => {
      const lineage = rootLineage([childOf(status)]);
      expect(judgeTarget(lineage, on)).toEqual({ kind: 'wait' });
      // m9: the 20 minutes are the database's (the claim's `child_wait_over`), never a JS clock against a stored timestamp.
      expect(judgeTarget(lineage, { ...on, childWaitOver: false })).toEqual({ kind: 'wait' });
      expect(judgeTarget(lineage, { ...on, childWaitOver: true })).toMatchObject({ kind: 'judge', judgeKind: 'ROOT' });
    });
  });
});

describe('OC-08 evidence: judgeEvidence', () => {
  it('takes the newest live set at enrolment and the row\'s own set after a claim', () => {
    const newer = evidenceSet({ id: 'newer' });
    const older = evidenceSet({ id: 'older' });
    expect(judgeEvidence([newer, older], 1)?.id).toBe('newer');
    expect(judgeEvidence([newer, older], 1, 'older')?.id).toBe('older');
    expect(judgeEvidence([newer], 1, 'older')).toBeNull();
    expect(judgeEvidence([], 1)).toBeNull();
  });
  it('a set below the consent policy\'s required OBJECT_CAPTURE version is never used (enrolment or re-check)', () => {
    const v1 = evidenceSet({ consentVersion: 1 });
    expect(judgeEvidence([v1], 2)).toBeNull();
    expect(judgeEvidence([v1], 2, v1.id)).toBeNull();
    expect(judgeEvidence([evidenceSet({ consentVersion: 2 })], 2)).not.toBeNull();
    expect(judgeEvidence([evidenceSet({ consentVersion: 3 })], 2)).not.toBeNull();
    // A policy that is not a number refuses rather than admits.
    expect(judgeEvidence([v1], Number.NaN)).toBeNull();
  });
  it('a set whose frame list is incomplete is not used', () => {
    const set = evidenceSet();
    expect(judgeEvidence([{ ...set, frameCount: 13 }], 1)).toBeNull();
    expect(judgeEvidence([{ ...set, frames: [] }], 1)).toBeNull();
  });
});

describe('OC-08 daily caps', () => {
  it('10 AUTO judgements per vendor and 3 per product per UTC day, 3 admin re-judges per asset', () => {
    expect(underDailyCaps({ vendor: 9, product: 2 })).toBe(true);
    expect(underDailyCaps({ vendor: 10, product: 0 })).toBe(false);
    expect(underDailyCaps({ vendor: 3, product: 3 })).toBe(false);
    expect(underAdminCap(2)).toBe(true);
    expect(underAdminCap(3)).toBe(false);
  });
});

describe('OC-08 inputs hash', () => {
  const input = {
    model: 'claude-opus-5-5', evidenceId: 'ev', frameSha256: ['a'.repeat(64), 'b'.repeat(64)], renderSha256: ['c'.repeat(64)],
    sizeMm: [1290, 510, 1910] as const, name: 'Gardırop', categoryId: 'cat',
  };
  it('is stable for the same inputs (a known value) and a sha256', () => {
    const first = judgeInputsHash(input);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(judgeInputsHash({ ...input, frameSha256: [...input.frameSha256] })).toBe(first);
    // OC-07 07e: the prompt no longer excuses a plain side by default, and the task carries the scan's facts.
    expect(JUDGE_PROMPT_VERSION).toBe('judge-v2');
    expect(first).toBe(judgeInputsHash(JSON.parse(JSON.stringify(input)) as typeof input));
    // Nothing known about the scan hashes as "no back panel, no flag", whether the facts are absent or empty.
    expect(judgeInputsHash({ ...input, scan: { backPanel: false, closedSide: null } })).toBe(first);
  });
  it.each([
    ['model', { model: 'claude-opus-5-6' }], ['evidence', { evidenceId: 'ev2' }], ['frame order', { frameSha256: ['b'.repeat(64), 'a'.repeat(64)] }],
    ['a frame', { frameSha256: ['a'.repeat(64)] }], ['a render', { renderSha256: ['d'.repeat(64)] }], ['the size', { sizeMm: [1290, 1910, 510] as const }],
    ['the name', { name: 'Dolap' }], ['the category', { categoryId: 'cat2' }],
    ['the back panel', { scan: { backPanel: true, closedSide: null } }],
    ['the closed-side flag', { scan: { backPanel: false, closedSide: { phoneNoScanPass: true, fileSignals: false, view: null } } }],
  ])('changes with the %s', (_name, over) => {
    expect(judgeInputsHash({ ...input, ...over })).not.toBe(judgeInputsHash(input));
  });
  it('tells the closed-side bases and views apart', () => {
    const flag = (phoneNoScanPass: boolean, fileSignals: boolean, view: 'back' | 'left' | null) =>
      judgeInputsHash({ ...input, scan: { backPanel: false, closedSide: { phoneNoScanPass, fileSignals, view } } });
    expect(new Set([flag(true, false, null), flag(false, true, 'back'), flag(true, true, 'back'), flag(false, true, 'left')]).size).toBe(4);
  });
  it('sizes are whole millimetres from the stored metres', () => {
    expect(sizeMm({ width: 1.2904, depth: 0.51, height: 1.9 })).toEqual([1290, 510, 1900]);
  });
});

describe('OC-08 the message', () => {
  it('labels each frame and render, puts the task last and caches nothing', () => {
    const frames = [Buffer.from([0xff, 0xd8, 0xff, 1]), Buffer.from([0xff, 0xd8, 0xff, 2])];
    const message = judgeMessage('CHILD', frames, [{ phase: 'before', view: 'front', data: Buffer.from([0x89, 0x50]) }, { phase: 'after', view: 'front', data: Buffer.from([0x89, 0x51]) }], 'TASK');
    expect(message.role).toBe('user');
    expect(message.content.map((block) => (block.type === 'text' ? block.text : 'mediaType' in block ? block.mediaType : block.source.mediaType))).toEqual([
      'Reference photo 1 of 2', 'image/jpeg', 'Reference photo 2 of 2', 'image/jpeg',
      'Render before repair: front', 'image/png', 'Render after repair: front', 'image/png', 'TASK',
    ]);
    expect(message.content.some((block) => block.type === 'image' && 'cache' in block && block.cache)).toBe(false);
  });
});

describe('OC-08 the failure table', () => {
  const codes = Object.keys(AI_HTTP_TABLE) as AiErrorCode[];
  it('has a row for every AiErrorCode', () => {
    expect(Object.keys(JUDGE_FAILURES).sort()).toEqual([...codes].sort());
  });
  it('budget: stays PENDING, next attempt in 6 h, the attempt is given back, the runner pauses 10 minutes', () => {
    const { code, failure } = judgeFailureOf(new AiError('AI_BUDGET_EXCEEDED'));
    expect(failure).toEqual({ action: 'delay', afterMs: JUDGE_BUDGET_RETRY_MS, pauseMs: JUDGE_BUDGET_PAUSE_MS });
    expect(judgeRowChange(code, failure, 2)).toEqual({ kind: 'release', countAttempt: false, afterMs: JUDGE_BUDGET_RETRY_MS, code: 'AI_BUDGET_EXCEEDED' });
  });
  it.each(['AI_BUSY', 'AI_RATE_LIMITED'] as const)('%s: delayed, the attempt is not counted', (name) => {
    const { code, failure } = judgeFailureOf(new AiError(name));
    expect(judgeRowChange(code, failure, 1)).toMatchObject({ kind: 'release', countAttempt: false });
    expect(judgeRowChange(code, failure, 2)).toMatchObject({ kind: 'release', countAttempt: false });
  });
  it('a rate limit waits at least as long as the provider asked', () => {
    expect(judgeFailureOf(new AiError('AI_RATE_LIMITED', 600)).failure).toEqual({ action: 'delay', afterMs: 600_000 });
  });
  it.each(['AI_TIMEOUT', 'AI_UNAVAILABLE', 'AI_ABORTED', 'AI_PROVIDER_ERROR'] as const)('%s: one more attempt after 15 minutes, then FAILED', (name) => {
    const { code, failure } = judgeFailureOf(new AiError(name));
    expect(failure).toEqual({ action: 'retry' });
    expect(judgeRowChange(code, failure, 1)).toEqual({ kind: 'release', countAttempt: true, afterMs: JUDGE_TRANSIENT_RETRY_MS, code: name });
    expect(judgeRowChange(code, failure, 2)).toEqual({ kind: 'fail', code: name });
  });
  it.each(['AI_REFUSAL', 'AI_MAX_TOKENS', 'AI_INVALID_OUTPUT'] as const)('%s: FAILED at once, no retry, no pause', (name) => {
    const { code, failure } = judgeFailureOf(new AiError(name));
    expect(failure).toEqual({ action: 'fail' });
    expect(judgeRowChange(code, failure, 1)).toEqual({ kind: 'fail', code: name });
  });
  it.each(['AI_PROVIDER_AUTH', 'AI_MODEL_UNPRICED', 'AI_REQUEST_INVALID', 'AI_PROVIDER_REQUEST', 'AI_NOT_CONFIGURED'] as const)('%s: FAILED and a pause (configuration)', (name) => {
    const { code, failure } = judgeFailureOf(new AiError(name));
    expect(failure).toEqual({ action: 'fail', pauseMs: JUDGE_CONFIG_PAUSE_MS });
    expect(judgeRowChange(code, failure, 1)).toEqual({ kind: 'fail', code: name });
  });
  it('M2: consecutive transient pauses double from 15 minutes up to 6 hours', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 40].map((n) => judgeTransientPauseMs(n) / 60_000)).toEqual([15, 30, 60, 120, 240, 360, 360, 360]);
  });
  it('anything that is not an AiError is a transient fault', () => {
    expect(judgeFailureOf(new Error('boom'))).toEqual({ code: 'INTERNAL', failure: { action: 'retry' } });
  });
});
