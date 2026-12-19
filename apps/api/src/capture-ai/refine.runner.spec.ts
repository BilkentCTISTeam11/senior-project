import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { AiError } from '../ai/ai.errors';
import type { RefineJob } from '@keyif/jobs/photo-model';
import { CaptureRefineRunner, REFINE_RETRY_MS, type RefineJobs } from './refine.runner';
import type { RefineSettings } from './refine-plan';
import type { ClaimedRefineRun, RefineFacts, RefineStep } from './refine-store';

/** OC-11 slice 2a: the refine runner with scripted fakes (no database, no paid call, no Blender). */
const ROOT = '01900000-0000-7000-8000-000000000001';
const CHILD = '01900000-0000-7000-8000-000000000002';
const VENDOR = '01900000-0000-7000-8000-0000000000aa';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const ROOT_SHA = sha('root');
const C0 = sha('c0');
const C1 = sha('c1');
const VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;

let png256: Buffer;
let png512: Buffer;
beforeAll(async () => {
  png256 = await sharp({ create: { width: 256, height: 256, channels: 3, background: { r: 90, g: 90, b: 90 } } }).png().toBuffer();
  png512 = await sharp({ create: { width: 512, height: 512, channels: 3, background: { r: 90, g: 90, b: 90 } } }).png().toBuffer();
});

const renders = (candidate: string) => ({ schemaVersion: 1, entries: VIEWS.map((view) => ({ view, objectKey: `review/refine/${CHILD}/${sha(candidate + view)}-${view}.png`, sha256: sha(candidate + view), width: 512, height: 512 })) });
const beforeManifest = { schemaVersion: 1, phase: 'before', assetId: ROOT, inputHash: ROOT_SHA,
  entries: VIEWS.map((view) => ({ view, objectKey: `review/scan-repair/${ROOT}/before/${sha(view)}-${view}.png`, sha256: sha(view), width: 256, height: 256, contentType: 'image/png' })) };
const step = (change: Partial<RefineStep>): RefineStep => ({
  id: 's', n: 0, kind: 'PREPARE', inSha256: ROOT_SHA, outSha256: C0, answer: null, plan: null, result: { operations: [], closedSide: null }, renders: renders(C0),
  verdict: 'ACCEPTED', rejectCode: null, operationId: null, model: null, costMicroUsd: null, createdAt: new Date(), finishedAt: new Date(), ...change,
});
const hole = { id: 'f1', code: 'HOLE', severity: 'major', part: 'BACK', shape: 'FLAT', regions: [{ view: 'front', x0: 0.4, y0: 0.4, x1: 0.6, y1: 0.6 }],
  frames: [2], action: 'CLOSE_OPENING', confidence: 'HIGH' };
const answer = (change: Record<string, unknown> = {}) => ({ score: 60, productKind: 'FOUR_LEG_CHAIR', findings: [hole], previous: [], ...change });

class FakeStore {
  run: ClaimedRefineRun & { status: string; endReason?: string; finalSha?: string };
  steps: RefineStep[] = [step({})];
  facts: RefineFacts = {
    childStatus: 'CONVERTING', childMetadata: { before: beforeManifest }, rootStatus: 'ADMIN_REVIEW', rootReviewed: false, lineageApproved: false,
    productDeleted: false, vendorId: VENDOR, vendorStatus: 'APPROVED', categoryName: 'Chairs', width: 0.5, depth: 0.55, height: 0.85,
  };
  released: number[] = [];
  vendorToday = 0;
  /** What the database says of the deadline when the runner asks again before a second look. */
  deadlineNow = false;
  /** A released run is not claimed again in the same tick (the real store's `next_attempt_at`); `due()` lets time pass. */
  delayed = false;
  due() { this.delayed = false; }
  constructor(change: Partial<ClaimedRefineRun> = {}) {
    this.run = { id: 'run-1', rootAssetId: ROOT, childAssetId: CHILD, mode: null, rootSha256: ROOT_SHA, baseSha256: C0, acceptedSha256: C0, step: 0,
      applySteps: 0, stepsApplied: 0, callFailures: 0, spentMicroUsd: 0n, deadlinePassed: false, evidenceWaitOver: false, calledBefore: false,
      createdAt: new Date(), workerFailureCode: null, leaseToken: 't', status: 'API', ...change };
  }
  enqueued: string[] = [];
  lost: { type: 'refine-apply' | 'refine-finalise'; runId: string; nonce: string }[] = [];
  async markEnqueued(_runId: string, nonce: string) { this.enqueued.push(nonce); }
  claim = async () => (this.run.status === 'API' && !this.delayed ? { ...this.run } : null);
  stepsOf = async () => this.steps.map((s) => ({ ...s }));
  async setMode(_run: ClaimedRefineRun, mode: ClaimedRefineRun['mode']) { this.run.mode = mode; return true; }
  async release(_run: ClaimedRefineRun, afterMs: number, change: { callFailures?: number; spentMicroUsd?: bigint } = {}) {
    this.released.push(afterMs);
    this.delayed = true;
    if (change.callFailures !== undefined) this.run.callFailures = change.callFailures;
    if (change.spentMicroUsd !== undefined) this.run.spentMicroUsd = change.spentMicroUsd;
    return true;
  }
  async renew() { this.run.calledBefore = true; return true; }
  async recordInspect(_run: ClaimedRefineRun, inspect: { id: string; n: number; inSha256: string; answer: unknown; costMicroUsd: bigint | null; spentMicroUsd: bigint; vote?: { vote: number; confirms: number } }, verdict: { n: number; accepted: boolean; code: string | null; outSha256: string | null } | null) {
    this.steps.push(step({ id: inspect.id, n: inspect.n, kind: 'INSPECT', inSha256: inspect.inSha256, outSha256: null, answer: inspect.answer, renders: null, verdict: 'NONE', costMicroUsd: inspect.costMicroUsd,
      result: { ...(inspect.vote ?? {}) } }));
    if (verdict) {
      const applied = this.steps.find((s) => s.n === verdict.n)!;
      applied.verdict = verdict.accepted ? 'ACCEPTED' : 'REJECTED';
      applied.rejectCode = verdict.code;
      if (verdict.accepted) { this.run.acceptedSha256 = verdict.outSha256!; this.run.stepsApplied += 1; }
    }
    this.run.step = inspect.n;
    this.run.spentMicroUsd = inspect.spentMicroUsd;
    return true;
  }
  async recordPlanning(_run: ClaimedRefineRun, n: number, planning: unknown) {
    const look = this.steps.find((x) => x.n === n && x.kind === 'INSPECT');
    if (!look) return false;
    look.plan = planning;
    return true;
  }
  async rejectUnapplied(_run: ClaimedRefineRun, n: number, code: string) {
    const s = this.steps.find((x) => x.n === n)!;
    s.verdict = 'REJECTED'; s.rejectCode = code;
    return true;
  }
  async startApply(_run: ClaimedRefineRun, n: number, plan: unknown) {
    this.steps.push(step({ id: `apply-${n}`, n, kind: 'APPLY', inSha256: this.run.acceptedSha256, outSha256: null, plan, result: null, renders: null, verdict: 'NONE' }));
    this.run.status = 'WORKER'; this.run.step = n; this.run.applySteps += 1;
    return true;
  }
  async startFinalise(run: ClaimedRefineRun, reason: string, finalSha: string) {
    this.run.status = 'WORKER'; this.run.endReason = reason; this.run.finalSha = finalSha; this.run.spentMicroUsd = run.spentMicroUsd;
    return true;
  }
  async endWithoutChild(_run: ClaimedRefineRun, reason: string) { this.run.status = 'DONE'; this.run.endReason = reason; return true; }
  async lostWorkerJobs() { const jobs = this.lost; this.lost = []; return jobs; }
  async vendorRunsToday() { return this.vendorToday; }
  /** The worker's APPLY result: a candidate (`out`) and which ops it applied, or no candidate (`code`). */
  workerApplied(out: string | null, applied: string[], code: string | null = null) {
    const s = this.steps.at(-1)!;
    s.outSha256 = out; s.renders = out ? renders(out) : null; s.rejectCode = code;
    s.result = { operations: applied.map((id) => ({ id, status: 'APPLIED' })) };
    this.run.status = 'API';
  }
}

function harness(options: {
  store?: FakeStore; mode?: RefineSettings['mode']; answers?: (unknown | Error)[]; consent?: boolean; evidence?: boolean; settings?: Partial<RefineSettings>;
  ledger?: 'down' | 'month-down'; queue?: RefineJobs; ceilings?: () => Promise<unknown>;
} = {}) {
  const store = options.store ?? new FakeStore();
  const answers = [...(options.answers ?? [])];
  const calls: { operationId: string; content: number; task: string; images: string[]; labels: string[] }[] = [];
  const prompts: { system: string; schema: string }[] = [];
  const jobs: RefineJob[] = [];
  const settings: RefineSettings = { mode: options.mode ?? 'on', tiers: ['T1'], maxSteps: 3, evidenceWaitMinutes: 8, scanCapMicroUsd: 1_000_000n,
    vendorDaily: 10, monthlyBudgetMicroUsd: 120_000_000n, ...options.settings };
  const ai = {
    generate: async (request: { operationId: string; systemPrefix: string; schema: unknown; messages: { content: { type: string; text?: string; data?: string }[] }[]; parse: (json: unknown) => unknown }) => {
      const next = answers.shift();
      const content = request.messages[0]!.content;
      calls.push({ operationId: request.operationId, content: content.length, task: String(content.at(-1)!.text),
        images: content.filter((c) => c.type === 'image').map((c) => String(c.data)), labels: content.filter((c) => c.type === 'text').map((c) => String(c.text)) });
      prompts.push({ system: request.systemPrefix, schema: JSON.stringify(request.schema) });
      if (next instanceof Error) throw next;
      const data = request.parse(next);
      if (data === undefined) throw new AiError('AI_INVALID_OUTPUT');
      return { data, callId: 'call', model: 'claude-opus-5-5', durationMs: 1 };
    },
    captureCeilings: options.ceilings ?? (async () => ({ app: false, capture: false, vendor: false, build: false })),
  };
  const usage = {
    monthlySpendMicroUsd: async () => { if (options.ledger === 'month-down') throw new Error('ledger down'); return 0n; },
    operationUsage: async () => { if (options.ledger === 'down') throw new Error('ledger down'); return { costMicroUsd: 120_000n }; },
  };
  const set = { id: 'set-1', frames: [{ bytes: 10 }, { bytes: 10 }, { bytes: 10 }], frameCount: 3, consentVersion: 2, uploadedById: 'user-1' };
  const evidence = {
    enabled: true,
    forAsset: async () => (options.evidence === false ? [] : [set]),
    readFrames: async () => [Buffer.from([0xff, 0xd8, 0xff, 1]), Buffer.from([0xff, 0xd8, 0xff, 2]), Buffer.from([0xff, 0xd8, 0xff, 3])],
    assertObjectCaptureConsent: async () => { if (options.consent === false) throw new BadRequestException({ code: 'OBJECT_CAPTURE_CONSENT_REQUIRED' }); },
  };
  const reviews = {
    reviewStorageConfigured: true,
    getReviewObject: async (key: string) => (key.startsWith('review/refine/') ? { data: png512, width: 512, height: 512 } : { data: png256, width: 256, height: 256 }),
  };
  const config = {
    isTest: true, captureRefine: settings, ai: { leaseTtlSeconds: 120 },
    aiCapture: { precheckModel: 'claude-haiku-5-5', buildModel: 'claude-opus-5-5', judgeModel: 'claude-opus-5-5', refineModel: 'claude-opus-5-5',
      monthlyBudgetMicroUsd: 200_000_000n, vendorMonthlyBudgetMicroUsd: 50_000_000n },
  };
  const queue: RefineJobs = options.queue ?? { enqueue: async (job) => { jobs.push(job); } };
  const storeApi = {
    claim: () => store.claim(), steps: () => store.stepsOf(), facts: async () => store.facts, setMode: store.setMode.bind(store), release: store.release.bind(store),
    renew: store.renew.bind(store), recordInspect: store.recordInspect.bind(store), rejectUnapplied: store.rejectUnapplied.bind(store), recordPlanning: store.recordPlanning.bind(store),
    startApply: store.startApply.bind(store), startFinalise: store.startFinalise.bind(store), endWithoutChild: store.endWithoutChild.bind(store),
    lostWorkerJobs: store.lostWorkerJobs.bind(store), vendorRunsToday: store.vendorRunsToday.bind(store), markEnqueued: store.markEnqueued.bind(store),
    deadlinePassed: async () => store.deadlineNow,
  };
  const runner = new CaptureRefineRunner(storeApi as never, { requiredConsentVersion: 2 } as never, ai as never, usage as never, evidence as never, reviews as never, config as never, queue);
  return { runner, store, calls, jobs, prompts };
}

describe('OC-11 slice 2a: the refine runner', () => {
  it('first look: one INSPECT (frames, six views, the uploaded scan\'s sheet), then a plan and refine-apply', async () => {
    const { runner, store, calls, jobs } = harness({ answers: [answer()] });
    expect(await runner.runOnce()).toEqual(['apply']);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.operationId).toMatch(/^refine-[0-9a-f-]{36}$/);
    // 3 frames + 6 views + 1 sheet, each after its label, then the task.
    expect(calls[0]!.content).toBe((3 + 6 + 1) * 2 + 1);
    expect(calls[0]!.task).toContain('first look');
    expect(calls[0]!.task).not.toMatch(/chair 2|Corta/);
    expect(store.run.mode).toBe('ENFORCED');
    expect(store.steps.map((s) => s.kind)).toEqual(['PREPARE', 'INSPECT', 'APPLY']);
    expect(store.steps[2]!.plan).toMatchObject({ version: 'plan-v2', tier: 'T1', ops: [{ id: 'o1', op: 'close_hole', findingId: 'f1', action: 'CLOSE_OPENING' }] });
    expect(jobs).toEqual([{ type: 'refine-apply', runId: 'run-1', nonce: expect.any(String) }]);
    expect(store.run.spentMicroUsd).toBe(120_000n);
  });

  it('an accepted step becomes the accepted candidate; nothing more to fix ends it with that candidate (enforced)', async () => {
    const { runner, store, calls, jobs } = harness({ answers: [answer(), answer({ score: 70, findings: [], previous: [{ op: 'o1', verdict: 'FIXED' }] })] });
    await runner.runOnce();
    store.workerApplied(C1, ['o1']);
    expect(await runner.runOnce()).toEqual(['finalise']);
    expect(calls[1]!.task).toContain('- o1: close_hole for HOLE at BACK');
    expect(store.steps.find((s) => s.kind === 'APPLY')!.verdict).toBe('ACCEPTED');
    expect(store.run).toMatchObject({ acceptedSha256: C1, stepsApplied: 1, endReason: 'NOTHING_TO_FIX', finalSha: C1 });
    expect(jobs.at(-1)!.type).toBe('refine-finalise');
  });

  it('watch mode runs the same loop but finalises c0', async () => {
    const { runner, store } = harness({ mode: 'watch', answers: [answer(), answer({ findings: [], previous: [{ op: 'o1', verdict: 'FIXED' }] })] });
    await runner.runOnce();
    store.workerApplied(C1, ['o1']);
    await runner.runOnce();
    expect(store.run).toMatchObject({ mode: 'WATCH', acceptedSha256: C1, endReason: 'NOTHING_TO_FIX', finalSha: C0 });
  });

  it('a rejected step is not proposed again; the next plan comes from the accepted candidate\'s look', async () => {
    const leftover = { ...hole, id: 'f2', code: 'LEFTOVER_PIECE', part: 'DEBRIS', action: 'REMOVE_PIECE' };
    const { runner, store, jobs } = harness({ answers: [answer({ findings: [hole, leftover] }), answer({ previous: [{ op: 'o1', verdict: 'NOT_FIXED' }, { op: 'o2', verdict: 'FIXED' }] })] });
    await runner.runOnce();
    expect((store.steps[2]!.plan as { ops: unknown[] }).ops).toHaveLength(2);
    store.workerApplied(C1, ['o1', 'o2']);
    expect(await runner.runOnce()).toEqual(['finalise']);
    expect(store.steps[2]!).toMatchObject({ verdict: 'REJECTED', rejectCode: 'NOT_FIXED' });
    // Both findings of the c0 look were tried in the rejected step: nothing left to propose.
    expect(store.run).toMatchObject({ acceptedSha256: C0, endReason: 'NOTHING_TO_FIX', finalSha: C0 });
    expect(jobs.map((j) => j.type)).toEqual(['refine-apply', 'refine-finalise']);
  });

  it('an APPLY that made no candidate is rejected without a call, and the plan goes on without its finding', async () => {
    const leftover = { ...hole, id: 'f2', code: 'LEFTOVER_PIECE', part: 'DEBRIS', action: 'REMOVE_PIECE' };
    const { runner, store, calls } = harness({ answers: [answer({ findings: [hole] }), answer({ findings: [hole, leftover] })] });
    await runner.runOnce();
    store.workerApplied(null, [], 'NOTHING_APPLIED');
    expect(await runner.runOnce()).toEqual(['finalise']);
    expect(calls).toHaveLength(1);
    expect(store.steps[2]).toMatchObject({ verdict: 'REJECTED', rejectCode: 'NOTHING_APPLIED' });
    expect(store.run.endReason).toBe('NOTHING_TO_FIX');
    // E: the look keeps what its findings became: first planned, then refused as tried (FINALISE reads it: found, none fixed).
    expect(store.steps[1]!.plan).toEqual({ version: 'planning-v1', tier: null, planned: [], refused: [{ findingId: 'f1', reason: 'ALREADY_TRIED' }] });
  });

  it('stops at the step cap (MAX_STEPS)', async () => {
    const elsewhere = { ...hole, code: 'LEFTOVER_PIECE', part: 'DEBRIS', action: 'REMOVE_PIECE', regions: [{ view: 'back', x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 }] };
    const { runner, store } = harness({ settings: { maxSteps: 1 }, answers: [answer(), answer({ previous: [{ op: 'o1', verdict: 'FIXED' }], findings: [elsewhere] })] });
    await runner.runOnce();
    store.workerApplied(C1, ['o1']);
    await runner.runOnce();
    expect(store.run).toMatchObject({ endReason: 'MAX_STEPS', finalSha: C1 });
  });

  it.each([
    ['mode off: no call, c0', { mode: 'off' as const }, 'AI_OFF'],
    ['consent no longer holds', { consent: false }, 'CONSENT_MISSING'],
    ['the scan cap', { settings: { scanCapMicroUsd: 300_000n } }, 'SCAN_CAP'],
    ['the layer\'s month at 0', { settings: { monthlyBudgetMicroUsd: 0n } }, 'LAYER_MONTHLY_CAP'],
  ])('%s: finalised without a call (%s)', async (_name, options, reason) => {
    const { runner, store, calls, jobs } = harness({ ...options, answers: [answer()] });
    expect(await runner.runOnce()).toEqual(['finalise']);
    expect(calls).toHaveLength(0);
    expect(store.run).toMatchObject({ endReason: reason, finalSha: C0 });
    expect(jobs.map((j) => j.type)).toEqual(['refine-finalise']);
  });

  it('the vendor\'s daily count: a run that has not called yet is cleaned without AI', async () => {
    const store = new FakeStore();
    store.vendorToday = 10;
    const { runner, calls } = harness({ store, answers: [answer()] });
    await runner.runOnce();
    expect(calls).toHaveLength(0);
    expect(store.run.endReason).toBe('VENDOR_DAILY_CAP');
  });

  it('frames not there yet: waits (no call) until the evidence wait is over, then EVIDENCE_MISSING', async () => {
    const fresh = harness({ evidence: false });
    expect(await fresh.runner.runOnce()).toEqual(['delayed']);
    expect(fresh.store.released).toEqual([60_000]);
    // The wait is the database's (`evidenceWaitOver`, against now()): the API's clock is not read, so a run created long ago
    // by this clock still waits while the database says the wait is not over.
    const clockOld = harness({ evidence: false, store: new FakeStore({ createdAt: new Date(Date.now() - 9 * 60 * 60_000) }) });
    expect(await clockOld.runner.runOnce()).toEqual(['delayed']);
    const old = harness({ evidence: false, store: new FakeStore({ evidenceWaitOver: true }) });
    expect(await old.runner.runOnce()).toEqual(['finalise']);
    expect(old.store.run.endReason).toBe('EVIDENCE_MISSING');
  });

  it('a ledger that cannot be read after a call puts the scan at its cap: no further call', async () => {
    const { runner, store, calls } = harness({ ledger: 'down', answers: [answer(), answer({ previous: [{ op: 'o1', verdict: 'FIXED' }], findings: [] })] });
    expect(await runner.runOnce()).toEqual(['apply']);
    expect(store.run.spentMicroUsd).toBe(1_000_000n);
    expect(store.steps[1]!.costMicroUsd).toBeNull();
    store.workerApplied(C1, ['o1']);
    expect(await runner.runOnce()).toEqual(['finalise']);
    expect(calls).toHaveLength(1);
    expect(store.run.endReason).toBe('SCAN_CAP');
  });

  it('a failed call whose ledger row cannot be read also puts the scan at its cap', async () => {
    const { runner, store, calls } = harness({ ledger: 'down', answers: [new AiError('AI_TIMEOUT'), answer()] });
    expect(await runner.runOnce()).toEqual(['delayed']);
    expect(store.run.spentMicroUsd).toBe(1_000_000n);
    store.due();
    expect(await runner.runOnce()).toEqual(['finalise']);
    expect(calls).toHaveLength(1);
    expect(store.run.endReason).toBe('SCAN_CAP');
  });

  it('the month\'s ledger unreadable: no call, finalised as at the cap', async () => {
    const { runner, store, calls } = harness({ ledger: 'month-down', answers: [answer()] });
    expect(await runner.runOnce()).toEqual(['finalise']);
    expect(calls).toHaveLength(0);
    expect(store.run.endReason).toBe('SCAN_CAP');
  });

  // P0 merge review B3: the look-ahead reads the shared ledger; when it is down the run waits a minute, uncounted, with no call.
  it('a budget look-ahead that fails (the ledger store down): released for REFINE_RETRY_MS, no call, the run not ended', async () => {
    const { runner, store, calls } = harness({ answers: [answer()], ceilings: async () => { throw new AiError('AI_ACCOUNTING_FAILED'); } });
    expect(await runner.runOnce()).toEqual(['delayed']);
    expect(calls).toHaveLength(0);
    expect(store.released).toEqual([REFINE_RETRY_MS]);
    expect(store.run.endReason ?? null).toBeNull();
    expect(store.run.callFailures ?? 0).toBe(0);
  });

  it('a run whose first call failed counts as called: the vendor\'s daily count is not asked again for it', async () => {
    const store = new FakeStore({ calledBefore: true });
    store.vendorToday = 10;
    const { runner, calls } = harness({ store, answers: [answer()] });
    expect(await runner.runOnce()).toEqual(['apply']);
    expect(calls).toHaveLength(1);
  });

  it('one failed enqueue does not drop the others; the enqueue time is written only for a job in the queue', async () => {
    const store = new FakeStore({ status: 'DONE' } as never);
    const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
    store.lost = ids.map((nonce) => ({ type: 'refine-apply' as const, runId: `run-${nonce}`, nonce }));
    const added: string[] = [];
    const queue: RefineJobs = { enqueue: async (job) => { if (job.nonce === ids[1]) throw new Error('redis down'); added.push(job.nonce); } };
    const { runner } = harness({ store, queue });
    await runner.runOnce();
    expect(added).toEqual([ids[0], ids[2]]);
    expect(store.enqueued).toEqual([ids[0], ids[2]]);
  });

  it('a plan\'s job that cannot be enqueued leaves the run waiting without an enqueue time (retried with its nonce)', async () => {
    const store = new FakeStore();
    const queue: RefineJobs = { enqueue: async () => { throw new Error('redis down'); } };
    const { runner } = harness({ store, queue, answers: [answer()] });
    expect(await runner.runOnce()).toEqual(['apply']);
    expect(store.run.status).toBe('WORKER');
    expect(store.enqueued).toEqual([]);
  });

  it('a busy provider is tried again without counting; a timeout counts; the second counted failure ends the run', async () => {
    const { runner, store } = harness({ answers: [new AiError('AI_BUSY'), new AiError('AI_TIMEOUT'), new AiError('AI_UNAVAILABLE')] });
    expect(await runner.runOnce()).toEqual(['delayed']);
    expect(store.run.callFailures).toBe(0);
    store.due();
    expect(await runner.runOnce()).toEqual(['delayed']);
    expect(store.run.callFailures).toBe(1);
    store.due();
    expect(await runner.runOnce()).toEqual(['finalise']);
    expect(store.run).toMatchObject({ endReason: 'CALL_FAILED', finalSha: C0 });
    // Each failed call's ledger row counts toward the scan's cap.
    expect(store.run.spentMicroUsd).toBe(360_000n);
  });

  it('an answer that cannot be used (refusal, invalid output) ends the run at once', async () => {
    const { runner, store } = harness({ answers: [{ score: 'high' }] });
    expect(await runner.runOnce()).toEqual(['finalise']);
    expect(store.run.endReason).toBe('CALL_FAILED');
  });

  it.each([
    ['an admin approved a version', { lineageApproved: true }, 'ADMIN_DECIDED'],
    ['an admin rejected the root', { rootReviewed: true, rootStatus: 'REJECTED' }, 'ADMIN_DECIDED'],
    ['the vendor is not approved now', { vendorStatus: 'SUSPENDED' }, 'NOT_REVIEWABLE'],
  ])('%s: finalised (%s)', async (_name, facts, reason) => {
    const store = new FakeStore();
    Object.assign(store.facts, facts);
    const { runner, calls } = harness({ store, answers: [answer()] });
    await runner.runOnce();
    expect(calls).toHaveLength(0);
    expect(store.run.endReason).toBe(reason);
    // An admin's decision ends the run with the uploaded scan itself: no new version reaches review.
    expect(store.run.finalSha).toBe(reason === 'ADMIN_DECIDED' ? ROOT_SHA : C0);
  });

  it('past the deadline: finalised with what was accepted', async () => {
    const { runner, store } = harness({ store: new FakeStore({ deadlinePassed: true, acceptedSha256: C1 }), answers: [answer()] });
    await runner.runOnce();
    expect(store.run).toMatchObject({ endReason: 'DEADLINE', finalSha: C1 });
  });

  describe('slice 3: a T3 step (replace_tube) needs two accepting looks', () => {
    const tube = { ...hole, code: 'MELTED_SURFACE', part: 'SLED_RUNNER', shape: 'ROUND_TUBE', material: 'CHROME', action: 'REPLACE_PART',
      regions: [{ view: 'left', x0: 0.2, y0: 0.85, x1: 0.8, y1: 0.95 }, { view: 'bottom', x0: 0.7, y0: 0.2, x1: 0.85, y1: 0.8 }] };
    const first = () => answer({ productKind: 'CANTILEVER_CHAIR', findings: [tube] });
    const fixed = (score = 70, material = 'CHROME') => answer({ productKind: 'CANTILEVER_CHAIR', score, findings: [], previous: [{ op: 'o1', verdict: 'FIXED', material }] });
    const t3 = { tiers: ['T1', 'T3'] as RefineSettings['tiers'] };

    it('with T3 off the finding is not planned', async () => {
      const { material: _m, ...v1Tube } = tube;
      const { runner, store } = harness({ answers: [answer({ productKind: 'CANTILEVER_CHAIR', findings: [v1Tube] })] });
      expect(await runner.runOnce()).toEqual(['finalise']);
      expect(store.run.endReason).toBe('NOTHING_TO_FIX');
    });

    it('plans replace_tube with chrome; accepted only after the second look also says FIXED', async () => {
      const { runner, store, calls } = harness({ settings: t3, answers: [first(), fixed(), fixed(72)] });
      await runner.runOnce();
      expect(store.steps[2]!.plan).toMatchObject({ version: 'plan-v2', tier: 'T3', ops: [{ op: 'replace_tube', part: 'SLED_RUNNER', material: 'metal_chrome' }] });
      store.workerApplied(C1, ['o1']);
      expect(await runner.runOnce()).toEqual(['finalise']);
      expect(calls).toHaveLength(3);
      // Both looks list the step's operation and judge the same candidate.
      expect(calls[1]!.task).toContain('- o1: replace_tube for MELTED_SURFACE at SLED_RUNNER');
      expect(calls[2]!.task).toContain('- o1: replace_tube for MELTED_SURFACE at SLED_RUNNER');
      expect(store.steps.filter((s) => s.kind === 'INSPECT').map((s) => [s.inSha256, (s.result as { vote?: number }).vote])).toEqual([[C0, undefined], [C1, 1], [C1, 2]]);
      expect(store.steps[2]!.verdict).toBe('ACCEPTED');
      expect(store.run).toMatchObject({ acceptedSha256: C1, endReason: 'NOTHING_TO_FIX', finalSha: C1 });
    });

    it('the second look disagrees: the step is rejected and the run ends with the candidate before it', async () => {
      const { runner, store } = harness({ settings: t3, answers: [first(), fixed(), answer({ productKind: 'CANTILEVER_CHAIR', findings: [], previous: [{ op: 'o1', verdict: 'NOT_FIXED', material: 'CHROME' }] })] });
      await runner.runOnce();
      store.workerApplied(C1, ['o1']);
      await runner.runOnce();
      expect(store.steps[2]!).toMatchObject({ verdict: 'REJECTED', rejectCode: 'SECOND_VOTE_NOT_FIXED' });
      expect(store.run).toMatchObject({ acceptedSha256: C0, finalSha: C0 });
    });

    it('the first look rejects it: no second call', async () => {
      const { runner, store, calls } = harness({ settings: t3, answers: [first(), answer({ productKind: 'CANTILEVER_CHAIR', findings: [], previous: [{ op: 'o1', verdict: 'WORSE', material: 'CHROME' }] })] });
      await runner.runOnce();
      store.workerApplied(C1, ['o1']);
      await runner.runOnce();
      expect(calls).toHaveLength(2);
      expect(store.steps[2]!).toMatchObject({ verdict: 'REJECTED', rejectCode: 'NOT_FIXED' });
    });

    it('the deadline passes between the looks (read again before the second): never accepted on one vote (NO_SECOND_VOTE)', async () => {
      const { runner, store, calls } = harness({ settings: t3, answers: [first(), fixed(), fixed()] });
      await runner.runOnce();
      store.workerApplied(C1, ['o1']);
      store.deadlineNow = true;
      await runner.runOnce();
      expect(calls).toHaveLength(2);
      expect(store.steps[2]!).toMatchObject({ verdict: 'REJECTED', rejectCode: 'NO_SECOND_VOTE' });
      expect(store.run).toMatchObject({ endReason: 'DEADLINE', acceptedSha256: C0, finalSha: C0 });
    });

    it('a T3 step is planned only when both looks and the judgement\'s reserve fit under the scan\'s cap', async () => {
      // After the first look (0.12 USD): 0.12 + 2 x 0.36 + 0.12 = 0.96 USD; a 0.9 USD cap leaves no room for two looks.
      const { runner, store, calls } = harness({ settings: { ...t3, scanCapMicroUsd: 900_000n }, answers: [first()] });
      expect(await runner.runOnce()).toEqual(['finalise']);
      expect(calls).toHaveLength(1);
      expect(store.run.endReason).toBe('SCAN_CAP');
      const roomy = harness({ settings: { ...t3, scanCapMicroUsd: 1_000_000n }, answers: [first()] });
      expect(await roomy.runner.runOnce()).toEqual(['apply']);
    });

    it('the second look sees the frames reversed and the views in another order; its frame numbers are mapped back', async () => {
      const again = answer({ productKind: 'CANTILEVER_CHAIR', findings: [{ ...hole, material: 'UNKNOWN', regions: [{ view: 'back', x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 }], frames: [1], severity: 'minor' }],
        previous: [{ op: 'o1', verdict: 'FIXED', material: 'CHROME' }] });
      const { runner, store, calls } = harness({ settings: t3, answers: [first(), fixed(), again] });
      await runner.runOnce();
      store.workerApplied(C1, ['o1']);
      await runner.runOnce();
      expect(calls[2]!.images.slice(0, 3)).toEqual([...calls[1]!.images.slice(0, 3)].reverse());
      expect(calls[2]!.labels.filter((l) => l.startsWith('Current model')).map((l) => l.split(' ')[4])).toEqual(['bottom', 'right', 'top', 'left', 'back', 'front']);
      // Frame 1 of the reversed three is frame 3 of the first look's numbering.
      expect((store.steps.filter((s) => s.kind === 'INSPECT').at(-1)!.answer as { findings: { frames: number[] }[] }).findings[0]!.frames).toEqual([3]);
      expect(store.steps[2]!.verdict).toBe('ACCEPTED');
    });

    it('chrome stays only when both looks say the photos show chrome', async () => {
      const { runner, store } = harness({ settings: t3, answers: [first(), fixed(), fixed(72, 'PAINTED_METAL')] });
      await runner.runOnce();
      store.workerApplied(C1, ['o1']);
      await runner.runOnce();
      expect(store.steps[2]!).toMatchObject({ verdict: 'REJECTED', rejectCode: 'MATERIAL_NOT_CONFIRMED' });
    });

    it('with only T1 on, the call is slice 2a\'s (prompt and schema v1, no material)', async () => {
      const { runner, store, prompts } = harness({ answers: [answer()] });
      await runner.runOnce();
      expect(prompts[0]!.schema).not.toContain('"material"');
      expect(prompts[0]!.system).not.toContain('material');
      expect(store.steps[1]!.kind).toBe('INSPECT');
      const t3run = harness({ settings: t3, answers: [first()] });
      await t3run.runner.runOnce();
      expect(t3run.prompts[0]!.schema).toContain('"material"');
    });
  });

  it('a child that is no longer refining ends the run without a worker job', async () => {
    const store = new FakeStore();
    store.facts.childStatus = 'FAILED';
    const { runner, jobs } = harness({ store });
    expect(await runner.runOnce()).toEqual(['ended']);
    expect(store.run).toMatchObject({ status: 'DONE', endReason: 'NOT_REVIEWABLE' });
    expect(jobs).toEqual([]);
  });
});
