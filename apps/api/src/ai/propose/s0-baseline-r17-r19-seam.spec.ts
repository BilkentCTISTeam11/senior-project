import { emptyScene, type SceneDocument } from '@keyif/scene-schema';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { uuid, World } from './__fixtures__/world';
import { AiAlternativesService } from './alternatives.service';
import type { PipelineInput } from './pipeline';
import type { DesignProposeDto } from './propose.dto';
import { AiProposeService } from './propose.service';
import type { ProposalCore, StoredProposal } from './propose.types';
import type { CompactCandidate } from '../candidate-query.types';

/**
 * RD S0 baseline, R17 / R19 at the two API seams behind the editor request: (1) what `AiProposeService` hands the pipeline for the body the
 * editor sends (outbound priceBand), (2) what "başka öner" (swap) asks the catalogue once a capped proposal is stored. No provider call.
 */
const world = new World();
const roomId = uuid(1);
const designId = uuid(2);
const scene = emptyScene(roomId);
const CAP = 90_000;
const LANGS = ['tr', 'en'] as const;
const R19_PROMPT = { tr: "Japandi olsun, 90 bin TL'yi geçme.", en: 'Make it Japandi, no more than TRY 90,000.' } as const;
const AMBIENT_AI_ENV = ['AI_SEATING_GROUPS', 'AI_DESIGN_RULES', 'AI_DESIGN_RULES_OVERRIDES', 'AI_HIERARCHICAL_LAYOUT', 'AI_GLOBAL_LAYOUT_SCORE', 'AI_TARGETED_MOVE', 'AI_TARGETED_EXECUTOR', 'AI_ACTION_PLAN_EXECUTOR'] as const;
beforeEach(() => { for (const key of AMBIENT_AI_ENV) vi.stubEnv(key, ''); });
afterEach(() => { vi.unstubAllEnvs(); });
afterAll(() => { vi.restoreAllMocks(); });

const core = (): ProposalCore => ({
  designId, baseVersion: 3, mode: 'FULL_ROOM', summary: { roomType: 'LIVING', style: ['modern'], title: 'Salon' }, scene, aiItemIds: [],
  cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] },
  band: null, slots: [], unplaced: [], warnings: [], unlitFixtureItemIds: [],
});

function makeService() {
  const design = { id: designId, roomId, version: 3, scene };
  const designs = {
    owned: vi.fn(async () => design), roomDocument: vi.fn(async () => world.room), assertProductRules: vi.fn(async () => undefined),
    evaluate: vi.fn(async () => ({ validation: { ok: true, issues: [], clearances: [] }, cost: {}, dims: new Map() })),
  };
  const entitlements = {
    aiProposalReceipt: vi.fn(async () => null), assertUser: vi.fn(async () => undefined),
    placementHeadroom: vi.fn(async () => ({ perRoom: 15, total: null, others: 0 })), assertPlacements: vi.fn(async () => undefined),
    assertAiPropose: vi.fn(() => undefined),
    forUser: vi.fn(async () => ({ placementsPerDesign: { used: 0, limit: 15 }, credits: { total: 2 }, aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 })),
    consumeAiProposal: vi.fn(async (_u: string, _c: unknown, snapshot: unknown) => ({ id: 'receipt-1', proposalJson: snapshot })),
  };
  const lease = { subject: 'user:u1', renew: vi.fn(), release: vi.fn(async () => undefined) };
  const leases = { acquire: vi.fn(async () => lease) };
  const usage = { operationUsage: vi.fn(async () => ({ rows: [], calls: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 7n, durationMs: 3 })) };
  const limits = { assertDailyOperations: vi.fn(async () => undefined), assertUserMonthlyBudget: vi.fn(async () => undefined) };
  const candidates = { pinnedFor: vi.fn(async () => []) };
  const pipeline = { run: vi.fn(async (_input: PipelineInput) => core()) };
  const prisma = { aiProposalReceipt: { findUnique: vi.fn(), findMany: vi.fn(async () => []) }, interactionEvent: { create: vi.fn(), findUnique: vi.fn(async () => null) }, aiChatMessage: { findFirst: vi.fn(async () => null) } };
  const homes = { contextForRoom: vi.fn(async () => null) };
  const service = new AiProposeService(
    designs as never, entitlements as never, candidates as never, leases as never, usage as never, limits as never,
    { styles: async () => ['modern'], categories: async () => ['lambader'] } as never, pipeline as never, prisma as never,
    { get: (key: string) => (key === 'AI_ROOM_COMPLETENESS' ? 'on' : false) } as never, homes as never,
  );
  return { service, pipeline };
}
const dto = (lang: (typeof LANGS)[number], over: Partial<DesignProposeDto> = {}): DesignProposeDto => ({ requestKey: 'key-1', baseVersion: 3, brief: `${R19_PROMPT[lang]}\nBütçe: en çok 90000 TL`, mode: 'FULL_ROOM', ...over });

describe.each(LANGS)('R17/R19 outbound priceBand at AiProposeService (%s)', (lang) => {
  it('a body without priceBand (what the chat room design card sends today) reaches the pipeline with priceBand null even though the brief text names 90 000 TL', async () => {
    const h = makeService();
    await h.service.propose('u1', designId, dto(lang));
    const input = h.pipeline.run.mock.calls[0]![0];
    expect(input.priceBand).toBeNull();
    expect(input.brief).toContain('90000 TL');
    expect(input.roomCompleteness).toBe(true);
  });
  it('control: a body that does carry the cap reaches the pipeline as {min 0, max 90 000}; no field says what the cap covers', async () => {
    const h = makeService();
    await h.service.propose('u1', designId, dto(lang, { priceBand: { min: 0, max: CAP } }));
    const input = h.pipeline.run.mock.calls[0]![0];
    expect(input.priceBand).toEqual({ min: 0, max: CAP });
    expect(Object.keys(input.priceBand!).sort()).toEqual(['max', 'min']);
  });
});

describe('R19 swap ("başka öner") after a capped proposal', () => {
  const KANEPE = uuid(500);
  const item = { id: 'ai-1', productId: KANEPE, variantId: null, assetVersion: 2, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' as const, origin: 'AI' as const };
  const withItem: SceneDocument = { ...emptyScene(roomId), items: [item] };
  /** A stored 90 000 TL proposal: 85 000 added, the swapped sofa slot costs 20 000, so a swap may cost at most 25 000. The whole-room cost (existing 73 800 + 85 000) is stored consistently. */
  const stored = (): StoredProposal => ({
    designId, baseVersion: 1, mode: 'FULL_ROOM', summary: { roomType: 'LIVING', style: ['japandi'], title: 'Salon' }, scene: withItem, aiItemIds: ['ai-1'],
    cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 158_800, itemCount: 1, unpriced: [] },
    band: { min: 0, max: CAP, proposalTotal: 85_000, withinMax: true, belowMin: false, downgrades: [] }, addedTotalTry: 85_000,
    slots: [{ slotId: 's1', layer: 'FURNITURE', category: 'kanepe', status: 'PLACED', productId: KANEPE, variantId: null, itemIds: ['ai-1'], unitPrice: 20_000, rationale: null }],
    unplaced: [], warnings: [], unlitFixtureItemIds: [],
    usage: { replayed: false, calls: 4, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: '7', durationMs: 3, stages: [] },
  });
  const cand = (id: string, price: number): CompactCandidate => ({
    id, name: id, price, currency: 'TRY', style: [], colour: [], material: [], variants: [], variantsTruncated: false,
    kind: 'OBJECT', dimsM: [1, 1, 1], anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], assetVersion: 1,
  });
  /** The catalogue behaves like the real one for the price window: it returns only candidates inside [priceMin, priceMax]. */
  const POOL = [cand(uuid(701), 12_000), cand(uuid(702), 24_000), cand(uuid(703), 30_000)];
  const make = () => {
    const designs = { owned: vi.fn(async () => ({ id: designId, roomId, version: 1, scene: withItem })), roomDocument: vi.fn(async () => world.room) };
    const candidates = {
      candidatesFor: vi.fn(async (s: { slotId: string; priceMin?: number; priceMax: number }) => ({
        slotId: s.slotId, candidates: POOL.filter((c) => c.price >= (s.priceMin ?? 0) && c.price <= s.priceMax), scanned: POOL.length, truncated: false,
      })),
    };
    const products = { aiCandidateTagsByIds: vi.fn(async (ids: string[]) => ids.map((i) => ({ id: i, materials: [], colours: [], styleTags: [] }))) };
    const prisma = { aiProposalReceipt: { findUnique: vi.fn(async () => ({ id: 'r1', proposalJson: stored() })) } };
    return { service: new AiAlternativesService(designs as never, candidates as never, products as never, prisma as never), candidates };
  };
  const totalAfter = (unitPrice: number) => 85_000 - 20_000 + unitPrice;

  it('record: without maxUnitPrice the catalogue window is 0.5x..1.5x of the current unit price and returns alternatives inside and over the headroom', async () => {
    const h = make();
    const out = await h.service.alternatives('u1', designId, { requestKey: 'key-1', slotId: 's1', limit: 10 });
    expect(h.candidates.candidatesFor.mock.calls[0]![0]).toMatchObject({ priceMin: 10_000, priceMax: 30_000 });
    expect(out.alternatives.map((a) => a.unitPrice).sort((a, b) => a - b)).toEqual([12_000, 24_000, 30_000]);
  });
  it('control: a client-supplied maxUnitPrice (the headroom, 25 000) removes the over-cap alternative', async () => {
    const h = make();
    const out = await h.service.alternatives('u1', designId, { requestKey: 'key-1', slotId: 's1', maxUnitPrice: 25_000, limit: 10 });
    expect(out.alternatives.map((a) => a.unitPrice).sort((a, b) => a - b)).toEqual([12_000, 24_000]);
    expect(out.alternatives.every((a) => totalAfter(a.unitPrice) <= CAP)).toBe(true);
  });
  // R19 reproduced: the stored band (max 90 000, proposalTotal 85 000) is not read by the swap query, so a client that sends no cap gets an over-cap alternative.
  it.fails('R19 gap: no returned alternative can take the stored total above the stored cap by itself (measured: a 30 000 alternative is returned, total 95 000 > 90 000)', async () => {
    const h = make();
    const out = await h.service.alternatives('u1', designId, { requestKey: 'key-1', slotId: 's1', limit: 10 });
    expect(out.alternatives.length).toBeGreaterThan(0);
    for (const a of out.alternatives) expect(totalAfter(a.unitPrice), String(a.unitPrice)).toBeLessThanOrEqual(CAP);
  });
});
