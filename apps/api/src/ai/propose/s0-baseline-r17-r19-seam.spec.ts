import { emptyScene, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import { uuid, World } from './__fixtures__/world';
import { AiAlternativesService } from './alternatives.service';
import type { PipelineInput } from './pipeline';
import type { ProposeDto } from './propose.dto';
import { AiProposeService } from './propose.service';
import type { ProposalCore, StoredProposal } from './propose.types';

/**
 * RD S0 baseline, R17 / R19 at the two API seams behind the editor request: (1) what `AiProposeService` hands the pipeline for the body the
 * editor sends (outbound priceBand), (2) what "başka öner" (swap) asks the catalogue once a capped proposal is stored. No provider call.
 */
const world = new World();
const roomId = uuid(1);
const designId = uuid(2);
const scene = emptyScene(roomId);
const CAP = 90_000;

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
const dto = (over: Partial<ProposeDto> = {}): ProposeDto => ({ requestKey: 'key-1', baseVersion: 3, brief: 'Japandi olsun, 90 bin TL\'yi geçme.\nBütçe: en çok 90000 TL', mode: 'FULL_ROOM', ...over });

describe('R17/R19 outbound priceBand at AiProposeService', () => {
  it('a body without priceBand (what the chat room design card sends today) reaches the pipeline with priceBand null even though the brief text names 90 000 TL', async () => {
    const h = makeService();
    await h.service.propose('u1', designId, dto());
    const input = h.pipeline.run.mock.calls[0]![0];
    expect(input.priceBand).toBeNull();
    expect(input.brief).toContain('90000 TL');
    expect(input.roomCompleteness).toBe(true);
  });
  it('control: a body that does carry the cap reaches the pipeline as {min 0, max 90 000}; no field says what the cap covers', async () => {
    const h = makeService();
    await h.service.propose('u1', designId, dto({ priceBand: { min: 0, max: CAP } }));
    const input = h.pipeline.run.mock.calls[0]![0];
    expect(input.priceBand).toEqual({ min: 0, max: CAP });
    expect(Object.keys(input.priceBand!).sort()).toEqual(['max', 'min']);
  });
});

describe('R19 swap ("başka öner") after a capped proposal', () => {
  const KANEPE = uuid(500);
  const item = { id: 'ai-1', productId: KANEPE, variantId: null, assetVersion: 2, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' as const, origin: 'AI' as const };
  const withItem: SceneDocument = { ...emptyScene(roomId), items: [item] };
  /** A stored 90 000 TL proposal: 85 000 added, the swapped sofa slot costs 20 000. */
  const stored = (): StoredProposal => ({
    designId, baseVersion: 1, mode: 'FULL_ROOM', summary: { roomType: 'LIVING', style: ['japandi'], title: 'Salon' }, scene: withItem, aiItemIds: ['ai-1'],
    cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] },
    band: { min: 0, max: CAP, proposalTotal: 85_000, withinMax: true, belowMin: false, downgrades: [] }, addedTotalTry: 85_000,
    slots: [{ slotId: 's1', layer: 'FURNITURE', category: 'kanepe', status: 'PLACED', productId: KANEPE, variantId: null, itemIds: ['ai-1'], unitPrice: 20_000, rationale: null }],
    unplaced: [], warnings: [], unlitFixtureItemIds: [],
    usage: { replayed: false, calls: 4, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: '7', durationMs: 3, stages: [] },
  });
  const make = () => {
    const designs = { owned: vi.fn(async () => ({ id: designId, roomId, version: 1, scene: withItem })), roomDocument: vi.fn(async () => world.room) };
    const candidates = { candidatesFor: vi.fn(async (s: { slotId: string }) => ({ slotId: s.slotId, candidates: [], scanned: 0, truncated: false })) };
    const products = { aiCandidateTagsByIds: vi.fn(async (ids: string[]) => ids.map((i) => ({ id: i, materials: [], colours: [], styleTags: [] }))) };
    const prisma = { aiProposalReceipt: { findUnique: vi.fn(async () => ({ id: 'r1', proposalJson: stored() })) } };
    return { service: new AiAlternativesService(designs as never, candidates as never, products as never, prisma as never), candidates };
  };

  it('record: without maxUnitPrice the catalogue window is 0.5x..1.5x of the current unit price (measured: priceMax 30 000 for a 20 000 slot)', async () => {
    const h = make();
    await h.service.alternatives('u1', designId, { requestKey: 'key-1', slotId: 's1' });
    expect(h.candidates.candidatesFor.mock.calls[0]![0]).toMatchObject({ priceMin: 10_000, priceMax: 30_000 });
  });
  it('control: a client-supplied maxUnitPrice is honoured', async () => {
    const h = make();
    await h.service.alternatives('u1', designId, { requestKey: 'key-1', slotId: 's1', maxUnitPrice: 25_000 });
    expect(h.candidates.candidatesFor.mock.calls[0]![0]).toMatchObject({ priceMax: 25_000 });
  });
  // R19 reproduced: the stored band (max 90 000, proposalTotal 85 000) is not read by the swap query.
  it.fails('R19 gap: a swap can never take the stored total above the stored cap by itself (measured: priceMax 30 000 -> total up to 95 000 > 90 000 with no client cap)', async () => {
    const h = make();
    await h.service.alternatives('u1', designId, { requestKey: 'key-1', slotId: 's1' });
    const { priceMax } = h.candidates.candidatesFor.mock.calls[0]![0] as unknown as { priceMax: number };
    expect(85_000 - 20_000 + priceMax).toBeLessThanOrEqual(CAP);
  });
});
