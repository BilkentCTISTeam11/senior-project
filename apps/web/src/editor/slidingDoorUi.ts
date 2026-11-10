/**
 * CV2-16g1b-1b-UI (spec `CV2-16g1b-sliding-doors.md` rev 2, sections 2.7, 2.8, 8 answer 8, 11.3): the pure rules behind the sliding-door
 * controls: which stack sides a door may flip to, the picker's client-side operation facets, and the "Duvarı 12,5 cm yap" patch. No React.
 */
import {
  slideNeedsRun,
  slideSideOf,
  slideStackSpace,
  validateStructures,
  type OpeningFitContext,
  type SlideMode,
  type SlideSide,
  type StructureIssue,
} from '@keyif/scene-engine';
import { type RoomDocument, type RoomStructure, type SceneDocument } from '@keyif/scene-schema';
import { resolveOpeningProduct } from './openings';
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

/**
 * The side a sliding leaf stacks to as the render reads it (`slideSideOf`): the swing's side, and with `NONE` the product's `stackHint`, else
 * LEFT. The stack-side buttons show this one as pressed, and the plan arrow points to it.
 */
export const effectiveStackSide = (swing: string, spec: Pick<SlideProductSpec, 'stackHint'>): SlideSide => slideSideOf(swing, spec.stackHint);

/**
 * CV2-16g1b-1c: whether a door gets the face choice ("Bu yüz" / "Diğer yüz"): only a SURFACE (barn) leaf hanging on an INTERIOR wall, which has a
 * second face (`slideFaceOf` in the engine: `OUTWARD_*` is face 1). `opening` is any opening; an interior-wall one carries `structureId`.
 */
export const slideFaceChoice = (spec: Pick<SlideProductSpec, 'mode'> | null | undefined, opening: object): boolean =>
  spec?.mode === 'SURFACE' && 'structureId' in opening;

/** The face a swing hangs the leaf on, as the engine reads it for a face choice: `OUTWARD_*` is face 1 (the other face), else face 0. */
export const faceOfSwing = (swing: string): 0 | 1 => (swing.startsWith('OUTWARD') ? 1 : 0);

/**
 * CV2-16g1b-1c review: the stored side (LEFT/RIGHT "seen from face 0", as the engine and the render read it) and the side a viewer standing at
 * the face the leaf hangs on calls it are mirror images: that viewer faces the other way. So on face 1 the button labelled "Sola topla" stands
 * for the stored RIGHT side and "Sağa topla" for LEFT. Display mapping only (the stored value, the engine and the render are untouched); the
 * function is its own inverse, so it maps a stored side to the label as well. With no face choice (or face 0) it is the identity.
 */
export const flipSideForFace = (side: SlideSide, swing: string, faceChoice: boolean): SlideSide =>
  faceChoice && faceOfSwing(swing) === 1 ? (side === 'LEFT' ? 'RIGHT' : 'LEFT') : side;

/**
 * A face button is pressed exactly when pressing it is a no-op: a side is set (`swing != NONE`) and it already hangs on that face. With `NONE` the
 * leaf is drawn on face 0 but no face is chosen yet, so neither button is pressed and either press saves `INWARD_/OUTWARD_<effective side>`.
 */
export const faceButtonPressed = (swing: string, face: 0 | 1): boolean => swing !== 'NONE' && faceOfSwing(swing) === face;

/**
 * What pressing a stack-side button does: `null` when the door already stacks that way with a real side (`INWARD_*`, or an `OUTWARD_*` that
 * the engine reads as the same side: saving would be a no-op), else the swing to save (`INWARD_<side>`; from `NONE` too, which sets the side).
 * CV2-16g1b-1c: with `faceChoice` the face is kept (an `OUTWARD_*` door saves `OUTWARD_<side>`: the side is a different thing from the face).
 */
export const stackSideAction = (swing: string, side: SlideSide, faceChoice = false): `${'INWARD' | 'OUTWARD'}_${SlideSide}` | null => {
  const prefix = faceChoice && faceOfSwing(swing) === 1 ? 'OUTWARD' : 'INWARD';
  const target = `${prefix}_${side}` as const;
  if (faceChoice) return swing === target ? null : target;
  return swing !== 'NONE' && stackSideOfSwing(swing) === side ? null : target;
};

/**
 * CV2-16g1b-1c: what pressing a face button does (only where `slideFaceChoice`): the swing that hangs the leaf on that face while keeping the
 * stack side as the render reads it (`effectiveStackSide`: the swing's side, with `NONE` the product's `stackHint`, else LEFT; seen from face 0
 * on both faces). `null` when the door already hangs there with a side set (`faceButtonPressed`). From `NONE` it sets the face and that side.
 */
export const faceAction = (swing: string, face: 0 | 1, spec: Pick<SlideProductSpec, 'stackHint'>): `${'INWARD' | 'OUTWARD'}_${SlideSide}` | null => {
  const target = `${face === 1 ? 'OUTWARD' : 'INWARD'}_${effectiveStackSide(swing, spec)}` as const;
  return swing === target ? null : target;
};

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
 * how far the arrow runs along the wall (the leaf's width, at most 0.6 m so it stays a hint). With no side set it is the effective side (`stackHint`,
 * else LEFT). Null for a hinged door, no product, a NULL-mode SLIDING product (it still swings, with its arc) and an IN_FRAME door.
 */
export function slideStackArrow(
  product: EditorProduct | null | undefined,
  opening: { swing: string; width: number },
): { side: SlideSide; length: number } | null {
  const spec = slideProductSpec(product);
  // Only a leaf that stacks beside the hole (SURFACE, POCKET) has a direction worth drawing; a sürme (IN_FRAME) slides within its own frame.
  if (!spec || !slideNeedsRun(spec.mode)) return null;
  return { side: effectiveStackSide(opening.swing, spec), length: Math.min(0.6, Math.max(0.2, spec.outerWidth)) };
}

/** True when an interior wall (`structureId`) holds a door whose fitted product is a POCKET door: that wall must stay at least as thick as it is. */
export function pocketDoorOnStructure(
  room: Pick<RoomDocument, 'structureOpenings'>,
  scene: Pick<SceneDocument, 'openings'>,
  products: Record<string, EditorProduct>,
  structureId: string,
): boolean {
  return (room.structureOpenings ?? []).some(
    (o) => o.structureId === structureId && o.type === 'DOOR' && slideSpecOf(resolveOpeningProduct(scene, o, products)?.product)?.mode === 'POCKET',
  );
}

/** The BLOCK issues of `after` that `before` did not have (by code and item ids): what a room change newly breaks. */
export function newBlockIssues<I extends { code: string; severity: string; itemIds?: readonly string[] }>(before: { issues: readonly I[] }, after: { issues: readonly I[] }): I[] {
  const key = (i: I) => `${i.code}:${[...(i.itemIds ?? [])].sort().join(',')}`;
  const had = new Set(before.issues.filter((i) => i.severity === 'BLOCK').map(key));
  return after.issues.filter((i) => i.severity === 'BLOCK' && !had.has(key(i)));
}
