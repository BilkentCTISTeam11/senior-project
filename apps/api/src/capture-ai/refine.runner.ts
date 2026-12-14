import { InjectQueue } from '@nestjs/bullmq';
import { HttpException, Inject, Injectable, Logger, NotFoundException, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { REFINE_JOB_OPTIONS, PHOTO_MODEL_QUEUE, refineJobId, type RefineJob } from '@keyif/jobs/photo-model';
import type { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { AiClient } from '../ai/ai.client';
import { AiError } from '../ai/ai.errors';
import { AiUsageService } from '../ai/ai-usage.service';
import { AI_CAPTURE_IMAGE_DATA_CHARS, AI_TOKEN_CAPS, modelForFeature, type AiImageBlock, type AiInputMessage } from '../ai/ai.types';
import { CaptureEvidenceService, type EvidenceSet } from '../capture-evidence/capture-evidence.service';
import { AppConfigService } from '../config/app-config.service';
import { isRefineRenderKey, reviewManifestEntries, REVIEW_VIEWS } from '../storage/review-keys';
import { CaptureJudgeService, JUDGE_REVIEW_READER, type JudgeReviewReader } from './capture-judge.service';
import { judgeCallTimeoutMs, judgeEvidence, judgeFailureOf, judgeGate, sizeMm } from './judge-rules';
import {
  finalShaOf, judgeReserveMicroUsd, judgeWorstCaseMicroUsd, needsTwoVotes, pendingSecondVote, REFINE_PLAN_VERSION, refineCap, refinePlan, refineWorstCaseMicroUsd,
  planningOf, replacedParts, runModeOf, stepVerdict, t3StepAffordable, triedKeys,
  type RefineEndReason, type RefinePlan,
  type RefineSettings,
} from './refine-plan';
import { REFINE_PROMPT_VERSION, REFINE_PROMPT_VERSION_T1, REFINE_SHEET_LABEL, REFINE_SYSTEM, REFINE_SYSTEM_T1, refineFrameLabel, refineRenderLabel, refineTask } from './refine-prompt';
import { REFINE_SCHEMA, REFINE_SCHEMA_T1, REFINE_SCHEMA_VERSION, REFINE_SCHEMA_VERSION_T1, refineAnswerOf, type RefineAnswer } from './refine-schema';
import { CaptureRefineStore, type ClaimedRefineRun, type RefineFacts, type RefineStep } from './refine-store';

/** The worker jobs of a run, behind a seam (tests put a fake in). */
export const REFINE_JOBS = Symbol('REFINE_JOBS');
export interface RefineJobs { enqueue(job: RefineJob): Promise<void> }

@Injectable()
export class RefineJobQueue implements RefineJobs {
  constructor(@InjectQueue(PHOTO_MODEL_QUEUE) private readonly queue: Queue) {}
  async enqueue(job: RefineJob): Promise<void> {
    await this.queue.add(job.type, job, { ...REFINE_JOB_OPTIONS, jobId: refineJobId(job) });
  }
}

export const REFINE_TICK_MS = 15_000;
export const REFINE_RUNS_PER_TICK = 5;
/** The evidence wait's and a failed call's retry: one minute. */
export const REFINE_RETRY_MS = 60_000;
/** Frames in one INSPECT at most (R5.1: the kept frames, numbered 1 to 10). */
export const REFINE_MAX_FRAMES = 10;
/** A failed call is tried once more (the judge's `JUDGE_MAX_ATTEMPTS`), then the run is finalised (R6.4). */
export const REFINE_MAX_CALL_FAILURES = 2;

export type RefineOutcome = 'apply' | 'finalise' | 'delayed' | 'ended' | 'lost';

/** Thrown when a candidate's views or the uploaded scan's sheet cannot be read: the step is not inspected. */
class RefineInputError extends Error {}

/** The plan of an APPLY step as stored (the runner wrote it); null when it does not read as one. */
const planOf = (value: unknown): RefinePlan | null =>
  (value && typeof value === 'object' && Array.isArray((value as RefinePlan).ops) ? value as RefinePlan : null);
const appliedIds = (result: unknown): Set<string> =>
  new Set(((result as { operations?: { id?: string; status?: string }[] } | null)?.operations ?? []).filter((o) => o.status === 'APPLIED').map((o) => String(o.id)));

/**
 * OC-11 slice 2a (R6, R7): the refinement layer's runner in the API. A 15 s timer (off under NODE_ENV=test, where tests call
 * `runOnce`) that takes runs in the API's turn one at a time (lease, SKIP LOCKED) and moves each by one hop:
 *
 *  - the worker's last APPLY made no candidate: the step is rejected; then PLAN from the last INSPECT of the accepted candidate;
 *  - a candidate not inspected yet (c0 from PREPARE, or an APPLY's output): the gates (admin decided, deadline, mode, consent,
 *    evidence, caps), then INSPECT (one call: judge and locate, closed answer), which also decides the APPLY it judged (R6.3);
 *  - PLAN (pure): operations for the next APPLY (enqueued: `refine-apply`), or the end (`refine-finalise`, with the reason).
 *
 * Every failure ends the run with what it has; nothing blocks (R6.4). The run never decides the vendor's model itself: the
 * worker's FINALISE makes the child, and the existing judge and score gate then judge that final model (R7.4).
 */
@Injectable()
export class CaptureRefineRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(CaptureRefineRunner.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<RefineOutcome[]> | null = null;
  private stopped = false;
  private readonly abort = new AbortController();

  constructor(
    private readonly store: CaptureRefineStore,
    private readonly judgements: CaptureJudgeService,
    private readonly ai: AiClient,
    private readonly usage: AiUsageService,
    private readonly evidence: CaptureEvidenceService,
    @Inject(JUDGE_REVIEW_READER) private readonly reviews: JudgeReviewReader,
    private readonly config: AppConfigService,
    @Inject(REFINE_JOBS) private readonly jobs: RefineJobs,
  ) {}

  get settings(): RefineSettings {
    return this.config.captureRefine;
  }

  onApplicationBootstrap(): void {
    // Runs exist only where the worker made them; the runner finishes them whatever the mode says, so it always ticks.
    if (this.config.isTest) return;
    this.timer = setInterval(() => void this.tick(), REFINE_TICK_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.abort.abort();
    await this.running?.catch(() => undefined);
  }

  runOnce(): Promise<RefineOutcome[]> {
    this.running ??= this.run().finally(() => { this.running = null; });
    return this.running;
  }

  private async tick(): Promise<void> {
    try { await this.runOnce(); }
    catch (error) { this.log.error(`Refine run failed: ${(error as Error)?.name ?? 'error'}`); }
  }

  private async run(): Promise<RefineOutcome[]> {
    const outcomes: RefineOutcome[] = [];
    // Each on its own (`enqueue` catches): one Redis error does not drop the rest of the batch.
    for (const job of await this.store.lostWorkerJobs()) await this.enqueue(job);
    for (let i = 0; i < REFINE_RUNS_PER_TICK && !this.stopped; i++) {
      const run = await this.store.claim(this.settings.evidenceWaitMinutes);
      if (!run) break;
      outcomes.push(await this.process(run));
    }
    return outcomes;
  }

  /** One hop of one claimed run. */
  async process(run: ClaimedRefineRun): Promise<RefineOutcome> {
    const settings = this.settings;
    const facts = await this.store.facts(run);
    if (!facts || facts.childStatus !== 'CONVERTING') return (await this.store.endWithoutChild(run, 'NOT_REVIEWABLE')) ? 'ended' : 'lost';
    if (run.mode === null) {
      await this.store.setMode(run, runModeOf(settings.mode));
      run = { ...run, mode: runModeOf(settings.mode) };
    }
    const mode = run.mode!;
    const steps = await this.store.steps(run.id);
    const last = steps.at(-1);
    if (!last) return this.finish(run, 'WORKER_FAILED');
    if (facts.lineageApproved || (facts.rootReviewed && facts.rootStatus === 'REJECTED')) return this.finish(run, 'ADMIN_DECIDED');

    // The worker's APPLY made no candidate: rejected without a call, then plan again from the accepted candidate's INSPECT.
    if (last.kind === 'APPLY' && last.outSha256 === null) {
      if (!(await this.store.rejectUnapplied(run, last.n, last.rejectCode ?? run.workerFailureCode ?? 'NOTHING_APPLIED'))) return 'lost';
      return this.plan(run, await this.store.steps(run.id));
    }
    // Slice 3 (R6.3): a T3 step one INSPECT accepted waits for its second vote on the same candidate.
    const pending = pendingSecondVote(steps);
    if (last.kind === 'INSPECT' && !pending) return this.plan(run, steps);
    // The second look comes in the same hop as the first: the deadline is read again from the database before it.
    if (pending) run = { ...run, deadlinePassed: await this.store.deadlinePassed(run.id) };
    // A candidate to inspect: c0 (PREPARE), an APPLY's output, or a T3 APPLY's output for its second vote.
    const target = pending ?? last;
    const candidate = target.outSha256!;
    const reason = this.gates(run, facts, mode);
    if (reason === 'WAIT') return (await this.store.release(run, REFINE_RETRY_MS)) ? 'delayed' : 'lost';
    if (reason) return this.finish(run, reason);
    return this.inspect(run, steps, facts, candidate, target, pending ? 2 : 1);
  }

  /** What stops a call now (the end reason), `WAIT` for the evidence that has not arrived, or null. */
  private gates(run: ClaimedRefineRun, facts: RefineFacts, mode: NonNullable<ClaimedRefineRun['mode']>): RefineEndReason | 'WAIT' | null {
    if (run.deadlinePassed) return 'DEADLINE';
    if (mode === 'OFF') return 'AI_OFF';
    if (facts.productDeleted || facts.vendorStatus !== 'APPROVED' || !facts.vendorId) return 'NOT_REVIEWABLE';
    const gate = judgeGate({
      enabled: true, captureBudgetMicroUsd: this.config.aiCapture.monthlyBudgetMicroUsd, vendorBudgetMicroUsd: this.config.aiCapture.vendorMonthlyBudgetMicroUsd,
      leaseTtlSeconds: this.config.ai.leaseTtlSeconds, reviewStorage: this.reviews.reviewStorageConfigured, evidenceStorage: this.evidence.enabled,
    });
    if (gate === 'BUDGET_ZERO') return 'BUDGET_CEILING';
    if (gate !== 'ON') return 'AI_OFF';
    return null;
  }

  /**
   * One INSPECT of `candidate`, the output of `last` (PREPARE's c0 or an APPLY). `vote` 2: the second look at a T3 step that
   * the first look accepted (R6.3, two of two); the same call, made again without the first answer.
   */
  private async inspect(run: ClaimedRefineRun, steps: RefineStep[], facts: RefineFacts, candidate: string, last: RefineStep, vote: 1 | 2 = 1): Promise<RefineOutcome> {
    const settings = this.settings;
    const vendorId = facts.vendorId!;
    // Slice 3 review: with only T1 on, the call is slice 2a's exactly (prompt and schema v1).
    const t1Only = !settings.tiers.includes('T3');
    // Evidence and consent (R7.5): the newest live set at the required version, its uploader's grant now.
    const set = judgeEvidence(await this.evidence.forAsset(run.rootAssetId), this.judgements.requiredConsentVersion);
    if (!set) {
      // The evidence wait is measured by the database against now() (the claim's `evidenceWaitOver`), as the deadline.
      return run.evidenceWaitOver ? this.finish(run, 'EVIDENCE_MISSING') : ((await this.store.release(run, REFINE_RETRY_MS)) ? 'delayed' : 'lost');
    }
    if (!(await this.uploaderConsentHolds(set))) return this.finish(run, 'CONSENT_MISSING');
    // The caps (rule 33 a), before anything is read. A run counts toward the vendor's daily number from its first try of a
    // call (`calledBefore`, also when that call failed). The month's ledger unreadable: no call (as at the cap).
    const model = modelForFeature('capture-refine', this.config);
    const worstCase = refineWorstCaseMicroUsd(model);
    const calledBefore = run.calledBefore || steps.some((s) => s.kind === 'INSPECT');
    let monthSpent: bigint;
    try { monthSpent = await this.usage.monthlySpendMicroUsd({ features: ['capture-refine'] }); }
    catch {
      this.log.warn(`Refine run ${run.id}: the month's ledger could not be read; no call (as at the cap).`);
      return this.finish(run, 'SCAN_CAP');
    }
    const cap = refineCap({
      settings, worstCase, spent: run.spentMicroUsd, monthSpent,
      captureCeiling: this.config.aiCapture.monthlyBudgetMicroUsd,
      vendorRunsToday: calledBefore ? 0 : await this.store.vendorRunsToday(vendorId, run.id), calledBefore,
      reserve: judgeReserveMicroUsd(steps, judgeWorstCaseMicroUsd(modelForFeature('capture-judge', this.config))),
    });
    if (cap) return this.finish(run, cap);
    // P0 merge review B3: the look-ahead reads the shared ledger (Redis) and the month's spend; when either is down the run is
    // released for a minute, uncounted, rather than failing the tick (nothing was read, uploaded or sent).
    let crossed: Awaited<ReturnType<AiClient['captureCeilings']>>;
    try {
      crossed = await this.ai.captureCeilings('capture-refine', vendorId, AI_TOKEN_CAPS['capture-refine']);
    } catch (error) {
      this.log.warn(`Refine run ${run.id}: the budget look-ahead failed (${error instanceof AiError ? error.code : 'error'}); tried again later.`);
      return (await this.store.release(run, REFINE_RETRY_MS)) ? 'delayed' : 'lost';
    }
    if (crossed.app || crossed.capture || crossed.vendor) return this.finish(run, 'BUDGET_CEILING');

    // The images: the candidate's six views, the uploaded scan's sheet, then the frames (their read is the set's live check).
    const appliedStep = last.kind === 'APPLY' ? last : null;
    const appliedOps = appliedStep ? (planOf(appliedStep.plan)?.ops ?? []).filter((o) => appliedIds(appliedStep.result).has(o.id)) : [];
    let message: AiInputMessage;
    let frameCount: number;
    try {
      const views = await this.candidateViews(last);
      const sheet = await this.rootSheet(run, facts);
      const all = await this.evidence.readFrames(set.id);
      const frames = all.slice(0, REFINE_MAX_FRAMES);
      const room = AI_CAPTURE_IMAGE_DATA_CHARS - [...views.map((v) => v.data), sheet].reduce((sum, b) => sum + Math.ceil(b.length / 3) * 4, 0);
      while (frames.length > 1 && frames.reduce((sum, b) => sum + Math.ceil(b.length / 3) * 4, 0) > room) frames.pop();
      frameCount = frames.length;
      const [widthMm, depthMm, heightMm] = sizeMm(facts);
      // The second look (two of two) sees the same evidence differently: the frames in the reverse order and the six views in
      // another order, so it is not a replay of the first look's reading (the answer's frame numbers are mapped back).
      const shownFrames = vote === 2 ? [...frames].reverse() : frames;
      const shownViews = vote === 2 ? SECOND_LOOK_VIEWS.map((v) => views.find((x) => x.view === v)!).filter(Boolean) : views;
      message = refineMessage(shownFrames, shownViews, sheet, refineTask({ category: facts.categoryName, widthMm, depthMm, heightMm, frames: frames.length,
        ops: appliedOps.map((o) => ({ id: o.id, code: o.code, part: o.part, op: o.op })) }));
    } catch (error) {
      if (error instanceof NotFoundException) return this.finish(run, 'EVIDENCE_MISSING');
      this.log.warn(`Refine run ${run.id}: inputs unreadable (${(error as Error)?.name ?? 'error'}); finalised with what it has.`);
      return this.finish(run, 'CALL_FAILED');
    }
    if (!(await this.store.renew(run))) return 'lost';
    if (this.stopped) return (await this.store.release(run, REFINE_RETRY_MS)) ? 'delayed' : 'lost';

    const stepId = randomUUID();
    const operationId = `refine-${stepId}`;
    let answer: RefineAnswer;
    let answeredBy: string;
    try {
      const result = await this.ai.generate<RefineAnswer>({
        feature: 'capture-refine', vendorId, leaseScope: 'refine', operationId, systemPrefix: t1Only ? REFINE_SYSTEM_T1 : REFINE_SYSTEM,
        schema: (t1Only ? REFINE_SCHEMA_T1 : REFINE_SCHEMA) as Record<string, unknown>,
        messages: [message], effort: 'medium', maxTokens: AI_TOKEN_CAPS['capture-refine'], timeoutMs: judgeCallTimeoutMs(this.config.ai.leaseTtlSeconds),
        parse: (json) => refineAnswerOf(json, { frameCount, ops: appliedOps.map((o) => o.id), t1Only }) ?? (undefined as unknown as RefineAnswer),
        signal: this.abort.signal,
      });
      answer = vote === 2 ? withFramesReversed(result.data, frameCount) : result.data;
      answeredBy = result.model;
    } catch (error) {
      // The judge's failure table (`judgeFailureOf`): `delay` (busy, rate limited) is tried again without counting; `retry`
      // (timeout, 5xx, broken stream) counts, and the second ends the run; `fail` (refusal, truncation, invalid output,
      // configuration) ends it at once. A budget refusal ends it with BUDGET_CEILING. A failed call's ledger row (the worst
      // case when it may have been billed) is added to the run's spend; a ledger that cannot be read puts the run at its cap.
      const spentMicroUsd = this.spentAfter(run, await this.costOf(operationId));
      const { code, failure } = judgeFailureOf(error);
      if (code === 'AI_BUDGET_EXCEEDED') return this.finish({ ...run, spentMicroUsd }, 'BUDGET_CEILING');
      if (failure.action === 'delay' && !this.stopped) {
        return (await this.store.release(run, Math.min(failure.afterMs, REFINE_RETRY_MS * 5), { spentMicroUsd })) ? 'delayed' : 'lost';
      }
      const failures = run.callFailures + 1;
      this.log.warn(`Refine run ${run.id}: INSPECT failed (${code}), failure ${failures} of ${REFINE_MAX_CALL_FAILURES}.`);
      if (failure.action === 'fail' || failures >= REFINE_MAX_CALL_FAILURES || this.stopped) return this.finish({ ...run, spentMicroUsd }, 'CALL_FAILED');
      return (await this.store.release(run, REFINE_RETRY_MS, { callFailures: failures, spentMicroUsd })) ? 'delayed' : 'lost';
    }
    const cost = await this.costOf(operationId);
    const spentMicroUsd = this.spentAfter(run, cost);

    // R6.3: the APPLY this INSPECT judged is accepted or rejected now.
    let verdict: { n: number; accepted: boolean; code: string | null; outSha256: string | null } | null = null;
    let firstVote = false;
    if (appliedStep) {
      const previous = [...steps].reverse().find((s) => s.kind === 'INSPECT' && s.inSha256 === appliedStep.inSha256);
      const previousScore = (previous?.answer as RefineAnswer | undefined)?.score ?? 0;
      const decided = stepVerdict({ appliedOps, answer, previousScore, madeCandidate: candidate !== null });
      // Slice 3: a T3 step this first look accepts waits for its second vote (the APPLY stays undecided).
      if (decided.accepted && vote === 1 && needsTwoVotes(appliedStep.plan)) firstVote = true;
      else if (decided.accepted && vote === 2 && !chromeConfirmed(appliedOps, steps.at(-1)?.answer as RefineAnswer | undefined, answer)) {
        // A tube given chrome stays only when both looks say its photos show chrome (rule 33 b).
        verdict = { n: appliedStep.n, accepted: false, code: 'MATERIAL_NOT_CONFIRMED', outSha256: candidate };
      } else verdict = { n: appliedStep.n, accepted: decided.accepted, code: decided.accepted ? null : `${vote === 2 ? 'SECOND_VOTE_' : ''}${decided.code}`, outSha256: candidate };
    }
    const n = run.step + 1;
    const stored = await this.store.recordInspect(run, { id: stepId, n, inSha256: candidate, answer, model: answeredBy, costMicroUsd: cost, spentMicroUsd,
      evidenceId: set.id, versions: { prompt: t1Only ? REFINE_PROMPT_VERSION_T1 : REFINE_PROMPT_VERSION, schema: t1Only ? REFINE_SCHEMA_VERSION_T1 : REFINE_SCHEMA_VERSION, plan: REFINE_PLAN_VERSION },
      ...(appliedStep && (firstVote || vote === 2) ? { vote: { vote, confirms: appliedStep.n } } : {}) }, verdict);
    if (!stored) return 'lost';
    const accepted = verdict?.accepted === true;
    const next: ClaimedRefineRun = { ...run, step: n, spentMicroUsd, callFailures: 0, calledBefore: true,
      acceptedSha256: accepted ? candidate : run.acceptedSha256, stepsApplied: run.stepsApplied + (accepted ? 1 : 0) };
    // The second vote comes in the same hop, through every gate and cap again (a cap or a failure there rejects the step).
    if (firstVote) return this.process(next);
    return this.plan(next, await this.store.steps(run.id));
  }

  /** PLAN (pure `refinePlan`) from the INSPECT of the accepted candidate, then APPLY or the end. */
  private async plan(run: ClaimedRefineRun, steps: RefineStep[]): Promise<RefineOutcome> {
    const settings = this.settings;
    if (run.deadlinePassed) return this.finish(run, 'DEADLINE');
    const source = [...steps].reverse().find((s) => s.kind === 'INSPECT' && s.inSha256 === run.acceptedSha256);
    // The accepted candidate was never inspected (a rejected step after a lost INSPECT): nothing safe to plan from.
    if (!source) return this.finish(run, 'NOTHING_TO_FIX');
    if (run.applySteps >= settings.maxSteps) return this.finish(run, 'MAX_STEPS');
    const tried = triedKeys(steps);
    const prepare = steps.find((s) => s.kind === 'PREPARE')?.result as { closedSide?: string | null } | undefined;
    const { plan, refused } = refinePlan(source.answer as RefineAnswer, { tiers: settings.tiers, tried, closedSide: prepare?.closedSide ?? null, replaced: replacedParts(steps) });
    // E: what this look's findings became, kept on the look (FINALISE tells "found, none fixable" from "nothing found" by it).
    if (!(await this.store.recordPlanning(run, source.n, planningOf(plan, refused)))) return 'lost';
    if (!plan) return this.finish(run, 'NOTHING_TO_FIX');
    if (plan.tier === 'T3') {
      // Both looks of a T3 step and the judgement's reserve must fit under the scan's cap before it is planned.
      const worstCase = refineWorstCaseMicroUsd(modelForFeature('capture-refine', this.config));
      const reserve = judgeReserveMicroUsd(steps, judgeWorstCaseMicroUsd(modelForFeature('capture-judge', this.config)));
      if (!t3StepAffordable({ spent: run.spentMicroUsd, worstCase, reserve, scanCapMicroUsd: settings.scanCapMicroUsd })) return this.finish(run, 'SCAN_CAP');
    }
    const nonce = randomUUID();
    if (!(await this.store.startApply(run, run.step + 1, plan, nonce))) return 'lost';
    await this.enqueue({ type: 'refine-apply', runId: run.id, nonce });
    return 'apply';
  }

  /**
   * The end (R6.4): FINALISE with the newest accepted candidate (ENFORCED) or c0 (WATCH, OFF). An admin who decided the lineage
   * meanwhile ends it with the uploaded scan itself (the child is then REJECTED `REFINE_ADMIN_DECIDED`, never a new version
   * in review).
   */
  private async finish(run: ClaimedRefineRun, reason: RefineEndReason): Promise<RefineOutcome> {
    const mode = run.mode ?? runModeOf(this.settings.mode);
    const nonce = randomUUID();
    const finalSha = reason === 'ADMIN_DECIDED' ? run.rootSha256 : finalShaOf(mode, run);
    // Slice 3: a T3 step still waiting for its second vote is never accepted on one vote; it is rejected with its own code
    // (the accepted candidate is still the one before it).
    const pending = pendingSecondVote(await this.store.steps(run.id));
    if (pending && !(await this.store.rejectUnapplied(run, pending.n, 'NO_SECOND_VOTE'))) return 'lost';
    if (!(await this.store.startFinalise(run, reason, finalSha, nonce))) return 'lost';
    await this.enqueue({ type: 'refine-finalise', runId: run.id, nonce });
    return 'finalise';
  }

  /**
   * A failed enqueue is not lost and costs no try: the run waits as WORKER with no enqueue time, and `lostWorkerJobs` (or the
   * worker's sweep) enqueues the same job (same nonce) again after a short grace. The enqueue time is written only once the
   * job is in the queue.
   */
  private async enqueue(job: RefineJob): Promise<void> {
    try {
      await this.jobs.enqueue(job);
    } catch (error) {
      this.log.warn(`Refine run ${job.runId}: ${job.type} not enqueued (${(error as Error)?.name ?? 'error'}); retried later.`);
      return;
    }
    try { await this.store.markEnqueued(job.runId, job.nonce); }
    catch { this.log.warn(`Refine run ${job.runId}: enqueue time not written; the job is enqueued again with its nonce.`); }
  }

  /** The call's ledger cost, or null when the ledger cannot be read. */
  private async costOf(operationId: string): Promise<bigint | null> {
    try { return (await this.usage.operationUsage(operationId)).costMicroUsd; }
    catch { return null; }
  }

  /** The run's spend after a call: its cost added, or (cost unknown) at least the scan's cap, so no further call is made. */
  private spentAfter(run: ClaimedRefineRun, cost: bigint | null): bigint {
    if (cost !== null) return run.spentMicroUsd + cost;
    const cap = this.settings.scanCapMicroUsd;
    return run.spentMicroUsd > cap ? run.spentMicroUsd : cap;
  }

  private async uploaderConsentHolds(set: EvidenceSet): Promise<boolean> {
    if (!set.uploadedById) return false;
    try {
      await this.evidence.assertObjectCaptureConsent(set.uploadedById, 'SCAN_FRAMES');
      return true;
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 400) return false;
      throw error;
    }
  }

  /** The six 512 px views of the step's output, from its manifest, each checked against its key's sha256. */
  private async candidateViews(step: RefineStep): Promise<{ view: string; data: Buffer }[]> {
    const manifest = step.renders as { entries?: { view?: string; objectKey?: string; sha256?: string; width?: number }[] } | null;
    const entries = manifest?.entries ?? [];
    const views: { view: string; data: Buffer }[] = [];
    for (const view of REVIEW_VIEWS) {
      const entry = entries.find((e) => e.view === view);
      if (!entry || !isRefineRenderKey(entry.objectKey) || typeof entry.sha256 !== 'string') throw new RefineInputError('candidate view');
      const object = await this.reviews.getReviewObject(entry.objectKey, entry.sha256);
      if (object.width !== 512 || object.height !== 512) throw new RefineInputError('candidate view size');
      views.push({ view, data: object.data });
    }
    return views;
  }

  /** The uploaded scan's six 256 px review views (the checkpoint's `before`, copied to the child) on one 768 x 512 sheet. */
  private async rootSheet(run: ClaimedRefineRun, facts: RefineFacts): Promise<Buffer> {
    const entries = reviewManifestEntries({ id: run.childAssetId, repairSourceAssetId: run.rootAssetId, repairMetadata: facts.childMetadata }, 'before');
    if (!entries) throw new RefineInputError('root views');
    const tiles = [];
    for (const [i, entry] of entries.entries()) {
      const object = await this.reviews.getReviewObject(entry.objectKey, entry.sha256);
      tiles.push({ input: object.data, left: (i % 3) * 256, top: Math.floor(i / 3) * 256 });
    }
    return sharp({ create: { width: 768, height: 512, channels: 3, background: { r: 46, g: 46, b: 46 } } }).composite(tiles).png().toBuffer();
  }
}

/** The second look's order of the six views (the first look's is REVIEW_VIEWS: front, back, left, right, top, bottom). */
export const SECOND_LOOK_VIEWS = ['bottom', 'right', 'top', 'left', 'back', 'front'] as const;

/** The second look saw the frames in reverse: its cited frame numbers are mapped back to the first look's numbering. */
export function withFramesReversed(answer: RefineAnswer, frameCount: number): RefineAnswer {
  return { ...answer, findings: answer.findings.map((f) => ({ ...f, frames: f.frames.map((n) => frameCount + 1 - n) })) };
}

/** Every replaced tube given chrome is called chrome by both looks' verdicts (rule 33 b: chrome only when the photos show it). */
export function chromeConfirmed(ops: readonly { id: string; op: string; material?: string }[], first: RefineAnswer | undefined, second: RefineAnswer): boolean {
  return ops.filter((o) => o.op === 'replace_tube' && o.material === 'metal_chrome').every((o) =>
    [first, second].every((look) => look?.previous.find((p) => p.op === o.id)?.material === 'CHROME'));
}

/** The one user message: frames (the last one a cache breakpoint), the candidate's views, the uploaded scan's sheet, the task. */
export function refineMessage(frames: readonly Buffer[], views: readonly { view: string; data: Buffer }[], sheet: Buffer, task: string): AiInputMessage {
  const content: ({ type: 'text'; text: string } | AiImageBlock)[] = [];
  frames.forEach((frame, i) => content.push(
    { type: 'text', text: refineFrameLabel(i + 1, frames.length) },
    { type: 'image', mediaType: 'image/jpeg', data: frame.toString('base64'), ...(i === frames.length - 1 ? { cache: true as const } : {}) },
  ));
  for (const view of views) content.push({ type: 'text', text: refineRenderLabel(view.view) }, { type: 'image', mediaType: 'image/png', data: view.data.toString('base64') });
  content.push({ type: 'text', text: REFINE_SHEET_LABEL }, { type: 'image', mediaType: 'image/png', data: sheet.toString('base64') });
  content.push({ type: 'text', text: task });
  return { role: 'user', content };
}
