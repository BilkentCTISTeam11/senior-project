/**
 * OC-10a part 7: one run in memory, with the methods of `PhotoModelRunStore` the runner calls, for the runner's unit spec.
 * It follows the store's rules (the lease guard, `mayStep`, the bound on a round's calls, what a wait and an end clear)
 * closely enough to drive the runner; the statements themselves are proven on a database
 * (`test/photo-model-runs.db-check.ts`), and the runner on the real store in `test/photo-model-runner.db-check.ts`.
 */
import { randomUUID } from 'node:crypto';
import { parseQuestions, type CorrectionPoint, type QuestionInput } from '../correction';
import {
  mayRetryUnderCap, mayStep, PHOTO_MODEL_ROUND_TASKS, PHOTO_MODEL_TASK_MAX_STARTS, PHOTO_MODEL_WORKER_MAX_TRIES, workerFailureEndsVersion,
  type PhotoModelCaps, type PhotoModelLayer, type PhotoModelRoundKind, type PhotoModelRoundOrigin, type PhotoModelRunStatus, type PhotoModelStep,
} from '../run-state';
import type { CorrectionRow, QuestionRow } from '../round-store';
import type { ClaimedRun, NewVersion, PhotoModelRunStore, PhotoModelVersionFull, PhotoModelVersionRow } from '../run-store';
import { PHOTO_MODEL_VIEWS, photoModelRenderKey, type PhotoModelRender } from '../storage-keys';

interface MemoryVersion {
  id: string; n: number; roundId: string; status: 'RENDERING' | 'READY' | 'FAILED'; failureCode: string | null; input: NewVersion; questions: QuestionInput[];
  renders?: PhotoModelRender[] | null;
  parentVersionId?: string | null;
  origin?: PhotoModelRoundOrigin;
  /** As the store writes it: the round's layer. */
  layer?: PhotoModelLayer | null;
}

export class MemoryRunStore {
  readonly id = randomUUID();
  status: PhotoModelRunStatus = 'PENDING';
  step: PhotoModelStep = 'PREPARE';
  attempts = 0;
  token: string | null = null;
  roundId: string | null = randomUUID();
  roundTasks: string[] = [];
  work: Record<string, unknown> | null = null;
  scanMeasure: Record<string, unknown> | null = null;
  /** The prompt version the run was enrolled with (part 8b: `pm-8` lets the frame layer run against the photos). */
  promptVersion = 'pm-test';
  worker = { tries: 0, done: false, failureCode: null as string | null, deadlinePassed: false };
  failureCode: string | null = null;
  /** What the last release, budget wait or end said. */
  waitUntil: 'NEXT_ATTEMPT' | 'BUDGET' | null = null;
  /** A released or budget-waiting run is claimable only after the test says its time has come. */
  due = true;
  /** The product's booked spend, for the retry-under-cap rule. */
  spentMicroUsd = 0n;
  versions: MemoryVersion[] = [];
  sizeQuestion: Record<string, unknown> | null = null;
  /** Every `noteCall` and `unnoteCall`, in order: `+draft`, `-draft`. */
  notes: string[] = [];
  /** What the run's round is: the first model unless a test says otherwise (a later round has a base version and may have a layer). */
  roundOf: Pick<ClaimedRun['round'], 'origin' | 'layer' | 'baseVersionId'> = { origin: 'FIRST', layer: null, baseVersionId: null };
  /** OC-17: the run's engine as the claim reads it. This fixture follows the FAST rules only; a test sets DETAILED to see the runner refuse it. */
  engine: ClaimedRun['engine'] = 'FAST';
  /** A rendered version of an earlier round, with this draft and the set's first three frames: the base of a later round. Returns its id. */
  addReadyVersion(draft: Record<string, unknown>, frameShas: string[], options: { renders?: boolean; checks?: unknown[]; parentVersionId?: string; roundId?: string } = {}): string {
    const id = randomUUID();
    const n = this.versions.length + 1;
    const renders = options.renders ? PHOTO_MODEL_VIEWS.map((view) => ({ view, key: photoModelRenderKey(this.id, n, 'ab'.repeat(32), view), bytes: 100 })) : null;
    this.versions.push({
      id, n, roundId: options.roundId ?? randomUUID(), status: 'READY', failureCode: null, questions: [], renders, parentVersionId: options.parentVersionId ?? null,
      input: { draft, frame: null, buildReport: { ok: true, notes: ['base note'], issues: [] }, checks: options.checks ?? [], frameShas, renderDeadlineSeconds: 1 },
    });
    return id;
  }

  // -------------------------------------------------------------------------------------------- part 9: later rounds

  /** Corrections of the run, as `photo_model_corrections` holds them. */
  corrections: CorrectionRow[] = [];
  /** Questions of the run with their answers (the answered ones are what a round carries). */
  questionRows: QuestionRow[] = [];

  /**
   * A round queued on the idle run, as `queueRound` leaves it: PENDING at PREPARE with a new round id; a CORRECTION's points
   * are stored, the answers of an ANSWER round mark their questions ANSWERED with the round's id. Returns the round id.
   */
  queue(round: {
    origin: Exclude<PhotoModelRoundOrigin, 'FIRST'>; baseVersionId: string; layer?: PhotoModelLayer; points?: CorrectionPoint[]; answers?: { questionId: string; answer: unknown }[];
    /** Who sent the round (the corrections' author, the answers' author); default `author-1`. */
    by?: string;
  }): string {
    const roundId = randomUUID();
    const by = round.by ?? 'author-1';
    this.roundsUsed += 1;
    this.status = 'PENDING';
    this.step = 'PREPARE';
    this.roundId = roundId;
    this.roundTasks = [];
    this.work = null;
    this.attempts = 0;
    this.failureCode = null;
    this.due = true;
    this.roundOf = { origin: round.origin, layer: round.layer ?? null, baseVersionId: round.baseVersionId };
    for (const [position, point] of (round.points ?? []).entries()) {
      this.corrections.push({
        ...point, id: randomUUID(), runId: this.id, roundId, baseVersionId: round.baseVersionId, position, layer: round.layer ?? 'PARTS', createdById: by,
        createdAt: new Date(Date.now() + this.corrections.length),
      });
    }
    for (const entry of round.answers ?? []) {
      const question = this.questionRows.find((row) => row.id === entry.questionId)!;
      Object.assign(question, { status: 'ANSWERED', answer: entry.answer, answeredAt: new Date(Date.now() + this.questionRows.indexOf(question)), answeredById: by, answerRoundId: roundId });
    }
    return roundId;
  }
  /** Rounds queued (`rounds_used`), less the ones given back (a round that failed before any paid call). */
  roundsUsed = 0;

  /** A question of a version, open (for an ANSWER round). Returns its id. */
  addQuestion(versionId: string, question: Partial<QuestionRow> & Pick<QuestionRow, 'source' | 'code' | 'kind'>): string {
    const id = randomUUID();
    this.questionRows.push({
      id, runId: this.id, versionId, position: this.questionRows.length, params: {}, options: [], photoIndex: null, text: null, status: 'OPEN', answer: null,
      answeredAt: null, answeredById: null, answerRoundId: null, createdAt: new Date(), ...question,
    });
    return id;
  }

  async correctionsOfRunUnscoped(): Promise<CorrectionRow[]> {
    return structuredClone(this.corrections);
  }
  async correctionsOfRound(_runId: string, roundId: string): Promise<CorrectionRow[]> {
    return structuredClone(this.corrections.filter((row) => row.roundId === roundId));
  }
  async questionsOfRunUnscoped(_runId: string, status: QuestionRow['status'] | null = null): Promise<QuestionRow[]> {
    return structuredClone(this.questionRows.filter((row) => status === null || row.status === status));
  }
  /** Something that happens while a call's start is being noted (the process begins to stop, say). */
  beforeNote: (() => void | Promise<void>) | undefined;

  constructor(readonly ids: { productId: string; vendorId: string; evidenceId: string; scanAssetId: string | null }) {}

  /** The store as the runner's constructor takes it. */
  get asStore(): PhotoModelRunStore {
    return this as unknown as PhotoModelRunStore;
  }

  private held(run: ClaimedRun): boolean {
    return run.id === this.id && run.leaseToken === this.token && this.status === 'RUNNING';
  }
  private unlease(): void {
    this.token = null;
  }
  private clearWorker(): void {
    this.worker = { tries: 0, done: false, failureCode: null, deadlinePassed: false };
  }

  // ---------------------------------------------------------------------------------------------------- the test's levers

  /** The lease lapsed (the process died): the run is claimable again at its step. */
  lapse(): void { this.token = 'lapsed'; this.due = true; }
  /** The time of a release or of a budget wait has come. */
  comeDue(): void { this.due = true; }
  passDeadline(): void { this.worker.deadlinePassed = true; }
  /** The scan job's one write. */
  scanResult(result: { measure: Record<string, unknown> } | { failureCode: string }, tries = this.worker.tries): boolean {
    if (this.status !== 'WAITING_WORKER' || this.step !== 'SCAN_MEASURE' || this.worker.tries !== tries || this.worker.done) return false;
    this.worker.done = true;
    if ('measure' in result) this.scanMeasure = result.measure;
    else this.worker.failureCode = result.failureCode;
    return true;
  }
  /** The render job's one write: READY, or a failure code. */
  renderResult(result: 'READY' | { failureCode: string }, tries = this.worker.tries): boolean {
    const version = this.versions.find((candidate) => candidate.roundId === this.roundId && candidate.status === 'RENDERING');
    if (this.status !== 'WAITING_WORKER' || this.step !== 'RENDER' || this.worker.tries !== tries || this.worker.done || !version) return false;
    this.worker.done = true;
    if (result === 'READY') version.status = 'READY';
    else {
      this.worker.failureCode = result.failureCode;
      if (workerFailureEndsVersion(result.failureCode)) { version.status = 'FAILED'; version.failureCode = result.failureCode; }
    }
    return true;
  }
  /** The vendor cancels (or the set is replaced): the run ends from outside the runner. */
  cancelFromOutside(code = 'CANCELLED_BY_VENDOR'): void {
    void this.cancelUnscoped({ runId: this.id }, code);
  }

  // ------------------------------------------------------------------------------------------- the store's own methods

  async claim(): Promise<ClaimedRun | null> {
    const lapsed = this.status === 'RUNNING' && this.token === 'lapsed';
    const claimable = this.attempts < 3 && (
      (this.status === 'PENDING' && this.due) || lapsed
      || (this.status === 'WAITING_WORKER' && (this.worker.done || this.worker.deadlinePassed))
      || (this.status === 'WAITING_BUDGET' && this.due));
    if (!claimable) return null;
    this.status = 'RUNNING';
    this.token = randomUUID();
    this.attempts += 1;
    this.waitUntil = null;
    return {
      id: this.id, ...this.ids, step: this.step, engine: this.engine, roundCalls: 0, attempts: this.attempts, leaseToken: this.token,
      round: { id: this.roundId!, ...this.roundOf },
      roundTasks: [...this.roundTasks], work: this.work ? structuredClone(this.work) : null, scanMeasure: this.scanMeasure, worker: { ...this.worker },
      promptVersion: this.promptVersion, operationId: `pm-${this.id}`, purgeDueAt: new Date(Date.now() + 86_400_000), createdAt: new Date(), claimedAt: new Date(),
    };
  }

  async renew(run: ClaimedRun): Promise<boolean> {
    return this.held(run);
  }

  /** The product's use of its caps, as the ledger would give it. */
  async productUsage(): Promise<{ roundsUsed: number; spentMicroUsd: bigint }> {
    return { roundsUsed: 0, spentMicroUsd: this.spentMicroUsd };
  }

  /** How many of the next `advance` or `saveWork` statements fail as a statement (a dropped connection), before anything is written. */
  failWrites = 0;
  private statement(): void {
    if (this.failWrites > 0) {
      this.failWrites -= 1;
      throw new Error('connection lost');
    }
  }

  async advance(run: ClaimedRun, to: PhotoModelStep, work?: Record<string, unknown> | null): Promise<boolean> {
    this.statement();
    if (to === 'READY' || to === 'RENDER' || to === 'SIZE_QUESTION' || to === 'SCAN_MEASURE' || !mayStep(run.round, run.step, to)) throw new Error(`STEP_NOT_ALLOWED: ${run.step} -> ${to}`);
    if (!this.held(run) || this.step !== run.step) return false;
    this.step = to;
    this.attempts = 0;
    this.clearWorker();
    if (work !== undefined) this.work = work === null ? null : structuredClone(work);
    return true;
  }

  async saveWork(run: ClaimedRun, work: Record<string, unknown>, options: { freshAttempts?: boolean } = {}): Promise<boolean> {
    this.statement();
    if (!this.held(run)) return false;
    this.work = structuredClone(work);
    if (options.freshAttempts) this.attempts = 0;
    return true;
  }

  async noteCall(run: ClaimedRun, kind: PhotoModelRoundKind, task: string, options: { retry?: boolean; caps?: PhotoModelCaps } = {}) {
    const tasks: readonly string[] = PHOTO_MODEL_ROUND_TASKS[kind];
    if (!tasks.includes(task)) return { kind: 'REFUSED' as const };
    // As the store's SQL: the kind is the round's own, read from the row.
    const own = this.roundOf.origin === 'FIRST' ? 'FIRST' : this.roundOf.origin === 'CORRECTION' && this.roundOf.layer === 'FRAME' && this.step === 'FRAME' ? 'FRAME' : 'REVISE';
    if (own !== kind) return { kind: 'REFUSED' as const };
    await this.beforeNote?.();
    if (options.retry && !mayRetryUnderCap({ roundsUsed: 0, spentMicroUsd: this.spentMicroUsd }, options.caps!)) return { kind: 'PRODUCT_CAPPED' as const };
    const starts = this.roundTasks.filter((started) => started === task).length;
    if (!this.held(run) || this.roundTasks.length >= tasks.length * PHOTO_MODEL_TASK_MAX_STARTS || starts !== (options.retry ? 1 : 0)) return { kind: 'REFUSED' as const };
    this.roundTasks.push(task);
    this.notes.push(`+${task}`);
    return { kind: 'NOTED' as const, started: [...this.roundTasks] };
  }

  async unnoteCall(run: ClaimedRun, task: string): Promise<string[] | null> {
    if (!this.held(run) || this.roundTasks.at(-1) !== task) return null;
    this.roundTasks.pop();
    this.notes.push(`-${task}`);
    return [...this.roundTasks];
  }

  async waitForWorker(run: ClaimedRun, step: 'SCAN_MEASURE'): Promise<string | null> {
    if (!this.held(run) || this.step !== run.step) return null;
    this.status = 'WAITING_WORKER';
    this.step = step;
    this.worker = { tries: 1, done: false, failureCode: null, deadlinePassed: false };
    this.attempts = 0;
    this.unlease();
    return 'wait1';
  }

  async enqueueAgain(run: ClaimedRun): Promise<{ tries: number; wait: string } | null> {
    if (!this.held(run) || this.step !== run.step || this.worker.tries < 1 || this.worker.tries > PHOTO_MODEL_WORKER_MAX_TRIES - 1) return null;
    this.status = 'WAITING_WORKER';
    this.worker = { tries: this.worker.tries + 1, done: false, failureCode: null, deadlinePassed: false };
    this.attempts = 0;
    this.unlease();
    return { tries: this.worker.tries, wait: `wait${this.worker.tries}` };
  }

  async recordVersion(run: ClaimedRun, input: NewVersion): Promise<{ id: string; n: number } | null> {
    if (!mayStep(run.round, run.step, 'RENDER')) throw new Error('STEP_NOT_ALLOWED');
    if (!this.held(run) || this.step !== run.step) return null;
    const version: MemoryVersion = {
      id: randomUUID(), n: this.versions.length + 1, roundId: this.roundId!, status: 'RENDERING', failureCode: null, input: structuredClone(input),
      questions: parseQuestions(input.questions ?? []).filter((question) => question.code !== 'SIZE_MISMATCH'),
      parentVersionId: this.roundOf.baseVersionId, origin: this.roundOf.origin, layer: this.roundOf.layer,
    };
    this.versions.push(version);
    this.status = 'WAITING_WORKER';
    this.step = 'RENDER';
    this.worker = { tries: 1, done: false, failureCode: null, deadlinePassed: false };
    this.work = null;
    this.attempts = 0;
    this.unlease();
    return { id: version.id, n: version.n };
  }

  async finishRound(run: ClaimedRun): Promise<string | null> {
    const version = this.versions.find((candidate) => candidate.roundId === this.roundId && candidate.status === 'READY');
    if (!this.held(run) || this.step !== 'RENDER' || !version) return null;
    this.endRound('READY', null);
    this.step = 'READY';
    return version.id;
  }

  async release(run: ClaimedRun, change: { afterMs: number; countAttempt: boolean; code: string }): Promise<boolean> {
    if (!this.held(run)) return false;
    this.status = 'PENDING';
    this.attempts = Math.max(this.attempts - (change.countAttempt ? 0 : 1), 0);
    this.failureCode = change.code;
    this.waitUntil = 'NEXT_ATTEMPT';
    this.due = false;
    this.unlease();
    return true;
  }

  async waitForBudget(run: ClaimedRun, budgetCode: string): Promise<boolean> {
    if (!this.held(run)) return false;
    this.status = 'WAITING_BUDGET';
    this.attempts = Math.max(this.attempts - 1, 0);
    this.failureCode = budgetCode;
    this.waitUntil = 'BUDGET';
    this.due = false;
    this.unlease();
    return true;
  }

  async waitForVendor(run: ClaimedRun, params: Record<string, unknown>): Promise<boolean> {
    if (!this.held(run) || this.step !== run.step) return false;
    this.status = 'WAITING_VENDOR';
    this.step = 'SIZE_QUESTION';
    this.sizeQuestion = params;
    this.unlease();
    return true;
  }

  private endRound(status: PhotoModelRunStatus, code: string | null): void {
    this.status = status;
    this.failureCode = code;
    this.roundId = null;
    this.roundTasks = [];
    this.work = null;
    this.attempts = 0;
    this.clearWorker();
    this.unlease();
  }

  async failRound(run: ClaimedRun, failureCode: string): Promise<boolean> {
    if (!this.held(run)) return false;
    for (const version of this.versions) if (version.status === 'RENDERING') { version.status = 'FAILED'; version.failureCode = failureCode; }
    // As the store: the answers the failed round was queued with are open again; a later round that started no paid call is given back.
    for (const question of this.questionRows) {
      if (question.status === 'ANSWERED' && question.answerRoundId === this.roundId) Object.assign(question, { status: 'OPEN', answer: null, answeredAt: null, answeredById: null, answerRoundId: null });
    }
    if (this.roundOf.origin !== 'FIRST' && this.roundTasks.length === 0) this.roundsUsed = Math.max(0, this.roundsUsed - 1);
    this.endRound(this.versions.some((version) => version.status === 'READY') ? 'READY' : 'FAILED', failureCode);
    return true;
  }

  async failInterrupted(): Promise<number> {
    if (this.attempts < 3 || !(this.status === 'PENDING' || (this.status === 'RUNNING' && this.token === 'lapsed'))) return 0;
    this.endRound(this.versions.some((version) => version.status === 'READY') ? 'READY' : 'FAILED', 'INTERRUPTED');
    return 1;
  }

  async cancelUnscoped(target: { runId: string } | { evidenceId: string }, endCode: string): Promise<string[]> {
    const live: PhotoModelRunStatus[] = ['PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET', 'READY', 'ACCEPTED'];
    if (('runId' in target && target.runId !== this.id) || !live.includes(this.status)) return [];
    for (const version of this.versions) if (version.status === 'RENDERING') { version.status = 'FAILED'; version.failureCode = 'RUN_ENDED'; }
    this.endRound('CANCELLED', endCode);
    return [this.id];
  }

  private rowOf(version: MemoryVersion): PhotoModelVersionFull {
    return {
      id: version.id, runId: this.id, n: version.n, roundId: version.roundId, parentVersionId: version.parentVersionId ?? null, origin: version.origin ?? 'FIRST', layer: version.layer ?? null,
      status: version.status, failureCode: version.failureCode, checks: version.input.checks, frameCount: version.input.frameShas.length, glbKey: null, renders: version.renders ?? null, assetId: null,
      acceptedAt: null, acceptance: null, createdAt: new Date(), renderedAt: null, filesPurged: false,
      // As the store's `frame ->> 'ranAs'`: read from what the runner wrote.
      frameRanAs: (version.input.frame as { ranAs?: unknown } | null)?.ranAs === 'PARTS' ? 'PARTS' : null,
      draft: version.input.draft, frame: version.input.frame, buildReport: version.input.buildReport, frameShas: version.input.frameShas, validation: null,
      engine: 'FAST', script: null,
    };
  }

  async versionsOfRunUnscoped(): Promise<PhotoModelVersionRow[]> {
    return this.versions.map((version) => this.rowOf(version)).reverse();
  }

  async versionForRunner(_runId: string, versionId: string): Promise<PhotoModelVersionFull | null> {
    const version = this.versions.find((candidate) => candidate.id === versionId);
    return version ? this.rowOf(version) : null;
  }
}
