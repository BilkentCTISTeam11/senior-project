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

/** What the Playwright inspect test reads from the live camera (dev builds only, see below). */
export interface CameraProbe {
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
  distance: number;
  /** The orbit target in canvas CSS pixels (the view offset included). */
  targetScreen: { x: number; y: number };
  canvas: { width: number; height: number };
  viewOffset: boolean;
  /** v1-7a: the vertical shift, null while correction is off. */
  verticalShift: number | null;
}
let probe: (() => CameraProbe | null) | null = null;
export function registerCameraProbe(read: () => CameraProbe | null): () => void {
  probe = read;
  return () => {
    if (probe === read) probe = null;
  };
}

// TEMPORARY dev hook (INS-3): the "İncele" button is wired in INS-5; until then the e2e test enters through this. Dev builds only.
if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as { __keyifInspect?: unknown }).__keyifInspect = {
    request: requestInspect,
    probe: () => probe?.() ?? null,
  };
}
