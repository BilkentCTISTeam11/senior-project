/**
 * CV2-16g1b-1b-UI (spec `CV2-16g1b-sliding-doors.md` rev 2, sections 2.7, 2.8, 8 answer 8, 11.3): the pure rules behind the sliding-door
 * controls: which stack sides a door may flip to, the picker's client-side operation facets, and the "Duvarı 12,5 cm yap" patch. No React.
 */
import {
  slideNeedsRun,
  slideStackSpace,
  validateStructures,
  type OpeningFitContext,
  type SlideMode,
  type SlideSide,
  type StructureIssue,
} from '@keyif/scene-engine';
import { type RoomDocument, type RoomStructure } from '@keyif/scene-schema';
import { type EditorProduct } from './editor.api';
import { slideSpecOf, type SlideProductSpec } from './three/slidingProduct';

/** A product that moves by sliding AND has a `slide_mode`: the only products the stack-side controls apply to (a NULL-mode one still swings). */
export const slideProductSpec = (product: EditorProduct | null | undefined): SlideProductSpec | null => slideSpecOf(product);

export type SideBlock = 'NO_STACK_SPACE';

/**
 * Per stack side, why a sliding door may not flip to it (null = free). Only SURFACE and POCKET need a free run beside the hole
 * (`slideStackSpace`, the rule `effectiveFit` and the server use); IN_FRAME never blocks. Items in the clearance strip are not pre-checked
 * here: the server only warns on a side flip (spec 2.7), and `validateScene` shows the `DOOR_SLIDE_CLEARANCE` warning.
 */
export function slideSideBlocks(
  spec: SlideProductSpec,
  opening: { offset: number; width: number },
  context: Pick<OpeningFitContext, 'wallLength' | 'siblings'>,
): Record<SlideSide, SideBlock | null> {
  const check = (side: SlideSide): SideBlock | null =>
    slideNeedsRun(spec.mode) && !slideStackSpace(side, opening, spec.outerWidth, context.wallLength, context.siblings) ? 'NO_STACK_SPACE' : null;
  return { LEFT: check('LEFT'), RIGHT: check('RIGHT') };
}

/** The side a swing value stands for (as the toolbar's `sideOf`), null for `NONE`. */
export const stackSideOfSwing = (swing: string): SlideSide | null => (swing === 'NONE' ? null : swing.endsWith('RIGHT') ? 'RIGHT' : 'LEFT');

export type OperationFacet = 'ALL' | 'HINGED' | 'SLIDING';
export type SlideFacet = 'ALL' | SlideMode;

/** The "Menteşeli" facet is every door that is not sliding (a hinged door, whatever its leaves). */
export const isSlidingProduct = (product: Pick<EditorProduct, 'opening'>): boolean => product.opening?.operation === 'SLIDING';

/** Whether a product passes the picker's operation facet (and, under "Sürgülü", the sub-mode chip). */
export function passesFacet(product: Pick<EditorProduct, 'opening'>, facet: OperationFacet, sub: SlideFacet): boolean {
  if (facet === 'ALL') return true;
  if (facet === 'HINGED') return !isSlidingProduct(product);
  if (!isSlidingProduct(product)) return false;
  return sub === 'ALL' || product.opening?.slideMode === sub;
}

/** The free wall (cm, rounded up) beside the hole a SURFACE or POCKET product needs for its leaf to stack into (`outer width` + margin). */
export function neededFreeWallCm(product: Pick<EditorProduct, 'width' | 'opening'>): number | null {
  const mode = product.opening?.operation === 'SLIDING' ? product.opening.slideMode : null;
  return mode === 'SURFACE' || mode === 'POCKET' ? Math.ceil(Math.round((product.width + 0.02) * 1000) / 10) : null;
}

export type ThickenRefusal = 'NOT_FOUND' | 'THICKER' | 'INVALID';

/**
 * The room's structures with the interior wall `structureId` set to `depth` (its centre line, length and angle untouched), or why not.
 * Refused: an unknown id, a column or an outer wall (`NOT_FOUND`: an outer wall is no structure, so it is never touched), a wall already at least that thick
 * (`THICKER`) and a result that `validateStructures` judges worse than the saved room (`INVALID`: a new issue code on any structure; issues the
 * room already had are not held against the action).
 */
export function thickenInteriorWall(
  room: Pick<RoomDocument, 'floorPolygon' | 'openings'> & Partial<Pick<RoomDocument, 'structures'>>,
  structureId: string,
  depth: number,
): { ok: true; structures: RoomStructure[]; previous: number } | { ok: false; reason: ThickenRefusal; issues?: StructureIssue[] } {
  const saved = room.structures ?? [];
  const wall = saved.find((s) => s.id === structureId && s.kind === 'WALL');
  if (!wall) return { ok: false, reason: 'NOT_FOUND' };
  if (wall.depth >= depth - 1e-9) return { ok: false, reason: 'THICKER' };
  const structures = saved.map((s) => (s.id === structureId ? { ...s, depth } : s));
  const key = (i: StructureIssue) => `${i.code}:${i.structureId ?? ''}`;
  const before = new Set(validateStructures(room).map(key));
  const issues = validateStructures({ ...room, structures }).filter((i) => !before.has(key(i)));
  if (issues.length > 0) return { ok: false, reason: 'INVALID', issues };
  return { ok: true, structures, previous: wall.depth };
}

/**
 * The plan's stack arrow of a sliding door (spec 9.10 optional): the side its leaf stacks to (seen from inside the room, the swing's side) and
 * how far the arrow runs along the wall (the leaf's width, at most 0.6 m so it stays a hint). Null for a hinged door, no product, a NULL-mode
 * SLIDING product (it still swings, with its arc) and a door with no side set.
 */
export function slideStackArrow(
  product: EditorProduct | null | undefined,
  opening: { swing: string; width: number },
): { side: SlideSide; length: number } | null {
  const spec = slideProductSpec(product);
  const side = stackSideOfSwing(opening.swing);
  if (!spec || !side) return null;
  return { side, length: Math.min(0.6, Math.max(0.2, spec.outerWidth)) };
}
