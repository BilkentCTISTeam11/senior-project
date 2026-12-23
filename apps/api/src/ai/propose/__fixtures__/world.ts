import {
  productFitsOpening, roomOpenings, summarizeCost, validateScene, previousAnchorsOf, previousSurfaceBindingsOf,
  type FixtureDims, type FixtureType, type PricedProduct, type ProductDims, pricedSurface, withExternalDims,
} from '@keyif/scene-engine';
import { RoomDocumentSchema, type AnchorType, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { withinResizeCaps } from '../../candidate-fit';
import type { CandidateContext, CandidateResult, CandidateSlot, CompactCandidate } from '../../candidate-query.types';
import { aiCostMicroUsd } from '../../ai-pricing';
import { AI_TOKEN_CAPS, type AiOperationUsage, type AiRequest, type AiResult } from '../../ai.types';
import { AiError, AiInvalidOutputError, AiRefusalError, AiTruncatedError } from '../../ai.errors';

/**
 * A DB-free world for the proposal pipeline: the real `living-room` template, a small catalogue, and ports that behave like the
 * services (the real scene-engine validates and prices). Used by the unit specs and by the opt-in live test.
 */
export const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

export function livingRoom(): RoomDocument {
  const file = resolve(__dirname, '../../../../assets/rooms/living-room.json');
  return RoomDocumentSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
}

export interface WorldProduct {
  id: string;
  name: string;
  category: string;
  kind: 'OBJECT' | 'SURFACE';
  price: number;
  variants?: { id: string; name: string; delta: number }[];
  /** width, depth, height (m). */
  dims?: [number, number, number];
  anchor?: AnchorType;
  allowed?: AnchorType[];
  assetVersion?: number;
  fixtureType?: FixtureType;
  surface?: { targets: ('FLOOR' | 'WALL' | 'CEILING')[]; unit: 'M2' | 'LITRE'; paintHex?: string };
  opening?: { type: 'DOOR' | 'WINDOW'; width: number; height: number };
  tags?: { style?: string[]; colour?: string[]; material?: string[] };
}

let next = 100;
const id = () => uuid(next++);
const obj = (name: string, category: string, price: number, dims: [number, number, number], extra: Partial<WorldProduct> = {}): WorldProduct => ({
  id: id(), name, category, kind: 'OBJECT', price, dims, anchor: 'FLOOR', allowed: ['FLOOR'], assetVersion: 2,
  tags: { style: ['modern'], colour: ['gri'], material: ['kumaş'] }, ...extra,
});
const variant = (name: string, delta: number) => ({ id: id(), name, delta });

/** Prices follow the e2e catalogue (a sofa is 58 900 TRY, a parquet 180 - 205 TRY/m2), not a toy price list. */
export function worldCatalogue(): WorldProduct[] {
  next = 100;
  return [
    { id: id(), name: 'Meşe Parke', category: 'parke', kind: 'SURFACE', price: 180, surface: { targets: ['FLOOR'], unit: 'M2' } },
    { id: id(), name: 'Ceviz Parke', category: 'parke', kind: 'SURFACE', price: 192, surface: { targets: ['FLOOR'], unit: 'M2' } },
    { id: id(), name: 'Lüks Parke', category: 'parke', kind: 'SURFACE', price: 205, surface: { targets: ['FLOOR'], unit: 'M2' } },
    { id: id(), name: 'Mat Boya Beyaz', category: 'boya', kind: 'SURFACE', price: 330, surface: { targets: ['WALL', 'CEILING'], unit: 'LITRE', paintHex: '#f4f1ea' }, tags: { colour: ['beyaz'] } },
    { id: id(), name: 'Mat Boya Gri', category: 'boya', kind: 'SURFACE', price: 520, surface: { targets: ['WALL', 'CEILING'], unit: 'LITRE', paintHex: '#a6a6a6' }, tags: { colour: ['gri'] } },
    obj('Kanepe Konfor', 'kanepe', 58_900, [2.2, 0.95, 0.85], { variants: [variant('Gri', 0), variant('Yeşil', 1200)] }),
    obj('Kanepe Premium', 'kanepe', 82_900, [2.3, 1, 0.85], { variants: [variant('Gri', 0), variant('Lacivert', 2400)] }),
    obj('TV Ünitesi Sade', 'tv-unitesi', 14_900, [1.6, 0.4, 0.5]),
    obj('TV Ünitesi Geniş', 'tv-unitesi', 26_500, [2.0, 0.45, 0.55]),
    obj('Halı Düz', 'hali', 21_400, [2.0, 1.4, 0.02]),
    obj('Halı Desenli', 'hali', 38_900, [2.4, 1.7, 0.02]),
    obj('Orta Sehpa', 'sehpa', 17_500, [1.0, 0.6, 0.4]),
    obj('Sehpa Mermer', 'sehpa', 28_900, [1.1, 0.65, 0.42]),
    obj('Lambader Düz', 'lambader', 24_500, [0.4, 0.4, 1.6], { fixtureType: 'FLOOR_LAMP' }),
    obj('Avize Modern', 'avize-sarkit', 18_600, [0.6, 0.6, 0.5], { anchor: 'CEILING', allowed: ['CEILING'], fixtureType: 'PENDANT' }),
    obj('Avize Cam', 'avize-sarkit', 27_900, [0.7, 0.7, 0.55], { anchor: 'CEILING', allowed: ['CEILING'], fixtureType: 'PENDANT' }),
    obj('Perde Keten', 'perde', 4_900, [2.5, 0.1, 2.4], { anchor: 'WALL', allowed: ['WALL'] }),
    obj('Perde Kadife', 'perde', 9_800, [2.5, 0.1, 2.4], { anchor: 'WALL', allowed: ['WALL'] }),
    obj('İç Kapı Beyaz', 'kapi', 9_500, [1.0, 0.1, 2.1], { opening: { type: 'DOOR', width: 1.0, height: 2.1 } }),
    obj('İç Kapı Ceviz', 'kapi', 16_800, [1.0, 0.1, 2.1], { opening: { type: 'DOOR', width: 1.0, height: 2.1 } }),
    obj('PVC Pencere', 'pencere', 14_500, [2.4, 0.1, 1.35], { opening: { type: 'WINDOW', width: 2.4, height: 1.35 } }),
    obj('Alüminyum Pencere', 'pencere', 26_000, [2.4, 0.1, 1.35], { opening: { type: 'WINDOW', width: 2.4, height: 1.35 } }),
  ];
}

const money = (n: number) => Math.round(n * 100) / 100;

export function toCandidate(p: WorldProduct): CompactCandidate {
  const common = {
    id: p.id, name: p.name, price: p.price, currency: 'TRY' as const,
    style: p.tags?.style ?? [], colour: p.tags?.colour ?? [], material: p.tags?.material ?? [],
    variants: (p.variants ?? []).map((v) => ({ id: v.id, name: v.name, price: money(p.price + v.delta) })),
    variantsTruncated: false,
  };
  if (p.kind === 'SURFACE') {
    return {
      ...common, kind: 'SURFACE', target: p.surface!.targets[0]!, priceUnit: p.surface!.unit,
      coverageM2PerLitre: p.surface!.unit === 'LITRE' ? 10 : null, coats: 2, repeatM: [0.6, 0.6], paintHex: p.surface!.paintHex ?? null,
    };
  }
  return {
    ...common, kind: 'OBJECT', dimsM: p.dims!, anchorType: p.anchor!, allowedAnchors: p.allowed!, assetVersion: p.assetVersion!,
    ...(p.opening ? { opening: { type: p.opening.type, frameSizeM: [p.opening.width, p.opening.height] as [number, number] } } : {}),
  };
}

const dimsOf = (p: WorldProduct): ProductDims => ({
  productId: p.id, width: p.dims![0], depth: p.dims![1], height: p.dims![2], anchorType: p.anchor!, allowedAnchors: p.allowed!,
  categorySlug: p.category,
});
const pricedOf = (p: WorldProduct): PricedProduct => ({
  productId: p.id, name: p.name, price: p.price, currency: 'TRY', vendor: { id: 'v1', slug: 'v1', companyName: 'Vendor' },
  variants: (p.variants ?? []).map((v) => ({ id: v.id, name: v.name, priceDelta: v.delta })),
  ...(p.surface ? { surface: pricedSurface({ priceUnit: p.surface.unit, coverageM2PerLitre: p.surface.unit === 'LITRE' ? 10 : null, coats: 2 }, p.category) } : {}),
  ...(p.opening ? { opening: { openingType: p.opening.type } } : {}),
});

export class World {
  /** AI-07 E6f: a test or the contract fixture may use another room (an opening no catalogue window fits). */
  constructor(readonly room: RoomDocument = livingRoom()) {}
  readonly products = worldCatalogue();
  readonly byId = new Map(this.products.map((p) => [p.id, p]));
  candidateCalls: { slot: CandidateSlot; ctx: CandidateContext }[] = [];
  /** Every product id the provider was shown (for "all ids come from the candidate set"). */
  shown = new Set<string>();
  /** Product ids that `editorBatch` reports as no longer available. */
  unavailable = new Set<string>();

  product(category: string, index = 0): WorldProduct {
    return this.products.filter((p) => p.category === category).sort((a, b) => a.price - b.price)[index]!;
  }

  candidates = {
    candidatesFor: async (slot: CandidateSlot, ctx: CandidateContext): Promise<CandidateResult> => {
      this.candidateCalls.push({ slot, ctx });
      const inCategory = this.products
        .filter((p) => p.category === slot.category && p.kind === slot.kind)
        .filter((p) => !slot.surfaceTarget || p.surface?.targets.includes(slot.surfaceTarget))
        .filter((p) => !ctx.openingKind || p.opening?.type === ctx.openingKind)
        // Like the real service (`p.colours && $colour`): a colour filter keeps products with any of the colours.
        .filter((p) => slot.colour.length === 0 || (p.tags?.colour ?? []).some((c) => slot.colour.includes(c)));
      const priced = inCategory.filter((p) => p.price <= slot.priceMax && p.price >= (slot.priceMin ?? 0));
      // Like the real service: a door/window product must fit its opening within the tolerance unless the query asks for any size.
      const opening = ctx.openingId ? roomOpenings(ctx.room).find((o) => o.id === ctx.openingId) : undefined;
      const anySize = ctx.openingFit === 'ANY_SIZE' && opening !== undefined;
      const fitting = priced.filter((p) => !opening || !p.opening || (anySize ? withinResizeCaps(p.opening, opening) : productFitsOpening(p.opening, opening)));
      // Like the real service: the any-size query returns the frames nearest to the opening first.
      const distance = (p: WorldProduct) => (anySize && p.opening ? Math.round((Math.abs(p.opening.width - opening!.width) + Math.abs(p.opening.height - opening!.height)) * 1000) : 0);
      const found = fitting
        .sort((a, b) => distance(a) - distance(b) || a.price - b.price)
        .slice(0, ctx.limit ?? 10)
        .map(toCandidate);
      if (ctx.openingFit !== 'ANY_SIZE') for (const c of found) this.shown.add(c.id);
      if (found.length === 0 && priced.length > 0) return { slotId: slot.slotId, candidates: [], scanned: priced.length, truncated: false, emptyReason: 'NO_FIT' };
      // Like the real service: an empty NO_MATCH says whether the category has nothing at all or only nothing in the window.
      return {
        slotId: slot.slotId, candidates: found, scanned: found.length, truncated: false,
        ...(found.length ? {} : { emptyReason: 'NO_MATCH' as const, emptyCause: inCategory.length > 0 ? 'PRICE_WINDOW' as const : 'CATEGORY_EMPTY' as const }),
      };
    },
  };

  productsPort = {
    editorBatch: async (ids: string[]) => ids.flatMap((pid) => {
      const p = this.byId.get(pid);
      if (!p) return [];
      return [{
        id: p.id, kind: p.kind, currency: 'TRY', isBundle: false, price: p.price, available: !this.unavailable.has(p.id), name: p.name,
        width: p.opening?.width ?? p.dims?.[0] ?? 0, height: p.opening?.height ?? p.dims?.[2] ?? 0,
        opening: p.opening ? { openingType: p.opening.type } : null,
        variants: (p.variants ?? []).map((v) => ({ id: v.id, available: true, priceDelta: v.delta, name: v.name })),
        currentValidatedAsset: p.kind === 'OBJECT' ? { version: p.assetVersion } : null,
        surface: p.surface ? {
          productId: p.id, targets: p.surface.targets, priceUnit: p.surface.unit, repeatWidth: 0.6, repeatHeight: 0.6, colorMapUrl: p.surface.unit === 'LITRE' ? null : 'maps/c.jpg',
          normalMapUrl: null, roughnessMapUrl: null, paintHex: p.surface.paintHex ?? null, paintCode: null,
          coverageM2PerLitre: p.surface.unit === 'LITRE' ? 10 : null, coats: 2,
        } : null,
      }];
    }),
  };

  catalog = {
    catalogForProductIds: async (ids: Iterable<string>) => {
      const dims = new Map<string, ProductDims>();
      const priced = new Map<string, PricedProduct>();
      const fixtures = new Map<string, FixtureDims>();
      for (const pid of new Set(ids)) {
        const p = this.byId.get(pid);
        if (!p) continue;
        priced.set(pid, pricedOf(p));
        if (p.kind !== 'OBJECT') continue;
        dims.set(pid, dimsOf(p));
        fixtures.set(pid, { productId: pid, fixtureType: p.fixtureType ?? 'NONE', width: p.dims![0], depth: p.dims![1], height: p.dims![2], anchorType: p.anchor! });
      }
      return { dims, priced, recess: new Map(), fixtures };
    },
    evaluate: async (_roomId: string, scene: SceneDocument, stored: SceneDocument) => {
      const ids = [...scene.items.map((i) => i.productId)];
      const { dims, priced } = await this.catalog.catalogForProductIds([
        ...ids, ...this.products.filter((p) => p.kind === 'SURFACE' || p.opening).map((p) => p.id),
      ]);
      const validation = validateScene(this.room, scene, dims, { previousAnchors: previousAnchorsOf(stored), previousSurfaceBindings: previousSurfaceBindingsOf(stored) });
      return { validation, cost: summarizeCost(scene, priced, this.room), dims: withExternalDims(dims, scene.items) };
    },
  };
}

// ── scripted provider ───────────────────────────────────────────────────────────────────────────────────────────────────

export class FakeUsage {
  rows: AiOperationUsage['rows'] = [];
  constructor(readonly model = 'claude-haiku-5-5') {}
  add(feature: string, outcome: string, usage: { input: number; output: number } | null) {
    this.rows.push({
      feature, outcome, inputTokens: usage?.input ?? null, outputTokens: usage?.output ?? null, cacheReadTokens: usage ? 0 : null, cacheWriteTokens: usage ? 0 : null,
      costMicroUsd: usage ? aiCostMicroUsd(this.model, { inputTokens: usage.input, outputTokens: usage.output, cacheReadTokens: 0, cacheWriteTokens: 0 }) : null, durationMs: 5,
    });
  }
  operationUsage = async (_operationId: string): Promise<AiOperationUsage> => ({
    rows: this.rows, calls: this.rows.length,
    inputTokens: this.rows.reduce((n, r) => n + (r.inputTokens ?? 0), 0), outputTokens: this.rows.reduce((n, r) => n + (r.outputTokens ?? 0), 0),
    cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: this.rows.reduce((n, r) => n + (r.costMicroUsd ?? 0n), 0n), durationMs: this.rows.length * 5,
  });
}

/** A responder returns the JSON the model "wrote", or an `AiError` to simulate a provider failure of that call. */
export type Responder = (request: AiRequest<unknown>, callIndex: number) => unknown | AiError | Promise<unknown | AiError>;

/**
 * AI-15: the scripted designer-notes answer. `FakeAi` uses it whenever a test gives no `notes` responder, so a pipeline with notes on
 * never fails on a missing script. One note per kind; the pipeline sanitises and filters them like a real answer.
 */
export const notesResponder: Responder = () => ({
  notes: [
    { kind: 'COLOR_LIGHT', text: 'Açık duvarlar ve sıcak beyaz ışık odayı daha geniş gösterir; tavan armatürünü loş ayarda kullanın.' },
    // AI-16 F6: a clearance advice, never a measured distance between items (the notes prompt forbids those).
    { kind: 'LAYOUT', text: 'Kanepe ile orta sehpa arasında rahat bir geçiş, kapı önünde en az 90 cm boşluk bırakın.' },
    { kind: 'IDEA', text: 'Okuma köşesi için kanepenin yanına bir lambader eklenebilir.' },
  ],
});

/**
 * Stands in for `AiClient.generate`: runs the request's own `parse` on the scripted JSON (so the real schemas are exercised),
 * records the ledger row like the client would, and checks the invariants the real client enforces.
 */
export class FakeAi {
  readonly calls: { feature: string; request: AiRequest<unknown> }[] = [];
  private readonly counts = new Map<string, number>();
  constructor(readonly usage: FakeUsage, readonly responders: Partial<Record<string, Responder>>, readonly lease = { subject: '', renew: async () => undefined, release: async () => undefined }) {}

  generate = async <T>(request: AiRequest<T>): Promise<AiResult<T>> => {
    if (request.maxTokens > AI_TOKEN_CAPS[request.feature]) throw new AiError('AI_REQUEST_INVALID');
    if (!request.lease || !request.signal) throw new AiError('AI_REQUEST_INVALID');
    this.calls.push({ feature: request.feature, request: request as AiRequest<unknown> });
    const index = this.counts.get(request.feature) ?? 0;
    this.counts.set(request.feature, index + 1);
    const responder = this.responders[request.feature] ?? (request.feature === 'notes' ? notesResponder : undefined);
    if (!responder) throw new Error(`no responder for ${request.feature}`);
    const out = await responder(request as AiRequest<unknown>, index);
    if (out instanceof AiError) {
      this.usage.add(request.feature, out instanceof AiRefusalError ? 'refusal' : out instanceof AiTruncatedError ? 'truncated' : 'provider_error', { input: 3000, output: out instanceof AiTruncatedError ? request.maxTokens : 0 });
      throw out;
    }
    try {
      const data = request.parse(JSON.parse(JSON.stringify(out)));
      this.usage.add(request.feature, 'success', { input: 3000, output: 800 });
      return { data, callId: `call-${this.calls.length}`, model: this.usage.model, durationMs: 5 };
    } catch {
      this.usage.add(request.feature, 'invalid_output', { input: 3000, output: 800 });
      throw new AiInvalidOutputError();
    }
  };
}
