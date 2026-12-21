import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatDesignTools } from '../../../src/ai/chat/design-tools';
import { EntitlementsService } from '../../../src/entitlements/entitlements.service';
import type { PlanProposal } from '../../../src/ai/propose/plan-proposal';
import { AiProposeService } from '../../../src/ai/propose/propose.service';
import {
  BASE_VERSION, DESIGN_ID, PLAN_CASES, PRODUCTS, productDimsOf, roomDocumentOf, sceneOf, type PlanCase,
} from './plan-cases';
import { chatBinder } from './s31-chat-fixture';

/*
 * S2.4 PREFLIGHT (W5): narrow adversarial probes on the S2.3 trust / approval-binding seams. Every probe asserts the CURRENT behaviour;
 * a probe named `DEFECT:` documents a defect by asserting the defective behaviour (it passes and records the evidence).
 * Fakes mirror s23-integration.spec.ts (no provider, no database, ANTHROPIC_API_KEY never read).
 */

const OWNER = 'owner';
// S3.1: the plan path reads the user's words from the stored chat turn; the binder stores each card's own text as that turn.
const binder = chatBinder(OWNER);
const caseOf = (id: string): PlanCase => PLAN_CASES.find(c => c.id === id)!;
const P01 = caseOf('P01-independent-two');
const d = (product: string) => ({ category: PRODUCTS[product]!.category, selector: 'only' });
const disp = (direction: string, distanceM: number) => ({ kind: 'displacement', direction, distanceM });
const ON = { AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'on' } as const;
const ENV_KEYS = ['AI_TARGETED_MOVE', 'AI_ACTION_PLAN_EXECUTOR', 'AI_TARGETED_EXECUTOR'] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
const setEnv = (values: Partial<Record<(typeof ENV_KEYS)[number], string>>) => { for (const k of ENV_KEYS) { process.env[k] = values[k] !== undefined ? values[k] : 'off'; /* unset now means ON (owner decision 2026-12-09): off is the kill switch */ } };
afterEach(() => { for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; } });

// -- chat side -------------------------------------------------------------------------------------------------------------------------------
function chatTools(c: Pick<PlanCase, 'items' | 'room'>) {
  const scene = sceneOf(c);
  const detail = { id: DESIGN_ID, roomId: scene.roomId, version: BASE_VERSION, name: 'Salon', itemCount: scene.items.length, scene, cost: { total: 0 } };
  const designs = { get: vi.fn().mockResolvedValue(detail), catalogFor: vi.fn().mockResolvedValue({ dims: productDimsOf(), priced: new Map() }), propose: vi.fn(), save: vi.fn() };
  const room = RoomDocumentSchema.parse(roomDocumentOf(c.room));
  const prisma = { product: { findMany: vi.fn().mockResolvedValue([]) }, room: { findFirst: vi.fn().mockResolvedValue({ id: scene.roomId, name: 'Room', document: room }), findMany: vi.fn().mockResolvedValue([{ id: scene.roomId, name: 'Room', document: room, designs: [{ id: DESIGN_ID }] }]) } };
  return new ChatDesignTools(prisma as never, designs as never, { detailForAiById: vi.fn() } as never);
}
async function toolCard(c: PlanCase, userRequest: string, actions: object[]) {
  setEnv(ON);
  return chatTools(c).execute('propose_rearrange', { designId: DESIGN_ID, note: userRequest.slice(0, 190), actions }, OWNER, undefined, { userRequest });
}
async function planCard(c: PlanCase, userRequest: string, actions: object[]): Promise<PlanProposal> {
  const result = await toolCard(c, userRequest, actions);
  expect(result.is_error, result.content).toBeUndefined();
  return structuredClone((result.placement as { planProposal: PlanProposal }).planProposal);
}

// -- API side --------------------------------------------------------------------------------------------------------------------------------
const OK_EVAL = async () => ({ validation: { ok: true, issues: [], clearances: [] }, cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, dims: productDimsOf() });

/** Receipts are kept per (user, requestKey) and compared by inputHash through the REAL `EntitlementsService.aiProposalReceipt`. */
function receiptStore() {
  const rows = new Map<string, { id: string; userId: string; requestKey: string; inputHash: string; proposalJson: unknown }>();
  const prismaForEntitlements = { aiProposalReceipt: { findUnique: vi.fn(async ({ where }: { where: { userId_requestKey: { userId: string; requestKey: string } } }) => rows.get(`${where.userId_requestKey.userId}|${where.userId_requestKey.requestKey}`) ?? null) } };
  const real = new EntitlementsService(prismaForEntitlements as never, {} as never);
  let n = 0;
  return {
    rows,
    aiProposalReceipt: (userId: string, ctx: { requestKey: string; inputHash: string }) => real.aiProposalReceipt(userId, ctx as never),
    consume: vi.fn(async (userId: string, ctx: { requestKey: string; inputHash: string }, snapshot: unknown) => {
      const row = { id: `receipt-${++n}`, userId, requestKey: ctx.requestKey, inputHash: ctx.inputHash, proposalJson: snapshot };
      rows.set(`${userId}|${ctx.requestKey}`, row); return row;
    }),
  };
}

function apiWorld(c: Pick<PlanCase, 'items' | 'room'>, opts: { version?: number; store?: ReturnType<typeof receiptStore>; evaluate?: (...a: unknown[]) => unknown; prisma?: unknown; designScene?: unknown } = {}) {
  const scene = sceneOf(c);
  const design = { id: DESIGN_ID, roomId: scene.roomId, version: opts.version ?? BASE_VERSION, scene: (opts.designScene ?? scene) as typeof scene };
  const designs = {
    owned: vi.fn(async (userId: string) => { if (userId !== OWNER && userId !== 'other') throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' }); if (userId === 'other') throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' }); return design; }),
    roomDocument: vi.fn(async () => roomDocumentOf(c.room)),
    evaluate: vi.fn(opts.evaluate ?? OK_EVAL), assertProductRules: vi.fn(async () => undefined),
  };
  const store = opts.store ?? receiptStore();
  const entitlements = {
    aiProposalReceipt: vi.fn((u: string, ctx: { requestKey: string; inputHash: string }) => store.aiProposalReceipt(u, ctx)),
    assertUser: vi.fn(async () => undefined), assertPlacements: vi.fn(async () => undefined), placementHeadroom: vi.fn(async () => ({ perRoom: null, total: null, others: 0 })), assertAiPropose: vi.fn(),
    forUser: vi.fn(async () => ({ placementsPerDesign: { used: 0, limit: 15 }, credits: { total: 2 }, aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 })),
    consumeAiProposal: vi.fn((u: string, ctx: { requestKey: string; inputHash: string }, snap: unknown) => store.consume(u, ctx, snap)),
  };
  const lease = { subject: 'user:u1', renew: vi.fn(), release: vi.fn(async () => undefined) };
  const prisma = opts.prisma ?? { aiProposalReceipt: { findUnique: vi.fn() }, interactionEvent: { create: vi.fn(), findUnique: vi.fn(async () => null) }, aiChatMessage: binder.aiChatMessage };
  const service = new AiProposeService(
    designs as never, entitlements as never, { pinnedFor: vi.fn(async () => []) } as never, { acquire: vi.fn(async () => lease) } as never,
    { operationUsage: vi.fn(async () => ({ rows: [], calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 0n, durationMs: 0 })) } as never,
    { assertDailyOperations: vi.fn(async () => undefined), assertUserMonthlyBudget: vi.fn(async () => undefined) } as never,
    { styles: async () => ['modern'], categories: async () => ['lambader'] } as never,
    { run: vi.fn(async () => { throw new Error('plan path must not run the S1 pipeline'); }) } as never, prisma as never, { get: () => false } as never, { contextForRoom: vi.fn(async () => null) } as never,
  );
  return { service, designs, entitlements, store, prisma: prisma as { aiProposalReceipt: { findUnique: ReturnType<typeof vi.fn> }; interactionEvent: { create: ReturnType<typeof vi.fn>; findUnique: ReturnType<typeof vi.fn> } }, scene };
}
const dtoOf = (plan: PlanProposal, over: Record<string, unknown> = {}) =>
  ({ requestKey: 'rk-1', baseVersion: BASE_VERSION, brief: 'plan', mode: 'PLACE_ONLY', allowMoveManual: true, plan: binder.bind(plan), ...over }) as never;
const codeOf = async (p: Promise<unknown>) => p.then(() => 'RESOLVED', (e: { response?: { code?: string; details?: { rule?: string } } }) => e.response?.details?.rule ?? e.response?.code ?? String(e));
const PAIR = [
  { target: d('table'), mode: 'move', references: [d('cabinet')], destination: [{ kind: 'closer', ref: 'ref1', amount: 'little' }] },
  { target: d('chair'), mode: 'move', destination: [disp('east', 0.4)] },
];
const PAIR_REQUEST = 'Move the coffee table a little closer to the cabinet and the armchair 40 cm east.';
/** A stored response for the accept probes, produced by the REAL plan path. */
async function storedOf(flag: 'on' | 'shadow', c: PlanCase = P01, plan?: PlanProposal) {
  const p = plan ?? await planCard(c, PAIR_REQUEST, PAIR);
  setEnv({ AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: flag });
  const world = apiWorld(c);
  const out = await world.service.propose(OWNER, DESIGN_ID, dtoOf(p));
  return { out, world, plan: p };
}

// ===================================================================================================================================================
describe('S2.4 preflight W5: item 1 server-owned authority and authorization', () => {
  it('a forged key nested below the depth of forgedPlanField (inside a destination clause) is still refused by the strict schema', async () => {
    const plan = await planCard(P01, PAIR_REQUEST, PAIR);
    const forged = structuredClone(plan) as unknown as { actions: { destination: Record<string, unknown>[] }[] };
    forged.actions[0]!.destination[0]!.authority = { requirements: [] };
    setEnv(ON);
    const code = await codeOf(apiWorld(P01).service.propose(OWNER, DESIGN_ID, dtoOf(forged as never)));
    expect(['PLAN_INVALID', 'PLAN_FIELD_FORBIDDEN']).toContain(code);
  });

  it('another user cannot propose against the owner design (NOT_FOUND) and nothing is consumed', async () => {
    const plan = await planCard(P01, PAIR_REQUEST, PAIR);
    setEnv(ON);
    const world = apiWorld(P01);
    expect(await codeOf(world.service.propose('other', DESIGN_ID, dtoOf(plan)))).toBe('NOT_FOUND');
    expect(world.entitlements.consumeAiProposal).not.toHaveBeenCalled();
  });

  it('the ledger/scope/budget used by the executor come from the server: client budget-like keys are refused and the server budget is the constant', async () => {
    const plan = await planCard(P01, PAIR_REQUEST, PAIR);
    setEnv(ON);
    expect(await codeOf(apiWorld(P01).service.propose(OWNER, DESIGN_ID, dtoOf({ ...plan, budget: { maxSceneEvaluations: 1e9 } } as never)))).toBe('PLAN_FIELD_FORBIDDEN');
    expect(await codeOf(apiWorld(P01).service.propose(OWNER, DESIGN_ID, dtoOf({ ...plan, maxSceneEvaluations: 1e9 } as never)))).toBe('PLAN_INVALID');
  });
});

describe('S2.4 preflight W5: item 2 approval binding (accept / save)', () => {
  /** The accept world: the receipt of `stored`, and a design at `version` whose SAVED scene is `savedScene` (default: the receipt's returned scene, i.e. the apply was saved). */
  const acceptWorld = async (stored: { out: { proposalId: string; scene: unknown }; world: ReturnType<typeof apiWorld> }, userForReceipt = OWNER, designVersion = BASE_VERSION + 1, savedScene: unknown = stored.out.scene) => {
    const receipt = { id: stored.out.proposalId, userId: userForReceipt, proposalJson: JSON.parse(JSON.stringify(stored.world.entitlements.consumeAiProposal.mock.calls[0]![2])) };
    const create = vi.fn(async () => ({}));
    const prisma = {
      aiProposalReceipt: { findUnique: vi.fn(async ({ where }: { where: { userId_requestKey: { userId: string } } }) => (where.userId_requestKey.userId === userForReceipt ? receipt : null)) },
      interactionEvent: { create, findUnique: vi.fn(async () => null) },
    };
    return { world: apiWorld(P01, { prisma, version: designVersion, designScene: JSON.parse(JSON.stringify(savedScene)) }), create, prisma };
  };

  it('FIXED (S3.1): accept refuses a SHADOW receipt (never applicable, the saved scene was returned): ACCEPT_NOT_ELIGIBLE, no event', async () => {
    const stored = await storedOf('shadow');
    expect(stored.out.plan).toMatchObject({ applicable: false, refusal: { code: 'PLAN_SHADOW' } });
    const { world, create } = await acceptWorld(stored);
    expect(await codeOf(world.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: BASE_VERSION + 1, approvedPartial: true }))).toBe('ACCEPT_NOT_ELIGIBLE');
    expect(create).not.toHaveBeenCalled();
  });

  it('FIXED (S3.1): accept refuses an UNSAFE/refused receipt (inherited collision: nothing was applicable): ACCEPT_NOT_ELIGIBLE, no event', async () => {
    const base = caseOf('P01-independent-two');
    const sofa = base.items.find(i => i.id === 'sofa-1')!;
    const c: PlanCase = { ...base, items: [...base.items, { id: 'overlapping-fixed-lamp', product: 'lamp', x: sofa.x, z: sofa.z } as never] };
    const stored = await storedOf('on', c, await planCard(c, PAIR_REQUEST, PAIR));
    expect(stored.out.plan).toMatchObject({ outcome: 'unsafe', applicable: false });
    const { world, create } = await acceptWorld(stored);
    expect(await codeOf(world.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: BASE_VERSION + 1 }))).toBe('ACCEPT_NOT_ELIGIBLE');
    expect(create).not.toHaveBeenCalled();
  });

  it('FIXED (S3.1): accept refuses a PARTIAL receipt without the explicit approval (ACCEPT_NOT_APPROVED) and records it with approvedPartial: true', async () => {
    const c = caseOf('P12-partial');
    const plan = await planCard(c, c.requestEn, [
      { target: { category: PRODUCTS.chair!.category, selector: 'nearest_door' }, mode: 'move', destination: [disp('west', 0.5)] },
      { target: { category: PRODUCTS.chair!.category, selector: 'farthest_door' }, mode: 'achieve', references: [d('table')], destination: [{ kind: 'distance', ref: 'ref1', distanceM: 12 }] },
    ]);
    const stored = await storedOf('on', c, plan);
    expect(stored.out.plan).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true });
    const w = await acceptWorld(stored);
    expect(await codeOf(w.world.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: BASE_VERSION + 1 }))).toBe('ACCEPT_NOT_APPROVED');
    expect(w.create).not.toHaveBeenCalled();
    await expect(w.world.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: BASE_VERSION + 1, approvedPartial: true })).resolves.toEqual({ ok: true });
    expect(w.create).toHaveBeenCalledTimes(1);
    expect((w.create.mock.calls[0] as unknown as [{ data: { metadata: Record<string, unknown> } }])[0].data.metadata).toMatchObject({ outcome: 'partial', approvedPartial: true, savedVersion: BASE_VERSION + 1, baseVersion: BASE_VERSION });
  });

  it('FIXED (S3.1): accept refuses a stale approval (the design is not at the saved version: ACCEPT_STALE) and stores server-derived counts, never the client\'s', async () => {
    const stored = await storedOf('on');
    const realCount = stored.out.aiItemIds.length;
    expect(realCount).toBe(2);
    const stale = await acceptWorld(stored, OWNER, BASE_VERSION + 5);
    expect(await codeOf(stale.world.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: BASE_VERSION + 1, applied: { itemCount: 200, totalTry: 9_999_999 } }))).toBe('ACCEPT_STALE');
    expect(stale.create).not.toHaveBeenCalled();
    const { world, create } = await acceptWorld(stored);
    await expect(world.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: BASE_VERSION + 1, applied: { itemCount: 200, totalTry: 9_999_999 } })).resolves.toEqual({ ok: true });
    const meta = (create.mock.calls[0] as unknown as [{ data: { metadata: { itemCount: number; totalTry: number; sceneDigest: string } } }])[0].data.metadata;
    expect(meta).toMatchObject({ itemCount: realCount, totalTry: 0, sceneDigest: stored.out.plan!.sceneDigest });
  });

  it('PASS: replay (second accept) is the idempotent success (P2002 or the existing event, answered before every check, also after the version moved); the event id is the receipt id', async () => {
    const stored = await storedOf('on');
    const { world, create, prisma } = await acceptWorld(stored);
    const claim = { savedVersion: BASE_VERSION + 1 };
    create.mockRejectedValueOnce({ code: 'P2002' });
    await expect(world.service.accept(OWNER, DESIGN_ID, 'rk-1', claim)).resolves.toEqual({ ok: true });
    create.mockImplementationOnce(async () => ({}));
    const id = stored.out.proposalId;
    await world.service.accept(OWNER, DESIGN_ID, 'rk-1', claim);
    expect((create.mock.calls[1] as unknown as [{ data: { id: string } }])[0].data.id).toBe(id);
    // S3.1: with the event already there, a replay is ok even after the design moved on (stale version, other scene) and writes nothing.
    prisma.interactionEvent.findUnique.mockResolvedValueOnce({ id } as never);
    const later = apiWorld(P01, { prisma, version: BASE_VERSION + 9 });
    await expect(later.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: BASE_VERSION + 1 })).resolves.toEqual({ ok: true });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('PASS: another user cannot accept the owner receipt (receipt lookup is keyed by the caller) and a foreign design id is NOT_FOUND', async () => {
    const stored = await storedOf('on');
    const { world, create } = await acceptWorld(stored);
    expect(await codeOf(world.service.accept('other', DESIGN_ID, 'rk-1'))).toBe('NOT_FOUND');
    expect(create).not.toHaveBeenCalled();
  });

  it('PASS: accept for a receipt of ANOTHER design of the same owner is NOT_FOUND', async () => {
    const stored = await storedOf('on');
    const { world, create } = await acceptWorld(stored);
    expect(await codeOf(world.service.accept(OWNER, '00000000-0000-4000-8000-0000000000aa', 'rk-1'))).toBe('NOT_FOUND');
    expect(create).not.toHaveBeenCalled();
  });

  it('FIXED (S3.1): the saved scene is bound to the receipt: a scene that differs from the materialised one is ACCEPT_SCENE_MISMATCH; the ordinary manual save stays untouched', async () => {
    const stored = await storedOf('on');
    const moved = JSON.parse(JSON.stringify(stored.out.scene)) as { items: { id: string; position: { x: number } }[] };
    moved.items.find(i => i.id === 'lamp-1')!.position.x += 0.01;
    const { world, create } = await acceptWorld(stored, OWNER, BASE_VERSION + 1, moved);
    expect(await codeOf(world.service.accept(OWNER, DESIGN_ID, 'rk-1', { savedVersion: BASE_VERSION + 1 }))).toBe('ACCEPT_SCENE_MISMATCH');
    expect(create).not.toHaveBeenCalled();
    // The ordinary save input is unchanged (no receipt link): approval is an audit record only, never an authorisation for manual saving.
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const src = readFileSync(resolve(__dirname, '../../../src/rooms/designs.service.ts'), 'utf8');
    const saveSig = src.slice(src.indexOf('async save('), src.indexOf('async save(') + 400);
    expect(saveSig).toContain('{ scene: unknown; baseVersion: number; name?: string; autosave?: boolean }');
    const accept = readFileSync(resolve(__dirname, '../../../src/ai/propose/propose.service.ts'), 'utf8');
    const body = accept.slice(accept.indexOf('async accept('), accept.indexOf('async accept(') + 4200);
    expect(body).toMatch(/sceneDigestOf\(saved\) !== plan\.sceneDigest/);
    expect(body).toMatch(/savedVersion/);
    expect(body).toMatch(/requiresApproval/);
  });
});

describe('S2.4 preflight W5: item 3 receipt replay', () => {
  it('same requestKey + same plan: second call is a replay of the stored receipt, no second consumption', async () => {
    setEnv(ON);
    const plan = await planCard(P01, PAIR_REQUEST, PAIR);
    const store = receiptStore();
    const w = apiWorld(P01, { store });
    const first = await w.service.propose(OWNER, DESIGN_ID, dtoOf(plan));
    const second = await w.service.propose(OWNER, DESIGN_ID, dtoOf(plan));
    expect(first.replayed).toBe(false); expect(second.replayed).toBe(true);
    expect(second.scene).toEqual(first.scene);
    expect(w.entitlements.consumeAiProposal).toHaveBeenCalledTimes(1);
  });

  it('same requestKey + DIFFERENT plan (chair 0.5 m instead of 0.4 m): refused as an idempotency conflict, the stored receipt is not returned', async () => {
    setEnv(ON);
    const plan = await planCard(P01, PAIR_REQUEST, PAIR);
    const store = receiptStore();
    const w = apiWorld(P01, { store });
    await w.service.propose(OWNER, DESIGN_ID, dtoOf(plan));
    const other = structuredClone(plan); (other.actions[1]!.destination[0] as { distanceM: number }).distanceM = 0.5;
    other.userRequest = PAIR_REQUEST.replace('40', '50');
    const code = await codeOf(w.service.propose(OWNER, DESIGN_ID, dtoOf(other)));
    expect(code).toMatch(/IDEMPOTENCY|CONFLICT|REQUEST_KEY/i);
    expect(w.entitlements.consumeAiProposal).toHaveBeenCalledTimes(1);
  });

  it('a different user reusing the same requestKey gets an independent receipt (keyed by user), never the first user receipt', async () => {
    setEnv(ON);
    const plan = await planCard(P01, PAIR_REQUEST, PAIR);
    const store = receiptStore();
    const a = apiWorld(P01, { store });
    await a.service.propose(OWNER, DESIGN_ID, dtoOf(plan));
    expect(store.rows.has(`${OWNER}|rk-1`)).toBe(true);
    // user "other" is refused by ownership before any receipt lookup; the receipt row of the owner is never read for them.
    expect(await codeOf(a.service.propose('other', DESIGN_ID, dtoOf(plan)))).toBe('NOT_FOUND');
    expect(store.rows.size).toBe(1);
  });

  it('LOW: a replay is answered BEFORE the version check: after the design moved on, the old receipt (old scene, plan.baseVersion 3) is still returned with 200', async () => {
    setEnv(ON);
    const plan = await planCard(P01, PAIR_REQUEST, PAIR);
    const store = receiptStore();
    await apiWorld(P01, { store }).service.propose(OWNER, DESIGN_ID, dtoOf(plan));
    const later = apiWorld(P01, { store, version: BASE_VERSION + 1 });
    const replay = await later.service.propose(OWNER, DESIGN_ID, dtoOf(plan));
    expect(replay.replayed).toBe(true);
    expect(replay.plan?.baseVersion).toBe(BASE_VERSION);
    expect(replay.baseVersion).toBe(BASE_VERSION);
  });
});

describe('S2.4 preflight W5: item 4 post-checks on the exact returned scene', () => {
  it('the post-save evaluation and product rules run on the SAME scene object content that is returned (satisfied)', async () => {
    setEnv(ON);
    const plan = await planCard(P01, PAIR_REQUEST, PAIR);
    const w = apiWorld(P01);
    const out = await w.service.propose(OWNER, DESIGN_ID, dtoOf(plan));
    expect(out.plan?.applicable).toBe(true);
    const evaluated = w.designs.evaluate.mock.calls.map((call: unknown[]) => call[1]);
    expect(evaluated.some(s => JSON.stringify(s) === JSON.stringify(out.scene))).toBe(true);
    const rules = w.designs.assertProductRules.mock.calls.map((call: unknown[]) => call[1]);
    expect(rules.some(s => JSON.stringify(s) === JSON.stringify(out.scene))).toBe(true);
    expect(out.plan?.sceneDigest).toMatch(/^[0-9a-f]+$/);
  });

  it('the same post-checks run on the PARTIAL preview scene that is returned', async () => {
    setEnv(ON);
    const c = caseOf('P12-partial');
    const plan = await planCard(c, c.requestEn, [
      { target: { category: PRODUCTS.chair!.category, selector: 'nearest_door' }, mode: 'move', destination: [disp('west', 0.5)] },
      { target: { category: PRODUCTS.chair!.category, selector: 'farthest_door' }, mode: 'achieve', references: [d('table')], destination: [{ kind: 'distance', ref: 'ref1', distanceM: 12 }] },
    ]);
    const w = apiWorld(c);
    const out = await w.service.propose(OWNER, DESIGN_ID, dtoOf(plan));
    expect(out.plan).toMatchObject({ outcome: 'partial', requiresApproval: true, applicable: false });
    expect(out.scene).not.toEqual(sceneOf(c));
    expect(w.designs.evaluate.mock.calls.map((call: unknown[]) => JSON.stringify(call[1])).includes(JSON.stringify(out.scene))).toBe(true);
    expect(w.designs.assertProductRules.mock.calls.map((call: unknown[]) => JSON.stringify(call[1])).includes(JSON.stringify(out.scene))).toBe(true);
  });

  it('a BLOCK reported only for the materialised scene turns the result into unsafe and returns the SAVED scene (post-check is the last word)', async () => {
    setEnv(ON);
    const plan = await planCard(P01, PAIR_REQUEST, PAIR);
    const saved = JSON.stringify(sceneOf(P01));
    const evaluate = async (_room: unknown, scene: unknown) => ({
      validation: { ok: JSON.stringify(scene) === saved, issues: JSON.stringify(scene) === saved ? [] : [{ code: 'ITEM_OVERLAP_HARD', severity: 'BLOCK', itemIds: ['chair-1'] }], clearances: [] },
      cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, dims: productDimsOf(),
    });
    const out = await apiWorld(P01, { evaluate }).service.propose(OWNER, DESIGN_ID, dtoOf(plan));
    expect(out.plan).toMatchObject({ outcome: 'unsafe', applicable: false, refusal: { code: 'POST_SAVE_GATE' } });
    expect(out.scene).toEqual(sceneOf(P01));
    expect(out.aiItemIds).toEqual([]);
  });

  it('a product-rule rejection of the materialised scene is unsafe/POST_PRODUCT_RULES with the saved scene', async () => {
    setEnv(ON);
    const plan = await planCard(P01, PAIR_REQUEST, PAIR);
    const w = apiWorld(P01);
    const { BadRequestException } = await import('@nestjs/common');
    w.designs.assertProductRules.mockRejectedValueOnce(new BadRequestException({ code: 'RULE' }));
    const out = await w.service.propose(OWNER, DESIGN_ID, dtoOf(plan));
    expect(out.plan).toMatchObject({ outcome: 'unsafe', applicable: false, refusal: { code: 'POST_PRODUCT_RULES' } });
    expect(out.scene).toEqual(sceneOf(P01));
  });
});

describe('S2.4 preflight W5: item 5 original user request preservation', () => {
  it('the card userRequest is the user message of the turn (verbatim), never the model note', async () => {
    setEnv(ON);
    const result = await chatTools(P01).execute('propose_rearrange', { designId: DESIGN_ID, note: 'model-written note', actions: PAIR }, OWNER, undefined, { userRequest: PAIR_REQUEST });
    const plan = (result.placement as { planProposal: PlanProposal }).planProposal;
    expect(plan.userRequest).toBe(PAIR_REQUEST);
    expect(plan.userRequest).not.toContain('model-written');
  });

  it('PASS: with the prohibition text intact the server vetoes the plan (server re-checks the proposal text)', async () => {
    setEnv(ON);
    const plan = await planCard(P01, PAIR_REQUEST, PAIR);
    const withProhibition = { ...plan, userRequest: 'Do not move the armchair. ' + PAIR_REQUEST };
    expect(await codeOf(apiWorld(P01).service.propose(OWNER, DESIGN_ID, dtoOf(withProhibition)))).toBe('PLAN_VETO');
  });

  it('FIXED (S3.1): the server no longer trusts the client-sent userRequest: it must equal the stored chat turn (USER_REQUEST_MISMATCH), so dropping the prohibition from a card executes nothing', async () => {
    setEnv(ON);
    // The honest user message contains the prohibition; the tool refuses it (no card).
    const refused = await toolCard(P01, 'Do not move the armchair, but move the coffee table a little closer to the cabinet and the armchair 40 cm east.', PAIR);
    expect(refused.is_error).toBe(true);
    // A client that edits the userRequest of an otherwise valid, BOUND card (the stored turn keeps the prohibition) is refused: the stored turn is consulted.
    const plan = binder.bind(await planCard(P01, PAIR_REQUEST, PAIR));
    const stored = binder.rows.find(r => r.id === plan.source!.messageId)!;
    stored.text = 'Do not move the armchair. ' + PAIR_REQUEST;
    const world = apiWorld(P01);
    expect(await codeOf(world.service.propose(OWNER, DESIGN_ID, dtoOf({ ...plan, userRequest: PAIR_REQUEST })))).toBe('USER_REQUEST_MISMATCH');
    expect(world.entitlements.consumeAiProposal).not.toHaveBeenCalled();
    // S3.2 sealed the card to its issuing turn: once the stored turn text no longer matches the issued card, nothing executes (stronger than
    // the S3.1 veto this line asserted; updated in S3.3 because it already failed at the S3.2 checkpoint e2ec7b244).
    expect(await codeOf(apiWorld(P01).service.propose(OWNER, DESIGN_ID, dtoOf({ ...plan, userRequest: stored.text })))).toBe('PLAN_CARD_MISMATCH');
  });
});

describe('S2.4 preflight W5: item 6 quantity-to-action attribution', () => {
  const REQ = 'Move the coffee table 30 cm north and the armchair 50 cm south.';
  const table = (dir: string, m: number) => ({ target: d('table'), mode: 'move', destination: [disp(dir, m)] });
  const chair = (dir: string, m: number) => ({ target: d('chair'), mode: 'move', destination: [disp(dir, m)] });

  it('control: the correct pairing (table 0.3 north, chair 0.5 south) passes the tool and the service', async () => {
    const result = await toolCard(P01, REQ, [table('north', 0.3), chair('south', 0.5)]);
    expect(result.is_error, result.content).toBeUndefined();
    // S3.1: even the correct pairing cannot be VERIFIED by the server (two numbers, two directions): it is a partial the user approves.
    const { out } = await run(result);
    expect(out?.plan).toMatchObject({ outcome: 'partial', requiresApproval: true });
  });

  /** Runs a card's planProposal through the real service (flag on) and returns the plan report (or the HTTP error code). */
  type PlanOut = { plan?: { outcome: string; applicable: boolean; requiresApproval: boolean; actions: { targetId: string; movedM: number; attribution?: { quantity: string; direction: string } }[]; failures?: { category: string }[] } };
  const run = async (swapped: { placement?: unknown }): Promise<{ out?: PlanOut; error?: string }> => {
    const plan = (swapped.placement as { planProposal: PlanProposal }).planProposal;
    setEnv(ON);
    const world = apiWorld(P01);
    try { return { out: (await world.service.propose(OWNER, DESIGN_ID, dtoOf(plan))) as unknown as PlanOut }; }
    catch (e) { return { error: String((e as { response?: { code?: string } }).response?.code ?? e) }; }
  };

  it('FIXED (S3.1): numbers swapped between the actions (table 0.5 north, chair 0.3 south) still pass the tool veto, but the plan is no longer satisfied / verified: partial, approval required, per-action attribution model_attributed', async () => {
    const swapped = await toolCard(P01, REQ, [table('north', 0.5), chair('south', 0.3)]);
    expect(swapped.is_error, swapped.content).toBeUndefined();
    const { out, error } = await run(swapped);
    expect(error ?? '').not.toMatch(/PLAN_VETO|CONTRADICTORY/);
    const report = out?.plan;
    expect(report).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true });
    expect(report!.actions.map(a => a.attribution)).toEqual([{ quantity: 'model_attributed', direction: 'model_attributed' }, { quantity: 'model_attributed', direction: 'model_attributed' }]);
    expect(report!.failures!.map(f => f.category)).toEqual(expect.arrayContaining(['quantity_mismatch', 'direction_mismatch']));
    // The user is shown exactly what was executed, so the swap is visible on the card.
    const moved = Object.fromEntries(report!.actions.map(a => [a.targetId, a.movedM]));
    expect(moved['table-1']).toBeCloseTo(0.5, 2);
    expect(moved['chair-1']).toBeCloseTo(0.3, 2);
  });

  it('FIXED (S3.1): directions swapped between actions (table south, chair north with the right numbers) are no longer read as verified: partial, approval required', async () => {
    const r = await toolCard(P01, REQ, [table('south', 0.3), chair('north', 0.5)]);
    expect(r.is_error, r.content).toBeUndefined();
    const { out } = await run(r);
    expect(out?.plan).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true });
    expect(out!.plan!.actions.every(a => a.attribution?.direction === 'model_attributed')).toBe(true);
  });

  it('PASS: a number the user never said (0.4) is still vetoed (CONTRADICTORY) for either action', async () => {
    const r = await toolCard(P01, REQ, [table('north', 0.4), chair('south', 0.5)]);
    expect(r.is_error).toBe(true);
    expect(JSON.parse(r.content.split('\n')[1]!)).toMatchObject({ error: 'CONTRADICTORY' });
  });
});
