import { layoutUnreachableOpenings, previousAnchorsOf, previousSurfaceBindingsOf, validateScene } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';
import { validateActionPlan } from '../../../src/ai/propose/action-plan';
import { executeActionPlan, validatePlanBudget, type PlanExecution } from '../../../src/ai/propose/plan-executor';
import { finalPhysicalSafetyGate } from '../../../src/ai/propose/save-gate';
import {
  PLAN_CASES, buildPlan, contextOf, effectContribution, intent, measureRequirements, move, planOf, posesOf, productDimsOf, roomDocumentOf, sceneOf, sizesOf, withMode,
  MIN_PROGRESS, type AuthorityEntry, type PlanCase,
} from './plan-cases';
import { footprintGap } from './geometry';
import type { MovementMode } from '../../../src/ai/propose/authoritative-intent';

/*
 * S2.3 Phase A prerequisites: movement mode (A1), final physical safety (A2), budget validation (A3). Verdicts are judged with the test-side
 * geometry of plan-cases.ts / geometry.ts, never with the executor's own numbers.
 */
const byPrefix = (prefix: string): PlanCase => PLAN_CASES.find(c => c.id.startsWith(prefix))!;
const P01 = byPrefix('P01'), P08 = byPrefix('P08'), P09 = byPrefix('P09'), P14 = byPrefix('P14'), P15 = byPrefix('P15');
const run = (c: PlanCase, opts: Parameters<typeof buildPlan>[1] = {}): PlanExecution => {
  const built = buildPlan(c, opts);
  if (!built.args) throw new Error(`${c.id}: fixture rejected (${built.refusal})`);
  return executeActionPlan(built.args);
};
const movedBy = (c: PlanCase, r: PlanExecution, id: string) => {
  const a = posesOf(sceneOf(c))[id]!, b = posesOf(r.scene)[id]!;
  return Math.hypot(b.x - a.x, b.z - a.z);
};
const budget = (maxSceneEvaluations: number) => ({ budget: { maxSceneEvaluations, maxMs: 10_000 } });

// -- A1 ----------------------------------------------------------------------------------------------------------------------------------------------
/** P15 geometry (L room; table slides 0.6 m south toward a chair 1.1 m away) with a "near the table" clause of the given mode for the chair. */
function nearCase(mode: MovementMode | undefined, opts: { chairZ?: number; table?: AuthorityEntry } = {}): PlanCase {
  const chair = intent('chair-intent', 'chair-1', 'Move the chair near the table.', { kind: 'near', referenceId: 'table-1' });
  const table = opts.table ?? intent('table-intent', 'table-1', 'Slide the coffee table 60 cm south.', { kind: 'displacement', direction: 'south', frame: 'world', distanceM: 0.6 });
  const authority = [table, mode ? withMode(chair, mode) : chair];
  const { alternative: _alternative, ...rest } = P15;
  void _alternative;
  return {
    ...rest, id: `prereq-near-${mode ?? 'default'}`, authority,
    items: P15.items.map(i => (i.id === 'chair-1' && opts.chairZ !== undefined ? { ...i, z: opts.chairZ } : i)),
    actions: [move(authority, 'move-table', 'table-intent'), move(authority, 'move-chair', 'chair-intent', { dependsOn: ['move-table'] })],
  };
}
const nearOk = (c: PlanCase, poses: ReturnType<typeof posesOf>) => measureRequirements(c, poses).find(m => m.actionId === 'move-chair')!.ok;

describe('S2.3 A1: movement mode', () => {
  it('the verification incident: "Move the chair near the table", only the table moves (cap 2) => the chair action is unmet and nothing is applicable', () => {
    const c = nearCase(undefined);
    const start = posesOf(sceneOf(c));
    expect(nearOk(c, start), 'precondition: not near at the start').toBe(false);
    const r = run(c, budget(2));
    // The relation became true only because the TABLE moved; the chair itself stayed put.
    expect(movedBy(c, r, 'chair-1')).toBeLessThan(MIN_PROGRESS);
    expect(movedBy(c, r, 'table-1')).toBeGreaterThan(0.5);
    expect(nearOk(c, posesOf(r.scene)), 'geometry alone is satisfied (this is the bug surface)').toBe(true);
    const chair = r.verdicts.find(v => v.actionId === 'move-chair')!;
    expect(chair.mode).toBe('move');
    expect(chair.status).toBe('unmet');
    expect(r.unmetActionIds).toContain('move-chair');
    expect(r.satisfiedActionIds).not.toContain('move-chair');
    expect(r.applicable).toBe(false);
    expect(r.outcome).not.toBe('satisfied');
  });

  it('the same incident with the full budget never reports the chair satisfied without the chair itself travelling', () => {
    const c = nearCase('move');
    const r = run(c);
    if (r.satisfiedActionIds.includes('move-chair')) expect(movedBy(c, r, 'chair-1')).toBeGreaterThanOrEqual(MIN_PROGRESS);
    else expect(r.applicable).toBe(false);
  });

  it("'achieve': the relation must hold at the end; no subject movement is needed", () => {
    const c = nearCase('achieve');
    const r = run(c, budget(2));
    expect(movedBy(c, r, 'chair-1')).toBeLessThan(MIN_PROGRESS);
    expect(nearOk(c, posesOf(r.scene))).toBe(true);
    expect(r.outcome).toBe('satisfied');
    expect(r.applicable).toBe(true);
    const chair = r.verdicts.find(v => v.actionId === 'move-chair')!;
    expect(chair.mode).toBe('achieve');
    expect(chair.status).toBe('satisfied');
    expect(chair.effect).toBe('unchanged');
  });

  // Chair 0.2 m below the table's edge at the start (near already), table slides 0.3 m east: the relation holds before and after.
  const maintained = (mode?: MovementMode) => nearCase(mode, {
    chairZ: 4.5, table: intent('table-intent', 'table-1', 'Slide the coffee table 30 cm east.', { kind: 'displacement', direction: 'east', frame: 'world', distanceM: 0.3 }),
  });

  it("'maintain' with a relation true at the baseline: a valid no-op", () => {
    const c = maintained('maintain');
    expect(nearOk(c, posesOf(sceneOf(c))), 'precondition: near at the start').toBe(true);
    const r = run(c);
    expect(r.outcome).toBe('satisfied');
    expect(r.applicable).toBe(true);
    expect(movedBy(c, r, 'chair-1')).toBeLessThan(MIN_PROGRESS);
    expect(nearOk(c, posesOf(r.scene))).toBe(true);
    const chair = r.verdicts.find(v => v.actionId === 'move-chair')!;
    expect(chair.mode).toBe('maintain');
    expect(chair.status).toBe('satisfied');
  });

  it("the same geometry as 'move' (default) is never a no-op: the chair is credited only if it itself travelled", () => {
    const c = maintained(undefined);
    const r = run(c);
    const credited = r.verdicts.find(v => v.actionId === 'move-chair')!.status === 'satisfied';
    expect(credited).toBe(movedBy(c, r, 'chair-1') >= MIN_PROGRESS);
    // With a single evaluation nothing can move, so the unchanged chair is unmet and the plan is not applicable.
    const frozen = run(c, budget(2));
    if (movedBy(c, frozen, 'chair-1') < MIN_PROGRESS) {
      expect(frozen.verdicts.find(v => v.actionId === 'move-chair')!.status).toBe('unmet');
      expect(frozen.applicable).toBe(false);
    }
  });

  it("'maintain' where the relation is false at the baseline: unmet, never applicable", () => {
    const c = nearCase('maintain');
    expect(nearOk(c, posesOf(sceneOf(c)))).toBe(false);
    for (const cap of [2, 400]) {
      const r = run(c, budget(cap));
      expect(r.verdicts.find(v => v.actionId === 'move-chair')!.status, `cap ${cap}`).toBe('unmet');
      expect(r.applicable, `cap ${cap}`).toBe(false);
      expect(r.outcome, `cap ${cap}`).not.toBe('satisfied');
    }
  });

  it('mixed modes inside one action: CONTRADICTORY_ACTIONS', () => {
    const base = intent('chair-intent', 'chair-1', 'Near the table and near the sofa.', { kind: 'near', referenceId: 'table-1' }, { kind: 'near', referenceId: 'sofa-1' });
    const mixed: AuthorityEntry = { ...base, intent: { ...base.intent, requirements: base.intent.requirements.map((r, i) => ('clause' in r ? { ...r, mode: i ? 'achieve' as const : 'move' as const } : r)) } };
    const c = { ...P15, authority: [mixed], actions: [move([mixed], 'move-chair', 'chair-intent')] };
    const v = validateActionPlan(planOf(c), contextOf(c));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.issues.map(i => i.code)).toContain('CONTRADICTORY_ACTIONS');
    // An action with a single explicit mode validates and carries it; an action with no mode defaults to 'move'.
    for (const [mode, expected] of [['maintain', 'maintain'], [undefined, 'move']] as const) {
      const entry = mode ? withMode(base, mode) : base;
      const cc = { ...P15, authority: [entry], actions: [move([entry], 'move-chair', 'chair-intent')] };
      const ok = validateActionPlan(planOf(cc), contextOf(cc));
      expect(ok.ok).toBe(true);
      if (ok.ok) expect(ok.moves[0]!.mode).toBe(expected);
    }
  });

  it("'achieve' / 'maintain' with closer, farther or displacement: INVALID_REQUIREMENT_BINDING", () => {
    for (const mode of ['achieve', 'maintain'] as const) {
      for (const clause of [
        { kind: 'closer', referenceId: 'table-1', amount: 'little' } as const,
        { kind: 'farther', referenceId: 'table-1', amount: 'little' } as const,
        { kind: 'displacement', direction: 'east', frame: 'world', distanceM: 0.3 } as const,
      ]) {
        const entry = withMode(intent('chair-intent', 'chair-1', 'x', clause), mode);
        const c = { ...P15, authority: [entry], actions: [move([entry], 'move-chair', 'chair-intent')] };
        const v = validateActionPlan(planOf(c), contextOf(c));
        expect(v.ok, `${mode} ${clause.kind}`).toBe(false);
        if (!v.ok) expect(v.issues.map(i => i.code), `${mode} ${clause.kind}`).toContain('INVALID_REQUIREMENT_BINDING');
      }
    }
  });

  it("the mode is part of the binding: flipping it after validation is rejected", () => {
    const built = buildPlan(nearCase('maintain'));
    const tampered = structuredClone(built.args!.validation);
    tampered.moves[1]!.mode = 'achieve';
    expect(executeActionPlan({ ...built.args!, validation: tampered }).outcome).toBe('rejected');
  });

  it('stationary / opposite-direction closer is still uncredited (mode move)', () => {
    const sizes = sizesOf(P15), start = posesOf(sceneOf(P15));
    for (const cap of [2, 5, 400]) {
      const r = run(P15, budget(cap));
      const chairDone = r.satisfiedActionIds.includes('move-chair');
      if (movedBy(P15, r, 'chair-1') < MIN_PROGRESS) expect(chairDone, `cap ${cap}`).toBe(false);
      if (chairDone) expect(effectContribution('closer', 'chair-1', 'table-1', start, posesOf(r.scene), sizes), `cap ${cap}`).toBeGreaterThanOrEqual(MIN_PROGRESS);
    }
    const away = { ...start, 'table-1': { ...start['table-1']!, z: start['table-1']!.z + 0.6 }, 'chair-1': { ...start['chair-1']!, z: start['chair-1']!.z + 0.01 } };
    expect(effectContribution('closer', 'chair-1', 'table-1', start, away, sizes)).toBeLessThan(0);
  });
});

// -- A2 ----------------------------------------------------------------------------------------------------------------------------------------------
describe('S2.3 A2: final physical safety', () => {
  const colliding = (): PlanCase => {
    const c = structuredClone(P01);
    const sofa = c.items.find(i => i.id === 'sofa-1')!;
    c.items.push({ id: 'overlapping-fixed-lamp', product: 'lamp', x: sofa.x, z: sofa.z });
    return c;
  };

  it('P01 + a fixed lamp overlapping the fixed sofa: unsafe, not applicable, not approvable, nothing moves', () => {
    const c = colliding(), sizes = sizesOf(c), start = posesOf(sceneOf(c));
    expect(footprintGap(start['overlapping-fixed-lamp']!, sizes['overlapping-fixed-lamp']!, start['sofa-1']!, sizes['sofa-1']!), 'independent overlap').toBe(0);
    const r = run(c);
    expect(r.outcome).toBe('unsafe');
    expect(r.applicable).toBe(false);
    expect(r.requiresApproval).toBe(false);
    expect(r.satisfiedActionIds).toEqual([]);
    expect(r.geometry.blockingIssues).toBeGreaterThan(0);
    expect(JSON.stringify(r.scene.items)).toBe(JSON.stringify(sceneOf(c).items));
    expect(r.refusal?.code).toBe('UNSAFE_BASELINE');
  });

  it('the control without the fixed overlap is satisfied and applicable', () => {
    const r = run(P01);
    expect(r.outcome).toBe('satisfied');
    expect(r.applicable).toBe(true);
  });

  it('P09: a supported contact (table lamp on a table that moves) is not rejected', () => {
    const r = run(P09);
    expect(r.outcome).toBe('satisfied');
    expect(r.applicable).toBe(true);
    const baseline = sceneOf(P09);
    const gate = finalPhysicalSafetyGate({
      validation: validateScene(roomDocumentOf(P09.room), r.scene, productDimsOf(), { previousAnchors: previousAnchorsOf(baseline), previousSurfaceBindings: previousSurfaceBindingsOf(baseline) }),
      unreachableOpeningIds: layoutUnreachableOpenings({ room: roomDocumentOf(P09.room), products: productDimsOf() }, r.scene),
      scene: r.scene, room: roomDocumentOf(P09.room), products: productDimsOf(),
    });
    expect(gate.passed).toBe(true);
    expect(gate.unsafeWarnings).toEqual([]);
  });

  it('finalPhysicalSafetyGate names the inherited overlap that finalSaveGate alone misses', () => {
    const c = colliding(), scene = sceneOf(c), room = roomDocumentOf(c.room), products = productDimsOf();
    const gate = finalPhysicalSafetyGate({
      validation: validateScene(room, scene, products), unreachableOpeningIds: layoutUnreachableOpenings({ room, products }, scene), scene, room, products,
    });
    expect(gate.passed).toBe(false);
    expect(gate.unsafeWarnings.some(i => i.itemIds.includes('overlapping-fixed-lamp') && i.itemIds.includes('sofa-1'))).toBe(true);
  });
});

// -- A3 ----------------------------------------------------------------------------------------------------------------------------------------------
describe('S2.3 A3: budget validation', () => {
  const baselineJson = JSON.stringify(sceneOf(P01).items);

  it.each([
    ['maxSceneEvaluations', 1.5], ['maxSceneEvaluations', NaN], ['maxSceneEvaluations', Infinity], ['maxSceneEvaluations', -1], ['maxSceneEvaluations', 0], ['maxSceneEvaluations', 1e9],
    ['maxSceneEvaluations', 2001], ['maxMs', NaN], ['maxMs', Infinity], ['maxMs', 0], ['maxMs', -5], ['maxMs', 10_001], ['maxMs', 600_000],
    ['beamWidth', 0], ['beamWidth', 33], ['beamWidth', 2.5], ['maxBacktracks', -1], ['maxBacktracks', 5], ['maxBacktracks', 0.5],
    ['maxCandidatesPerAction', 0], ['maxCandidatesPerAction', 97], ['maxJointCombinations', 0], ['maxJointCombinations', 257],
  ] as const)('%s = %s is rejected INVALID_BUDGET with zero evaluations', (field, value) => {
    expect(validatePlanBudget({ [field]: value })).toMatchObject({ ok: false, field });
    const r = run(P01, { budget: { [field]: value } });
    expect(r.outcome).toBe('rejected');
    expect(r.refusal).toEqual({ code: 'INVALID_BUDGET', detail: field });
    expect(r.trace.evaluations).toBe(0);
    expect(r.applicable).toBe(false);
    expect(r.requiresApproval).toBe(false);
    expect(JSON.stringify(r.scene.items)).toBe(baselineJson);
  });

  it('valid budgets are unchanged: boundaries accepted, defaults filled, results as before', () => {
    expect(validatePlanBudget(undefined)).toMatchObject({ ok: true });
    expect(validatePlanBudget({ maxBacktracks: 0, beamWidth: 1, maxSceneEvaluations: 2000, maxMs: 10_000, maxCandidatesPerAction: 96, maxJointCombinations: 256 })).toMatchObject({ ok: true });
    const one = run(P08, budget(1));
    expect(one.outcome).toBe('budget_exhausted');
    expect(one.trace.evaluations).toBeLessThanOrEqual(1);
    const forty = run(P08, budget(40));
    expect(forty.outcome).toBe('satisfied');
    expect(forty.trace.evaluations).toBeLessThanOrEqual(40);
    expect(forty.refusal).toBeUndefined();
  });

  it('the shared counter never exceeds the cap and the incumbent is retained when the budget runs out', () => {
    for (const cap of [1, 2, 3, 5, 8, 40]) {
      for (const c of [P01, P14]) expect(run(c, budget(cap)).trace.evaluations, `${c.id} cap ${cap}`).toBeLessThanOrEqual(cap);
    }
    const partial = run(P14, budget(2));
    expect(partial.outcome).toBe('partial');
    expect(partial.requiresApproval).toBe(true);
    expect(partial.applicable).toBe(false);
    expect(partial.unmetReason).toBe('budget_exhausted');
  });
});
