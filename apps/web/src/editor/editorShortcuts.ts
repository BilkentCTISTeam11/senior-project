import { handleCapturedKey } from './capturedKeyboard';
import { useEditorStore } from './editor.store';
import { walkExitsOnKey, walkLock } from './three/walkLock';
import { screenStep } from './KitchenMemberToolbar';

export function editorKeydown(e: KeyboardEvent, doSave: () => unknown) {
  const s = useEditorStore.getState();
  if (s.dragging) {
    if (e.key === 'Escape' && s.dragPointerId !== null) {
      e.preventDefault();
      s.cancelDrag();
    }
    return;
  }
  // Typing and menu navigation own their keys: no shortcut (Delete, R, Ctrl+Z…) fires from there.
  const target = e.target as HTMLElement | null;
  if (
    target?.tagName === 'INPUT' ||
    target?.closest(
      '[role="menu"], [role="dialog"][aria-modal="true"], select, textarea, [contenteditable="true"]',
    )
  )
    return;
  // A shared design is read-only: the viewer's own Escape handling lives in EditorShell.
  if (s.readOnly) return;
  if (s.surfacePick) return; // SurfacePlacementUI owns picker keys.
  if (s.deleteTarget) return;
  if (s.wallPick && e.key === 'Escape') {
    e.preventDefault();
    s.cancelWallPick();
    return;
  }
  if (s.cameraMode === 'WALKTHROUGH') {
    // Read-only tour: only Esc, and only when the pointer is not locked (the browser eats the first
    // one, which pauses the tour; Q leaves from the rig). Some browsers still deliver that first Esc
    // right after the unlock: it is not the second one. The cost summary is the one panel that can
    // be open over the tour; it takes the first Escape.
    if (
      e.key === 'Escape' &&
      !document.pointerLockElement &&
      walkExitsOnKey(walkLock.get(), 'Escape') &&
      !walkLock.isEscEcho()
    ) {
      if (s.sheet === 'cost') s.openSheet(null);
      else s.exitWalkthrough();
    }
    return;
  }
  if (handleCapturedKey(e)) return;
  // CV3-05a3 §6.4 (m7): the selected run member's keys, outside every sheet: ←/→ 1 cm (Shift 10 cm) in the screen
  // direction, Alt+←/→ swaps, Enter opens the module sheet (Delete below routes to the run action).
  const member = s.selectedId ? s.scene?.items.find((i) => i.id === s.selectedId && i.runId !== undefined && i.slot === undefined) : undefined;
  if (member && s.runEditingEnabled() && !target?.closest('[role="dialog"]') && !(e.ctrlKey || e.metaKey)) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const side = e.key === 'ArrowLeft' ? -1 : 1;
      const dir = screenStep(member, side);
      if (e.altKey) s.swapModule(member.id, dir);
      else s.moveModule(member.id, (member.runOffset ?? 0) + dir * (e.shiftKey ? 0.1 : 0.01), { coalesce: true });
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      s.openKitchenModule(member.id);
      return;
    }
  }
  if (e.key === 'Escape' && s.kitchenModule) {
    // §6.4 Esc order: the drag (above), then the module sheet, then the kitchen sheet, then the selection.
    e.preventDefault();
    s.openKitchenModule(null);
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) s.redo();
    else s.undo();
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selectedId) {
    e.preventDefault();
    s.requestRemoveItem(s.selectedId);
  } else if (
    e.key.toLowerCase() === 'r' &&
    s.selectedId &&
    s.scene?.items.find((i) => i.id === s.selectedId)?.anchor !== 'WALL'
  ) {
    s.rotateItem(s.selectedId, (e.shiftKey ? -1 : 1) * (Math.PI / 12));
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    void doSave();
  } else if (e.key === 'Escape' && s.sheet && !document.querySelector('[role="menu"]')) {
    // An open menu takes the Escape itself; the panel behind it stays.

    s.openSheet(null);
  } else if (
    e.key === 'Escape' &&
    !s.sheet &&
    (s.selectedId || s.selectedCapturedId) &&
    !document.querySelector('[role="menu"]')
  ) {
    // No panel to close: Escape lets go of the selected item instead.
    s.select(null);
  }
}
