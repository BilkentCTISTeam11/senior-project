import { focusEditorMenu } from './capturedAccessibility';
import { useEditorStore } from './editor.store';

/** Captured selection takes precedence; text fields are handled by the page before routing. */
export function handleCapturedKey(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'preventDefault'> & {
    target?: EventTarget | null;
  },
): boolean {
  const store = useEditorStore.getState();
  const id = store.selectedCapturedId;
  const focus = event.target ?? (typeof document !== 'undefined' ? document.activeElement : null);
  if (
    store.dragging ||
    !id ||
    store.sheet ||
    event.ctrlKey ||
    event.metaKey ||
    (typeof Element !== 'undefined' &&
      focus instanceof Element &&
      focus.closest('[role="dialog"], [data-editor-sheet]'))
  )
    return false;
  const before = store.scene;
  if (event.key === 'Delete' || event.key === 'Backspace') store.hideCaptured(id, true);
  else if (event.key.toLowerCase() === 'r')
    store.rotateCaptured(id, ((event.shiftKey ? -1 : 1) * Math.PI) / 12);
  else if (event.key.startsWith('Arrow')) {
    const step = event.shiftKey ? 0.01 : 0.05;
    const directions: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const delta = directions[event.key];
    if (!delta) return false;
    store.nudgeCaptured(id, ...delta);
  } else return false;
  if (useEditorStore.getState().scene === before) return false;
  if (event.key === 'Delete' || event.key === 'Backspace') focusEditorMenu();
  event.preventDefault();
  return true;
}
