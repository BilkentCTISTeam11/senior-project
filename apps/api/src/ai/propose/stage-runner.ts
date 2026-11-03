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
  /**
   * AI-17 (rev 2 item 2): ms kept back after the A5 relations call for the solve that must follow it (default `SOLVE_RESERVE_MS`).
   * A5 starts only with `stageMinMs + solveReserveMs` left and is given `left - solveReserveMs`; the optional seat-TV pair solve
   * is skipped when less than `max(repairMinMs, solveReserveMs)` is left.
   */
  solveReserveMs?: number;
}
export const NOTES_MIN_MS = 6_000;
export const NOTES_CALL_MS = 8_000;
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

/**
 * Runs the provider calls of ONE proposal under the shared policy: at most one retry across all stages (invalid output: same
 * request; truncation: a larger `maxTokens`, and for A5 effort low), at most `maxCalls` calls, a per-proposal cost cap
 * checked before every call, and a deadline bound to each call's abort signal. The optional repair is skipped, never failed.
 */
export class StageRunner {
  private calls = 0;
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
  cancel(): void { this.cancelled = true; }

  get callCount(): number { return this.calls; }
  get retried(): boolean { return this.retryUsed; }
  timeLeftMs(): number { return this.deadlineAt - this.clock.now(); }

  async spentMicroUsd(): Promise<number> { return Number((await this.ports.usage.operationUsage(this.ctx.operationId)).costMicroUsd); }

  /** Whether the optional repair could start now (time, cost cap and call cap). */
  async canRepair(spec: Pick<StageSpec<unknown>, 'firstMaxTokens' | 'typicalInputTokens'>): Promise<boolean> {
    if (this.calls >= this.options.maxCalls || this.timeLeftMs() < this.options.repairMinMs) return false;
    try {
      return (await this.spentMicroUsd()) + this.worstCase(spec.typicalInputTokens, spec.firstMaxTokens) <= this.options.costCapMicroUsd;
    } catch { return false; }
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
      if ((await this.spentMicroUsd()) + this.worstCase(spec.typicalInputTokens, spec.firstMaxTokens) > this.options.costCapMicroUsd) return null;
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
      if (this.calls >= this.options.maxCalls) {
        if (optional) return null;
        throw new AiProposalFailedException('RETRIES_EXHAUSTED');
      }
      if (left < (optional ? this.options.repairMinMs : this.options.stageMinMs) + reserve) {
        if (optional) return null;
        throw new AiProposalFailedException('WALL_TIME');
      }
      let spent: number;
      try { spent = await this.spentMicroUsd(); } catch (error) { if (optional) return null; throw error; }
      if (spent + this.worstCase(spec.typicalInputTokens, maxTokens) > this.options.costCapMicroUsd) {
        if (optional) return null;
        throw new AiProposalFailedException('COST_CAP');
      }
      this.calls += 1;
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
      }
    }
  }
}
