import { isPresentationView, useEditorStore } from './editor.store';

/**
 * S1-02 §4: the keyboard of presentation mode, shared by the editor page (`editorKeydown`) and the read-only viewer's own handler
 * in `EditorShell`. A read-only editor page has both listeners, so whichever acts first calls `preventDefault` and the other one
 * leaves an event that is already `defaultPrevented` alone: one `P` toggles once.
 */

/** A field the user types in: its keys are never shortcuts. */
const isTypingTarget = (target: EventTarget | null): boolean => {
  const element = target instanceof HTMLElement ? target : null;
  if (!element) return false;
  return element.isContentEditable || element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT';
};

/** `P` without Ctrl / Cmd / Alt (Shift is a capital P) and not held down. */
const isToggleKey = (e: KeyboardEvent): boolean =>
  e.key.toLowerCase() === 'p' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat;

/**
 * While presenting: Escape and `P` leave, Cmd/Ctrl+Z / Shift+Z and Cmd/Ctrl+Y undo and redo, Cmd/Ctrl+S saves (`doSave`; the browser's own
 * "save page" never opens over an editor); every other key is ignored. Returns true when presentation mode owns the key (the
 * caller then stops), false when the mode is off.
 */
export function presentationKeydown(e: KeyboardEvent, doSave?: () => unknown): boolean {
  const s = useEditorStore.getState();
  if (!s.presenting) return false;
  if (e.defaultPrevented) return true;
  const typing = isTypingTarget(e.target);
  if (!typing && (e.key === 'Escape' || isToggleKey(e))) {
    e.preventDefault();
    s.exitPresentation();
    return true;
  }
  const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
  const key = e.key.toLowerCase();
  if (mod && key === 'z' && !typing && !s.readOnly) {
    e.preventDefault();
    if (e.shiftKey) s.redo();
    else s.undo();
  } else if (mod && key === 'y' && !e.shiftKey && !typing && !s.readOnly) {
    e.preventDefault();
    s.redo();
  } else if (mod && key === 's' && doSave && !s.readOnly) {
    e.preventDefault();
    void doSave();
  }
  return true;
}

/**
 * `P` enters presentation mode from a 3D view (desktop: a phone has no keyboard, it uses the Kamera menu). The caller has
 * already left out menus, modal dialogs and panels; a typing field and a modifier are left out here. True when it entered.
 */
export function presentationEnterKey(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || !isToggleKey(e) || isTypingTarget(e.target)) return false;
  const s = useEditorStore.getState();
  if (s.presenting || !isPresentationView(s.cameraMode)) return false;
  if (!s.enterPresentation()) return false;
  e.preventDefault();
  return true;
}
