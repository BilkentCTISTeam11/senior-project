import { describe, expect, it } from 'vitest';
import { BASE_VERSION, DESIGN_ID, RA, productDimsOf, roomDocumentOf, sceneOf, type ItemSpec } from '../../../test/placement-bench/renoda-bench/plan-cases';
import { legacyGroupToPlan } from '../chat/tool-normalize';
import { actionPlanMode, buildServerPlan, executeServerPlan, forgedPlanField, intentStatusOfPlan, planReportOf, reverifyLedger, type PlanProposal } from './plan-proposal';

const items: ItemSpec[] = [
  { id: 'table-1', product: 'table', x: 2.0, z: 2.5 }, { id: 'chair-1', product: 'chair', x: 4.4, z: 3.8 },
  { id: 'chair-2', product: 'chair', x: 4.4, z: 1.4 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.5 },
];
const scene = sceneOf({ items });
const room = roomDocumentOf(RA);
const products = productDimsOf();
const design = { id: DESIGN_ID, version: BASE_VERSION, scene };
const west = (d: number) => ({ kind: 'displacement' as const, direction: 'west' as const, frame: 'world' as const, distanceM: d });
const proposal = (over: Partial<PlanProposal> = {}): PlanProposal => ({
  designId: DESIGN_ID, designVersion: BASE_VERSION, userRequest: 'Move one armchair 50 cm west and the other 30 cm west.',
  actions: [{ id: 'a1', targetId: 'chair-1', mode: 'move', destination: [west(0.5)] }, { id: 'a2', targetId: 'chair-2', mode: 'move', destination: [west(0.3)] }], ...over,
});
const build = (p: PlanProposal) => buildServerPlan({ proposal: p, design, room, products });
const run = (p: PlanProposal) => {
  const built = build(p);
  if (!built.ok) throw new Error(built.code);
  return { built: built.built, run: executeServerPlan(built.built, { design, room, products }) };
};

describe('actionPlanMode', () => {
  it('reads off / shadow / on and treats everything else as off', () => {
    expect(actionPlanMode({})).toBe('on'); // owner decision 2026-12-09: on unless set
    expect(actionPlanMode({ AI_ACTION_PLAN_EXECUTOR: 'off' })).toBe('off');
    expect(actionPlanMode({ AI_ACTION_PLAN_EXECUTOR: ' Shadow ' })).toBe('shadow');
    expect(actionPlanMode({ AI_ACTION_PLAN_EXECUTOR: 'ON' })).toBe('on');
    expect(actionPlanMode({ AI_ACTION_PLAN_EXECUTOR: 'yes' })).toBe('off');
  });
});

describe('buildServerPlan (trusted rebuild)', () => {
  it('rebuilds the ledger per action with the mode on the canonical rows, binding only clause rows', () => {
    const built = build(proposal({ actions: [{ id: 'a1', targetId: 'chair-1', mode: 'achieve', destination: [west(0.5)] }, { id: 'a2', targetId: 'chair-2', mode: 'move', destination: [west(0.3)] }] }));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const [first] = built.built.context.authority;
    expect(first!.intent.requirements.find((r) => 'clause' in r)).toMatchObject({ id: 'destination:1', mode: 'achieve' });
    expect(built.built.context.authority).toHaveLength(2);
    expect(built.built.plan.actions[0]).toMatchObject({ kind: 'move', requirements: [{ intentId: 'a1', requirementId: 'destination:1' }] });
    expect([...built.built.arrange.scopeIds].sort()).toEqual(['chair-1', 'chair-2']);
    expect(built.built.policy.targeted?.implicitNear).toBe(false);
  });

  it('refuses a wrong design, a stale version, unknown items and bad links before any execution', () => {
    expect(build(proposal({ designId: 'other' }))).toMatchObject({ ok: false, status: 400, code: 'PLAN_DESIGN_MISMATCH' });
    expect(build(proposal({ designVersion: BASE_VERSION + 1 }))).toMatchObject({ ok: false, status: 409, code: 'PLAN_STALE' });
    expect(build(proposal({ actions: [{ id: 'a1', targetId: 'ghost', mode: 'move', destination: [west(0.5)] }] }))).toMatchObject({ ok: false, code: 'PLAN_ITEM_UNKNOWN' });
    expect(build(proposal({ actions: [{ id: 'a1', targetId: 'chair-1', mode: 'move', destination: [west(0.5)], dependsOn: ['zz'] }] }))).toMatchObject({ ok: false, code: 'PLAN_INVALID' });
    expect(build(proposal({ actions: [{ id: 'a1', targetId: 'chair-1', mode: 'move', destination: [west(0.5)] }, { id: 'a1', targetId: 'chair-2', mode: 'move', destination: [west(0.3)] }] }))).toMatchObject({ ok: false, code: 'PLAN_INVALID' });
  });

  it('vetoes against the user\'s own words: a stop cue, and a quantity that no clause carries', () => {
    expect(build(proposal({ userRequest: 'Do not move the armchairs, just look.' }))).toMatchObject({ ok: false, code: 'PLAN_VETO' });
    expect(build(proposal({ userRequest: 'Move one armchair 80 cm west and the other 30 cm west.' }))).toMatchObject({ ok: false, code: 'PLAN_VETO', recovery: { reason: 'CONTRADICTORY' } });
  });

  it('rejects a forged extra field at any level (strict schema)', () => {
    const forged = { ...proposal(), validation: { ok: true } } as unknown as PlanProposal;
    expect(build(forged)).toMatchObject({ ok: false, code: 'PLAN_INVALID' });
    const nested = proposal();
    (nested.actions[0] as unknown as Record<string, unknown>).authority = [];
    expect(build(nested)).toMatchObject({ ok: false, code: 'PLAN_INVALID' });
    expect(forgedPlanField(forged)).toBe('validation');
    expect(forgedPlanField(nested)).toBe('authority');
    expect(forgedPlanField(proposal())).toBeUndefined();
  });

  it('modified authority is impossible: the ledger comes only from the proposal (an altered clause changes the digest, not a ledger field)', () => {
    const a = build(proposal());
    const b = build(proposal({ actions: [{ id: 'a1', targetId: 'chair-1', mode: 'move', destination: [west(0.5)] }, { id: 'a2', targetId: 'chair-2', mode: 'move', destination: [west(0.3)] }], keepItemIds: ['lamp-1'] }));
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(a.built.context.authority[0]!.intent.requirements.some((r) => r.source === 'keep')).toBe(false);
      expect(b.built.context.authority[0]!.intent.requirements.some((r) => r.source === 'keep' && r.itemId === 'lamp-1')).toBe(true);
    }
  });
});

describe('executeServerPlan', () => {
  it('a two-action plan (TR / EN wording) executes and verifies; two different numbers make it PARTIAL needing approval (S3.1: attribution is the model\'s), both chairs moved west, nothing else changed', () => {
    for (const userRequest of ['Bir berjeri 50 cm batıya al, diğerini 30 cm batıya al.', 'Move one armchair 50 cm west and the other 30 cm west.']) {
      const { built, run: result } = run(proposal({ userRequest }));
      expect(result.stage).toBe('executed');
      if (result.stage !== 'executed') return;
      const { execution } = result;
      // S3.1 (changed assertion, was satisfied / applicable): 50 cm and 30 cm are two distinct stated quantities spread over two actions, so the server cannot
      // verify which belongs to which: the executable result is capped at partial with required approval.
      expect(execution.outcome).toBe('partial');
      expect(execution.applicable).toBe(false);
      expect(execution.requiresApproval).toBe(true);
      expect(execution.satisfiedActionIds).toEqual(['a1', 'a2']);
      const at = (id: string) => execution.scene.items.find((i) => i.id === id)!.position;
      expect(at('chair-1').x).toBeCloseTo(3.9, 1);
      expect(at('chair-2').x).toBeCloseTo(4.1, 1);
      expect(at('table-1')).toEqual(scene.items.find((i) => i.id === 'table-1')!.position);
      const report = planReportOf({ built, execution, outcome: execution.outcome, applicable: false, requiresApproval: true, baseVersion: BASE_VERSION, scene: execution.scene, withScene: true });
      expect(report.actions.map((a) => [a.actionId, a.status, a.mode])).toEqual([['a1', 'satisfied', 'move'], ['a2', 'satisfied', 'move']]);
      expect(report.actions.map((a) => a.attribution)).toEqual([{ quantity: 'model_attributed', direction: 'source_verified' }, { quantity: 'model_attributed', direction: 'source_verified' }]);
      expect(report.failures?.map((f) => f.category)).toEqual(['quantity_mismatch', 'quantity_mismatch']);
      expect(report.actions[0]!.movedM).toBeCloseTo(0.5, 1);
      expect(reverifyLedger({ built, execution, scene: execution.scene, room, products })).toEqual({ ok: true });
      expect(intentStatusOfPlan(execution.outcome)).toBe('partial');
    }
  });

  it('a partial plan (one feasible, one impossible) is partial, needs approval', () => {
    const { run: result } = run(proposal({
      userRequest: 'Move one armchair 50 cm west and put the other 12 m from the coffee table.',
      actions: [{ id: 'a1', targetId: 'chair-1', mode: 'move', destination: [west(0.5)] }, { id: 'a2', targetId: 'chair-2', mode: 'achieve', destination: [{ kind: 'distance', referenceId: 'table-1', distanceM: 12 }] }],
    }));
    expect(result.stage).toBe('executed');
    if (result.stage !== 'executed') return;
    expect(result.execution.outcome).toBe('partial');
    expect(result.execution.requiresApproval).toBe(true);
    expect(result.execution.satisfiedActionIds).toEqual(['a1']);
    expect(intentStatusOfPlan('partial')).toBe('partial');
  });

  it('unsupported text is residual (S3.1, was: the whole plan refused): the actions run, the outcome is partial needing approval, the text is reported and never satisfied', () => {
    const { built, run: result } = run(proposal({ userRequest: 'Move both armchairs 30 cm west and put the lamp in the corner.', actions: [{ id: 'a1', targetId: 'chair-1', mode: 'move', destination: [west(0.3)] }, { id: 'a2', targetId: 'chair-2', mode: 'move', destination: [west(0.3)] }], unsupported: ['in the corner'] }));
    expect(result.stage).toBe('executed');
    if (result.stage !== 'executed') return;
    expect(result.execution).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true });
    expect(built.residual).toEqual([{ text: 'in the corner', status: 'unsupported' }]);
    const report = planReportOf({ built, execution: result.execution, outcome: 'partial', applicable: false, requiresApproval: true, baseVersion: BASE_VERSION, scene: result.execution.scene, withScene: true });
    expect(report.residual).toEqual([{ text: 'in the corner', status: 'unsupported' }]);
    // S3.1 review fix: "30 cm" stated once, carried by both actions -> also model-attributed (the plan is partial anyway because of the residual).
    expect(report.failures).toEqual([{ category: 'unsupported', code: 'RESIDUAL_UNSUPPORTED', detail: 'in the corner' },
      { category: 'quantity_mismatch', code: 'QUANTITY_MODEL_ATTRIBUTED', actionId: 'a1' }, { category: 'quantity_mismatch', code: 'QUANTITY_MODEL_ATTRIBUTED', actionId: 'a2' }]);
  });

  it('FIX-01 Part 8: a structured move plus residual phrases (legacyGroupToPlan with unsupported) executes the move and is partial, needing approval, naming the residual', () => {
    const plan = legacyGroupToPlan({ designId: DESIGN_ID, designVersion: BASE_VERSION, userRequest: 'Move the armchair 30 cm west, in the corner.', targetIds: ['chair-1'], destination: [west(0.3)], unsupported: ['in the corner'] });
    expect(plan?.unsupported).toEqual(['in the corner']);
    const { built, run: result } = run(plan!);
    expect(result.stage).toBe('executed');
    if (result.stage !== 'executed') return;
    expect(result.execution).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true });
    expect(built.residual).toEqual([{ text: 'in the corner', status: 'unsupported' }]);
    const moved = result.execution.scene.items.find((i) => i.id === 'chair-1')!, before = scene.items.find((i) => i.id === 'chair-1')!;
    expect(before.position.x - moved.position.x).toBeCloseTo(0.3, 1);
    expect(legacyGroupToPlan({ designId: DESIGN_ID, designVersion: BASE_VERSION, userRequest: 'x', targetIds: ['chair-1'], destination: [west(0.3)] })?.unsupported).toBeUndefined();
  });

  it('a plan with ONLY residual requirements (nothing executable) is refused as unsupported, as before', () => {
    const built = build(proposal());
    if (!built.ok) throw new Error('build');
    const result = executeServerPlan({ ...built.built, plan: { ...built.built.plan, actions: [] }, residual: [{ text: 'paint the wall', status: 'deferred' }] }, { design, room, products });
    expect(result).toMatchObject({ stage: 'refused', outcome: 'unsupported', refusal: { code: 'UNSUPPORTED_OPERATION' } });
  });

  it('a stale saved scene (digest differs from the bound baseline) is refused as stale', () => {
    const built = build(proposal());
    if (!built.ok) throw new Error('build');
    const moved = { ...scene, items: scene.items.map((i) => (i.id === 'lamp-1' ? { ...i, position: { ...i.position, x: 5.0 } } : i)) };
    const result = executeServerPlan(built.built, { design: { ...design, scene: moved }, room, products });
    expect(result.stage === 'executed' && result.execution.outcome).toBe('stale');
  });
});
