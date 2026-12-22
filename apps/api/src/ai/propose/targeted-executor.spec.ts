import { emptyScene, type PlacedItem } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { EXECUTOR_MAX_CANDIDATES, executorEligibility, movingSetOf, targetedExecutorMode } from './targeted-executor';

const item = (id: string, extra: Partial<PlacedItem> = {}): PlacedItem =>
  ({ id, productId: 'p', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', ...extra }) as PlacedItem;
const scene = { ...emptyScene('00000000-0000-4000-8000-000000000001'), items: [item('tv'), item('table'), item('lamp', { anchor: 'SURFACE', parentItemId: 'table' }), item('wall', { anchor: 'WALL' })] };

describe('targeted executor (S1.4)', () => {
  it('reads AI_TARGETED_EXECUTOR: ON by default (owner decision 2026-12-09), off / shadow / on case-insensitively, anything else off', () => {
    expect(targetedExecutorMode({})).toBe('on');
    expect(targetedExecutorMode({ AI_TARGETED_EXECUTOR: ' OFF ' })).toBe('off');
    expect(targetedExecutorMode({ AI_TARGETED_EXECUTOR: ' Shadow ' })).toBe('shadow');
    expect(targetedExecutorMode({ AI_TARGETED_EXECUTOR: 'ON' })).toBe('on');
    expect(targetedExecutorMode({ AI_TARGETED_EXECUTOR: 'yes' })).toBe('off');
  });

  it('the moving set of a target holds what rests on it', () => {
    expect([...movingSetOf(scene, 'table')].sort()).toEqual(['lamp', 'table']);
  });

  it('eligibility: fully specified only; every reason is explicit', () => {
    const closer = [{ kind: 'closer', referenceId: 'tv' }] as const;
    expect(executorEligibility({ canonicalDestination: closer, moveItemIds: ['table'], working: scene })).toMatchObject({ eligible: true, targets: ['table'] });
    expect(executorEligibility({ canonicalDestination: closer, extraConstraints: ['corner'], moveItemIds: ['table'], working: scene }).reason).toBe('EXTRA_CONSTRAINTS');
    expect(executorEligibility({ moveItemIds: ['table'], working: scene }).reason).toBe('NO_CANONICAL');
    expect(executorEligibility({ canonicalDestination: closer, moveItemIds: ['wall'], working: scene }).reason).toBe('TARGET_NOT_MOVABLE');
    expect(executorEligibility({ canonicalDestination: [{ kind: 'closer', referenceId: 'lamp' }], moveItemIds: ['table'], working: scene }).reason).toBe('REFERENCE_IS_TARGET');
    expect(executorEligibility({ canonicalDestination: [{ kind: 'closer', referenceId: 'zzz' }], moveItemIds: ['table'], working: scene }).reason).toBe('REFERENCE_MISSING');
  });

  it('the candidate bound is the documented 96', () => {
    expect(EXECUTOR_MAX_CANDIDATES).toBe(96);
  });
});
