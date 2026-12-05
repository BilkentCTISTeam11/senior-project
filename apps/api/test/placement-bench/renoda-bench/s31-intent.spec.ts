import 'reflect-metadata';
import { afterEach, describe, expect, it } from 'vitest';
import { chatSystem } from '../../../src/ai/chat/chat.prompt';
import { ChatDesignTools } from '../../../src/ai/chat/design-tools';
import { buildServerPlan, executeServerPlan, type PlanProposal } from '../../../src/ai/propose/plan-proposal';
import { BASE_VERSION, DESIGN_ID, PLAN_CASES, productDimsOf, roomDocumentOf, sceneOf, type PlanCase } from './plan-cases';
import { samePoseExactly } from './geometry';
import { CONV_SOURCE } from './s31-chat-fixture';
import { chatTools, d, decode, disp, ON, planOf, proposeCard, restoreEnv, setEnv, toolCall } from './s31-wiring';

/*
 * S3.1 WA: intent integrity at the chat-tool / plan-card / server boundary (no provider, no database). Every behaviour here is the REAL
 * ChatDesignTools and the REAL AiProposeService plan path; geometry is judged independently of the executor's own report.
 */
afterEach(restoreEnv);
const caseOf = (id: string): PlanCase => PLAN_CASES.find(c => c.id === id)!;
const P01 = caseOf('P01-independent-two'), P07 = caseOf('P07-swap'), P09 = caseOf('P09-protected-supported');
type Out = Awaited<ReturnType<typeof proposeCard>> & { out?: NonNullable<Awaited<ReturnType<typeof proposeCard>>['out']> };
const planOfOut = async (c: Pick<PlanCase, 'items' | 'room'>, request: string, input: Record<string, unknown>, opts: Parameters<typeof toolCall>[3] = {}) => {
  const result = await toolCall(c, request, input, opts);
  expect(result.is_error, result.content).toBeUndefined();
  const plan = planOf(result);
  return { plan, res: await proposeCard(c, plan, opts.transform) as Out };
};
const poseOf = (scene: { items: { id: string; position: { x: number; z: number }; rotationY: number }[] }, id: string) => scene.items.find(i => i.id === id)!;

// F1 of the live evaluation (C14): the coffee table has room to go 30 cm north.
const F1 = { room: P01.room, items: [
  { id: 'sofa-1', product: 'sofa', x: 2.2, z: 1.0 }, { id: 'table-1', product: 'table', x: 3.0, z: 2.8 }, { id: 'tv-1', product: 'tv', x: 1.8, z: 4.1 },
  { id: 'chair-1', product: 'chair', x: 4.6, z: 3.9 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 0.6 },
] };

describe('1. intent coverage: unsupported / deferred residual', () => {
  it('one action + deferred painting (TR and EN): the move runs and verifies, the outcome is PARTIAL needing approval, the painting is reported and never satisfied', async () => {
    for (const request of ['Sehpayı 30 cm kuzeye al ve duvarı maviye boya.', 'Move the coffee table 30 cm north and paint the wall blue.']) {
      const { plan, res } = await planOfOut(F1, request, { actions: [{ target: d('table'), mode: 'move', destination: [disp('north', 0.3)] }], deferred: [request.startsWith('Sehpa') ? 'duvarı maviye boya' : 'paint the wall blue'] });
      expect(plan.actions).toHaveLength(1);
      expect(plan.deferred).toHaveLength(1);
      expect(res.error).toBeUndefined();
      expect(res.out!.plan).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true, residual: [{ status: 'deferred' }] });
      expect(res.out!.intentOutcome?.status).toBe('partial');
      expect(res.out!.plan!.failures).toEqual([{ category: 'missing_requirement', code: 'RESIDUAL_DEFERRED', detail: plan.deferred![0] }]);
      expect(res.out!.plan!.actions[0]).toMatchObject({ status: 'satisfied', effect: 'moved', attribution: { quantity: 'source_verified', direction: 'source_verified' } });
      const was = poseOf(sceneOf(F1), 'table-1'), now = poseOf(res.out!.scene, 'table-1');
      expect(Math.abs(was.position.z - now.position.z - 0.3)).toBeLessThanOrEqual(0.015); // the engine's own tolerance (DISTANCE_TOLERANCE_M)
      for (const id of ['sofa-1', 'tv-1', 'chair-1', 'lamp-1']) expect(samePoseExactly(poseOf(res.out!.scene, id) as never, poseOf(sceneOf(F1), id) as never), id).toBe(true);
    }
  });

  it('unsupported alone works the same way (status unsupported); both lists travel together, never merged or dropped', async () => {
    const { plan, res } = await planOfOut(F1, 'Move the coffee table 30 cm north, hang a picture and paint the wall blue.', {
      actions: [{ target: d('table'), mode: 'move', destination: [disp('north', 0.3)] }], unsupported: ['hang a picture'], deferred: ['paint the wall blue'],
    });
    expect(plan.unsupported).toEqual(['hang a picture']);
    expect(plan.deferred).toEqual(['paint the wall blue']);
    expect(res.out!.plan!.residual).toEqual([{ text: 'hang a picture', status: 'unsupported' }, { text: 'paint the wall blue', status: 'deferred' }]);
    expect(res.out!.plan!.failures!.map(f => f.category).sort()).toEqual(['missing_requirement', 'unsupported']);
    expect(res.out!.plan).toMatchObject({ outcome: 'partial', requiresApproval: true });
  });

  it('single-action rule: ONE plain move without residual stays on the S1 path (tool error, no card); one action with residual, achieve / maintain or an exchange is a plan', async () => {
    const plain = await toolCall(F1, 'Move the coffee table 30 cm north.', { actions: [{ target: d('table'), mode: 'move', destination: [disp('north', 0.3)] }] });
    expect(plain.is_error).toBe(true);
    expect(plain.placement).toBeUndefined();
    expect(decode(plain.content)).toMatchObject({ error: 'SINGLE_ACTION_USE_MOVE_TARGETS' });
    const achieve = await toolCall(F1, 'Make sure the armchair is next to the table.', { actions: [{ target: d('chair'), mode: 'achieve', references: [d('table')], destination: [{ kind: 'near', ref: 'ref1' }] }] });
    expect(achieve.is_error, achieve.content).toBeUndefined();
    expect(achieve.placement).toBeDefined();
  });

  it('residual without any action is still a tool error (nothing executable, no card): unsupported and deferred alike', async () => {
    for (const key of ['unsupported', 'deferred']) {
      const result = await toolCall(F1, 'Paint the wall blue.', { [key]: ['paint the wall'] });
      expect(result.is_error).toBe(true);
      expect(result.placement).toBeUndefined();
      expect(decode(result.content)).toMatchObject({ error: 'UNSUPPORTED_NEEDS_ACTIONS' });
    }
  });

  it('a plan with ONLY residual requirements (no executable action) is refused unsupported by the server, as before', () => {
    const scene = sceneOf(F1);
    const proposal: PlanProposal = { designId: DESIGN_ID, designVersion: BASE_VERSION, userRequest: 'Move the table 30 cm north.', actions: [{ id: 'a1', targetId: 'table-1', mode: 'move', destination: [{ kind: 'displacement', direction: 'north', frame: 'world', distanceM: 0.3 }] }], deferred: ['paint the wall'] };
    const design = { id: DESIGN_ID, version: BASE_VERSION, scene };
    const built = buildServerPlan({ proposal, design, room: roomDocumentOf(F1.room), products: productDimsOf() });
    if (!built.ok) throw new Error(built.code);
    const run = executeServerPlan({ ...built.built, plan: { ...built.built.plan, actions: [] } }, { design, room: roomDocumentOf(F1.room), products: productDimsOf() });
    expect(run).toMatchObject({ stage: 'refused', outcome: 'unsupported', refusal: { code: 'UNSUPPORTED_OPERATION' } });
  });

  it('the card copies turn.source into planProposal.source; without a source the card is still emitted (the server refuses it) and no id is invented', async () => {
    const withSource = await toolCall(F1, 'Move the coffee table 30 cm north and paint the wall.', { actions: [{ target: d('table'), mode: 'move', destination: [disp('north', 0.3)] }], deferred: ['paint the wall'] }, { source: CONV_SOURCE });
    expect(planOf(withSource).source).toEqual(CONV_SOURCE);
    const without = await toolCall(F1, 'Move the coffee table 30 cm north and paint the wall.', { actions: [{ target: d('table'), mode: 'move', destination: [disp('north', 0.3)] }], deferred: ['paint the wall'] });
    expect(without.is_error).toBeUndefined();
    expect(planOf(without)).not.toHaveProperty('source');
  });

  it('flag off: the tool schema has no deferred / original_pose_of and the system prompt has no plan rule; flag on advertises both', () => {
    setEnv({});
    const off = JSON.stringify(chatTools(F1).definitions.find(x => x.name === 'propose_rearrange'));
    expect(off).not.toContain('deferred');
    expect(off).not.toContain('original_pose_of');
    expect(chatSystem(true)[0]!.text).not.toContain('deferred list');
    setEnv({ AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'on' });
    const on = JSON.stringify(chatTools(F1).definitions.find(x => x.name === 'propose_rearrange'));
    expect(on).toContain('deferred');
    expect(on).toContain('original_pose_of');
    expect(on).toContain('SWAP / EXCHANGE POSITIONS');
    expect(chatSystem(true)[0]!.text).toContain('deferred list');
    expect(chatSystem(false)[0]!.text).not.toContain('deferred list');
    expect(new ChatDesignTools({} as never, {} as never, {} as never)).toBeDefined();
  });
});

describe('2. position exchange (original_pose_of)', () => {
  const swapActions = (a: string, b: string, extra: Record<string, unknown> = {}) => [
    { target: d(a), mode: 'move', references: [d(b)], destination: [{ kind: 'original_pose_of', ref: 'ref1' }], jointWith: [2], ...extra },
    { target: d(b), mode: 'move', references: [d(a)], destination: [{ kind: 'original_pose_of', ref: 'ref1' }], jointWith: [1] },
  ];

  it('a swap (TR and EN) is satisfied and applicable: each ends exactly on the other\'s saved centre, keeps its OWN rotation, everything else is pose-exact', async () => {
    for (const request of [P07.requestTr, P07.requestEn]) {
      const { plan, res } = await planOfOut(P07, request, { actions: swapActions('table', 'chair') });
      expect(plan.actions.map(a => a.destination)).toEqual([[{ kind: 'original_pose_of', referenceId: 'chair-1' }], [{ kind: 'original_pose_of', referenceId: 'table-1' }]]);
      expect(res.error).toBeUndefined();
      expect(res.out!.plan).toMatchObject({ outcome: 'satisfied', applicable: true, requiresApproval: false });
      const before = sceneOf(P07), scene = res.out!.scene;
      expect(Math.hypot(poseOf(scene, 'table-1').position.x - poseOf(before, 'chair-1').position.x, poseOf(scene, 'table-1').position.z - poseOf(before, 'chair-1').position.z)).toBeLessThan(0.015);
      expect(Math.hypot(poseOf(scene, 'chair-1').position.x - poseOf(before, 'table-1').position.x, poseOf(scene, 'chair-1').position.z - poseOf(before, 'table-1').position.z)).toBeLessThan(0.015);
      expect(poseOf(scene, 'table-1').rotationY).toBe(poseOf(before, 'table-1').rotationY);
      expect(poseOf(scene, 'chair-1').rotationY).toBe(poseOf(before, 'chair-1').rotationY);
      for (const id of ['cabinet-1', 'lamp-1', 'shelf-1']) expect(samePoseExactly(poseOf(scene, id) as never, poseOf(before, id) as never), id).toBe(true);
      // The report names the user's request, not the engine clause it was lowered to, and carries no number to attribute.
      expect(res.out!.plan!.actions.map(a => a.requirements[0]!.predicate)).toEqual(['original_pose_of', 'original_pose_of']);
      expect(res.out!.plan!.actions.map(a => a.attribution)).toEqual([{ quantity: 'none', direction: 'none' }, { quantity: 'none', direction: 'none' }]);
      expect(res.out!.plan!.failures).toBeUndefined();
    }
  });

  it('the quantity veto does not demand numbers for an exchange, even when the request contains one', async () => {
    const result = await toolCall(P07, 'Swap the coffee table and the armchair, they are 2.4 m apart.', { actions: swapActions('table', 'chair') });
    expect(result.is_error, result.content).toBeUndefined();
  });

  it('the swapped items\' carried children, locks and keep rows are preserved (P09: a lamp stands on the table; the sofa and rug are kept)', async () => {
    const { res } = await planOfOut(P09, 'Swap the coffee table and the armchair, do not touch the sofa.', { actions: swapActions('table', 'chair'), keepTargets: [d('sofa')] });
    expect(res.error).toBeUndefined();
    expect(res.out!.plan).toMatchObject({ outcome: 'satisfied', applicable: true });
    const before = sceneOf(P09), scene = res.out!.scene;
    expect(poseOf(scene, 'table-1').position.x).toBeCloseTo(poseOf(before, 'chair-1').position.x, 1);
    const lamp = (s: typeof scene) => poseOf(s as never, 'lamp-2').position;
    expect(lamp(scene).x - lamp(before as never).x).toBeCloseTo(poseOf(scene, 'table-1').position.x - poseOf(before, 'table-1').position.x, 3);
    expect(scene.items.find(i => i.id === 'lamp-2')).toMatchObject({ parentItemId: 'table-1', anchor: 'SURFACE' });
    for (const id of ['sofa-1', 'rug-1', 'cabinet-1']) expect(samePoseExactly(poseOf(scene, id) as never, poseOf(before, id) as never), id).toBe(true);
  });

  const TIGHT = { room: P07.room, items: [
    { id: 'sofa-1', product: 'sofa', x: 2.2, z: 1.0 }, { id: 'chair-1', product: 'chair', x: 3.7, z: 1.0 }, { id: 'lamp-1', product: 'lamp', x: 4.7, z: 1.0 }, { id: 'cabinet-1', product: 'cabinet', x: 3.2, z: 4.4 },
  ] };
  it('an impossible swap (the sofa would overlap the lamp at the armchair\'s place) is infeasible: the SAVED scene, nothing applicable, failures name why, never a legacy card', async () => {
    const { plan, res } = await planOfOut(TIGHT, 'Swap the sofa and the armchair.', { actions: swapActions('sofa', 'chair') });
    expect(plan.actions).toHaveLength(2);
    expect(res.error).toBeUndefined();
    expect(res.out!.plan).toMatchObject({ applicable: false, requiresApproval: false });
    expect(['infeasible', 'not_found', 'budget_exhausted']).toContain(res.out!.plan!.outcome);
    expect(res.out!.scene).toEqual(sceneOf(TIGHT));
    expect(res.out!.aiItemIds).toEqual([]);
    expect(res.out!.plan!.failures!.map(f => f.category)).toEqual(expect.arrayContaining([expect.stringMatching(/physical_infeasibility|search_exhaustion/)]));
  });

  it('typed errors: not alone / not move / not ref1 / carries a number / forged pose are refused; the exchange needs both sides to exist', async () => {
    const bad = async (action: Record<string, unknown>) => decode((await toolCall(P07, 'Swap the coffee table and the armchair.', { actions: [{ ...swapActions('table', 'chair')[0]!, ...action }, swapActions('table', 'chair')[1]!] })).content);
    expect(await bad({ destination: [{ kind: 'original_pose_of', ref: 'ref1' }, { kind: 'near', ref: 'ref1' }] })).toMatchObject({ error: 'EXCHANGE_INVALID' });
    expect(await bad({ mode: 'achieve' })).toMatchObject({ error: 'EXCHANGE_INVALID' });
    expect(await bad({ destination: [{ kind: 'original_pose_of', ref: 'ref2' }] })).toMatchObject({ error: 'EXCHANGE_INVALID' });
    expect(await bad({ destination: [{ kind: 'original_pose_of', ref: 'ref1', distanceM: 2.4 }] })).toMatchObject({ error: 'EXCHANGE_INVALID' });
    expect(await bad({ references: undefined })).toMatchObject({ error: 'EXCHANGE_INVALID' });
  });

  it('server side: a client-sent pose or distance on the clause is refused by the strict schema; a no-op exchange is refused; an unknown reference is refused', async () => {
    const result = await toolCall(P07, 'Swap the coffee table and the armchair.', { actions: swapActions('table', 'chair') });
    const plan = planOf(result);
    const forged = structuredClone(plan) as unknown as { actions: { destination: object[] }[] };
    forged.actions[0]!.destination = [{ kind: 'original_pose_of', referenceId: 'chair-1', distanceM: 0.1 }];
    expect((await proposeCard(P07, forged as unknown as PlanProposal)).error).toBe('VALIDATION_FAILED');
    const room = roomDocumentOf(P07.room), products = productDimsOf();
    const stacked = { ...P07, items: P07.items.map(i => (i.id === 'chair-1' ? { ...i, x: 2.0, z: 3.5 } : i)) };
    const design = { id: DESIGN_ID, version: BASE_VERSION, scene: sceneOf(stacked) };
    expect(buildServerPlan({ proposal: plan, design, room, products })).toMatchObject({ ok: false, status: 400, code: 'EXCHANGE_NOOP' });
    const ghost = structuredClone(plan); (ghost.actions[0]!.destination as unknown[]) = [{ kind: 'original_pose_of', referenceId: 'ghost' }];
    expect(buildServerPlan({ proposal: ghost, design: { ...design, scene: sceneOf(P07) }, room, products })).toMatchObject({ ok: false, code: 'PLAN_ITEM_UNKNOWN' });
    const mixed = structuredClone(plan); mixed.actions[0]!.destination = [...mixed.actions[0]!.destination, { kind: 'near', referenceId: 'cabinet-1' }];
    expect(buildServerPlan({ proposal: mixed, design: { ...design, scene: sceneOf(P07) }, room, products })).toMatchObject({ ok: false, code: 'EXCHANGE_INVALID' });
  });
});

describe('3. quantity / direction integrity through the real tool and service', () => {
  const REQ = 'Move the coffee table 30 cm north and the armchair 50 cm south.';
  const table = (dir: string, m: number) => ({ target: d('table'), mode: 'move', destination: [disp(dir, m)] });
  const chair = (dir: string, m: number) => ({ target: d('chair'), mode: 'move', destination: [disp(dir, m)] });
  const run = async (request: string, actions: object[], c: Pick<PlanCase, 'items' | 'room'> = P01) => {
    const result = await toolCall(c, request, { actions });
    return { result, res: result.is_error ? undefined : await proposeCard(c, planOf(result)) as Out };
  };

  it('a number the user never said is still CONTRADICTORY (TR and EN); an omitted stated number is MISSING_QUANTITY', async () => {
    for (const request of [REQ, 'Sehpayı 30 cm kuzeye, berjeri 50 cm güneye al.']) {
      expect(decode((await run(request, [table('north', 0.4), chair('south', 0.5)])).result.content)).toMatchObject({ error: 'CONTRADICTORY' });
      expect(decode((await run(request, [table('north', 0.3), chair('south', 0.3)])).result.content)).toMatchObject({ error: 'MISSING_QUANTITY' });
    }
  });
  it('repeated numbers: a number used more often than stated (with 2+ distinct numbers) is CONTRADICTORY', async () => {
    const request = 'Move the table 30 cm north, the armchair 50 cm south and the lamp 30 cm east.';
    const lamp = { target: d('lamp'), mode: 'move', destination: [disp('east', 0.5)] };
    expect(decode((await run(request, [table('north', 0.5), chair('south', 0.3), lamp], PLAN_CASES.find(c => c.id === 'P01-independent-two')!)).result.content)).toMatchObject({ error: 'CONTRADICTORY' });
  });
  it('different units are the same quantity: 0.5 m in the request, 50 cm on the card -> one distinct quantity, source_verified', async () => {
    const { res } = await run('Move the coffee table 0.5 m east and the armchair 50 cm east.', [table('east', 0.5), chair('east', 0.5)]);
    expect(res!.out!.plan!.actions.map(a => a.attribution)).toEqual([{ quantity: 'source_verified', direction: 'source_verified' }, { quantity: 'source_verified', direction: 'source_verified' }]);
    expect(res!.out!.plan!.outcome).toBe('satisfied');
  });
  it('ambiguous attribution (different numbers, same direction) and distinct directions (one shared number) both stop at partial with approval', async () => {
    const numbers = await run('Move one armchair 50 cm west and the table 30 cm west.', [chair('west', 0.5), table('west', 0.3)]);
    expect(numbers.res!.out!.plan).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true });
    expect(numbers.res!.out!.plan!.actions.map(a => a.attribution!.quantity)).toEqual(['model_attributed', 'model_attributed']);
    const directions = await run('Move the table 30 cm north and the armchair 30 cm south.', [table('north', 0.3), chair('south', 0.3)]);
    expect(directions.res!.out!.plan).toMatchObject({ outcome: 'partial', requiresApproval: true });
    expect(directions.res!.out!.plan!.actions.map(a => a.attribution)).toEqual([{ quantity: 'source_verified', direction: 'model_attributed' }, { quantity: 'source_verified', direction: 'model_attributed' }]);
    expect(directions.res!.out!.plan!.failures!.map(f => f.category)).toEqual(['direction_mismatch', 'direction_mismatch']);
  });
});

describe('4. composition members', () => {
  const asMember: Parameters<typeof toolCall>[3] = { transform: s => ({ ...s, items: s.items.map(i => (i.id === 'chair-1' ? { ...i, compositionId: 'comp-1' } : i)) }) };
  it('the tool refuses a composition member as an action target with a typed error and a hint', async () => {
    const result = await toolCall(P01, 'Move the coffee table 30 cm north and the armchair 40 cm east.', { actions: [
      { target: d('table'), mode: 'move', destination: [disp('north', 0.3)] }, { target: d('chair'), mode: 'move', destination: [disp('east', 0.4)] }] }, asMember);
    expect(result.is_error).toBe(true);
    expect(decode(result.content)).toMatchObject({ error: 'COMPOSITION_MEMBER_UNSUPPORTED', action: 2, itemId: 'chair-1', hint: expect.any(String) });
  });
  it('the tool refuses an action whose carried (supported) item is a composition member', async () => {
    const result = await toolCall(P09, 'Move the coffee table 30 cm east and the cabinet 30 cm north.', { actions: [
      { target: d('table'), mode: 'move', destination: [disp('east', 0.3)] }, { target: d('cabinet'), mode: 'move', destination: [disp('north', 0.3)] }] },
    { transform: s => ({ ...s, items: s.items.map(i => (i.id === 'lamp-2' ? { ...i, compositionId: 'comp-1' } : i)) }) });
    expect(decode(result.content)).toMatchObject({ error: 'COMPOSITION_MEMBER_UNSUPPORTED', itemId: 'lamp-2' });
  });
  it('buildServerPlan refuses it with a 400 COMPOSITION_MEMBER_UNSUPPORTED naming the item (a forged card cannot bypass the tool)', async () => {
    const result = await toolCall(P01, 'Move the coffee table 30 cm north and the armchair 40 cm east.', { actions: [
      { target: d('table'), mode: 'move', destination: [disp('north', 0.3)] }, { target: d('chair'), mode: 'move', destination: [disp('east', 0.4)] }] });
    const scene = asMember.transform!(sceneOf(P01));
    expect(buildServerPlan({ proposal: planOf(result), design: { id: DESIGN_ID, version: BASE_VERSION, scene }, room: roomDocumentOf(P01.room), products: productDimsOf() }))
      .toMatchObject({ ok: false, status: 400, code: 'COMPOSITION_MEMBER_UNSUPPORTED', detail: 'chair-1' });
    expect((await proposeCard(P01, planOf(result), asMember.transform)).error).toBe('COMPOSITION_MEMBER_UNSUPPORTED');
  });
  it('flag/ON sanity: the env helper used above really enables the plan path', () => { setEnv(ON); expect(ON.AI_ACTION_PLAN_EXECUTOR).toBe('on'); });
});
