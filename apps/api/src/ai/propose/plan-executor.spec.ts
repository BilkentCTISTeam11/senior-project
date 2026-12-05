import { evaluateDestination, type ProductDims, type SpatialDestination } from '@keyif/scene-engine';
import { RoomDocumentSchema, emptyScene, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { validateActionPlan } from './action-plan';
import { arrangeIntentOf } from './arrange-intent';
import { authoritativeIntentOf } from './authoritative-intent';
import { preservationPolicyOf, completenessOf } from './candidate-pool';
import { executeActionPlan, refusedPlanOutcome, type PlanExecutionArgs } from './plan-executor';
import { graphEntitiesOf } from './relation-graph';

/*
 * S2.2 W1 unit tests: a 7 x 5 m room, a TV unit on the east wall, a table, a chair, a floor lamp and a sofa. Offline, no model, no DB.
 * Recipe (same as the pipeline): validateActionPlan -> arrangeIntentOf + preservationPolicyOf(moveItemIds = every plan target, implicitNear
 * false) -> graphEntitiesOf / completenessOf -> executeActionPlan.
 */
const DIMS: Record<string, [number, number, number]> = {
  tv: [1.6, 0.4, 0.5], sofa: [2.0, 0.9, 0.85], table: [1.0, 0.6, 0.4], chair: [0.8, 0.8, 0.9], lamp: [0.4, 0.4, 1.6],
};
const H = Math.PI / 2;
const room = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7, floorPolygon: [[0, 0], [7, 0], [7, 5], [0, 5]],
  openings: [
    { id: 'door', type: 'DOOR', wallIndex: 3, offset: 0.3, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' },
    { id: 'window', type: 'WINDOW', wallIndex: 2, offset: 3.2, width: 1.4, height: 1.2, sillHeight: 0.9, swing: 'NONE' },
  ],
});
const products = new Map<string, ProductDims>(Object.entries(DIMS).map(([key, [width, depth, height]]) =>
  [key, { productId: key, width, depth, height, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'] } as ProductDims]));
const placed = (id: string, productId: string, x: number, z: number, rotationY = 0): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 2, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL' }) as PlacedItem;
const scene = (): SceneDocument => ({
  ...emptyScene('00000000-0000-4000-8000-000000000001'),
  items: [placed('tv-1', 'tv', 6.8, 2.5, -H), placed('sofa-1', 'sofa', 1.3, 2.5, H), placed('table-1', 'table', 4.2, 2.5, H),
    placed('chair-1', 'chair', 3.9, 0.9), placed('lamp-1', 'lamp', 5.6, 4.3)],
});

const designId = '00000000-0000-4000-8000-000000000002';
const baseVersion = 3;
const entry = (id: string, targetId: string, brief: string, ...canonicalDestination: SpatialDestination[]) =>
  ({ id, intent: authoritativeIntentOf({ brief, moveItemIds: [targetId], canonicalDestination }) });
const move = (id: string, targetId: string, intentId: string, extra: object = {}) =>
  ({ id, kind: 'move' as const, targetId, requirements: [{ intentId, requirementId: 'destination:1' }], ...extra });

function setup(authority: ReturnType<typeof entry>[], actions: object[], opts: Partial<PlanExecutionArgs> = {}) {
  const baseline = scene();
  const targets = authority.flatMap(a => a.intent.targets);
  const lockedIds = new Set(baseline.items.map(i => i.id).filter(id => !targets.includes(id)));
  const scopeIds = new Set(targets);
  const validation = validateActionPlan({ designId, baseVersion, actions }, { designId, baseVersion, authority, arrange: { baseline, scopeIds, lockedIds } });
  if (!validation.ok) throw new Error(JSON.stringify(validation.issues));
  const instances = targets.map(requestId => ({
    requestId, productId: baseline.items.find(i => i.id === requestId)!.productId, primaryAnchor: 'FLOOR' as const,
    moved: baseline.items.find(i => i.id === requestId)!, keep: false, userPinned: false, priority: 1,
  }));
  const intent = arrangeIntentOf({ mode: 'PLACE_ONLY', allowMoveManual: true, working: baseline, moveItemIds: targets }, instances);
  const base = preservationPolicyOf(intent, { moveItemIds: targets });
  const policy = base.targeted ? { ...base, targeted: { ...base.targeted, implicitNear: false } } : base;
  const args: PlanExecutionArgs = {
    validation, currentVersion: baseVersion, currentScene: baseline, room, products, baseline, intent, policy,
    entities: graphEntitiesOf(baseline, instances), completeness: completenessOf(instances), ...opts,
  };
  return { args, baseline };
}
const posOf = (s: SceneDocument, id: string) => s.items.find(i => i.id === id)!.position;

const closerTv: SpatialDestination = { kind: 'closer', referenceId: 'tv-1', amount: 'little' };
const east: SpatialDestination = { kind: 'displacement', direction: 'east', frame: 'world', distanceM: 0.3 };
const nearTable: SpatialDestination = { kind: 'near', referenceId: 'table-1' };

describe('S2.2 plan executor', () => {
  it('single action: the S1 fast path, verified and applicable', () => {
    const { args, baseline } = setup([entry('lamp', 'lamp-1', 'lamp closer to the TV', closerTv)], [move('m-lamp', 'lamp-1', 'lamp')]);
    const result = executeActionPlan(args);
    expect(result.trace.strategy).toBe('fast');
    expect(result.outcome).toBe('satisfied');
    expect(result.applicable).toBe(true);
    expect(result.satisfiedActionIds).toEqual(['m-lamp']);
    expect(posOf(result.scene, 'lamp-1')).not.toEqual(posOf(baseline, 'lamp-1'));
    expect(posOf(result.scene, 'tv-1')).toEqual(posOf(baseline, 'tv-1'));
  });

  it('two independent actions: both satisfied, everything else untouched, input scene unmodified', () => {
    const { args, baseline } = setup(
      [entry('lamp', 'lamp-1', 'lamp closer to the TV', closerTv), entry('chair', 'chair-1', 'chair 30 cm east', east)],
      [move('m-lamp', 'lamp-1', 'lamp'), move('m-chair', 'chair-1', 'chair')]);
    const snapshot = structuredClone(baseline);
    const result = executeActionPlan(args);
    expect(result.outcome).toBe('satisfied');
    expect([...result.satisfiedActionIds].sort()).toEqual(['m-chair', 'm-lamp']);
    expect(result.unmetActionIds).toEqual([]);
    for (const id of ['tv-1', 'sofa-1', 'table-1']) expect(posOf(result.scene, id)).toEqual(posOf(baseline, id));
    expect(posOf(result.scene, 'chair-1').x).toBeCloseTo(baseline.items.find(i => i.id === 'chair-1')!.position.x + 0.3, 2);
    expect(baseline).toEqual(snapshot);
  });

  it('dependent action: the chair is checked against the table FINAL pose', () => {
    const { args } = setup(
      [entry('table', 'table-1', 'table closer to the TV', closerTv), entry('chair', 'chair-1', 'chair near the table', nearTable)],
      [move('m-table', 'table-1', 'table'), move('m-chair', 'chair-1', 'chair', { dependsOn: ['m-table'] })]);
    const result = executeActionPlan(args);
    expect(result.outcome).toBe('satisfied');
    expect(result.satisfiedActionIds).toHaveLength(2);
    expect(result.verdicts.every(v => v.status === 'satisfied')).toBe(true);
    expect(result.trace.groups).toBe(2);
  });

  it('is deterministic and the greedy flag runs only the greedy baseline', () => {
    const build = (greedy?: boolean) => setup(
      [entry('table', 'table-1', 'table closer to the TV', closerTv), entry('chair', 'chair-1', 'chair near the table', nearTable)],
      [move('m-table', 'table-1', 'table'), move('m-chair', 'chair-1', 'chair', { dependsOn: ['m-table'] })], greedy ? { greedy } : {}).args;
    const a = executeActionPlan(build()), b = executeActionPlan(build());
    expect({ ...a, trace: { ...a.trace, ms: 0 } }).toEqual({ ...b, trace: { ...b.trace, ms: 0 } });
    expect(executeActionPlan(build(true)).trace.strategy).toBe('greedy');
  });

  it('a greedy result that is satisfied and safe at every committed step is returned as is (no beam): chair between sofa and TV, lamp closer', () => {
    // Greedy commits only intermediate scenes without new unsafe issues (BLOCK or ITEM_OVERLAP); beam rescues are covered by RenodaBench P04-P07.
    const build = (greedy?: boolean) => setup(
      [entry('chair', 'chair-1', 'chair between the sofa and the TV', { kind: 'between', referenceId: 'sofa-1', otherReferenceId: 'tv-1' }),
        entry('lamp', 'lamp-1', 'lamp closer to the TV', closerTv)],
      [move('m-chair', 'chair-1', 'chair'), move('m-lamp', 'lamp-1', 'lamp')], greedy ? { greedy } : {}).args;
    const greedyOnly = executeActionPlan(build(true));
    expect(greedyOnly.trace.strategy).toBe('greedy');
    const full = executeActionPlan(build());
    expect(full.outcome).toBe('satisfied');
    expect(full.trace.strategy).toBe(greedyOnly.outcome === 'satisfied' ? 'greedy' : 'beam');
    expect(full.geometry).toMatchObject({ newHardIssues: 0, unreachableOpeningIds: [] });
  });

  it('joint pair: the table must be near the chair FINAL pose while the chair moves 1 m west (chained expansion, original-anchored)', () => {
    const west: SpatialDestination = { kind: 'displacement', direction: 'west', frame: 'world', distanceM: 1 };
    const { args, baseline } = setup(
      [entry('chair', 'chair-1', 'chair 1 m west', west), entry('table', 'table-1', 'table near the chair', { kind: 'near', referenceId: 'chair-1' })],
      [move('m-chair', 'chair-1', 'chair', { jointWith: ['m-table'] }), move('m-table', 'table-1', 'table', { jointWith: ['m-chair'] })]);
    const result = executeActionPlan(args);
    expect(result.outcome).toBe('satisfied');
    expect(result.trace.groups).toBe(1);
    const chair = result.scene.items.find(i => i.id === 'chair-1')!;
    expect(baseline.items.find(i => i.id === 'chair-1')!.position.x - chair.position.x).toBeCloseTo(1, 1);
    const ctx = { room, products, baseline, completeness: args.completeness,
      targetRelations: [{ item: 'table-1', destination: [{ kind: 'near' as const, referenceId: 'chair-1' }] }], targetZones: [] };
    expect(evaluateDestination(ctx, result.scene, 'table-1').status).toBe('satisfied');
  });

  it('an impossible distance is infeasible (evaluator verdict) and returns the baseline', () => {
    const { args, baseline } = setup([entry('lamp', 'lamp-1', 'lamp 50 m from the TV', { kind: 'distance', referenceId: 'tv-1', distanceM: 50 })],
      [move('m-lamp', 'lamp-1', 'lamp')]);
    const result = executeActionPlan(args);
    expect(result.outcome).toBe('infeasible');
    expect(result.applicable).toBe(false);
    expect(result.scene).toEqual(baseline);
  });

  it('one feasible and one infeasible action: partial, approval required, never applicable', () => {
    const { args } = setup(
      [entry('chair', 'chair-1', 'chair 30 cm east', east),
        entry('lamp', 'lamp-1', 'lamp 50 m from the TV', { kind: 'distance', referenceId: 'tv-1', distanceM: 50 })],
      [move('m-chair', 'chair-1', 'chair'), move('m-lamp', 'lamp-1', 'lamp')]);
    const result = executeActionPlan(args);
    expect(result.outcome).toBe('partial');
    expect(result.requiresApproval).toBe(true);
    expect(result.applicable).toBe(false);
    expect(result.unmetReason).toBe('infeasible');
    expect(result.satisfiedActionIds).toEqual(['m-chair']);
    expect(result.unmetActionIds).toEqual(['m-lamp']);
  });

  it('a scene count budget stops the search and is recorded', () => {
    const { args } = setup(
      [entry('table', 'table-1', 'table closer to the TV', closerTv), entry('chair', 'chair-1', 'chair near the table', nearTable)],
      [move('m-table', 'table-1', 'table'), move('m-chair', 'chair-1', 'chair', { dependsOn: ['m-table'] })], { budget: { maxSceneEvaluations: 2 } });
    const result = executeActionPlan(args);
    expect(result.trace.budgetHit).toBe('maxSceneEvaluations');
    expect(result.applicable).toBe(false);
    expect(result.outcome === 'budget_exhausted' || result.outcome === 'partial').toBe(true);
  });

  it('refuses a stale version or a changed scene without touching it, and a policy that does not cover the plan', () => {
    const { args, baseline } = setup([entry('lamp', 'lamp-1', 'lamp closer to the TV', closerTv)], [move('m-lamp', 'lamp-1', 'lamp')]);
    expect(executeActionPlan({ ...args, currentVersion: 4 })).toMatchObject({ outcome: 'stale', scene: baseline, applicable: false });
    const drifted = { ...baseline, items: baseline.items.map(i => (i.id === 'sofa-1' ? { ...i, position: { ...i.position, x: 1.4 } } : i)) };
    expect(executeActionPlan({ ...args, currentScene: drifted }).outcome).toBe('stale');
    expect(executeActionPlan({ ...args, policy: { ...args.policy, scope: new Set<string>() } }).outcome).toBe('rejected');
  });

  it('maps validation refusals to outcomes', () => {
    expect(refusedPlanOutcome({ ok: false, issues: [{ code: 'STALE_REVISION' }] })).toBe('stale');
    expect(refusedPlanOutcome({ ok: false, issues: [{ code: 'UNSUPPORTED_OPERATION' }, { code: 'UNRESOLVED_ACTION' }] })).toBe('unsupported');
    expect(refusedPlanOutcome({ ok: false, issues: [{ code: 'CONTRADICTORY_ACTIONS' }] })).toBe('contradictory');
    expect(refusedPlanOutcome({ ok: false, issues: [{ code: 'UNRESOLVED_ACTION' }] })).toBe('unresolved');
    expect(refusedPlanOutcome({ ok: false, issues: [{ code: 'DUPLICATE_ID' }] })).toBe('rejected');
  });
});
