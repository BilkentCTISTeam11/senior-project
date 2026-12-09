import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { RoomDocumentSchema, emptyScene } from '@keyif/scene-schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as PlanProposalModule from '../../../src/ai/propose/plan-proposal';
import { ChatDesignTools } from '../../../src/ai/chat/design-tools';
import { EntitlementsService } from '../../../src/entitlements/entitlements.service';
import type { PlanProposal } from '../../../src/ai/propose/plan-proposal';
import { AiProposeService } from '../../../src/ai/propose/propose.service';
import { storedUserText } from '../../../src/ai/propose/user-turn';
import { BASE_VERSION, DESIGN_ID, PLAN_CASES, PRODUCTS, productDimsOf, roomDocumentOf, sceneOf, type PlanCase } from './plan-cases';
import { issueFixturePlan, CONV_ID, chatMessages, chatRow, type FakeChatRow } from './s31-chat-fixture';

/*
 * S3.1 intent integrity (WB): (1) the user's request is bound to the stored chat turn; (2) AI accept is bound to the receipt and the saved
 * scene; (3) a plan that changes a composition member is refused (the editor merge never moves one). Offline: fakes only, no provider, no DB.
 */
// Defence in depth: the executor is told nothing about composition members here, so a test can make the MATERIALISED scene change one and prove the
// service post-check (the tool and buildServerPlan refuse composition members up front, so a real plan never gets this far).
const hooks = vi.hoisted(() => ({ compositionOnFirstChange: false }));
vi.mock('../../../src/ai/propose/plan-proposal', async (importOriginal) => {
  const actual = await importOriginal<typeof PlanProposalModule>();
  return {
    ...actual,
    executeServerPlan: ((...args: Parameters<typeof actual.executeServerPlan>) => {
      const run = actual.executeServerPlan(...args);
      if (!hooks.compositionOnFirstChange || run.stage === 'refused') return run;
      const before = new Map(args[1].design.scene.items.map(i => [i.id, i] as const));
      const target = run.execution.scene.items.find(i => JSON.stringify(before.get(i.id)) !== JSON.stringify(i))!;
      return { ...run, execution: { ...run.execution, scene: { ...run.execution.scene, items: run.execution.scene.items.map(i => (i.id === target.id ? { ...i, compositionId: 'comp-x' } : i)) } } };
    }) as typeof actual.executeServerPlan,
  };
});

const OWNER = 'owner';
const caseOf = (id: string): PlanCase => PLAN_CASES.find(c => c.id === id)!;
const P01 = caseOf('P01-independent-two');
const d = (product: string) => ({ category: PRODUCTS[product]!.category, selector: 'only' });
const disp = (direction: string, distanceM: number) => ({ kind: 'displacement', direction, distanceM });
const ON = { AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'on' } as const;
const ENV_KEYS = ['AI_TARGETED_MOVE', 'AI_ACTION_PLAN_EXECUTOR', 'AI_TARGETED_EXECUTOR'] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
const setEnv = (values: Partial<Record<(typeof ENV_KEYS)[number], string>>) => { for (const k of ENV_KEYS) { process.env[k] = values[k] !== undefined ? values[k] : 'off'; /* unset now means ON (owner decision 2026-12-09): off is the kill switch */ } };
afterEach(() => { hooks.compositionOnFirstChange = false; for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; } });

const PAIR = [
  { target: d('table'), mode: 'move', references: [d('cabinet')], destination: [{ kind: 'closer', ref: 'ref1', amount: 'little' }] },
  { target: d('chair'), mode: 'move', destination: [disp('east', 0.4)] },
];
const PAIR_REQUEST = 'Move the coffee table a little closer to the cabinet and the armchair 40 cm east.';
const MSG = '00000000-0000-4000-8000-0000000000e1';
const SOURCE = { conversationId: CONV_ID, messageId: MSG };

// -- chat side (the card as the tool produces it; the source is attached the way chat.service attaches it) ------------------------------------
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
  const plan = structuredClone((result.placement as { planProposal: PlanProposal }).planProposal);
  return { ...plan, source: SOURCE };
}

// -- API side ------------------------------------------------------------------------------------------------------------------------------
const OK_EVAL = async () => ({ validation: { ok: true, issues: [], clearances: [] }, cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, dims: productDimsOf() });
function receiptStore() {
  const rows = new Map<string, { id: string; userId: string; requestKey: string; inputHash: string; proposalJson: unknown }>();
  const real = new EntitlementsService({ aiProposalReceipt: { findUnique: vi.fn(async ({ where }: { where: { userId_requestKey: { userId: string; requestKey: string } } }) => rows.get(`${where.userId_requestKey.userId}|${where.userId_requestKey.requestKey}`) ?? null) } } as never, {} as never);
  let n = 0;
  return {
    rows,
    aiProposalReceipt: (userId: string, ctx: { requestKey: string; inputHash: string }) => real.aiProposalReceipt(userId, ctx as never),
    consume: vi.fn(async (userId: string, ctx: { requestKey: string; inputHash: string }, snapshot: unknown) => { const row = { id: `receipt-${++n}`, userId, requestKey: ctx.requestKey, inputHash: ctx.inputHash, proposalJson: snapshot }; rows.set(`${userId}|${ctx.requestKey}`, row); return row; }),
  };
}
type World = ReturnType<typeof apiWorld>;
function apiWorld(c: Pick<PlanCase, 'items' | 'room'>, opts: { version?: number; chat?: FakeChatRow[]; designScene?: unknown; prisma?: Record<string, unknown> } = {}) {
  const scene = sceneOf(c);
  const design = { id: DESIGN_ID, roomId: scene.roomId, version: opts.version ?? BASE_VERSION, scene: (opts.designScene ?? scene) as typeof scene };
  const designs = {
    owned: vi.fn(async (userId: string) => { if (userId !== OWNER) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' }); return design; }),
    roomDocument: vi.fn(async () => roomDocumentOf(c.room)), evaluate: vi.fn(OK_EVAL), assertProductRules: vi.fn(async () => undefined),
  };
  const store = receiptStore();
  const entitlements = {
    aiProposalReceipt: vi.fn((u: string, ctx: { requestKey: string; inputHash: string }) => store.aiProposalReceipt(u, ctx)),
    assertUser: vi.fn(async () => undefined), assertPlacements: vi.fn(async () => undefined), placementHeadroom: vi.fn(async () => ({ perRoom: null, total: null, others: 0 })), assertAiPropose: vi.fn(),
    forUser: vi.fn(async () => ({ placementsPerDesign: { used: 0, limit: 15 }, credits: { total: 2 }, aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 })),
    consumeAiProposal: vi.fn((u: string, ctx: { requestKey: string; inputHash: string }, snap: unknown) => store.consume(u, ctx, snap)),
  };
  const lease = { subject: 'user:u1', renew: vi.fn(), release: vi.fn(async () => undefined) };
  const chat = opts.chat ?? [chatRow(PAIR_REQUEST)];
  const prisma = { aiProposalReceipt: { findUnique: vi.fn() }, interactionEvent: { create: vi.fn(async () => ({})), findUnique: vi.fn(async () => null) }, aiChatMessage: chatMessages(chat), ...(opts.prisma ?? {}) };
  const service = new AiProposeService(
    designs as never, entitlements as never, { pinnedFor: vi.fn(async () => []) } as never, { acquire: vi.fn(async () => lease) } as never,
    { operationUsage: vi.fn(async () => ({ rows: [], calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 0n, durationMs: 0 })) } as never,
    { assertDailyOperations: vi.fn(async () => undefined), assertUserMonthlyBudget: vi.fn(async () => undefined) } as never,
    { styles: async () => ['modern'], categories: async () => ['lambader'] } as never,
    { run: vi.fn(async () => { throw new Error('plan path must not run the S1 pipeline'); }) } as never, prisma as never, { get: () => false } as never, { contextForRoom: vi.fn(async () => null) } as never,
  );
  return { service, designs, entitlements, store, prisma, scene, issue: (plan: PlanProposal) => issueFixturePlan(plan, chat, OWNER) };
}
const dtoOf = (plan: PlanProposal, over: Record<string, unknown> = {}) =>
  ({ requestKey: 'rk-1', baseVersion: BASE_VERSION, brief: 'plan', mode: 'PLACE_ONLY', allowMoveManual: true, plan, ...over }) as never;
const codeOf = async (p: Promise<unknown>) => p.then(() => 'RESOLVED', (e: { response?: { code?: string; details?: { rule?: string } } }) => e.response?.details?.rule ?? e.response?.code ?? String(e));

// ===================================================================================================================================================
describe('S3.1 intent integrity: the user request is bound to the stored chat turn', () => {
  const run = async (chat: FakeChatRow[], mutate: (plan: PlanProposal) => PlanProposal = p => p) => {
    const plan = mutate(await planCard(P01, PAIR_REQUEST, PAIR));
    const w = apiWorld(P01, { chat });
    return { w, code: await codeOf(w.service.propose(OWNER, DESIGN_ID, dtoOf(w.issue(plan)))), plan };
  };

  it('the stored text equals the card text: the plan executes, and the stored (authoritative) text is what the build used', async () => {
    const { w, code } = await run([chatRow(PAIR_REQUEST)]);
    expect(code).toBe('RESOLVED');
    expect(w.entitlements.consumeAiProposal).toHaveBeenCalledTimes(1);
  });

  it('a client text that differs from the stored message is 400 USER_REQUEST_MISMATCH (even when only a prohibition is dropped); nothing is consumed', async () => {
    const stored = 'Do not move the armchair. ' + PAIR_REQUEST;
    const plan = await planCard(P01, PAIR_REQUEST, PAIR);
    const w = apiWorld(P01, { chat: [chatRow(stored)] });
    expect(await codeOf(w.service.propose(OWNER, DESIGN_ID, dtoOf(w.issue(plan))))).toBe('USER_REQUEST_MISMATCH');
    expect(w.entitlements.consumeAiProposal).not.toHaveBeenCalled();
    expect(w.designs.evaluate).not.toHaveBeenCalled();
  });

  it('the vetoes read the STORED text: a stored prohibition vetoes the plan whose client text carries it too; they never read a text the client could have rewritten', async () => {
    const stored = 'Do not move the armchair. ' + PAIR_REQUEST;
    const plan = { ...(await planCard(P01, PAIR_REQUEST, PAIR)), userRequest: stored };
    const w = apiWorld(P01, { chat: [chatRow(stored)] });
    expect(await codeOf(w.service.propose(OWNER, DESIGN_ID, dtoOf(w.issue(plan))))).toBe('PLAN_VETO');
  });

  it('no source, an unknown message, another user\'s conversation, a deleted conversation, a non-user message, a message of another conversation: 400 USER_REQUEST_UNBOUND', async () => {
    const noSource = await run([chatRow(PAIR_REQUEST)], ({ source: _s, ...rest }) => rest as PlanProposal);
    expect(noSource.code).toBe('USER_REQUEST_UNBOUND');
    expect((await run([])).code).toBe('USER_REQUEST_UNBOUND');
    expect((await run([chatRow(PAIR_REQUEST, { userId: 'other' })])).code).toBe('USER_REQUEST_UNBOUND');
    expect((await run([chatRow(PAIR_REQUEST, { deletedAt: new Date() })])).code).toBe('USER_REQUEST_UNBOUND');
    expect((await run([chatRow(PAIR_REQUEST, { role: 'assistant' })])).code).toBe('USER_REQUEST_UNBOUND');
    expect((await run([chatRow(PAIR_REQUEST, { conversationId: '00000000-0000-4000-8000-0000000000c2' })])).code).toBe('USER_REQUEST_UNBOUND');
    expect(noSource.w.entitlements.consumeAiProposal).not.toHaveBeenCalled();
  });

  it('a turn with a photo: the stored text carries the marker line, the card text does not; the server strips exactly that suffix and still binds', async () => {
    expect((await run([chatRow(storedUserText(PAIR_REQUEST, true))])).code).toBe('RESOLVED');
    // the marker is only ever stripped once, at the end: a stored text that differs elsewhere is a mismatch
    expect((await run([chatRow(storedUserText(PAIR_REQUEST + ' please', true))])).code).toBe('USER_REQUEST_MISMATCH');
  });
});

// ===================================================================================================================================================
describe('S3.1 approval integrity: AI accept is bound to the receipt and the saved scene', () => {
  async function stored(flag: 'on' | 'shadow', c: PlanCase = P01, actions: object[] = PAIR, text = PAIR_REQUEST) {
    const plan = await planCard(c, text, actions);
    setEnv({ AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: flag });
    const world = apiWorld(c, { chat: [chatRow(text)] });
    const out = await world.service.propose(OWNER, DESIGN_ID, dtoOf(world.issue(plan)));
    return { out, world, c };
  }
  /** A design whose saved scene is `savedScene` at `version`, holding the receipt of `s`. */
  const acceptWorld = (s: Awaited<ReturnType<typeof stored>>, over: { version?: number; savedScene?: unknown; user?: string } = {}) => {
    const receipt = { id: s.out.proposalId, userId: OWNER, proposalJson: JSON.parse(JSON.stringify(s.world.entitlements.consumeAiProposal.mock.calls[0]![2])) };
    const world = apiWorld(s.c, { version: over.version ?? BASE_VERSION + 1, designScene: JSON.parse(JSON.stringify(over.savedScene ?? s.out.scene)),
      prisma: { aiProposalReceipt: { findUnique: vi.fn(async ({ where }: { where: { userId_requestKey: { userId: string; requestKey: string } } }) => (where.userId_requestKey.userId === OWNER && where.userId_requestKey.requestKey === 'rk-1' ? receipt : null)) } } });
    return { world, create: world.prisma.interactionEvent.create, find: world.prisma.interactionEvent.findUnique };
  };
  const V = BASE_VERSION + 1;
  const partialCase = () => caseOf('P12-partial');
  const partialActions = [
    { target: { category: PRODUCTS.chair!.category, selector: 'nearest_door' }, mode: 'move', destination: [disp('west', 0.5)] },
    { target: { category: PRODUCTS.chair!.category, selector: 'farthest_door' }, mode: 'achieve', references: [d('table')], destination: [{ kind: 'distance', ref: 'ref1', distanceM: 12 }] },
  ];

  it('a satisfied-or-approved plan whose saved scene is the receipt scene is accepted; the metadata is server-derived', async () => {
    const s = await stored('on');
    const needsApproval = s.out.plan!.requiresApproval;
    const { world, create } = acceptWorld(s);
    await expect(world.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V, ...(needsApproval ? { approvedPartial: true } : {}) })).resolves.toEqual({ ok: true });
    const meta = (create.mock.calls[0] as unknown as [{ data: { id: string; metadata: Record<string, unknown> } }])[0].data;
    expect(meta.id).toBe(s.out.proposalId);
    expect(meta.metadata).toMatchObject({ receiptId: s.out.proposalId, sceneDigest: s.out.plan!.sceneDigest, savedVersion: V, baseVersion: BASE_VERSION, outcome: s.out.plan!.outcome, itemCount: s.out.aiItemIds.length, totalTry: 0 });
  });

  it('shadow, unsafe and refused receipts are ACCEPT_NOT_ELIGIBLE, never recorded, whatever the client claims', async () => {
    const shadow = await stored('shadow');
    const sofa = P01.items.find(i => i.id === 'sofa-1')!;
    const unsafeCase: PlanCase = { ...P01, items: [...P01.items, { id: 'overlapping-fixed-lamp', product: 'lamp', x: sofa.x, z: sofa.z } as never] };
    const unsafe = await stored('on', unsafeCase);
    expect(unsafe.out.plan).toMatchObject({ outcome: 'unsafe', applicable: false });
    for (const s of [shadow, unsafe]) {
      const { world, create } = acceptWorld(s);
      expect(await codeOf(world.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V, approvedPartial: true, applied: { itemCount: 200, totalTry: 9_999_999 } }))).toBe('ACCEPT_NOT_ELIGIBLE');
      expect(create).not.toHaveBeenCalled();
    }
  });

  it('an unapproved partial is ACCEPT_NOT_APPROVED; with approvedPartial: true it is recorded with that flag', async () => {
    const c = partialCase();
    const s = await stored('on', c, partialActions, c.requestEn);
    expect(s.out.plan).toMatchObject({ outcome: 'partial', requiresApproval: true });
    const { world, create } = acceptWorld(s);
    expect(await codeOf(world.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V }))).toBe('ACCEPT_NOT_APPROVED');
    expect(await codeOf(world.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V, approvedPartial: false }))).toBe('ACCEPT_NOT_APPROVED');
    expect(create).not.toHaveBeenCalled();
    await expect(world.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V, approvedPartial: true })).resolves.toEqual({ ok: true });
    expect((create.mock.calls[0] as unknown as [{ data: { metadata: Record<string, unknown> } }])[0].data.metadata).toMatchObject({ outcome: 'partial', approvedPartial: true });
  });

  it('a stale version is ACCEPT_STALE (the design moved on, or no savedVersion was sent)', async () => {
    const s = await stored('on');
    const flag = s.out.plan!.requiresApproval ? { approvedPartial: true } : {};
    const moved = acceptWorld(s, { version: V + 3 });
    expect(await codeOf(moved.world.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V, ...flag }))).toBe('ACCEPT_STALE');
    expect(await codeOf(acceptWorld(s).world.service.accept(OWNER, DESIGN_ID, 'rk-1', { ...flag }))).toBe('ACCEPT_STALE');
    expect(moved.create).not.toHaveBeenCalled();
  });

  it('a saved scene that is not the materialised one is ACCEPT_SCENE_MISMATCH: a nudged item, the unchanged base scene, a different item set', async () => {
    const s = await stored('on');
    const flag = s.out.plan!.requiresApproval ? { approvedPartial: true } : {};
    const nudged = JSON.parse(JSON.stringify(s.out.scene)) as { items: { id: string; position: { x: number } }[] };
    nudged.items.find(i => i.id === 'lamp-1')!.position.x += 0.01;
    const fewer = JSON.parse(JSON.stringify(s.out.scene)) as { items: unknown[] };
    fewer.items = fewer.items.slice(1);
    for (const savedScene of [nudged, s.world.scene, fewer]) {
      const { world, create } = acceptWorld(s, { savedScene });
      expect(await codeOf(world.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V, ...flag }))).toBe('ACCEPT_SCENE_MISMATCH');
      expect(create).not.toHaveBeenCalled();
    }
  });

  it('tampered counts: the client\'s itemCount / totalTry / suggestion counts are never stored', async () => {
    const s = await stored('on');
    const { world, create } = acceptWorld(s);
    await world.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V, ...(s.out.plan!.requiresApproval ? { approvedPartial: true } : {}),
      applied: { itemCount: 200, totalTry: 9_999_999, suggestionsOffered: 200, suggestionsAccepted: 200 } });
    const meta = (create.mock.calls[0] as unknown as [{ data: { metadata: Record<string, unknown> } }])[0].data.metadata;
    expect(meta.itemCount).toBe(s.out.aiItemIds.length);
    expect(meta.totalTry).toBe(0);
    expect(meta).not.toHaveProperty('suggestionsAccepted');
  });

  it('S1 receipts: the counts are the receipt items found in the saved scene as proposed; none is ACCEPT_NOT_APPLIED; unappliable statuses are ACCEPT_NOT_ELIGIBLE', async () => {
    const roomId = sceneOf(P01).roomId;
    const item = (id: string, x: number) => ({ id, productId: '00000000-0000-4000-8000-000000000009', variantId: null, assetVersion: 1, position: { x, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'AI' });
    const proposed = { ...emptyScene(roomId), items: [item('n1', 1), item('n2', 2), item('n3', 3)] };
    const usage = { replayed: false, calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: '0', durationMs: 0, stages: [] };
    const proposalJson = { designId: DESIGN_ID, baseVersion: BASE_VERSION, mode: 'FULL_ROOM', summary: { roomType: null, style: [], title: 't' }, scene: proposed, aiItemIds: ['n1', 'n2', 'n3'],
      cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, band: null, addedTotalTry: 1500, slots: [], unplaced: [], warnings: [], unlitFixtureItemIds: [], usage };
    const world = (saved: unknown, receiptJson: unknown = proposalJson) => apiWorld(P01, { version: V, designScene: saved, prisma: { aiProposalReceipt: { findUnique: vi.fn(async () => ({ id: 'r-s1', proposalJson: receiptJson })) } } });
    // two of three items kept as proposed, one moved by the user afterwards (does not match), the user's own item is not a proposal item
    const partlyKept = { ...emptyScene(roomId), items: [item('n1', 1), item('n2', 2.5), item('mine', 9)] };
    const kept = world(partlyKept);
    await kept.service.accept(OWNER, DESIGN_ID, 'k', { savedVersion: V, applied: { itemCount: 3, totalTry: 1 } });
    expect((kept.prisma.interactionEvent.create.mock.calls[0] as unknown as [{ data: { metadata: Record<string, unknown> } }])[0].data.metadata).toMatchObject({ itemCount: 1, proposedItemCount: 3, totalTry: 1500, savedVersion: V });
    const none = world({ ...emptyScene(roomId), items: [item('mine', 9)] });
    expect(await codeOf(none.service.accept(OWNER, DESIGN_ID, 'k', { savedVersion: V }))).toBe('ACCEPT_NOT_APPLIED');
    for (const status of ['recovery_needed', 'unsupported', 'infeasible', 'unresolved']) {
      const refused = world(partlyKept, { ...proposalJson, intentOutcome: { status, items: [] } });
      expect(await codeOf(refused.service.accept(OWNER, DESIGN_ID, 'k', { savedVersion: V }))).toBe('ACCEPT_NOT_ELIGIBLE');
    }
    expect(await codeOf(world(partlyKept, { ...proposalJson, aiItemIds: [] }).service.accept(OWNER, DESIGN_ID, 'k', { savedVersion: V }))).toBe('ACCEPT_NOT_ELIGIBLE');
    expect(none.prisma.interactionEvent.create).not.toHaveBeenCalled();
  });

  it('Opus seam: a finish-only S1 receipt (paint, no items) stays eligible; counts are server-derived (itemCount 0, finishCount, finishesMatched on the saved scene; an unsaved paint is ACCEPT_NOT_APPLIED)', async () => {
    const roomId = sceneOf(P01).roomId;
    const usage = { replayed: false, calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: '0', durationMs: 0, stages: [] };
    const slot = { slotId: 's1', layer: 'WALL', category: 'boya', status: 'FINISH', productId: null, variantId: null, itemIds: [], unitPrice: 300, rationale: null };
    const proposalJson = { designId: DESIGN_ID, baseVersion: BASE_VERSION, mode: 'FULL_ROOM', summary: { roomType: null, style: [], title: 't' }, scene: emptyScene(roomId), aiItemIds: [],
      cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, band: null, addedTotalTry: 300, slots: [slot], unplaced: [], warnings: [], unlitFixtureItemIds: [], usage };
    const painted = { ...emptyScene(roomId), defaultWall: { key: 'wall/paint-blue' } };
    const withPaint = { ...proposalJson, scene: painted };
    const world = (saved: unknown) => apiWorld(P01, { version: V, designScene: saved, prisma: { aiProposalReceipt: { findUnique: vi.fn(async () => ({ id: 'r-fin', proposalJson: withPaint })) } } });
    const w = world(painted);
    await w.service.accept(OWNER, DESIGN_ID, 'k', { savedVersion: V, applied: { itemCount: 50, totalTry: 9 } });
    expect((w.prisma.interactionEvent.create.mock.calls[0] as unknown as [{ data: { metadata: Record<string, unknown> } }])[0].data.metadata)
      .toMatchObject({ itemCount: 0, finishCount: 1, finishesMatched: 1, totalTry: 300 });
    // the paint was never saved: nothing to accept
    const unpainted = world(emptyScene(roomId));
    expect(await codeOf(unpainted.service.accept(OWNER, DESIGN_ID, 'k', { savedVersion: V }))).toBe('ACCEPT_NOT_APPLIED');
    expect(unpainted.prisma.interactionEvent.create).not.toHaveBeenCalled();
  });

  it('an existing event answers {ok:true} first: a replay after the design moved on records nothing again', async () => {
    const s = await stored('on');
    const { world, create, find } = acceptWorld(s, { version: V + 7 });
    find.mockResolvedValueOnce({ id: s.out.proposalId } as never);
    await expect(world.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: V })).resolves.toEqual({ ok: true });
    expect(create).not.toHaveBeenCalled();
  });

  it('another user and another design are NOT_FOUND (nothing recorded)', async () => {
    const s = await stored('on');
    const { world, create } = acceptWorld(s);
    expect(await codeOf(world.service.accept('other', DESIGN_ID, 'rk-1', { savedVersion: V }))).toBe('NOT_FOUND');
    expect(await codeOf(world.service.accept(OWNER, '00000000-0000-4000-8000-0000000000aa', 'rk-1', { savedVersion: V }))).toBe('NOT_FOUND');
    expect(await codeOf(world.service.accept(OWNER, DESIGN_ID, 'unknown-key', { savedVersion: V }))).toBe('NOT_FOUND');
    expect(create).not.toHaveBeenCalled();
  });
});

// ===================================================================================================================================================
describe('S3.1 editor merge integrity: a plan that changes a composition member is refused', () => {
  it('a composition member in the saved scene (here a carried child) is refused up front by the plan build, with a typed code and nothing consumed', async () => {
    const c = caseOf('P09-protected-supported');
    const actions = [{ target: d('table'), mode: 'move', destination: [disp('east', 0.8)] }, { target: d('cabinet'), mode: 'move', destination: [disp('north', 0.5)] }];
    const plan = await planCard(c, c.requestEn, actions);
    setEnv({ AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'on' });
    const grouped = sceneOf(c);
    grouped.items = grouped.items.map(i => (i.id === 'lamp-2' ? { ...i, compositionId: 'comp-1' } as never : i));
    const w = apiWorld(c, { chat: [chatRow(c.requestEn)], designScene: grouped });
    expect(await codeOf(w.service.propose(OWNER, DESIGN_ID, dtoOf(w.issue(plan))))).toBe('COMPOSITION_MEMBER_UNSUPPORTED');
    expect(w.entitlements.consumeAiProposal).not.toHaveBeenCalled();
  });

  it('post-check: when the MATERIALISED scene changes a composition member anyway, the result is unsafe EDITOR_MERGE_UNSUPPORTED with the SAVED scene, no aiItemIds, not applicable', async () => {
    const plan = await planCard(P01, PAIR_REQUEST, PAIR);
    setEnv({ AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'on' });
    hooks.compositionOnFirstChange = true;
    const w = apiWorld(P01, { chat: [chatRow(PAIR_REQUEST)] });
    const out = await w.service.propose(OWNER, DESIGN_ID, dtoOf(w.issue(plan)));
    expect(out.plan).toMatchObject({ outcome: 'unsafe', applicable: false, requiresApproval: false, refusal: { code: 'EDITOR_MERGE_UNSUPPORTED' } });
    expect(out.aiItemIds).toEqual([]);
    expect(out.scene).toEqual(w.scene);
    expect(out.intentOutcome?.status).toBe('recovery_needed');
    expect(w.designs.evaluate).toHaveBeenCalledTimes(1); // only the baseline: the refusal precedes every other post-check
  });

  it('control: the same plan without a composition member is not refused for it', async () => {
    const c = caseOf('P09-protected-supported');
    const actions = [{ target: d('table'), mode: 'move', destination: [disp('east', 0.8)] }, { target: d('cabinet'), mode: 'move', destination: [disp('north', 0.5)] }];
    const plan = await planCard(c, c.requestEn, actions);
    setEnv({ AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'on' });
    const w = apiWorld(c, { chat: [chatRow(c.requestEn)] });
    const out = await w.service.propose(OWNER, DESIGN_ID, dtoOf(w.issue(plan)));
    expect(out.plan?.refusal?.code).not.toBe('EDITOR_MERGE_UNSUPPORTED');
    expect(out.aiItemIds.length).toBeGreaterThan(0);
  });
});
