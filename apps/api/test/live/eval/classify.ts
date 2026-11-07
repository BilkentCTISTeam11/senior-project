import type { RoomDocument } from '@keyif/scene-schema';
import type { CandidateContext, CandidateSlot } from '../../../src/ai/candidate-query.types';
import { pickCost } from '../../../src/ai/propose/budget';
import type { PlanSlot } from '../../../src/ai/propose/slots';
import { categoryKey } from './catalogue';
import type { CandidatesPort, RecordedCall } from './recorder';

/**
 * Why a slot ended `NO_MATCH`. Only `STRICT_WINDOW_ONLY` has a target of 0 (an eligible product existed inside the relaxed
 * window yet the slot found nothing: a pipeline defect). `OVER_RELAXED` and `OVER_AVAILABLE` are legitimate (widening the window
 * until junk fits is not a goal). `NO_OPENING` is a door/window slot in a room without that opening kind; `UNEXPLAINED` should
 * stay at 0 and flags a classifier gap.
 */
export const NO_MATCH_CAUSES = [
  'PHASE_TIMEOUT', 'CATEGORY_EMPTY_STATIC', 'ROOM_TYPE', 'OVER_AVAILABLE', 'OVER_RELAXED', 'STRICT_WINDOW_ONLY', 'NO_OPENING', 'UNEXPLAINED',
] as const;
export type NoMatchCause = (typeof NO_MATCH_CAUSES)[number];

const ANY_PRICE = 1e9;

export interface ClassifyInput {
  slot: Pick<PlanSlot, 'slotId' | 'category' | 'kind' | 'surfaceTarget' | 'openingId' | 'openingKind' | 'count' | 'priority' | 'mustHave' | 'layer' | 'accentWallIndex'>;
  /** Every candidates call recorded for this slot (strict first, the relaxed one second, when it ran). */
  calls: readonly RecordedCall[];
  /** The REAL `CandidateQueryService` in a run: re-calls here never duplicate its filters in hand-written SQL. */
  port: CandidatesPort;
  room: RoomDocument;
  /** The band max, the harness's proxy for the pipeline's internal `available` (the pipeline pins nothing here). */
  bandMax: number;
  emptyStatic: ReadonlySet<string>;
}

/**
 * Order: PHASE_TIMEOUT (no recorded result) -> CATEGORY_EMPTY_STATIC -> ROOM_TYPE -> OVER_AVAILABLE -> OVER_RELAXED ->
 * STRICT_WINDOW_ONLY. Re-calls go through the same `candidatesFor` the pipeline used, so room fit, asset and vendor filters stay
 * exactly the production ones.
 */
export async function classifyNoMatch(input: ClassifyInput): Promise<NoMatchCause> {
  const { slot, calls, port, room } = input;
  const last = calls.at(-1);
  if (!last || last.result.candidates.length > 0) return 'PHASE_TIMEOUT';
  if (input.emptyStatic.has(categoryKey(slot.category, slot.kind, slot.surfaceTarget))) return 'CATEGORY_EMPTY_STATIC';

  const strict = calls[0]!;
  const ctx: CandidateContext = {
    room, limit: 1, ...(slot.openingId ? { openingId: slot.openingId, openingKind: slot.openingKind } : {}),
  };
  const probe = (over: Partial<CandidateSlot>, dropRoomType = false) => {
    const { roomType: _roomType, ...rest } = strict.slot;
    return port.candidatesFor({ ...(dropRoomType ? rest : strict.slot), ...over, slotId: strict.slot.slotId }, ctx);
  };

  const anyPrice = await probe({ priceMin: 0, priceMax: ANY_PRICE });
  if (anyPrice.candidates.length === 0) {
    if (strict.slot.roomType) {
      const withoutRoomType = await probe({ priceMin: 0, priceMax: ANY_PRICE }, true);
      if (withoutRoomType.candidates.length > 0) return 'ROOM_TYPE';
    }
    return 'UNEXPLAINED';
  }

  const cheapest = anyPrice.candidates[0]!;
  const asPick = { slot: slot as PlanSlot, candidates: [cheapest], candidateIndex: 0, variantIndex: null, pinned: false } as const;
  // A surface is priced by the area it covers, so its unit price is compared through the real cost summary.
  const cost = slot.kind === 'SURFACE' ? pickCost('eval-classify', room, asPick) : cheapest.price;
  if (cost > input.bandMax + 1e-9) return 'OVER_AVAILABLE';
  const relaxed = calls.find((c) => c !== strict && (c.slot.priceMin ?? 0) === 0);
  const ceiling = (relaxed ?? strict).slot.priceMax;
  if (cheapest.price > ceiling + 1e-9) return 'OVER_RELAXED';
  return 'STRICT_WINDOW_ONLY';
}
