import { validateStructureOpenings, validateStructures, type StructureIssue, type StructureOpeningIssue } from '@keyif/scene-engine';
import {
  effectiveOpeningKind, kindAllowed, type OpeningCaptureConfidence, type OpeningKind, type RoomStructure, type StructureOpening, type Vec2,
} from '@keyif/scene-schema';
import { foldingPositionOf, kindType, type CapturedOpening, type FoldingPosition } from './openingEdits';
import { isChecked } from './openingReview';

/**
 * P3-2g-f part A (f1/f2): pure helpers for the interior walls of a saved home-review room: numbering, removing a wall
 * or one of its openings, the kind of an interior-wall opening, its "to check" reasons, and the Save checks.
 */

/** "İn" numbers: WALL structures in `structures` order, 1-based (§3). Columns get none. */
export function interiorWallNumbers(structures: readonly Pick<RoomStructure, 'id' | 'kind'>[]): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const structure of structures) if (structure.kind === 'WALL') numbers.set(structure.id, numbers.size + 1);
  return numbers;
}

/** §4: the wall and every opening on it leave the draft; `removedOpenings` counts the openings that went with it. */
export function removeInteriorWall(
  structures: readonly RoomStructure[], structureOpenings: readonly StructureOpening[], id: string,
): { structures: RoomStructure[]; structureOpenings: StructureOpening[]; removedOpenings: number } | null {
  if (!structures.some((structure) => structure.id === id)) return null;
  const kept = structureOpenings.filter((opening) => opening.structureId !== id);
  return {
    structures: structures.filter((structure) => structure.id !== id),
    structureOpenings: kept,
    removedOpenings: structureOpenings.length - kept.length,
  };
}

/** §4: only that opening leaves the draft; null when it is not there. */
export function removeStructureOpening(structureOpenings: readonly StructureOpening[], id: string): StructureOpening[] | null {
  return structureOpenings.some((opening) => opening.id === id) ? structureOpenings.filter((opening) => opening.id !== id) : null;
}

/** As `openingEdits` (currentFoldingPosition): already folding glazing, the position follows the type. */
function foldingPositionNow(opening: Pick<StructureOpening, 'type' | 'kind' | 'sillHeight'>): FoldingPosition {
  return effectiveOpeningKind(opening) === 'FOLDING_GLAZING' ? opening.type === 'WINDOW' ? 'parapet' : 'floor'
    : foldingPositionOf(opening as Pick<CapturedOpening, 'type' | 'sillHeight'>);
}
const PARAPET_DEFAULT_SILL = 0.9;

/**
 * §12 item 5: the kind of an interior-wall opening, by the outer openings' rules without a `wallIndex`: the type
 * follows `kindType`, a type change resets sill and swing as `editedOpening` does (a door stands on the floor, windows
 * and passages never swing, a passage has no sill), sliding and folding kinds never swing, and folding glazing on a
 * parapet keeps its sill or gets 0.90 m. The width and offset never change.
 */
export function structureOpeningWithKind(
  opening: StructureOpening, kind: OpeningKind, position: FoldingPosition = foldingPositionNow(opening),
): StructureOpening {
  const type = kindType(kind, position);
  const next: StructureOpening = { ...opening, type, kind };
  if (type === 'DOOR') next.sillHeight = 0;
  if (type === 'WINDOW') next.swing = 'NONE';
  if (type === 'OPENING') { next.swing = 'NONE'; next.sillHeight = 0; }
  if (kind === 'SLIDING_DOOR' || kind === 'FOLDING_GLAZING') next.swing = 'NONE';
  if (kind === 'FOLDING_GLAZING') {
    next.sillHeight = position === 'floor' ? 0
      : foldingPositionNow(opening) === 'parapet' ? opening.sillHeight ?? PARAPET_DEFAULT_SILL : PARAPET_DEFAULT_SILL;
  }
  return next;
}

/**
 * §4 / §12 item 6: an interior-wall opening is "to check" when its RoomPlan confidence is low or medium and it has no
 * explicit kind that fits its type. Returned by id, low confidence first, then the widest; ties keep the list order.
 */
export function interiorOpeningsToCheck(
  structureOpenings: readonly Pick<StructureOpening, 'id' | 'type' | 'kind' | 'width' | 'captureConfidence'>[],
): { id: string; level: Exclude<OpeningCaptureConfidence, 'high'> }[] {
  return structureOpenings
    .map((opening, index) => ({ opening, index }))
    .filter(({ opening }) => !isChecked(opening) && (opening.captureConfidence === 'low' || opening.captureConfidence === 'medium'))
    .sort((a, b) => Number(b.opening.captureConfidence === 'low') - Number(a.opening.captureConfidence === 'low')
      || b.opening.width - a.opening.width || a.index - b.index)
    .map(({ opening }) => ({ id: opening.id, level: opening.captureConfidence as Exclude<OpeningCaptureConfidence, 'high'> }));
}

type OuterOpening = Pick<CapturedOpening, 'type' | 'wallIndex' | 'width' | 'height' | 'offset' | 'sillHeight' | 'swing' | 'kind'> & { id?: string };

/**
 * §12 item 7: the scene-engine checks the API runs on a PATCH that sends `structures` and `structureOpenings`, against
 * the sheet's draft (outer openings included, for the doors and windows a wall may cover).
 */
export function interiorDraftIssues(
  room: { floorPolygon: Vec2[]; ceilingHeight: number }, openings: readonly OuterOpening[],
  structures: readonly RoomStructure[], structureOpenings: readonly StructureOpening[],
): { structures: StructureIssue[]; openings: StructureOpeningIssue[] } {
  return {
    structures: validateStructures({
      floorPolygon: room.floorPolygon,
      openings: openings.map((opening, i) => ({
        ...opening, id: opening.id ?? `draft-${i}`, sillHeight: opening.sillHeight ?? 0, swing: opening.swing ?? 'NONE',
      })) as Parameters<typeof validateStructures>[0]['openings'],
      structures: [...structures],
    }),
    openings: validateStructureOpenings({ ceilingHeight: room.ceilingHeight, structures: [...structures], structureOpenings: [...structureOpenings] }),
  };
}

/** The PATCH `structureOpenings`: ids re-sent (finishes stay attached), a kind only when it fits, never the confidence. */
export function structureOpeningsPatchBody(structureOpenings: readonly StructureOpening[]) {
  return structureOpenings.map((opening) => ({
    id: opening.id, structureId: opening.structureId, type: opening.type, width: opening.width, height: opening.height,
    sillHeight: opening.sillHeight ?? 0, offset: opening.offset, swing: opening.swing ?? 'NONE',
    ...(opening.kind && kindAllowed(opening.kind, opening.type) ? { kind: opening.kind } : {}),
  }));
}

/** The PATCH `structures`: the schema fields only, ids kept (stored verbatim, §12 A1). */
export function structuresPatchBody(structures: readonly RoomStructure[]) {
  return structures.map(({ id, kind, shape, x, z, width, depth, rotationY }) => ({ id, kind, shape, x, z, width, depth, rotationY }));
}
