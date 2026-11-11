import { useEditorStore } from '../editor.store';

/**
 * INS-00 INS-3: the way into inspect mode. The rig owns the camera and the canvas size, so it registers a feasibility
 * check (`enterPose` from the live pose); the entry points (the İncele button, a double-tap, `F`) call `requestInspect`,
 * which asks it BEFORE `enterInspect`. A null result (an item that cannot be framed) therefore never flips the camera
 * mode to ORBIT and back. With no rig mounted (no canvas) nothing can be inspected.
 */
type Feasible = (itemId: string) => boolean;

let feasible: Feasible | null = null;

/** Called by the mounted CameraRig; returns the unregister function. */
export function registerInspectRig(check: Feasible): () => void {
  feasible = check;
  return () => {
    if (feasible === check) feasible = null;
  };
}

/** Starts inspecting `itemId` (the selected item); false when it is refused or cannot be framed. */
export function requestInspect(itemId: string): boolean {
  if (!feasible || !feasible(itemId)) return false;
  return useEditorStore.getState().enterInspect(itemId);
}
