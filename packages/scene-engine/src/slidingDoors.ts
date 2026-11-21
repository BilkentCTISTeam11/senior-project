/**
 * CV2-16g1b-1a-ii (spec `CV2-16g1b-sliding-doors.md` rev 2, sections 2.1, 2.6, 2.7, 9.9): the pure rules of a sliding door product that
 * several engine modules share: the hole it cuts, which side it stacks to and the free wall it needs there. Leaf only (`geometry.ts`,
 * `openingProducts.ts`, `validation.ts` import from here); it imports nothing but types.
 */
import type { WallSpan } from './openings';

/** A pocket door's cassette needs this much wall depth (m): leaf 40 mm, clearances and boards. Interior architect confirms (spec section 8 Q6). */
export const POCKET_MIN_WALL_DEPTH = 0.125;
/** Free wall kept beyond a stacked leaf (m): the nearest sibling opening or the wall end. */
export const SLIDE_RUN_MARGIN = 0.02;
/** A SURFACE (barn) rail bar stands this far (m) above the leaf's top, and so above `outer.height`. */
export const SURFACE_RAIL_TOP = 0.008;
/** A POCKET leaf's pull edge stays this far (m) inside the hole, so travel = `outer.w - POCKET_PULL_KEEP`. */
export const POCKET_PULL_KEEP = 0.04;
/** The SURFACE clearance strip is this much (m) deeper than the leaf's `slideDepth` (hardware, finger room). */
export const SLIDE_STRIP_EXTRA = 0.02;

export type SlideMode = 'SURFACE' | 'POCKET' | 'IN_FRAME';
export type SlideSide = 'LEFT' | 'RIGHT';

/** What the hole of a product reads from its opening spec (a subset of `OpeningFitSpec` / `ProductDims.openingSpec`). */
export interface SlideHoleSpec {
  slideMode?: SlideMode | null;
  clearWidth?: number | null;
  clearHeight?: number | null;
}

/**
 * The wall hole a product is fitted into (spec section 2.6). The ONE code path that reads `clear_*` as the hole: SURFACE (a barn leaf that
 * overhangs the hole, so the hole is the spec's clear size); every other product (hinged, window, POCKET, IN_FRAME, NULL mode) has its hole
 * at the outer (frame-inclusive) size, and `clear_*` stays display and sort only. A SURFACE spec without a positive clear size falls back to
 * the outer size (the DB CHECK forbids it; stale data stays defined).
 */
export function openingHoleOf(
  spec: SlideHoleSpec | null | undefined,
  outer: { width: number; height: number },
): { width: number; height: number } {
  if (spec?.slideMode === 'SURFACE' && (spec.clearWidth ?? 0) > 0 && (spec.clearHeight ?? 0) > 0)
    return { width: spec.clearWidth as number, height: spec.clearHeight as number };
  return { width: outer.width, height: outer.height };
}

/** The mode a SLIDING spec reads as, null for every other operation and for a NULL mode (today's behaviour). */
export function slideModeOfSpec(spec: { operation: string; slideMode?: SlideMode | null } | null | undefined): SlideMode | null {
  return spec?.operation === 'SLIDING' ? (spec.slideMode ?? null) : null;
}

/**
 * The side (seen from the room, as for hinges) a sliding leaf stacks to: INWARD/OUTWARD_LEFT/RIGHT stand for "stacks left/right"; with no
 * side set, the product's `stackHint`, else LEFT (every g1b model is authored stack-left).
 */
export function slideSideOf(swing: string, stackHint?: 'LEFT' | 'RIGHT' | null): SlideSide {
  return swing.endsWith('RIGHT') ? 'RIGHT' : swing.endsWith('LEFT') ? 'LEFT' : stackHint === 'RIGHT' ? 'RIGHT' : 'LEFT';
}

/**
 * CV2-16g1b-1c (spec section 2.8, 9.10): the face of an INTERIOR wall a sliding leaf is mounted on. Only a SURFACE (barn) leaf has a face
 * choice, and only on an interior wall: `OUTWARD_*` is face 1 (`interiorWallFaces(host)[1]`), every other swing is face 0. LEFT/RIGHT stays
 * "seen from face 0" (the along-wall side, as for hinges), whichever face the leaf hangs on. POCKET and IN_FRAME sit in the wall's thickness
 * and an outer wall has one room face, so for them the answer is always 0.
 */
export function slideFaceOf(swing: string, mode: SlideMode | null, interior: boolean): 0 | 1 {
  return interior && mode === 'SURFACE' && swing.startsWith('OUTWARD') ? 1 : 0;
}

/** SURFACE and POCKET stack the leaf into the wall beside the hole, so they need free wall there; IN_FRAME and NULL do not. */
export function slideNeedsRun(mode: SlideMode | null): boolean {
  return mode === 'SURFACE' || mode === 'POCKET';
}

/**
 * The free wall (m) beyond the hole on `side`, up to the wall end or the nearest sibling opening on that side (a sibling is on the side its
 * centre lies on). Negative when a sibling reaches into the hole's side. No margin is subtracted.
 */
export function slideRunBeyond(
  side: SlideSide,
  hole: { offset: number; width: number },
  wallLength: number,
  siblings: readonly WallSpan[],
): number {
  const centre = hole.offset + hole.width / 2;
  if (side === 'LEFT') {
    const limit = Math.max(0, ...siblings.filter((s) => s.offset + s.width / 2 < centre).map((s) => s.offset + s.width));
    return hole.offset - limit;
  }
  const limit = Math.min(wallLength, ...siblings.filter((s) => s.offset + s.width / 2 >= centre).map((s) => s.offset));
  return limit - (hole.offset + hole.width);
}

/** Whether a leaf of outer width `leafWidth` has the free run (plus `SLIDE_RUN_MARGIN`) beyond the hole on `side`. */
export function slideStackSpace(
  side: SlideSide,
  hole: { offset: number; width: number },
  leafWidth: number,
  wallLength: number,
  siblings: readonly WallSpan[],
): boolean {
  return slideRunBeyond(side, hole, wallLength, siblings) - SLIDE_RUN_MARGIN >= leafWidth - 1e-6;
}
