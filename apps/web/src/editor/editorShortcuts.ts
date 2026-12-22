import { layoutRuns } from '@keyif/scene-engine';
import { handleCapturedKey } from './capturedKeyboard';
import { presentationEnterKey, presentationKeydown } from './presentationKeys';
import { dimsOf, useEditorStore } from './editor.store';
import { focusEditorMenu } from './capturedAccessibility';
import { GROUP_NUDGE } from './modularEditing';
import { useRenderUi } from './render/renderUi.store';
import { walkExitsOnKey, walkLock } from './three/walkLock';
import { screenStep } from './KitchenMemberToolbar';

/** Review mn: a keyboard move says where the module is now, once the presses stop (the stepper's value is spoken the same way). */
const POSITION_ANNOUNCE_MS = 500;
let positionTimer: ReturnType<typeof setTimeout> | null = null;
function announcePosition(id: string) {
  if (positionTimer) clearTimeout(positionTimer);
  positionTimer = setTimeout(() => {
    positionTimer = null;
    const s = useEditorStore.getState();
    const runId = s.scene?.items.find((i) => i.id === id)?.runId;
    if (!s.room || !s.scene || !runId) return;
    const member = layoutRuns(s.room, s.scene, dimsOf(s.products), s.templates).runs.get(runId)?.members.find((m) => m.item.id === id);
    if (member) s.announceRun('editor.kitchen.module.positionNow', { cm: Math.round(member.t0 * 100) });
  }, POSITION_ANNOUNCE_MS);
}

/** Review MJ4/M1: nothing else owns the focus (the page, or the 3D canvas): only then are Enter and ←/→ the member's. */
const focusIsFree = (target: HTMLElement | null) =>
  !target || target === document.body || target === document.documentElement || target.tagName === 'CANVAS';

/** Arrow key → direction on the floor (x right, z towards the viewer at the default camera). */
const GROUP_NUDGE_KEYS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** A selection-toolbar control holds focus that came from the keyboard (Tab), not from a pointer click. */
function toolbarHasKeyboardFocus(): boolean {
  const active = document.activeElement as HTMLElement | null;
  if (!active?.closest?.('[role="toolbar"]')) return false;
  try {
    return active.matches(':focus-visible');
  } catch {
    return true; // a browser without :focus-visible keeps the old, conservative rule
  }
}

export function editorKeydown(e: KeyboardEvent, doSave: () => unknown) {
  // LV-8i: the full-screen render view owns the keyboard (its own Escape); nothing reaches the design underneath. Always false without the flag.
  if (useRenderUi.getState().open) return;
  const s = useEditorStore.getState();
  // MOD-3 §3.4: the configurator sheet owns the keyboard (its own Cmd/Ctrl+Z history, Escape and Delete); only the save
  // shortcut still reaches the design, so the browser's own "save page" never opens over the editor.
  if (s.modularSheet && !s.readOnly && s.modularEnabled) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void doSave();
    }
    return;
  }
  if (s.dragging) {
    if (e.key === 'Escape' && s.dragPointerId !== null) {
      e.preventDefault();
      s.cancelDrag();
    }
    return;
  }
  // S1-02 §4: presentation mode owns the keyboard (Esc / P leave, undo, redo and save work, everything else is ignored).
  // After the drag (an Escape during a drag cancels only the drag; the next one leaves), before every other rule.
  if (presentationKeydown(e, doSave)) return;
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
  // Review M2: focus inside a (non-modal) panel such as the kitchen sheet: Delete, Backspace, R, ←/→ and Enter belong to
  // the panel's controls, not to the selection behind it. Only Escape, undo/redo and save act from there.
  if (target?.closest('[role="dialog"]')) {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (!(e.key === 'Escape' || (mod && (key === 'z' || key === 'y' || key === 's')))) return;
  }
  if (s.surfacePick) return; // SurfacePlacementUI owns picker keys.
  if (s.placementChoice || s.placementPick) return; // PlacementChooser owns its keys.
  if (s.deleteTarget || s.openingDeleteTarget) return; // the confirmation dialog owns the keys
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
  // S1-02 (P1): `P` enters presentation mode from a 3D view.
  if (presentationEnterKey(e)) return;
  if (handleCapturedKey(e)) return;
  // CV3-05a3 §6.4 (m7): the selected run member's keys, outside every sheet: ←/→ 1 cm (Shift 10 cm) in the screen
  // direction, Alt+←/→ swaps, Enter opens the module sheet (Delete below routes to the run action).
  const member = s.selectedId ? s.scene?.items.find((i) => i.id === s.selectedId && i.runId !== undefined && i.slot === undefined) : undefined;
  if (member && s.runEditingEnabled() && focusIsFree(target) && !(e.ctrlKey || e.metaKey)) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const side = e.key === 'ArrowLeft' ? -1 : 1;
      const dir = screenStep(member, side);
      if (e.altKey) s.swapModule(member.id, dir);
      else if (s.moveModule(member.id, (member.runOffset ?? 0) + dir * (e.shiftKey ? 0.1 : 0.01), { coalesce: true }).ok) announcePosition(member.id);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      // A storage module opens the wardrobe editor (09m2); everything else the module sheet.
      if (s.templates.get(member.productId)?.moduleType?.startsWith('STORAGE')) s.openStorageEditor(member.id);
      else s.openKitchenModule(member.id);
      return;
    }
  }
  if (e.key === 'Escape' && s.kitchenModulePicker) {
    // CV3-05a5c: the module picker is a top-most stacked sheet too; it closes first.
    e.preventDefault();
    s.openKitchenModulePicker(false);
    return;
  }
  if (e.key === 'Escape' && s.kitchenPicker) {
    // CV3-05a5b: the option picker is the top-most stacked sheet: it closes before "Hedef seçin", the module sheet and the kitchen sheet.
    e.preventDefault();
    s.openKitchenPicker(null);
    return;
  }
  if (e.key === 'Escape' && s.kitchenInsert) {
    // §6.4 Esc order (review m9): the drag (above), the option picker (05a5b), then "Hedef seçin", the module sheet, the kitchen sheet, the selection.
    e.preventDefault();
    s.setKitchenInsert(null);
    return;
  }
  if (e.key === 'Escape' && s.kitchenModule) {
    e.preventDefault();
    s.openKitchenModule(null);
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) s.redo();
    else s.undo();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    s.redo();
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selectedId && focusIsFree(target)) {
    e.preventDefault();
    s.requestRemoveItem(s.selectedId);
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selectedShell && !s.sheet) {
    // 58-C (S9): a door/window is removed after a confirmation, through its card's save path; a wall, the floor or
    // a structure is never deleted here, and a short notice says so.
    e.preventDefault();
    if (s.selectedShell.kind === 'opening') s.askRemoveOpening(s.selectedShell.id);
    else useEditorStore.setState({ placementNotice: `editor.shell.cannotDelete.${s.selectedShell.kind}` });
  } else if (s.selectedCompositionId && s.selectedId && !s.sheet && e.key in GROUP_NUDGE_KEYS && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
    // MOD-3 §2.2: the non-drag alternative of moving a modular group (WCAG 2.5.7): an arrow key moves it 5 cm on the floor plan.
    e.preventDefault();
    // One step per press (a held key repeats), and never while a toolbar button has KEYBOARD focus. MOD-FIX-01 F: a mouse click
    // on Döndür ±15° also leaves focus on the button, but not `:focus-visible`, so the arrows then still move the sofa.
    if (e.repeat || toolbarHasKeyboardFocus()) return;
    const [dx, dz] = GROUP_NUDGE_KEYS[e.key]!;
    s.nudgeComposition(dx * GROUP_NUDGE, dz * GROUP_NUDGE);
  } else if (
    e.key.toLowerCase() === 'r' &&
    s.selectedId &&
    focusIsFree(target) &&
    s.scene?.items.find((i) => i.id === s.selectedId)?.anchor !== 'WALL'
  ) {
    s.rotateItem(s.selectedId, (e.shiftKey ? -1 : 1) * (Math.PI / 12));
  } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'd') {
    // Ctrl/Cmd+D duplicates the selected item; the browser's bookmark shortcut never fires in the editor.
    e.preventDefault();
    if (s.selectedId) s.duplicateItem(s.selectedId);
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    void doSave();
  } else if (e.key === 'Escape' && s.sheet && !document.querySelector('[role="menu"]')) {
    // An open menu takes the Escape itself; the panel behind it stays.

    s.openSheet(null);
  } else if (
    e.key === 'Escape' &&
    !s.sheet &&
    (s.selectedId || s.selectedCapturedId || s.selectedShell) &&
    !document.querySelector('[role="menu"]')
  ) {
    // No panel to close: Escape lets go of the selected item instead.
    const inToolbar = Boolean((document.activeElement as HTMLElement | null)?.closest?.('[role="toolbar"]'));
    s.select(null);
    s.announceShell('editor.shell.deselected');
    // The toolbar that held focus is gone: keep focus on a stable control.
    if (inToolbar) focusEditorMenu();
  }
}
