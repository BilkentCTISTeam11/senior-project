import { useRef } from 'react';
import { useEditorStore, type EditorState } from './editor.store';

/**
 * CV3-05a §8 (05a3 phone fallback 3): a subscription that holds its last value while a run drag is in progress.
 * A drag writes the scene once per animation frame; a surface that only reads the steady scene (the shell, the cost
 * summary, the kitchen sheet) must not re-render per frame. The first read while a drag runs returns what it read
 * before the drag; the drop (or cancel) releases it with the final value.
 */
export function useFrozenDuringRunDrag<T>(select: (state: EditorState) => T): T {
  const held = useRef<{ value: T } | null>(null);
  return useEditorStore((state) => {
    if (state.runDrag && held.current) return held.current.value;
    const value = select(state);
    held.current = { value };
    return value;
  });
}
