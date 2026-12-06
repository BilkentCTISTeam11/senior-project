import { poseHashOf, type LayoutAlternativesInput, type LayoutAlternativesResult } from '@keyif/scene-engine';
import { afterEach, describe, expect, it } from 'vitest';
import { PooledLayoutRunner } from '../propose/solver-runner';
import { BASE_SCENE, PRODUCTS, ROOM, ROOM_ID } from './__fixtures__/alternatives-world';
import { LAYOUT_PRESETS } from './layout-alternatives.presets';
import { LAYOUT_ALTERNATIVES_POLICY, runVerifyTask } from './layout-alternatives.verify-task';

const runners: PooledLayoutRunner[] = [];
afterEach(async () => { await Promise.all(runners.splice(0).map((r) => r.onModuleDestroy())); });
const stable = (r: LayoutAlternativesResult) => JSON.stringify({ ...r, timings: undefined, alternatives: r.alternatives.map((a) => ({ ...a, timings: undefined })) });
const input = (): LayoutAlternativesInput => ({
  room: ROOM, roomId: ROOM_ID, products: PRODUCTS, baseline: BASE_SCENE, catalogueTagsAvailable: false, budget: { deadlineMs: 15_000 }, verifyOptions: { policy: LAYOUT_ALTERNATIVES_POLICY },
  constraints: LAYOUT_PRESETS.free({ baseVersion: 3, scene: BASE_SCENE, products: PRODUCTS }).constraints,
});

describe('the layoutAlternatives solver-pool operation', () => {
  it('runs the pipeline on a worker thread and returns the same plain result as inline (marked inline only for workers=0)', async () => {
    const inline = new PooledLayoutRunner({ workers: 0, timeoutMs: 20_000 });
    const pooled = new PooledLayoutRunner({ workers: 1, timeoutMs: 20_000 });
    runners.push(inline, pooled);
    const a = await inline.alternatives(input());
    const b = await pooled.alternatives(input());
    expect(a.inline).toBe(true);
    expect(b.inline).toBe(false);
    expect(b.result.alternatives.length).toBeGreaterThan(0);
    expect(stable(b.result)).toBe(stable(a.result));
    expect(poseHashOf(b.result.alternatives[0]!.scene)).toBe(poseHashOf(a.result.alternatives[0]!.scene));
  }, 90_000);

  it('the verifyCandidate op on a worker equals the inline verification of a stored alternative', async () => {
    const pooled = new PooledLayoutRunner({ workers: 1, timeoutMs: 20_000 });
    runners.push(pooled);
    const { result } = await pooled.alternatives(input());
    const alt = result.alternatives[0]!;
    const task = { room: ROOM, roomId: ROOM_ID, products: PRODUCTS, baseline: BASE_SCENE, constraints: input().constraints, candidate: { id: alt.candidateId, scene: alt.scene, baseRevision: input().constraints.baseRevision } };
    const onWorker = await pooled.verify(task);
    expect(onWorker.inline).toBe(false);
    expect(onWorker.result).toEqual(runVerifyTask(task));
    expect(onWorker.result.verified).toBe(true);
    expect(onWorker.result.verificationHash).toBe(alt.verification.verificationHash);
  }, 90_000);
});
