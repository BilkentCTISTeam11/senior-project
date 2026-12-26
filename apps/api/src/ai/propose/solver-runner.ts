import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { generateLayoutAlternatives, optimizeLayout, type LayoutAlternativesInput, type LayoutAlternativesResult, type LayoutInput, type LayoutResult, type OptimizationRequest, type OptimizationResult } from '@keyif/scene-engine';
import { AiError } from '../ai.errors';
import { inlineLayoutRunner, type LayoutRunner } from './pipeline';
import { AiProposalFailedException } from './propose.errors';
import { SolverPool, SolverPoolError, type SolverPoolOptions } from './solver-pool';
import { runVerifyTask, type VerifyTaskInput, type VerifyTaskResult } from '../layout-alternatives/layout-alternatives.verify-task';
import type { AlternativesTask, OptimizeTask, SolverTask, VerifyCandidateTask } from './solver-worker';

export interface SolverRunnerOptions {
  /** Worker threads; 0 solves inline on the event loop (tests, the eval harness, a one-CPU box that prefers it). */
  workers: number;
  /** Longest one solve may run on a worker. The solver's own budget bounds it near 3 s, so this only catches a stuck worker. */
  timeoutMs: number;
  /** Solves that may wait for a free worker (default 8 per worker). */
  maxQueue?: number;
}

/** Use the compiled worker in dist or a CommonJS bootstrap that loads the TypeScript worker in source runs. */
export function solverWorkerSpec(dir: string = __dirname): Pick<SolverPoolOptions, 'workerFile' | 'execArgv'> {
  const compiled = join(dir, 'solver-worker.js');
  return { workerFile: existsSync(compiled) ? compiled : join(dir, 'solver-worker-source.cjs'), execArgv: [] };
}

/** The optimizer and the alternatives pipeline stop at their own deadline: the pool waits this much longer for that answer. */
const DEADLINE_REPLY_MARGIN_MS = 2_000;

type LayoutPool = SolverPool<SolverTask, LayoutResult | OptimizationResult | LayoutAlternativesResult | VerifyTaskResult>;

const logger = new Logger('AiSolverPool');

/**
 * Maps a pool failure to the pipeline's existing error path (no new public code): a solve that ran out of time is the proposal's own
 * `WALL_TIME` (504); a crashed, refused (queue full) or shut-down pool is `AI_UNAVAILABLE` (503, Retry-After 30). Neither debits the
 * allowance. Any other error (one the solver threw) is passed on unchanged, as the inline runner would.
 */
export function mapSolverError(error: unknown): unknown {
  if (!(error instanceof SolverPoolError)) return error;
  return error.kind === 'TIMEOUT' ? new AiProposalFailedException('WALL_TIME') : new AiError('AI_UNAVAILABLE', 30);
}

/**
 * The layout solver off the API event loop (AI perf): `solveLayout` is CPU-bound and synchronous (up to about 3 s of work for a heavy
 * proposal), so with `workers > 0` each solve runs on a worker thread of a small pool and the event loop stays free for other
 * requests and the chat SSE streams. With `workers: 0` it is exactly `inlineLayoutRunner`.
 *
 * Inputs and results cross the thread boundary by structured clone (Maps, Sets, plain data), so a result is a copy, not the same
 * object graph as inline. When the pool is full, a solve is refused (`AI_UNAVAILABLE`) and not run inline: inline under load is
 * exactly when blocking the event loop hurts most.
 */
export class PooledLayoutRunner implements LayoutRunner, OnModuleInit, OnModuleDestroy {
  private readonly pool: LayoutPool | null;

  constructor(options: SolverRunnerOptions, spec: Pick<SolverPoolOptions, 'workerFile' | 'execArgv'> = solverWorkerSpec()) {
    this.pool = options.workers > 0
      ? new SolverPool<SolverTask, LayoutResult | OptimizationResult | LayoutAlternativesResult | VerifyTaskResult>({
        ...spec, size: options.workers, timeoutMs: options.timeoutMs, maxQueue: options.maxQueue ?? options.workers * 8,
        onEvent: (event, detail) => logger.warn({ code: `AI_SOLVER_${event.toUpperCase().replace('-', '_')}`, ...(detail ? { detail } : {}) }),
      })
      : null;
  }

  get workers(): number { return this.pool?.size ?? 0; }

  onModuleInit(): void { this.pool?.warm(); }

  async onModuleDestroy(): Promise<void> { await this.pool?.destroy(); }

  async run(input: LayoutInput): Promise<LayoutResult> {
    if (!this.pool) return inlineLayoutRunner.run(input);
    return this.dispatch(this.pool, input);
  }

  async optimize(request: OptimizationRequest): Promise<OptimizationResult> {
    if (!this.pool) return optimizeLayout(request);
    return this.dispatch(this.pool, { operation: 'optimize', request });
  }

  /**
   * S4.5 Phase B: the materialized layout-alternatives pipeline on a worker (never on the event loop unless `AI_SOLVER_WORKERS=0`, which is
   * reported as `inline: true`). The pool deadline is the pipeline's own budget plus a small margin, so a stuck worker is cut off.
   */
  async alternatives(input: LayoutAlternativesInput): Promise<{ result: LayoutAlternativesResult; inline: boolean }> {
    if (!this.pool) return { result: generateLayoutAlternatives(input), inline: true };
    const budgetMs = Math.min(input.budget?.deadlineMs ?? 8_000, 20_000);
    return { result: await this.dispatch(this.pool, { operation: 'layoutAlternatives', input }, Date.now() + budgetMs + DEADLINE_REPLY_MARGIN_MS), inline: false };
  }

  /** S4.5 Phase B: the approve-time re-verification of one candidate on a worker (inline only when workers=0, which the service refuses in dev). */
  async verify(input: VerifyTaskInput): Promise<{ result: VerifyTaskResult; inline: boolean }> {
    if (!this.pool) return { result: runVerifyTask(input), inline: true };
    return { result: await this.dispatch(this.pool, { operation: 'verifyCandidate', input }, Date.now() + 10_000), inline: false };
  }

  private dispatch(pool: LayoutPool, task: LayoutInput): Promise<LayoutResult>;
  private dispatch(pool: LayoutPool, task: OptimizeTask): Promise<OptimizationResult>;
  private dispatch(pool: LayoutPool, task: AlternativesTask, deadlineMs: number): Promise<LayoutAlternativesResult>;
  private dispatch(pool: LayoutPool, task: VerifyCandidateTask, deadlineMs: number): Promise<VerifyTaskResult>;
  private async dispatch(pool: LayoutPool, task: SolverTask, deadlineMs?: number) {
    try {
      const own = 'operation' in task && task.operation === 'optimize' ? task.request.deadlineMs : undefined;
      return await pool.run(task, deadlineMs ?? (own === undefined ? undefined : Math.max(own, Date.now()) + DEADLINE_REPLY_MARGIN_MS));
    } catch (error) {
      throw mapSolverError(error);
    }
  }
}
