import { effectiveRoom, roomOpenings } from '@keyif/scene-engine';
import { SceneDocumentSchema } from '@keyif/scene-schema';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ProductsService } from '../../catalog/products.service';
import type { AnchorType } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { DesignsService } from '../../rooms/designs.service';
import { CANDIDATE_MAX_LIMIT, CandidateQueryService, displayText } from '../candidate-query.service';
import type { CandidateSlot, CompactCandidate } from '../candidate-query.types';
import type { AlternativesDto } from './propose.dto';
import { StoredProposalSchema, type StoredProposal } from './propose.types';

export const ALTERNATIVES_DEFAULT_LIMIT = 3;
export interface AlternativesResponse {
  alternatives: { productId: string; unitPrice: number }[];
  more: boolean;
}

const SURFACE_LAYERS = new Set(['FLOOR', 'WALL', 'CEILING']);
const OPENING_LAYERS = new Set(['DOOR', 'WINDOW']);
const PINNED_SLOT = /^p\d+$/;
const norm = (tag: string): string => displayText(tag, 40).toLowerCase();
const round2 = (v: number): number => Math.round(v * 100) / 100;

const invalid = (rule: string, field?: string): BadRequestException =>
  new BadRequestException({ code: 'VALIDATION_FAILED', message: 'This slot has no alternatives.', details: { rule, ...(field ? { field } : {}) } });

/**
 * `POST /designs/:id/ai/alternatives` (AI-06 S2): "başka öner" for one slot of a stored proposal, by code only.
 *
 * Authorisation is the caller's own receipt for `requestKey` (whose snapshot belongs to `:id`) plus `designs.owned`; there is
 * deliberately no entitlement call and no `assertUser('ai.propose')`, because that throws at allowance 0, which is exactly
 * the user who just spent their last proposal. No provider call, no `ai_calls` row, no lease, no allowance: this service has
 * no AiClient, usage or entitlement dependency. Queries are bounded: the receipt, at most two
 * `candidatesFor` (at most 5 pages each) and one tag read. The response carries product ids and prices only; the client fetches the rest with `fetchProductsBatch`.
 */
/** The bound of `AlternativesDto.exclude`. */
const ALTERNATIVES_MAX_SEEN = 40;

@Injectable()
export class AiAlternativesService {
  constructor(
    private readonly designs: DesignsService,
    private readonly candidates: CandidateQueryService,
    private readonly products: ProductsService,
    private readonly prisma: PrismaService,
  ) {}

  async alternatives(userId: string, designId: string, dto: AlternativesDto): Promise<AlternativesResponse> {
    const design = await this.designs.owned(userId, designId);
    const receipt = await this.prisma.aiProposalReceipt.findUnique({ where: { userId_requestKey: { userId, requestKey: dto.requestKey } } });
    const parsed = receipt ? StoredProposalSchema.safeParse(receipt.proposalJson) : null;
    if (!receipt || !parsed?.success || parsed.data.designId !== designId) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Proposal not found.' });
    }
    const proposal = parsed.data;

    if (PINNED_SLOT.test(dto.slotId)) {
      throw new BadRequestException({ code: 'SLOT_PINNED', message: 'A product you chose yourself has no alternatives.', details: { slotId: dto.slotId } });
    }
    const slot = proposal.slots.find((s) => s.slotId === dto.slotId);
    if (!slot) throw invalid('SLOT_UNKNOWN', 'slotId');
    if (slot.productId === null || slot.unitPrice === null) throw invalid('SLOT_EMPTY', 'slotId');
    const currentId = slot.productId;
    const current = slot.unitPrice;

    const limit = dto.limit ?? ALTERNATIVES_DEFAULT_LIMIT;
    const priceMin = Math.round(0.5 * current);
    const priceMax = dto.maxUnitPrice ?? round2(1.5 * current);
    // LV-8 ADR-1 §3.4: the fit of an alternative is judged against the room as designed (the stored scene's layer).
    const room = effectiveRoom(await this.designs.roomDocument(design.roomId), SceneDocumentSchema.parse(design.scene));
    const query = this.querySlot(proposal, slot, priceMin, priceMax, room);

    // Left out by the query itself: it reads at most 20 rows, which the products already shown would otherwise fill.
    const exclude = dto.exclude?.length ? { exclude: [...dto.exclude, currentId] } : {};
    // A cap below the lower window edge cannot match anything in the window.
    const [found, currentTags] = await Promise.all([
      priceMax < priceMin ? null : this.candidates.candidatesFor(query.slot, { room, limit: CANDIDATE_MAX_LIMIT, ...exclude, ...query.opening }),
      this.products.aiCandidateTagsByIds([currentId]),
    ]);

    const skip = new Set<string>([...(dto.exclude ?? []), currentId]);
    const wanted = new Set([...proposal.summary.style, ...(currentTags[0]?.styleTags ?? [])].map(norm));
    const rank = (candidates: readonly CompactCandidate[]) => candidates
      .filter((c) => !skip.has(c.id))
      .map((c) => ({ c, score: this.overlap(c, wanted), gap: Math.abs(c.price - current) }))
      .sort((a, b) => b.score - a.score || a.gap - b.gap || (a.c.id < b.c.id ? -1 : a.c.id > b.c.id ? 1 : 0));
    const ranked = rank(found?.candidates ?? []);
    // GENEL-29: the window keeps the first choice near the current price (the listing is cheapest first and bounded). Once it has nothing left for a
    // further answer, the products under it follow, read over their whole price range, so "cheaper" is not cut off at half the price.
    if (ranked.length <= limit) {
      const { priceMin: _window, ...below } = query.slot;
      const cheaper = await this.candidates.candidatesFor({ ...below, priceMax: Math.min(priceMax, priceMin) },
        { room, limit: CANDIDATE_MAX_LIMIT, pricing: 'SPREAD', ...exclude, ...query.opening });
      for (const { c } of ranked) skip.add(c.id);
      ranked.push(...rank(cheaper.candidates));
    }
    const shown = ranked.slice(0, limit);
    // The client sends back the last `ALTERNATIVES_MAX_SEEN` ids only: with more than that shown, a further query would offer the first ones again.
    const remembered = (dto.exclude?.length ?? 0) + shown.length <= ALTERNATIVES_MAX_SEEN;
    return {
      alternatives: shown.map(({ c }) => ({ productId: c.id, unitPrice: c.price })),
      more: remembered && (ranked.length > limit || (found !== null && found.candidates.length >= CANDIDATE_MAX_LIMIT && found.truncated)),
    };
  }

  private overlap(candidate: CompactCandidate, wanted: ReadonlySet<string>): number {
    return new Set(candidate.style.map(norm).filter((t) => wanted.has(t))).size;
  }

  /**
   * The catalogue slot for a proposal slot. `style/colour/material` stay empty (they would be hard filters; they only rank
   * here) and `anchorType` is the slot's first placed item's anchor, so the client's trial swap rarely disables a card.
   */
  private querySlot(
    proposal: StoredProposal, slot: StoredProposal['slots'][number], priceMin: number, priceMax: number,
    room: Parameters<typeof roomOpenings>[0],
  ): { slot: CandidateSlot; opening: { openingId?: string; openingKind?: 'DOOR' | 'WINDOW' } } {
    const base = {
      slotId: slot.slotId, category: slot.category, style: [], colour: [], material: [], priceMax, priceMin,
      ...(proposal.summary.roomType ? { roomType: proposal.summary.roomType } : {}),
    };
    if (SURFACE_LAYERS.has(slot.layer)) {
      const surfaceTarget = slot.target?.surfaceTarget;
      if (!surfaceTarget) throw invalid('NO_TARGET', 'slotId');
      return { slot: { ...base, kind: 'SURFACE', surfaceTarget }, opening: {} };
    }
    if (OPENING_LAYERS.has(slot.layer)) {
      const openingId = slot.target?.openingId;
      if (!openingId) throw invalid('NO_TARGET', 'slotId');
      const openingKind = slot.layer as 'DOOR' | 'WINDOW';
      // The room may have changed since the proposal; a vanished opening is a 400, not an internal error.
      if (!roomOpenings(room).some((o) => o.id === openingId && o.type === openingKind)) throw invalid('OPENING_GONE', 'slotId');
      return { slot: { ...base, kind: 'OBJECT' }, opening: { openingId, openingKind } };
    }
    const firstItem = slot.itemIds[0];
    const anchor: AnchorType | undefined = firstItem ? proposal.scene.items.find((i) => i.id === firstItem)?.anchor : undefined;
    return { slot: { ...base, kind: 'OBJECT', ...(anchor ? { anchorType: anchor } : {}) }, opening: {} };
  }
}
