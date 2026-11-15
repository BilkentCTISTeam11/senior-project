import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { canRedoEdit, canUndoEdit, newEditHistory } from '@keyif/scene-engine';
import { useAreaEdit } from '../areaEdit.store';
import { areaEditEnabled } from './areaListGate';
import { commit, newHistory, resetHistory, undo, type History, type ListDraft } from './areaListDraft';

type Update = (next: ListDraft | ((draft: ListDraft) => ListDraft), coalesce?: string | null) => void;

/**
 * The list draft with its 20-snapshot undo stack.
 *
 * Flag `editor.areaEdit` OFF (the default): today's hook, state in one object so a commit and its snapshot are atomic.
 * Flag ON (LV-8b): a thin hook over `areaEdit.store` (same API, plus `redo`), so the plan editor writes the same draft the
 * rows do. The store is installed in a layout effect (never written during render) and cleared on unmount.
 */
export function useAreaListDraft(initial: () => ListDraft) {
  const [enabled] = useState(() => areaEditEnabled());
  // Both paths are called every render (rules of hooks); the unused one is inert.
  const legacy = useLegacyDraft(initial);
  const stored = useStoreDraft(initial, enabled);
  return enabled ? stored : legacy;
}

function useLegacyDraft(initial: () => ListDraft) {
  const [history, setHistory] = useState<History>(() => newHistory(initial()));
  const update = useCallback<Update>((next, coalesce = null) => {
    setHistory((h) => commit(h, typeof next === 'function' ? next(h.draft) : next, coalesce));
  }, []);
  const undoLast = useCallback(() => setHistory((h) => undo(h)), []);
  const reset = useCallback((draft: ListDraft) => setHistory(resetHistory(draft)), []);
  const redo = useCallback(() => undefined, []);
  return { draft: history.draft, canUndo: history.past.length > 0, canRedo: false, update, undo: undoLast, redo, reset };
}

function useStoreDraft(initial: () => ListDraft, enabled: boolean) {
  const [owner] = useState(() => Symbol('areaListDraft'));
  // The seed and its first history are made once (state, not a ref: they are read while rendering).
  const [seed] = useState<ListDraft | null>(() => (enabled ? initial() : null));
  const [first] = useState(() => (seed ? newEditHistory(seed) : null));
  useLayoutEffect(() => {
    if (!enabled || !seed) return;
    useAreaEdit.getState().install(owner, seed);
    return () => useAreaEdit.getState().uninstall(owner);
  }, [enabled, owner, seed]);
  const history = useAreaEdit((s) => s.history);
  const update = useCallback<Update>((next, coalesce = null) => useAreaEdit.getState().commit(next, coalesce), []);
  const undoLast = useCallback(() => useAreaEdit.getState().undo(), []);
  const redo = useCallback(() => useAreaEdit.getState().redo(), []);
  const reset = useCallback((draft: ListDraft) => useAreaEdit.getState().reset(draft), []);
  // Until the layout effect has installed the history, the present is the seed (the same draft object, so nothing flickers).
  const present = history ?? first;
  return {
    draft: (present?.draft ?? seed) as ListDraft,
    canUndo: present ? canUndoEdit(present) : false,
    canRedo: present ? canRedoEdit(present) : false,
    update,
    undo: undoLast,
    redo,
    reset,
  };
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
