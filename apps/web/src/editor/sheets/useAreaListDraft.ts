import { useCallback, useEffect, useState } from 'react';
import { commit, newHistory, resetHistory, undo, type History, type ListDraft } from './areaListDraft';

/** The list draft with its 20-snapshot undo stack (state in one object, so a commit and its snapshot are atomic). */
export function useAreaListDraft(initial: () => ListDraft) {
  const [history, setHistory] = useState<History>(() => newHistory(initial()));
  const update = useCallback((next: ListDraft | ((draft: ListDraft) => ListDraft), coalesce: string | null = null) => {
    setHistory((h) => commit(h, typeof next === 'function' ? next(h.draft) : next, coalesce));
  }, []);
  const undoLast = useCallback(() => setHistory((h) => undo(h)), []);
  const reset = useCallback((draft: ListDraft) => setHistory(resetHistory(draft)), []);
  return { draft: history.draft, canUndo: history.past.length > 0, update, undo: undoLast, reset };
}

/** `value` after it has held still for `ms` (the list validates the draft room 150 ms after the last keystroke). */
export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
