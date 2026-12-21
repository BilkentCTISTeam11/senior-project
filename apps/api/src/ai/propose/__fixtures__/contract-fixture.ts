import { emptyScene, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { FakeAi, FakeUsage, livingRoom, World, uuid, type Responder, type WorldProduct } from './world';
import { inlineLayoutRunner, ProposalPipeline, type LayoutRunner, type PipelineInput } from '../pipeline';
import { ProposalResponseSchema, type ProposalResponse } from '../propose.types';
import { DEFAULT_OPTIONS } from '../stage-runner';

/**
 * The contract fixture of the AI-06 editor panel (`apps/web/src/editor/ai/__fixtures__/proposal.full-room.json`).
 *
 * It is NOT written by hand: it is what the real pipeline (A1 to A6, the real solver, compose, budget and validation) produces
 * over the in-memory `World` with a scripted provider (`FakeAi`), wrapped like `ProposeService.finalize` wraps it. The web
 * tests parse it with the web's own schema and merge it; `contract-fixture.spec.ts` fails when this output and the committed
 * file drift apart. Regenerate after a deliberate pipeline change with:
 *
 *   UPDATE_AI_CONTRACT_FIXTURE=1 pnpm --filter @keyif/api exec vitest run src/ai/propose/contract-fixture.spec.ts
 *
 * and commit the JSON together with the web tests that follow from it.
 */
export const CONTRACT_FIXTURE_RELATIVE_PATH = 'apps/web/src/editor/ai/__fixtures__/proposal.full-room.json';

const DESIGN_ID = 'design-1';
const ROOM_ID = 'room-1';
const REQUEST_KEY = 'req-key-0001';
const OPERATION_ID = 'prop-0123456789ab';
const BASE_VERSION = 3;
const PRICE_BAND = { min: 0, max: 215_000 }; // AI-14 F8: the open candidate window offers dearer products; keeps a few downgrades and one paint
const BRIEF = 'Sade ve sıcak bir oturma odası';

const slot = (category: string, surfaceTarget: string, priority: number, mustHave = true, colours: string[] = []) => ({ category, surfaceTarget, count: 1, priority, mustHave, named: false, colours });

/**
 * Every layer the review shows: floor, default and accent wall, ceiling, window, door, furniture, lighting, textile; the berjer has no
 * product (an unplaced slot with cause CATEGORY_EMPTY). AI-07 E6d/E6e: the accent wall carries a grey colour wish (met) and the
 * brief one wish the catalogue cannot express (`unmet`).
 */
const brief = () => ({
  onTopic: true, roomType: 'LIVING', style: ['sade', 'sıcak'], palette: { tone: 'LIGHT', warmth: 'WARM', accents: ['gri'] }, lighting: 'WARM_EVENING', baseboard: true,
  budgetShare: { floor: 0.1, wall: 0.1, ceiling: 0.04, openings: 0.2, lighting: 0.12, furniture: 0.3, appliance: 0, textile: 0.14 },
  slots: [
    slot('parke', 'FLOOR', 5), slot('boya', 'NONE', 4), slot('boya', 'ACCENT_WALL', 3, true, ['gri']), slot('boya', 'CEILING', 3), { ...slot('pencere', 'NONE', 3), named: true }, { ...slot('kapi', 'NONE', 3), named: true },
    slot('kanepe', 'NONE', 5), slot('sehpa', 'NONE', 4), slot('lambader', 'NONE', 3), slot('berjer', 'NONE', 3, false), slot('perde', 'NONE', 2, false), slot('hali', 'NONE', 2, false),
  ],
  summary: 'Sade ve sıcak oturma odası',
  unmet: ['piyano'],
});

type Rows = { c: string; priceTry: number; variants: { v: string }[] }[];
/** The provider "picks" the most expensive candidate of every slot; the pipeline downgrades to the band. */
const selection: Responder = (request) => {
  const block2 = (request.messages[0]!.content[1] as { text: string }).text;
  const data = JSON.parse(block2.split('\n')[1]!) as { candidates: Record<string, Rows> };
  return {
    picks: Object.entries(data.candidates).map(([slotId, rows]) => ({
      slotId, choice: [...rows].sort((a, b) => b.priceTry - a.priceTry)[0]!.c, variant: 'base', reason: 'STYLE_MATCH', note: '',
    })),
  };
};

/** Sofa on wall 1 facing the table, rug under the sofa, curtain on the window; everything else gets no relation. */
const relations: Responder = (request) => {
  const trusted = JSON.parse((request.messages[0]!.content[0] as { text: string }).text) as { items: { alias: string; category: string }[] };
  const alias = (category: string) => trusted.items.find((i) => i.category === category)?.alias;
  return {
    relations: trusted.items.map((item) => {
      if (item.category === 'kanepe') return { item: item.alias, against: { wallIndex: 1 } };
      if (item.category === 'hali' && alias('kanepe')) return { item: item.alias, under: [alias('kanepe')!] };
      if (item.category === 'perde') return { item: item.alias, onWindow: 'o2' };
      return { item: item.alias };
    }),
  };
};

const EDITOR_VENDOR = { id: 'v1', slug: 'lal-ev', companyName: 'Lâl Ev' };

/** The web's `EditorProduct` for a world product (what `GET /products/batch` would answer for it). */
export function editorProduct(p: WorldProduct): Record<string, unknown> {
  const base = {
    id: p.id, slug: p.id, name: p.name, price: p.price, currency: 'TRY', kind: p.kind, categorySlug: p.category, fixtureType: p.fixtureType ?? 'NONE',
    thumbnailUrl: null, available: true, vendor: EDITOR_VENDOR, assetVersions: [],
    variants: (p.variants ?? []).map((v) => ({ id: v.id, name: v.name, type: 'COLOUR', value: v.name, priceDelta: v.delta, available: true })),
  };
  if (p.kind === 'SURFACE') {
    return {
      ...base, width: 1, depth: 1, height: 0.01, anchorType: 'FLOOR', asset: null,
      surface: {
        productId: p.id, targets: p.surface!.targets, priceUnit: p.surface!.unit, repeatWidth: 0.6, repeatHeight: 0.6, colorMapUrl: null, normalMapUrl: null,
        roughnessMapUrl: null, paintHex: p.surface!.paintHex ?? null, paintCode: null, coverageM2PerLitre: p.surface!.unit === 'LITRE' ? 10 : null, coats: 2,
      },
    };
  }
  return {
    ...base, width: p.dims![0], depth: p.dims![1], height: p.dims![2], anchorType: p.anchor, allowedAnchors: p.allowed,
    asset: { id: `asset-${p.id}`, version: p.assetVersion ?? 1, tier: 'TIER_1', glbUrl: 'https://example.test/m.glb' },
    ...(p.opening ? { opening: { productId: p.id, openingType: p.opening.type, operation: 'SINGLE_LEAF' } } : {}),
  };
}

export interface ContractFixture {
  designId: string;
  room: RoomDocument;
  products: Record<string, unknown>[];
  request: { requestKey: string; baseVersion: number; brief: string; priceBand: { min: number; max: number }; mode: 'FULL_ROOM'; scene: SceneDocument };
  response: ProposalResponse;
  /** A receipt stored before AI-06: the same response with no `slots[].target`. */
  responseWithoutTarget: Omit<ProposalResponse, 'slots'> & { slots: Omit<ProposalResponse['slots'][number], 'target'>[] };
  /** AI-14 F8: the contract shape of a proposal requested without a price band (`band: null`); the rest is `response`. */
  responseWithoutBand: ProposalResponse;
}

/**
 * The living-room template plus a second, narrower window (AI-07 E6f): no catalogue window (2.40 x 1.35 m) fits its 1.80 x 1.20 m,
 * so its slot ends `NO_FIT` with a nearest-size suggestion (`openingResizes`, the 2.00 x 1.30 m window added below), while the main
 * window is still fitted.
 */
function fixtureRoom(): RoomDocument {
  const room = livingRoom();
  return {
    ...room,
    openings: [...room.openings, { id: 'window-side', wallIndex: 0, type: 'WINDOW', width: 1.8, height: 1.2, sillHeight: 0.9, offset: 3, swing: 'NONE' }],
  };
}

/** Runs the real pipeline once over the in-memory world and returns the fixture. Deterministic. */
export async function buildContractFixture(layout: LayoutRunner = inlineLayoutRunner): Promise<ContractFixture> {
  const world = new World(fixtureRoom());
  // AI-07 E6f: the nearest size for the side window (2.00 x 1.30 m), cheap enough to stay within the band with the proposal.
  const sideWindow: WorldProduct = {
    id: uuid(950), name: 'PVC Pencere 200', category: 'pencere', kind: 'OBJECT', price: 2_400, dims: [2.0, 0.1, 1.3], anchor: 'FLOOR', allowed: ['FLOOR'],
    assetVersion: 2, tags: { style: ['modern'], colour: ['beyaz'], material: [] }, opening: { type: 'WINDOW', width: 2.0, height: 1.3 },
  };
  world.products.push(sideWindow);
  world.byId.set(sideWindow.id, sideWindow);
  const usage = new FakeUsage();
  const ai = new FakeAi(usage, { brief: () => brief(), selection, relations });
  const pipeline = new ProposalPipeline(
    { ai, usage, candidates: world.candidates, products: world.productsPort as never, layout, model: usage.model, catalog: world.catalog },
    { ...DEFAULT_OPTIONS },
  );
  // The user's own table is on the floor already (FULL_ROOM leaves it untouched) and one wall has the user's finish.
  const chair = world.product('sehpa', 0);
  const requestScene: SceneDocument = {
    ...emptyScene(ROOM_ID),
    items: [{ id: 'item-user-1', productId: chair.id, variantId: null, assetVersion: chair.assetVersion ?? 1, position: { x: 4.6, y: 0, z: 3.4 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' }],
    walls: [{ wallIndex: 3, material: { key: 'wall/paint-sage' } }],
    // The user styled the window already; a proposed window product must keep that style and colour.
    openings: [{ openingId: 'window-main', style: 'DOUBLE', color: 'white' }],
  };
  const lease = { subject: 'user:u1', renew: async () => undefined, release: async () => undefined };
  const input: PipelineInput = {
    roomId: ROOM_ID, userId: 'u1', designId: DESIGN_ID, baseVersion: BASE_VERSION, operationId: OPERATION_ID, lease, startedAt: Date.now(),
    mode: 'FULL_ROOM', brief: BRIEF, priceBand: PRICE_BAND, allowMoveManual: false, pinned: [],
    room: world.room, working: requestScene, stored: requestScene, maxNewItems: 15, styles: ['sade', 'sıcak', 'modern', 'klasik'],
    finalChecks: async () => undefined,
  };
  const core = await pipeline.run(input);
  const ledger = await usage.operationUsage(OPERATION_ID);
  const response = ProposalResponseSchema.parse({
    ...core,
    usage: {
      replayed: false, calls: ledger.calls, inputTokens: ledger.inputTokens, outputTokens: ledger.outputTokens, cacheReadTokens: ledger.cacheReadTokens,
      cacheWriteTokens: ledger.cacheWriteTokens, costMicroUsd: ledger.costMicroUsd.toString(), durationMs: ledger.durationMs,
      stages: ledger.rows.map((r) => ({
        feature: r.feature, outcome: r.outcome, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costMicroUsd: r.costMicroUsd === null ? null : r.costMicroUsd.toString(),
      })),
    },
    proposalId: uuid(900), replayed: false, allowance: { remaining: 2 },
  });
  const responseWithoutTarget = { ...response, slots: response.slots.map(({ target: _target, ...rest }) => rest) };
  return {
    designId: DESIGN_ID,
    room: world.room,
    products: world.products.map(editorProduct),
    request: { requestKey: REQUEST_KEY, baseVersion: BASE_VERSION, brief: BRIEF, priceBand: PRICE_BAND, mode: 'FULL_ROOM', scene: requestScene },
    response,
    responseWithoutTarget,
    responseWithoutBand: { ...response, band: null },
  };
}
