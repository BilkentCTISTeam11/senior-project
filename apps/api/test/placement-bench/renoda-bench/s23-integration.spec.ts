import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { RoomDocumentSchema, emptyScene } from '@keyif/scene-schema';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatDesignTools } from '../../../src/ai/chat/design-tools';
import { DesignProposeDto } from '../../../src/ai/propose/propose.dto';
import type { PlanProposal } from '../../../src/ai/propose/plan-proposal';
import type { ProposalResponse } from '../../../src/ai/propose/propose.types';
import { AiProposeService } from '../../../src/ai/propose/propose.service';
import {
  BASE_VERSION, DESIGN_ID, MIN_PROGRESS, NEAR_MAX_GAP, BETWEEN_LATERAL, PLAN_CASES, PRODUCTS, TOL,
  effectContribution, posesOf, productDimsOf, productIdOf, roomDocumentOf, sceneOf, sceneIssues, sizesOf, type ItemSpec, type PlanCase,
} from './plan-cases';
import { chatBinder } from './s31-chat-fixture';
import { betweenProjection, footprintGap, samePoseExactly } from './geometry';

/*
 * S2.3 Phase E: scripted end-to-end scenarios. A scripted model tool input goes through the REAL ChatDesignTools resolver (card
 * `planProposal`), then that card is sent, unchanged, to the REAL AiProposeService plan path (validate + executor + post-checks) with fake
 * ports (no provider, no database). The geometry is judged independently with the bench helpers, never with the executor's own report.
 */

const OWNER = 'owner';
const caseOf = (id: string): PlanCase => PLAN_CASES.find(c => c.id === id)!;
const slug = (product: string) => PRODUCTS[product]!.category;
/** A descriptor of the (single) item of a product kind, the way a model names it. */
const d = (product: string) => ({ category: slug(product), selector: 'only' });
const TABLE_CLOSER = { target: d('table'), mode: 'move', references: [d('cabinet')], destination: [{ kind: 'closer', ref: 'ref1', amount: 'little' }] };
const chairEast = (m: number) => ({ target: d('chair'), mode: 'move', destination: [disp('east', m)] });
const PAIR = (m = 0.4) => [TABLE_CLOSER, chairEast(m)];
const disp = (direction: string, distanceM: number) => ({ kind: 'displacement', direction, distanceM });

// Owner decision 2026-12-09: unset means ON; the "off" states here are the kill switch, so an unlisted key is set to 'off'.
const ENV_KEYS = ['AI_TARGETED_MOVE', 'AI_ACTION_PLAN_EXECUTOR', 'AI_TARGETED_EXECUTOR'] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
const setEnv = (values: Partial<Record<(typeof ENV_KEYS)[number], string>>) => {
  for (const k of ENV_KEYS) process.env[k] = values[k] !== undefined ? values[k] : 'off';
};
afterEach(() => { for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; } });
const ON = { AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'on' } as const;

// -- chat side -------------------------------------------------------------------------------------------------------------------------------
type Detail = { id: string; roomId: string; version: number; name: string; itemCount: number; scene: ReturnType<typeof sceneOf>; cost: { total: number } };
function chatWorld(c: Pick<PlanCase, 'items' | 'room'>, version = BASE_VERSION) {
  const scene = sceneOf(c);
  const detail: Detail = { id: DESIGN_ID, roomId: scene.roomId, version, name: 'Salon', itemCount: scene.items.length, scene, cost: { total: 0 } };
  const designs = { get: vi.fn().mockResolvedValue(detail), catalogFor: vi.fn().mockResolvedValue({ dims: productDimsOf(), priced: new Map() }), propose: vi.fn(), save: vi.fn() };
  const products = { detailForAiById: vi.fn() };
  const room = RoomDocumentSchema.parse(roomDocumentOf(c.room));
  const prisma = { product: { findMany: vi.fn().mockResolvedValue([]) }, room: { findFirst: vi.fn().mockResolvedValue({ id: scene.roomId, name: 'Room', document: room }), findMany: vi.fn().mockResolvedValue([{ id: scene.roomId, name: 'Room', document: room, designs: [{ id: DESIGN_ID }] }]) } };
  const tools = new ChatDesignTools(prisma as never, designs as never, products as never);
  return { tools, designs };
}
const decode = (content: string) => JSON.parse(content.split('\n')[1]!) as Record<string, unknown>;
const schemaOf = (tools: ChatDesignTools) => JSON.stringify(tools.definitions.find(x => x.name === 'propose_rearrange'));

interface ModelAction { target: object; mode: string; references?: object[]; destination: object[]; dependsOn?: number[]; jointWith?: number[] }
async function cardOf(c: PlanCase, userRequest: string, actions: ModelAction[], extra: Record<string, unknown> = {}, version = BASE_VERSION) {
  setEnv(ON);
  const { tools } = chatWorld(c, version);
  const result = await tools.execute('propose_rearrange', { designId: DESIGN_ID, note: userRequest.slice(0, 190), actions, ...extra }, OWNER, undefined, { userRequest });
  return result;
}
async function planCard(c: PlanCase, userRequest: string, actions: ModelAction[], extra: Record<string, unknown> = {}): Promise<PlanProposal> {
  const result = await cardOf(c, userRequest, actions, extra);
  expect(result.is_error, result.content).toBeUndefined();
  const placement = result.placement as { kind: string; planProposal?: PlanProposal; moveItemIds?: unknown } | undefined;
  expect(placement?.kind).toBe('rearrange');
  expect(placement).not.toHaveProperty('moveItemIds');
  expect(placement?.planProposal).toBeDefined();
  return structuredClone(placement!.planProposal!);
}

// -- API side (fake ports, real pipeline pieces) ---------------------------------------------------------------------------------------------
const OK_EVAL = async () => ({ validation: { ok: true, issues: [], clearances: [] }, cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, dims: productDimsOf() });
function apiWorld(c: Pick<PlanCase, 'items' | 'room'>, opts: { version?: number; scene?: ReturnType<typeof sceneOf> } = {}) {
  const scene = opts.scene ?? sceneOf(c);
  const design = { id: DESIGN_ID, roomId: scene.roomId, version: opts.version ?? BASE_VERSION, scene };
  const designs = {
    owned: vi.fn(async (userId: string) => { if (userId !== OWNER) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' }); return design; }),
    roomDocument: vi.fn(async () => roomDocumentOf(c.room)),
    evaluate: vi.fn(OK_EVAL), assertProductRules: vi.fn(async () => undefined),
  };
  const entitlements = {
    aiProposalReceipt: vi.fn(async () => null),
    assertUser: vi.fn(async () => undefined), assertPlacements: vi.fn(async () => undefined), placementHeadroom: vi.fn(async () => ({ perRoom: null, total: null, others: 0 })), assertAiPropose: vi.fn(),
    forUser: vi.fn(async () => ({ placementsPerDesign: { used: 0, limit: 15 }, credits: { total: 2 }, aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 })),
    consumeAiProposal: vi.fn(async (_u: string, _c: unknown, snapshot: unknown) => ({ id: 'receipt-1', proposalJson: snapshot })),
  };
  const lease = { subject: 'user:u1', renew: vi.fn(), release: vi.fn(async () => undefined) };
  const leases = { acquire: vi.fn(async () => lease) };
  const usage = { operationUsage: vi.fn(async () => ({ rows: [], calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 0n, durationMs: 0 })) };
  const limits = { assertDailyOperations: vi.fn(async () => undefined), assertUserMonthlyBudget: vi.fn(async () => undefined) };
  const candidates = { pinnedFor: vi.fn(async () => []) };
  const pipeline = { run: vi.fn(async () => { throw new Error('the plan path must never run the S1 pipeline / a provider'); }) };
  const prisma = { aiProposalReceipt: { findUnique: vi.fn() }, interactionEvent: { create: vi.fn() }, aiChatMessage: binder.aiChatMessage };
  const homes = { contextForRoom: vi.fn(async () => null) };
  const service = new AiProposeService(
    designs as never, entitlements as never, candidates as never, leases as never, usage as never, limits as never,
    { styles: async () => ['modern'], categories: async () => ['lambader'] } as never, pipeline as never, prisma as never, { get: () => false } as never, homes as never,
  );
  return { service, designs, entitlements, pipeline, scene };
}
// S3.1: the plan path needs the stored chat turn of the card (its text is registered here, as the chat service would have stored it).
const binder = chatBinder(OWNER);
const dtoOf = (plan: PlanProposal, over: Partial<DesignProposeDto> = {}): DesignProposeDto =>
  ({ requestKey: 'k-' + Math.random().toString(36).slice(2), baseVersion: BASE_VERSION, brief: 'plan', mode: 'PLACE_ONLY', allowMoveManual: true, plan: binder.bind(plan), ...over }) as DesignProposeDto;
async function propose(c: PlanCase, plan: PlanProposal, flag: string | undefined = 'on', userId = OWNER, over: Partial<DesignProposeDto> = {}, world = apiWorld(c)) {
  setEnv({ AI_TARGETED_MOVE: '1', ...(flag ? { AI_ACTION_PLAN_EXECUTOR: flag } : {}) });
  const out = await world.service.propose(userId, DESIGN_ID, dtoOf(plan, over));
  expect(world.pipeline.run).not.toHaveBeenCalled();
  return { out, world };
}
const codeOf = async (p: Promise<unknown>) => p.then(() => 'RESOLVED', (e: { response?: { code?: string; details?: { rule?: string } } }) => e.response?.details?.rule ?? e.response?.code ?? String(e));

// -- independent geometry ----------------------------------------------------------------------------------------------------------------------
const startOf = (c: PlanCase) => posesOf(sceneOf(c));
const finalOf = (out: ProposalResponse) => posesOf(out.scene);
const movedM = (c: PlanCase, out: ProposalResponse, id: string) => Math.hypot(finalOf(out)[id]!.x - startOf(c)[id]!.x, finalOf(out)[id]!.z - startOf(c)[id]!.z);
const expectUntouched = (c: PlanCase, out: ProposalResponse, except: readonly string[]) => {
  const before = sceneOf(c);
  for (const item of before.items) {
    if (except.includes(item.id)) continue;
    const after = out.scene.items.find(i => i.id === item.id)!;
    expect(samePoseExactly(after as never, item as never), `${item.id} must be pose-exact`).toBe(true);
  }
  expect(out.scene.items.map(i => i.id).sort()).toEqual(before.items.map(i => i.id).sort());
};
const expectSafe = (c: PlanCase, out: ProposalResponse) => expect(sceneIssues(c, finalOf(out)), 'final scene is physically safe').toEqual([]);
const expectSaved = (c: PlanCase, out: ProposalResponse) => { expect(out.scene).toEqual(sceneOf(c)); expect(out.aiItemIds, 'refusal carries no ai items').toEqual([]); };
/** The editor merges only the items listed in aiItemIds: it must be exactly the items whose record differs from the saved scene (targets + carried children). */
const expectAiIds = (c: PlanCase, out: ProposalResponse, mustInclude: readonly string[]) => {
  const before = sceneOf(c);
  const changed = out.scene.items.filter(i => JSON.stringify(i) !== JSON.stringify(before.items.find(b => b.id === i.id))).map(i => i.id).sort();
  expect([...out.aiItemIds].sort()).toEqual(changed);
  for (const id of mustInclude) expect(changed, id).toContain(id);
};

// ===================================================================================================================================================
describe('S2.3 integration: chat tool -> card planProposal -> propose (flag on)', () => {
  const P01 = caseOf('P01-independent-two');

  it('two independent movements (TR and EN): both applicable, table genuinely closer, chair exactly 0.4 m east, rest pose-exact', async () => {
    for (const userRequest of [P01.requestTr, P01.requestEn]) {
      const plan = await planCard(P01, userRequest, [
        { target: d('table'), mode: 'move', references: [d('cabinet')], destination: [{ kind: 'closer', ref: 'ref1', amount: 'little' }] },
        { target: d('chair'), mode: 'move', destination: [disp('east', 0.4)] },
      ]);
      expect(plan.actions).toHaveLength(2);
      expect(plan.actions.map(a => a.targetId)).toEqual(['table-1', 'chair-1']);
      const { out } = await propose(P01, plan);
      expect(out.plan).toMatchObject({ outcome: 'satisfied', applicable: true, requiresApproval: false, baseVersion: BASE_VERSION });
      expect(out.intentOutcome?.status).toBe('satisfied');
      const start = startOf(P01), final = finalOf(out), sizes = sizesOf(P01);
      expect(final['chair-1']!.x - start['chair-1']!.x).toBeCloseTo(0.4, 2);
      expect(Math.abs(final['chair-1']!.z - start['chair-1']!.z)).toBeLessThan(TOL);
      expect(effectContribution('closer', 'table-1', 'cabinet-1', start, final, sizes)).toBeGreaterThanOrEqual(MIN_PROGRESS);
      expect(out.plan!.actions.map(a => [a.actionId, a.status, a.effect])).toEqual([['a1', 'satisfied', 'moved'], ['a2', 'satisfied', 'moved']]);
      expectUntouched(P01, out, ['table-1', 'chair-1']);
      expectAiIds(P01, out, ['table-1', 'chair-1']);
      expectSafe(P01, out);
    }
  });

  it('dependent movement (P02): the chair is near the table at the table\'s NEW pose (it was 1 m away from the old one)', async () => {
    const c = caseOf('P02-dependent-final-pose');
    const plan = await planCard(c, c.requestEn, [
      { target: d('table'), mode: 'move', destination: [disp('east', 0.8)] },
      { target: d('chair'), mode: 'achieve', references: [d('table')], destination: [{ kind: 'near', ref: 'ref1' }], dependsOn: [1] },
    ]);
    expect(plan.actions[1]).toMatchObject({ dependsOn: ['a1'], mode: 'achieve' });
    const { out } = await propose(c, plan);
    expect(out.plan).toMatchObject({ outcome: 'satisfied', applicable: true });
    const start = startOf(c), final = finalOf(out), sizes = sizesOf(c);
    expect(final['table-1']!.x - start['table-1']!.x).toBeCloseTo(0.8, 2);
    expect(footprintGap(start['chair-1']!, sizes['chair-1']!, final['table-1']!, sizes['table-1']!)).toBeGreaterThan(NEAR_MAX_GAP);
    expect(footprintGap(final['chair-1']!, sizes['chair-1']!, final['table-1']!, sizes['table-1']!)).toBeLessThanOrEqual(NEAR_MAX_GAP + TOL);
    expectUntouched(c, out, ['table-1', 'chair-1']);
    expectSafe(c, out);
  });

  it('joint movement (P04): chair exactly 1 m west AND the table next to the chair at its final pose', async () => {
    const c = caseOf('P04-joint');
    const plan = await planCard(c, c.requestEn, [
      { target: d('table'), mode: 'move', references: [d('chair')], destination: [{ kind: 'near', ref: 'ref1' }], jointWith: [2] },
      { target: d('chair'), mode: 'move', destination: [disp('west', 1.0)], jointWith: [1] },
    ]);
    expect(plan.actions.map(a => a.jointWith)).toEqual([['a2'], ['a1']]);
    const { out } = await propose(c, plan);
    expect(out.plan).toMatchObject({ outcome: 'satisfied', applicable: true });
    const start = startOf(c), final = finalOf(out), sizes = sizesOf(c);
    expect(start['chair-1']!.x - final['chair-1']!.x).toBeCloseTo(1.0, 2);
    expect(footprintGap(final['table-1']!, sizes['table-1']!, final['chair-1']!, sizes['chair-1']!)).toBeLessThanOrEqual(NEAR_MAX_GAP + TOL);
    expectUntouched(c, out, ['table-1', 'chair-1']);
    expectSafe(c, out);
  });

  it('greedy dead end (P05): table between sofa and TV AND the chair exactly 1.5 m north; the table is not at the dead-end centre', async () => {
    const c = caseOf('P05-greedy-dead-end');
    const plan = await planCard(c, c.requestEn, [
      { target: d('table'), mode: 'move', references: [d('sofa'), d('tv')], destination: [{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }] },
      { target: d('chair'), mode: 'move', destination: [disp('north', 1.5)] },
    ]);
    const { out } = await propose(c, plan);
    expect(out.plan).toMatchObject({ outcome: 'satisfied', applicable: true });
    const start = startOf(c), final = finalOf(out), sizes = sizesOf(c);
    expect(Math.abs(Math.abs(final['chair-1']!.z - start['chair-1']!.z) - 1.5)).toBeLessThan(TOL);
    const between = betweenProjection(final['table-1']!, final['sofa-1']!, final['tv-1']!);
    expect(between.t).toBeGreaterThan(0); expect(between.t).toBeLessThan(1);
    expect(Math.abs(between.lateral)).toBeLessThanOrEqual(BETWEEN_LATERAL + TOL);
    expect(footprintGap(final['table-1']!, sizes['table-1']!, final['chair-1']!, sizes['chair-1']!)).toBeGreaterThan(0);
    expectUntouched(c, out, ['table-1', 'chair-1']);
    expectSafe(c, out);
  });

  it('swap (P07): each ends exactly where the other started (2.4 m), nothing else moves', async () => {
    const c = caseOf('P07-swap');
    const plan = await planCard(c, c.requestEn, [
      { target: d('table'), mode: 'move', destination: [disp('east', 2.4)] },
      { target: d('chair'), mode: 'move', destination: [disp('west', 2.4)] },
    ]);
    const { out } = await propose(c, plan);
    // S3.1 (changed, was satisfied / applicable): opposite directions are model-attributed, so the executed and verified swap is partial and needs the user's approval.
    expect(out.plan).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true });
    const start = startOf(c), final = finalOf(out);
    expect(final['table-1']!.x).toBeCloseTo(start['chair-1']!.x, 2);
    expect(final['chair-1']!.x).toBeCloseTo(start['table-1']!.x, 2);
    expect(final['table-1']!.z).toBeCloseTo(start['table-1']!.z, 2);
    expect(final['chair-1']!.z).toBeCloseTo(start['chair-1']!.z, 2);
    expectUntouched(c, out, ['table-1', 'chair-1']);
    expectSafe(c, out);
  });

  it('protected furniture + supported descendant (P09): exact poses; the table lamp travels with its table, sofa/rug/chair pose-exact', async () => {
    const c = caseOf('P09-protected-supported');
    const plan = await planCard(c, c.requestEn, [
      { target: d('table'), mode: 'move', destination: [disp('east', 0.8)] },
      { target: d('cabinet'), mode: 'move', destination: [disp('north', 0.5)] },
    ]);
    const { out } = await propose(c, plan);
    // S3.1 (changed, was satisfied / applicable): two directions and two numbers are model-attributed: executed, verified, partial, approval required.
    expect(out.plan).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true });
    const before = sceneOf(c);
    const at = (id: string) => out.scene.items.find(i => i.id === id)!;
    const was = (id: string) => before.items.find(i => i.id === id)!;
    expect(at('table-1').position.x).toBeCloseTo(was('table-1').position.x + 0.8, 2);
    expect(at('table-1').position.z).toBeCloseTo(was('table-1').position.z, 2);
    expect(Math.abs(at('cabinet-1').position.z - was('cabinet-1').position.z)).toBeCloseTo(0.5, 2);
    expect(at('lamp-2').position.x - was('lamp-2').position.x).toBeCloseTo(at('table-1').position.x - was('table-1').position.x, 3);
    expect(at('lamp-2').position.z - was('lamp-2').position.z).toBeCloseTo(at('table-1').position.z - was('table-1').position.z, 3);
    expect(at('lamp-2').position.y).toBe(was('lamp-2').position.y);
    expect(at('lamp-2')).toMatchObject({ anchor: 'SURFACE', parentItemId: 'table-1' });
    expectUntouched(c, out, ['table-1', 'cabinet-1', 'lamp-2']);
    expectAiIds(c, out, ['table-1', 'cabinet-1', 'lamp-2']);
    for (const id of ['sofa-1', 'rug-1', 'chair-1']) expect(samePoseExactly(at(id) as never, was(id) as never), id).toBe(true);
    expectSafe(c, out);
  });

  describe('explicit move / achieve / maintain (P15 geometry: the table slides 0.6 m toward a chair that is 1.0 m away)', () => {
    const c = caseOf('P15-closer-because-reference-moved');
    const table = { target: d('table'), mode: 'move', destination: [disp('south', 0.6)] };
    const chair = (mode: string, destination: object[]): ModelAction => ({ target: d('chair'), mode, references: [d('table')], destination, dependsOn: [1] });
    const near = [{ kind: 'near', ref: 'ref1' }];

    it('move + closer: the chair is credited only for its OWN closing motion (independent contribution), never for the table moving', async () => {
      const plan = await planCard(c, 'Slide the coffee table 60 cm south and move the armchair a little closer to the coffee table.', [table, chair('move', [{ kind: 'closer', ref: 'ref1', amount: 'little' }])]);
      const { out } = await propose(c, plan);
      const start = startOf(c), final = finalOf(out), sizes = sizesOf(c);
      const chairReport = out.plan!.actions.find(a => a.targetId === 'chair-1')!;
      if (chairReport.status === 'satisfied') {
        expect(movedM(c, out, 'chair-1')).toBeGreaterThanOrEqual(MIN_PROGRESS);
        expect(effectContribution('closer', 'chair-1', 'table-1', start, final, sizes)).toBeGreaterThanOrEqual(MIN_PROGRESS);
        expect(chairReport.effect).toBe('moved');
      } else {
        expect(out.plan!.applicable).toBe(false);
      }
      if (out.plan!.applicable) expectSafe(c, out);
    });

    it('move + near: the chair must itself travel (>= the progress threshold); the report says moved', async () => {
      const plan = await planCard(c, 'Slide the coffee table 60 cm south and move the armchair next to the coffee table.', [table, chair('move', near)]);
      const { out } = await propose(c, plan);
      const chairReport = out.plan!.actions.find(a => a.targetId === 'chair-1')!;
      if (chairReport.status === 'satisfied') {
        expect(movedM(c, out, 'chair-1')).toBeGreaterThanOrEqual(MIN_PROGRESS);
        expect(chairReport.effect).toBe('moved');
        expect(out.plan).toMatchObject({ outcome: 'satisfied', applicable: true });
        expectSafe(c, out);
      } else expect(out.plan!.applicable).toBe(false);
    });

    it('achieve + near: the chair may stay put (the end state holds because the TABLE moved): satisfied, chair effect unchanged, chair pose-exact', async () => {
      const plan = await planCard(c, 'Slide the coffee table 60 cm south so the armchair ends up next to the coffee table.', [table, chair('achieve', near)]);
      const { out } = await propose(c, plan);
      expect(out.plan).toMatchObject({ outcome: 'satisfied', applicable: true });
      const chairReport = out.plan!.actions.find(a => a.targetId === 'chair-1')!;
      const start = startOf(c), final = finalOf(out), sizes = sizesOf(c);
      expect(footprintGap(final['chair-1']!, sizes['chair-1']!, final['table-1']!, sizes['table-1']!)).toBeLessThanOrEqual(NEAR_MAX_GAP + TOL);
      expect(movedM(c, out, 'chair-1')).toBeLessThan(MIN_PROGRESS);
      expect(chairReport).toMatchObject({ status: 'satisfied', effect: 'unchanged' });
      expect(final['table-1']!.z - start['table-1']!.z).toBeCloseTo(0.6, 2);
      expectSafe(c, out);
    });

    it('maintain + near is NOT satisfied when the relation did not hold BEFORE: the stationary chair is never credited', async () => {
      const plan = await planCard(c, 'Slide the coffee table 60 cm south and keep the armchair next to the coffee table.', [table, chair('maintain', near)]);
      const { out } = await propose(c, plan);
      const chairReport = out.plan!.actions.find(a => a.targetId === 'chair-1')!;
      expect(chairReport.status).toBe('unmet');
      expect(out.plan!.outcome).not.toBe('satisfied');
      expect(out.plan!.applicable).toBe(false);
    });
  });

  it('maintain that really holds before and after (chair stays next to a table that stays) is satisfied', async () => {
    const c = caseOf('P02-dependent-final-pose');
    const holding: PlanCase = { ...c, items: c.items.map(i => (i.id === 'chair-1' ? { ...i, z: 3.4 } : i)) };
    const plan = await planCard(holding, 'Slide the cabinet 30 cm north and keep the armchair next to the coffee table.', [
      { target: d('cabinet'), mode: 'move', destination: [disp('north', 0.3)] },
      { target: d('chair'), mode: 'maintain', references: [d('table')], destination: [{ kind: 'near', ref: 'ref1' }] },
    ]);
    const { out } = await propose(holding, plan, 'on', OWNER, {}, apiWorld(holding));
    expect(out.plan).toMatchObject({ outcome: 'satisfied', applicable: true });
    expect(out.plan!.actions.find(a => a.targetId === 'chair-1')).toMatchObject({ mode: 'maintain', status: 'satisfied' });
    expectUntouched(holding, out, ['cabinet-1']);
  });

  describe('missing / unsupported / partial / unsafe', () => {
    it('unsupported text travels on the card: the executable actions run, the outcome is PARTIAL needing approval, the text is reported and never satisfied (S3.1, was: whole plan refused)', async () => {
      const c = P01;
      const plan = await planCard(c, 'Move the coffee table a little closer to the cabinet, the armchair 40 cm east, and put the lamp in the corner.', PAIR(), { unsupported: ['lamp in the corner'] });
      expect(plan.unsupported).toEqual(['lamp in the corner']);
      const { out } = await propose(c, plan);
      expect(out.plan).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true, residual: [{ text: 'lamp in the corner', status: 'unsupported' }] });
      expect(out.intentOutcome?.status).toBe('partial');
      expect(out.plan!.failures).toEqual(expect.arrayContaining([expect.objectContaining({ category: 'unsupported', code: 'RESIDUAL_UNSUPPORTED' })]));
    });

    it('unsupported text without any action is a tool error (UNSUPPORTED_NEEDS_ACTIONS): no card, nothing to apply', async () => {
      setEnv(ON);
      const { tools } = chatWorld(P01);
      const result = await tools.execute('propose_rearrange', { designId: DESIGN_ID, unsupported: ['in the corner'] }, OWNER, undefined, { userRequest: 'Put the table in the corner.' });
      expect(result.is_error).toBe(true);
      expect(result.placement).toBeUndefined();
      expect(decode(result.content)).toMatchObject({ error: 'UNSUPPORTED_NEEDS_ACTIONS' });
    });

    it('missing item and ambiguous item: tool errors with the existing codes, no card', async () => {
      const missing = await cardOf(P01, 'Move the bed 40 cm east.', [{ target: d('shelf'), mode: 'move', destination: [disp('east', 0.4)] }, chairEast(0.4)]);
      expect(missing.is_error).toBe(true); expect(missing.placement).toBeUndefined();
      expect(decode(missing.content)).toMatchObject({ error: 'TARGET_NOT_FOUND' });
      const two = caseOf('P12-partial');
      const ambiguous = await cardOf(two, 'Move the armchair 50 cm west.', [{ target: d('chair'), mode: 'move', destination: [disp('west', 0.5)] }, { target: d('table'), mode: 'move', destination: [disp('west', 0.1)] }]);
      expect(ambiguous.is_error).toBe(true); expect(ambiguous.placement).toBeUndefined();
      expect(decode(ambiguous.content)).toMatchObject({ error: 'ITEM_AMBIGUOUS' });
    });

    it('genuine partial (P12): one chair feasible, one impossible: requiresApproval, applicable=false, intent partial, feasible move shown, the impossible one unmet', async () => {
      const c = caseOf('P12-partial');
      const plan = await planCard(c, c.requestEn, [
        { target: { category: slug('chair'), selector: 'nearest_door' }, mode: 'move', destination: [disp('west', 0.5)] },
        { target: { category: slug('chair'), selector: 'farthest_door' }, mode: 'achieve', references: [d('table')], destination: [{ kind: 'distance', ref: 'ref1', distanceM: 12 }] },
      ]);
      expect(plan.actions.map(a => a.targetId).sort()).toEqual(['chair-1', 'chair-2']);
      const { out } = await propose(c, plan);
      expect(out.plan).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true });
      expect(out.intentOutcome?.status).toBe('partial');
      const byTarget = Object.fromEntries(out.plan!.actions.map(a => [a.targetId, a.status]));
      const moving = plan.actions.find(a => a.mode === 'move')!.targetId;
      expect(byTarget[moving]).toBe('satisfied');
      expect(Object.values(byTarget).filter(s => s === 'unmet')).toHaveLength(1);
      expect(movedM(c, out, moving)).toBeCloseTo(0.5, 2);
      expectAiIds(c, out, [moving]);
      expectSafe(c, out);
    });

    it('inherited unsafe collision (fixed lamp overlapping the fixed sofa): unsafe, not applicable, not approvable, saved scene returned, nothing moves', async () => {
      const base = caseOf('P01-independent-two');
      const sofa = base.items.find(i => i.id === 'sofa-1')!;
      const c: PlanCase = { ...base, items: [...base.items, { id: 'overlapping-fixed-lamp', product: 'lamp', x: sofa.x, z: sofa.z } as ItemSpec] };
      const start = startOf(c), sizes = sizesOf(c);
      expect(footprintGap(start['overlapping-fixed-lamp']!, sizes['overlapping-fixed-lamp']!, start['sofa-1']!, sizes['sofa-1']!), 'independent overlap').toBe(0);
      const plan = await planCard(c, c.requestEn, [
        { target: d('table'), mode: 'move', references: [d('cabinet')], destination: [{ kind: 'closer', ref: 'ref1', amount: 'little' }] },
        { target: d('chair'), mode: 'move', destination: [disp('east', 0.4)] },
      ]);
      const { out } = await propose(c, plan);
      expect(out.plan).toMatchObject({ outcome: 'unsafe', applicable: false });
      expect(out.plan!.requiresApproval).toBe(false);
      expect(out.intentOutcome?.status).not.toBe('satisfied');
      expectSaved(c, out);
    });
  });

  describe('forged client fields, ownership, design / version binding', () => {
    it('forged authority / validation / digest fields (plan and action level): rejected by the DTO and by the service, never ignored', async () => {
      const plan = await planCard(P01, P01.requestEn, PAIR());
      for (const key of ['validation', 'authority', 'scope', 'binding', 'digest', 'ledger', 'requirements', 'protectedIds', 'budget']) {
        for (const forged of [{ ...plan, [key]: {} }, { ...plan, actions: [{ ...plan.actions[0], [key]: [] }] }]) {
          const errs = (await validate(plainToInstance(DesignProposeDto, dtoOf(forged as never)), { whitelist: true, forbidNonWhitelisted: true })).map(e => e.property);
          expect(errs, `DTO ${key}`).toContain('plan');
          expect(await codeOf(propose(P01, forged as never)), `service ${key}`).toBe('PLAN_FIELD_FORBIDDEN');
        }
      }
      expect(await codeOf(propose(P01, plan, 'on', OWNER, { moveItemIds: ['chair-1'] }))).toBe('PLAN_EXCLUSIVE');
      expect(await codeOf(propose(P01, plan, 'on', OWNER, { mode: 'FULL_ROOM' }))).toBe('PLAN_NEEDS_MOVE_CONSENT');
    });

    it('another user\'s design: the existing ownership error, no execution, no receipt consumed', async () => {
      const plan = await planCard(P01, P01.requestEn, PAIR());
      const world = apiWorld(P01);
      setEnv({ AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'on' });
      expect(await codeOf(world.service.propose('mallory', DESIGN_ID, dtoOf(plan)))).toBe('NOT_FOUND');
      expect(world.entitlements.consumeAiProposal).not.toHaveBeenCalled();
    });

    it('wrong designId in the card: 400 PLAN_DESIGN_MISMATCH', async () => {
      const plan = await planCard(P01, P01.requestEn, PAIR());
      expect(await codeOf(propose(P01, { ...plan, designId: '00000000-0000-4000-8000-0000000000ff' }))).toBe('PLAN_DESIGN_MISMATCH');
    });

    it('stale: a card made at version 3 against a design now at 4 is a 409 (PLAN_STALE), a stale request baseVersion is VERSION_CONFLICT', async () => {
      const plan = await planCard(P01, P01.requestEn, PAIR());
      const newer = apiWorld(P01, { version: BASE_VERSION + 1 });
      expect(await codeOf(propose(P01, plan, 'on', OWNER, { baseVersion: BASE_VERSION + 1 }, newer))).toBe('PLAN_STALE');
      expect(await codeOf(propose(P01, plan, 'on', OWNER, {}, apiWorld(P01, { version: BASE_VERSION + 1 })))).toBe('VERSION_CONFLICT');
      expect(newer.entitlements.consumeAiProposal).not.toHaveBeenCalled();
    });

    it('an unsaved / differing editor scene (manual edit after the card) is 409 SCENE_STALE, the identical scene passes', async () => {
      const plan = await planCard(P01, P01.requestEn, PAIR());
      const saved = sceneOf(P01);
      const edited = { ...saved, items: saved.items.map(i => (i.id === 'lamp-1' ? { ...i, position: { ...i.position, x: i.position.x - 0.2 } } : i)) };
      expect(await codeOf(propose(P01, plan, 'on', OWNER, { scene: edited as never }))).toBe('SCENE_STALE');
      const { out } = await propose(P01, plan, 'on', OWNER, { scene: saved as never });
      expect(out.plan).toMatchObject({ applicable: true });
    });

    it('a request that contradicts the user\'s own number is vetoed before execution (80 cm in the plan, 40 cm said)', async () => {
      setEnv(ON);
      const { tools } = chatWorld(P01);
      const result = await tools.execute('propose_rearrange', { designId: DESIGN_ID, note: 'chair east', actions: PAIR(0.8) }, OWNER, undefined, { userRequest: 'Move the coffee table a little closer to the cabinet and the armchair 40 cm east.' });
      expect(result.is_error).toBe(true);
      expect(decode(result.content)).toMatchObject({ error: 'CONTRADICTORY' });
      // and a hand-forged card that skipped the tool is vetoed again by the server rebuild
      const plan = await planCard(P01, P01.requestEn, PAIR());
      const forged = { ...plan, actions: [{ ...plan.actions[0]!, destination: [{ kind: 'displacement', direction: 'east', frame: 'world', distanceM: 0.8 }] }] } as PlanProposal;
      expect(await codeOf(propose(P01, forged))).toBe('PLAN_VETO');
    });
  });

  describe('flag states', () => {
    const actions: ModelAction[] = PAIR();

    it('off: PLAN_EXECUTOR_DISABLED (no legacy fallback, nothing consumed) and the chat tool schema is byte-identical to a build without the flag', async () => {
      const plan = await planCard(P01, P01.requestEn, actions);
      const world = apiWorld(P01);
      setEnv({ AI_TARGETED_MOVE: '1' });
      expect(await codeOf(world.service.propose(OWNER, DESIGN_ID, dtoOf(plan)))).toBe('PLAN_EXECUTOR_DISABLED');
      setEnv({ AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'off' });
      expect(await codeOf(world.service.propose(OWNER, DESIGN_ID, dtoOf(plan)))).toBe('PLAN_EXECUTOR_DISABLED');
      expect(world.entitlements.consumeAiProposal).not.toHaveBeenCalled();
      expect(world.pipeline.run).not.toHaveBeenCalled();
      setEnv({ AI_TARGETED_MOVE: '1' }); const unset = schemaOf(chatWorld(P01).tools);
      setEnv({ AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'off' }); const off = schemaOf(chatWorld(P01).tools);
      expect(off).toBe(unset);
      expect(unset).not.toContain('"actions"'); expect(unset).not.toContain('COORDINATED PLAN'); expect(unset).not.toContain('unsupported');
      setEnv({ AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'on' });
      expect(schemaOf(chatWorld(P01).tools)).toContain('"actions"');
    });

    it('off: a model that sends `actions` anyway gets INVALID_TOOL_INPUT and no card', async () => {
      setEnv({ AI_TARGETED_MOVE: '1' });
      const result = await chatWorld(P01).tools.execute('propose_rearrange', { designId: DESIGN_ID, note: 'x', actions }, OWNER, undefined, { userRequest: P01.requestEn });
      expect(result.is_error).toBe(true); expect(result.placement).toBeUndefined();
      expect(decode(result.content)).toMatchObject({ error: 'INVALID_TOOL_INPUT' });
    });

    it('shadow: executes (observed) but returns the SAVED scene with a PLAN_SHADOW refusal that is not applicable', async () => {
      const plan = await planCard(P01, P01.requestEn, actions);
      const { out } = await propose(P01, plan, 'shadow');
      expectSaved(P01, out);
      expect(out.plan).toMatchObject({ applicable: false, refusal: { code: 'PLAN_SHADOW' } });
      expect(out.intentOutcome?.status).toBe('recovery_needed');
    });

    it('on: the result carries scene + PlanReport, a sceneDigest, and every moved item changed by the plan only', async () => {
      const plan = await planCard(P01, P01.requestEn, actions);
      const { out, world } = await propose(P01, plan, 'on');
      expect(out.plan!.sceneDigest).toMatch(/^[0-9a-f]{16,64}$/);
      expect(out.scene).not.toEqual(sceneOf(P01));
      expect(world.entitlements.consumeAiProposal).toHaveBeenCalledTimes(1);
    });
  });

  describe('legacy single-action S1 is unaffected with the flag on', () => {
    it('a single-item moveTargets call still returns the legacy rearrange card (moveItemIds, no planProposal)', async () => {
      setEnv(ON);
      const { tools } = chatWorld(P01);
      const result = await tools.execute('propose_rearrange', {
        designId: DESIGN_ID, note: 'move the armchair 40 cm east', moveTargets: [d('chair')], destination: [disp('east', 0.4)],
      }, OWNER, undefined, { userRequest: 'Move the armchair 40 cm east.' });
      expect(result.is_error, result.content).toBeUndefined();
      expect(result.placement).toMatchObject({ kind: 'rearrange', moveItemIds: ['chair-1'] });
      expect(result.placement).not.toHaveProperty('planProposal');
    });

    it('a legacy propose request (no plan) takes the S1 path, not the plan path (S1 pipeline is invoked)', async () => {
      const world = apiWorld(P01);
      world.pipeline.run.mockRejectedValueOnce(new Error('S1 pipeline reached'));
      setEnv({ AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'on' });
      const legacy = { requestKey: 'legacy-1', baseVersion: BASE_VERSION, brief: 'move the armchair 40 cm east', mode: 'PLACE_ONLY', allowMoveManual: true, moveItemIds: ['chair-1'] } as DesignProposeDto;
      await expect(world.service.propose(OWNER, DESIGN_ID, legacy)).rejects.toThrow(/S1 pipeline reached|./);
      expect(world.pipeline.run).toHaveBeenCalledTimes(1);
    });

    it('an empty scene helper sanity: plan cases build valid scenes for every item kind used here', () => {
      for (const id of ['P01-independent-two', 'P09-protected-supported']) expect(sceneOf(caseOf(id)).items.length).toBeGreaterThan(3);
      expect(emptyScene(DESIGN_ID).items).toEqual([]);
      expect(productIdOf('table')).toBeTruthy();
    });
  });
});
