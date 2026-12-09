import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatDesignTools } from '../../../src/ai/chat/design-tools';
import { issuedPlanCardOf, storePlanCard } from '../../../src/ai/propose/plan-card-integrity';
import { PlanTurnSourceSchema, SERVER_PLAN_BUDGET, type PlanProposal } from '../../../src/ai/propose/plan-proposal';
import { AiProposeService } from '../../../src/ai/propose/propose.service';
import { EntitlementsService } from '../../../src/entitlements/entitlements.service';
import { BASE_VERSION, DESIGN_ID, PLAN_CASES, PRODUCTS, productDimsOf, roomDocumentOf, sceneOf, type PlanCase } from './plan-cases';
import { CONV_ID, chatMessages, chatRow, type FakeChatRow } from './s31-chat-fixture';

/*
 * S3.3 WB: the SERVICE side of replanning and correction: AI_PLAN_REPLAN=on turns a replanned result into applicable:false / requiresApproval:true,
 * a card with a parent attempt is approval-gated while AI_TOOL_RECOVERY / AI_SEMANTIC_CORRECTION is on, and accept still binds to the receipt
 * and demands the explicit approval for every approval-gated result (also a satisfied one). Offline: fakes only, no provider, no DB.
 */
const OWNER = 'owner';
const byId = (id: string): PlanCase => PLAN_CASES.find(c => c.id === id)!;
const d = (product: string) => ({ category: PRODUCTS[product]!.category, selector: 'only' });
const disp = (direction: string, distanceM: number) => ({ kind: 'displacement', direction, distanceM });
const MSG = '00000000-0000-4000-8000-0000000000e1';
const SOURCE = { conversationId: CONV_ID, messageId: MSG };
const KEYS = ['AI_TARGETED_MOVE', 'AI_ACTION_PLAN_EXECUTOR', 'AI_PLAN_REPLAN', 'AI_TOOL_RECOVERY', 'AI_SEMANTIC_CORRECTION'] as const;
const savedEnv = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));
const savedBudget = { ...SERVER_PLAN_BUDGET };
// Owner decision 2026-12-09: AI_TARGETED_MOVE / AI_ACTION_PLAN_EXECUTOR / AI_TOOL_RECOVERY are ON when unset: an unlisted one is set to 'off' (the kill switch). The two dev-only flags are deleted (off).
const setEnv = (values: Partial<Record<(typeof KEYS)[number], string>>) => { for (const k of KEYS) { if (values[k] !== undefined) process.env[k] = values[k]; else if (k === 'AI_PLAN_REPLAN' || k === 'AI_SEMANTIC_CORRECTION') delete process.env[k]; else process.env[k] = 'off'; } };
afterEach(() => { for (const k of KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; } Object.assign(SERVER_PLAN_BUDGET, savedBudget); });
const NARROW = { beamWidth: 1, maxBacktracks: 0, maxCandidatesPerAction: 2 };
const ON = { AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'on' } as const;

const P01 = byId('P01-independent-two');
const PAIR = [
  { target: d('table'), mode: 'move', references: [d('cabinet')], destination: [{ kind: 'closer', ref: 'ref1', amount: 'little' }] },
  { target: d('chair'), mode: 'move', destination: [disp('east', 0.4)] },
];
const PAIR_REQUEST = 'Move the coffee table a little closer to the cabinet and the armchair 40 cm east.';
const P05 = byId('P05-greedy-dead-end');
const P05_ACTIONS = [
  { target: d('table'), mode: 'move', references: [d('sofa'), d('tv')], destination: [{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }] },
  { target: d('chair'), mode: 'move', destination: [disp('north', 1.5)] },
];

function chatTools(c: Pick<PlanCase, 'items' | 'room'>) {
  const scene = sceneOf(c);
  const detail = { id: DESIGN_ID, roomId: scene.roomId, version: BASE_VERSION, name: 'Salon', itemCount: scene.items.length, scene, cost: { total: 0 } };
  const designs = { get: vi.fn().mockResolvedValue(detail), catalogFor: vi.fn().mockResolvedValue({ dims: productDimsOf(), priced: new Map() }), propose: vi.fn(), save: vi.fn() };
  const room = RoomDocumentSchema.parse(roomDocumentOf(c.room));
  const prisma = { product: { findMany: vi.fn().mockResolvedValue([]) }, room: { findFirst: vi.fn().mockResolvedValue({ id: scene.roomId, name: 'Room', document: room }), findMany: vi.fn().mockResolvedValue([{ id: scene.roomId, name: 'Room', document: room, designs: [{ id: DESIGN_ID }] }]) } };
  return new ChatDesignTools(prisma as never, designs as never, { detailForAiById: vi.fn() } as never);
}
async function planCard(c: PlanCase, userRequest: string, actions: object[]): Promise<PlanProposal> {
  setEnv(ON);
  const result = await chatTools(c).execute('propose_rearrange', { designId: DESIGN_ID, note: userRequest.slice(0, 190), actions }, OWNER, undefined, { userRequest, source: SOURCE } as never);
  expect(result.is_error, result.content).toBeUndefined();
  return { ...structuredClone((result.placement as { planProposal: PlanProposal }).planProposal), source: SOURCE };
}
/** Issues the card as chat.service stores it; with `withParent` the card is a corrected attempt of an earlier propose_rearrange answer. */
function issue(plan: PlanProposal, rows: FakeChatRow[], withParent: boolean): PlanProposal {
  const turn = PlanTurnSourceSchema.parse(plan.source);
  const parentId = randomUUID(), id = randomUUID();
  const proposal = { ...plan, source: turn };
  const parent = withParent ? { attemptId: parentId, proposal } : undefined;
  if (parent) rows.push(chatRow('first attempt', { id: parentId, role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'propose_rearrange', input: {} }], userId: OWNER }));
  const block = storePlanCard({ attemptId: randomUUID(), proposal }, undefined, parent)!;
  expect(block).toBeDefined();
  const card = issuedPlanCardOf([block], id)!;
  rows.push(chatRow('Plan ready.', { id, role: 'assistant', content: [block], userId: OWNER }));
  return card.planProposal;
}

const OK_EVAL = async () => ({ validation: { ok: true, issues: [], clearances: [] }, cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, dims: productDimsOf() });
function world(c: PlanCase, request: string, opts: { version?: number; designScene?: unknown; receipt?: unknown } = {}) {
  const scene = sceneOf(c);
  const rows: FakeChatRow[] = [chatRow(request)];
  const design = { id: DESIGN_ID, roomId: scene.roomId, version: opts.version ?? BASE_VERSION, scene: (opts.designScene ?? scene) as typeof scene };
  const designs = {
    owned: vi.fn(async (userId: string) => { if (userId !== OWNER) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' }); return design; }),
    roomDocument: vi.fn(async () => roomDocumentOf(c.room)), evaluate: vi.fn(OK_EVAL), assertProductRules: vi.fn(async () => undefined),
  };
  const receipts = new Map<string, { id: string; userId: string; requestKey: string; inputHash: string; proposalJson: unknown }>();
  const real = new EntitlementsService({ aiProposalReceipt: { findUnique: vi.fn(async () => null) } } as never, {} as never);
  let n = 0;
  const entitlements = {
    aiProposalReceipt: vi.fn((u: string, ctx: { requestKey: string; inputHash: string }) => real.aiProposalReceipt(u, ctx as never)),
    assertUser: vi.fn(async () => undefined), assertPlacements: vi.fn(async () => undefined), placementHeadroom: vi.fn(async () => ({ perRoom: null, total: null, others: 0 })), assertAiPropose: vi.fn(),
    forUser: vi.fn(async () => ({ placementsPerDesign: { used: 0, limit: 15 }, credits: { total: 2 }, aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 })),
    consumeAiProposal: vi.fn(async (u: string, ctx: { requestKey: string; inputHash: string }, snap: unknown) => { const row = { id: `receipt-${++n}`, userId: u, requestKey: ctx.requestKey, inputHash: ctx.inputHash, proposalJson: snap }; receipts.set(ctx.requestKey, row); return row; }),
  };
  const lease = { subject: 'user:u1', renew: vi.fn(), release: vi.fn(async () => undefined) };
  const prisma = { aiProposalReceipt: { findUnique: vi.fn(async () => opts.receipt ?? null) }, interactionEvent: { create: vi.fn(async () => ({})), findUnique: vi.fn(async () => null) }, aiChatMessage: chatMessages(rows) };
  const service = new AiProposeService(
    designs as never, entitlements as never, { pinnedFor: vi.fn(async () => []) } as never, { acquire: vi.fn(async () => lease) } as never,
    { operationUsage: vi.fn(async () => ({ rows: [], calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 0n, durationMs: 0 })) } as never,
    { assertDailyOperations: vi.fn(async () => undefined), assertUserMonthlyBudget: vi.fn(async () => undefined) } as never,
    { styles: async () => ['modern'], categories: async () => ['lambader'] } as never,
    { run: vi.fn(async () => { throw new Error('plan path must not run the S1 pipeline'); }) } as never, prisma as never, { get: () => false } as never, { contextForRoom: vi.fn(async () => null) } as never,
  );
  return { service, designs, entitlements, prisma, receipts, rows, scene };
}
const dtoOf = (plan: PlanProposal) => ({ requestKey: 'rk-1', baseVersion: BASE_VERSION, brief: 'plan', mode: 'PLACE_ONLY', allowMoveManual: true, plan }) as never;
const codeOf = async (p: Promise<unknown>) => p.then(() => 'RESOLVED', (e: { response?: { code?: string } }) => e.response?.code ?? String(e));

async function propose(c: PlanCase, request: string, actions: object[], env: Parameters<typeof setEnv>[0], opts: { corrected?: boolean } = {}) {
  const plan = await planCard(c, request, actions);
  setEnv(env);
  const w = world(c, request);
  const out = await w.service.propose(OWNER, DESIGN_ID, dtoOf(issue(plan, w.rows, opts.corrected === true)));
  return { out, w };
}
/** A second service whose saved scene is the receipt scene at the next version, holding the receipt of `p`. */
function acceptWorld(c: PlanCase, request: string, p: Awaited<ReturnType<typeof propose>>) {
  const receipt = { id: p.out.proposalId, userId: OWNER, proposalJson: JSON.parse(JSON.stringify(p.w.entitlements.consumeAiProposal.mock.calls[0]![2])) };
  const a = world(c, request, { version: BASE_VERSION + 1, designScene: JSON.parse(JSON.stringify(p.out.scene)), receipt });
  a.prisma.aiProposalReceipt.findUnique.mockImplementation(async () => receipt as never);
  return a;
}
const V = BASE_VERSION + 1;

describe('S3.3 service: AI_PLAN_REPLAN approval gate', () => {
  const REQUEST = 'Put the coffee table between the sofa and the TV and move the armchair 1.5 m north.';
  it('flag off, narrow base attempt: a safe partial (approval-gated as before), not marked replanned', async () => {
    Object.assign(SERVER_PLAN_BUDGET, NARROW);
    const { out } = await propose(P05, REQUEST, P05_ACTIONS, ON);
    expect(out.plan).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true });
    expect(out.plan).not.toHaveProperty('replanned');
    expect(out.plan).not.toHaveProperty('corrected');
  });
  it('flag on, narrow base attempt: the replanned result is SATISFIED but applicable:false / requiresApproval:true and marked replanned, with the new scene', async () => {
    Object.assign(SERVER_PLAN_BUDGET, NARROW);
    const { out, w } = await propose(P05, REQUEST, P05_ACTIONS, { ...ON, AI_PLAN_REPLAN: 'on' });
    expect(out.plan).toMatchObject({ outcome: 'satisfied', applicable: false, requiresApproval: true, replanned: true });
    expect(out.plan).not.toHaveProperty('corrected');
    expect(out.aiItemIds.length).toBeGreaterThan(0);
    expect(JSON.stringify(out.scene.items)).not.toBe(JSON.stringify(w.scene.items));
    expect(out.intentOutcome?.status).toBe('satisfied');
  });
  it('flag on with the default server budget: the base search succeeds, nothing is replanned and the result stays applicable', async () => {
    const { out } = await propose(P05, REQUEST, P05_ACTIONS, { ...ON, AI_PLAN_REPLAN: 'on' });
    expect(out.plan).toMatchObject({ outcome: 'satisfied', applicable: true, requiresApproval: false });
    expect(out.plan).not.toHaveProperty('replanned');
  });
  it('accept: a replanned satisfied result needs the explicit approval (ACCEPT_NOT_APPROVED without), is recorded with it, approvedPartial true, outcome satisfied', async () => {
    Object.assign(SERVER_PLAN_BUDGET, NARROW);
    const p = await propose(P05, REQUEST, P05_ACTIONS, { ...ON, AI_PLAN_REPLAN: 'on' });
    expect(p.out.plan).toMatchObject({ outcome: 'satisfied', requiresApproval: true, replanned: true });
    const a = acceptWorld(P05, REQUEST, p);
    expect(await codeOf(a.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V }))).toBe('ACCEPT_NOT_APPROVED');
    expect(await codeOf(a.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V, approvedPartial: false }))).toBe('ACCEPT_NOT_APPROVED');
    expect(a.prisma.interactionEvent.create).not.toHaveBeenCalled();
    await expect(a.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V, approvedPartial: true })).resolves.toEqual({ ok: true });
    const meta = (a.prisma.interactionEvent.create.mock.calls[0] as unknown as [{ data: { metadata: Record<string, unknown> } }])[0].data.metadata;
    expect(meta).toMatchObject({ outcome: 'satisfied', approvedPartial: true, sceneDigest: p.out.plan!.sceneDigest, savedVersion: V });
    // a saved scene that is not the replanned one is still refused (the binding to the receipt is intact)
    const wrong = world(P05, REQUEST, { version: V, designScene: sceneOf(P05), receipt: { id: p.out.proposalId, userId: OWNER, proposalJson: JSON.parse(JSON.stringify(p.w.entitlements.consumeAiProposal.mock.calls[0]![2])) } });
    expect(await codeOf(wrong.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V, approvedPartial: true }))).toBe('ACCEPT_SCENE_MISMATCH');
  });
  it('a partial that stays partial (no improvement possible) keeps the S3.1 approval semantics: approvedPartial required and accepted', async () => {
    const c = byId('P12-partial');
    const request = c.requestEn;
    const actions = [
      { target: { category: PRODUCTS.chair!.category, selector: 'nearest_door' }, mode: 'move', destination: [disp('west', 0.5)] },
      { target: { category: PRODUCTS.chair!.category, selector: 'farthest_door' }, mode: 'achieve', references: [d('table')], destination: [{ kind: 'distance', ref: 'ref1', distanceM: 12 }] },
    ];
    const p = await propose(c, request, actions, { ...ON, AI_PLAN_REPLAN: 'on' });
    expect(p.out.plan).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true });
    expect(p.out.plan).not.toHaveProperty('replanned');
    const a = acceptWorld(c, request, p);
    expect(await codeOf(a.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V }))).toBe('ACCEPT_NOT_APPROVED');
    await expect(a.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V, approvedPartial: true })).resolves.toEqual({ ok: true });
  });
});

describe('S3.3 service: a corrected / repaired card (parent attempt) is approval-gated', () => {
  for (const flag of ['AI_TOOL_RECOVERY', 'AI_SEMANTIC_CORRECTION'] as const) {
    it(`${flag}=on: applicable:false, requiresApproval:true, corrected:true, the scene is still carried; accept needs the approval`, async () => {
      const p = await propose(P01, PAIR_REQUEST, PAIR, { ...ON, [flag]: 'on' }, { corrected: true });
      expect(p.out.plan).toMatchObject({ outcome: 'satisfied', applicable: false, requiresApproval: true, corrected: true });
      expect(p.out.plan).not.toHaveProperty('replanned');
      expect(p.out.aiItemIds.length).toBeGreaterThan(0);
      const a = acceptWorld(P01, PAIR_REQUEST, p);
      expect(await codeOf(a.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V }))).toBe('ACCEPT_NOT_APPROVED');
      await expect(a.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V, approvedPartial: true })).resolves.toEqual({ ok: true });
    });
  }
  it('no correction flag: the same parented card is applicable as before (flag-off behaviour unchanged)', async () => {
    const { out } = await propose(P01, PAIR_REQUEST, PAIR, ON, { corrected: true });
    expect(out.plan).toMatchObject({ outcome: 'satisfied', applicable: true, requiresApproval: false });
    expect(out.plan).not.toHaveProperty('corrected');
  });
  it('a first-attempt card (no parent) is never gated, whatever the correction flags say', async () => {
    const { out } = await propose(P01, PAIR_REQUEST, PAIR, { ...ON, AI_TOOL_RECOVERY: 'on', AI_SEMANTIC_CORRECTION: 'on' });
    expect(out.plan).toMatchObject({ outcome: 'satisfied', applicable: true, requiresApproval: false });
    expect(out.plan).not.toHaveProperty('corrected');
  });
  it('a corrected card whose plan cannot be applied stays refused: the gate adds approval, it never turns a refusal into a scene', async () => {
    const sofa = P01.items.find(i => i.id === 'sofa-1')!;
    const unsafeCase: PlanCase = { ...P01, items: [...P01.items, { id: 'overlapping-fixed-lamp', product: 'lamp', x: sofa.x, z: sofa.z }] };
    const { out } = await propose(unsafeCase, PAIR_REQUEST, PAIR, { ...ON, AI_TOOL_RECOVERY: 'on' }, { corrected: true });
    expect(out.plan).toMatchObject({ outcome: 'unsafe', applicable: false, requiresApproval: false });
    expect(out.aiItemIds).toEqual([]);
  });
});
