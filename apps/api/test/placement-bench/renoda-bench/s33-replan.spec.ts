import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ActionGroup } from '../../../src/ai/propose/action-plan';
import { executeActionPlan, type PlanExecution } from '../../../src/ai/propose/plan-executor';
import { alternativeOrders, replanEligible, strictlyBetter } from '../../../src/ai/propose/plan-replan';
import { footprintGap } from './geometry';
import {
  PLAN_CASES, alternativePoses, buildPlan, compareScenes, measureRequirements, move, posesOf, sceneIssues, sceneOf, sizesOf, type PlanCase,
} from './plan-cases';

/*
 * S3.3 WB: bounded geometric replanning inside the plan executor (AI_PLAN_REPLAN, passed as `replan: true`). Every claim about a returned scene is
 * judged with the independent geometry of plan-cases.ts / geometry.ts (poses, gaps, overlaps), never with the executor's own verdicts.
 * The replan fixtures are the S2.2 cases P05 / P06 under a deliberately NARROW base attempt (beam width 1, no backtracking, 2 candidates per
 * action): the base search ends without a solution although the case's hand-placed alternative is a proven feasible scene.
 */
const byId = (id: string): PlanCase => PLAN_CASES.find(c => c.id === id)!;
const NARROW = { beamWidth: 1, maxBacktracks: 0, maxCandidatesPerAction: 2, maxSceneEvaluations: 400, maxMs: 10_000 } as const;
const MARGIN = 0.04;
const run = (c: PlanCase, over: Partial<NonNullable<Parameters<typeof buildPlan>[1]>> = {}) => executeActionPlan(buildPlan(c, over).args!);
const withBudget = (c: PlanCase, budget: Record<string, number>, replan: boolean) => run(c, { budget, ...(replan ? { replan: true } : {}) });

/** Independent judgement of a returned scene: every clause measured on the returned poses, geometry safe, inventory and scope intact. */
function independentlySound(c: PlanCase, r: PlanExecution) {
  const poses = posesOf(r.scene);
  const measured = measureRequirements(c, poses);
  expect(measured.length).toBeGreaterThan(0);
  expect(measured.filter(m => !m.ok), JSON.stringify(measured)).toEqual([]);
  expect(sceneIssues(c, poses), JSON.stringify(sceneIssues(c, poses))).toEqual([]);
  const cmp = compareScenes(c, r.scene);
  expect(cmp.inventoryEqual).toBe(true);
  expect(cmp.outOfScope).toEqual([]);
  expect(cmp.supportBroken).toEqual([]);
  return poses;
}

describe('S3.3 plan-replan helpers (pure)', () => {
  const g = (id: string, dependsOn: string[] = []): ActionGroup => ({ actionIds: [id], dependsOn });
  it('alternativeOrders yields only dependency-compatible orders, never the original, deterministic, capped', () => {
    const groups = [g('a'), g('b'), g('c', ['a']), g('d', ['c', 'b'])];
    const orders = alternativeOrders(groups, new Set([3]));
    expect(orders.length).toBeGreaterThan(0);
    expect(orders.length).toBeLessThanOrEqual(6);
    const key = (o: number[]) => o.join(',');
    expect(orders.map(key)).not.toContain('0,1,2,3');
    expect(new Set(orders.map(key)).size).toBe(orders.length);
    for (const order of orders) {
      const at = (id: string) => order.indexOf(groups.findIndex(x => x.actionIds[0] === id));
      expect(order).toHaveLength(4);
      expect(at('a')).toBeLessThan(at('c'));
      expect(at('c')).toBeLessThan(at('d'));
      expect(at('b')).toBeLessThan(at('d'));
    }
    expect(alternativeOrders(groups, new Set([3]))).toEqual(orders);
  });
  it('a total dependency chain and a single group have no alternative order; independent groups have all of them', () => {
    expect(alternativeOrders([g('a'), g('b', ['a']), g('c', ['b'])], new Set([2]))).toEqual([]);
    expect(alternativeOrders([g('a')], new Set([0]))).toEqual([]);
    expect(alternativeOrders([g('a'), g('b'), g('c')], new Set()).length).toBe(5);
  });
  it('blocked groups first is the first alternative; a jointWith group is one entry (members never split)', () => {
    const joint: ActionGroup = { actionIds: ['x', 'y'], dependsOn: [] };
    const orders = alternativeOrders([g('a'), joint, g('c')], new Set([2]));
    expect(orders[0]).toEqual([2, 0, 1]);
    for (const o of orders) expect(o).toHaveLength(3);
  });
  it('replanEligible: only a not_found search or a safe partial that ended by not_found; never proofs, unsafe, spent budgets or greedy-only', () => {
    const ok = { budgetSpent: false, greedyOnly: false };
    expect(replanEligible({ outcome: 'not_found', ...ok })).toBe(true);
    expect(replanEligible({ outcome: 'partial', unmetReason: 'not_found', ...ok })).toBe(true);
    for (const outcome of ['satisfied', 'infeasible', 'unsafe', 'stale', 'unsupported', 'rejected', 'budget_exhausted', 'unresolved', 'contradictory']) expect(replanEligible({ outcome, ...ok }), outcome).toBe(false);
    expect(replanEligible({ outcome: 'partial', unmetReason: 'infeasible', ...ok })).toBe(false);
    expect(replanEligible({ outcome: 'partial', unmetReason: 'budget_exhausted', ...ok })).toBe(false);
    expect(replanEligible({ outcome: 'not_found', budgetSpent: true, greedyOnly: false })).toBe(false);
    expect(replanEligible({ outcome: 'not_found', budgetSpent: false, greedyOnly: true })).toBe(false);
  });
  it('strictlyBetter: needs MORE satisfied actions, or the SAME satisfied set with a strictly better objective key; a sideways partial never replaces', () => {
    const inc = (satisfied: string[], k: number) => ({ satisfied, key: { invalid: false, newHardIssues: k } as never });
    expect(strictlyBetter(undefined, inc([], 0))).toBe(false);
    expect(strictlyBetter(undefined, inc(['a'], 0))).toBe(true);
    expect(strictlyBetter(inc(['a'], 0), inc(['a'], 0))).toBe(false);
    expect(strictlyBetter(inc(['a', 'b'], 0), inc(['a'], 0))).toBe(false);
    expect(strictlyBetter(inc(['a'], 0), inc(['a', 'b'], 5))).toBe(true);
    expect(strictlyBetter(inc(['a'], 5), inc(['b'], 0))).toBe(false);
    expect(strictlyBetter(inc(['a'], 5), inc(['a'], 0))).toBe(true);
    expect(strictlyBetter(inc(['a'], 0), inc(['a'], 5))).toBe(false);
  });
});

describe('S3.3 flag off: the executor is unchanged', () => {
  it('every executable plan bench case (greedy and coordinated) is byte-identical to the recorded pre-S3.3 output and carries no trace.replan', () => {
    const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, 's33-replan-flagoff-baseline.json'), 'utf8')) as Record<string, unknown>;
    let compared = 0;
    for (const c of PLAN_CASES) {
      const b = buildPlan(c);
      if (b.refusal) { expect(recorded[c.id], c.id).toBe(b.refusal); continue; }
      for (const greedy of [false, true]) {
        const r = executeActionPlan({ ...buildPlan(c).args!, ...(greedy ? { greedy: true } : {}) });
        const { trace, ...rest } = r;
        const { ms: _ms, ...t } = trace;
        expect(t, c.id).not.toHaveProperty('replan');
        expect(JSON.parse(JSON.stringify({ ...rest, trace: t })), `${c.id}${greedy ? ':greedy' : ''}`).toEqual(recorded[`${c.id}${greedy ? ':greedy' : ''}`]);
        compared++;
      }
    }
    expect(compared).toBeGreaterThanOrEqual(2 * 15);
  });
  it('replan:false is the same as no flag', () => {
    const c = byId('P05-greedy-dead-end');
    const a = run(c, { budget: { ...NARROW } }), b = run(c, { budget: { ...NARROW }, replan: false });
    expect(JSON.stringify({ ...a, trace: { ...a.trace, ms: 0 } })).toBe(JSON.stringify({ ...b, trace: { ...b.trace, ms: 0 } }));
  });
});

describe('S3.3 feasible alternative: the narrow base attempt fails, the replan finds a verified scene, approval-gated', () => {
  for (const [id, frozen] of [
    ['P05-greedy-dead-end', { offEvaluations: 4, onEvaluations: 6, replanEvaluations: 2, phases: 1 }],
    ['P06-competing-space', { offEvaluations: 5, onEvaluations: 22, replanEvaluations: 17, phases: 2 }],
  ] as const) {
    describe(id, () => {
      const c = byId(id);
      it('the hand-placed alternative is a proven feasible scene (independent geometry, clearance margin)', () => {
        const poses = alternativePoses(c);
        expect(measureRequirements(c, poses).filter(m => !m.ok)).toEqual([]);
        expect(sceneIssues(c, poses, MARGIN)).toEqual([]);
        const start = posesOf(sceneOf(c));
        expect(measureRequirements(c, start).some(m => !m.ok)).toBe(true);
      });
      it('flag on but the base search succeeds with the default budget: no replan is attempted (nothing to repair)', () => {
        const r = executeActionPlan({ ...buildPlan(c).args!, replan: true });
        expect(r.outcome).toBe('satisfied');
        expect(r.trace.replan).toEqual({ attempted: false, phases: 0, evaluations: 0, improved: false });
        expect(r.applicable).toBe(true);
        expect(r.requiresApproval).toBe(false);
      });
      it('the base attempt (replan off) ends without a solution, a safe partial that is not approvable as complete', () => {
        const off = withBudget(c, NARROW, false);
        expect(off.outcome).toBe('partial');
        expect(off.unmetReason).toBe('not_found');
        expect(off.satisfiedActionIds.length).toBeLessThan(c.actions.length);
        expect(off.trace.evaluations).toBe(frozen.offEvaluations);
        expect(off.trace.budgetHit).toBeUndefined();
        const poses = posesOf(off.scene);
        expect(measureRequirements(c, poses).some(m => !m.ok)).toBe(true);
      });
      it('the replan returns a satisfied, independently verified scene that is approval-gated and marked replanned', () => {
        const off = withBudget(c, NARROW, false), on = withBudget(c, NARROW, true);
        expect(on.outcome).toBe('satisfied');
        expect(on.applicable).toBe(false);
        expect(on.requiresApproval).toBe(true);
        expect(on.satisfiedActionIds).toHaveLength(c.actions.length);
        expect(on.trace.replan).toEqual({ attempted: true, phases: frozen.phases, evaluations: frozen.replanEvaluations, improved: true });
        expect(on.trace.evaluations).toBe(frozen.onEvaluations);
        // shared budget: the replan continued from the base counter, it never restarted it
        expect(on.trace.evaluations).toBe(off.trace.evaluations + on.trace.replan!.evaluations);
        expect(on.trace.evaluations).toBeLessThanOrEqual(NARROW.maxSceneEvaluations);
        independentlySound(c, on);
        // the replan found a scene the base attempt never produced
        expect(JSON.stringify(on.scene.items)).not.toBe(JSON.stringify(off.scene.items));
      });
      it('deterministic, and the result is stable when run twice', () => {
        const a = withBudget(c, NARROW, true), b = withBudget(c, NARROW, true);
        expect(JSON.stringify(a.scene)).toBe(JSON.stringify(b.scene));
        expect(a.trace.replan).toEqual(b.trace.replan);
      });
    });
  }

  it('P05: the alternative DEPENDENCY-COMPATIBLE ORDER is what succeeds (phase 1); the chair is placed first and the table around it, measured independently', () => {
    const c = byId('P05-greedy-dead-end');
    const on = withBudget(c, NARROW, true);
    expect(on.trace.replan!.phases).toBe(1);
    const poses = independentlySound(c, on);
    const sizes = sizesOf(c);
    // table strictly between sofa and TV along the axis, chair exactly 1.5 m north, neither overlapping the other
    expect(poses['table-1']!.x).toBeGreaterThan(poses['sofa-1']!.x);
    expect(poses['table-1']!.x).toBeLessThan(poses['tv-1']!.x);
    expect(Math.abs(poses['chair-1']!.z - (4.5 - 1.5))).toBeLessThanOrEqual(0.015);
    expect(footprintGap(poses['table-1']!, sizes['table-1']!, poses['chair-1']!, sizes['chair-1']!)).toBeGreaterThan(0);
  });

  it('P06 (crowded: two chairs competing for one stretch): one alternative order is tried and fails, widened candidates for the BLOCKED actions then succeed (phases 2)', () => {
    const c = byId('P06-competing-space');
    const on = withBudget(c, NARROW, true);
    expect(on.trace.replan!.phases).toBe(2);
    const poses = independentlySound(c, on);
    const sizes = sizesOf(c);
    expect(footprintGap(poses['chair-1']!, sizes['chair-1']!, poses['chair-2']!, sizes['chair-2']!)).toBeGreaterThan(0);
    // both chairs sit between sofa (x 1.2) and TV (x 4.05) within the 0.10 m lateral allowance of the axis z = 3
    for (const id of ['chair-1', 'chair-2']) { expect(poses[id]!.x).toBeGreaterThan(1.2); expect(poses[id]!.x).toBeLessThan(4.05); expect(Math.abs(poses[id]!.z - 3.0)).toBeLessThanOrEqual(0.1 + 1e-6); }
  });

  it('a plan with a total dependency chain has no alternative order: only the widening phases run, and the result is still independently verified or untouched', () => {
    const base = byId('P06-competing-space');
    const c: PlanCase = { ...base, id: 'P06-chain', actions: [move(base.authority, 'move-a-chair', 'a-chair-intent'), move(base.authority, 'move-b-chair', 'b-chair-intent', { dependsOn: ['move-a-chair'] })] };
    const off = withBudget(c, NARROW, false), on = withBudget(c, NARROW, true);
    expect(alternativeOrders(buildPlan(c).args!.validation.groups, new Set([1]))).toEqual([]);
    expect(on.satisfiedActionIds.length).toBeGreaterThanOrEqual(off.satisfiedActionIds.length);
    if (on.trace.replan!.improved) { independentlySound(c, on); expect(on.requiresApproval).toBe(true); expect(on.applicable).toBe(false); }
    else expect(JSON.stringify(on.scene)).toBe(JSON.stringify(off.scene));
    expect(on.trace.replan!.phases).toBeLessThanOrEqual(2);
  });
});

describe('S3.3 trigger: no replan for proof, refusal or unsafe', () => {
  const notAttempted = (r: PlanExecution) => expect(r.trace.replan).toEqual({ attempted: false, phases: 0, evaluations: 0, improved: false });
  it('proven infeasibility (P10 impossible distances, P12 one proven-infeasible action): no replan attempted and not one extra evaluation', () => {
    for (const id of ['P10-impossible', 'P12-partial']) {
      const c = byId(id);
      for (const budget of [undefined, NARROW] as const) {
        const off = run(c, budget ? { budget: { ...budget } } : {}), on = run(c, { ...(budget ? { budget: { ...budget } } : {}), replan: true });
        notAttempted(on);
        expect(on.trace.evaluations, id).toBe(off.trace.evaluations);
        expect(on.outcome).toBe(off.outcome);
        expect(JSON.stringify(on.scene)).toBe(JSON.stringify(off.scene));
        expect(on.refusal?.code).not.toBe('REPLAN_EXHAUSTED');
      }
    }
    expect(run(byId('P10-impossible')).outcome).toBe('infeasible');
    expect(run(byId('P12-partial')).unmetReason).toBe('infeasible');
  });
  it('a stale revision (current version moved, scene changed) is refused with zero evaluations and never replanned', () => {
    for (const id of ['P13b-stale-current-version', 'P13c-stale-scene-changed']) {
      const r = executeActionPlan({ ...buildPlan(byId(id)).args!, replan: true });
      expect(r.outcome).toBe('stale');
      expect(r.trace.evaluations).toBe(0);
      notAttempted(r);
    }
  });
  it('validation refusals (stale plan version, unsupported, unresolved, contradictory, unordered reference) never reach the executor, so nothing can replan them', () => {
    const expected: Record<string, string> = { 'P13a-stale-plan-version': 'stale', 'P11a-unsupported': 'unsupported', 'P11b-unresolved': 'unresolved', 'P11c-contradictory': 'contradictory', 'P11d-unordered-reference': 'rejected' };
    for (const [id, outcome] of Object.entries(expected)) expect(buildPlan(byId(id), { replan: true }).refusal, id).toBe(outcome);
  });
  it('an unsafe baseline (a fixed lamp overlapping the fixed sofa) is refused UNSAFE_BASELINE with one evaluation and never replanned', () => {
    const base = byId('P01-independent-two');
    const sofa = base.items.find(i => i.id === 'sofa-1')!;
    const c: PlanCase = { ...base, items: [...base.items, { id: 'overlapping-fixed-lamp', product: 'lamp', x: sofa.x, z: sofa.z }] };
    const off = run(c), on = executeActionPlan({ ...buildPlan(c).args!, replan: true });
    expect(on.outcome).toBe('unsafe');
    expect(on.refusal?.code).toBe('UNSAFE_BASELINE');
    expect(on.trace.evaluations).toBe(off.trace.evaluations);
    notAttempted(on);
    expect(JSON.stringify(on.scene.items)).toBe(JSON.stringify(sceneOf(c).items));
  });
  it('a satisfied base result is never replanned and stays applicable', () => {
    for (const id of ['P01-independent-two', 'P02-dependent-final-pose', 'P07-swap']) {
      const r = executeActionPlan({ ...buildPlan(byId(id)).args!, replan: true });
      expect(r.outcome, id).toBe('satisfied');
      expect(r.applicable, id).toBe(true);
      expect(r.requiresApproval, id).toBe(false);
      notAttempted(r);
    }
  });
});

describe('S3.3 shared budget and incumbent preservation', () => {
  const c = byId('P06-competing-space');
  const off = withBudget(c, NARROW, false);
  it('the replan consumes what remains of the SAME evaluation budget: it stops at the cap, the incumbent is preserved, evaluations never exceed the budget', () => {
    for (const headroom of [0, 1, 2, 4, 8, 12]) {
      const budget = { ...NARROW, maxSceneEvaluations: off.trace.evaluations + headroom };
      const r = withBudget(c, budget, true);
      expect(r.trace.evaluations, `headroom ${headroom}`).toBeLessThanOrEqual(budget.maxSceneEvaluations);
      expect(r.trace.replan!.evaluations).toBeLessThanOrEqual(headroom);
      // never worse than the base incumbent
      expect(r.satisfiedActionIds.length).toBeGreaterThanOrEqual(off.satisfiedActionIds.length);
      if (!r.trace.replan!.improved) {
        expect(JSON.stringify(r.scene), `headroom ${headroom}`).toBe(JSON.stringify(withBudget(c, budget, false).scene));
        expect(r.applicable).toBe(false);
      }
    }
    const exact = withBudget(c, { ...NARROW, maxSceneEvaluations: off.trace.evaluations }, true);
    expect(exact.trace.replan!.attempted).toBe(false);
    const small = withBudget(c, { ...NARROW, maxSceneEvaluations: off.trace.evaluations + 4 }, true);
    expect(small.trace.replan!.attempted).toBe(true);
    expect(small.trace.replan!.improved).toBe(false);
    expect(small.trace.budgetHit).toBe('maxSceneEvaluations');
    expect(small.trace.evaluations).toBe(off.trace.evaluations + 4);
    // base decision untouched by the failed replan
    const smallOff = withBudget(c, { ...NARROW, maxSceneEvaluations: off.trace.evaluations + 4 }, false);
    expect(small.outcome).toBe(smallOff.outcome);
    expect(small.satisfiedActionIds).toEqual(smallOff.satisfiedActionIds);
  });
  it('a budget spent by the base search is not given a fresh one: budget_exhausted stays budget_exhausted with no replan', () => {
    const p14 = byId('P14-budget-exhausted');
    const a = run(p14), b = executeActionPlan({ ...buildPlan(p14).args!, replan: true });
    expect(a.outcome).toBe('budget_exhausted');
    expect(b.outcome).toBe('budget_exhausted');
    expect(b.trace.evaluations).toBe(a.trace.evaluations);
    expect(b.trace.replan).toEqual({ attempted: false, phases: 0, evaluations: 0, improved: false });
  });
  it('a replan that finds nothing ends with the base result and (for a no-scene outcome) REPLAN_EXHAUSTED, without changing the outcome category', () => {
    // one candidate and one evaluation of headroom: the narrow base finds nothing safe at all on P06
    const tight = { ...NARROW, maxCandidatesPerAction: 1 };
    const offT = withBudget(c, tight, false), onT = withBudget(c, tight, true);
    expect(onT.outcome).toBe(offT.outcome);
    expect(onT.satisfiedActionIds.length).toBeGreaterThanOrEqual(offT.satisfiedActionIds.length);
    if (!onT.trace.replan!.improved && (onT.outcome === 'not_found' || onT.outcome === 'budget_exhausted')) expect(onT.refusal?.code).toBe('REPLAN_EXHAUSTED');
  });
  it('a replan never returns a worse scene: over a sweep of budgets the replanned result has at least as many satisfied actions, and is untouched when not improved', () => {
    let improvedRuns = 0;
    for (const id of ['P04-joint', 'P05-greedy-dead-end', 'P06-competing-space', 'P07-swap', 'P09-protected-supported']) {
      const cs = byId(id);
      for (const cand of [1, 2, 3]) for (const width of [1, 2]) {
        const budget = { ...NARROW, maxCandidatesPerAction: cand, beamWidth: width };
        const a = withBudget(cs, budget, false), b = withBudget(cs, budget, true);
        expect(b.satisfiedActionIds.length, `${id} ${cand}/${width}`).toBeGreaterThanOrEqual(a.satisfiedActionIds.length);
        expect(b.trace.evaluations).toBeLessThanOrEqual(budget.maxSceneEvaluations);
        if (b.trace.replan!.improved) {
          improvedRuns++;
          expect(b.satisfiedActionIds.length).toBeGreaterThanOrEqual(a.satisfiedActionIds.length);
          expect(b.applicable).toBe(false);
          expect(b.requiresApproval).toBe(true);
          if (b.outcome === 'satisfied') independentlySound(cs, b);
        } else {
          expect(JSON.stringify(b.scene), `${id} ${cand}/${width}`).toBe(JSON.stringify(a.scene));
          expect(b.outcome).toBe(a.outcome);
          expect(b.applicable).toBe(a.applicable);
        }
      }
    }
    expect(improvedRuns).toBeGreaterThan(0);
  });
});
