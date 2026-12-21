import { describe, expect, it } from 'vitest';
import { BASE_VERSION, PLAN_CASES, sceneOf } from '../../../test/placement-bench/renoda-bench/plan-cases';
import { EXCHANGE_MIN_SEPARATION_M, lowerOriginalPose, OriginalPoseClauseSchema, priorPoseOf } from './prior-pose';

const c = PLAN_CASES.find((x) => x.id === 'P07-swap')!;
const design = { version: BASE_VERSION, scene: sceneOf(c) };

describe('prior pose (saved scene)', () => {
  it('is read from the saved scene at the design version, never from a number the caller sends', () => {
    expect(priorPoseOf(design, 'table-1')).toEqual({ itemId: 'table-1', source: 'saved_scene', designVersion: BASE_VERSION, position: { x: 2.0, z: 3.5 }, rotation: 0 });
    expect(priorPoseOf(design, 'shelf-1')!.rotation).toBeCloseTo(Math.PI / 2, 6);
    expect(priorPoseOf(design, 'ghost')).toBeUndefined();
  });
  it('lowers "end on the reference prior pose" to the reference-frame displacement of the exact centre distance', () => {
    const table = priorPoseOf(design, 'table-1')!, chair = priorPoseOf(design, 'chair-1')!;
    expect(lowerOriginalPose(table, chair)).toEqual({ ok: true, clause: { kind: 'displacement', direction: 'toward', frame: 'reference', referenceId: 'chair-1', distanceM: 2.4 } });
    expect(lowerOriginalPose(chair, table)).toMatchObject({ ok: true, clause: { referenceId: 'table-1', distanceM: 2.4 } });
  });
  it('refuses a degenerate exchange: the same item, or two centres already on the same spot', () => {
    const table = priorPoseOf(design, 'table-1')!;
    expect(lowerOriginalPose(table, table)).toEqual({ ok: false, code: 'EXCHANGE_INVALID' });
    expect(lowerOriginalPose(table, { ...table, itemId: 'twin', position: { x: table.position.x + EXCHANGE_MIN_SEPARATION_M / 2, z: table.position.z } })).toEqual({ ok: false, code: 'EXCHANGE_NOOP' });
  });
  it('the clause schema is strict: a forged distance or pose never rides on it', () => {
    expect(OriginalPoseClauseSchema.safeParse({ kind: 'original_pose_of', referenceId: 'chair-1' }).success).toBe(true);
    expect(OriginalPoseClauseSchema.safeParse({ kind: 'original_pose_of', referenceId: 'chair-1', distanceM: 1 }).success).toBe(false);
    expect(OriginalPoseClauseSchema.safeParse({ kind: 'original_pose_of', referenceId: 'chair-1', position: { x: 1, z: 1 } }).success).toBe(false);
  });
});
