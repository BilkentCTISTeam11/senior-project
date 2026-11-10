import { randomUUID } from 'node:crypto';
import { aiCostMicroUsd } from '../ai-pricing';
import { AiError } from '../ai.errors';
import type { AiLease } from '../ai-lease.service';
import type { AiFeature, AiInputMessage, AiOperationUsage, AiRequest, AiResult } from '../ai.types';
import { AiProposalFailedException } from './propose.errors';

/** Time and cancellation seam: the real one uses `Date.now()` and `AbortSignal.timeout`, tests inject their own. */
export interface Clock {
  now(): number;
  /** A signal that aborts after `ms`. It is the ONLY signal a provider call ever receives (never the client-close signal). */
  signal(ms: number): AbortSignal;
}
export const realClock: Clock = { now: () => Date.now(), signal: (ms) => AbortSignal.timeout(Math.max(1, Math.floor(ms))) };

export interface PipelineOptions {
  /** Wall time of the whole proposal from the request start. */
  deadlineMs: number;
  /** A mandatory call does not start with fewer ms left. */
  stageMinMs: number;
  /** The optional repair does not start with fewer ms left (it is skipped, not failed). */
  repairMinMs: number;
  /** Total budget of the candidate phase (A3). */
  candidatePhaseMs: number;
  /** Per-proposal spend cap (micro-USD): spent + worst case of the next call must fit. */
  costCapMicroUsd: number;
  /** At most this many provider calls per proposal (four stages + one retry). */
  maxCalls: number;
  /** How far past the deadline a proposal may run before it is cut off (default `DEFAULT_GRACE_MS`). */
  graceMs?: number;
  /** AI-07 E10e-c: compact-first A3 in tight FULL_ROOM proposals (default on; `false` is the eval's "off" arm only). */
  compactSelection?: boolean;
  /** AI-15: ask for designer notes after the proposal is finished (default on; unit specs that count calls turn it off). */
  notes?: boolean;
  /** AI-15: the notes call does not start with fewer ms left (default `NOTES_MIN_MS`). */
  notesMinMs?: number;
  /** AI-15: wall-time cap of the notes call (default `NOTES_CALL_MS`), never more than what is left. */
  notesCallMs?: number;
  /** AI-20a: ask for existing-item suggestions (default on; unit specs that count calls turn it off). */
  existingSuggestions?: boolean;
  /** AI-20a: the suggestions call does not start with fewer ms left (default `EXISTING_MIN_MS`). */
  existingMinMs?: number;
  /** AI-20a: wall-time cap of the suggestions call (default `EXISTING_CALL_MS`). */
  existingCallMs?: number;
  /**
   * AI-17 (rev 2 item 2): ms kept back after the A5 relations call for the solve that must follow it (default `SOLVE_RESERVE_MS`).
   * A5 starts only with `stageMinMs + solveReserveMs` left and is given `left - solveReserveMs`; the optional seat-TV pair solve
   * is skipped when less than `max(repairMinMs, solveReserveMs)` is left.
   */
  solveReserveMs?: number;
  /**
   * AI-17b: above this many A5 items the relations stage runs as parallel chunks (default `CHUNK_MAX_ITEMS`, 20). Production never
   * sets it; the eval's `AI_EVAL_CHUNK_MAX_ITEMS` sets it for an A/B at n ~ 21-30.
   */
  relationsChunkMaxItems?: number;
  /**
   * AI-17b (rev 2): hard ceiling of provider calls per proposal, chunk retries included (default `MAX_PROVIDER_CALLS`, 10): brief,
   * selection, three chunks, three chunk retries, repair and the proposal's one retry. The best-effort notes call is not counted.
   */
  maxProviderCalls?: number;
}
export const MAX_PROVIDER_CALLS = 10;
export const NOTES_MIN_MS = 6_000;
export const NOTES_CALL_MS = 8_000;
/** AI-20a: the existing-item suggestions call (best effort, in parallel with the notes). */
export const EXISTING_MIN_MS = 6_000;
export const EXISTING_CALL_MS = 10_000;
/**
 * AI-20a (architect review 3): kept back after the suggestions call for the code phase (MOVE solves, SWAP queries), so the stage
 * never pushes a finished proposal past its deadline: the call starts only with `EXISTING_MIN_MS + EXISTING_CODE_RESERVE_MS` left
 * and gets at most `left - EXISTING_CODE_RESERVE_MS`.
 */
export const EXISTING_CODE_RESERVE_MS = 5_000;
export const DEFAULT_GRACE_MS = 2_000;
export const SOLVE_RESERVE_MS = 8_000;
/**
 * AI-17 (D3, D4, rev 2 item 4): deadline 60 -> 80 s and cost cap $0.02 -> $0.03 for proposals of up to 50 items. The deadline counts
 * from the request start (`startedAt`), so the pre-pipeline work (entitlements, baseline evaluation, lease) is inside it. Bound:
 * 80 s + `DEFAULT_GRACE_MS` 2 s + the solve reserve `SOLVE_RESERVE_MS` 8 s (kept inside the deadline) stays below the Cloudflare
 * Tunnel's ~100 s origin timeout (HTTP 524) in front of the live API; the web client gives up at 98 s (`CLIENT_TIMEOUT_MS`).
 * The cap is also the per-proposal monthly-budget reservation (`ProposeService`) and the eval's per-cell reserve (`spend.ts`).
 */
export const DEFAULT_OPTIONS: PipelineOptions = {
  deadlineMs: 80_000, stageMinMs: 10_000, repairMinMs: 20_000, candidatePhaseMs: 5_000, costCapMicroUsd: 30_000, maxCalls: 5,
};
export const PROPOSE_COST_CAP_MICRO_USD = DEFAULT_OPTIONS.costCapMicroUsd;

export interface StagePorts {
  ai: { generate<T>(request: AiRequest<T>): Promise<AiResult<T>> };
  usage: { operationUsage(operationId: string): Promise<AiOperationUsage> };
  model: string;
}

export interface StageSpec<T> {
  feature: AiFeature;
  effort: 'low' | 'medium';
  firstMaxTokens: number;
  /** The raised cap a truncation retry sends (so the retry is a different request). */
  retryMaxTokens: number;
  retryEffort?: 'low' | 'medium';
  /** Typical input tokens, for the worst-case cost estimate (x1.5). */
  typicalInputTokens: number;
  /**
   * AI-17: ms of the deadline kept back for the work that must follow this call (A5: the solve). The call starts only with its
   * floor plus this much left and gets `left - reserveMs` (also on its retry); a timeout inside the reserve counts as wall time.
   */
  reserveMs?: number;
  systemPrefix: string;
  schema: Record<string, unknown>;
  messages: readonly AiInputMessage[];
  parse: (json: unknown) => T;
}

export const newOperationId = (): string => `prop-${randomUUID()}`;

/** AI-17b: what happened to one request of a `runGroup` (observe and eval only). */
export interface GroupCallReport {
  outcome: 'ok' | 'retried' | 'failed';
  /** Wall time from the chunk's first start to its end (its retry included). */
  ms: number;
  /** `maxTokens` of the chunk's last request. */
  maxTokens: number;
  /** The error code that used the chunk's own retry (`AI_INVALID_OUTPUT` / `AI_MAX_TOKENS`), if any. */
  retryReason?: string;
  /** Why the chunk failed: the error code of its last call, or `TIME` / `COST` / `CALLS` when its retry was refused. */
  failReason?: string;
}
export interface GroupResult<T> { results: (T | null)[]; calls: GroupCallReport[] }

/**
 * Runs the provider calls of ONE proposal under the shared policy: at most one retry across all stages (invalid output: same
 * request; truncation: a larger `maxTokens`, and for A5 effort low), at most `maxCalls` calls, a per-proposal cost cap
 * checked before every call, and a deadline bound to each call's abort signal. The optional repair is skipped, never failed.
 */
export class StageRunner {
  private calls = 0;
  /** AI-17b: every provider call of `run` and `runGroup` (chunk retries included), checked against `maxProviderCalls`. */
  private providerCalls = 0;
  /**
   * AI-17b (rev 2 item 8): worst-case cost of calls that have started but whose ledger row may not be written yet. Every cost check
   * uses `spent + inFlight`, so parallel chunks cannot each pass the cap on a stale ledger. Released after the call settles.
   */
  private inFlightMicroUsd = 0;
  /** Total released so far: a check adds what was released while it read the ledger (a conservative bound, never an under-count). */
  private releasedMicroUsd = 0;
  /** The abort controllers of running groups: `cancel()` aborts them. */
  private readonly groups = new Set<AbortController>();
  private retryUsed = false;
  readonly startedAt: number;
  readonly deadlineAt: number;
  readonly graceMs: number;
  private cancelled = false;

  constructor(
    private readonly ports: StagePorts,
    private readonly ctx: { userId: string; operationId: string; lease: AiLease; startedAt: number },
    private readonly options: PipelineOptions,
    private readonly clock: Clock,
  ) {
    this.startedAt = ctx.startedAt;
    this.deadlineAt = ctx.startedAt + options.deadlineMs;
    this.graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
  }

  /** The proposal was cut off from outside (hard deadline): no further provider call may start. */
  cancel(): void {
    this.cancelled = true;
    for (const group of this.groups) group.abort('CANCELLED');
  }

  get callCount(): number { return this.calls; }
  get retried(): boolean { return this.retryUsed; }
  timeLeftMs(): number { return this.deadlineAt - this.clock.now(); }

  async spentMicroUsd(): Promise<number> { return Number((await this.ports.usage.operationUsage(this.ctx.operationId)).costMicroUsd); }

  get providerCallCount(): number { return this.providerCalls; }
  private get maxProviderCalls(): number { return this.options.maxProviderCalls ?? MAX_PROVIDER_CALLS; }

  /**
   * Whether the optional repair could start now (time with its reserve, cost cap with the calls in flight, call caps). AI-17b
   * (rev 2 item 5): the repair keeps the solve reserve too.
   */
  async canRepair(spec: Pick<StageSpec<unknown>, 'firstMaxTokens' | 'typicalInputTokens' | 'reserveMs'>): Promise<boolean> {
    if (this.calls >= this.options.maxCalls || this.providerCalls >= this.maxProviderCalls) return false;
    if (this.timeLeftMs() < this.options.repairMinMs + Math.max(0, spec.reserveMs ?? 0)) return false;
    try {
      return (await this.costLeft()) >= this.worstCase(spec.typicalInputTokens, spec.firstMaxTokens);
    } catch { return false; }
  }

  /** Cap minus the ledger, the calls in flight and what was released while the ledger was read. Throws when the ledger read does. */
  private async costLeft(): Promise<number> {
    const released = this.releasedMicroUsd;
    const spent = await this.spentMicroUsd();
    return this.options.costCapMicroUsd - spent - this.inFlightMicroUsd - (this.releasedMicroUsd - released);
  }

  /** Reserves `amount` in flight when it fits under the cap (check and reservation in one synchronous step after the read). */
  private async reserve(amount: number): Promise<boolean> {
    const released = this.releasedMicroUsd;
    const spent = await this.spentMicroUsd();
    // Review fix 2: no await between this check and the reservation, so two parallel reservations cannot both pass on one read.
    if (this.options.costCapMicroUsd - spent - this.inFlightMicroUsd - (this.releasedMicroUsd - released) < amount) return false;
    this.inFlightMicroUsd += amount;
    return true;
  }

  private release(amount: number): void {
    this.inFlightMicroUsd -= amount;
    this.releasedMicroUsd += amount;
  }

  private worstCase(typicalInputTokens: number, maxTokens: number): number {
    return Number(aiCostMicroUsd(this.ports.model, { inputTokens: Math.ceil(typicalInputTokens * 1.5), outputTokens: maxTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }));
  }

  /**
   * AI-15: one best-effort call (the designer notes). Never retried, never counted against `maxCalls`, skipped (null) when the
   * proposal was cut off, when less than `minMs` is left or the cost cap would be crossed; its wall time is `min(capMs, left)`. Any
   * error, `AiError` or not, gives null: an optional extra never fails a finished proposal.
   */
  async runBestEffort<T>(spec: Omit<StageSpec<T>, 'retryMaxTokens' | 'retryEffort'>, limits: { minMs: number; capMs: number }): Promise<T | null> {
    try {
      if (this.cancelled) return null;
      const left = this.timeLeftMs();
      if (left < limits.minMs) return null;
      // AI-20a: reserve the worst case in flight (not a plain ledger check), so the notes and the suggestions call running in
      // parallel cannot both pass the cap on one ledger read.
      const worst = this.worstCase(spec.typicalInputTokens, spec.firstMaxTokens);
      if (!(await this.reserve(worst))) return null;
      try {
        if (this.cancelled) return null;
        const ms = Math.min(limits.capMs, this.timeLeftMs());
        if (ms <= 0) return null;
        const result = await this.ports.ai.generate({
          feature: spec.feature, userId: this.ctx.userId, operationId: this.ctx.operationId, lease: this.ctx.lease,
          systemPrefix: spec.systemPrefix, schema: spec.schema, messages: spec.messages, effort: spec.effort, maxTokens: spec.firstMaxTokens, parse: spec.parse,
          signal: this.clock.signal(ms), timeoutMs: ms,
        });
        if (this.cancelled || this.timeLeftMs() < -this.graceMs) return null;
        return result.data;
      } finally {
        this.release(worst);
      }
    } catch {
      return null;
    }
  }

  async run<T>(spec: StageSpec<T>): Promise<T>;
  async run<T>(spec: StageSpec<T>, optional: true): Promise<T | null>;
  async run<T>(spec: StageSpec<T>, optional = false): Promise<T | null> {
    let maxTokens = spec.firstMaxTokens;
    let effort = spec.effort;
    const reserve = Math.max(0, spec.reserveMs ?? 0);
    for (;;) {
      const left = this.timeLeftMs();
      if (this.cancelled) {
        if (optional) return null;
        throw new AiProposalFailedException('WALL_TIME');
      }
      if (this.calls >= this.options.maxCalls || this.providerCalls >= this.maxProviderCalls) {
        if (optional) return null;
        throw new AiProposalFailedException('RETRIES_EXHAUSTED');
      }
      if (left < (optional ? this.options.repairMinMs : this.options.stageMinMs) + reserve) {
        if (optional) return null;
        throw new AiProposalFailedException('WALL_TIME');
      }
      const worst = this.worstCase(spec.typicalInputTokens, maxTokens);
      let fits: boolean;
      try { fits = await this.reserve(worst); } catch (error) { if (optional) return null; throw error; }
      if (!fits) {
        if (optional) return null;
        throw new AiProposalFailedException('COST_CAP');
      }
      this.calls += 1;
      this.providerCalls += 1;
      try {
        const result = await this.ports.ai.generate({
          feature: spec.feature, userId: this.ctx.userId, operationId: this.ctx.operationId, lease: this.ctx.lease,
          systemPrefix: spec.systemPrefix, schema: spec.schema, messages: spec.messages, effort, maxTokens, parse: spec.parse,
          signal: this.clock.signal(left - reserve), timeoutMs: left - reserve,
        });
        // A late answer (a stalled host or event loop) is not used: the proposal is already past its wall time.
        if (this.timeLeftMs() < -this.graceMs) {
          if (optional) return null;
          throw new AiProposalFailedException('WALL_TIME');
        }
        return result.data;
      } catch (error) {
        if (error instanceof AiProposalFailedException) throw error;
        if (!(error instanceof AiError)) throw error;
        if (optional) return null;
        // The only signal a call gets is the deadline one, so an abort here means the wall time ran out.
        // A timeout that lands on or after the deadline (less the call's reserve) is the deadline too; one before it is a slow
        // provider (AI_TIMEOUT).
        if (error.code === 'AI_ABORTED' || (error.code === 'AI_TIMEOUT' && this.timeLeftMs() <= reserve)) throw new AiProposalFailedException('WALL_TIME');
        if (error.code === 'AI_INVALID_OUTPUT' || error.code === 'AI_MAX_TOKENS') {
          if (this.retryUsed) throw new AiProposalFailedException('RETRIES_EXHAUSTED');
          this.retryUsed = true;
          if (error.code === 'AI_MAX_TOKENS') {
            maxTokens = spec.retryMaxTokens;
            effort = spec.retryEffort ?? effort;
          }
          continue;
        }
        throw error;
      } finally {
        this.release(worst);
      }
    }
  }

  /**
   * AI-17b (spec B4 + rev 2): the requests of one stage in parallel (the relations chunks). Checked up front, before any request
   * starts: not cancelled, the stage call cap (the whole group counts as ONE call against `maxCalls`), the provider call ceiling for
   * every request, `stageMinMs + reserveMs` left (else `WALL_TIME`) and ONE cost reservation for all first requests (else `COST_CAP`).
   * Each request gets `left - reserveMs` and a signal that also aborts with the group. Per request: one own retry on invalid output
   * or truncation (larger `maxTokens`, `retryEffort`), outside the proposal's single retry and `maxCalls` but inside the provider
   * ceiling, the time floor and the cost cap; a refused retry, a second failure, its own timer or `AI_TIMEOUT` make that request
   * FAILED (null result), never the proposal: the caller decides whether the rest is enough. Any other error (refusal, auth, rate
   * limit, budget, provider) aborts the siblings and is rethrown once all have settled (the first one wins); a cancelled proposal
   * or an answer past `deadline + grace` is `WALL_TIME`. A request's cost reservation is released when it settles.
   */
  async runGroup<T>(specs: readonly StageSpec<T>[], opts: { reserveMs: number }): Promise<GroupResult<T>> {
    const reserve = Math.max(0, opts.reserveMs);
    if (this.cancelled) throw new AiProposalFailedException('WALL_TIME');
    if (this.calls >= this.options.maxCalls || this.providerCalls + specs.length > this.maxProviderCalls) throw new AiProposalFailedException('RETRIES_EXHAUSTED');
    if (this.timeLeftMs() < this.options.stageMinMs + reserve) throw new AiProposalFailedException('WALL_TIME');
    const firstWorst = specs.map((spec) => this.worstCase(spec.typicalInputTokens, spec.firstMaxTokens));
    if (!(await this.reserve(firstWorst.reduce((a, b) => a + b, 0)))) throw new AiProposalFailedException('COST_CAP');
    if (this.cancelled) {
      this.release(firstWorst.reduce((a, b) => a + b, 0));
      throw new AiProposalFailedException('WALL_TIME');
    }
    this.calls += 1;
    this.providerCalls += specs.length;
    const group = new AbortController();
    this.groups.add(group);
    let surfaced: { error: unknown } | null = null;
    const surface = (error: unknown) => {
      if (surfaced) return;
      surfaced = { error };
      group.abort(error instanceof AiError ? error.code : error instanceof AiProposalFailedException ? error.reason : 'ERROR');
    };
    const calls: GroupCallReport[] = specs.map((spec) => ({ outcome: 'ok', ms: 0, maxTokens: spec.firstMaxTokens }));

    const runOne = async (spec: StageSpec<T>, i: number): Promise<T | null> => {
      const report = calls[i]!;
      const started = this.clock.now();
      let maxTokens = spec.firstMaxTokens;
      let effort = spec.effort;
      let worst = firstWorst[i]!;
      let retried = false;
      const fail = (reason: string): null => { report.outcome = 'failed'; report.failReason = reason; return null; };
      // Review fix 6: a chunk the group aborted (a sibling's error or the cancel) records why.
      const aborted = (): null => fail(`ABORTED:${String(group.signal.reason)}`);
      try {
        // The first call's provider slot was claimed up front with the group (review fix 1); a retry claims its slot below.
        for (;;) {
          report.maxTokens = maxTokens;
          const ms = this.timeLeftMs() - reserve;
          try {
            const result = await this.ports.ai.generate({
              feature: spec.feature, userId: this.ctx.userId, operationId: this.ctx.operationId, lease: this.ctx.lease,
              systemPrefix: spec.systemPrefix, schema: spec.schema, messages: spec.messages, effort, maxTokens, parse: spec.parse,
              signal: AbortSignal.any([this.clock.signal(ms), group.signal]), timeoutMs: ms,
            });
            if (group.signal.aborted) return aborted();
            report.outcome = retried ? 'retried' : 'ok';
            return result.data;
          } catch (error) {
            if (group.signal.aborted) return aborted();
            if (!(error instanceof AiError)) { surface(error); return null; }
            // Its own timer (the deadline less the reserve) or a slow provider: this chunk fails, the group floor decides.
            if (error.code === 'AI_ABORTED' || error.code === 'AI_TIMEOUT') {
              if (this.cancelled) { surface(new AiProposalFailedException('WALL_TIME')); return null; }
              return fail(error.code);
            }
            if (error.code !== 'AI_INVALID_OUTPUT' && error.code !== 'AI_MAX_TOKENS') { surface(error); return null; }
            if (retried) return fail(error.code);
            this.release(worst);
            worst = 0;
            if (this.cancelled) return fail('TIME');
            if (this.providerCalls >= this.maxProviderCalls) return fail('CALLS');
            if (this.timeLeftMs() < this.options.stageMinMs + reserve) return fail('TIME');
            // Review fix 1: the slot is claimed before the await, so two parallel retries cannot both pass a ceiling of one left.
            this.providerCalls += 1;
            const nextTokens = error.code === 'AI_MAX_TOKENS' ? spec.retryMaxTokens : maxTokens;
            const nextWorst = this.worstCase(spec.typicalInputTokens, nextTokens);
            let fits = false;
            try { fits = await this.reserve(nextWorst); } catch { fits = false; }
            if (!fits) { this.providerCalls -= 1; return fail('COST'); }
            if (group.signal.aborted) { this.providerCalls -= 1; this.release(nextWorst); return aborted(); }
            worst = nextWorst;
            retried = true;
            report.retryReason = error.code;
            if (error.code === 'AI_MAX_TOKENS') {
              maxTokens = spec.retryMaxTokens;
              effort = spec.retryEffort ?? effort;
            }
          }
        }
      } finally {
        this.release(worst);
        report.ms = this.clock.now() - started;
      }
    };

    try {
      const settled = await Promise.allSettled(specs.map((spec, i) => runOne(spec, i)));
      if (surfaced) throw (surfaced as { error: unknown }).error;
      if (this.cancelled || this.timeLeftMs() < -this.graceMs) throw new AiProposalFailedException('WALL_TIME');
      return { results: settled.map((s) => (s.status === 'fulfilled' ? s.value : null)), calls };
    } finally {
      this.groups.delete(group);
    }
  }
}
