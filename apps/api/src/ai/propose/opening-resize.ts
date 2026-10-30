import { validateOpeningResize, validateStructureOpenings, validateStructures, wallsOf } from '@keyif/scene-engine';
import type { RoomDocument, RoomOpening } from '@keyif/scene-schema';
import { MAX_RESIZE_HEIGHT_M, MAX_RESIZE_WIDTH_M } from '../candidate-fit';
import type { CompactCandidate } from '../candidate-query.types';

export { MAX_RESIZE_HEIGHT_M, MAX_RESIZE_WIDTH_M };

/** An opening's size and its left edge along the wall (metres). */
export interface OpeningSpan { width: number; height: number; offset: number }

export type OpeningCandidate = Extract<CompactCandidate, { kind: 'OBJECT' }> & { opening: { type: 'DOOR' | 'WINDOW'; frameSizeM: [number, number] } };

export interface OpeningResizeOption { candidate: OpeningCandidate; from: OpeningSpan; to: OpeningSpan }

const mm = (v: number): number => Math.round(v * 1000) / 1000;
const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, v));
const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isOpeningCandidate = (c: CompactCandidate): c is OpeningCandidate => c.kind === 'OBJECT' && c.opening !== undefined;

/**
 * The resized opening for one product: its frame size, re-centred on the old opening (so a wider window does not run off its
 * wall) and kept on the wall, the sill unchanged. Null when the room would refuse it: the editor's resize rules
 * (`validateOpeningResize`: range, wall length, ceiling, siblings) or the checks `PATCH /rooms/:id` runs on the whole room
 * (`validateStructures`: a column or interior wall in front of the opening; `validateStructureOpenings`).
 */
export function resizedOpeningFor(product: { width: number; height: number }, opening: RoomOpening, room: RoomDocument): OpeningSpan | null {
  const wall = wallsOf(room.floorPolygon)[opening.wallIndex];
  if (!wall) return null;
  const width = mm(product.width);
  const height = mm(product.height);
  const centred = clamp(mm(opening.offset + (opening.width - width) / 2), 0, Math.max(0, wall.length - width));
  const to: OpeningSpan = { width, height, offset: centred };
  const siblings = room.openings.filter((o) => o.id !== opening.id && o.wallIndex === opening.wallIndex);
  const problem = validateOpeningResize({
    offset: to.offset, width, height, sillHeight: opening.sillHeight, wallLength: wall.length, ceilingHeight: room.ceilingHeight, siblings,
  });
  if (problem) return null;
  const resized: RoomDocument = { ...room, openings: room.openings.map((o) => (o.id === opening.id ? { ...o, ...to } : o)) };
  if (validateStructures(resized).length > 0 || validateStructureOpenings(resized).length > 0) return null;
  return to;
}

/**
 * AI-07 E6f (owner decision 2026-10-30): when no door/window product fits an opening, the products nearest in size, best first,
 * each with the opening change it needs. Only products priced at most `maxPrice` (the band left, orchestrator default 5: the
 * filter runs BEFORE ranking, so an in-band option is offered when the nearest one is over the band), whose change stays within
 * `MAX_RESIZE_WIDTH_M` / `MAX_RESIZE_HEIGHT_M` and that the room accepts (`resizedOpeningFor`) qualify. Ranking: smallest
 * `|Δw| + |Δh|`, then the price nearest to the unit budget, then id. Pure: nothing here changes the room.
 */
export function rankOpeningProducts(
  options: readonly CompactCandidate[], opening: RoomOpening, room: RoomDocument, unitBudget: number, maxPrice = Infinity,
): OpeningResizeOption[] {
  const from: OpeningSpan = { width: opening.width, height: opening.height, offset: opening.offset };
  return options.filter(isOpeningCandidate)
    .filter((c) => c.opening.type === opening.type && c.price <= maxPrice + 1e-9)
    .flatMap((candidate) => {
      const [width, height] = candidate.opening.frameSizeM;
      const dw = Math.abs(width - opening.width);
      const dh = Math.abs(height - opening.height);
      if (dw > MAX_RESIZE_WIDTH_M + 1e-9 || dh > MAX_RESIZE_HEIGHT_M + 1e-9) return [];
      const to = resizedOpeningFor({ width, height }, opening, room);
      return to ? [{ candidate, from, to, distance: mm(dw + dh), priceGap: Math.abs(candidate.price - unitBudget) }] : [];
    })
    .sort((a, b) => a.distance - b.distance || a.priceGap - b.priceGap || byId(a.candidate.id, b.candidate.id))
    .map(({ candidate, to }) => ({ candidate, from: { ...from }, to }));
}

/** The best of `rankOpeningProducts`, or null. */
export function nearestOpeningProduct(
  options: readonly CompactCandidate[], opening: RoomOpening, room: RoomDocument, unitBudget: number, maxPrice = Infinity,
): OpeningResizeOption | null {
  return rankOpeningProducts(options, opening, room, unitBudget, maxPrice)[0] ?? null;
}
