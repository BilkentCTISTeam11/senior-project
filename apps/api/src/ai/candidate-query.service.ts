import { openingHoleOf, productDimsOf, roomOpenings } from '@keyif/scene-engine';
import { RoomDocumentSchema, type RoomDocument } from '@keyif/scene-schema';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ProductSort, type ProductQueryDto } from '../catalog/dto/product-query.dto';
import { availabilityOf } from '../catalog/seo-pages';
import { surfaceSpecProblem } from '../catalog/surface-spec';
import { ProductsService } from '../catalog/products.service';
import { RoomType } from '../generated/prisma/client';
import { fitsRoomAndMax, openingFits, withinResizeCaps } from './candidate-fit';
import { plausibleForCategory } from './candidate-plausibility';
import type { CandidateContext, CandidateResult, CandidateSlot, CompactCandidate, PinnedResult } from './candidate-query.types';
import { spreadByPrice } from './price-spread';
import { AiError } from './ai.errors';
import { catalogRoomType } from '../catalog/catalog-room-type';

export const CANDIDATE_PAGE_SIZE = 60;
export const CANDIDATE_MAX_PAGES = 5;
export const CANDIDATE_DEFAULT_LIMIT = 10;
export const CANDIDATE_MAX_LIMIT = 20;
export const CANDIDATE_MAX_VARIANTS = 8;
const NAME_MAX = 120;
const TAG_MAX = 40;
const TAGS_MAX = 8;
/**
 * AI-07 E6d: colour tags are kept up to this many so the pipeline can tell whether a chosen product meets a colour wish from all
 * of its tags (the DB filter matches the full array); the selection prompt still shows at most `TAGS_MAX` (`candidateRow`).
 */
export const COLOUR_TAGS_MAX = 32;

/** The only catalogue categories whose products are door/window frames; neither has descendants in the seed tree. */
export const OPENING_CATEGORY_KIND: Readonly<Record<string, 'DOOR' | 'WINDOW'>> = { kapi: 'DOOR', pencere: 'WINDOW' };

const size = z.number().finite().positive();
const tags = z.array(z.string().min(1).max(TAG_MAX)).max(TAGS_MAX);
const slotSchema = z.object({
  slotId: z.string().min(1).max(80),
  category: z.string().min(1).max(80).refine((c) => !c.includes(',') && c.trim() === c, 'one slug'),
  kind: z.enum(['OBJECT', 'SURFACE']),
  surfaceTarget: z.enum(['FLOOR', 'WALL', 'CEILING']).optional(),
  anchorType: z.enum(['FLOOR', 'WALL', 'CEILING', 'SURFACE']).optional(),
  roomType: z.enum(Object.values(RoomType) as [RoomType, ...RoomType[]]).optional(),
  style: tags,
  colour: tags,
  material: tags,
  priceMax: z.number().finite().nonnegative(),
  priceMin: z.number().finite().nonnegative().optional(),
  maxDims: z.object({ width: size, depth: size, height: size }).strict().optional(),
}).strict();
const contextSchema = z.object({
  openingId: z.string().min(1).max(200).optional(),
  openingKind: z.enum(['DOOR', 'WINDOW']).optional(),
  limit: z.number().int().min(1).max(CANDIDATE_MAX_LIMIT).optional(),
  exclude: z.array(z.string().max(200)).max(100).optional(),
  diagnostics: z.enum(['FULL', 'NONE']).optional(),
  openingFit: z.enum(['TOLERANCE', 'ANY_SIZE']).optional(),
  pricing: z.enum(['CHEAPEST', 'SPREAD']).optional(),
});

const invalid = (): never => {
  throw new AiError('AI_SLOT_INVALID');
};

type EditorProduct = Awaited<ReturnType<ProductsService['editorBatch']>>[number];
type Tags = { materials: string[]; colours: string[]; styleTags: string[]; stock: number | null; leadTimeDays: number | null };
type Verdict = { candidate: CompactCandidate } | { reject: 'unusable' | 'fit' };

/**
 * Vendor-authored text that will sit in a model prompt. NFKC folds look-alike forms, format characters (zero-width,
 * bidi overrides, soft hyphen, BOM, Unicode "tag" characters) and unpaired surrogates are dropped, control characters
 * and newlines become spaces, whitespace is collapsed, and the cut is by code point so a pair is never split.
 */
export function displayText(value: string, max: number): string {
  const clean = value.normalize('NFKC')
    .replace(/[\p{Cf}\p{Cs}]/gu, '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const points = Array.from(clean);
  return points.length > max ? points.slice(0, max).join('').trimEnd() : clean;
}
const clampTags = (values: readonly string[], max = TAGS_MAX): string[] =>
  values.map((v) => displayText(v, TAG_MAX)).filter((v) => v !== '').slice(0, max);
const money = (v: number): number => Math.round(v * 100) / 100;
const mm = (v: number): number => Math.round(v * 1000) / 1000;

/**
 * AI-14 review S1: the pages a `SPREAD` query reads, 1-based: every page when the listing has at most `CANDIDATE_MAX_PAGES`,
 * else `CANDIDATE_MAX_PAGES` pages evenly over all `ceil(total / CANDIDATE_PAGE_SIZE)` (first and last included).
 */
export function spreadPages(total: number): number[] {
  const count = Math.max(1, Math.ceil(total / CANDIDATE_PAGE_SIZE));
  if (count <= CANDIDATE_MAX_PAGES) return Array.from({ length: count }, (_, i) => i + 1);
  const steps = CANDIDATE_MAX_PAGES - 1;
  return [...new Set(Array.from({ length: CANDIDATE_MAX_PAGES }, (_, k) => Math.round((k * (count - 1)) / steps) + 1))];
}

@Injectable()
export class CandidateQueryService {
  constructor(private readonly products: ProductsService) {}

  /** Bounded, public, usable catalogue choices for one slot. Never relaxes a filter when nothing matches. */
  async candidatesFor(slotInput: CandidateSlot, ctxInput: CandidateContext): Promise<CandidateResult> {
    const { slot, room, limit, opening, diagnostics, anySize, spread, exclude } = this.validate(slotInput, ctxInput);
    const base: ProductQueryDto = {
      kind: slot.kind,
      category: slot.category,
      priceMax: slot.priceMax,
      ...(slot.priceMin !== undefined ? { priceMin: slot.priceMin } : {}),
      sort: ProductSort.PRICE_ASC,
      pageSize: CANDIDATE_PAGE_SIZE,
      ...(slot.kind === 'OBJECT' ? { has3d: true } : {}),
      ...(slot.surfaceTarget ? { surfaceTarget: slot.surfaceTarget } : {}),
      ...(slot.roomType ? { roomType: catalogRoomType(slot.roomType) as RoomType } : {}),
      ...(slot.anchorType ? { anchorType: slot.anchorType } : {}),
      ...(slot.style.length ? { style: slot.style } : {}),
      ...(slot.colour.length ? { colour: slot.colour } : {}),
      ...(slot.material.length ? { material: slot.material } : {}),
    };

    const candidates: CompactCandidate[] = [];
    const seen = new Set<string>(exclude);
    let examined = 0;
    let total = 0;
    let unusable = 0;
    let fit = 0;

    // AI-07 E6f: the any-size query reads every page (bounded) and keeps the frames NEAREST to the opening, not the cheapest.
    // AI-14: `SPREAD` picks across the price range at the end. Review S1: it reads page 1 and then at most
    // `CANDIDATE_MAX_PAGES` pages stratified over the whole listing (`spreadPages`, from page 1's total), so the top of a long
    // price range is seen too and the query count stays bounded. Deterministic: the listing order is price, created_at DESC, id.
    const enough = () => !anySize && !spread && candidates.length >= limit;
    let pages: number[] = Array.from({ length: CANDIDATE_MAX_PAGES }, (_, i) => i + 1);
    for (let at = 0; at < pages.length && !enough(); at++) {
      const page = pages[at]!;
      // S-8: facets are never used here, and the total is only needed once; later pages skip both aggregate queries.
      const listed = await this.products.list({ ...base, page }, { skipFacets: true, skipCount: page > 1 });
      if (page === 1) {
        total = listed.total;
        if (spread && !anySize) pages = spreadPages(total);
      }
      if (listed.items.length === 0) break;
      const ids = [...new Set(listed.items.map((i) => i.id))].filter((id) => !seen.has(id));
      const [rows, tagRows] = ids.length
        ? await Promise.all([this.products.editorBatch(ids), this.products.aiCandidateTagsByIds(ids)])
        : [[], []];
      const rowById = new Map(rows.map((r) => [r.id, r]));
      const tagById = new Map(tagRows.map((t) => [t.id, t]));

      for (const item of listed.items) {
        if (enough()) break;
        examined++;
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        const row = rowById.get(item.id);
        const tagRow = tagById.get(item.id);
        const verdict: Verdict = row && tagRow ? this.evaluate(row, tagRow, slot, room, opening, anySize) : { reject: 'unusable' };
        if ('candidate' in verdict) candidates.push(verdict.candidate);
        else if (verdict.reject === 'fit') fit++;
        else unusable++;
      }
      if (listed.items.length < CANDIDATE_PAGE_SIZE) break;
    }

    if (anySize && opening) {
      const distance = (c: CompactCandidate) => {
        const [w, h] = c.kind === 'OBJECT' && c.opening ? c.opening.frameSizeM : [Infinity, Infinity];
        return Math.round((Math.abs(w - opening.width) + Math.abs(h - opening.height)) * 1000);
      };
      candidates.sort((a, b) => distance(a) - distance(b) || a.price - b.price || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      candidates.splice(limit);
    }
    if (spread) candidates.splice(0, candidates.length, ...spreadByPrice(candidates, limit));
    const result: CandidateResult = { slotId: slot.slotId, candidates, scanned: examined, truncated: examined < total };
    if (candidates.length === 0) {
      result.emptyReason = examined === 0 ? 'NO_MATCH' : fit > 0 ? 'NO_FIT' : unusable > 0 ? 'NO_USABLE_ASSET' : 'NO_MATCH';
      // Diagnostics only (the result stays empty): one cheap count without the price window tells a missing category from a window miss.
      if (result.emptyReason === 'NO_MATCH' && diagnostics === 'FULL') {
        result.emptyCause = await this.anyAtAnyPrice(base) ? 'PRICE_WINDOW' : 'CATEGORY_EMPTY';
        // AI-07 E5 diagnostic: a category that is empty only because of the roomType filter (a bed in a studio) is told apart from a truly empty one.
        if (result.emptyCause === 'CATEGORY_EMPTY' && base.roomType) {
          const { roomType: _roomType, ...withoutRoomType } = base;
          if (await this.anyAtAnyPrice(withoutRoomType)) result.hiddenByRoomType = true;
        }
      }
    }
    return result;
  }

  /** True when the query's other filters match at least one public product if the price window is dropped. */
  private async anyAtAnyPrice(base: ProductQueryDto): Promise<boolean> {
    const { priceMin: _priceMin, priceMax: _priceMax, ...unpriced } = base;
    const listed = await this.products.list({ ...unpriced, page: 1, pageSize: 1 }, { skipFacets: true });
    return listed.total > 0;
  }

  /**
   * AI-04: the same compact rows for specific, user-chosen products, under the same eligibility rules but without a price
   * ceiling. Only OBJECT, non-opening, non-bundle products are usable in v1 (a SURFACE needs a target and a door/window an
   * opening); everything else, and anything unavailable or without a validated asset, comes back as a reject reason.
   */
  async pinnedFor(productIds: readonly string[], roomInput: RoomDocument): Promise<PinnedResult[]> {
    // raw-room: no scene reaches this reader; its callers (propose, alternatives) pass `effectiveRoom(room, scene)`, which is plain room data here
    const room = RoomDocumentSchema.parse(roomInput);
    const ids = [...new Set(productIds)];
    if (ids.length === 0) return [];
    const [rows, tagRows] = await Promise.all([this.products.editorBatch(ids), this.products.aiCandidateTagsByIds(ids)]);
    const rowById = new Map(rows.map((r) => [r.id, r]));
    const tagById = new Map(tagRows.map((t) => [t.id, t]));
    const slot = {
      slotId: 'pinned', category: 'pinned', kind: 'OBJECT' as const, style: [], colour: [], material: [],
      priceMax: Number.MAX_SAFE_INTEGER,
    };
    // A repeated id is a quantity: it is looked up once and answered once per requested entry, in request order.
    const verdictOf = (id: string): PinnedResult => {
      const row = rowById.get(id);
      const tagRow = tagById.get(id);
      if (!row || !tagRow || !row.available) return { id, reject: 'NOT_AVAILABLE' };
      if (row.kind !== 'OBJECT' || row.isBundle || row.opening !== null) return { id, reject: 'UNSUPPORTED_KIND' };
      const verdict = this.evaluate(row, tagRow, slot, room, undefined, false, true);
      if ('candidate' in verdict) return { id, candidate: verdict.candidate, categorySlug: row.categorySlug };
      return { id, reject: verdict.reject === 'fit' ? 'NO_FIT' : 'NO_USABLE_ASSET' };
    };
    const byId = new Map(ids.map((id) => [id, verdictOf(id)]));
    return productIds.map((id) => byId.get(id)!);
  }

  private validate(slotInput: CandidateSlot, ctxInput: CandidateContext) {
    const slotParsed = slotSchema.safeParse(slotInput);
    const ctxParsed = contextSchema.safeParse(ctxInput ?? {});
    // raw-room: same as `pinnedFor`; the context's room is already the designed room when the caller has a scene
    const roomParsed = RoomDocumentSchema.safeParse(ctxInput?.room);
    if (!slotParsed.success || !ctxParsed.success || !roomParsed.success) return invalid();
    const slot = slotParsed.data;
    const ctx = ctxParsed.data;
    const room: RoomDocument = roomParsed.data;

    if (slot.kind === 'SURFACE') {
      if (!slot.surfaceTarget || slot.anchorType || slot.maxDims || ctx.openingId || ctx.openingKind) return invalid();
    } else if (slot.surfaceTarget) return invalid();

    const categoryKind = OPENING_CATEGORY_KIND[slot.category];
    if ((ctx.openingId === undefined) !== (ctx.openingKind === undefined)) return invalid();
    if (categoryKind && (ctx.openingKind !== categoryKind)) return invalid();
    let opening: { kind: 'DOOR' | 'WINDOW'; width: number; height: number } | undefined;
    // AI-07 E6f: the any-size query only makes sense for a door/window slot.
    if (ctx.openingFit === 'ANY_SIZE' && ctx.openingId === undefined) return invalid();
    if (ctx.openingId !== undefined && ctx.openingKind !== undefined) {
      if (slot.kind !== 'OBJECT') return invalid();
      const found = roomOpenings(room).find((o) => o.id === ctx.openingId);
      if (!found || found.type !== ctx.openingKind) return invalid();
      opening = { kind: ctx.openingKind, width: found.width, height: found.height };
    }
    return {
      slot, room, opening, limit: ctx.limit ?? CANDIDATE_DEFAULT_LIMIT, diagnostics: ctx.diagnostics ?? 'FULL', anySize: ctx.openingFit === 'ANY_SIZE',
      spread: ctx.pricing === 'SPREAD' && ctx.openingFit !== 'ANY_SIZE',
      exclude: ctx.exclude ?? [],
    };
  }

  private evaluate(
    p: EditorProduct,
    tagRow: Tags,
    slot: z.infer<typeof slotSchema>,
    room: RoomDocument,
    opening: { kind: 'DOOR' | 'WINDOW'; width: number; height: number } | undefined,
    anySize = false,
    /** The user named this product: it is not a suggestion, so a missing price or stock does not refuse it. */
    chosen = false,
  ): Verdict {
    const unusable: Verdict = { reject: 'unusable' };
    if (!p.available || p.kind !== slot.kind || p.currency !== 'TRY' || p.isBundle) return unusable;
    // GENEL-29: a price of 0 means "no price"; without variants the product's own stock decides, by the rule of the public pages (untracked and made to
    // order stay). With variants their `available` flag decides, in `variantsOf`.
    if (!chosen && (p.price <= 0 || (p.variants.length === 0 && availabilityOf([{ available: true, stock: tagRow.stock, leadTimeDays: tagRow.leadTimeDays }]) === 'OutOfStock'))) return unusable;
    if (!Number.isFinite(p.price) || p.price < 0 || p.price > slot.priceMax || (slot.priceMin !== undefined && p.price < slot.priceMin)) return unusable;

    const name = displayText(p.name, NAME_MAX);
    if (name === '') return unusable;
    const variants = this.variantsOf(p, slot.priceMax, chosen);
    if (!variants) return unusable;
    const common = {
      id: p.id,
      name,
      price: money(p.price),
      currency: 'TRY' as const,
      style: clampTags(tagRow.styleTags),
      colour: clampTags(tagRow.colours, COLOUR_TAGS_MAX),
      material: clampTags(tagRow.materials),
      variants: variants.emitted,
      variantsTruncated: variants.truncated,
    };

    if (slot.kind === 'SURFACE') {
      const surface = p.surface;
      const target = slot.surfaceTarget;
      if (!surface || !target || !surface.targets.includes(target) || surfaceSpecProblem(surface, true) !== null) return unusable;
      return {
        candidate: {
          ...common,
          kind: 'SURFACE',
          target,
          priceUnit: surface.priceUnit,
          coverageM2PerLitre: surface.coverageM2PerLitre ?? null,
          coats: surface.coats,
          repeatM: [mm(surface.repeatWidth), mm(surface.repeatHeight)],
          paintHex: surface.paintHex ?? null,
        },
      };
    }

    const current = p.currentValidatedAsset;
    if (!current || typeof current.glbUrl !== 'string' || current.glbUrl.trim() === '') return unusable;
    // A door/window product only ever answers a slot that names its opening, and vice versa.
    if ((p.opening !== null) !== (opening !== undefined)) return unusable;

    // 66-E: no `drapeEnabled`, so these are the flat dims. The AI path (existing-suggestions and fresh candidates) validates a scene that
    // may hold a draped or folded duvet with flat dims on both the baseline and the candidate side, so the two issue sets stay consistent.
    const dims = productDimsOf({ ...p, asset: current, currentValidatedAsset: current });
    if (!fitsRoomAndMax(dims, room, slot.maxDims)) return { reject: 'fit' };
    if (!opening && !plausibleForCategory(slot.category, dims)) return unusable;
    const hole = opening && p.opening ? openingHoleOf(p.opening, p) : undefined;
    if (opening && p.opening && hole) {
      if (p.opening.openingType !== opening.kind) return { reject: 'fit' };
      // AI-07 E6f: `ANY_SIZE` skips only the size tolerance (the nearest-size suggestion); type, room fit, asset and price stay.
      // CV2-16g1b-1a-ii: the product's HOLE (`openingHoleOf`: the clear size of a barn leaf, the outer size of everything else) is what an opening is fitted to.
      if (!anySize && !openingFits(hole, opening)) return { reject: 'fit' };
      if (anySize && !withinResizeCaps(hole, opening)) return { reject: 'fit' };
    }
    return {
      candidate: {
        ...common,
        kind: 'OBJECT',
        dimsM: [mm(dims.width), mm(dims.depth), mm(dims.height)],
        anchorType: dims.anchorType,
        allowedAnchors: dims.allowedAnchors ?? [dims.anchorType],
        assetVersion: current.version,
        ...(opening && p.opening && hole ? { opening: { type: opening.kind, frameSizeM: [mm(hole.width), mm(hole.height)] as [number, number] } } : {}),
      },
    };
  }

  /** null = the product defines variants but none is choosable within the ceiling (omit it). */
  private variantsOf(p: EditorProduct, priceMax: number, chosen: boolean) {
    if (p.variants.length === 0) return { emitted: [], truncated: false };
    const usable = p.variants
      .filter((v) => v.available)
      .map((v) => ({ id: v.id, name: displayText(v.name, NAME_MAX), price: money(p.price + v.priceDelta) }))
      .filter((v) => v.name !== '' && Number.isFinite(v.price) && (chosen ? v.price >= 0 : v.price > 0) && v.price <= priceMax + 1e-9)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (usable.length === 0) return null;
    return { emitted: usable.slice(0, CANDIDATE_MAX_VARIANTS), truncated: usable.length > CANDIDATE_MAX_VARIANTS };
  }
}
