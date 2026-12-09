import type { Prohibition } from '@keyif/scene-engine';
import { layoutUnreachableOpenings } from '@keyif/scene-engine';
import type { SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import * as actionPlan from '../../../src/ai/propose/action-plan';
import { authoritativeIntentOf } from '../../../src/ai/propose/authoritative-intent';
import { executeActionPlan, type PlanExecution } from '../../../src/ai/propose/plan-executor';
import {
  BASE_VERSION, DESIGN_ID, PLAN_CASES, RA, buildPlan, compareScenes, effectContribution, east, intent, measureRequirements, move, posesOf, productDimsOf,
  roomDocumentOf, sceneIssues, sceneOf, sizesOf, withMode, MIN_PROGRESS, type ItemSpec, type PlanCase,
} from './plan-cases';
import { footprintGap } from './geometry';

/*
 * S2.2 remediation regressions (W2). Every probe of the S2.2 review (archived outside the repo) becomes a permanent test. All verdicts here are judged with the
 * test-side geometry of plan-cases.ts / geometry.ts, never with executor coordinates or the executor's own verdict rows (the executor's
 * `effect` / `effects` fields are only cross-checked against the independent numbers).
 */
const byPrefix = (prefix: string): PlanCase => PLAN_CASES.find(c => c.id.startsWith(prefix))!;
const P01 = byPrefix('P01'), P06 = byPrefix('P06'), P08 = byPrefix('P08'), P15 = byPrefix('P15');
const clone = <T>(v: T): T => structuredClone(v);
const run = (c: PlanCase, opts: Parameters<typeof buildPlan>[1] = {}): PlanExecution => {
  const built = buildPlan(c, opts);
  if (!built.args) throw new Error(`${c.id}: fixture rejected (${built.refusal})`);
  return executeActionPlan(built.args);
};
const finalOf = (r: PlanExecution) => posesOf(r.scene);
const itemsJson = (s: SceneDocument) => JSON.stringify(s.items);
const countBudget = (maxSceneEvaluations: number) => ({ budget: { maxSceneEvaluations, maxMs: 10_000 } });
const movedBy = (c: PlanCase, r: PlanExecution, id: string) => {
  const a = posesOf(sceneOf(c))[id]!, b = finalOf(r)[id]!;
  return Math.hypot(b.x - a.x, b.z - a.z);
};
function expectSafeScene(c: PlanCase, r: PlanExecution) {
  expect(sceneIssues(c, finalOf(r)), `${c.id} ${JSON.stringify(sceneIssues(c, finalOf(r)))}`).toEqual([]);
  expect(compareScenes(c, r.scene), c.id).toEqual({ inventoryEqual: true, outOfScope: [], protectedChanged: [], supportBroken: [] });
}

// -- 1  the 64-requirement truncation incident ---------------------------------------------------------------------------------------------------
const LAMPS = Array.from({ length: 8 }, (_, i) => `light-${i}`);
function manyLamps(withProhibition: boolean): PlanCase {
  const clauses = Array.from({ length: 9 }, () => east(0.3));
  const prohibitions: Prohibition[] = withProhibition ? [{ kind: 'notCloser', referenceId: 'fixed-cabinet' }] : [];
  const base = authoritativeIntentOf({ brief: 'Move the lights east, without moving them closer to the cabinet.', moveItemIds: LAMPS, canonicalDestination: clauses }, prohibitions);
  const authority = [{ id: 'all', intent: { ...base, references: ['fixed-cabinet'] } }];
  const destinationIds = base.requirements.filter(r => r.source === 'canonical').map(r => r.id);
  const items: ItemSpec[] = [{ id: 'fixed-cabinet', product: 'cabinet', x: 13, z: 4.5 }, ...LAMPS.map((id, i) => ({ id, product: 'lamp', x: 4 + i, z: 4.5 }))];
  return {
    id: withProhibition ? 'R1-truncated-prohibition' : 'R1-control-no-prohibition', title: '8 lamps x 9 destination clauses (+ shared notCloser)', covers: [],
    requestTr: 'Lambaları doğuya al, dolaba yaklaşmasınlar.', requestEn: 'Move the lights east, without moving them closer to the cabinet.',
    room: { ...RA, polygon: [[0, 0], [16, 0], [16, 9], [0, 9]] }, items, authority, expected: 'satisfied',
    actions: LAMPS.map(targetId => ({ id: `move-${targetId}`, kind: 'move', targetId, requirements: destinationIds.map(requirementId => ({ intentId: 'all', requirementId })) })),
  };
}

describe('S2.2 remediation 1: complete prohibition ledger (the 64-row truncation incident)', () => {
  const c = manyLamps(true), sizes = sizesOf(c), start = posesOf(sceneOf(c));
  const closerLamps = (final: ReturnType<typeof finalOf>) => LAMPS.filter(id =>
    footprintGap(final[id]!, sizes[id]!, final['fixed-cabinet']!, sizes['fixed-cabinet']!) < footprintGap(start[id]!, sizes[id]!, start['fixed-cabinet']!, sizes['fixed-cabinet']!) - 0.005);

  it('precondition: the fixture is a valid plan whose every east step gets the lamp closer to the cabinet (the request is self-contradictory in effect)', () => {
    expect(actionPlan.validateActionPlan({ designId: DESIGN_ID, baseVersion: BASE_VERSION, actions: c.actions }, {
      designId: DESIGN_ID, baseVersion: BASE_VERSION, authority: c.authority, arrange: { baseline: sceneOf(c), scopeIds: new Set(LAMPS), lockedIds: new Set<string>() },
    }).ok).toBe(true);
    const east03 = { ...start };
    for (const id of LAMPS) east03[id] = { ...start[id]!, x: start[id]!.x + 0.3 };
    expect(closerLamps(east03)).toEqual(LAMPS);
  });

  it('is never satisfied/applicable; no action that is reported satisfied got closer to the cabinet; an applicable result never has a closer lamp', () => {
    const r = run(c);
    const final = finalOf(r);
    expect(r.outcome, JSON.stringify(r.trace)).not.toBe('satisfied');
    expect(r.applicable).toBe(false);
    if (r.applicable) expect(closerLamps(final)).toEqual([]);
    for (const actionId of r.satisfiedActionIds) {
      const lamp = LAMPS.find(id => `move-${id}` === actionId)!;
      expect(closerLamps(final), `${actionId} reported satisfied`).not.toContain(lamp);
    }
    expect(r.verdicts.length).toBe(LAMPS.length);
  });

  it('control: the same 8 x 9 plan WITHOUT the prohibition is satisfiable (every lamp 0.3 m east, independently measured), so the incident case is not failing for budget reasons', () => {
    const control = manyLamps(false), r = run(control);
    expect(r.outcome, JSON.stringify(r.trace)).toBe('satisfied');
    expect(r.applicable).toBe(true);
    for (const m of measureRequirements(control, finalOf(r))) expect(m.ok, `${m.actionId}/${m.requirementId} ${m.detail}`).toBe(true);
    expectSafeScene(control, r);
  });
});

// -- 2  action-effect semantics -------------------------------------------------------------------------------------------------------------------
const nearVariant = (): PlanCase => {
  const authority = [
    intent('table-intent', 'table-1', 'Sehpayı 60 cm güneye kaydır. / Slide the coffee table 60 cm south.', { kind: 'displacement', direction: 'south', frame: 'world', distanceM: 0.6 }),
    // S2.3 A1: an end-state relation that is false at the start and must hold at the end without the chair travelling: 'achieve'.
    withMode(intent('chair-intent', 'chair-1', 'Berjer sehpanın yanında olsun. / Keep the armchair next to the coffee table.', { kind: 'near', referenceId: 'table-1' }), 'achieve'),
  ];
  const { alternative: _alternative, ...rest } = P15;
  void _alternative;
  return { ...rest, id: 'R2-near-chair-not-moved', authority, actions: [move(authority, 'move-table', 'table-intent'), move(authority, 'move-chair', 'chair-intent', { dependsOn: ['move-table'] })] };
};

describe('S2.2 remediation 2: action-effect semantics', () => {
  const sizes = sizesOf(P15), start = posesOf(sceneOf(P15));

  it('(a) P15 opposite-direction witness: the chair 1 cm AWAY while the table moves toward it earns no closer credit (independent contribution < 0)', () => {
    const witness = { ...start, 'table-1': { ...start['table-1']!, z: start['table-1']!.z + 0.6 }, 'chair-1': { ...start['chair-1']!, z: start['chair-1']!.z + 0.01 } };
    expect(effectContribution('closer', 'chair-1', 'table-1', start, witness, sizes)).toBeLessThan(0);
    expect(measureRequirements(P15, witness).find(m => m.actionId === 'move-chair')!.ok).toBe(false);
    // The raw final gap did shrink (0.40 vs 1.00): the old predicate was fooled by the reference motion alone.
    const gapBefore = footprintGap(start['chair-1']!, sizes['chair-1']!, start['table-1']!, sizes['table-1']!);
    const gapAfter = footprintGap(witness['chair-1']!, sizes['chair-1']!, witness['table-1']!, sizes['table-1']!);
    expect(gapBefore - gapAfter).toBeGreaterThan(0.5);
  });

  it('(a/b) under every count cap the chair is credited only for its own closing motion; a stationary subject next to a moving reference is never satisfied', () => {
    for (const cap of [1, 2, 3, 4, 5, 8, 13, 40, 400]) {
      const r = run(P15, countBudget(cap));
      expect(r.trace.evaluations, `cap ${cap}`).toBeLessThanOrEqual(cap);
      const contribution = effectContribution('closer', 'chair-1', 'table-1', start, finalOf(r), sizes);
      const chairDone = r.satisfiedActionIds.includes('move-chair');
      if (chairDone) expect(contribution, `cap ${cap} chair credited`).toBeGreaterThanOrEqual(MIN_PROGRESS);
      if (movedBy(P15, r, 'chair-1') < MIN_PROGRESS) expect(chairDone, `cap ${cap} stationary chair credited`).toBe(false);
      if (r.outcome === 'satisfied') {
        for (const m of measureRequirements(P15, finalOf(r))) expect(m.ok, `cap ${cap} ${m.actionId}: ${m.detail}`).toBe(true);
        expectSafeScene(P15, r);
      } else expect(r.applicable, `cap ${cap}`).toBe(false);
    }
  });

  it('(b) pure reference motion: independent geometry says a stationary chair has zero contribution (table-only motion)', () => {
    const tableOnly = { ...start, 'table-1': { ...start['table-1']!, z: start['table-1']!.z + 0.6 } };
    expect(effectContribution('closer', 'chair-1', 'table-1', start, tableOnly, sizes)).toBeCloseTo(0, 9);
    expect(measureRequirements(P15, tableOnly).find(m => m.actionId === 'move-chair')!.ok).toBe(false);
  });

  it('(c) end-state near already satisfied with the chair not moved: allowed, effect "unchanged"', () => {
    const c = nearVariant();
    expect(measureRequirements(c, start).find(m => m.actionId === 'move-chair')!.ok, 'precondition: chair is not near the table at the start').toBe(false);
    const r = run(c, countBudget(2));
    expect(r.outcome, JSON.stringify(r.trace)).toBe('satisfied');
    expect(r.applicable).toBe(true);
    expect(movedBy(c, r, 'chair-1'), 'chair stayed put under the 2-evaluation cap').toBeLessThan(0.005);
    for (const m of measureRequirements(c, finalOf(r))) expect(m.ok, `${m.actionId}: ${m.detail}`).toBe(true);
    expect(r.verdicts.find(v => v.actionId === 'move-chair')!.effect).toBe('unchanged');
    expect(r.verdicts.find(v => v.actionId === 'move-table')!.effect).toBe('moved');
    expectSafeScene(c, r);
  });

  it('(c) with the full budget the near variant is satisfied and the reported effect always matches the independent translation', () => {
    const c = nearVariant(), r = run(c);
    expect(r.outcome).toBe('satisfied');
    for (const id of ['chair-1', 'table-1']) {
      const verdict = r.verdicts.find(v => v.targetId === id)!;
      expect(verdict.effect, id).toBe(movedBy(c, r, id) >= 0.005 ? 'moved' : 'unchanged');
    }
  });

  it('(d) a genuine closer move: P01 table closer to the cabinet is satisfied with effect "moved" and a positive own contribution', () => {
    const r = run(P01), sizesP = sizesOf(P01), startP = posesOf(sceneOf(P01));
    expect(r.outcome).toBe('satisfied');
    expect(effectContribution('closer', 'table-1', 'cabinet-1', startP, finalOf(r), sizesP)).toBeGreaterThanOrEqual(MIN_PROGRESS);
    const verdict = r.verdicts.find(v => v.actionId === 'move-table')!;
    expect(verdict.effect).toBe('moved');
    expect(verdict.effects.length).toBeGreaterThan(0);
    for (const e of verdict.effects) { expect(e.kind).toBe('closer'); expect(e.status).toBe('satisfied'); expect(e.contributionM).toBeGreaterThan(0); }
    expect(r.verdicts.find(v => v.actionId === 'move-chair')!.effect).toBe('moved');
  });

  it('(d) P15 corrected alternative: chair genuinely closer than its original gap to the final table, effect satisfied', () => {
    const r = run(P15);
    expect(r.outcome).toBe('satisfied');
    expect(effectContribution('closer', 'chair-1', 'table-1', start, finalOf(r), sizes)).toBeGreaterThanOrEqual(MIN_PROGRESS);
    expect(r.verdicts.find(v => v.actionId === 'move-chair')!.effects.every(e => e.status === 'satisfied')).toBe(true);
  });
});

// -- 3  inherited blockers ------------------------------------------------------------------------------------------------------------------------
function expectUnsafe(c: PlanCase, r: PlanExecution) {
  expect(r.outcome, JSON.stringify({ trace: r.trace, geometry: r.geometry })).toBe('unsafe');
  expect(r.applicable).toBe(false);
  expect(r.requiresApproval).toBe(false);
  const before = posesOf(sceneOf(c)), after = finalOf(r);
  for (const item of c.items) expect(after[item.id], `${item.id} pose`).toEqual(before[item.id]);
  expect(itemsJson(r.scene), 'baseline returned unchanged').toBe(itemsJson(sceneOf(c)));
}

describe('S2.2 remediation 3: inherited blockers fail the save gate (outcome "unsafe")', () => {
  it('a lamp already outside the room (unrelated to the plan): unsafe, nothing moves, the blocker is reported', () => {
    const c: PlanCase = { ...clone(P01), id: 'R3-out-of-room-lamp' };
    c.items.push({ id: 'bad-lamp', product: 'lamp', x: -0.4, z: 3 });
    expect(sceneIssues(c, posesOf(sceneOf(c))).some(p => p.kind === 'outside-room' && p.items.includes('bad-lamp')), 'precondition: independent geometry sees the lamp outside').toBe(true);
    const r = run(c);
    expectUnsafe(c, r);
    expect(r.geometry.blockingIssues).toBeGreaterThan(0);
  });

  for (const [label, build] of [
    ['the existing P01 window blocked by a fixed shelf at (3.8, 0.4)', (c: PlanCase) => { c.items.push({ id: 'blocking-shelf', product: 'shelf', x: 3.8, z: 0.4 }); return 'window'; }],
  ] as const) {
    it(`inherited unreachable opening, ${label}: unsafe, nothing moves, the opening is reported`, () => {
      const c: PlanCase = { ...clone(P01), id: 'R3-unreachable-opening' };
      const openingId = build(c);
      const unreachable = layoutUnreachableOpenings({ room: roomDocumentOf(c.room), products: productDimsOf() }, sceneOf(c));
      expect(JSON.stringify(unreachable), 'precondition: the baseline already has the opening unreachable').toContain(openingId);
      expect(sceneIssues(c, posesOf(sceneOf(c))), 'precondition: the fixture has no other geometry problem').toEqual([]);
      const r = run(c);
      expectUnsafe(c, r);
      expect(r.geometry.unreachableOpeningIds).toContain(openingId);
    });
  }

  it('control: the clean P01 fixture stays satisfied and applicable (the gate does not over-block)', () => {
    const r = run(P01);
    expect(r.outcome).toBe('satisfied');
    expect(r.applicable).toBe(true);
    expect(r.geometry.blockingIssues).toBe(0);
    expect(r.geometry.unreachableOpeningIds).toEqual([]);
  });
});

// -- 4  one shared evaluation budget --------------------------------------------------------------------------------------------------------------
describe('S2.2 remediation 4: one evaluation budget on every path', () => {
  it('P08 (single action, fast path) with maxSceneEvaluations 1: evaluations <= 1, budget_exhausted, baseline unchanged', () => {
    const r = run(P08, countBudget(1));
    expect(r.trace.evaluations).toBeLessThanOrEqual(1);
    expect(r.outcome, JSON.stringify(r.trace)).toBe('budget_exhausted');
    expect(r.trace.budgetHit).toBe('maxSceneEvaluations');
    expect(r.applicable).toBe(false);
    expect(itemsJson(r.scene)).toBe(itemsJson(sceneOf(P08)));
  });

  it('P08 with a moderate cap (40): evaluations <= 40 and the independently verified winner is returned', () => {
    const r = run(P08, countBudget(40));
    expect(r.trace.evaluations).toBeLessThanOrEqual(40);
    expect(r.outcome, JSON.stringify(r.trace)).toBe('satisfied');
    expect(r.applicable).toBe(true);
    for (const m of measureRequirements(P08, finalOf(r))) expect(m.ok, `${m.actionId}/${m.requirementId} ${m.detail}`).toBe(true);
    expectSafeScene(P08, r);
  });

  for (const c of [P01, P06, P08]) {
    for (const cap of [1, 2, 5, 20]) {
      it(`${c.id} cap ${cap}: evaluations <= cap, no unverified claim, deterministic`, () => {
        const a = run(c, countBudget(cap)), b = run(c, countBudget(cap));
        expect(a.trace.evaluations).toBeLessThanOrEqual(cap);
        expect(itemsJson(a.scene)).toBe(itemsJson(b.scene));
        expect(a.outcome).toBe(b.outcome);
        expect(a.trace.evaluations).toBe(b.trace.evaluations);
        if (a.outcome === 'satisfied') {
          expect(a.applicable).toBe(true);
          for (const m of measureRequirements(c, finalOf(a))) expect(m.ok, `${m.actionId}/${m.requirementId} ${m.detail}`).toBe(true);
          expectSafeScene(c, a);
        } else {
          expect(a.applicable).toBe(false);
          if (a.outcome !== 'partial') expect(itemsJson(a.scene), `${a.outcome}`).toBe(itemsJson(sceneOf(c)));
        }
      });
    }
  }
});

// -- 5  validation binding ------------------------------------------------------------------------------------------------------------------------
const deepFrozen = (v: unknown, seen = new Set<unknown>()): boolean => {
  if (v === null || typeof v !== 'object' || seen.has(v)) return true;
  seen.add(v);
  return Object.isFrozen(v) && Object.values(v as object).every(x => deepFrozen(x, seen));
};
const moveOnly = (c: PlanCase) => run(c);

describe('S2.2 remediation 5: validation is bound to the design, the scene snapshot and the authority', () => {
  const caller = () => buildPlan(P01).args!;
  const edited = (scene: SceneDocument): SceneDocument => {
    const e = clone(scene);
    e.items.find(i => i.id === 'chair-1')!.position.x += 0.12;
    return e;
  };

  it('the ok-result carries a binding (designId, baseVersion, two digests, one digest) that planBindingOf reproduces', () => {
    const { validation } = caller();
    const { binding } = validation as unknown as { binding: Record<string, unknown> };
    expect(binding.designId).toBe(DESIGN_ID);
    expect(binding.baseVersion).toBe(BASE_VERSION);
    for (const key of ['sceneDigest', 'authorityDigest', 'digest']) expect(binding[key], key).toMatch(/^[0-9a-f]{64}$/);
    expect(actionPlan.planBindingOf(validation)).toEqual(binding);
    expect(actionPlan.sceneDigestOf(sceneOf(P01))).toBe(binding.sceneDigest);
    expect(actionPlan.sceneDigestOf(edited(sceneOf(P01)))).not.toBe(binding.sceneDigest);
  });

  it('the ok-result is deep-frozen: mutating moves, groups, plan or authority throws in strict mode', () => {
    const { validation } = caller();
    expect(deepFrozen(validation)).toBe(true);
    expect(() => { (validation.moves[0] as { targetId: string }).targetId = 'x'; }).toThrow(TypeError);
    expect(() => { (validation.moves as unknown as unknown[]).push({}); }).toThrow(TypeError);
    expect(() => { (validation.authority[0]!.intent as { targets: readonly string[] }).targets = []; }).toThrow(TypeError);
  });

  it('edited baseline supplied as BOTH baseline and current.scene with the original validation: stale, nothing applicable', () => {
    const args = caller(), substituted = edited(args.baseline);
    const r = executeActionPlan({ ...args, baseline: substituted, current: { ...args.current, scene: substituted }, intent: { ...args.intent, baseline: substituted } });
    expect(r.outcome).toBe('stale');
    expect(r.applicable).toBe(false);
    expect(r.requiresApproval).toBe(false);
    expect(itemsJson(r.scene)).toBe(itemsJson(substituted));
  });

  it('authoritative current scene edited but the baseline untouched: stale; baseline edited but current untouched: rejected', () => {
    const args = caller();
    const stale = executeActionPlan({ ...args, current: { ...args.current, scene: edited(args.baseline) } });
    expect(stale.outcome).toBe('stale');
    expect(stale.applicable).toBe(false);
    const rejected = executeActionPlan({ ...args, baseline: edited(args.baseline) });
    expect(rejected.outcome).toBe('rejected');
    expect(rejected.applicable).toBe(false);
  });

  it('authority mutated after validation (a thawed copy of the ok-result): rejected', () => {
    const args = caller();
    const tampered = clone(args.validation);
    const requirement = tampered.authority[1]!.intent.requirements[0] as { clause: { distanceM: number } };
    expect(requirement.clause.distanceM).toBeCloseTo(0.4, 9);
    requirement.clause.distanceM = 0.05;
    const r = executeActionPlan({ ...args, validation: tampered });
    expect(r.outcome).toBe('rejected');
    expect(r.applicable).toBe(false);
    expect(itemsJson(r.scene)).toBe(itemsJson(args.baseline));
  });

  it('moves mutated after validation (planned destination edited): rejected', () => {
    const args = caller();
    const tampered = clone(args.validation);
    (tampered.moves[1]!.destination[0] as { distanceM: number }).distanceM = 0.05;
    expect(executeActionPlan({ ...args, validation: tampered }).outcome).toBe('rejected');
  });

  it('protected / scope sets mutated after validation: rejected', () => {
    const args = caller();
    const tampered = clone(args.validation);
    (tampered.scopeIds as string[]).push('sofa-1');
    expect(executeActionPlan({ ...args, validation: tampered }).outcome).toBe('rejected');
  });

  it('wrong design id: rejected', () => {
    const args = caller();
    const r = executeActionPlan({ ...args, current: { ...args.current, designId: '00000000-0000-4000-8000-0000000000ff' } });
    expect(r.outcome).toBe('rejected');
    expect(r.applicable).toBe(false);
  });

  it('stale version (newer and older than the validated base): stale', () => {
    const args = caller();
    for (const version of [BASE_VERSION + 1, BASE_VERSION - 1]) {
      const r = executeActionPlan({ ...args, current: { ...args.current, version } });
      expect(r.outcome, `version ${version}`).toBe('stale');
      expect(r.applicable).toBe(false);
    }
  });

  it('control: the untouched binding executes (P01 satisfied), twice, with the same result', () => {
    const a = moveOnly(P01), b = moveOnly(P01);
    expect(a.outcome).toBe('satisfied');
    expect(itemsJson(a.scene)).toBe(itemsJson(b.scene));
  });
});
