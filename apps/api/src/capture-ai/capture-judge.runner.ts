import {
  HttpException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException, type OnApplicationBootstrap, type OnModuleDestroy,
} from '@nestjs/common';
import { AiClient, type CaptureCeilingsCrossed } from '../ai/ai.client';
import { AI_TOKEN_CAPS, modelForFeature } from '../ai/ai.types';
import { CaptureEvidenceService, type EvidenceSet } from '../capture-evidence/capture-evidence.service';
import { AppConfigService } from '../config/app-config.service';
import { CaptureJudgeService, JUDGE_REVIEW_READER, type JudgeReviewReader } from './capture-judge.service';
import { judgeAnswerOf, type StoredJudgement } from './judge-answer';
import { pickJudgeImages, type JudgeImagePlan } from './judge-images';
import { JUDGE_SYSTEM, judgeScanFacts, judgeTask } from './judge-prompt';
import {
  JUDGE_CHILD_WAIT_MS, JUDGE_FAILURES, JUDGE_HOLD_RETRY_MS, JUDGE_ROWS_PER_RUN, JUDGE_TICK_MS, JUDGE_TRANSIENT_RETRY_MS,
  judgeCallTimeoutMs, judgeEvidence, judgeFailureOf, judgeInputsHash, judgeMessage, judgeRowChange, judgeTarget, judgeTransientPauseMs, sizeMm,
  type JudgeGate,
} from './judge-rules';
import { JUDGE_SCHEMA } from './judge-schema';
import { CaptureJudgeStore, type ClaimedJudgement } from './judge-store';
import { CaptureReviewGate } from './review-gate.service';

export type JudgeRowOutcome = 'done' | 'skipped' | 'failed' | 'delayed' | 'lost';

export interface JudgeRunResult {
  gate: JudgeGate;
  interrupted: number;
  enrolled: number;
  claimed: number;
  outcomes: JudgeRowOutcome[];
}

/** An input could not be read (a review render, an evidence frame): nothing was sent. Counted as an attempt. */
class JudgeInputError extends Error {}

/**
 * OC-08 08b-1, part 1 "The judge": no queue. A 15 s timer in the API (built like `CaptureEvidenceSweep`: off under
 * NODE_ENV=test, where tests call `runOnce`) that enrols PENDING rows of `capture_judgements` and claims them one at a time with
 * SKIP LOCKED. For each claimed row: re-check the asset, its lineage and its evidence; check the ceilings before anything is
 * read; read the renders, pick the frames (a pure function of the frame sizes and the renders' sizes) and read them last; hash
 * the inputs and renew the lease; call `capture-judge` under the lease subject `vendor:<id>:judge`; store under the row's lease
 * token. Failures follow the spec's table (`JUDGE_FAILURES`), including the runner's pauses, with the changes of the 08b-1
 * review: a vendor at its own ceiling waits for the next month alone (M1), and transient pauses double while an outage lasts (M2).
 *
 * Runs never overlap in this process; across processes the row lease and SKIP LOCKED keep two runners off the same row. On
 * shutdown it stops claiming and aborts a call in flight through its signal, so the client still writes the ledger row.
 */
@Injectable()
export class CaptureJudgeRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(CaptureJudgeRunner.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<JudgeRunResult> | null = null;
  private stopped = false;
  private readonly abort = new AbortController();
  /** No claims before this time (epoch ms): the failure table's pauses. Enrolment goes on (it costs nothing). */
  private pausedUntil = 0;
  /** Transient failures in a row, across rows and across pauses; two pause the runner, and so does each one after them. */
  private transientStreak = 0;
  /** Streak pauses since the last successful call; each one doubles the next (`judgeTransientPauseMs`). */
  private streakPauses = 0;

  constructor(
    private readonly store: CaptureJudgeStore,
    private readonly judgements: CaptureJudgeService,
    private readonly ai: AiClient,
    private readonly evidence: CaptureEvidenceService,
    @Inject(JUDGE_REVIEW_READER) private readonly reviews: JudgeReviewReader,
    private readonly config: AppConfigService,
    // OC-11 A: the score gate, told of each stored judgement. Required by Nest DI; optional only for TypeScript (the existing
    // hand-built runners in specs keep their six arguments and run without a gate).
    private readonly gate?: CaptureReviewGate,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest || !this.config.captureJudgeEnabled) return;
    const gate = this.judgements.gate();
    if (gate === 'TIMEOUT_TOO_SHORT') {
      // min(100 s, TTL - 5 s) under 60 s: an Opus judgement would time out and be billed at its worst case. Not started.
      this.log.error(`Capture judge not started: the call deadline would be ${judgeCallTimeoutMs(this.config.ai.leaseTtlSeconds)} ms (AI_LEASE_TTL_SECONDS too low; at least 65 s needed).`);
      return;
    }
    if (gate !== 'ON') this.log.warn(`Capture judge enabled but idle: ${gate}.`);
    this.timer = setInterval(() => void this.tick(), JUDGE_TICK_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.abort.abort();
    await this.running?.catch(() => undefined);
  }

  /** The runner's state for tests and the status page: paused until (epoch ms, 0 = not paused). */
  get pausedUntilMs(): number {
    return this.pausedUntil;
  }

  /** One run; a call while one runs joins it instead of starting a second. */
  runOnce(): Promise<JudgeRunResult> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async tick(): Promise<void> {
    try {
      await this.runOnce();
    } catch (error) {
      // Database errors only; the message names no key, prompt or answer.
      this.log.error(`Capture judge run failed: ${(error as Error)?.name ?? 'error'}`);
    }
  }

  private async run(): Promise<JudgeRunResult> {
    const gate = this.judgements.gate();
    const result: JudgeRunResult = { gate, interrupted: 0, enrolled: 0, claimed: 0, outcomes: [] };
    if (gate !== 'ON' || this.stopped) return result;
    result.interrupted = await this.store.failInterrupted();
    result.enrolled = await this.judgements.enrolAuto();
    for (let i = 0; i < JUDGE_ROWS_PER_RUN && !this.stopped && Date.now() >= this.pausedUntil; i++) {
      const row = await this.store.claim();
      if (!row) break;
      result.claimed++;
      result.outcomes.push(await this.judge(row));
    }
    return result;
  }

  /** Claim and run, steps 2 to 7 of the spec, for one claimed row. */
  private async judge(row: ClaimedJudgement): Promise<JudgeRowOutcome> {
    // 2. Re-check the asset, its lineage and its evidence set.
    const lineage = await this.store.lineage(row.assetId);
    if (!lineage) return (await this.store.skip(row, 'NOT_REVIEWABLE')) ? 'skipped' : 'lost';
    const target = judgeTarget(lineage, { reviewStorage: this.reviews.reviewStorageConfigured, childWaitOver: row.childWaitOver });
    if (target.kind === 'skip') return (await this.store.skip(row, target.reason)) ? 'skipped' : 'lost';
    if (target.kind === 'wait') {
      return (await this.store.release(row, { countAttempt: false, afterMs: JUDGE_CHILD_WAIT_MS, code: 'LINEAGE_PROCESSING' })) ? 'delayed' : 'lost';
    }
    const set = judgeEvidence(await this.evidence.forAsset(row.assetId), this.judgements.requiredConsentVersion, row.evidenceId);
    if (!set) return (await this.store.skip(row, 'EVIDENCE_GONE')) ? 'skipped' : 'lost';
    // m8: a condition that may pass (vendor not approved now, product deleted now, asset back in processing) holds the row
    // without counting the attempt; it ends at the latest when its evidence set is gone (EVIDENCE_GONE above).
    if (target.kind === 'hold') {
      return (await this.store.release(row, { countAttempt: false, afterMs: JUDGE_HOLD_RETRY_MS, code: target.reason })) ? 'delayed' : 'lost';
    }
    // OC-08d consent review: the set's recorded version alone is not enough. Its uploader must hold, now, a grant of a text
    // that can be granted here (version, locale and sha256 matching: `objectCaptureConsentVersion`), as the photo-model runner
    // asks of its authors. A set taken in under a grant that no longer counts (a draft whose wording changed at release) is
    // never sent: EVIDENCE_GONE, before any budget read, render read or frame read.
    if (!(await this.uploaderConsentHolds(set))) return (await this.store.skip(row, 'EVIDENCE_GONE')) ? 'skipped' : 'lost';
    const facts = lineage.asset;

    // M1: the ceilings, before anything is read or uploaded (the client's count would upload the photos). One vendor at its own
    // ceiling waits for the next month alone; the capture or app ceiling reached pauses the runner as the failure table says.
    const budget = await this.budgetGate(row, facts.vendorId!);
    if (budget) return budget;

    // 3. The images: which renders, and whether any frame is usable, from what the row's set records, before anything is read.
    const frameSizes = set.frames.map((frame, index) => ({ index, bytes: frame.bytes }));
    const renderSets = { before: target.renders.before !== null, after: target.renders.after !== null };
    const first = pickJudgeImages({ kind: target.judgeKind, frames: frameSizes, renders: renderSets });
    if (first.frames.length === 0) return (await this.store.fail(row, 'INPUTS_UNUSABLE')) ? 'failed' : 'lost';

    // 4. Read the renders first (m2, m6), size the frames to what they leave of the 12 MiB, then read the frames last: their
    // read is the evidence set's own live check, so it is the last thing before the call.
    let frames: Buffer[];
    let renders: { phase: 'before' | 'after'; view: (typeof first.renders)[number]['view']; data: Buffer; sha256: string }[];
    let plan: JudgeImagePlan;
    try {
      renders = [];
      for (const { phase, view } of first.renders) {
        const entry = target.renders[phase]?.find((candidate) => candidate.view === view);
        if (!entry) throw new JudgeInputError('render entry');
        const object = await this.reviews.getReviewObject(entry.objectKey, entry.sha256);
        if (object.width !== entry.width || object.height !== entry.height) throw new JudgeInputError('render size');
        renders.push({ phase, view, data: object.data, sha256: entry.sha256 });
      }
      plan = pickJudgeImages({ kind: target.judgeKind, frames: frameSizes, renders: renderSets, renderBytes: renders.map((render) => render.data.length) });
      if (plan.frames.length === 0) return (await this.store.fail(row, 'INPUTS_UNUSABLE')) ? 'failed' : 'lost';
      const all = await this.evidence.readFrames(set.id);
      if (all.length !== set.frames.length) throw new JudgeInputError('frame count');
      frames = plan.frames.map((index) => all[index]!);
    } catch (error) {
      // Expired or withdrawn while it was read: the set is gone. Evidence storage switched off for now: wait, nothing was spent.
      // A 503 while the storage is on is a failed object read (since 08d `readFrames` wraps it without the storage error): it
      // counts as unreadable, as before, so a frame object that is gone for good ends the row instead of retrying without end.
      if (error instanceof NotFoundException) return (await this.store.skip(row, 'EVIDENCE_GONE')) ? 'skipped' : 'lost';
      if (error instanceof ServiceUnavailableException && !this.evidence.enabled) {
        return (await this.store.release(row, { countAttempt: false, afterMs: JUDGE_TRANSIENT_RETRY_MS, code: 'EVIDENCE_UNAVAILABLE' })) ? 'delayed' : 'lost';
      }
      return this.apply(row, judgeRowChange('INPUTS_UNREADABLE', { action: 'retry' }, row.attempts));
    }

    // 5. The inputs' fingerprint, kept with the row before the call; it also renews the lease and fails when it lapsed (m1).
    const model = modelForFeature('capture-judge', this.config);
    // OC-07 07e: the back panel of a repair and the closed-side flag, from the asset's own metadata.
    const scan = judgeScanFacts(target.judgeKind, facts.repairMetadata);
    const inputsHash = judgeInputsHash({
      model, evidenceId: set.id, frameSha256: plan.frames.map((index) => set.frames[index]!.sha256), renderSha256: renders.map((render) => render.sha256),
      sizeMm: sizeMm(facts), name: facts.productName, categoryId: facts.categoryId, scan,
    });
    if (!(await this.store.setInputsHash(row, inputsHash))) {
      this.log.warn(`Capture judge: judgement ${row.id} was not sent, its lease lapsed while its images were read.`);
      return 'lost';
    }
    if (this.stopped) return (await this.store.release(row, { countAttempt: false, afterMs: JUDGE_TRANSIENT_RETRY_MS, code: 'SHUTDOWN' })) ? 'delayed' : 'lost';

    // 6. The call.
    const [widthMm, depthMm, heightMm] = sizeMm(facts);
    const task = judgeTask({ kind: target.judgeKind, name: facts.productName, category: facts.categoryName, widthMm, depthMm, heightMm, scan });
    let answer: StoredJudgement;
    let callId: string;
    let answeredBy: string;
    try {
      const result = await this.ai.generate<StoredJudgement>({
        feature: 'capture-judge',
        vendorId: facts.vendorId!,
        leaseScope: 'judge',
        operationId: `judge-${row.id}`,
        systemPrefix: JUDGE_SYSTEM,
        schema: JUDGE_SCHEMA as Record<string, unknown>,
        messages: [judgeMessage(target.judgeKind, frames, renders, task)],
        effort: 'medium',
        maxTokens: AI_TOKEN_CAPS['capture-judge'],
        timeoutMs: judgeCallTimeoutMs(this.config.ai.leaseTtlSeconds),
        // No usable score is an invalid answer: the client books it as `invalid_output` and throws AI_INVALID_OUTPUT.
        parse: (json) => judgeAnswerOf(json) ?? (undefined as unknown as StoredJudgement),
        signal: this.abort.signal,
      });
      answer = result.data;
      callId = result.callId;
      answeredBy = result.model;
    } catch (error) {
      return this.afterFailedCall(row, error, facts.vendorId!);
    }

    // 7. Store under the lease; a lost lease discards the answer (the ledger keeps the spend).
    this.transientStreak = 0;
    this.streakPauses = 0;
    let stored: boolean;
    try {
      stored = await this.store.finish(row, answer, answeredBy, callId);
    } catch (error) {
      // m4: the answer was paid for but could not be written. The row becomes FAILED/STORE_FAILED (which also drops the lease)
      // rather than lapsing back to the queue, where it would be billed again for a fault of the store, not of the scan.
      this.log.error(`Capture judge: the answer of judgement ${row.id} could not be stored: ${(error as Error)?.name ?? 'error'}`);
      try {
        return (await this.store.fail(row, 'STORE_FAILED')) ? 'failed' : 'lost';
      } catch {
        return 'lost';
      }
    }
    if (stored) {
      // OC-11 A: the score gate, after the answer is stored and outside its write, so a fault of the gate never costs the paid
      // answer (STORE_FAILED). It never throws; whatever goes wrong leaves the scan open.
      await this.gate?.afterJudgement({
        judgementId: row.id, trigger: row.trigger, assetId: row.assetId, rootAssetId: row.rootAssetId, evidenceId: row.evidenceId,
        vendorId: facts.vendorId!, productId: facts.productId, answer: { score: answer.score, flaws: answer.flaws },
      });
      return 'done';
    }
    this.log.warn(`Capture judge: the answer of judgement ${row.id} was discarded, its lease was lost.`);
    return 'lost';
  }

  /**
   * M1: which ceiling one worst-case judge call would cross now (`AiClient.captureCeilings`: this vendor's month and the capture
   * and app months, with the reserves in flight). Null when none: go on. A lookup that fails is handled like a call that
   * failed with that error, except that nothing was sent, so a transient one gives the attempt back.
   */
  private async uploaderConsentHolds(set: EvidenceSet): Promise<boolean> {
    if (!set.uploadedById) return false;
    try {
      await this.evidence.assertObjectCaptureConsent(set.uploadedById, 'SCAN_FRAMES');
      return true;
    } catch (error) {
      // 400 OBJECT_CAPTURE_CONSENT_REQUIRED / OUTDATED: no grant that counts. Anything else (the database) is passed on.
      if (error instanceof HttpException && error.getStatus() === 400) return false;
      throw error;
    }
  }

  private async budgetGate(row: ClaimedJudgement, vendorId: string): Promise<JudgeRowOutcome | null> {
    let crossed: CaptureCeilingsCrossed;
    try {
      crossed = await this.ai.captureCeilings('capture-judge', vendorId, AI_TOKEN_CAPS['capture-judge']);
    } catch (error) {
      const { code, failure } = judgeFailureOf(error);
      if (failure.action === 'fail') {
        if (failure.pauseMs) this.pause(failure.pauseMs, code);
        return (await this.store.fail(row, code)) ? 'failed' : 'lost';
      }
      const afterMs = failure.action === 'delay' ? failure.afterMs : JUDGE_TRANSIENT_RETRY_MS;
      if (failure.action === 'delay' && failure.pauseMs) this.pause(failure.pauseMs, code);
      return (await this.store.release(row, { countAttempt: false, afterMs, code })) ? 'delayed' : 'lost';
    }
    return this.budgetOutcome(row, crossed);
  }

  /** The row's fate when a ceiling is crossed (null when none is). */
  private async budgetOutcome(row: ClaimedJudgement, crossed: CaptureCeilingsCrossed): Promise<JudgeRowOutcome | null> {
    if (crossed.app || crossed.capture) {
      const failure = JUDGE_FAILURES.AI_BUDGET_EXCEEDED;
      this.pause(failure.pauseMs, 'AI_BUDGET_EXCEEDED');
      return (await this.store.release(row, { countAttempt: false, afterMs: failure.afterMs, code: 'AI_BUDGET_EXCEEDED' })) ? 'delayed' : 'lost';
    }
    if (crossed.vendor) return (await this.store.deferToNextMonth(row)) ? 'delayed' : 'lost';
    return null;
  }

  /** The failure table for a call that threw, with the transient streak (M2) and the vendor ceiling (M1). */
  private async afterFailedCall(row: ClaimedJudgement, error: unknown, vendorId: string): Promise<JudgeRowOutcome> {
    const { code, failure } = judgeFailureOf(error);
    if (code === 'AI_BUDGET_EXCEEDED') {
      // The look-ahead passed, but a ceiling refused the call (spend of other processes or features since): which one?
      const crossed = await this.ai.captureCeilings('capture-judge', vendorId, AI_TOKEN_CAPS['capture-judge']).catch(() => null);
      if (crossed && crossed.vendor && !crossed.app && !crossed.capture) return (await this.store.deferToNextMonth(row)) ? 'delayed' : 'lost';
    }
    if (failure.action === 'retry' && !this.stopped) {
      // M2: the streak survives pauses; each streak pause doubles (15 min up to 6 h) and only a successful call resets it. The
      // row whose failure starts a pause gets its attempt back, so an outage spends one probe per pause and fails no row.
      this.transientStreak++;
      if (this.transientStreak >= 2) {
        const pauseMs = judgeTransientPauseMs(this.streakPauses);
        this.streakPauses++;
        this.pause(pauseMs, code);
        return (await this.store.release(row, { countAttempt: false, afterMs: pauseMs, code })) ? 'delayed' : 'lost';
      }
    }
    if (failure.action !== 'retry' && failure.pauseMs) this.pause(failure.pauseMs, code);
    return this.apply(row, judgeRowChange(code, failure, row.attempts));
  }

  private async apply(row: ClaimedJudgement, change: ReturnType<typeof judgeRowChange>): Promise<JudgeRowOutcome> {
    if (change.kind === 'fail') return (await this.store.fail(row, change.code)) ? 'failed' : 'lost';
    return (await this.store.release(row, change)) ? 'delayed' : 'lost';
  }

  private pause(ms: number, code: string): void {
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms);
    this.log.warn(`Capture judge paused for ${Math.round(ms / 60_000)} min after ${code}.`);
  }
}
