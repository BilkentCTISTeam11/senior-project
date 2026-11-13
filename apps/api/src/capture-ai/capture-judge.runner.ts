import { Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { AiClient } from '../ai/ai.client';
import { AI_TOKEN_CAPS, modelForFeature } from '../ai/ai.types';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import { AppConfigService } from '../config/app-config.service';
import { CaptureJudgeService, JUDGE_REVIEW_READER, type JudgeReviewReader } from './capture-judge.service';
import { judgeAnswerOf, type StoredJudgement } from './judge-answer';
import { pickJudgeImages } from './judge-images';
import { JUDGE_SYSTEM, judgeTask } from './judge-prompt';
import {
  JUDGE_CHILD_WAIT_MS, JUDGE_ROWS_PER_RUN, JUDGE_TICK_MS, JUDGE_TRANSIENT_PAUSE_MS, JUDGE_TRANSIENT_RETRY_MS,
  judgeCallTimeoutMs, judgeEvidence, judgeFailureOf, judgeInputsHash, judgeMessage, judgeRowChange, judgeTarget, sizeMm, type JudgeGate,
} from './judge-rules';
import { JUDGE_SCHEMA } from './judge-schema';
import { CaptureJudgeStore, type ClaimedJudgement } from './judge-store';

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
 * SKIP LOCKED. For each claimed row: re-check the asset, its lineage and its evidence; pick the images (a pure function of the
 * frame sizes); read the frames and renders; hash the inputs; call `capture-judge` under the lease subject `vendor:<id>:judge`;
 * store under the row's lease token. Failures follow the spec's table (`JUDGE_FAILURES`), including the runner's pauses.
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
  /** Transient failures in a row, across rows; two pause the runner. */
  private transientStreak = 0;

  constructor(
    private readonly store: CaptureJudgeStore,
    private readonly judgements: CaptureJudgeService,
    private readonly ai: AiClient,
    private readonly evidence: CaptureEvidenceService,
    @Inject(JUDGE_REVIEW_READER) private readonly reviews: JudgeReviewReader,
    private readonly config: AppConfigService,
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
    const target = judgeTarget(lineage, { reviewStorage: this.reviews.reviewStorageConfigured, enrolledAt: row.createdAt, now: Date.now() });
    if (target.kind === 'skip') return (await this.store.skip(row, target.reason)) ? 'skipped' : 'lost';
    if (target.kind === 'wait') {
      return (await this.store.release(row, { countAttempt: false, afterMs: JUDGE_CHILD_WAIT_MS, code: 'LINEAGE_PROCESSING' })) ? 'delayed' : 'lost';
    }
    const set = judgeEvidence(await this.evidence.forAsset(row.assetId), this.judgements.requiredConsentVersion, row.evidenceId);
    if (!set) return (await this.store.skip(row, 'EVIDENCE_GONE')) ? 'skipped' : 'lost';

    // 3. The images, from the frame sizes the set records, before anything is read.
    const plan = pickJudgeImages({
      kind: target.judgeKind,
      frames: set.frames.map((frame, index) => ({ index, bytes: frame.bytes })),
      renders: { before: target.renders.before !== null, after: target.renders.after !== null },
    });
    if (plan.frames.length === 0) return (await this.store.fail(row, 'INPUTS_UNUSABLE')) ? 'failed' : 'lost';

    // 4. Read the frames and the renders.
    let frames: Buffer[];
    let renders: { phase: 'before' | 'after'; view: (typeof plan.renders)[number]['view']; data: Buffer; sha256: string }[];
    try {
      const all = await this.evidence.readFrames(set.id);
      if (all.length !== set.frames.length) throw new JudgeInputError('frame count');
      frames = plan.frames.map((index) => all[index]!);
      renders = [];
      for (const { phase, view } of plan.renders) {
        const entry = target.renders[phase]?.find((candidate) => candidate.view === view);
        if (!entry) throw new JudgeInputError('render entry');
        const object = await this.reviews.getReviewObject(entry.objectKey, entry.sha256);
        if (object.width !== entry.width || object.height !== entry.height) throw new JudgeInputError('render size');
        renders.push({ phase, view, data: object.data, sha256: entry.sha256 });
      }
    } catch (error) {
      // Expired or withdrawn while it was read: the set is gone. Evidence storage off for now: wait, nothing was spent.
      if (error instanceof NotFoundException) return (await this.store.skip(row, 'EVIDENCE_GONE')) ? 'skipped' : 'lost';
      if (error instanceof ServiceUnavailableException) {
        return (await this.store.release(row, { countAttempt: false, afterMs: JUDGE_TRANSIENT_RETRY_MS, code: 'EVIDENCE_UNAVAILABLE' })) ? 'delayed' : 'lost';
      }
      return this.apply(row, judgeRowChange('INPUTS_UNREADABLE', { action: 'retry' }, row.attempts));
    }

    // 5. The inputs' fingerprint, kept with the row before the call.
    const model = modelForFeature('capture-judge', this.config);
    const facts = lineage.asset;
    const inputsHash = judgeInputsHash({
      model, evidenceId: set.id, frameSha256: plan.frames.map((index) => set.frames[index]!.sha256), renderSha256: renders.map((render) => render.sha256),
      sizeMm: sizeMm(facts), name: facts.productName, categoryId: facts.categoryId,
    });
    if (!(await this.store.setInputsHash(row, inputsHash))) return 'lost';
    if (this.stopped) return (await this.store.release(row, { countAttempt: false, afterMs: JUDGE_TRANSIENT_RETRY_MS, code: 'SHUTDOWN' })) ? 'delayed' : 'lost';

    // 6. The call.
    const [widthMm, depthMm, heightMm] = sizeMm(facts);
    const task = judgeTask({ kind: target.judgeKind, name: facts.productName, category: facts.categoryName, widthMm, depthMm, heightMm });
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
      const { code, failure } = judgeFailureOf(error);
      if (failure.action === 'retry' && !this.stopped) {
        this.transientStreak++;
        if (this.transientStreak >= 2) {
          this.pause(JUDGE_TRANSIENT_PAUSE_MS, code);
          this.transientStreak = 0;
        }
      } else if (failure.action === 'fail') {
        this.transientStreak = 0;
      }
      if (failure.action !== 'retry' && failure.pauseMs) this.pause(failure.pauseMs, code);
      return this.apply(row, judgeRowChange(code, failure, row.attempts));
    }

    // 7. Store under the lease; a lost lease discards the answer (the ledger keeps the spend).
    this.transientStreak = 0;
    if (await this.store.finish(row, answer, answeredBy, callId)) return 'done';
    this.log.warn(`Capture judge: the answer of judgement ${row.id} was discarded, its lease was lost.`);
    return 'lost';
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
