import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { buildRelationGraph, candidateIdOf, type OptimizationRequest } from '@keyif/scene-engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadScenes } from '../../../test/placement-bench/scenes';
import { runScene } from '../../../test/placement-bench/run';
import { AiError } from '../ai.errors';
import { toAiHttpException } from '../ai-http';
import { buildContractFixture } from './__fixtures__/contract-fixture';
import { inlineLayoutRunner, type LayoutRunner } from './pipeline';
import { AiProposalFailedException } from './propose.errors';
import { SolverPoolError } from './solver-pool';
import { mapSolverError, PooledLayoutRunner, solverWorkerSpec } from './solver-runner';

const TEST_WORKER = { workerFile: join(__dirname, '__fixtures__', 'pool-test-worker.mjs'), execArgv: [] };
const runners: PooledLayoutRunner[] = [];
const pooled = (options: ConstructorParameters<typeof PooledLayoutRunner>[0], spec?: ConstructorParameters<typeof PooledLayoutRunner>[1]) => {
  const runner = new PooledLayoutRunner(options, spec);
  runners.push(runner);
  return runner;
};
/** The scriptable test worker reads `{ op }`; a `LayoutInput` is not needed to exercise the failure paths. */
const op = (name: string) => ({ op: name }) as never;

beforeEach(() => { vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined); });
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(runners.splice(0).map((r) => r.onModuleDestroy())); });

describe('mapSolverError', () => {
  it('a timeout is the proposal WALL_TIME (504); a crash, a full queue and a shut-down pool are AI_UNAVAILABLE (503); anything else is untouched', () => {
    const timeout = mapSolverError(new SolverPoolError('TIMEOUT'));
    expect(timeout).toBeInstanceOf(AiProposalFailedException);
    expect(timeout).toMatchObject({ reason: 'WALL_TIME' });
    expect((timeout as AiProposalFailedException).getStatus()).toBe(504);
    for (const kind of ['CRASH', 'QUEUE_FULL', 'SHUTDOWN'] as const) {
      const mapped = mapSolverError(new SolverPoolError(kind));
      expect(mapped).toBeInstanceOf(AiError);
      expect(mapped).toMatchObject({ code: 'AI_UNAVAILABLE', retryAfterSeconds: 30 });
    }
    const plain = new RangeError('solver bug');
    expect(mapSolverError(plain)).toBe(plain);
  });
});

describe('PooledLayoutRunner', () => {
  it('workers 0 is the inline runner: no pool, same result object semantics', async () => {
    const runner = pooled({ workers: 0, timeoutMs: 1_000 });
    expect(runner.workers).toBe(0);
    const input = (await captureInputs(1))[0]!;
    expect(await runner.run(input)).toStrictEqual(await inlineLayoutRunner.run(input));
  });

  it('shares the solve queue with optimization and preserves results and absolute deadlines across threads', async () => {
    const input = (await captureInputs(1))[0]!;
    const solved = await inlineLayoutRunner.run(input);
    const { scene, status, validation, unreachableOpeningIds, unplaced } = solved;
    const scope = new Set(scene.items.map(item => item.id));
    const locked = new Set<string>();
    const request: OptimizationRequest = {
      seed: { id: candidateIdOf(scene), origins: ['legacy'], payload: null, scene, status, geometric: { validation, unreachableOpeningIds }, unplaced },
      graph: buildRelationGraph({
        baseline: scene, entities: scene.items, products: input.products, relations: [],
        intent: { mode: 'rearrange', scopeIds: scope, lockedIds: locked },
      }),
      ctx: { room: input.room, products: input.products, baseline: scene, completeness: { required: scope, optional: new Map() } },
      policy: { scopeMode: 'full', scope, locked, preserveSatisfiedEdges: true, baseline: 'candidate', requireChange: false },
    };

    const worker = pooled({ workers: 1, timeoutMs: 15_000, maxQueue: 0 });
    const solving = worker.run(input);
    await expect(worker.optimize(request)).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
    expect(await solving).toStrictEqual(solved);

    const inline = await pooled({ workers: 0, timeoutMs: 15_000 }).optimize(request);
    const result = await worker.optimize(request);
    expect(inline.stats.evaluations).toBeGreaterThan(0);
    expect(result.candidates).toStrictEqual(inline.candidates);
    expect(result.stats).toStrictEqual({ ...inline.stats, runtimeMs: expect.any(Number) });

    const expired = await worker.optimize({ ...request, deadlineMs: Date.now() - 1 });
    expect(expired).toMatchObject({ candidates: [], stats: { exhausted: ['deadline'], evaluations: 0 } });
  });

  // Short limits only where the worker hangs on purpose; a crash or a thrown error must never race the clock.
  it('a stuck worker surfaces as WALL_TIME and a refused solve as AI_UNAVAILABLE; the runner keeps working', async () => {
    const runner = pooled({ workers: 1, timeoutMs: 1_000, maxQueue: 1 }, TEST_WORKER);
    await expect(runner.run(op('hang'))).rejects.toMatchObject({ reason: 'WALL_TIME' });
    const busy = runner.run(op('hang')), waiting = runner.run(op('echo')), refused = runner.run(op('echo'));
    await expect(refused).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
    await expect(busy).rejects.toMatchObject({ reason: 'WALL_TIME' });
    await expect(waiting).resolves.toMatchObject({ value: undefined });
  });

  it('a crash surfaces as AI_UNAVAILABLE and a thrown error unchanged; the runner keeps working', async () => {
    const runner = pooled({ workers: 1, timeoutMs: 60_000 }, TEST_WORKER);
    await expect(runner.run(op('exit'))).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
    await expect(runner.run(op('throw'))).rejects.toMatchObject({ name: 'RangeError' });
    await expect(runner.run(op('echo'))).resolves.toMatchObject({ value: undefined });
  });

  it('a worker exit and a timeout reach the client as different codes and statuses', async () => {
    const response = async (runner: PooledLayoutRunner, name: string) => {
      const error: unknown = await runner.run(op(name)).catch((e: unknown) => e);
      const http = error instanceof AiError ? toAiHttpException(error) : (error as AiProposalFailedException);
      return { status: http.getStatus(), ...(http.getResponse() as { code: string; details?: unknown }) };
    };
    expect(await response(pooled({ workers: 1, timeoutMs: 60_000 }, TEST_WORKER), 'exit'))
      .toMatchObject({ status: 503, code: 'AI_UNAVAILABLE' });
    expect(await response(pooled({ workers: 1, timeoutMs: 200 }, TEST_WORKER), 'hang'))
      .toMatchObject({ status: 504, code: 'AI_PROPOSAL_FAILED', details: { reason: 'WALL_TIME' } });
  });

  it('a slow worker start does not turn a crash into WALL_TIME', async () => {
    const slow = { workerFile: join(__dirname, '__fixtures__', 'pool-slow-start-worker.mjs'), execArgv: [] };
    await expect(pooled({ workers: 1, timeoutMs: 1_000 }, slow).run(op('exit'))).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
  });

  it('waits past an optimizer deadline for the anytime answer instead of killing the worker at it', async () => {
    const runner = pooled({ workers: 1, timeoutMs: 60_000 }, TEST_WORKER);
    await expect(runner.optimize({ deadlineMs: Date.now() - 1 } as OptimizationRequest)).resolves.toBeDefined();
  });

  it('onModuleDestroy shuts the pool down: later solves are AI_UNAVAILABLE', async () => {
    const runner = pooled({ workers: 1, timeoutMs: 1_000 }, TEST_WORKER);
    runner.onModuleInit();
    await runner.onModuleDestroy();
    await expect(runner.run(op('echo'))).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
  });

  it('a proposal whose solve times out fails with the proposal WALL_TIME error through the real pipeline', async () => {
    const runner = pooled({ workers: 1, timeoutMs: 200 }, TEST_WORKER); // the test worker never returns a layout
    const hung: LayoutRunner = { run: () => runner.run(op('hang')) };
    await expect(buildContractFixture(hung)).rejects.toMatchObject({ reason: 'WALL_TIME' });
  });

  it('the solver worker is found next to the compiled module in dist and as source (tsx) otherwise', () => {
    expect(solverWorkerSpec(__dirname)).toEqual({ workerFile: join(__dirname, 'solver-worker-source.cjs'), execArgv: [] });
    const dir = mkdtempSync(join(tmpdir(), 'solver-worker-'));
    try {
      const compiled = join(dir, 'solver-worker.js');
      writeFileSync(compiled, '');
      expect(solverWorkerSpec(dir)).toEqual({ workerFile: compiled, execArgv: [] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Solver inputs of real proposals: the recorded `layout.run` calls of the bench scenes (heavy rearranges included). */
async function captureInputs(limit: number) {
  const inputs: Parameters<LayoutRunner['run']>[0][] = [];
  const recorder: LayoutRunner = { run: async (input) => { inputs.push(input); return inlineLayoutRunner.run(input); } };
  for (const scene of loadScenes().slice(0, limit)) await runScene(scene, false, undefined, undefined, recorder);
  return inputs;
}
