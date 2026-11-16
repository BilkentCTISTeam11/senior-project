/**
 * LV-8b §1.6: history helpers for the area draft, generic over the draft type (the web's `ListDraft`). `draft` is the present,
 * `past` / `future` are snapshots (20 each). One drag commits ONCE, on release, with a unique per-gesture key, so two drags of
 * one zone are two undo steps (the coalesce key only merges EQUAL keys, e.g. typing in one field). `commit` clears `future`;
 * `undo` pushes the present onto `future`; after a save / close / 409 reload the caller calls `resetHistory` (no undo across it).
 */
export const AREA_EDIT_HISTORY_LIMIT = 20;

export interface EditHistory<T> {
  draft: T;
  past: T[];
  future: T[];
  /** The key of the last coalescing edit. */
  lastKey: string | null;
}

export const newEditHistory = <T>(draft: T): EditHistory<T> => ({ draft, past: [], future: [], lastKey: null });

/** `drag:<areaId>:<gestureCounter>`: unique per gesture, so two drags are never coalesced. */
export const gestureKey = (areaId: string, gestureCounter: number): string => `drag:${areaId}:${gestureCounter}`;

/** Commits `next`. Same object = no entry. An equal non-null `coalesce` key replaces the present without a new snapshot. */
export function commitEdit<T>(history: EditHistory<T>, next: T, coalesce: string | null = null): EditHistory<T> {
  if (next === history.draft) return history;
  if (coalesce !== null && coalesce === history.lastKey) return { ...history, draft: next, future: [] };
  return { draft: next, past: [...history.past, history.draft].slice(-AREA_EDIT_HISTORY_LIMIT), future: [], lastKey: coalesce };
}

export function undoEdit<T>(history: EditHistory<T>): EditHistory<T> {
  const previous = history.past[history.past.length - 1];
  if (previous === undefined) return history;
  return { draft: previous, past: history.past.slice(0, -1), future: [history.draft, ...history.future].slice(0, AREA_EDIT_HISTORY_LIMIT), lastKey: null };
}

export function redoEdit<T>(history: EditHistory<T>): EditHistory<T> {
  const [next, ...rest] = history.future;
  if (next === undefined) return history;
  return { draft: next, past: [...history.past, history.draft].slice(-AREA_EDIT_HISTORY_LIMIT), future: rest, lastKey: null };
}

export const canUndoEdit = <T>(h: EditHistory<T>): boolean => h.past.length > 0;
export const canRedoEdit = <T>(h: EditHistory<T>): boolean => h.future.length > 0;
/** A fresh start (after a save, close or a conflict reload). */
export const resetEditHistory = <T>(draft: T): EditHistory<T> => newEditHistory(draft);
