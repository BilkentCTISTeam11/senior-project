import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LayoutInput, LayoutResult } from '@keyif/scene-engine';
import { runScene } from '../../../test/placement-bench/run';
import { loadScenes } from '../../../test/placement-bench/scenes';
import { buildContractFixture } from './__fixtures__/contract-fixture';
import { inlineLayoutRunner, type LayoutRunner } from './pipeline';
import { PooledLayoutRunner } from './solver-runner';

/**
 * The worker pool must change nothing about a proposal: the same inputs give identical results inline and through the real worker
 * thread (the actual `solver-worker.ts`, through the tsx loader here and compiled in `dist`). Two levels: the solver itself over every
 * solve the benchmark scenes make (`toStrictEqual`, so Maps, Sets, `undefined` keys and prototypes all count), and whole pipeline
 * runs, which would also show code relying on a result sharing object identity with its input (inline does, a clone does not).
 */
let pool: PooledLayoutRunner;
beforeAll(() => { pool = new PooledLayoutRunner({ workers: 2, timeoutMs: 30_000 }); pool.onModuleInit(); });
afterAll(async () => { await pool.onModuleDestroy(); });

describe('layout solver: inline vs worker pool', () => {
  it('returns strictly equal results for every solve of every benchmark scene (inline recorded, then replayed on the pool)', async () => {
    const recorded: { scene: string; input: LayoutInput; result: LayoutResult }[] = [];
    for (const scene of loadScenes()) {
      const recorder: LayoutRunner = { run: async (input) => { const result = await inlineLayoutRunner.run(input); recorded.push({ scene: scene.id, input, result }); return result; } };
      await runScene(scene, false, undefined, undefined, recorder);
    }
    expect(recorded.length).toBeGreaterThanOrEqual(20);
    expect(recorded.some((r) => r.result.status === 'COMPLETE')).toBe(true);
    // Replayed in concurrent batches of 12, so both workers and the queue are exercised too (the queue holds 16).
    for (let at = 0; at < recorded.length; at += 12) {
      const batch = recorded.slice(at, at + 12);
      const viaPool = await Promise.all(batch.map((r) => pool.run(r.input)));
      batch.forEach((r, i) => expect(viaPool[i], r.scene).toStrictEqual(r.result));
    }
  });

  it('keeps the contract fixture byte for byte: the whole pipeline over the pool equals the inline run', async () => {
    const inline = await buildContractFixture();
    const pooled = await buildContractFixture(pool);
    expect(pooled).toStrictEqual(inline);
  });

  it('whole pipeline runs of every benchmark scene give the same proposal inline and over the pool', async () => {
    for (const scene of loadScenes()) {
      const a = await runScene(scene, true, undefined, undefined, inlineLayoutRunner);
      const b = await runScene(scene, true, undefined, undefined, pool);
      const { elapsedMs: _a, ...inline } = a, { elapsedMs: _b, ...viaPool } = b;
      expect(viaPool, scene.id).toStrictEqual(inline);
    }
  });
});
