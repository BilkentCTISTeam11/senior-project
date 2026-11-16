import { useEffect } from 'react';
import { useEditorStore } from '../editor.store';
import { useAreaEdit } from '../areaEdit.store';
import { areaEdit3dEnabled } from '../sheets/areaListGate';
import { isTouchDown, onSecondFinger } from './touchGesture';

/**
 * Task 65 (B3, B5): a second finger while a touch drag (an item, an opening, a structure, the sun handle, a captured object)
 * is under way cancels that drag, through the store's `cancelDrag()` (the scene goes back to where the drag began, no undo
 * entry), and hands both fingers to the camera.
 *
 * The hand-over: while the store is dragging the orbit controls are disabled (`enabled={!dragging && !transitioning}` in
 * CameraRig), and a disabled OrbitControls ignores a pointerdown, so the second finger would never start a pinch. CameraRig owns
 * `enabled`: its own second-finger listener (window capture, before OrbitControls' listener on the canvas) calls
 * `handOverToCamera`, which cancels the drag and sets `enabled` to what the rig would set after the commit (off during a camera
 * flight, off while a drag that is not ours still runs). The first finger was seen by OrbitControls at its own pointerdown (the
 * controls were enabled then), and its pointerdown event reads the finger's live position (touchPositions.ts), so the pair
 * becomes an ordinary two-finger gesture: the pinch zooms in the same gesture, without a jump.
 */
export function cancelTouchDrag(): boolean {
  const store = useEditorStore.getState();
  // Only a drag owned by a finger that is still down; a mouse drag and a drag without a pointer id are not ours to cancel.
  if (!store.dragging || store.dragPointerId === null || !isTouchDown(store.dragPointerId)) return false;
  store.cancelDrag();
  return true;
}

/**
 * LV-8b step 4: a second finger also cancels an area-edit handle gesture (3D "Düzenle"): the zone goes back to where the gesture
 * began, no history entry (the plan layer does the same through its own listener). Returns whether one was cancelled.
 */
export function cancelAreaEditGesture(): boolean {
  // Flags off (or only the plan editor on): a plan gesture is the plan layer's own business, never cancelled from here.
  if (!areaEdit3dEnabled()) return false;
  const s = useAreaEdit.getState();
  if (!s.gesture) return false;
  s.cancelGesture();
  return true;
}

/** Cancels a touch drag and sets the controls' `enabled` for the gesture that begins with this second finger. */
export function handOverToCamera(controls: { enabled: boolean } | null | undefined, transitioning: boolean): void {
  cancelTouchDrag();
  cancelAreaEditGesture();
  if (controls) controls.enabled = !transitioning && !useEditorStore.getState().dragging && !(areaEdit3dEnabled() && useAreaEdit.getState().gesture !== null);
}

/** Mounted once in the viewport: covers the modes that have no camera rig of their own (CameraRig does the same, with the controls). */
export function SecondFingerCancel() {
  useEffect(
    () =>
      onSecondFinger(() => {
        cancelTouchDrag();
        cancelAreaEditGesture();
      }),
    [],
  );
  return null;
}
