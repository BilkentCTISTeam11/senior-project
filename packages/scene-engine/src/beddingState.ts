/**
 * 66-E E3: the state of a draped-bedding guest on its bed: `draped` (the cover hangs over the mattress), `folded` (the folded model
 * lies at the foot) or none. Pure and host-local (the bed at the origin, rotation 0), shared by the size pick, the spots and the
 * support query. Spec `CV2-24-bedding-guests.md` rev 15 §5a.5 (state resolution) and §5a.7 (spots).
 */
import type { Footprint } from './geometry';
import { drapeOf, drapeRuleFor } from './drape';
import { softSeatFraction, softSeatSupport } from './softHost';
import type { ProductDims } from './validation';

export type BeddingState = 'draped' | 'folded';

function hostFootprint(host: Pick<ProductDims, 'width' | 'depth'>): Footprint {
  return { cx: 0, cz: 0, width: host.width, depth: host.depth, rotationY: 0 };
}

/** The head offset (m) of the rule of the member's drape version; 0 for a version or leaf without an accepted row (hand-built dims). */
export function headOffsetOf(member: Pick<ProductDims, 'categorySlug' | 'drape'>): number {
  const drape = drapeOf(member);
  return drape ? (drapeRuleFor(drape.version, member.categorySlug)?.headOffsetM ?? 0) : 0;
}

/**
 * Whether the draped model of `member` rests on `host` at the foot spot: the support footprint fits both axes (`SURFACE_OVERHANG`),
 * the hem clears the host bottom and the cover is not undersized (`softSeatSupport` with `drape`). False for a flat member or a host
 * that is not a bed or cot that lists the member's category.
 */
export function drapedFits(host: ProductDims, member: ProductDims): boolean {
  const drape = drapeOf(member);
  if (!drape) return false;
  const meta = { down: drape.down, headOffset: headOffsetOf(member) };
  const fraction = softSeatFraction(host, 'FLOOR', member, meta);
  if (fraction === null) return false;
  const width = member.width - 2 * drape.side, depth = member.depth - drape.foot;
  // Foot flush: the support foot edge at the host's +Z end, centred across.
  const guest: Footprint = { cx: 0, cz: host.depth / 2 - depth / 2, width, depth, rotationY: 0 };
  return softSeatSupport(hostFootprint(host), 0, host.height, fraction, guest, meta).supported;
}

/** Whether the folded model of `member` (its `fold` bounds) rests on `host` at the foot spot, by the same overhang rule on both axes. */
export function foldedFits(host: ProductDims, member: ProductDims): boolean {
  const fold = member.fold;
  if (!fold || !drapeOf(member)) return false;
  const fraction = softSeatFraction(host, 'FLOOR', member, { down: 0 });
  if (fraction === null) return false;
  const guest: Footprint = { cx: 0, cz: host.depth / 2 - fold.depth / 2, width: fold.width, depth: fold.depth, rotationY: 0 };
  return softSeatSupport(hostFootprint(host), 0, host.height, fraction, guest).supported;
}

/**
 * The state of a draped-bedding `member` (catalogue dims, with `drape` and `fold`) on `host`: `draped` when its draped support fits
 * (§5a.5), else `folded` when the folded footprint fits, else null (even the folded model does not fit). `force: 'folded'` skips the
 * draped test (the user's choice). A member without a drape is not a draped-bedding guest and has no state (null): the caller gates
 * on `drapeOf`.
 */
export function beddingStateOf(host: ProductDims, member: ProductDims, force?: 'folded'): BeddingState | null {
  if (!drapeOf(member)) return null;
  if (force !== 'folded' && drapedFits(host, member)) return 'draped';
  return foldedFits(host, member) ? 'folded' : null;
}
