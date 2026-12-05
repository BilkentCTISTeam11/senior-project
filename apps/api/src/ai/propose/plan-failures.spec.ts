import { describe, expect, it } from 'vitest';
import { RECOVERY_REASONS } from './semantic-contract';
import { FAILURE_CATEGORIES, FAILURE_CATEGORY_OF_CODE, failureCategoryOf, failureOfCode, planFailuresOf, PLAN_FAILURES_MAX } from './plan-failures';

describe('plan failure taxonomy (table driven, no new detection)', () => {
  it('every code maps to a known category and every category is reachable from some code', () => {
    for (const [code, category] of Object.entries(FAILURE_CATEGORY_OF_CODE)) expect(FAILURE_CATEGORIES, code).toContain(category);
    const reached = new Set(Object.values(FAILURE_CATEGORY_OF_CODE));
    for (const category of FAILURE_CATEGORIES) expect(reached.has(category), category).toBe(true);
  });
  it('S3.3: a replan that ended without a better verified scene is search exhaustion', () => {
    expect(failureCategoryOf('REPLAN_EXHAUSTED')).toBe('search_exhaustion');
    expect(planFailuresOf({ outcome: 'not_found', refusal: { code: 'REPLAN_EXHAUSTED' } })).toEqual([{ category: 'search_exhaustion', code: 'REPLAN_EXHAUSTED' }]);
  });
  it('covers every S1 recovery reason', () => {
    for (const reason of RECOVERY_REASONS) expect(failureCategoryOf(reason), reason).toBeDefined();
  });
  it('maps the HTTP-level refusal codes the integrity layer raises (helper for the service)', () => {
    expect(failureOfCode('VERSION_CONFLICT')).toEqual({ category: 'revision_conflict', code: 'VERSION_CONFLICT' });
    expect(failureOfCode('SCENE_STALE')).toMatchObject({ category: 'revision_conflict' });
    expect(failureOfCode('PLAN_STALE')).toMatchObject({ category: 'revision_conflict' });
    expect(failureOfCode('COMPOSITION_MEMBER_UNSUPPORTED', { detail: 'kitchen-1' })).toEqual({ category: 'unsupported', code: 'COMPOSITION_MEMBER_UNSUPPORTED', detail: 'kitchen-1' });
    expect(failureOfCode('USER_REQUEST_MISMATCH')).toMatchObject({ category: 'integration_conflict' });
    expect(failureOfCode('NOT_A_PLAN_CODE')).toBeUndefined();
  });

  it('missing_requirement: a dropped requirement, a missing destination, an unverified row, a deferred residual', () => {
    expect(planFailuresOf({ outcome: 'rejected', refusal: { code: 'DROPPED_REQUIREMENT' } })[0]).toMatchObject({ category: 'missing_requirement' });
    expect(planFailuresOf({ outcome: 'partial', residual: [{ text: 'paint the wall', status: 'deferred' }] })).toEqual([{ category: 'missing_requirement', code: 'RESIDUAL_DEFERRED', detail: 'paint the wall' }]);
    expect(planFailuresOf({ outcome: 'partial', actions: [{ actionId: 'a1', status: 'unmet', requirements: [{ id: 'extra:1', source: 'user_extra', status: 'unverified' }] }] })[0]).toMatchObject({ category: 'missing_requirement', actionId: 'a1', requirementId: 'extra:1' });
  });
  it('wrong_target / wrong_reference', () => {
    expect(planFailuresOf({ outcome: 'unresolved', refusal: { code: 'UNRESOLVED_ACTION' } })[0]!.category).toBe('wrong_target');
    expect(planFailuresOf({ outcome: 'unresolved', refusal: { code: 'AMBIGUOUS_REFERENCE' } })[0]!.category).toBe('wrong_target');
    expect(planFailuresOf({ outcome: 'unresolved', refusal: { code: 'MISSING_REFERENCE' } })[0]!.category).toBe('wrong_reference');
    expect(planFailuresOf({ outcome: 'rejected', refusal: { code: 'UNORDERED_REFERENCE' } })[0]!.category).toBe('wrong_reference');
  });
  it('quantity_mismatch / direction_mismatch (veto reasons and model attribution)', () => {
    expect(planFailuresOf({ outcome: 'rejected', recoveryReason: 'MISSING_QUANTITY' })[0]!.category).toBe('quantity_mismatch');
    const attributed = planFailuresOf({ outcome: 'partial', attribution: [{ actionId: 'a1', quantity: 'model_attributed', direction: 'model_attributed' }, { actionId: 'a2', quantity: 'source_verified', direction: 'none' }] });
    expect(attributed).toEqual([{ category: 'quantity_mismatch', code: 'QUANTITY_MODEL_ATTRIBUTED', actionId: 'a1' }, { category: 'direction_mismatch', code: 'DIRECTION_MODEL_ATTRIBUTED', actionId: 'a1' }]);
  });
  it('unsupported (operation and residual) / contradiction (guards, contradictory actions, prohibition)', () => {
    expect(planFailuresOf({ outcome: 'unsupported', refusal: { code: 'UNSUPPORTED_OPERATION' } })[0]!.category).toBe('unsupported');
    expect(planFailuresOf({ outcome: 'partial', residual: [{ text: 'corner', status: 'unsupported' }] })[0]!.category).toBe('unsupported');
    expect(planFailuresOf({ outcome: 'contradictory', refusal: { code: 'CONTRADICTORY_ACTIONS' } })[0]!.category).toBe('contradiction');
    expect(planFailuresOf({ outcome: 'rejected', recoveryReason: 'PROHIBITED_BY_USER' })[0]!.category).toBe('contradiction');
    expect(planFailuresOf({ outcome: 'partial', actions: [{ actionId: 'a1', status: 'unmet', requirements: [{ id: 'keep:1', source: 'keep', status: 'unmet' }] }] })[0]).toMatchObject({ category: 'contradiction', code: 'GUARD_BREACHED' });
  });
  it('physical_infeasibility / search_exhaustion (executor outcomes, unmet reasons, post-checks)', () => {
    expect(planFailuresOf({ outcome: 'infeasible', unmetReason: 'infeasible' })[0]!.category).toBe('physical_infeasibility');
    expect(planFailuresOf({ outcome: 'partial', unmetReason: 'not_found' })[0]!.category).toBe('search_exhaustion');
    expect(planFailuresOf({ outcome: 'budget_exhausted', refusal: { code: 'BUDGET_EXHAUSTED' } })[0]!.category).toBe('search_exhaustion');
    expect(planFailuresOf({ outcome: 'unsafe', refusal: { code: 'POST_PHYSICAL_SAFETY' } })[0]!.category).toBe('physical_infeasibility');
    expect(planFailuresOf({ outcome: 'infeasible' })[0]).toEqual({ category: 'physical_infeasibility', code: 'INFEASIBLE' });
  });
  it('integration_conflict / revision_conflict', () => {
    expect(planFailuresOf({ outcome: 'rejected', refusal: { code: 'EDITOR_MERGE_UNSUPPORTED' } })[0]!.category).toBe('integration_conflict');
    expect(planFailuresOf({ outcome: 'stale', refusal: { code: 'STALE_REVISION' } })[0]!.category).toBe('revision_conflict');
    expect(planFailuresOf({ outcome: 'stale' })[0]!.category).toBe('revision_conflict');
  });
  it('a clean satisfied plan has no failures; failures are deduplicated and capped', () => {
    expect(planFailuresOf({ outcome: 'satisfied', actions: [{ actionId: 'a1', status: 'satisfied', requirements: [{ id: 'destination:1', source: 'canonical', status: 'satisfied' }] }] })).toEqual([]);
    const many = planFailuresOf({ outcome: 'partial', actions: Array.from({ length: 8 }, (_, i) => ({ actionId: `a${i}`, status: 'unmet', requirements: [{ id: 'r1', source: 'canonical', status: 'unmet' }, { id: 'r2', source: 'canonical', status: 'infeasible' }, { id: 'r3', source: 'canonical', status: 'unmet' }] })) });
    expect(many.length).toBe(PLAN_FAILURES_MAX);
    expect(new Set(many.map((f) => `${f.code}|${f.actionId}|${f.requirementId}`)).size).toBe(many.length);
  });
});

describe('S3.1 review fixes (Opus)', () => {
  it('residual failures come first and are never crowded out by per-action rows; a stated number nobody carries is QUANTITY_NOT_CARRIED', () => {
    const rows = Array.from({ length: PLAN_FAILURES_MAX + 4 }, (_, i) => ({ id: `r${i}`, source: 'canonical', status: 'unmet' }));
    const out = planFailuresOf({ outcome: 'partial', actions: [{ actionId: 'a1', status: 'unmet', requirements: rows }], residual: [{ text: 'paint the wall', status: 'deferred' }], quantityNotCarried: true });
    expect(out).toHaveLength(PLAN_FAILURES_MAX);
    expect(out[0]).toMatchObject({ code: 'RESIDUAL_DEFERRED', category: 'missing_requirement' });
    expect(out[1]).toMatchObject({ code: 'QUANTITY_NOT_CARRIED', category: 'missing_requirement' });
  });
});
