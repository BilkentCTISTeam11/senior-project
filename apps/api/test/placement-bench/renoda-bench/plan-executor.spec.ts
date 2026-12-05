import * as fs from 'node:fs';
import type { SceneDocument } from '@keyif/scene-schema';
import { afterAll, describe, expect, it } from 'vitest';
import { validateActionPlan } from '../../../src/ai/propose/action-plan';
import { arrangeIntentOf } from '../../../src/ai/propose/arrange-intent';
import { completenessOf, preservationPolicyOf } from '../../../src/ai/propose/candidate-pool';
import { executeActionPlan, refusedPlanOutcome, type PlanExecution, type PlanExecutionArgs } from '../../../src/ai/propose/plan-executor';
import { graphEntitiesOf } from '../../../src/ai/propose/relation-graph';
import {
  PLAN_CASES, productDimsOf, roomDocumentOf, scopeOf, alternativePoses, compareScenes, contextOf, measureRequirements, planOf, posesOf, sceneIssues, sceneOf, sceneWithPoses, sizesOf, type PlanCase,
} from './plan-cases';
import { roomDiagonal, footprintGap, rectOf, convexDistance } from './geometry';

/*
 * S2.2 W2. PHASE A (below): the fixtures are valid, the starting scenes are clean, the requests are not already met, and every known-feasible
 * alternative (cases 5/6/7 and the others that carry one) is PROVEN with independent geometry. The alternative is a test-side proof only.
 */
const byId = (id: string): PlanCase => PLAN_CASES.find(c => c.id === id)!;
const refusalCases = PLAN_CASES.filter(c => c.issues);
const movedCases = PLAN_CASES.filter(c => !c.issues);
const MARGIN = 0.04;

describe('S2.2 fixtures: shape and validation', () => {
  it('has at least 14 cases covering all 14 required scenarios, TR and EN wording, rectangular and non-convex rooms', () => {
    expect(PLAN_CASES.length).toBeGreaterThanOrEqual(14);
    expect(new Set(PLAN_CASES.flatMap(c => c.covers))).toEqual(new Set(Array.from({ length: 14 }, (_, i) => i + 1)));
    expect(new Set(PLAN_CASES.map(c => c.id)).size).toBe(PLAN_CASES.length);
    for (const c of PLAN_CASES) { expect(c.requestTr.length, c.id).toBeGreaterThan(5); expect(c.requestEn.length, c.id).toBeGreaterThan(5); }
    expect(PLAN_CASES.some(c => c.room.polygon.length === 4)).toBe(true);
    expect(PLAN_CASES.some(c => c.room.polygon.length === 6)).toBe(true);
    expect(PLAN_CASES.some(c => c.items.some(i => i.parent))).toBe(true);
    expect(PLAN_CASES.some(c => c.room.openings.some(o => o.type === 'DOOR' && o.swing.startsWith('INWARD')))).toBe(true);
  });

  for (const c of movedCases) {
    it(`${c.id}: server validation accepts the plan (the executor is the only thing left to decide)`, () => {
      const result = validateActionPlan(planOf(c), contextOf(c));
      expect(result.ok, JSON.stringify(result)).toBe(true);
      if (result.ok) {
        expect(result.moves).toHaveLength(c.actions.length);
        for (const id of scopeIdsOf(c)) expect(result.scopeIds).toContain(id);
      }
    });
  }

  for (const c of refusalCases) {
    it(`${c.id}: server validation refuses with ${c.issues!.join(', ')}`, () => {
      const result = validateActionPlan(planOf(c, c.stale === 'plan-version' ? 2 : undefined), contextOf(c));
      expect(result.ok).toBe(false);
      if (!result.ok) for (const code of c.issues!) expect(result.issues.map(i => i.code)).toContain(code);
    });
  }

  it('P13b/P13c are valid plans: staleness is the executor\'s call (version re-check, baseline deep-equal)', () => {
    for (const id of ['P13b-stale-current-version', 'P13c-stale-scene-changed']) expect(validateActionPlan(planOf(byId(id)), contextOf(byId(id))).ok, id).toBe(true);
  });
});

function scopeIdsOf(c: PlanCase): string[] {
  const targets = c.authority.flatMap(a => [...a.intent.targets]);
  const out = new Set(targets);
  for (let grew = true; grew;) { grew = false; for (const i of c.items) if (i.parent && out.has(i.parent) && !out.has(i.id)) { out.add(i.id); grew = true; } }
  return [...out];
}

describe('S2.2 fixtures: independent geometry of the starting scenes', () => {
  for (const c of PLAN_CASES) {
    it(`${c.id}: starting scene is clean (inside the room, no overlap, no door swing hit) and the request is not already met`, () => {
      expect(sceneIssues(c, posesOf(sceneOf(c))), JSON.stringify(sceneIssues(c, posesOf(sceneOf(c))))).toEqual([]);
      if (!c.issues && c.expected !== 'stale') {
        const start = measureRequirements(c, posesOf(sceneOf(c)));
        expect(start.length).toBeGreaterThan(0);
        expect(start.some(m => !m.ok), JSON.stringify(start)).toBe(true);
      }
    });
  }
});

describe('S2.2 fixtures: the known feasible alternatives are proven with independent geometry (never fed to the executor)', () => {
  for (const c of PLAN_CASES.filter(x => x.alternative)) {
    it(`${c.id}: alternative meets every required clause, stays inside the room with >= ${MARGIN} m clearance, keeps the rest exact`, () => {
      const poses = alternativePoses(c);
      const measured = measureRequirements(c, poses);
      const mustHold = new Set(c.satisfiedActionIds ?? c.actions.map(a => (a as { id: string }).id));
      for (const m of measured.filter(x => mustHold.has(x.actionId))) expect(m.ok, `${m.actionId}/${m.requirementId} ${m.detail}`).toBe(true);
      for (const m of measured.filter(x => !mustHold.has(x.actionId))) expect(m.ok, `${m.actionId} should stay unmet: ${m.detail}`).toBe(false);
      expect(sceneIssues(c, poses, MARGIN), JSON.stringify(sceneIssues(c, poses, MARGIN))).toEqual([]);
      const scene = sceneWithPoses(c, poses);
      expect(compareScenes(c, scene)).toEqual({ inventoryEqual: true, outOfScope: [], protectedChanged: [], supportBroken: [] });
    });
  }

  it('P05: the "best" central table position collides with the chair\'s fixed final pose, so a committed-first table cannot win; the off-centre table can', () => {
    const c = byId('P05-greedy-dead-end'), start = posesOf(sceneOf(c)), sizes = sizesOf(c);
    const chairFinal = { ...start['chair-1']!, z: start['chair-1']!.z - 1.5 };
    const sofa = start['sofa-1']!, tv = start['tv-1']!;
    const centre = { ...start['table-1']!, x: (sofa.x + tv.x) / 2, z: sofa.z };
    expect(footprintGap(centre, sizes['table-1']!, chairFinal, sizes['chair-1']!)).toBeLessThan(MARGIN);
    const alt = alternativePoses(c);
    expect(footprintGap(alt['table-1']!, sizes['table-1']!, alt['chair-1']!, sizes['chair-1']!)).toBeGreaterThan(0.25);
    // Every between-valid table x (lateral 0) that clears the sofa and the TV by MARGIN: the chair removes the whole middle band.
    const valid: number[] = [];
    for (let x = sofa.x; x <= tv.x; x += 0.01) {
      const t = { ...start['table-1']!, x, z: sofa.z };
      const clear = footprintGap(t, sizes['table-1']!, sofa, sizes['sofa-1']!) >= MARGIN && footprintGap(t, sizes['table-1']!, tv, sizes['tv-1']!) >= MARGIN;
      if (clear) valid.push(x);
    }
    const free = valid.filter(x => footprintGap({ ...start['table-1']!, x, z: sofa.z }, sizes['table-1']!, chairFinal, sizes['chair-1']!) >= MARGIN);
    expect(valid.length).toBeGreaterThan(free.length);
    expect(free.length).toBeGreaterThan(0);
    expect(free.some(x => Math.abs(x - (sofa.x + tv.x) / 2) < 0.02)).toBe(false);
    expect(free.some(x => Math.abs(x - alt['table-1']!.x) < 0.011)).toBe(true);
  });

  it('P06: with 2.2 m between the sofa and the TV, two chairs fit only as a pair (a single chair at the centre leaves less than a chair width on each side)', () => {
    const c = byId('P06-competing-space'), start = posesOf(sceneOf(c)), sizes = sizesOf(c);
    const sofa = start['sofa-1']!, tv = start['tv-1']!;
    const centreX = (sofa.x + tv.x) / 2;
    const first = { ...start['chair-1']!, x: centreX, z: sofa.z };
    const sofaFace = footprintGap(first, sizes['chair-1']!, sofa, sizes['sofa-1']!), tvFace = footprintGap(first, sizes['chair-1']!, tv, sizes['tv-1']!);
    expect(sofaFace).toBeLessThan(sizes['chair-1']!.width + 2 * MARGIN);
    expect(tvFace).toBeLessThan(sizes['chair-1']!.width + 2 * MARGIN);
    // no second chair can sit on the axis (lateral <= 0.10) beside a centred first chair
    let fits = false;
    for (let x = sofa.x; x <= tv.x; x += 0.01) {
      const second = { ...start['chair-2']!, x, z: sofa.z };
      const clear = [sofa, tv, first].every((p, i) => footprintGap(second, sizes['chair-2']!, p, [sizes['sofa-1']!, sizes['tv-1']!, sizes['chair-1']!][i]!) >= MARGIN);
      if (clear) fits = true;
    }
    expect(fits).toBe(false);
  });

  it('P07: each swap target is occupied by the other item at the start, so neither single move is valid on its own', () => {
    const c = byId('P07-swap'), start = posesOf(sceneOf(c)), sizes = sizesOf(c);
    const tableAtChair = { ...start['table-1']!, x: start['chair-1']!.x }, chairAtTable = { ...start['chair-1']!, x: start['table-1']!.x };
    expect(footprintGap(tableAtChair, sizes['table-1']!, start['chair-1']!, sizes['chair-1']!)).toBe(0);
    expect(footprintGap(chairAtTable, sizes['chair-1']!, start['table-1']!, sizes['table-1']!)).toBe(0);
    const alt = alternativePoses(c);
    expect(footprintGap(alt['table-1']!, sizes['table-1']!, alt['chair-1']!, sizes['chair-1']!)).toBeGreaterThan(1.0);
  });
});

describe('S2.2 fixtures: infeasibility, supported children, stale mutations', () => {
  it('P10/P12: a requested distance larger than the room diagonal cannot be met by any placement', () => {
    for (const id of ['P10-impossible', 'P12-partial']) {
      const c = byId(id), diagonal = roomDiagonal(c.room.polygon);
      const distances = c.authority.flatMap(a => a.intent.requirements.flatMap(r => ('clause' in r && r.clause.kind === 'distance' ? [r.clause.distanceM] : [])));
      expect(distances.length, id).toBeGreaterThan(0);
      for (const d of distances) expect(d, id).toBeGreaterThan(diagonal + 0.015);
    }
  });

  it('P12: the feasible half of the plan has a proven answer (chair-1 west 0.5 m), the other half can never be met', () => {
    const c = byId('P12-partial'), measured = measureRequirements(c, alternativePoses(c));
    expect(measured.filter(m => m.actionId === 'move-a-chair').every(m => m.ok)).toBe(true);
    expect(measured.filter(m => m.actionId === 'move-b-chair').every(m => !m.ok)).toBe(true);
  });

  it('P09: the lamp resting on the table is carried: scope has table, lamp and cabinet; sofa, rug, chair stay protected', () => {
    const c = byId('P09-protected-supported');
    expect(new Set(scopeIdsOf(c))).toEqual(new Set(['table-1', 'lamp-2', 'cabinet-1']));
    const alt = alternativePoses(c), start = posesOf(sceneOf(c));
    expect(alt['lamp-2']!.x - start['lamp-2']!.x).toBeCloseTo(0.8, 9);
    expect(alt['lamp-2']!.z - start['lamp-2']!.z).toBeCloseTo(0, 9);
    const result = validateActionPlan(planOf(c), contextOf(c));
    expect(result.ok && result.protectedIds).toEqual(['chair-1', 'rug-1', 'sofa-1']);
  });

  it('P13: the "scene changed" mutation is a real difference of the baseline (a scene that was edited after validation)', () => {
    const c = byId('P13c-stale-scene-changed');
    const edited = sceneOf(c);
    edited.items = edited.items.map(i => (i.id === 'chair-1' ? { ...i, position: { ...i.position, x: i.position.x + 0.3 } } : i));
    expect(JSON.stringify(edited)).not.toBe(JSON.stringify(sceneOf(c)));
  });

  it('geometry helpers: containment rejects a footprint in the notch of the L room and accepts the lower arm', () => {
    const c = byId('P03-reference-frame-moving-reference');
    const probe = (x: number, z: number) => sceneIssues({ ...c, items: [{ id: 'p', product: 'table', x, z }] }, { p: { id: 'p', x, z, rotationY: 0 } }).some(p => p.kind === 'outside-room');
    expect(probe(5.0, 4.5)).toBe(true);
    expect(probe(1.5, 4.5)).toBe(false);
    expect(convexDistance(rectOf({ id: 'a', x: 0, z: 0, rotationY: 0 }, { width: 1, depth: 1 }), rectOf({ id: 'b', x: 2, z: 0, rotationY: 0 }, { width: 1, depth: 1 }))).toBeCloseTo(1, 9);
  });
});

// -- PHASE B: the executor, greedy vs coordinated, judged only by the independent measurements above ------------------------------------------
interface Built { args?: PlanExecutionArgs; refusal?: ReturnType<typeof refusedPlanOutcome>; baseline: SceneDocument }
function build(c: PlanCase, opts: Partial<PlanExecutionArgs> = {}): Built {
  const baseline = sceneOf(c);
  const validation = validateActionPlan(planOf(c, c.stale === 'plan-version' ? 2 : undefined), contextOf(c));
  if (!validation.ok) return { refusal: refusedPlanOutcome(validation), baseline };
  const targets = c.authority.flatMap(a => [...a.intent.targets]);
  const instances = [...scopeOf(c)].map(requestId => ({
    requestId, productId: baseline.items.find(i => i.id === requestId)!.productId, primaryAnchor: 'FLOOR' as const,
    moved: baseline.items.find(i => i.id === requestId)!, keep: false, userPinned: false, priority: 1,
  }));
  const intent = arrangeIntentOf({ mode: 'PLACE_ONLY', allowMoveManual: true, working: baseline, moveItemIds: targets }, instances);
  const base = preservationPolicyOf(intent, { moveItemIds: targets });
  const policy = base.targeted ? { ...base, targeted: { ...base.targeted, implicitNear: false } } : base;
  const current = structuredClone(baseline);
  if (c.stale === 'scene-changed') current.items = current.items.map(i => (i.id === 'chair-1' ? { ...i, position: { ...i.position, x: i.position.x + 0.3 } } : i));
  const args: PlanExecutionArgs = {
    validation, currentVersion: c.stale === 'current-version' ? BASE + 1 : BASE, currentScene: current, room: roomDocumentOf(c.room), products: productDimsOf(),
    baseline, intent, policy, entities: graphEntitiesOf(baseline, instances), completeness: completenessOf(instances),
    ...(c.budget ? { budget: c.budget } : {}), ...opts,
  };
  return { args, baseline };
}
const BASE = 3;
const finalPoses = (r: PlanExecution) => posesOf(r.scene);
const metrics: Record<string, unknown>[] = [];
const runs = new Map<string, { greedy: PlanExecution | string; coordinated: PlanExecution | string }>();

function runBoth(c: PlanCase) {
  const cached = runs.get(c.id);
  if (cached) return cached;
  const b = build(c);
  const out = b.refusal ? { greedy: b.refusal as string, coordinated: b.refusal as string }
    : { greedy: executeActionPlan({ ...build(c, { greedy: true }).args! }), coordinated: executeActionPlan(b.args!) };
  runs.set(c.id, out);
  const outcome = (r: PlanExecution | string) => typeof r === 'string' ? r : r.outcome;
  const stat = (r: PlanExecution | string) => typeof r === 'string' ? {} : { evaluations: r.trace.evaluations, backtracks: r.trace.backtracks, ms: r.trace.ms, strategy: r.trace.strategy, budgetHit: r.trace.budgetHit };
  metrics.push({ case: c.id, expected: c.expected, greedyOutcome: outcome(out.greedy), coordinatedOutcome: outcome(out.coordinated), greedy: stat(out.greedy), coordinated: stat(out.coordinated) });
  return out;
}
afterAll(() => {
  fs.mkdirSync('/tmp/renoda-s2-2', { recursive: true });
  fs.writeFileSync('/tmp/renoda-s2-2/metrics.json', JSON.stringify(metrics, null, 2));
});

/** Full independent verification of a result whose scene was materialised. */
function expectSafe(c: PlanCase, r: PlanExecution) {
  const poses = finalPoses(r);
  expect(sceneIssues(c, poses), `${c.id} geometry ${JSON.stringify(sceneIssues(c, poses))}`).toEqual([]);
  expect(compareScenes(c, r.scene), c.id).toEqual({ inventoryEqual: true, outOfScope: [], protectedChanged: [], supportBroken: [] });
  expect(r.geometry.newHardIssues, c.id).toBe(0);
  expect(r.geometry.unreachableOpeningIds, c.id).toEqual([]);
}
const unchanged = (c: PlanCase, r: PlanExecution) => expect(JSON.stringify(r.scene.items)).toBe(JSON.stringify(sceneOf(c).items));

describe('S2.2 executor: per case, coordinated outcome and independent verification', () => {
  for (const c of PLAN_CASES) {
    it(`${c.id}: coordinated -> ${c.expected}`, () => {
      const { coordinated } = runBoth(c);
      if (typeof coordinated === 'string') { expect(coordinated).toBe(c.expected); return; }
      expect(coordinated.outcome, JSON.stringify({ trace: coordinated.trace, verdicts: coordinated.verdicts })).toBe(c.expected);
      const measured = measureRequirements(c, finalPoses(coordinated));
      if (c.expected === 'satisfied') {
        expect(coordinated.applicable).toBe(true);
        expect(coordinated.requiresApproval).toBe(false);
        for (const m of measured) expect(m.ok, `${m.actionId}/${m.requirementId}: ${m.detail}`).toBe(true);
        expect(coordinated.unmetActionIds).toEqual([]);
        expectSafe(c, coordinated);
      } else if (c.expected === 'partial') {
        expect(coordinated.applicable).toBe(false);
        expect(coordinated.requiresApproval).toBe(true);
        expect([...coordinated.satisfiedActionIds]).toEqual(c.satisfiedActionIds);
        expect([...coordinated.unmetActionIds]).toEqual(c.unmetActionIds);
        expect(coordinated.unmetReason).toBe(c.unmetReason);
        for (const m of measured.filter(x => c.satisfiedActionIds!.includes(x.actionId))) expect(m.ok, `${m.actionId}: ${m.detail}`).toBe(true);
        for (const m of measured.filter(x => c.unmetActionIds!.includes(x.actionId))) expect(m.ok, `${m.actionId} must stay unmet`).toBe(false);
        expectSafe(c, coordinated);
      } else {
        expect(coordinated.applicable).toBe(false);
        expect(coordinated.requiresApproval).toBe(false);
        expect(coordinated.satisfiedActionIds).toEqual([]);
        unchanged(c, coordinated);
        if (c.expected === 'infeasible') expect(coordinated.unmetReason ?? 'infeasible').toBe('infeasible');
        if (c.expected === 'budget_exhausted') expect(coordinated.trace.budgetHit).toBe('maxSceneEvaluations');
      }
    });
  }
});

describe('S2.2 executor: greedy baseline versus coordinated', () => {
  for (const c of PLAN_CASES.filter(x => x.greedyMustFail)) {
    it(`${c.id}: greedy fails, coordinated succeeds`, () => {
      const { greedy, coordinated } = runBoth(c);
      expect(typeof greedy).not.toBe('string');
      const g = greedy as PlanExecution, k = coordinated as PlanExecution;
      expect(g.trace.strategy).toBe('greedy');
      expect(g.outcome, JSON.stringify(g.verdicts)).not.toBe('satisfied');
      expect(g.applicable).toBe(false);
      expect(k.outcome).toBe('satisfied');
      expect(k.applicable).toBe(true);
    });
  }

  it('greedy never claims a result the independent measurements reject', () => {
    for (const c of PLAN_CASES.filter(x => !x.issues && x.stale === undefined)) {
      const g = runBoth(c).greedy as PlanExecution;
      if (g.outcome === 'satisfied') {
        for (const m of measureRequirements(c, finalPoses(g))) expect(m.ok, `${c.id} ${m.actionId}: ${m.detail}`).toBe(true);
        expectSafe(c, g);
      } else expect(g.applicable, c.id).toBe(false);
    }
  });
});

describe('S2.2 executor: determinism and refusals', () => {
  for (const c of PLAN_CASES.filter(x => x.determinism)) {
    it(`${c.id}: the same input twice gives an identical scene`, () => {
      const a = executeActionPlan(build(c).args!), b = executeActionPlan(build(c).args!);
      expect(JSON.stringify(a.scene)).toBe(JSON.stringify(b.scene));
      expect(a.outcome).toBe(b.outcome);
    });
  }

  it('refusals and stale inputs never move anything and report refused/zero geometry', () => {
    for (const c of PLAN_CASES.filter(x => x.expected === 'stale' && x.stale !== 'plan-version')) {
      const r = runBoth(c).coordinated as PlanExecution;
      expect(r.outcome).toBe('stale');
      unchanged(c, r);
      expect(r.applicable).toBe(false);
    }
  });
});

describe('S2.2 executor: budget semantics', () => {
  it('P14 with 2 evaluations: one chair is placed, the safe partial is reported (never auto-applied) with reason budget_exhausted', () => {
    const c = PLAN_CASES.find(x => x.id === 'P14-budget-exhausted')!;
    const r = executeActionPlan(build(c, { budget: { maxSceneEvaluations: 2, maxMs: 600_000 } }).args!);
    expect(r.outcome).toBe('partial');
    expect(r.applicable).toBe(false);
    expect(r.requiresApproval).toBe(true);
    expect(r.unmetReason).toBe('budget_exhausted');
    expect(r.trace.evaluations).toBeLessThanOrEqual(2);
    expectSafe(c, r);
  });
});
