import {
  type RoomDocument,
  type RoomOpening,
  type SceneDocument,
  type StructureOpening,
  type SwingDirection,
} from '@keyif/scene-schema';
import { validateOpeningResize, type OpeningResizeError, type WallSpan } from './openings';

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
   * CV2-16g1b-1a-i (carried, not read yet): the nominal clear passage, which is the HOLE for `slideMode` SURFACE only (otherwise
   * display and sort), and how a SLIDING product moves. null/absent = as before (IN_FRAME clearance). G1b-1a-ii reads them
   * through `openingHoleOf`.
   */
  clearWidth?: number | null;
  clearHeight?: number | null;
  slideMode?: 'SURFACE' | 'POCKET' | 'IN_FRAME' | null;
}

export type OpeningFitState = 'EXACT' | 'FIT' | 'RESIZE' | 'TYPE_MISMATCH';
/** Why the resize patch cannot be applied: `RANGE` is a size outside what an opening can be at all. */
export type OpeningFitBlock = 'TOO_WIDE' | 'TOO_TALL' | 'OVERLAPS' | 'RANGE';

/** The room around an opening; with it `effectiveFit` also checks the patch (`validateOpeningResize`). */
export interface OpeningFitContext {
  wallLength: number;
  ceilingHeight: number;
  /** Other openings already on the same wall (not this one). */
  siblings: readonly WallSpan[];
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
 *   `OPENING_PRODUCT_TOLERANCE`; otherwise `RESIZE`.
 * - `patch` is the product's outer width/height, recentred on the old opening (`offset' = clamp(offset - dWidth/2, 0, wallLength -
 *   width')`, only clamped below when no context is given), the sill, and a swing when `needsSwing`.
 * - The sill (CV2-16g2a section 9, owner decision 2026-11-09): a WINDOW keeps the opening's current `sillHeight` and ignores `spec.sillHeight`
 *   (the spec value is the recommended sill, never applied on pick); a kept sill that leaves no room for the product's height under the ceiling is
 *   `blocked: TOO_TALL` through `validateOpeningResize`, never lowered silently. A DOOR takes the spec's sill when set (a balcony door: 0).
 * - `needsSwing`: a hinged operation on a door with `swing = NONE`, or a sliding product whose opening has no stack side. INWARD_LEFT /
 *   INWARD_RIGHT stand for "stacks left/right" on a sliding door (inward/outward is ignored).
 */
export function effectiveFit(
  spec: OpeningFitSpec,
  product: { width: number; height: number },
  opening: Pick<RoomOpening, 'type' | 'width' | 'height' | 'sillHeight' | 'swing' | 'offset'>,
  context?: OpeningFitContext,
): OpeningFit {
  const dWidth = product.width - opening.width;
  const dHeight = product.height - opening.height;
  if (spec.openingType !== opening.type)
    return { state: 'TYPE_MISMATCH', dWidth, dHeight, patch: null, needsSwing: false, blocked: null };

  const state: OpeningFitState =
    Math.abs(dWidth) <= EXACT_TOLERANCE + 1e-9 && Math.abs(dHeight) <= EXACT_TOLERANCE + 1e-9
      ? 'EXACT'
      : productFitsOpening(product, opening)
        ? 'FIT'
        : 'RESIZE';
  const hinged = spec.operation === 'SINGLE_LEAF' || spec.operation === 'DOUBLE_LEAF';
  const needsSwing =
    opening.swing === 'NONE' && ((hinged && opening.type === 'DOOR') || spec.operation === 'SLIDING');
  const swing: SwingDirection | undefined = needsSwing
    ? spec.operation === 'SLIDING' && spec.stackHint === 'RIGHT'
      ? 'INWARD_RIGHT'
      : 'INWARD_LEFT'
    : undefined;

  const upper = context ? Math.max(0, context.wallLength - product.width) : Infinity;
  const offset = Math.min(upper, Math.max(0, opening.offset - dWidth / 2));
  const sillHeight = opening.type === 'WINDOW' ? opening.sillHeight : (spec.sillHeight ?? opening.sillHeight);
  const unchanged =
    state === 'EXACT' &&
    swing === undefined &&
    Math.abs(sillHeight - opening.sillHeight) <= EXACT_TOLERANCE &&
    Math.abs(offset - opening.offset) <= EXACT_TOLERANCE;
  const patch = unchanged
    ? null
    : {
        width: product.width,
        height: product.height,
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
  return { state, dWidth, dHeight, patch, needsSwing, blocked: problem ? BLOCK_OF[problem] : null };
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
