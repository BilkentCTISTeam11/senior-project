import { create } from 'zustand';
import {
  validateOpeningResize,
  validateStructureOpenings,
  validateStructures,
  type OpeningResizeError,
  type StructureIssue,
} from '@keyif/scene-engine';
import type { RoomDocument, RoomOpening, StructureOpening } from '@keyif/scene-schema';

/**
 * GENEL-11: moving a door or window that is already saved. The place it is being dragged to lives here and not in the room, as
 * `structureDrafts` does for a column: the viewport draws `live` over the saved room, and only the server's answer changes the room.
 * View state of the open editor: never saved, never in undo.
 */
export interface OpeningPlace {
  /** Metres from the wall's start to the opening's near edge. */
  offset: number;
  /** Metres from the floor to its lower edge. */
  sillHeight: number;
}
export type OpeningMove = OpeningPlace & { id: string };

interface OpeningMoveState {
  /** Where the opening is drawn while it is dragged and until the save has answered. */
  live: OpeningMove | null;
  /** A drop that waits for its save (`useOpeningMovePersister`). */
  request: OpeningMove | null;
  /** Why the last move was refused, shown in the opening's card. */
  refusal: { id: string; message: string } | null;
  /** Door/window saves that run now, of any kind. */
  saving: number;
}

const IDLE = { live: null, request: null, refusal: null };
export const useOpeningMove = create<OpeningMoveState>()(() => ({ ...IDLE, saving: 0 }));
/** The page goes, or another design comes: a move left here would be saved again by the next page. */
export const resetOpeningMove = () => useOpeningMove.setState(IDLE);
/** Marks a door/window save as running, so that no drag starts on a room that is about to change. Returns what ends it. */
export function openingSaveStarted(): () => void {
  let running = true;
  useOpeningMove.setState((s) => ({ saving: s.saving + 1 }));
  return () => {
    if (running) useOpeningMove.setState((s) => ({ saving: s.saving - 1 }));
    running = false;
  };
}

export const previewOpeningMove = (live: OpeningMove) => useOpeningMove.setState({ live, refusal: null });
export const cancelOpeningMove = () => useOpeningMove.setState({ live: null, request: null });
export const requestOpeningMove = (move: OpeningMove) => useOpeningMove.setState({ live: move, request: move, refusal: null });
/** Ends the move `request`, and only that one; false when the page it came from is gone, so that there is nobody to tell either. */
export function finishOpeningMove(request: OpeningMove, refusal: OpeningMoveState['refusal'] = null): boolean {
  if (useOpeningMove.getState().request !== request) return false;
  useOpeningMove.setState({ ...IDLE, refusal });
  return true;
}
/** Another action starts: the reason an earlier drag was refused must not stand next to its result. */
export const clearOpeningRefusal = () => useOpeningMove.setState((s) => (s.refusal ? { refusal: null } : s));

/** The room with the opening at the moved place; the same object when there is nothing to move. */
export function withOpeningMove(room: RoomDocument, move: OpeningMove | null): RoomDocument {
  if (!move) return room;
  const { id, offset, sillHeight } = move;
  if (room.openings.some((o) => o.id === id)) return { ...room, openings: room.openings.map((o) => (o.id === id ? { ...o, offset, sillHeight } : o)) };
  if (!room.structureOpenings?.some((o) => o.id === id)) return room;
  return { ...room, structureOpenings: room.structureOpenings.map((o) => (o.id === id ? { ...o, offset, sillHeight } : o)) };
}

/** `INTERIOR`: a junction or the fit in an interior wall. `STRUCTURE`: a column or interior wall would cover it or its swing. */
export type OpeningProblem = OpeningResizeError | 'INTERIOR' | 'STRUCTURE';

/**
 * Why a door/window cannot stand where (or as large as) `opening` says, by the engine's rules, the ones the API applies too.
 * `fit` is `openingFitContext(room, opening)`. What the room already had wrong is not held against it.
 */
export function openingProblem(
  room: RoomDocument,
  opening: RoomOpening | StructureOpening,
  fit: Pick<Parameters<typeof validateOpeningResize>[0], 'wallLength' | 'ceilingHeight' | 'siblings'>,
): OpeningProblem | null {
  const size = validateOpeningResize({ ...opening, ...fit });
  if (size) return size;
  if ('structureId' in opening) {
    // Last in the list, so that an overlap is reported on this opening.
    const structureOpenings = [...(room.structureOpenings ?? []).filter((o) => o.id !== opening.id), opening];
    return validateStructureOpenings({ ...room, structureOpenings }).some((issue) => issue.openingId === opening.id) ? 'INTERIOR' : null;
  }
  const key = (issue: StructureIssue) => `${issue.code}:${issue.structureId ?? ''}`;
  const before = new Set(validateStructures(room).map(key));
  const openings = [...room.openings.filter((o) => o.id !== opening.id), opening];
  return validateStructures({ ...room, openings }).some((issue) => !before.has(key(issue))) ? 'STRUCTURE' : null;
}

/** The message for a refused place. A size that does not fit keeps the card's own texts (`sized`). */
export function openingProblemKey(problem: OpeningProblem, sized: boolean): string {
  switch (problem) {
    case 'RANGE':
      return 'editor.openingSizeInvalid';
    case 'TOO_WIDE':
      return sized ? 'editor.openingSizeTooWide' : 'editor.openingPlaceOutside';
    case 'TOO_TALL':
      return 'editor.openingSizeTooTall';
    case 'OVERLAP':
      return sized ? 'editor.openingSizeOverlap' : 'editor.openingPlaceOverlap';
    case 'INTERIOR':
      return 'editor.structureOpeningInvalid';
    case 'STRUCTURE':
      return 'editor.structures.blocksOpening';
  }
}
