import {
  type RoomDocument,
  type RoomOpening,
  type SceneDocument,
  type StructureOpening,
  type SwingDirection,
} from '@keyif/scene-schema';
import { validateOpeningResize, type OpeningResizeError, type WallSpan } from './openings';
import {
  openingHoleOf,
  POCKET_MIN_WALL_DEPTH,
  slideModeOfSpec,
  slideNeedsRun,
  slideFaceOf,
  slideSideOf,
  slideStackSpace,
  SURFACE_RAIL_TOP,
  type SlideSide,
} from './slidingDoors';

/**
 * Task 50-A: how far a door/window product's frame-inclusive width or height may differ from the
 * opening it replaces and still be offered as a fit. Picking it then resizes the opening to the
 * product. A real door leaf is never cut down to size, but a few centimetres of jamb lining are
 * ordinary on site.
 */
export const OPENING_PRODUCT_TOLERANCE = 0.05;

export interface OpeningProductRef {
  openingId: string;
  productId: string;
  variantId?: string;
}

/** Every opening of the room, wherever it is stored: outer walls and interior walls (50-E). */
export function roomOpenings(
  room: Pick<RoomDocument, 'openings'> & Partial<Pick<RoomDocument, 'structureOpenings'>>,
): (RoomOpening | StructureOpening)[] {
  return [...(room.openings ?? []), ...(room.structureOpenings ?? [])];
}

/**
 * The door/window products a scene fits into its room's openings. Given the room, a finish
 * whose opening no longer exists (removed since) is left out, so it is neither priced nor
 * validated.
 */
export function openingProductRefs(
  scene: Pick<SceneDocument, 'openings'>,
  room?: Pick<RoomDocument, 'openings'> & Partial<Pick<RoomDocument, 'structureOpenings'>>,
): OpeningProductRef[] {
  const ids = room ? new Set(roomOpenings(room).map((o) => o.id)) : null;
  return (scene.openings ?? []).flatMap((finish) =>
    finish.productId && (!ids || ids.has(finish.openingId))
      ? [
          {
            openingId: finish.openingId,
            productId: finish.productId,
            ...(finish.variantId ? { variantId: finish.variantId } : {}),
          },
        ]
      : [],
  );
}

export function openingProductIds(scene: Pick<SceneDocument, 'openings'>): string[] {
  return [...new Set(openingProductRefs(scene).map((r) => r.productId))];
}

/** CV2-16d0b: two sizes closer than this (1 mm) are the same size. */
const EXACT_TOLERANCE = 1e-3;

/** What `effectiveFit` needs of a product's opening spec (`ProductOpeningSpec`, CV2-16d0a); null columns mean "as before". */
export interface OpeningFitSpec {
  openingType: 'DOOR' | 'WINDOW';
  operation: 'SINGLE_LEAF' | 'DOUBLE_LEAF' | 'SLIDING' | 'FIXED' | 'TILT_TURN';
  sillHeight?: number | null;
  stackHint?: 'LEFT' | 'RIGHT' | null;
  /**
   * CV2-16g1b: the nominal clear passage, which is the HOLE for `slideMode` SURFACE only (otherwise display and sort), and how a SLIDING
   * product moves. null/absent = as before (IN_FRAME clearance). Read through `openingHoleOf` (the hole) and `slideModeOfSpec` (the mode).
   */
  clearWidth?: number | null;
  clearHeight?: number | null;
  slideMode?: 'SURFACE' | 'POCKET' | 'IN_FRAME' | null;
}

export type OpeningFitState = 'EXACT' | 'FIT' | 'RESIZE' | 'TYPE_MISMATCH';
/** Why the resize patch cannot be applied: `RANGE` is a size outside what an opening can be at all. */
export type OpeningFitBlock = 'TOO_WIDE' | 'TOO_TALL' | 'OVERLAPS' | 'RANGE' | 'NO_STACK_SPACE' | 'WALL_TOO_THIN';

/** The room around an opening; with it `effectiveFit` also checks the patch (`validateOpeningResize`). */
export interface OpeningFitContext {
  wallLength: number;
  ceilingHeight: number;
  /** Other openings already on the same wall (not this one). */
  siblings: readonly WallSpan[];
  /**
   * CV2-16g1b-1a-ii: the depth (m) of the wall the opening is cut in (an outer wall 0.1, an interior wall its `depth`). Optional: without it a
   * POCKET product is not checked for `WALL_TOO_THIN`.
   */
  wallDepth?: number;
  /**
   * CV2-16g1b-1c: the opening is cut in an INTERIOR wall. A SURFACE (barn) door there can hang on either face, `OUTWARD_*` meaning face 1
   * (`slideFaceOf`), so `effectiveFit` keeps an `OUTWARD_*` swing instead of normalising it to `INWARD_*`. Absent = an outer wall (one face).
   */
  interiorWall?: boolean;
}

export interface OpeningFit {
  state: OpeningFitState;
  /** Product minus opening, metres. */
  dWidth: number;
  dHeight: number;
  /** What picking the product changes on the opening; null when nothing would change and for `TYPE_MISMATCH`. */
  patch: {
    width: number;
    height: number;
    offset: number;
    sillHeight: number;
    swing?: SwingDirection;
  } | null;
  /** The opening has no swing / stack side yet and the product's operation needs one (`patch.swing` carries the default). */
  needsSwing: boolean;
  /** Set only with a context: the first reason `patch` is refused (the picker disables the product). */
  blocked: OpeningFitBlock | null;
  /** Present only with `blocked: 'WALL_TOO_THIN'`: the wall depth (m) a pocket door needs, so the UI can offer to thicken the wall to it. */
  minWallDepth?: number;
}

const BLOCK_OF: Record<OpeningResizeError, OpeningFitBlock> = {
  RANGE: 'RANGE',
  TOO_WIDE: 'TOO_WIDE',
  TOO_TALL: 'TOO_TALL',
  OVERLAP: 'OVERLAPS',
};

/**
 * CV2-16d0b: how a door/window product relates to an opening, and what picking it changes. Pure: a classifier and a patch builder,
 * never a render scale (the product is drawn at scale 1, the opening is resized to it).
 *
 * - `TYPE_MISMATCH` when the spec's type differs from the opening's; `EXACT` within 1 mm per axis; `FIT` within
 *   `OPENING_PRODUCT_TOLERANCE`; otherwise `RESIZE`. All of it against the product's HOLE (`openingHoleOf`): its outer size, except a SURFACE
 *   (barn) leaf, which overhangs a smaller hole (CV2-16g1b spec section 2.6).
 * - `patch` is the hole's width/height, recentred on the old opening (`offset' = clamp(offset - dWidth/2, 0, wallLength -
 *   width')`, only clamped below when no context is given), the sill, and a swing when `needsSwing` or a sliding mode normalises it.
 * - The sill (CV2-16g2a section 9, owner decision 2026-11-09): a WINDOW keeps the opening's current `sillHeight` and ignores `spec.sillHeight`
 *   (the spec value is the recommended sill, never applied on pick); a kept sill that leaves no room for the product's height under the ceiling is
 *   `blocked: TOO_TALL` through `validateOpeningResize`, never lowered silently. A DOOR takes the spec's sill when set (a balcony door: 0).
 * - `needsSwing`: a hinged operation on a door with `swing = NONE`, or a sliding product whose opening has no stack side. INWARD_LEFT /
 *   INWARD_RIGHT stand for "stacks left/right" on a sliding door (inward/outward is ignored).
 * - CV2-16g1b-1a-ii, a SLIDING product with a `slideMode` (a NULL mode is exactly as before): the patch carries `INWARD_<side>`, keeping the
 *   opening's current side (`stackHint` only when `swing = NONE`). SURFACE and POCKET stack beside the hole and need `outer.w` of free wall
 *   plus `SLIDE_RUN_MARGIN` there (with a context: the wall end or the nearest sibling); a side without it flips to the other in the same patch,
 *   and neither side is `blocked: NO_STACK_SPACE`. SURFACE also needs room for the rail bar (`sill + outer.height + SURFACE_RAIL_TOP <=
 *   ceiling`, else `TOO_TALL`). POCKET needs `wallDepth >= POCKET_MIN_WALL_DEPTH` (`blocked: WALL_TOO_THIN`, with `minWallDepth`).
 *   Block order: the resize rules, the rail height, the stack space, the wall depth.
 * - CV2-16g1b-1c: with `context.interiorWall`, a SURFACE door keeps `OUTWARD_<side>` (face 1 of the interior wall) instead of reading it as
 *   `INWARD_<side>`; LEFT/RIGHT stays "seen from face 0". POCKET, IN_FRAME and outer walls are unchanged.
 */
export function effectiveFit(
  spec: OpeningFitSpec,
  product: { width: number; height: number },
  opening: Pick<RoomOpening, 'type' | 'width' | 'height' | 'sillHeight' | 'swing' | 'offset'>,
  context?: OpeningFitContext,
): OpeningFit {
  const hole = openingHoleOf(spec, product);
  const dWidth = hole.width - opening.width;
  const dHeight = hole.height - opening.height;
  if (spec.openingType !== opening.type)
    return { state: 'TYPE_MISMATCH', dWidth, dHeight, patch: null, needsSwing: false, blocked: null };

  const state: OpeningFitState =
    Math.abs(dWidth) <= EXACT_TOLERANCE + 1e-9 && Math.abs(dHeight) <= EXACT_TOLERANCE + 1e-9
      ? 'EXACT'
      : productFitsOpening(hole, opening)
        ? 'FIT'
        : 'RESIZE';
  const hinged = spec.operation === 'SINGLE_LEAF' || spec.operation === 'DOUBLE_LEAF';
  const needsSwing =
    opening.swing === 'NONE' && ((hinged && opening.type === 'DOOR') || spec.operation === 'SLIDING');
  let swing: SwingDirection | undefined = needsSwing
    ? spec.operation === 'SLIDING' && spec.stackHint === 'RIGHT'
      ? 'INWARD_RIGHT'
      : 'INWARD_LEFT'
    : undefined;

  const upper = context ? Math.max(0, context.wallLength - hole.width) : Infinity;
  const offset = Math.min(upper, Math.max(0, opening.offset - dWidth / 2));

  // CV2-16g1b: the stack side of a sliding product with a mode; the space check needs the room's wall (a context).
  const mode = slideModeOfSpec(spec);
  let noStackSpace = false;
  if (mode) {
    let side: SlideSide = slideSideOf(opening.swing, spec.stackHint);
    if (context && slideNeedsRun(mode)) {
      const span = { offset, width: hole.width };
      const has = (s: SlideSide) => slideStackSpace(s, span, product.width, context.wallLength, context.siblings);
      const other: SlideSide = side === 'LEFT' ? 'RIGHT' : 'LEFT';
      if (!has(side)) {
        if (has(other)) side = other;
        else noStackSpace = true;
      }
    }
    // CV2-16g1b-1c: a SURFACE door on an interior wall keeps its face (OUTWARD = face 1); everything else reads as INWARD, as before.
    const facing = slideFaceOf(opening.swing, mode, context?.interiorWall === true) === 1 ? 'OUTWARD' : 'INWARD';
    swing = opening.swing === `${facing}_${side}` ? undefined : (`${facing}_${side}` as SwingDirection);
  }

  const sillHeight = opening.type === 'WINDOW' ? opening.sillHeight : (spec.sillHeight ?? opening.sillHeight);
  const unchanged =
    state === 'EXACT' &&
    swing === undefined &&
    Math.abs(sillHeight - opening.sillHeight) <= EXACT_TOLERANCE &&
    Math.abs(offset - opening.offset) <= EXACT_TOLERANCE;
  const patch = unchanged
    ? null
    : {
        width: hole.width,
        height: hole.height,
        offset,
        sillHeight,
        ...(swing ? { swing } : {}),
      };
  const problem =
    patch && context
      ? validateOpeningResize({
          offset: patch.offset,
          width: patch.width,
          height: patch.height,
          sillHeight: patch.sillHeight,
          wallLength: context.wallLength,
          ceilingHeight: context.ceilingHeight,
          siblings: context.siblings,
        })
      : null;
  let blocked: OpeningFitBlock | null = problem ? BLOCK_OF[problem] : null;
  let minWallDepth: number | undefined;
  if (!blocked && context && mode === 'SURFACE' && sillHeight + product.height + SURFACE_RAIL_TOP > context.ceilingHeight + 1e-6)
    blocked = 'TOO_TALL';
  if (!blocked && noStackSpace) blocked = 'NO_STACK_SPACE';
  if (!blocked && context && mode === 'POCKET' && context.wallDepth !== undefined && context.wallDepth < POCKET_MIN_WALL_DEPTH - 1e-9) {
    blocked = 'WALL_TOO_THIN';
    minWallDepth = POCKET_MIN_WALL_DEPTH;
  }
  return { state, dWidth, dHeight, patch, needsSwing, blocked, ...(minWallDepth === undefined ? {} : { minWallDepth }) };
}

/** True when a product's frame-inclusive size is within the tolerance of the opening's. */
export function productFitsOpening(
  product: { width: number; height: number },
  opening: Pick<RoomOpening, 'width' | 'height'>,
  tolerance = OPENING_PRODUCT_TOLERANCE,
): boolean {
  return (
    Math.abs(product.width - opening.width) <= tolerance + 1e-9 &&
    Math.abs(product.height - opening.height) <= tolerance + 1e-9
  );
}
