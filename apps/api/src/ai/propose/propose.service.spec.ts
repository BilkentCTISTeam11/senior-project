import sharp from 'sharp';
import { prepareBriefImages } from './brief-images';
import type { PipelineInput } from './pipeline';
import { emptyScene } from '@keyif/scene-schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuotaExceededException } from '../../entitlements/entitlements.service';
import { AiHttpException } from '../ai-http';
import { AiError } from '../ai.errors';
import { uuid, World } from './__fixtures__/world';
import { AiProposalFailedException } from './propose.errors';
import type { ProposeDto } from './propose.dto';
import { AiProposeService, normaliseBrief } from './propose.service';
import type { ProposalCore } from './propose.types';
import { proposalInputHash } from './input-hash';
import { NotFoundException } from '@nestjs/common';
import { BASE_VERSION as PLAN_VERSION, RA, SCENE_ROOM_ID, productDimsOf, roomDocumentOf, sceneOf } from '../../../test/placement-bench/renoda-bench/plan-cases';
import type { PlanProposal } from './plan-proposal';

const world = new World();
const roomId = uuid(1);
const designId = uuid(2);
const scene = emptyScene(roomId);

const core = (): ProposalCore => ({
  designId, baseVersion: 3, mode: 'FULL_ROOM', summary: { roomType: 'LIVING', style: ['modern'], title: 'Salon' }, scene, aiItemIds: [],
  cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] },
  band: { min: 0, max: 100, proposalTotal: 50, withinMax: true, belowMin: false, downgrades: [] }, slots: [], unplaced: [], warnings: [], unlitFixtureItemIds: [],
});

const dto = (over: Partial<ProposeDto> = {}): ProposeDto => ({
  requestKey: 'key-1', baseVersion: 3, brief: '  Sakin   bir salon ', priceBand: { min: 0, max: 100 }, mode: 'FULL_ROOM', ...over,
});

type PlanLimits = { aiDailyAttempts: number; aiMonthlyCostCapCents: number };
const FREE: PlanLimits = { aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 };
const PREMIUM: PlanLimits = { aiDailyAttempts: 30, aiMonthlyCostCapCents: 200 };

function make(opts: { placementLimit?: number | null; plan?: PlanLimits; planInLease?: PlanLimits; receipt?: () => unknown; run?: () => Promise<ProposalCore>; limits?: { daily?: () => void; monthly?: () => void }; design?: { version: number }; blocks?: boolean; pinned?: unknown[]; room?: unknown; evaluate?: () => unknown; homeCtx?: unknown; designScene?: typeof scene; designRoomId?: string; ownedError?: Error } = {}) {
  const order: string[] = [];
  const design = { id: designId, roomId: opts.designRoomId ?? roomId, version: opts.design?.version ?? 3, scene: opts.designScene ?? scene };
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
    // The in-lease check on the in-lease forUser result (mirrors the real one).
    assertAiPropose: vi.fn((ent: { aiAllowanceRemaining: number }) => {
      order.push('assert:ai.propose');
      if (ent.aiAllowanceRemaining <= 0) throw new QuotaExceededException('ai.propose', { used: 0, limit: 0 });
    }),
    // The plan may change between the pre-lease read and the lease (m16): `planInLease` is what forUser answers once the lease is held.
    forUser: vi.fn(async () => ({ placementsPerDesign: { used: 0, limit: opts.placementLimit === undefined ? 15 : opts.placementLimit }, aiAllowanceRemaining: 2, ...(order.includes('lease') ? (opts.planInLease ?? opts.plan ?? FREE) : (opts.plan ?? FREE)) })),
    consumeAiProposal: vi.fn(async (_u: string, _c: unknown, snapshot: unknown) => { order.push('consume'); const r = { id: 'receipt-1', proposalJson: snapshot }; receipts.push(r); return r; }),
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
  const prisma = { aiProposalReceipt: { findUnique: vi.fn() }, interactionEvent: { create: vi.fn() } };
  const homes = { contextForRoom: vi.fn(async (_roomId: string) => opts.homeCtx ?? null) };
  const service = new AiProposeService(
    designs as never, entitlements as never, candidates as never, leases as never, usage as never, limits as never,
    { styles: async () => ['modern'], categories: async () => ['lambader'] } as never, pipeline as never, prisma as never,
    { get: () => false } as never, homes as never,
  );
  return { service, order, homes, designs, entitlements, leases, lease, limits, pipeline, prisma, usage, receipts };
}

describe('AiProposeService.propose', () => {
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
    const move = (over: Partial<ProposeDto> = {}) => dto({ mode: 'PLACE_ONLY', allowMoveManual: true, scene: withItems, ...over });
    const beforeFlag = process.env.AI_TARGETED_MOVE;
    beforeEach(() => { process.env.AI_TARGETED_MOVE = '1'; });
    afterEach(() => { if (beforeFlag === undefined) delete process.env.AI_TARGETED_MOVE; else process.env.AI_TARGETED_MOVE = beforeFlag; });
    it('AI-30 Y2: with AI_TARGETED_MOVE off (AI_SEATING_GROUPS on or off) a request that names items is refused before any spend; on, it runs with seating off', async () => {
      const seatingBefore = process.env.AI_SEATING_GROUPS;
      try {
        delete process.env.AI_TARGETED_MOVE;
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
      const rule = (over: Partial<ProposeDto>) => expect(h.service.propose('u1', designId, move(over)));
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
      const rule = (over: Partial<ProposeDto>) => expect(h.service.propose('u1', designId, move(over)));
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

  it('S2: two requests with two keys and ONE allowance unit: the second never reaches the provider', async () => {
    // In-memory fakes: a one-at-a-time lease queue and an allowance that is only debited when a proposal is stored.
    let allowance = 1;
    const quota = () => new QuotaExceededException('ai.propose', { used: 0, limit: 0 });
    const h = make();
    h.entitlements.assertUser.mockImplementation(async (_u: string, action: string) => { if (action === 'ai.propose' && allowance <= 0) throw quota(); });
    h.entitlements.consumeAiProposal.mockImplementation(async (_u: string, c: unknown, snapshot: unknown) => {
      if (allowance <= 0) throw quota();
      allowance -= 1;
      return { id: `receipt-${(c as { requestKey: string }).requestKey}`, proposalJson: snapshot };
    });
    h.entitlements.forUser.mockImplementation(async () => ({ placementsPerDesign: { used: 0, limit: 15 }, aiAllowanceRemaining: allowance, ...FREE }));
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
    await expect(b).rejects.toBeInstanceOf(QuotaExceededException);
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
    expect((await h.entitlements.forUser()).aiAllowanceRemaining).toBe(2);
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
  const receipt = { id: 'r1', proposalJson: { ...core(), usage: { replayed: false, calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: '0', durationMs: 0, stages: [] } } };
  it('writes one AI_ACCEPT event whose id is the receipt id; a unique violation is success', async () => {
    const h = make();
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue(receipt);
    await expect(h.service.accept('u1', designId, 'key-1')).resolves.toEqual({ ok: true });
    expect(h.prisma.interactionEvent.create.mock.calls[0]![0].data).toMatchObject({ id: 'r1', type: 'AI_ACCEPT', userId: 'u1', productId: null, metadata: { designId, proposalId: 'r1', mode: 'FULL_ROOM', itemCount: 0, totalTry: 50 } });
    h.prisma.interactionEvent.create.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'P2002' }));
    await expect(h.service.accept('u1', designId, 'key-1')).resolves.toEqual({ ok: true });
    h.prisma.interactionEvent.create.mockRejectedValueOnce(new Error('db down'));
    await expect(h.service.accept('u1', designId, 'key-1')).rejects.toThrow('db down');
  });
  it('S3: stores the applied counts in the event metadata; without applied the proposal-level counts stay', async () => {
    const h = make();
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue(receipt);
    await h.service.accept('u1', designId, 'key-1', { itemCount: 7, totalTry: 1234.5 });
    expect(h.prisma.interactionEvent.create.mock.calls[0]![0].data.metadata).toEqual({ designId, proposalId: 'r1', mode: 'FULL_ROOM', itemCount: 7, totalTry: 1234.5 });
    await h.service.accept('u1', designId, 'key-1', { itemCount: 0, totalTry: 0 });
    expect(h.prisma.interactionEvent.create.mock.calls[1]![0].data.metadata).toMatchObject({ itemCount: 0, totalTry: 0 });
    await h.service.accept('u1', designId, 'key-1');
    expect(h.prisma.interactionEvent.create.mock.calls[2]![0].data.metadata).toEqual({ designId, proposalId: 'r1', mode: 'FULL_ROOM', itemCount: 0, totalTry: 50 });
  });
  it('AI-16 S5: without applied, the stored addedTotalTry (finishes priced by area) wins over the band and the slot sum', async () => {
    const h = make();
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue({ ...receipt, proposalJson: { ...receipt.proposalJson, addedTotalTry: 4321.5 } });
    await h.service.accept('u1', designId, 'key-1');
    expect(h.prisma.interactionEvent.create.mock.calls[0]![0].data.metadata).toMatchObject({ totalTry: 4321.5 });
    await h.service.accept('u1', designId, 'key-1', { itemCount: 1, totalTry: 10 });
    expect(h.prisma.interactionEvent.create.mock.calls[1]![0].data.metadata).toMatchObject({ totalTry: 10 });
  });
  it('S3: a repeat accept with applied is still one event (the receipt id is the key; a unique violation is success)', async () => {
    const h = make();
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue(receipt);
    await h.service.accept('u1', designId, 'key-1', { itemCount: 3, totalTry: 10 });
    h.prisma.interactionEvent.create.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'P2002' }));
    await expect(h.service.accept('u1', designId, 'key-1', { itemCount: 9, totalTry: 99 })).resolves.toEqual({ ok: true });
    expect(h.prisma.interactionEvent.create.mock.calls.every((c) => c[0].data.id === 'r1')).toBe(true);
  });
  it('is 404 for another design, an unknown key, or someone else\'s design', async () => {
    const h = make();
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue(receipt);
    await expect(h.service.accept('u1', uuid(77), 'key-1')).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    h.prisma.aiProposalReceipt.findUnique.mockResolvedValue(null);
    await expect(h.service.accept('u1', designId, 'nope')).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    expect(h.prisma.interactionEvent.create).not.toHaveBeenCalled();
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
    const h = make({ placementLimit: 1 });
    h.entitlements.assertUser.mockImplementation(async (_user: string, action: string, total?: number) => {
      if (action === 'design.place' && (total ?? 0) > 1) throw new QuotaExceededException('design.place', { used: total ?? 0, limit: 1 });
    });
    return h;
  }
  it('allows zero-pin consented rearrangement when the existing design exactly fills the quota', async () => {
    const h = atQuota();
    await h.service.propose('u1', designId, dto({ mode: 'PLACE_ONLY', allowMoveManual: true, scene: filled }));
    expect(h.entitlements.assertUser).toHaveBeenCalledWith('u1', 'design.place', 1);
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

describe('AI-31: the room context', () => {
  const before = process.env.AI_DESIGN_RULES;
  afterEach(() => { if (before === undefined) delete process.env.AI_DESIGN_RULES; else process.env.AI_DESIGN_RULES = before; });
  const homeCtx = { roomType: 'DINING', spaceId: 's1', connections: [{ kind: 'DOOR', ourOpeningId: 'door', otherRoomType: 'KITCHEN', outside: false, stale: false }] };

  it('AI_DESIGN_RULES off (or unset): contextForRoom is never called and the pipeline gets no roomContext', async () => {
    for (const value of [undefined, 'off']) {
      if (value === undefined) delete process.env.AI_DESIGN_RULES; else process.env.AI_DESIGN_RULES = value;
      const h = make({ homeCtx });
      await h.service.propose('u1', designId, dto());
      expect(h.homes.contextForRoom).not.toHaveBeenCalled();
      expect(h.pipeline.run.mock.calls[0]![0]).not.toHaveProperty('roomContext');
    }
  });

  it('shadow or active: one read for the design room, the context reaches the pipeline', async () => {
    for (const value of ['shadow', 'active']) {
      process.env.AI_DESIGN_RULES = value;
      const h = make({ homeCtx });
      await h.service.propose('u1', designId, dto());
      expect(h.homes.contextForRoom).toHaveBeenCalledTimes(1);
      expect(h.homes.contextForRoom).toHaveBeenCalledWith(roomId);
      const ctx = h.pipeline.run.mock.calls[0]![0].roomContext!;
      expect(ctx.roomType).toBe('DINING');
      expect(ctx.openings.map((o) => o.id)).toEqual(world.room.openings.map((o) => o.id).sort());
    }
  });

  it('a standalone room (no home) gives an all-unknown context; a failing read gives none and does not fail the proposal', async () => {
    process.env.AI_DESIGN_RULES = 'shadow';
    const standalone = make();
    await standalone.service.propose('u1', designId, dto());
    const ctx = standalone.pipeline.run.mock.calls[0]![0].roomContext!;
    expect(ctx.roomType).toBeUndefined();
    expect(ctx.openings.every((o) => o.leadsTo === 'unknown')).toBe(true);
    expect(ctx.servingSources).toEqual([]);
    const failing = make();
    failing.homes.contextForRoom.mockRejectedValue(new Error('db down'));
    await expect(failing.service.propose('u1', designId, dto())).resolves.toBeDefined();
    expect(failing.pipeline.run.mock.calls[0]![0]).not.toHaveProperty('roomContext');
  });
});


describe('AiProposeService.propose with a coordinated plan (S2.3)', () => {
  const planItems = [
    { id: 'table-1', product: 'table', x: 2.0, z: 2.5 }, { id: 'chair-1', product: 'chair', x: 4.4, z: 3.8 },
    { id: 'chair-2', product: 'chair', x: 4.4, z: 1.4 }, { id: 'lamp-1', product: 'lamp', x: 5.6, z: 4.5 },
  ];
  const planScene = sceneOf({ items: planItems });
  const west = (distanceM: number) => ({ kind: 'displacement' as const, direction: 'west' as const, frame: 'world' as const, distanceM });
  const planOf = (over: Partial<PlanProposal> = {}): PlanProposal => ({
    designId, designVersion: PLAN_VERSION, userRequest: 'Move one armchair 50 cm west and the other 30 cm west.',
    actions: [{ id: 'a1', targetId: 'chair-1', mode: 'move', destination: [west(0.5)] }, { id: 'a2', targetId: 'chair-2', mode: 'move', destination: [west(0.3)] }], ...over,
  });
  const planDto = (over: Partial<ProposeDto> = {}): ProposeDto => ({ requestKey: 'plan-1', baseVersion: PLAN_VERSION, brief: 'plan', mode: 'PLACE_ONLY', allowMoveManual: true, plan: planOf(), ...over });
  const makePlan = (extra: { evaluate?: () => unknown; ownedError?: Error } = {}) => make({
    design: { version: PLAN_VERSION }, designScene: planScene, designRoomId: SCENE_ROOM_ID, room: roomDocumentOf(RA),
    evaluate: extra.evaluate ?? (async () => ({ validation: { ok: true, issues: [], clearances: [] }, cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, dims: productDimsOf() })),
    ...(extra.ownedError ? { ownedError: extra.ownedError } : {}),
  });
  const withFlag = async (value: string | undefined, fn: () => Promise<void>) => {
    const before = process.env.AI_ACTION_PLAN_EXECUTOR;
    if (value === undefined) delete process.env.AI_ACTION_PLAN_EXECUTOR; else process.env.AI_ACTION_PLAN_EXECUTOR = value;
    try { await fn(); } finally { if (before === undefined) delete process.env.AI_ACTION_PLAN_EXECUTOR; else process.env.AI_ACTION_PLAN_EXECUTOR = before; }
  };

  it('flag off: 400 PLAN_EXECUTOR_DISABLED, no legacy fallback, nothing consumed', async () => {
    await withFlag(undefined, async () => {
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
      const second = makePlan();
      await second.service.propose('u1', designId, planDto({ plan: planOf({ userRequest: 'Move one armchair 50 cm west and the other 30 cm west please.' }) }));
      expect(hashOf(first)).not.toEqual(hashOf(second));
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

  it('stale version: existing 409 VERSION_CONFLICT; a proposal version that differs: 409 PLAN_STALE; wrong designId: 400', async () => {
    await withFlag('on', async () => {
      await expect(makePlan().service.propose('u1', designId, planDto({ baseVersion: PLAN_VERSION - 1 }))).rejects.toMatchObject({ response: { code: 'VERSION_CONFLICT' } });
      await expect(makePlan().service.propose('u1', designId, planDto({ plan: planOf({ designVersion: PLAN_VERSION - 1 }) }))).rejects.toMatchObject({ response: { code: 'PLAN_STALE' } });
      await expect(makePlan().service.propose('u1', designId, planDto({ plan: planOf({ designId: uuid(99) }) }))).rejects.toMatchObject({ response: { code: 'PLAN_DESIGN_MISMATCH' } });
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

  it('unsupported text: an unsupported refusal, the saved scene, nothing applicable', async () => {
    await withFlag('on', async () => {
      const out = await makePlan().service.propose('u1', designId, planDto({ plan: planOf({ unsupported: ['in the corner'] }) }));
      expect(out.scene).toEqual(planScene);
      expect(out.plan).toMatchObject({ outcome: 'unsupported', applicable: false, refusal: { code: 'UNSUPPORTED_OPERATION' } });
      expect(out.intentOutcome?.status).toBe('unsupported');
    });
  });

  it('a partial plan: scene returned, intent status partial, requires approval', async () => {
    await withFlag('on', async () => {
      const partial = planOf({
        userRequest: 'Move one armchair 50 cm west and put the other 12 m from the coffee table.',
        actions: [{ id: 'a1', targetId: 'chair-1', mode: 'move', destination: [west(0.5)] }, { id: 'a2', targetId: 'chair-2', mode: 'achieve', destination: [{ kind: 'distance', referenceId: 'table-1', distanceM: 12 }] }],
      });
      const out = await makePlan().service.propose('u1', designId, planDto({ plan: partial }));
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
