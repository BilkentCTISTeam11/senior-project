import sharp from 'sharp';
import { prepareBriefImages } from './brief-images';
import type { PipelineInput } from './pipeline';
import { wallsOf } from '@keyif/scene-engine';
import { emptyScene } from '@keyif/scene-schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CREDIT_COSTS } from '../../billing/catalogue';
import { CreditsExhaustedException } from '../../billing/credits.service';
import { placementRefusal, QuotaExceededException } from '../../entitlements/entitlements.service';
import { AiHttpException } from '../ai-http';
import { AiError } from '../ai.errors';
import { uuid, World } from './__fixtures__/world';
import { AiProposalFailedException } from './propose.errors';
import type { DesignProposeDto } from './propose.dto';
import { AiProposeService, normaliseBrief } from './propose.service';
import type { ProposalCore } from './propose.types';
import { proposalInputHash } from './input-hash';
import { NotFoundException } from '@nestjs/common';
import { BASE_VERSION as PLAN_VERSION, RA, SCENE_ROOM_ID, productDimsOf, roomDocumentOf, sceneOf } from '../../../test/placement-bench/renoda-bench/plan-cases';
import type { PlanProposal } from './plan-proposal';
import { issuedPlanCardOf, storePlanCard } from './plan-card-integrity';
import { CONV_SOURCE, chatRow, type FakeChatRow } from '../../../test/placement-bench/renoda-bench/s31-chat-fixture';

const world = new World();
const roomId = uuid(1);
const designId = uuid(2);
const scene = emptyScene(roomId);

const core = (): ProposalCore => ({
  designId, baseVersion: 3, mode: 'FULL_ROOM', summary: { roomType: 'LIVING', style: ['modern'], title: 'Salon' }, scene, aiItemIds: [],
  cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] },
  band: { min: 0, max: 100, proposalTotal: 50, withinMax: true, belowMin: false, downgrades: [] }, slots: [], unplaced: [], warnings: [], unlitFixtureItemIds: [],
});

const dto = (over: Partial<DesignProposeDto> = {}): DesignProposeDto => ({
  requestKey: 'key-1', baseVersion: 3, brief: '  Sakin   bir salon ', priceBand: { min: 0, max: 100 }, mode: 'FULL_ROOM', ...over,
});

type PlanLimits = { aiDailyAttempts: number; aiMonthlyCostCapCents: number };
const FREE: PlanLimits = { aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 };
const PREMIUM: PlanLimits = { aiDailyAttempts: 30, aiMonthlyCostCapCents: 200 };

type CardChatRow = FakeChatRow & { content?: unknown[]; truncated?: boolean };

function make(opts: { placementLimit?: number | null; placementTotal?: number | null; others?: number; stored?: unknown; plan?: PlanLimits; planInLease?: PlanLimits; receipt?: () => unknown; run?: () => Promise<ProposalCore>; limits?: { daily?: () => void; monthly?: () => void }; design?: { version: number }; blocks?: boolean; pinned?: unknown[]; room?: unknown; evaluate?: () => unknown; homeCtx?: unknown; designScene?: typeof scene; designRoomId?: string; ownedError?: Error; chat?: CardChatRow[]; styleRanking?: string; recent?: unknown[] } = {}) {
  const order: string[] = [];
  const design = { id: designId, roomId: opts.designRoomId ?? roomId, version: opts.design?.version ?? 3, scene: opts.designScene ?? opts.stored ?? scene };
  const designs = {
    owned: vi.fn(async () => { order.push('owned'); if (opts.ownedError) throw opts.ownedError; return design; }),
    roomDocument: vi.fn(async () => opts.room ?? world.room),
    evaluate: vi.fn(opts.evaluate ?? (async () => ({ validation: { ok: !opts.blocks, issues: opts.blocks ? [{ severity: 'BLOCK', code: 'ITEM_OVERLAP', itemIds: [] }] : [], clearances: [] }, cost: {}, dims: new Map() }))),
    assertProductRules: vi.fn(async () => undefined),
  };
  const receipts: unknown[] = [];
  const entitlements = {
    aiProposalReceipt: vi.fn(async (_userId: string, _identity: unknown) => { order.push('receipt'); return opts.receipt?.() ?? receipts[0] ?? null; }),
    assertUser: vi.fn(async (_u: string, action: string) => { order.push(`assert:${action}`); }),
    // S6 §4.5: the per-room and total limits and the other designs' placements (the real grandfather rule is applied on them).
    placementHeadroom: vi.fn(async (_u: string, _designId: string) => {
      order.push('assert:design.place');
      return { perRoom: opts.placementLimit === undefined ? 15 : opts.placementLimit, total: opts.placementTotal ?? null, others: opts.others ?? 0 };
    }),
    assertPlacements: vi.fn(async (_u: string, _designId: string, counts: { before: number; after: number }) => {
      const refusal = placementRefusal({ perRoom: opts.placementLimit === undefined ? 15 : opts.placementLimit, total: opts.placementTotal ?? null, others: opts.others ?? 0 }, counts.before, counts.after);
      if (refusal) throw refusal;
    }),
    // The in-lease check on the in-lease forUser result (mirrors the real one).
    assertAiPropose: vi.fn((ent: { credits: { total: number } }, charge: { job: 'room_design' | 'product_suggestion'; mode: 'fast' | 'auto' }) => {
      order.push('assert:ai.propose');
      const needed = CREDIT_COSTS[charge.job][charge.mode];
      if (ent.credits.total < needed) throw new CreditsExhaustedException(needed, ent.credits.total);
    }),
    // The plan may change between the pre-lease read and the lease (m16): `planInLease` is what forUser answers once the lease is held.
    forUser: vi.fn(async () => ({ placementsPerDesign: { used: 0, limit: opts.placementLimit === undefined ? 15 : opts.placementLimit }, credits: { total: 2 }, ...(order.includes('lease') ? (opts.planInLease ?? opts.plan ?? FREE) : (opts.plan ?? FREE)) })),
    consumeAiProposal: vi.fn(async (_u: string, _c: unknown, snapshot: unknown, _charge?: unknown) => { order.push('consume'); const r = { id: 'receipt-1', proposalJson: snapshot }; receipts.push(r); return r; }),
  };
  const lease = { subject: 'user:u1', renew: vi.fn(), release: vi.fn(async () => { order.push('release'); }) };
  const leases = { acquire: vi.fn(async () => { order.push('lease'); return lease; }) };
  const usage = { operationUsage: vi.fn(async () => ({ rows: [{ feature: 'brief', outcome: 'success', inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 7n, durationMs: 3 }], calls: 1, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 7n, durationMs: 3 })) };
  const limits = {
    assertDailyOperations: vi.fn(async () => { order.push('daily'); opts.limits?.daily?.(); }),
    assertUserMonthlyBudget: vi.fn(async () => { order.push('monthly'); opts.limits?.monthly?.(); }),
  };
  const candidates = { pinnedFor: vi.fn(async () => { order.push('pinned'); return opts.pinned ?? []; }) };
  const pipeline = { run: vi.fn(async (_input: PipelineInput) => { order.push('run'); return (opts.run ?? (async () => core()))(); }) };
  const aiChatMessage = { findFirst: vi.fn(async ({ where }: { where: { id: string; conversationId: string; role: string; truncated?: boolean; conversation: { id: string; userId: string; deletedAt: null } } }) => {
    const row = opts.chat?.find((r) => r.id === where.id && r.conversationId === where.conversationId && r.role === where.role
      && r.conversationId === where.conversation.id && r.userId === where.conversation.userId && r.deletedAt === where.conversation.deletedAt
      && (where.truncated === undefined || (r.truncated ?? false) === where.truncated));
    return row ? { content: row.content ?? [{ type: 'text', text: row.text }] } : null;
  }) };
  const prisma = { aiProposalReceipt: { findUnique: vi.fn(), findMany: vi.fn(async (_args: unknown) => opts.recent ?? []) }, interactionEvent: { create: vi.fn(), findUnique: vi.fn(async () => null) }, aiChatMessage };
  const homes = { contextForRoom: vi.fn(async (_roomId: string) => opts.homeCtx ?? null) };
  const service = new AiProposeService(
    designs as never, entitlements as never, candidates as never, leases as never, usage as never, limits as never,
    { styles: async () => ['modern'], categories: async () => ['lambader'] } as never, pipeline as never, prisma as never,
    { get: (key: string) => (key === 'AI_STYLE_RANKING' ? opts.styleRanking : false) } as never, homes as never,
  );
  return { service, order, homes, designs, entitlements, leases, lease, limits, pipeline, prisma, usage, receipts };
}

describe('AiProposeService.propose', () => {
  it('S6 §4.4: charges FULL_ROOM / PLACE_ONLY as room_design and PICK_ONLY as product_suggestion, default mode auto, checked before and under the lease', async () => {
    const h = make();
    await h.service.propose('u1', designId, dto());
    expect(h.entitlements.assertAiPropose.mock.calls.map((c) => c[1])).toEqual([{ job: 'room_design', mode: 'auto' }, { job: 'room_design', mode: 'auto' }]);
    expect(h.entitlements.consumeAiProposal.mock.calls[0]![3]).toEqual({ job: 'room_design', mode: 'auto' });
    const pick = make();
    await pick.service.propose('u1', designId, dto({ mode: 'PICK_ONLY', aiMode: 'auto' }));
    expect(pick.entitlements.consumeAiProposal.mock.calls[0]![3]).toEqual({ job: 'product_suggestion', mode: 'auto' });
  });

  it('S6 §4.4: the AI mode is part of the input hash (auto and an omitted mode hash alike, so earlier receipts still replay)', async () => {
    const base = { designId, baseVersion: 3, scene: null, brief: normaliseBrief(dto().brief), priceBand: { min: 0, max: 100 }, mode: 'FULL_ROOM', allowMoveManual: false, pinned: [] };
    const plain = proposalInputHash(base);
    expect(proposalInputHash({ ...base, aiMode: 'auto' })).toBe(plain);
    expect(proposalInputHash({ ...base, aiMode: 'fast' })).not.toBe(plain);
    const h = make();
    await h.service.propose('u1', designId, dto({ aiMode: 'fast' }));
    expect(h.entitlements.aiProposalReceipt).toHaveBeenCalledWith('u1', { requestKey: 'key-1', inputHash: proposalInputHash({ ...base, aiMode: 'fast' }) });
  });

  it('RD-3: flag off (or unset) reads no receipts and passes no ranking; a variation is hashed only on FULL_ROOM and only when present', async () => {
    const base = { designId, baseVersion: 3, scene: null, brief: normaliseBrief(dto().brief), priceBand: { min: 0, max: 100 }, mode: 'FULL_ROOM', allowMoveManual: false, pinned: [] };
    const off = make();
    await off.service.propose('u1', designId, dto());
    expect(off.prisma.aiProposalReceipt.findMany).not.toHaveBeenCalled();
    expect(off.pipeline.run.mock.calls[0]![0]).not.toHaveProperty('styleRanking');
    expect(off.entitlements.aiProposalReceipt).toHaveBeenCalledWith('u1', { requestKey: 'key-1', inputHash: proposalInputHash(base) });
    const varied = make();
    await varied.service.propose('u1', designId, dto({ variation: 'v1' }));
    expect(varied.entitlements.aiProposalReceipt).toHaveBeenCalledWith('u1', { requestKey: 'key-1', inputHash: proposalInputHash({ ...base, variation: 'v1' }) });
    const other = make();
    await other.service.propose('u1', designId, dto({ mode: 'PICK_ONLY', variation: 'v1' }));
    expect(other.entitlements.aiProposalReceipt).toHaveBeenCalledWith('u1', { requestKey: 'key-1', inputHash: proposalInputHash({ ...base, mode: 'PICK_ONLY' }) });
  });

  it('RD-3: flag on seeds the ranking with requestKey (+ variation) and passes the design\'s recent picks and the scene products', async () => {
    const h = make({ styleRanking: 'on', recent: [{ proposalJson: { slots: [{ productId: 'old-1' }] } }] });
    await h.service.propose('u1', designId, dto({ variation: 'v1' }));
    expect(h.pipeline.run.mock.calls[0]![0].styleRanking).toEqual({ mode: 'on', seed: 'key-1|v1', priorProductIds: ['old-1'], sceneProductIds: [] });
    const plain = make({ styleRanking: 'shadow' });
    await plain.service.propose('u1', designId, dto());
    expect(plain.pipeline.run.mock.calls[0]![0].styleRanking).toMatchObject({ mode: 'shadow', seed: 'key-1', priorProductIds: [] });
    const pick = make({ styleRanking: 'on' });
    await pick.service.propose('u1', designId, dto({ mode: 'PICK_ONLY' }));
    expect(pick.pipeline.run.mock.calls[0]![0]).not.toHaveProperty('styleRanking');
    const down = make({ styleRanking: 'on' });
    down.prisma.aiProposalReceipt.findMany.mockRejectedValueOnce(new Error('db'));
    await down.service.propose('u1', designId, dto());
    expect(down.pipeline.run.mock.calls[0]![0].styleRanking).toMatchObject({ priorProductIds: [] });
  });

  it('S6: a pool below the price is refused before the lease (CREDITS_EXHAUSTED), with no provider call or charge', async () => {
    const h = make();
    h.entitlements.forUser.mockImplementation(async () => ({ placementsPerDesign: { used: 0, limit: 15 }, credits: { total: 1 }, ...FREE }));
    await expect(h.service.propose('u1', designId, dto())).rejects.toMatchObject({ response: { code: 'CREDITS_EXHAUSTED', needed: 2, total: 1 } });
    expect(h.leases.acquire).not.toHaveBeenCalled(); expect(h.pipeline.run).not.toHaveBeenCalled();
    expect(h.entitlements.consumeAiProposal).not.toHaveBeenCalled();
  });

  it('runs the effects in the documented order and consumes exactly once', async () => {
    const h = make();
    const out = await h.service.propose('u1', designId, dto());
    expect(h.order).toEqual([
      'owned', 'receipt', 'assert:ai.propose', 'assert:design.place', 'pinned', 'lease', 'receipt', 'assert:ai.propose', 'daily', 'monthly', 'run', 'consume', 'release',
    ]);
    expect(h.order.indexOf('receipt')).toBeLessThan(h.order.indexOf('assert:ai.propose'));
    expect(h.order.indexOf('lease')).toBeLessThan(h.order.indexOf('daily'));
    expect(h.order.indexOf('monthly')).toBeLessThan(h.order.indexOf('run'));
    expect(h.order.at(-1)).toBe('release');
    expect(h.entitlements.consumeAiProposal).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ proposalId: 'receipt-1', replayed: false, baseVersion: 3, allowance: { remaining: 2 } });
    expect(out.usage).toMatchObject({ replayed: false, calls: 1, costMicroUsd: '7' });
    expect(h.limits.assertDailyOperations).toHaveBeenCalledWith('u1', ['brief', 'selection', 'relations', 'layout-repair'], 10, 'AI_DAILY_LIMIT');
    expect(h.limits.assertUserMonthlyBudget).toHaveBeenCalledWith('u1', 30_000, 500_000n);
  });

  it('AI-12 F5: free is 10 attempts/day and a $0.50 cap, premium 30/day and $2, both read from the plan', async () => {
    const free = make({ plan: FREE });
    await free.service.propose('u1', designId, dto());
    expect(free.limits.assertDailyOperations).toHaveBeenCalledWith('u1', expect.any(Array), 10, 'AI_DAILY_LIMIT');
    expect(free.limits.assertUserMonthlyBudget).toHaveBeenCalledWith('u1', 30_000, 500_000n);
    const premium = make({ plan: PREMIUM });
    await premium.service.propose('u1', designId, dto());
    expect(premium.limits.assertDailyOperations).toHaveBeenCalledWith('u1', expect.any(Array), 30, 'AI_DAILY_LIMIT');
    expect(premium.limits.assertUserMonthlyBudget).toHaveBeenCalledWith('u1', 30_000, 2_000_000n);
  });

  it('AI-12 F5 (m16): the daily limit and the cap come from the in-lease forUser, so a plan switch meanwhile is used', async () => {
    const h = make({ plan: PREMIUM, planInLease: FREE });
    await h.service.propose('u1', designId, dto());
    expect(h.limits.assertDailyOperations).toHaveBeenCalledWith('u1', expect.any(Array), 10, 'AI_DAILY_LIMIT');
    expect(h.limits.assertUserMonthlyBudget).toHaveBeenCalledWith('u1', 30_000, 500_000n);
    const up = make({ plan: FREE, planInLease: PREMIUM });
    await up.service.propose('u1', designId, dto());
    expect(up.limits.assertDailyOperations).toHaveBeenCalledWith('u1', expect.any(Array), 30, 'AI_DAILY_LIMIT');
    expect(up.limits.assertUserMonthlyBudget).toHaveBeenCalledWith('u1', 30_000, 2_000_000n);
  });

  it('the hash is built from the DTO: a replay after an autosave (stored version bumped) returns the stored snapshot with no run and no debit', async () => {
    const first = make();
    const stored = await first.service.propose('u1', designId, dto());
    const hash = proposalInputHash({ designId, baseVersion: 3, scene: null, brief: normaliseBrief(dto().brief), priceBand: { min: 0, max: 100 }, mode: 'FULL_ROOM', allowMoveManual: false, pinned: [] });
    expect(first.entitlements.aiProposalReceipt).toHaveBeenCalledWith('u1', { requestKey: 'key-1', inputHash: hash });
    const again = make({ design: { version: 4 }, receipt: () => first.receipts[0] });
    const out = await again.service.propose('u1', designId, dto());
    expect(out).toMatchObject({ replayed: true, proposalId: 'receipt-1', usage: { replayed: true, calls: 1 }, allowance: { remaining: 2 } });
    expect(out.scene).toEqual(stored.scene);
    expect(again.pipeline.run).not.toHaveBeenCalled();
    expect(again.leases.acquire).not.toHaveBeenCalled();
    expect(again.entitlements.consumeAiProposal).not.toHaveBeenCalled();
    expect(again.entitlements.assertUser).not.toHaveBeenCalled();
    expect(again.entitlements.placementHeadroom).not.toHaveBeenCalled();
  });

  it('S1: a receipt stored before slots[].target (no target key) still replays; a stored target is returned as is', async () => {
    const first = make({ run: async () => ({
      ...core(),
      slots: [
        { slotId: 's1', layer: 'FLOOR', category: 'parke', status: 'FINISH', productId: uuid(5), variantId: null, itemIds: [], unitPrice: 380, rationale: null },
        { slotId: 's2', layer: 'WALL', category: 'boya', status: 'FINISH', productId: uuid(6), variantId: null, itemIds: [], unitPrice: 250, rationale: null, target: { surfaceTarget: 'WALL', accentWallIndex: 1 } },
      ],
    }) });
    await first.service.propose('u1', designId, dto());
    const again = make({ receipt: () => first.receipts[0] });
    const out = await again.service.propose('u1', designId, dto());
    expect(out.replayed).toBe(true);
    expect('target' in out.slots[0]!).toBe(false);
    expect(out.slots[1]!.target).toEqual({ surfaceTarget: 'WALL', accentWallIndex: 1 });
    expect(again.pipeline.run).not.toHaveBeenCalled();
  });

  it('AI-07 E6d/E6e: a replay keeps unmet and slots[].wish; a receipt stored before them (no keys) still replays', async () => {
    const wall = { slotId: 's2', layer: 'WALL' as const, category: 'boya', status: 'FINISH' as const, productId: uuid(6), variantId: null, itemIds: [], unitPrice: 250, rationale: null };
    const first = make({ run: async () => ({ ...core(), slots: [{ ...wall, wish: { colours: ['yeşil'], matched: false } }], unmet: ['piyano'] }) });
    await first.service.propose('u1', designId, dto());
    const again = make({ receipt: () => first.receipts[0] });
    const out = await again.service.propose('u1', designId, dto());
    expect(out.replayed).toBe(true);
    expect(out.unmet).toEqual(['piyano']);
    expect(out.slots[0]!.wish).toEqual({ colours: ['yeşil'], matched: false });

    const old = make({ run: async () => ({ ...core(), slots: [wall] }) });
    await old.service.propose('u1', designId, dto());
    const stored = old.receipts[0] as { proposalJson: Record<string, unknown> };
    const { unmet: _unmet, ...before } = stored.proposalJson;
    const replay = make({ receipt: () => ({ ...stored, proposalJson: before }) });
    const out2 = await replay.service.propose('u1', designId, dto());
    expect(out2.replayed).toBe(true);
    expect('unmet' in out2).toBe(false);
    expect('wish' in out2.slots[0]!).toBe(false);
  });

  it('AI-07 E6f: a replay keeps openingResizes; a receipt stored before it (no key) still replays', async () => {
    const resize = {
      slotId: 's5-o1', openingId: 'window-main', openingKind: 'WINDOW' as const, productId: uuid(7), variantId: null, unitPrice: 14_500,
      from: { width: 1.2, height: 1.2, offset: 1.5 }, to: { width: 1.4, height: 1.25, offset: 1.4 },
    };
    const first = make({ run: async () => ({ ...core(), openingResizes: [resize] }) });
    await first.service.propose('u1', designId, dto());
    const again = make({ receipt: () => first.receipts[0] });
    const out = await again.service.propose('u1', designId, dto());
    expect(out.replayed).toBe(true);
    expect(out.openingResizes).toEqual([resize]);

    const stored = first.receipts[0] as { proposalJson: Record<string, unknown> };
    const { openingResizes: _resizes, ...before } = stored.proposalJson;
    const replay = make({ receipt: () => ({ ...stored, proposalJson: before }) });
    const out2 = await replay.service.propose('u1', designId, dto());
    expect(out2.replayed).toBe(true);
    expect('openingResizes' in out2).toBe(false);
  });

  it('a new key with a stale baseVersion is VERSION_CONFLICT with zero spend; the same key with another body is the entitlement 409', async () => {
    const h = make({ design: { version: 5 } });
    await expect(h.service.propose('u1', designId, dto())).rejects.toMatchObject({ response: { code: 'VERSION_CONFLICT', details: { currentVersion: 5 } } });
    expect(h.leases.acquire).not.toHaveBeenCalled();
    const conflict = make({ receipt: () => { throw new AiHttpException(409, 'AI_IDEMPOTENCY_CONFLICT', 'x'); } });
    await expect(conflict.service.propose('u1', designId, dto({ brief: 'başka' }))).rejects.toMatchObject({ publicCode: 'AI_IDEMPOTENCY_CONFLICT' });
    expect(conflict.pipeline.run).not.toHaveBeenCalled();
  });

  it('validates before any spend: allowMoveManual only with PLACE_ONLY, brief, price band, scene', async () => {
    const h = make();
    await expect(h.service.propose('u1', designId, dto({ allowMoveManual: true }))).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED', details: { rule: 'ALLOW_MOVE_ONLY_PLACE_ONLY' } } });
    await expect(h.service.propose('u1', designId, dto({ allowMoveManual: true, mode: 'PICK_ONLY' }))).rejects.toMatchObject({ response: { details: { rule: 'ALLOW_MOVE_ONLY_PLACE_ONLY' } } });
    await expect(h.service.propose('u1', designId, dto({ brief: ' ​\n ' }))).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
    await expect(h.service.propose('u1', designId, dto({ priceBand: { min: 5, max: 1 } }))).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
    await expect(h.service.propose('u1', designId, dto({ scene: { nope: true } }))).rejects.toMatchObject({ response: { code: 'SCENE_INVALID' } });
    await expect(h.service.propose('u1', designId, dto({ scene: { ...scene, roomId: 'other' } }))).rejects.toMatchObject({ response: { code: 'SCENE_ROOM_MISMATCH' } });
    expect(h.leases.acquire).not.toHaveBeenCalled();
    expect(h.entitlements.aiProposalReceipt).not.toHaveBeenCalled();
  });

  describe('AI-29 targeted move (moveItemIds)', () => {
    const item = (id: string) => ({ id, productId: uuid(60), variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' });
    const withItems = { ...scene, items: [item('chair-a'), item('chair-b'), item('table')] } as never;
    const move = (over: Partial<DesignProposeDto> = {}) => dto({ mode: 'PLACE_ONLY', allowMoveManual: true, scene: withItems, ...over });
    const beforeFlag = process.env.AI_TARGETED_MOVE;
    beforeEach(() => { process.env.AI_TARGETED_MOVE = '1'; });
    afterEach(() => { if (beforeFlag === undefined) delete process.env.AI_TARGETED_MOVE; else process.env.AI_TARGETED_MOVE = beforeFlag; });
    it('AI-30 Y2: with AI_TARGETED_MOVE off (AI_SEATING_GROUPS on or off) a request that names items is refused before any spend; on, it runs with seating off', async () => {
      const seatingBefore = process.env.AI_SEATING_GROUPS;
      try {
        process.env.AI_TARGETED_MOVE = '0'; // the kill switch (unset now means ON, owner decision 2026-12-09)
        for (const seating of ['1', undefined]) {
          if (seating) process.env.AI_SEATING_GROUPS = seating; else delete process.env.AI_SEATING_GROUPS;
          const off = make();
          await expect(off.service.propose('u1', designId, move({ moveItemIds: ['chair-a'] }))).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED', details: { rule: 'TARGETED_MOVE_DISABLED' } } });
          expect(off.leases.acquire).not.toHaveBeenCalled(); expect(off.pipeline.run).not.toHaveBeenCalled();
        }
        process.env.AI_TARGETED_MOVE = '1'; delete process.env.AI_SEATING_GROUPS;
        const on = make();
        await on.service.propose('u1', designId, move({ moveItemIds: ['chair-a'] }));
        expect(on.pipeline.run).toHaveBeenCalledWith(expect.objectContaining({ moveItemIds: ['chair-a'] }));
      } finally { if (seatingBefore === undefined) delete process.env.AI_SEATING_GROUPS; else process.env.AI_SEATING_GROUPS = seatingBefore; }
    });
    it('AI-29: seatingIntent of the request reaches the pipeline only with AI_SEATING_GROUPS on', async () => {
      const seatingBefore = process.env.AI_SEATING_GROUPS;
      try {
        process.env.AI_SEATING_GROUPS = '1';
        const on = make();
        await on.service.propose('u1', designId, move({ seatingIntent: 'conversation' }));
        expect(on.pipeline.run).toHaveBeenCalledWith(expect.objectContaining({ seatingIntent: 'conversation' }));
        delete process.env.AI_SEATING_GROUPS;
        const off = make();
        await off.service.propose('u1', designId, move({ seatingIntent: 'conversation' }));
        expect(off.pipeline.run.mock.calls[0]![0]).not.toHaveProperty('seatingIntent');
      } finally { if (seatingBefore === undefined) delete process.env.AI_SEATING_GROUPS; else process.env.AI_SEATING_GROUPS = seatingBefore; }
    });
    it('needs PLACE_ONLY with allowMoveManual, and every id must be an item of the scene, before any spend', async () => {
      const h = make();
      await expect(h.service.propose('u1', designId, dto({ mode: 'PLACE_ONLY', scene: withItems, pinnedProductIds: [uuid(9)], moveItemIds: ['chair-a'] }))).rejects.toMatchObject({ response: { details: { rule: 'MOVE_IDS_NEED_ALLOW_MOVE' } } });
      await expect(h.service.propose('u1', designId, move({ moveItemIds: ['chair-a', 'ghost'] }))).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED', details: { rule: 'MOVE_ITEM_UNKNOWN' } } });
      expect(h.leases.acquire).not.toHaveBeenCalled();
      expect(h.pipeline.run).not.toHaveBeenCalled();
    });
    it('moveReferenceItemId needs moveItemIds, must be an item of the scene and not one of the moved ones; it reaches the pipeline', async () => {
      const h = make();
      await expect(h.service.propose('u1', designId, move({ moveReferenceItemId: 'chair-b' }))).rejects.toMatchObject({ response: { details: { rule: 'MOVE_REFERENCE_INVALID' } } });
      await expect(h.service.propose('u1', designId, move({ moveItemIds: ['chair-a'], moveReferenceItemId: 'chair-a' }))).rejects.toMatchObject({ response: { details: { rule: 'MOVE_REFERENCE_INVALID' } } });
      await expect(h.service.propose('u1', designId, move({ moveItemIds: ['chair-a'], moveReferenceItemId: 'ghost' }))).rejects.toMatchObject({ response: { details: { rule: 'MOVE_ITEM_UNKNOWN' } } });
      expect(h.pipeline.run).not.toHaveBeenCalled();
      await h.service.propose('u1', designId, move({ moveItemIds: ['chair-a'], moveReferenceItemId: 'chair-b' }));
      expect(h.pipeline.run).toHaveBeenCalledWith(expect.objectContaining({ moveItemIds: ['chair-a'], moveReferenceItemId: 'chair-b' }));
    });
    it('S1.2.1 moveReferenceItemIds: two distinct scene items that are not moved; both reach the pipeline (moveReferenceItemId = the first)', async () => {
      const h = make();
      await expect(h.service.propose('u1', designId, move({ moveReferenceItemIds: ['chair-a', 'chair-b'] }))).rejects.toMatchObject({ response: { details: { rule: 'MOVE_REFERENCE_INVALID' } } });
      await expect(h.service.propose('u1', designId, move({ moveItemIds: ['chair-a'], moveReferenceItemIds: ['chair-a', 'chair-b'] }))).rejects.toMatchObject({ response: { details: { rule: 'MOVE_REFERENCE_INVALID' } } });
      await expect(h.service.propose('u1', designId, move({ moveItemIds: ['chair-a'], moveReferenceItemIds: ['chair-b', 'chair-b'] }))).rejects.toMatchObject({ response: { details: { rule: 'MOVE_REFERENCE_INVALID' } } });
      await expect(h.service.propose('u1', designId, move({ moveItemIds: ['chair-a'], moveReferenceItemIds: ['chair-b', 'ghost'] }))).rejects.toMatchObject({ response: { details: { rule: 'MOVE_ITEM_UNKNOWN' } } });
      expect(h.pipeline.run).not.toHaveBeenCalled();
      await h.service.propose('u1', designId, move({ moveItemIds: ['chair-a'], moveReferenceItemIds: ['chair-b', 'table'] }));
      expect(h.pipeline.run).toHaveBeenCalledWith(expect.objectContaining({ moveItemIds: ['chair-a'], moveReferenceItemId: 'chair-b', moveReferenceItemIds: ['chair-b', 'table'] }));
    });
    it('S1.3 destinationHint and keepItemIds: need moveItemIds, stay consistent and name scene items; they reach the pipeline and the input hash', async () => {
      const h = make();
      const rule = (over: Partial<DesignProposeDto>) => expect(h.service.propose('u1', designId, move(over)));
      await rule({ destinationHint: { kind: 'closer', referenceId: 'chair-b' } }).rejects.toMatchObject({ response: { details: { rule: 'DESTINATION_HINT_NEEDS_TARGETS' } } });
      await rule({ moveItemIds: ['chair-a'], destinationHint: { kind: 'closer' } }).rejects.toMatchObject({ response: { details: { rule: 'DESTINATION_HINT_INVALID' } } });
      await rule({ moveItemIds: ['chair-a'], destinationHint: { kind: 'closer', referenceId: 'chair-a' } }).rejects.toMatchObject({ response: { details: { rule: 'DESTINATION_HINT_INVALID' } } });
      await rule({ moveItemIds: ['chair-a'], destinationHint: { kind: 'near', referenceId: 'chair-b', direction: 'left' } }).rejects.toMatchObject({ response: { details: { rule: 'DESTINATION_HINT_INVALID' } } });
      await rule({ moveItemIds: ['chair-a'], destinationHint: { kind: 'displacement', direction: 'left', frame: 'view' } }).rejects.toMatchObject({ response: { details: { rule: 'DESTINATION_HINT_INVALID' } } });
      await rule({ moveItemIds: ['chair-a'], destinationHint: { kind: 'displacement', direction: 'left', frame: 'view', amount: 'little', distanceM: 0.1 } }).rejects.toMatchObject({ response: { details: { rule: 'DESTINATION_HINT_INVALID' } } });
      await rule({ moveItemIds: ['chair-a'], destinationHint: { kind: 'closer', referenceId: 'ghost' } }).rejects.toMatchObject({ response: { details: { rule: 'MOVE_ITEM_UNKNOWN' } } });
      await rule({ keepItemIds: ['table'] }).rejects.toMatchObject({ response: { details: { rule: 'KEEP_ITEM_INVALID' } } });
      await rule({ moveItemIds: ['chair-a'], keepItemIds: ['chair-a'] }).rejects.toMatchObject({ response: { details: { rule: 'KEEP_ITEM_INVALID' } } });
      await rule({ moveItemIds: ['chair-a'], keepItemIds: ['ghost'] }).rejects.toMatchObject({ response: { details: { rule: 'MOVE_ITEM_UNKNOWN' } } });
      expect(h.leases.acquire).not.toHaveBeenCalled();
      expect(h.pipeline.run).not.toHaveBeenCalled();
      await h.service.propose('u1', designId, move({ moveItemIds: ['chair-a'], moveReferenceItemId: 'chair-b', destinationHint: { kind: 'closer', referenceId: 'chair-b', amount: 'little' }, keepItemIds: ['table'] }));
      expect(h.pipeline.run).toHaveBeenCalledWith(expect.objectContaining({ moveItemIds: ['chair-a'], canonicalDestination: [{ kind: 'closer', referenceId: 'chair-b', amount: 'little' }], keepItemIds: ['table'] }));
      const hashOf = (extra: object) => proposalInputHash({ designId, baseVersion: 3, scene: withItems, brief: normaliseBrief(dto().brief), priceBand: dto().priceBand!, mode: 'PLACE_ONLY', allowMoveManual: true, pinned: [], moveItemIds: ['chair-a'], moveReferenceItemId: 'chair-b', ...extra });
      expect(h.entitlements.aiProposalReceipt).toHaveBeenCalledWith('u1', { requestKey: 'key-1', inputHash: hashOf({ destinationHint: { kind: 'closer', referenceId: 'chair-b', amount: 'little' }, keepItemIds: ['table'] }) });
      const plain = make();
      await plain.service.propose('u1', designId, move({ moveItemIds: ['chair-a'] }));
      expect(plain.pipeline.run.mock.calls[0]![0]).not.toHaveProperty('destinationHint');
      expect(plain.pipeline.run.mock.calls[0]![0]).not.toHaveProperty('canonicalDestination');
      expect(plain.pipeline.run.mock.calls[0]![0]).not.toHaveProperty('keepItemIds');
    });
    it('S1.4 canonicalDestination: needs moveItemIds, names only fixed scene items, excludes the legacy hint; a legacy hint is mapped onto it (one representation); userRequest and extraConstraints ride along and are hashed', async () => {
      const h = make();
      const rule = (over: Partial<DesignProposeDto>) => expect(h.service.propose('u1', designId, move(over)));
      const closer = { kind: 'closer', referenceId: 'chair-b', amount: 'little' } as const;
      await rule({ canonicalDestination: [closer] }).rejects.toMatchObject({ response: { details: { rule: 'CANONICAL_NEEDS_TARGETS' } } });
      await rule({ moveItemIds: ['chair-a'], canonicalDestination: [closer], moveReferenceItemId: 'table' }).rejects.toMatchObject({ response: { details: { rule: 'CANONICAL_REFERENCE_MISMATCH' } } });
      await rule({ moveItemIds: ['chair-a'], moveReferenceItemId: 'table', destinationHint: { kind: 'closer', referenceId: 'chair-b' } }).rejects.toMatchObject({ response: { details: { rule: 'CANONICAL_REFERENCE_MISMATCH' } } });
      const inferred = make();
      await inferred.service.propose('u1', designId, move({ moveItemIds: ['chair-a'], canonicalDestination: [closer] }));
      expect(inferred.pipeline.run.mock.calls[0]![0]).toMatchObject({ moveReferenceItemId: 'chair-b', canonicalDestination: [closer] });
      const residualOnly = make();
      await residualOnly.service.propose('u1', designId, move({ moveItemIds: ['chair-a'], extraConstraints: ['in the corner'] }));
      expect(residualOnly.pipeline.run.mock.calls[0]![0]).toMatchObject({ extraConstraints: ['in the corner'] });
      await rule({ moveItemIds: ['chair-a'], canonicalDestination: [closer], destinationHint: { kind: 'closer', referenceId: 'chair-b' } }).rejects.toMatchObject({ response: { details: { rule: 'CANONICAL_AND_HINT' } } });
      await rule({ moveItemIds: ['chair-a'], canonicalDestination: [{ kind: 'closer', referenceId: 'chair-a' }] }).rejects.toMatchObject({ response: { details: { rule: 'CANONICAL_REFERENCE_NOT_FIXED' } } });
      await rule({ moveItemIds: ['chair-a'], canonicalDestination: [{ kind: 'between', referenceId: 'chair-b', otherReferenceId: 'chair-b' }] }).rejects.toMatchObject({ response: { details: { rule: 'CANONICAL_INVALID' } } });
      await rule({ moveItemIds: ['chair-a'], canonicalDestination: [{ kind: 'displacement', direction: 'left', frame: 'view' }] }).rejects.toMatchObject({ response: { details: { rule: 'CANONICAL_INVALID' } } });
      await rule({ moveItemIds: ['chair-a'], canonicalDestination: [{ kind: 'closer', referenceId: 'ghost' }] }).rejects.toMatchObject({ response: { details: { rule: 'MOVE_ITEM_UNKNOWN' } } });
      expect(h.pipeline.run).not.toHaveBeenCalled();
      await h.service.propose('u1', designId, move({ moveItemIds: ['chair-a'], moveReferenceItemId: 'chair-b', canonicalDestination: [closer], userRequest: ' tv yi biraz yaklastir ', extraConstraints: ['in the corner'] }));
      expect(h.pipeline.run).toHaveBeenCalledWith(expect.objectContaining({ moveItemIds: ['chair-a'], canonicalDestination: [closer], userRequest: 'tv yi biraz yaklastir', extraConstraints: ['in the corner'] }));
      expect(h.pipeline.run.mock.calls[0]![0]).not.toHaveProperty('destinationHint');
      const hashOf = (extra: object) => proposalInputHash({ designId, baseVersion: 3, scene: withItems, brief: normaliseBrief(dto().brief), priceBand: dto().priceBand!, mode: 'PLACE_ONLY', allowMoveManual: true, pinned: [], moveItemIds: ['chair-a'], moveReferenceItemId: 'chair-b', ...extra });
      expect(h.entitlements.aiProposalReceipt).toHaveBeenCalledWith('u1', { requestKey: 'key-1', inputHash: hashOf({ canonicalDestination: [closer], userRequest: 'tv yi biraz yaklastir', extraConstraints: ['in the corner'] }) });
      // the legacy hint reaches the pipeline ONLY as the equivalent canonical clause, and still hashes as the hint (old receipts replay)
      const legacy = make();
      await legacy.service.propose('u1', designId, move({ moveItemIds: ['chair-a'], moveReferenceItemId: 'chair-b', destinationHint: { kind: 'closer', referenceId: 'chair-b', amount: 'little' } }));
      expect(legacy.pipeline.run.mock.calls[0]![0]).toMatchObject({ canonicalDestination: [closer], canonicalSource: 'followup_hint' });
      expect(legacy.pipeline.run.mock.calls[0]![0]).not.toHaveProperty('destinationHint');
      expect(legacy.entitlements.aiProposalReceipt).toHaveBeenCalledWith('u1', { requestKey: 'key-1', inputHash: hashOf({ destinationHint: { kind: 'closer', referenceId: 'chair-b', amount: 'little' } }) });
      // A residual requirement without a target must fail rather than becoming an unrelated whole-room move.
      await rule({ userRequest: 'x', extraConstraints: ['y'] }).rejects.toMatchObject({ response: { details: { rule: 'EXTRA_CONSTRAINTS_INVALID' } } });
      await rule({ moveItemIds: ['chair-a'], extraConstraints: [' '] }).rejects.toMatchObject({ response: { details: { rule: 'EXTRA_CONSTRAINTS_INVALID' } } });
    });
    it('FIX-01 Part 6: a turn cannot be combined with facing / against_wall / a second turn (CANONICAL_INVALID), and a wall the room does not have is refused', async () => {
      const h = make();
      const rule = (over: Partial<DesignProposeDto>) => expect(h.service.propose('u1', designId, move(over)));
      const turn = { kind: 'rotate', deg: 90 } as const;
      const walls = wallsOf(world.room.floorPolygon).length; // the first index the room does not have
      await rule({ moveItemIds: ['chair-a'], canonicalDestination: [turn, { kind: 'facing', referenceId: 'chair-b' }] }).rejects.toMatchObject({ response: { details: { rule: 'CANONICAL_INVALID' } } });
      await rule({ moveItemIds: ['chair-a'], canonicalDestination: [turn, { kind: 'against_wall', wallIndex: 0 }] }).rejects.toMatchObject({ response: { details: { rule: 'CANONICAL_INVALID' } } });
      await rule({ moveItemIds: ['chair-a'], canonicalDestination: [turn, { kind: 'rotate', deg: 10 }] }).rejects.toMatchObject({ response: { details: { rule: 'CANONICAL_INVALID' } } });
      await rule({ moveItemIds: ['chair-a'], canonicalDestination: [{ kind: 'against_wall', wallIndex: walls }] }).rejects.toMatchObject({ response: { details: { rule: 'CANONICAL_INVALID' } } });
      // valid: a turn alone, a turn with a position, an existing wall
      await h.service.propose('u1', designId, move({ moveItemIds: ['chair-a'], canonicalDestination: [turn] }));
      expect(h.pipeline.run).toHaveBeenCalledWith(expect.objectContaining({ canonicalDestination: [turn] }));
      const wall = make();
      await wall.service.propose('u1', designId, move({ moveItemIds: ['chair-a'], canonicalDestination: [{ kind: 'against_wall', wallIndex: walls - 1 }] }));
      expect(wall.pipeline.run).toHaveBeenCalledWith(expect.objectContaining({ canonicalDestination: [{ kind: 'against_wall', wallIndex: walls - 1 }] }));
    });
    it('passes the ids to the pipeline and hashes them; absent leaves the input untouched', async () => {
      const h = make();
      await h.service.propose('u1', designId, move({ moveItemIds: ['chair-a'] }));
      expect(h.pipeline.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'PLACE_ONLY', allowMoveManual: true, moveItemIds: ['chair-a'] }));
      const hash = (moveItemIds?: string[]) => proposalInputHash({ designId, baseVersion: 3, scene: withItems, brief: normaliseBrief(dto().brief), priceBand: dto().priceBand!, mode: 'PLACE_ONLY', allowMoveManual: true, pinned: [], moveItemIds });
      expect(h.entitlements.aiProposalReceipt).toHaveBeenCalledWith('u1', { requestKey: 'key-1', inputHash: hash(['chair-a']) });
      const whole = make();
      await whole.service.propose('u1', designId, move());
      expect((whole.pipeline.run.mock.calls as unknown[][])[0]![0]).not.toHaveProperty('moveItemIds');
      expect(whole.entitlements.aiProposalReceipt).toHaveBeenCalledWith('u1', { requestKey: 'key-1', inputHash: hash() });
    });
  });

  it('AI-14 F8: no price band is valid; the pipeline gets priceBand null and the hash records "no budget"', async () => {
    const h = make();
    const { priceBand: _band, ...noBand } = dto();
    await h.service.propose('u1', designId, noBand as ReturnType<typeof dto>);
    expect(h.pipeline.run).toHaveBeenCalledWith(expect.objectContaining({ priceBand: null }));
    const hash = proposalInputHash({ designId, baseVersion: 3, scene: null, brief: normaliseBrief(dto().brief), priceBand: null, mode: 'FULL_ROOM', allowMoveManual: false, pinned: [] });
    expect(h.entitlements.aiProposalReceipt).toHaveBeenCalledWith('u1', { requestKey: 'key-1', inputHash: hash });
    await expect(make().service.propose('u1', designId, dto({ priceBand: { min: 0, max: 0 } }))).rejects.toMatchObject({ response: { details: { rule: 'PRICE_BAND' } } });
  });

  it('AI-17: the pipeline is told min(plan remaining, 50) new items: plan 100 -> 50, unlimited -> 50, 12 left -> 12', async () => {
    for (const [placementLimit, expected] of [[100, 50], [200, 50], [null, 50], [12, 12], [15, 15]] as const) {
      const h = make({ placementLimit });
      await h.service.propose('u1', designId, dto());
      expect(h.pipeline.run).toHaveBeenCalledWith(expect.objectContaining({ maxNewItems: expected }));
    }
  });

  it('S6 §4.5: the remaining TOTAL placements bound the new items too, and a user at the total is refused before any model work', async () => {
    const h = make({ placementLimit: 10, placementTotal: 30, others: 26 });
    await h.service.propose('u1', designId, dto());
    expect(h.entitlements.placementHeadroom).toHaveBeenCalledWith('u1', designId);
    expect(h.pipeline.run).toHaveBeenCalledWith(expect.objectContaining({ maxNewItems: 4 }));
    const full = make({ placementLimit: 10, placementTotal: 30, others: 30 });
    const error = await full.service.propose('u1', designId, dto()).catch((e: unknown) => e);
    expect((error as QuotaExceededException).getResponse()).toMatchObject({ code: 'QUOTA_EXCEEDED', action: 'design.place', used: 31, limit: 30, scope: 'total' });
    expect(full.leases.acquire).not.toHaveBeenCalled();
    expect(full.pipeline.run).not.toHaveBeenCalled();
  });

  it('S6 §4.5: a grandfathered design (15 stored on a limit of 10) with 3 items removed in the editor may get 3 back, never more', async () => {
    const at = (i: number) => ({ id: `g${i}`, productId: uuid(9), variantId: null, assetVersion: 1, position: { x: 0.5 + (i % 5) * 0.6, y: 0, z: 0.5 + Math.floor(i / 5) * 0.6 }, rotationY: 0, anchor: 'FLOOR' as const, origin: 'MANUAL' as const });
    const stored = { ...scene, items: Array.from({ length: 15 }, (_, i) => at(i)) };
    const h = make({ placementLimit: 10, stored });
    await h.service.propose('u1', designId, dto({ scene: { ...stored, items: stored.items.slice(0, 12) } }));
    expect(h.pipeline.run).toHaveBeenCalledWith(expect.objectContaining({ maxNewItems: 3 }));
    // Unchanged (15 of 15): nothing may be added, so a full-room proposal is refused before any model work.
    const full = make({ placementLimit: 10, stored });
    await expect(full.service.propose('u1', designId, dto({ scene: stored }))).rejects.toMatchObject({ response: { code: 'QUOTA_EXCEEDED', scope: 'perRoom', used: 16 } });
    expect(full.pipeline.run).not.toHaveBeenCalled();
  });

  it('S6 §4.5: the final check counts the proposed scene against the stored one (grandfathered), with a fresh read', async () => {
    const h = make({ placementLimit: 10 });
    let finalChecks: ((s: unknown) => Promise<void>) | undefined;
    h.pipeline.run.mockImplementation(async (input: PipelineInput) => { finalChecks = input.finalChecks as never; return core(); });
    await h.service.propose('u1', designId, dto());
    const grown = { ...scene, items: Array.from({ length: 11 }, (_, i) => ({ id: `i${i}`, productId: uuid(9), variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' as const, origin: 'MANUAL' as const })) };
    await expect(finalChecks!(grown)).rejects.toBeInstanceOf(QuotaExceededException);
    expect(h.entitlements.assertPlacements).toHaveBeenLastCalledWith('u1', designId, { before: 0, after: 11 });
    await expect(finalChecks!({ ...grown, items: grown.items.slice(0, 10) })).resolves.toBeUndefined();
  });

  it('AI-15: the locale (default tr) and the live catalogue categories reach the pipeline; en is its own hash', async () => {
    const h = make();
    await h.service.propose('u1', designId, dto());
    expect(h.pipeline.run).toHaveBeenCalledWith(expect.objectContaining({ locale: 'tr', catalogueCategories: ['lambader'] }));
    const en = make();
    await en.service.propose('u1', designId, dto({ locale: 'en' }));
    expect(en.pipeline.run).toHaveBeenCalledWith(expect.objectContaining({ locale: 'en' }));
    const hash = (locale?: 'tr' | 'en') => proposalInputHash({ designId, baseVersion: 3, scene: null, brief: normaliseBrief(dto().brief), priceBand: dto().priceBand!, mode: 'FULL_ROOM', allowMoveManual: false, pinned: [], locale });
    expect(h.entitlements.aiProposalReceipt).toHaveBeenCalledWith('u1', { requestKey: 'key-1', inputHash: hash() });
    expect(en.entitlements.aiProposalReceipt).toHaveBeenCalledWith('u1', { requestKey: 'key-1', inputHash: hash('en') });
    expect(hash('en')).not.toBe(hash());
  });

  it('PLACE_ONLY needs a pinned product or consent to move existing items', async () => {
    const h = make();
    await expect(h.service.propose('u1', designId, dto({ mode: 'PLACE_ONLY' }))).rejects.toMatchObject({ response: { code: 'NOTHING_TO_PLACE' } });
    await expect(h.service.propose('u1', designId, dto({ mode: 'PLACE_ONLY', allowMoveManual: true }))).rejects.toMatchObject({ response: { code: 'NOTHING_TO_PLACE' } });
  });

  it('a baseline with a BLOCK issue is BASELINE_BLOCKED before any lease or provider call', async () => {
    const h = make({ blocks: true });
    await expect(h.service.propose('u1', designId, dto())).rejects.toBeInstanceOf(AiProposalFailedException);
    expect(h.leases.acquire).not.toHaveBeenCalled();
    expect(h.pipeline.run).not.toHaveBeenCalled();
  });

  describe('AI-29 3b: a baseline blocked only by an object that cannot fit', () => {
    const room = { schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [1.5, 0], [1.5, 2], [0, 2]], ceilingHeight: 2.7,
      openings: [{ id: 'entry', type: 'DOOR', wallIndex: 0, offset: 0.2, width: 0.8, height: 2.05, sillHeight: 0, swing: 'INWARD_LEFT' }], capturedObjects: [], raisedAreas: [], ceilingAreas: [] };
    const bed = { id: 'bed', productId: 'p-bed', position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', variantId: null, assetVersion: 1 };
    const withBed = { ...scene, items: [bed] };
    const evaluate = (itemIds: string[]) => async () => ({ validation: { ok: false, issues: [{ severity: 'BLOCK', code: 'ROOM_BOUNDARY', itemIds }], clearances: [] }, cost: {},
      dims: new Map([['p-bed', { productId: 'p-bed', width: 1.72, depth: 2.14, height: 1.05, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], categorySlug: 'yatak' }]]) });
    const move = () => dto({ mode: 'PLACE_ONLY', allowMoveManual: true, scene: withBed as never });

    it('flag on: the proposal runs (the pipeline lists the bed unplaced with its reason)', async () => {
      process.env.AI_SEATING_GROUPS = '1';
      try {
        const h = make({ room, evaluate: evaluate(['bed']) });
        await h.service.propose('u1', designId, move());
        expect(h.pipeline.run).toHaveBeenCalled();
      } finally { delete process.env.AI_SEATING_GROUPS; }
    });
    it('flag off: still BASELINE_BLOCKED; flag on with a block that names another item: still BASELINE_BLOCKED', async () => {
      const off = make({ room, evaluate: evaluate(['bed']) });
      await expect(off.service.propose('u1', designId, move())).rejects.toMatchObject({ reason: 'BASELINE_BLOCKED' });
      process.env.AI_SEATING_GROUPS = '1';
      try {
        const other = make({ room, evaluate: evaluate(['someone-else']) });
        await expect(other.service.propose('u1', designId, move())).rejects.toMatchObject({ reason: 'BASELINE_BLOCKED' });
      } finally { delete process.env.AI_SEATING_GROUPS; }
    });
  });

  it('refuses unusable pinned products before the lease', async () => {
    const h = make({ pinned: [{ id: uuid(9), reject: 'UNSUPPORTED_KIND' }] });
    await expect(h.service.propose('u1', designId, dto({ pinnedProductIds: [uuid(9)] }))).rejects.toMatchObject({ reason: 'PINNED_UNUSABLE' });
    expect(h.leases.acquire).not.toHaveBeenCalled();
  });

  it('the per-user limits are read under the lease, before the pipeline, and refuse with zero calls', async () => {
    const daily = make({ limits: { daily: () => { throw new AiHttpException(429, 'AI_DAILY_LIMIT', 'x'); } } });
    await expect(daily.service.propose('u1', designId, dto())).rejects.toMatchObject({ publicCode: 'AI_DAILY_LIMIT' });
    expect(daily.order.indexOf('lease')).toBeLessThan(daily.order.indexOf('daily'));
    expect(daily.pipeline.run).not.toHaveBeenCalled();
    expect(daily.lease.release).toHaveBeenCalled();
    const monthly = make({ limits: { monthly: () => { throw new AiHttpException(429, 'AI_USER_BUDGET_EXCEEDED', 'x'); } } });
    await expect(monthly.service.propose('u1', designId, dto())).rejects.toMatchObject({ publicCode: 'AI_USER_BUDGET_EXCEEDED' });
    expect(monthly.pipeline.run).not.toHaveBeenCalled();
  });

  it('S2: the entitlement is asserted again under the lease, before the limits and the first provider call', async () => {
    const h = make();
    await h.service.propose('u1', designId, dto());
    const asserts = h.order.flatMap((step, i) => (step === 'assert:ai.propose' ? [i] : []));
    expect(asserts).toHaveLength(2);
    expect(asserts[0]).toBeLessThan(h.order.indexOf('lease'));
    expect(asserts[1]).toBeGreaterThan(h.order.lastIndexOf('lease'));
    expect(asserts[1]).toBeLessThan(h.order.indexOf('daily'));
    expect(asserts[1]).toBeLessThan(h.order.indexOf('run'));
  });

  it('S2: two requests with two keys and credits for ONE room design: the second never reaches the provider', async () => {
    // In-memory fakes: a one-at-a-time lease queue and a credit pool that is only charged when a proposal is stored.
    let allowance = 2;
    const quota = () => new CreditsExhaustedException(2, allowance);
    const h = make();
    h.entitlements.consumeAiProposal.mockImplementation(async (_u: string, c: unknown, snapshot: unknown) => {
      if (allowance < 2) throw quota();
      allowance -= 2;
      return { id: `receipt-${(c as { requestKey: string }).requestKey}`, proposalJson: snapshot };
    });
    h.entitlements.forUser.mockImplementation(async () => ({ placementsPerDesign: { used: 0, limit: 15 }, credits: { total: allowance }, ...FREE }));
    let holder: Promise<void> = Promise.resolve();
    let waiting!: () => void;
    const secondIsWaiting = new Promise<void>((resolve) => { waiting = resolve; });
    let acquisitions = 0;
    h.leases.acquire.mockImplementation((async () => {
      const previous = holder;
      let free!: () => void;
      holder = new Promise<void>((resolve) => { free = resolve; });
      acquisitions += 1;
      if (acquisitions === 2) waiting();
      await previous;
      return { subject: 'user:u1', renew: vi.fn(), release: vi.fn(async () => { free(); }) };
    }) as never);
    let startRun!: () => void;
    const firstIsRunning = new Promise<void>((resolve) => { startRun = resolve; });
    let finishRun!: () => void;
    const mayFinish = new Promise<void>((resolve) => { finishRun = resolve; });
    h.pipeline.run.mockImplementation(async () => { startRun(); await mayFinish; return core(); });

    const a = h.service.propose('u1', designId, dto({ requestKey: 'key-a' }));
    await firstIsRunning; // A holds the lease and is inside the pipeline
    const b = h.service.propose('u1', designId, dto({ requestKey: 'key-b' }));
    await secondIsWaiting; // B passed the pre-lease checks (allowance still 1) and queues for the lease
    finishRun();
    await expect(a).resolves.toMatchObject({ replayed: false, proposalId: 'receipt-key-a', allowance: { remaining: 0 } });
    await expect(b).rejects.toBeInstanceOf(CreditsExhaustedException);
    expect(h.pipeline.run).toHaveBeenCalledTimes(1);
    expect(h.limits.assertDailyOperations).toHaveBeenCalledTimes(1);
    expect(h.entitlements.consumeAiProposal).toHaveBeenCalledTimes(1);
    expect(allowance).toBe(0);
  });

  it('never debits on a failed pipeline and always releases the lease', async () => {
    for (const error of [new AiError('AI_REFUSAL'), new AiProposalFailedException('RETRIES_EXHAUSTED'), new Error('boom')]) {
      const h = make({ run: async () => { throw error; } });
      await expect(h.service.propose('u1', designId, dto())).rejects.toBe(error);
      expect(h.entitlements.consumeAiProposal).not.toHaveBeenCalled();
      expect(h.lease.release).toHaveBeenCalledTimes(1);
    }
    const busy = make();
    busy.leases.acquire.mockRejectedValueOnce(new AiError('AI_BUSY'));
    await expect(busy.service.propose('u1', designId, dto())).rejects.toMatchObject({ code: 'AI_BUSY' });
    expect(busy.pipeline.run).not.toHaveBeenCalled();
  });

  it('AI-12 F4: OFF_TOPIC is a 422 with only the reason; consumeAiProposal is not called and the allowance is unchanged', async () => {
    const h = make({ run: async () => { throw new AiProposalFailedException('OFF_TOPIC'); } });
    const error = await h.service.propose('u1', designId, dto({ brief: '17*23 kaç eder?' })).then(() => null, (e: unknown) => e as AiProposalFailedException);
    expect(error).toBeInstanceOf(AiProposalFailedException);
    expect(error!.getStatus()).toBe(422);
    expect(error!.getResponse()).toMatchObject({ code: 'AI_PROPOSAL_FAILED', details: { reason: 'OFF_TOPIC' } });
    expect(Object.keys((error!.getResponse() as { details: Record<string, unknown> }).details)).toEqual(['reason']);
    expect(h.entitlements.consumeAiProposal).not.toHaveBeenCalled();
    expect(h.receipts).toHaveLength(0);
    expect(h.lease.release).toHaveBeenCalledTimes(1);
    // the user's allowance as read afterwards is what it was before
    expect((await h.entitlements.forUser()).credits.total).toBe(2);
  });

  it('a duplicate that finished while we waited for the lease is served as a replay (re-check under the lease)', async () => {
    const first = make();
    await first.service.propose('u1', designId, dto());
    let calls = 0;
    const h = make({ receipt: () => (++calls === 1 ? null : first.receipts[0]) });
    const out = await h.service.propose('u1', designId, dto());
    expect(out.replayed).toBe(true);
    expect(h.pipeline.run).not.toHaveBeenCalled();
    expect(h.lease.release).toHaveBeenCalled();
  });

  it('client close before the first provider call aborts with AI_ABORTED and zero spend; after it, nothing changes', async () => {
    const closed = new AbortController();
    closed.abort();
    const h = make();
    await expect(h.service.propose('u1', designId, dto(), closed.signal)).rejects.toMatchObject({ code: 'AI_ABORTED' });
    expect(h.leases.acquire).not.toHaveBeenCalled();
    expect(h.pipeline.run).not.toHaveBeenCalled();

    const late = new AbortController();
    const h2 = make({ run: async () => { late.abort(); return core(); } });
    const out = await h2.service.propose('u1', designId, dto(), late.signal);
    expect(out.replayed).toBe(false);
    expect(h2.entitlements.consumeAiProposal).toHaveBeenCalledTimes(1);
  });

  it('refuses a snapshot above 240 KiB (TOO_LARGE) without charging', async () => {
    const big = core();
    big.warnings = Array.from({ length: 3000 }, (_, i) => ({ code: `W${i}`, itemIds: Array.from({ length: 10 }, (_, j) => `item-${i}-${j}-${'x'.repeat(10)}`) }));
    const h = make({ run: async () => big });
    await expect(h.service.propose('u1', designId, dto())).rejects.toMatchObject({ reason: 'TOO_LARGE' });
    expect(h.entitlements.consumeAiProposal).not.toHaveBeenCalled();
  });
});

describe('AiProposeService.accept', () => {
  // S3.1: an S1 receipt is accepted only for a saved design that holds its items as proposed; counts come from the receipt and the saved scene.
  const item = { id: 'i1', productId: uuid(9), variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'AI' } as never;
  const withItem = { ...scene, items: [item] };
  const usage = { replayed: false, calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: '0', durationMs: 0, stages: [] };
  const receipt = { id: 'r1', proposalJson: { ...core(), scene: withItem, aiItemIds: ['i1'], usage } };
  const world = () => make({ designScene: withItem });
  it('writes one AI_ACCEPT event whose id is the receipt id (counts from the receipt and the saved scene); a unique violation is success', async () => {
    const h = world();
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue(receipt);
    await expect(h.service.accept('u1', designId, 'key-1', { savedVersion: 3 })).resolves.toEqual({ ok: true });
    expect(h.prisma.interactionEvent.create.mock.calls[0]![0].data).toMatchObject({ id: 'r1', type: 'AI_ACCEPT', userId: 'u1', productId: null, metadata: { designId, proposalId: 'r1', receiptId: 'r1', mode: 'FULL_ROOM', itemCount: 1, proposedItemCount: 1, totalTry: 50, savedVersion: 3, baseVersion: 3, approvedPartial: false } });
    h.prisma.interactionEvent.create.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'P2002' }));
    await expect(h.service.accept('u1', designId, 'key-1', { savedVersion: 3 })).resolves.toEqual({ ok: true });
    h.prisma.interactionEvent.create.mockRejectedValueOnce(new Error('db down'));
    await expect(h.service.accept('u1', designId, 'key-1', { savedVersion: 3 })).rejects.toThrow('db down');
  });
  it('S3.1 (was S3: stores the applied counts): client counts are IGNORED; the stored counts are the receipt and saved-scene counts', async () => {
    const h = world();
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue(receipt);
    await h.service.accept('u1', designId, 'key-1', { savedVersion: 3, applied: { itemCount: 7, totalTry: 1234.5, suggestionsOffered: 9, suggestionsAccepted: 9 } });
    const meta = h.prisma.interactionEvent.create.mock.calls[0]![0].data.metadata;
    expect(meta).toMatchObject({ itemCount: 1, totalTry: 50 });
    expect(meta).not.toHaveProperty('suggestionsAccepted');
    expect(meta.suggestionsOffered).toBeUndefined();
  });
  it('AI-16 S5: the stored addedTotalTry (finishes priced by area) wins over the band and the slot sum; a client total never does', async () => {
    const h = world();
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue({ ...receipt, proposalJson: { ...receipt.proposalJson, addedTotalTry: 4321.5 } });
    await h.service.accept('u1', designId, 'key-1', { savedVersion: 3, applied: { itemCount: 1, totalTry: 10 } });
    expect(h.prisma.interactionEvent.create.mock.calls[0]![0].data.metadata).toMatchObject({ totalTry: 4321.5 });
  });
  it('S3.1: an item of the receipt that is not in the saved scene as proposed is not counted (partial apply); none at all is ACCEPT_NOT_APPLIED', async () => {
    const two = { ...receipt.proposalJson, scene: { ...withItem, items: [item, { ...(item as object), id: 'i2' } as never] }, aiItemIds: ['i1', 'i2'] };
    const h = world();
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue({ ...receipt, proposalJson: two });
    await h.service.accept('u1', designId, 'key-1', { savedVersion: 3, applied: { itemCount: 2, totalTry: 1 } });
    expect(h.prisma.interactionEvent.create.mock.calls[0]![0].data.metadata).toMatchObject({ itemCount: 1, proposedItemCount: 2 });
    const none = make({ designScene: scene });
    none.prisma.aiProposalReceipt.findUnique.mockResolvedValue(receipt);
    await expect(none.service.accept('u1', designId, 'key-1', { savedVersion: 3 })).rejects.toMatchObject({ response: { code: 'ACCEPT_NOT_APPLIED' } });
    expect(none.prisma.interactionEvent.create).not.toHaveBeenCalled();
  });
  it('S3.1: stale or missing savedVersion is ACCEPT_STALE; a status that was never appliable or an empty proposal is ACCEPT_NOT_ELIGIBLE', async () => {
    const h = world();
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue(receipt);
    await expect(h.service.accept('u1', designId, 'key-1', { savedVersion: 2 })).rejects.toMatchObject({ response: { code: 'ACCEPT_STALE' } });
    await expect(h.service.accept('u1', designId, 'key-1')).rejects.toMatchObject({ response: { code: 'ACCEPT_STALE' } });
    for (const status of ['recovery_needed', 'unsupported', 'infeasible', 'unresolved']) {
      h.prisma.aiProposalReceipt.findUnique.mockResolvedValue({ ...receipt, proposalJson: { ...receipt.proposalJson, intentOutcome: { status, items: [] } } });
      await expect(h.service.accept('u1', designId, 'key-1', { savedVersion: 3 })).rejects.toMatchObject({ response: { code: 'ACCEPT_NOT_ELIGIBLE' } });
    }
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue({ ...receipt, proposalJson: { ...receipt.proposalJson, aiItemIds: [] } });
    await expect(h.service.accept('u1', designId, 'key-1', { savedVersion: 3 })).rejects.toMatchObject({ response: { code: 'ACCEPT_NOT_ELIGIBLE' } });
    expect(h.prisma.interactionEvent.create).not.toHaveBeenCalled();
  });
  it('S3.1: a partial S1 receipt needs approvedPartial; an existing event answers ok before every check (replay after the version moved)', async () => {
    const h = world();
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue({ ...receipt, proposalJson: { ...receipt.proposalJson, intentOutcome: { status: 'partial', items: [] } } });
    await expect(h.service.accept('u1', designId, 'key-1', { savedVersion: 3 })).rejects.toMatchObject({ response: { code: 'ACCEPT_NOT_APPROVED' } });
    await expect(h.service.accept('u1', designId, 'key-1', { savedVersion: 3, approvedPartial: true })).resolves.toEqual({ ok: true });
    h.prisma.interactionEvent.findUnique.mockResolvedValueOnce({ id: 'r1' } as never);
    await expect(h.service.accept('u1', designId, 'key-1', { savedVersion: 99 })).resolves.toEqual({ ok: true });
    expect(h.prisma.interactionEvent.create).toHaveBeenCalledTimes(1);
  });
  it('is 404 for another design, an unknown key, or someone else\'s design', async () => {
    const h = world();
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue(receipt);
    await expect(h.service.accept('u1', uuid(77), 'key-1')).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue(null);
    await expect(h.service.accept('u1', designId, 'nope')).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    expect(h.prisma.interactionEvent.create).not.toHaveBeenCalled();
  });
});

describe('AiProposeService.propose with a coordinated plan (S2.3)', () => {
  const planItems = [
    { id: 'table-1', product: 'table', x: 2.0, z: 2.5 }, { id: 'chair-1', product: 'chair', x: 4.4, z: 3.8 },
    { id: 'chair-2', product: 'chair', x: 4.4, z: 1.4 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.5 },
  ];
  const planScene = sceneOf({ items: planItems });
  const west = (distanceM: number) => ({ kind: 'displacement' as const, direction: 'west' as const, frame: 'world' as const, distanceM });
  const attemptId = uuid(80);
  const assistantMessageId = uuid(81);
  const parentAttemptId = uuid(82);
  const candidateOf = (over: Partial<PlanProposal> = {}): PlanProposal & { source: typeof CONV_SOURCE } => ({
    designId, designVersion: PLAN_VERSION, userRequest: 'Move one armchair 50 cm west and the other 50 cm west.',
    actions: [{ id: 'a1', targetId: 'chair-1', mode: 'move', destination: [west(0.5)] }, { id: 'a2', targetId: 'chair-2', mode: 'move', destination: [west(0.5)] }], ...over,
    source: { ...CONV_SOURCE },
  });
  const issued = (over: Partial<PlanProposal> = {}, corrected = false, assessed = false) => {
    const proposal = candidateOf(over);
    const parent = corrected ? { attemptId: parentAttemptId, proposal: candidateOf() } : undefined;
    const content = [{ type: 'text', text: 'Plan ready.' }, storePlanCard({ attemptId, proposal }, undefined, parent, assessed)];
    const plan = issuedPlanCardOf(content, assistantMessageId)!.planProposal;
    const rows: CardChatRow[] = [
      chatRow(proposal.userRequest, { userId: 'u1' }),
      { ...chatRow('', { id: assistantMessageId, role: 'assistant', userId: 'u1' }), content },
      ...(corrected ? [{ ...chatRow('', { id: parentAttemptId, role: 'assistant', userId: 'u1' }), content: [{ type: 'tool_use', name: 'propose_rearrange', id: 'first' }] }] : []),
    ];
    return { plan, rows };
  };
  const planOf = (over: Partial<PlanProposal> = {}) => issued(over).plan;
  const planDto = (over: Partial<DesignProposeDto> = {}): DesignProposeDto => ({ requestKey: 'plan-1', baseVersion: PLAN_VERSION, brief: 'plan', mode: 'PLACE_ONLY', allowMoveManual: true, plan: planOf(), ...over });
  const makePlan = (extra: { evaluate?: () => unknown; ownedError?: Error; chat?: CardChatRow[]; designVersion?: number } = {}) => make({
    chat: extra.chat ?? issued().rows,
    design: { version: extra.designVersion ?? PLAN_VERSION }, designScene: planScene, designRoomId: SCENE_ROOM_ID, room: roomDocumentOf(RA),
    evaluate: extra.evaluate ?? (async () => ({ validation: { ok: true, issues: [], clearances: [] }, cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, dims: productDimsOf() })),
    ...(extra.ownedError ? { ownedError: extra.ownedError } : {}),
  });
  const withFlag = async (value: string | undefined, fn: () => Promise<void>) => {
    const before = process.env.AI_ACTION_PLAN_EXECUTOR;
    if (value === undefined) delete process.env.AI_ACTION_PLAN_EXECUTOR; else process.env.AI_ACTION_PLAN_EXECUTOR = value;
    try { await fn(); } finally { if (before === undefined) delete process.env.AI_ACTION_PLAN_EXECUTOR; else process.env.AI_ACTION_PLAN_EXECUTOR = before; }
  };

  it('flag off: 400 PLAN_EXECUTOR_DISABLED, no legacy fallback, nothing consumed', async () => {
    await withFlag('off', async () => { // the kill switch (unset now means ON)
      const h = makePlan();
      await expect(h.service.propose('u1', designId, planDto())).rejects.toMatchObject({ response: { code: 'PLAN_EXECUTOR_DISABLED' } });
      expect(h.pipeline.run).not.toHaveBeenCalled();
      expect(h.entitlements.consumeAiProposal).not.toHaveBeenCalled();
    });
  });

  it('cross-user design: the existing ownership error, before anything else', async () => {
    await withFlag('on', async () => {
      const h = makePlan({ ownedError: new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' }) });
      await expect(h.service.propose('u2', designId, planDto())).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
      expect(h.entitlements.consumeAiProposal).not.toHaveBeenCalled();
    });
  });

  it('on: a two-action plan is satisfied and returned with a PlanReport; no pipeline / provider call; receipt consumed once', async () => {
    await withFlag('on', async () => {
      const h = makePlan();
      const out = await h.service.propose('u1', designId, planDto());
      expect(h.pipeline.run).not.toHaveBeenCalled();
      expect(h.entitlements.consumeAiProposal).toHaveBeenCalledTimes(1);
      expect(out.plan).toMatchObject({ outcome: 'satisfied', applicable: true, requiresApproval: false, baseVersion: PLAN_VERSION });
      expect(out.plan!.actions.map((a) => a.status)).toEqual(['satisfied', 'satisfied']);
      expect(out.intentOutcome?.status).toBe('satisfied');
      expect(out.scene.items.find((i) => i.id === 'chair-1')!.position.x).toBeCloseTo(3.9, 1);
      expect(out.scene).not.toEqual(planScene);
    });
  });

  it('the input hash covers the plan: the same key with a different plan is a different request (no replay of the first)', async () => {
    await withFlag('on', async () => {
      const first = makePlan();
      await first.service.propose('u1', designId, planDto());
      const hashOf = (h: typeof first) => (h.entitlements.aiProposalReceipt.mock.calls[0]![1] as { inputHash: string }).inputHash;
      const please = 'Move one armchair 50 cm west and the other 50 cm west please.';
      const other = issued({ userRequest: please });
      const second = makePlan({ chat: other.rows });
      await second.service.propose('u1', designId, planDto({ plan: other.plan }));
      expect(hashOf(first)).not.toEqual(hashOf(second));
    });
  });

  it('rejects any change to the issued plan before evaluation or allowance consumption', async () => {
    await withFlag('on', async () => {
      const { plan, rows } = issued({ unsupported: ['in the corner'], deferred: ['paint the wall'], keepItemIds: ['lamp-1'] });
      const h = makePlan({ chat: rows });
      const mutations: PlanProposal[] = [
        { ...plan, designId: uuid(90) },
        { ...plan, designVersion: PLAN_VERSION + 1 },
        { ...plan, unsupported: undefined },
        { ...plan, deferred: undefined },
        { ...plan, keepItemIds: ['table-1'] },
        { ...plan, actions: [...plan.actions].reverse() },
        { ...plan, actions: plan.actions.map((action) => ({ ...action, targetId: 'lamp-1', destination: [west(0.2)], jointWith: ['a2'] })) },
        { ...plan, source: { ...plan.source, attemptId: uuid(91) } },
        { ...plan, source: { ...plan.source, parentAttemptId: uuid(92) } },
      ];
      for (const tampered of mutations) {
        await expect(h.service.propose('u1', designId, planDto({ plan: tampered }))).rejects.toMatchObject({ response: { code: 'PLAN_CARD_MISMATCH' } });
      }
      expect(h.designs.evaluate).not.toHaveBeenCalled();
      expect(h.pipeline.run).not.toHaveBeenCalled();
      expect(h.entitlements.consumeAiProposal).not.toHaveBeenCalled();
    });
  });

  it('fails closed for an unissued card, an inaccessible assistant message, or another turn with identical text', async () => {
    await withFlag('on', async () => {
      const { plan, rows } = issued();
      await expect(makePlan().service.propose('u1', designId, planDto({ plan: { ...plan, source: CONV_SOURCE } }))).rejects.toMatchObject({ response: { code: 'PLAN_CARD_UNBOUND' } });
      for (const rowsOfCase of [[rows[0]!], [rows[0]!, { ...rows[1]!, truncated: true }], [rows[0]!, { ...rows[1]!, userId: 'u2' }]]) {
        await expect(makePlan({ chat: rowsOfCase }).service.propose('u1', designId, planDto({ plan }))).rejects.toMatchObject({ response: { code: 'PLAN_CARD_UNBOUND' } });
      }
      const next = chatRow(plan.userRequest, { id: uuid(91), userId: 'u1' });
      const fromNext = { ...plan, source: { ...plan.source, messageId: next.id } };
      await expect(makePlan({ chat: [...rows, next] }).service.propose('u1', designId, planDto({ plan: fromNext }))).rejects.toMatchObject({ response: { code: 'PLAN_CARD_MISMATCH' } });
    });
  });

  it('binds a corrected card to its persisted rejected planning round', async () => {
    await withFlag('on', async () => {
      const { plan, rows } = issued({}, true);
      expect(plan.source.parentAttemptId).toBe(parentAttemptId);
      // AI_TOOL_RECOVERY is ON by default now: a corrected card is approval-gated; with the kill switch (off) it is not
      const gated = await makePlan({ chat: rows }).service.propose('u1', designId, planDto({ plan }));
      expect(gated.plan).toMatchObject({ applicable: false, requiresApproval: true });
      const was = process.env.AI_TOOL_RECOVERY;
      process.env.AI_TOOL_RECOVERY = 'off';
      try { await expect(makePlan({ chat: rows }).service.propose('u1', designId, planDto({ plan }))).resolves.toMatchObject({ plan: { applicable: true } }); }
      finally { if (was === undefined) delete process.env.AI_TOOL_RECOVERY; else process.env.AI_TOOL_RECOVERY = was; }
      await expect(makePlan({ chat: rows.slice(0, 2) }).service.propose('u1', designId, planDto({ plan }))).rejects.toMatchObject({ response: { code: 'PLAN_CARD_UNBOUND' } });
    });
  });

  it('a model-assessed correction retains deferred work and still requires explicit approval', async () => {
    await withFlag('on', async () => {
      const { plan, rows } = issued({ deferred: ['paint the wall blue'] }, true, true);
      const outcome = await makePlan({ chat: rows }).service.propose('u1', designId, planDto({ plan }));
      expect(outcome.plan).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true,
        residual: [{ text: 'paint the wall blue', status: 'deferred' }] });
      const actions = outcome.plan?.actions ?? [];
      expect(actions.length).toBe(2);
      for (const action of actions) expect(action.attribution).toEqual({ direction: 'model_attributed', quantity: 'model_attributed' });
    });
  });

  it('replays an exact receipt after the stored chat has been deleted', async () => {
    await withFlag('on', async () => {
      const { plan, rows } = issued();
      const h = makePlan({ chat: rows });
      const body = planDto({ plan });
      const first = await h.service.propose('u1', designId, body);
      rows.splice(0);
      h.prisma.aiChatMessage.findFirst.mockClear();
      await expect(h.service.propose('u1', designId, body)).resolves.toMatchObject({ replayed: true, proposalId: first.proposalId });
      expect(h.prisma.aiChatMessage.findFirst).not.toHaveBeenCalled();
      expect(h.entitlements.consumeAiProposal).toHaveBeenCalledTimes(1);
    });
  });

  it('shadow: executes and is observed but returns the SAVED scene with a PLAN_SHADOW refusal that cannot be applied', async () => {
    await withFlag('shadow', async () => {
      const h = makePlan();
      const out = await h.service.propose('u1', designId, planDto());
      expect(out.scene).toEqual(planScene);
      expect(out.plan).toMatchObject({ applicable: false, refusal: { code: 'PLAN_SHADOW' } });
      expect(out.intentOutcome?.status).toBe('recovery_needed');
      expect(h.pipeline.run).not.toHaveBeenCalled();
    });
  });

  it('shadow: nothing applicable, so nothing is charged (no room_design charge, no receipt); a repeat stays uncharged and identical', async () => {
    await withFlag('shadow', async () => {
      const h = makePlan();
      const first = await h.service.propose('u1', designId, planDto());
      const again = await h.service.propose('u1', designId, planDto());
      expect(h.entitlements.consumeAiProposal).not.toHaveBeenCalled();
      expect(first).toMatchObject({ replayed: false, plan: { applicable: false, refusal: { code: 'PLAN_SHADOW' } } });
      expect({ ...again, proposalId: undefined, usage: undefined }).toEqual({ ...first, proposalId: undefined, usage: undefined });
      // The replay guard is still consulted first: a receipt stored while the executor was 'on' replays as before.
      expect(h.entitlements.aiProposalReceipt).toHaveBeenCalled();
    });
  });

  it('on: the plan is still charged once as room_design at the request\'s AI mode (S6 §4.4 unchanged); a repeat replays without a second charge', async () => {
    await withFlag('on', async () => {
      const h = makePlan();
      const first = await h.service.propose('u1', designId, planDto());
      expect(h.entitlements.consumeAiProposal).toHaveBeenCalledTimes(1);
      expect(h.entitlements.consumeAiProposal.mock.calls[0]![3]).toEqual({ job: 'room_design', mode: 'auto' });
      await expect(h.service.propose('u1', designId, planDto())).resolves.toMatchObject({ replayed: true, proposalId: first.proposalId });
      expect(h.entitlements.consumeAiProposal).toHaveBeenCalledTimes(1);
    });
  });

  it('stale version: existing 409 VERSION_CONFLICT; a proposal version that differs: 409 PLAN_STALE; wrong designId: 400', async () => {
    await withFlag('on', async () => {
      await expect(makePlan().service.propose('u1', designId, planDto({ baseVersion: PLAN_VERSION - 1 }))).rejects.toMatchObject({ response: { code: 'VERSION_CONFLICT' } });
      await expect(makePlan({ designVersion: PLAN_VERSION + 1 }).service.propose('u1', designId, planDto({ baseVersion: PLAN_VERSION + 1 }))).rejects.toMatchObject({ response: { code: 'PLAN_STALE' } });
      const other = issued({ designId: uuid(99) });
      await expect(makePlan({ chat: other.rows }).service.propose('u1', designId, planDto({ plan: other.plan }))).rejects.toMatchObject({ response: { code: 'PLAN_DESIGN_MISMATCH' } });
    });
  });

  it('an editor scene that differs from the saved scene is 409 SCENE_STALE; the same scene passes', async () => {
    await withFlag('on', async () => {
      const edited = { ...planScene, items: planScene.items.map((i) => (i.id === 'lamp-1' ? { ...i, position: { ...i.position, x: 5.0 } } : i)) };
      await expect(makePlan().service.propose('u1', designId, planDto({ scene: edited as never }))).rejects.toMatchObject({ response: { code: 'SCENE_STALE' } });
      await expect(makePlan().service.propose('u1', designId, planDto({ scene: planScene as never }))).resolves.toMatchObject({ plan: { applicable: true } });
    });
  });

  it('forged server-owned fields and mixed legacy fields are rejected (400), never ignored', async () => {
    await withFlag('on', async () => {
      const forged = { ...planOf(), validation: { ok: true }, binding: { digest: 'x' } } as unknown as PlanProposal;
      await expect(makePlan().service.propose('u1', designId, planDto({ plan: forged }))).rejects.toMatchObject({ response: { details: { rule: 'PLAN_FIELD_FORBIDDEN' } } });
      await expect(makePlan().service.propose('u1', designId, planDto({ moveItemIds: ['chair-1'] }))).rejects.toMatchObject({ response: { details: { rule: 'PLAN_EXCLUSIVE' } } });
      await expect(makePlan().service.propose('u1', designId, planDto({ mode: 'FULL_ROOM' }))).rejects.toMatchObject({ response: { details: { rule: 'PLAN_NEEDS_MOVE_CONSENT' } } });
    });
  });

  it('unsupported text (S3.1, was: a whole-plan unsupported refusal): the executable actions run, the outcome is partial and needs approval, the text is residual and never satisfied', async () => {
    await withFlag('on', async () => {
      const card = issued({ unsupported: ['in the corner'] });
      const out = await makePlan({ chat: card.rows }).service.propose('u1', designId, planDto({ plan: card.plan }));
      expect(out.plan).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true, residual: [{ text: 'in the corner', status: 'unsupported' }] });
      expect(out.intentOutcome?.status).toBe('partial');
    });
  });

  it('a partial plan: scene returned, intent status partial, requires approval', async () => {
    await withFlag('on', async () => {
      const partialText = 'Move one armchair 50 cm west and put the other 12 m from the coffee table.';
      const partial = issued({
        userRequest: partialText,
        actions: [{ id: 'a1', targetId: 'chair-1', mode: 'move', destination: [west(0.5)] }, { id: 'a2', targetId: 'chair-2', mode: 'achieve', destination: [{ kind: 'distance', referenceId: 'table-1', distanceM: 12 }] }],
      });
      const out = await makePlan({ chat: partial.rows }).service.propose('u1', designId, planDto({ plan: partial.plan }));
      expect(out.intentOutcome?.status).toBe('partial');
      expect(out.plan).toMatchObject({ outcome: 'partial', applicable: false, requiresApproval: true });
      expect(out.plan!.actions.map((a) => a.status)).toEqual(['satisfied', 'unmet']);
    });
  });

  it('post-checks: a materialised scene with a BLOCK issue is refused as unsafe with the SAVED scene', async () => {
    await withFlag('on', async () => {
      let call = 0;
      const h = makePlan({ evaluate: async () => ({ validation: { ok: call++ === 0, issues: call === 1 ? [] : [{ severity: 'BLOCK', code: 'ITEM_OVERLAP', itemIds: ['chair-1'] }], clearances: [] }, cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, dims: productDimsOf() }) });
      const out = await h.service.propose('u1', designId, planDto());
      expect(out.scene).toEqual(planScene);
      expect(out.plan).toMatchObject({ outcome: 'unsafe', applicable: false, refusal: { code: 'POST_SAVE_GATE' } });
      expect(out.intentOutcome?.status).toBe('recovery_needed');
    });
  });
});

describe('normaliseBrief', () => {
  it('collapses whitespace, strips format characters and caps at 2000 characters', () => {
    expect(normaliseBrief('  a ​ b\n\tc  ')).toBe('a b c');
    expect(normaliseBrief('x'.repeat(5000))).toHaveLength(2000);
    expect(normaliseBrief('x'.repeat(2000))).toHaveLength(2000);
  });
});

describe('chat rearrangement at the placement quota', () => {
  const filled = { ...scene, items: [{ id: 'existing-item', productId: uuid(9), variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' as const, origin: 'MANUAL' as const }] };
  function atQuota() {
    return make({ placementLimit: 1 });
  }
  it('allows zero-pin consented rearrangement when the existing design exactly fills the quota', async () => {
    const h = atQuota();
    await h.service.propose('u1', designId, dto({ mode: 'PLACE_ONLY', allowMoveManual: true, scene: filled }));
    expect(h.entitlements.placementHeadroom).toHaveBeenCalledWith('u1', designId);
    expect(h.pipeline.run).toHaveBeenCalledOnce();
    expect(h.pipeline.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'PLACE_ONLY', allowMoveManual: true, pinned: [] }));
  });
  it('still refuses a new pinned product beyond the placement quota before any model work', async () => {
    const h = atQuota();
    await expect(h.service.propose('u1', designId, dto({ mode: 'PLACE_ONLY', allowMoveManual: true, scene: filled, pinnedProductIds: [uuid(9)] }))).rejects.toBeInstanceOf(QuotaExceededException);
    expect(h.pipeline.run).not.toHaveBeenCalled();
  });
});

describe('AI-24 request-memory photos and receipt-only recovery', () => {
  const photo = async () => ({ mediaType: 'image/png' as const, data: (await sharp({ create: { width: 12, height: 10, channels: 3, background: 'red' } }).png().toBuffer()).toString('base64') });

  it('passes only re-encoded photos to the pipeline, hashes only their digests and stores a photo-free receipt once', async () => {
    const image = await photo();
    const prepared = await prepareBriefImages([image], true, 'FULL_ROOM');
    const h = make();
    const out = await h.service.propose('u1', designId, dto({ images: [image], imageConsent: true }));
    expect(h.pipeline.run.mock.calls[0]![0].images).toEqual(prepared.images);
    const identity = h.entitlements.aiProposalReceipt.mock.calls[0]![1] as unknown;
    const charged = h.entitlements.consumeAiProposal.mock.calls[0]![1];
    const expectedHash = proposalInputHash({ designId, baseVersion: 3, scene: null, brief: 'Sakin bir salon', priceBand: { min: 0, max: 100 }, mode: 'FULL_ROOM', allowMoveManual: false, pinned: [], locale: 'tr', imageDigests: prepared.digests });
    expect(charged).toEqual({ requestKey: 'key-1', inputHash: expectedHash });
    expect(identity).toEqual(charged);
    const persisted = JSON.stringify(h.receipts);
    for (const bytes of [image.data, prepared.images[0]!.source.data]) {
      expect(persisted).not.toContain(bytes);
      expect(JSON.stringify(out)).not.toContain(bytes);
      expect(JSON.stringify(h.usage.operationUsage.mock.calls)).not.toContain(bytes);
    }
    expect(persisted).not.toContain('imageDigests');
    expect(h.entitlements.consumeAiProposal).toHaveBeenCalledTimes(1);
    expect(h.limits.assertDailyOperations).toHaveBeenCalledTimes(1);
    expect(h.limits.assertUserMonthlyBudget).toHaveBeenCalledWith('u1', 30_000, 500_000n);
  });

  it('rejects an accidental photo-bearing pipeline output before writing the receipt', async () => {
    const image = await photo();
    const h = make({ run: async () => ({ ...core(), images: [image] }) as ProposalCore });
    await expect(h.service.propose('u1', designId, dto({ images: [image], imageConsent: true }))).rejects.toMatchObject({ reason: 'SAVE_RULES' });
    expect(h.entitlements.consumeAiProposal).not.toHaveBeenCalled();
  });

  it('reads an owned stored receipt without a POST body, generation, lease, limit check or debit', async () => {
    const h = make();
    await h.service.propose('u1', designId, dto());
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue(h.receipts[0]);
    h.pipeline.run.mockClear(); h.leases.acquire.mockClear(); h.entitlements.consumeAiProposal.mockClear();
    h.limits.assertDailyOperations.mockClear(); h.limits.assertUserMonthlyBudget.mockClear();
    const out = await h.service.proposalReceipt('u1', designId, 'key-1');
    expect(out).toMatchObject({ replayed: true, designId, usage: { replayed: true } });
    expect(h.prisma.aiProposalReceipt.findUnique).toHaveBeenCalledWith({ where: { userId_requestKey: { userId: 'u1', requestKey: 'key-1' } }, select: { id: true, proposalJson: true } });
    expect(h.pipeline.run).not.toHaveBeenCalled(); expect(h.leases.acquire).not.toHaveBeenCalled();
    expect(h.entitlements.consumeAiProposal).not.toHaveBeenCalled(); expect(h.limits.assertDailyOperations).not.toHaveBeenCalled();
    expect(h.limits.assertUserMonthlyBudget).not.toHaveBeenCalled();
  });

  it('never starts a replacement when the receipt is not ready, and refuses another design or unowned design', async () => {
    const h = make();
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue(null);
    await expect(h.service.proposalReceipt('u1', designId, 'key-1')).rejects.toMatchObject({ code: 'AI_BUSY' });
    expect(h.pipeline.run).not.toHaveBeenCalled(); expect(h.leases.acquire).not.toHaveBeenCalled();
    await h.service.propose('u1', designId, dto());
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue(h.receipts[0]);
    await expect(h.service.proposalReceipt('u1', uuid(999), 'key-1')).rejects.toMatchObject({ status: 404 });
    h.designs.owned.mockRejectedValueOnce(new Error('not owned'));
    h.prisma.aiProposalReceipt.findUnique.mockClear();
    await expect(h.service.proposalReceipt('other', designId, 'key-1')).rejects.toThrow('not owned');
    expect(h.prisma.aiProposalReceipt.findUnique).not.toHaveBeenCalled();
  });
});
