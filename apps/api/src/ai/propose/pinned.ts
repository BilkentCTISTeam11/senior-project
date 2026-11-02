import type { RoomDocument } from '@keyif/scene-schema';
import type { CompactCandidate, PinnedResult } from '../candidate-query.types';
import { proposalTotal, type Pick } from './budget';
import { AiProposalFailedException } from './propose.errors';
import type { PlanSlot } from './slots';
import { layerOf } from './vocabulary';

export interface PinnedProduct { id: string; categorySlug: string; candidate: CompactCandidate }

/**
 * Turns `CandidateQueryService.pinnedFor` results into usable pinned products or refuses the request before any provider
 * call: an unusable id (never silently dropped) is `PINNED_UNUSABLE`, a pinned total above the band is `PINNED_OVER_BUDGET`.
 */
export function resolvePinned(results: readonly PinnedResult[], roomId: string, room: RoomDocument, band: { max: number } | null): PinnedProduct[] {
  const bad = results.flatMap((r) => ('reject' in r ? [{ id: r.id, reason: r.reject }] : []));
  if (bad.length) throw new AiProposalFailedException('PINNED_UNUSABLE', { products: bad });
  const pinned = results.flatMap((r) => ('candidate' in r ? [{ id: r.id, categorySlug: r.categorySlug, candidate: r.candidate }] : []));
  const total = proposalTotal(roomId, room, pinned.map((p, i) => pinnedPick(p, i))).total;
  if (band && total > band.max + 1e-9) throw new AiProposalFailedException('PINNED_OVER_BUDGET', { pinnedTotal: total, max: band.max });
  return pinned;
}

/** A pinned product is its own one-candidate slot `p<i+1>`: never asked, never downgraded, counted against the band. */
export function pinnedPick(p: PinnedProduct, index: number): Pick {
  const slot: PlanSlot = {
    slotId: `p${index + 1}`, category: p.categorySlug, kind: 'OBJECT', layer: layerOf(p.categorySlug), count: 1, priority: 5, mustHave: true, named: true,
    pinnedProductId: p.id,
  };
  return { slot, candidates: [p.candidate], candidateIndex: 0, variantIndex: null, pinned: true };
}
