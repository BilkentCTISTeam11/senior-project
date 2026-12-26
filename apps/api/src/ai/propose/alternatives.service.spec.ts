import { emptyScene, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import type { CompactCandidate } from '../candidate-query.types';
import { uuid, World } from './__fixtures__/world';
import { AiAlternativesService } from './alternatives.service';
import type { AlternativesDto } from './propose.dto';
import type { StoredProposal } from './propose.types';

const world = new World();
const roomId = uuid(1);
const designId = uuid(2);
const KANEPE = uuid(500);
const PARKE = uuid(501);
const KAPI = uuid(502);
const BOYA = uuid(503);
const item = { id: 'ai-1', productId: KANEPE, variantId: null, assetVersion: 2, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' as const, origin: 'AI' as const };
const scene: SceneDocument = { ...emptyScene(roomId), items: [item] };

const slot = (over: Partial<StoredProposal['slots'][number]>): StoredProposal['slots'][number] => ({
  slotId: 's0', layer: 'FURNITURE', category: 'kanepe', status: 'PLACED', productId: null, variantId: null, itemIds: [], unitPrice: null, rationale: null, ...over,
});
const stored = (slots: StoredProposal['slots'], over: Partial<StoredProposal> = {}): StoredProposal => ({
  designId, baseVersion: 1, mode: 'FULL_ROOM', summary: { roomType: 'LIVING', style: ['modern', 'sade'], title: 'Salon' }, scene, aiItemIds: ['ai-1'],
  cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] },
  band: { min: 0, max: 100, proposalTotal: 50, withinMax: true, belowMin: false, downgrades: [] }, slots, unplaced: [], warnings: [], unlitFixtureItemIds: [],
  usage: { replayed: false, calls: 4, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: '7', durationMs: 3, stages: [] },
  ...over,
});
const SLOTS = [
  slot({ slotId: 'p1', productId: KANEPE, itemIds: ['ai-1'], unitPrice: 17_000 }),
  slot({ slotId: 's1', productId: KANEPE, itemIds: ['ai-1'], unitPrice: 17_000 }),
  slot({ slotId: 's2', layer: 'FLOOR', category: 'parke', status: 'FINISH', productId: PARKE, unitPrice: 650, target: { surfaceTarget: 'FLOOR' } }),
  slot({ slotId: 's3-o1', layer: 'DOOR', category: 'kapi', status: 'FINISH', productId: KAPI, unitPrice: 3500, target: { openingId: 'door-main' } }),
  slot({ slotId: 's4', layer: 'FURNITURE', category: 'hali', status: 'UNPLACED' }),
  slot({ slotId: 's5', layer: 'WALL', category: 'boya', status: 'FINISH', productId: BOYA, unitPrice: 250 }), // stored before AI-06: no target
  slot({ slotId: 's6-o1', layer: 'WINDOW', category: 'pencere', status: 'FINISH', productId: BOYA, unitPrice: 6000, target: { openingId: 'gone' } }),
];

const cand = (id: string, price: number, style: string[] = []): CompactCandidate => ({
  id, name: id, price, currency: 'TRY', style, colour: [], material: [], variants: [], variantsTruncated: false,
  kind: 'OBJECT', dimsM: [1, 1, 1], anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], assetVersion: 1,
});
const id = (n: number) => uuid(600 + n);

function make(opts: { receipt?: unknown; found?: CompactCandidate[]; truncated?: boolean; currentStyle?: string[]; owner?: () => unknown } = {}) {
  const designs = {
    owned: vi.fn(async () => { if (opts.owner) opts.owner(); return { id: designId, roomId, version: 1, scene }; }),
    roomDocument: vi.fn(async () => world.room),
  };
  const candidates = {
    candidatesFor: vi.fn(async (s: { slotId: string }) => ({ slotId: s.slotId, candidates: opts.found ?? [], scanned: 0, truncated: opts.truncated ?? false })),
  };
  const products = { aiCandidateTagsByIds: vi.fn(async (ids: string[]) => ids.map((i) => ({ id: i, materials: [], colours: [], styleTags: opts.currentStyle ?? [] }))) };
  const prisma = { aiProposalReceipt: { findUnique: vi.fn(async () => ('receipt' in opts ? opts.receipt : { id: 'r1', proposalJson: stored(SLOTS) })) } };
  const service = new AiAlternativesService(designs as never, candidates as never, products as never, prisma as never);
  return { service, designs, candidates, products, prisma };
}
const dto = (over: Partial<AlternativesDto> = {}): AlternativesDto => ({ requestKey: 'key-1', slotId: 's1', ...over });

describe('AiAlternativesService authorization', () => {
  it('needs the design to be the caller\'s and the caller\'s own receipt for requestKey', async () => {
    const h = make();
    await h.service.alternatives('u1', designId, dto());
    expect(h.designs.owned).toHaveBeenCalledWith('u1', designId);
    expect(h.prisma.aiProposalReceipt.findUnique).toHaveBeenCalledWith({ where: { userId_requestKey: { userId: 'u1', requestKey: 'key-1' } } });

    const foreignDesign = make({ owner: () => { throw Object.assign(new Error('nf'), { response: { code: 'NOT_FOUND' } }); } });
    await expect(foreignDesign.service.alternatives('u2', designId, dto())).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    expect(foreignDesign.prisma.aiProposalReceipt.findUnique).not.toHaveBeenCalled();
    expect(foreignDesign.candidates.candidatesFor).not.toHaveBeenCalled();
  });

  it('is 404 without a receipt (another user\'s key), for a receipt of another design, and for an unreadable snapshot', async () => {
    for (const receipt of [null, { id: 'r1', proposalJson: stored(SLOTS, { designId: uuid(77) }) }, { id: 'r1', proposalJson: { nope: true } }]) {
      const h = make({ receipt });
      await expect(h.service.alternatives('u1', designId, dto())).rejects.toMatchObject({ status: 404, response: { code: 'NOT_FOUND' } });
      expect(h.candidates.candidatesFor).not.toHaveBeenCalled();
    }
  });

  it('has no entitlement, allowance, provider or ledger dependency: it works at allowance 0 and spends nothing', async () => {
    const h = make({ found: [cand(id(1), 16_000)] });
    expect(Object.keys(h.service).sort()).toEqual(['candidates', 'designs', 'prisma', 'products']);
    await expect(h.service.alternatives('u1', designId, dto())).resolves.toEqual({ alternatives: [{ productId: id(1), unitPrice: 16_000 }], more: false });
  });
});

describe('AiAlternativesService slot rules', () => {
  it('refuses a pinned slot with SLOT_PINNED before any catalogue query', async () => {
    const h = make();
    await expect(h.service.alternatives('u1', designId, dto({ slotId: 'p1' }))).rejects.toMatchObject({ status: 400, response: { code: 'SLOT_PINNED' } });
    await expect(h.service.alternatives('u1', designId, dto({ slotId: 'p9' }))).rejects.toMatchObject({ response: { code: 'SLOT_PINNED' } });
    expect(h.candidates.candidatesFor).not.toHaveBeenCalled();
  });

  it('refuses an unknown slot, a slot without a product, a surface slot without target, and a vanished opening with VALIDATION_FAILED', async () => {
    const h = make();
    for (const slotId of ['s99', 's4', 's5', 's6-o1']) {
      await expect(h.service.alternatives('u1', designId, dto({ slotId }))).rejects.toMatchObject({ status: 400, response: { code: 'VALIDATION_FAILED' } });
    }
    expect(h.candidates.candidatesFor).not.toHaveBeenCalled();
  });
});

describe('AiAlternativesService query and ranking', () => {
  it('builds the object slot: price window 0.5x..1.5x, ranking-only tags (empty), the first item\'s anchor, the room type, limit 20', async () => {
    const h = make({ found: [1, 2, 3, 4].map((n) => cand(id(n), 17_000 + n)) });
    await h.service.alternatives('u1', designId, dto());
    expect(h.candidates.candidatesFor).toHaveBeenCalledTimes(1); // enough in the window: no second query
    expect(h.candidates.candidatesFor).toHaveBeenCalledWith(
      { slotId: 's1', category: 'kanepe', kind: 'OBJECT', style: [], colour: [], material: [], priceMin: 8500, priceMax: 25_500, roomType: 'LIVING', anchorType: 'FLOOR' },
      { room: world.room, limit: 20 },
    );
    expect(h.products.aiCandidateTagsByIds).toHaveBeenCalledWith([KANEPE]);
  });

  it('maxUnitPrice replaces the upper edge; a cap below the lower edge reads only the products under it', async () => {
    const h = make();
    await h.service.alternatives('u1', designId, dto({ maxUnitPrice: 19_000 }));
    expect(h.candidates.candidatesFor.mock.calls[0]![0]).toMatchObject({ priceMin: 8500, priceMax: 19_000 });
    const low = make();
    await expect(low.service.alternatives('u1', designId, dto({ maxUnitPrice: 100 }))).resolves.toEqual({ alternatives: [], more: false });
    expect(low.candidates.candidatesFor).toHaveBeenCalledTimes(1);
    expect(low.candidates.candidatesFor.mock.calls[0]![0]).toMatchObject({ priceMax: 100 });
    expect(low.candidates.candidatesFor.mock.calls[0]![0]).not.toHaveProperty('priceMin');
  });

  describe('GENEL-29: products under half the price', () => {
    /** Like the catalogue: only what lies in the price window of the query. */
    const priced = (...pool: CompactCandidate[]) => {
      const h = make();
      h.candidates.candidatesFor.mockImplementation((async (s: { slotId: string; priceMin?: number; priceMax: number }, ctx: { exclude?: string[] }) => ({
        slotId: s.slotId, scanned: 0, truncated: false,
        candidates: pool.filter((c) => c.price >= (s.priceMin ?? 0) && c.price <= s.priceMax && !ctx.exclude?.includes(c.id)).slice(0, 20),
      })) as never);
      return h;
    };
    const prices = (out: { alternatives: { unitPrice: number }[] }) => out.alternatives.map((a) => a.unitPrice);

    it('come after the window, and "more" says so while one is left', async () => {
      const h = priced(cand(id(1), 7_000, ['modern', 'sade']), cand(id(2), 16_000), cand(id(3), 18_000), cand(id(4), 19_000), cand(id(5), 3_000));
      const first = await h.service.alternatives('u1', designId, dto());
      expect(prices(first)).toEqual([16_000, 18_000, 19_000]);
      expect(first.more).toBe(true);
      const second = await h.service.alternatives('u1', designId, dto({ exclude: first.alternatives.map((a) => a.productId) }));
      expect(prices(second)).toEqual([7_000, 3_000]);
      expect(second.more).toBe(false);
      expect(h.candidates.candidatesFor.mock.calls.at(-1)).toEqual([expect.objectContaining({ priceMax: 8_500 }), { room: world.room, limit: 20, pricing: 'SPREAD', exclude: [...first.alternatives.map((a) => a.productId), KANEPE] }]);
    });
    it('are all reached when there are more than one query reads (20)', async () => {
      const h = priced(...Array.from({ length: 25 }, (_, i) => cand(id(i), 1_000 + i * 100)));
      const seen: string[] = [];
      for (let turn = 0; turn < 12; turn++) {
        const out = await h.service.alternatives('u1', designId, dto({ exclude: seen }));
        seen.push(...out.alternatives.map((a) => a.productId));
        if (!out.more) break;
      }
      expect(new Set(seen).size).toBe(25);
      expect(seen).toHaveLength(25);
    });
    it('end before the 40 ids the client remembers are used up: nothing is offered twice', async () => {
      const h = priced(...Array.from({ length: 60 }, (_, i) => cand(id(i), 1_000 + i * 100)));
      const seen: string[] = [];
      let more = true;
      for (let turn = 0; more && turn < 40; turn++) {
        const out = await h.service.alternatives('u1', designId, dto({ exclude: seen.slice(-40) }));
        seen.push(...out.alternatives.map((a) => a.productId));
        more = out.more;
      }
      expect(more).toBe(false);
      expect(seen).toHaveLength(42);
      expect(new Set(seen).size).toBe(42);
    });
    it('are on the first answer when the window has too few', async () => {
      const out = await priced(cand(id(1), 7_000), cand(id(2), 16_000)).service.alternatives('u1', designId, dto());
      expect(out).toEqual({ alternatives: [{ productId: id(2), unitPrice: 16_000 }, { productId: id(1), unitPrice: 7_000 }], more: false });
    });
    it('a product on the edge of both queries is offered once, and a cap below the window is kept', async () => {
      const h = priced(cand(id(1), 8_500), cand(id(2), 5_000), cand(id(3), 7_000));
      expect(prices(await h.service.alternatives('u1', designId, dto()))).toEqual([8_500, 7_000, 5_000]);
      expect(prices(await h.service.alternatives('u1', designId, dto({ maxUnitPrice: 6_000 })))).toEqual([5_000]);
    });
  });

  it('a FLOOR slot is a SURFACE query on its target (no anchor); a DOOR slot names its opening', async () => {
    const floor = make({ found: [cand(id(1), 700), cand(id(2), 400)] });
    const out = await floor.service.alternatives('u1', designId, dto({ slotId: 's2' }));
    expect(floor.candidates.candidatesFor).toHaveBeenCalledWith(
      { slotId: 's2', category: 'parke', kind: 'SURFACE', surfaceTarget: 'FLOOR', style: [], colour: [], material: [], priceMin: 325, priceMax: 975, roomType: 'LIVING' },
      { room: world.room, limit: 20 },
    );
    expect(out.alternatives.map((a) => a.productId)).toEqual([id(1), id(2)]); // 700 is closer to 650 than 400
    const door = make({ found: [cand(id(3), 3600)] }); // (the second query, under the window, returns the same row: offered once)
    const doorOut = await door.service.alternatives('u1', designId, dto({ slotId: 's3-o1' }));
    expect(door.candidates.candidatesFor).toHaveBeenCalledWith(
      { slotId: 's3-o1', category: 'kapi', kind: 'OBJECT', style: [], colour: [], material: [], priceMin: 1750, priceMax: 5250, roomType: 'LIVING' },
      { room: world.room, limit: 20, openingId: 'door-main', openingKind: 'DOOR' },
    );
    expect(doorOut.alternatives).toEqual([{ productId: id(3), unitPrice: 3600 }]);
  });

  it('drops exclude and the current product; ranks by style overlap (proposal style and current product tags), then price gap, then id', async () => {
    const found = [
      cand(id(1), 17_000), // the current product: dropped
      cand(id(2), 17_100, ['modern']),
      cand(id(3), 16_900, ['modern', 'sade']),
      cand(id(4), 17_500, ['loft']),   // matches the current product's tag only
      cand(id(5), 17_050),
      cand(id(6), 17_050),             // same score and gap as id(5): id decides
      cand(id(7), 9_000, ['modern', 'sade', 'loft']),
      cand(id(8), 17_020, ['MODERN']), // excluded below
    ];
    const h = make({ found: found.map((c) => (c.id === id(1) ? { ...c, id: KANEPE } : c)), currentStyle: ['loft'] });
    const run = () => h.service.alternatives('u1', designId, dto({ limit: 4, exclude: [id(8)] }));
    const out = await run();
    // scores: id7 = 3, id3 = 2, id2 = 1, id4 = 1 (loft via current tags), id5/id6 = 0
    expect(out.alternatives.map((a) => a.productId)).toEqual([id(7), id(3), id(2), id(4)]);
    expect(out.more).toBe(true); // id5 and id6 are left over
    expect(await run()).toEqual(out); // deterministic
    const tie = await h.service.alternatives('u1', designId, dto({ limit: 4, exclude: [id(7), id(3), id(2), id(4), id(8)] }));
    expect(tie.alternatives.map((a) => a.productId)).toEqual([id(5), id(6)]);
    expect(tie.more).toBe(false);
  });

  it('returns only ids and prices, defaults to 3, and reports more when the bounded search was cut', async () => {
    const found = Array.from({ length: 20 }, (_, i) => cand(id(10 + i), 17_000 + i + 1, ['modern']));
    const h = make({ found, truncated: true });
    const out = await h.service.alternatives('u1', designId, dto());
    expect(out.alternatives).toHaveLength(3);
    for (const a of out.alternatives) expect(Object.keys(a).sort()).toEqual(['productId', 'unitPrice']);
    expect(Object.keys(out).sort()).toEqual(['alternatives', 'more']);
    expect(out.more).toBe(true);
    const few = make({ found: found.slice(0, 2), truncated: true });
    expect((await few.service.alternatives('u1', designId, dto())).more).toBe(false);
    const full = make({ found: found.slice(0, 3), truncated: false });
    expect((await full.service.alternatives('u1', designId, dto())).more).toBe(false);
  });

  it('an old snapshot without target on a FINISH slot does not reach the catalogue (400), while the same snapshot still parses', async () => {
    const h = make();
    await expect(h.service.alternatives('u1', designId, dto({ slotId: 's5' }))).rejects.toMatchObject({ response: { details: { rule: 'NO_TARGET' } } });
  });
});
