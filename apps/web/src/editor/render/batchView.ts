import type { CameraMode } from '../editor.store';
import { useEditorStore } from '../editor.store';
import { checkDesignVersion } from '../conflict/versionCheck';
import { isSavedCameraMode, readSavedCameraSource, type SavedCameraSourcePose } from '../savedCameraSource';
import { poseMatches, waitForView } from './renderCamera';
import { currentRenderSource, type LiveView } from './renderSource';

/**
 * PRO-V1-7b section 5, "The user's view": what a run of the batch borrows from the editor and gives back. While it runs, `autosaveHold`
 * keeps a version saved on another device from being loaded into the design (`useDesignSync`); the Render view keeps the user from editing it.
 *
 * The four 3D views are put back by their pose, lens and correction included. The plan keeps its zoom in the store. The walkthrough and the
 * 2D top view keep their camera nowhere, so `RenderBridge` reads it from the canvas and writes it back once the view's own rig has it.
 */
interface UserView {
  mode: CameraMode;
  elevationWall: number;
  pose: SavedCameraSourcePose | null;
  live: LiveView | null;
}

/** The rig of a view may still place its camera in the first frames: the view counts as back after it stood still for this many looks. */
const STEADY_POLLS = 10;

async function readView(signal: AbortSignal): Promise<UserView> {
  const { cameraMode, elevationWall, inspect } = useEditorStore.getState();
  // A product being inspected: the view from before it.
  if (inspect) {
    const { returnMode: mode, returnPose } = inspect;
    return { mode, elevationWall, live: null, pose: returnPose && isSavedCameraMode(mode) ? { mode, ...returnPose } : null };
  }
  const view = { mode: cameraMode, elevationWall, pose: null, live: null };
  if (cameraMode === 'FLOOR_PLAN') return view;
  if (!isSavedCameraMode(cameraMode)) return { ...view, live: currentRenderSource()?.view?.read() ?? null };
  // Null while the camera moves.
  let pose = readSavedCameraSource();
  await waitForView(() => (pose = readSavedCameraSource()) !== null, { signal });
  return { ...view, pose };
}

async function putBack({ mode, elevationWall, pose, live }: UserView, isStale: () => boolean): Promise<void> {
  useEditorStore.getState().restoreView({ mode, elevationWall, pose });
  if (pose) await waitForView(() => poseMatches(readSavedCameraSource(), pose), { isStale });
  if (!live) return;
  let steady = 0;
  await waitForView(() => (steady = currentRenderSource()?.view?.write(live) ? steady + 1 : 0) >= STEADY_POLLS, { isStale });
}

/** Borrows the view and the design; the answer gives both back, once, and then looks for a version saved elsewhere meanwhile. */
export async function borrowEditor(signal: AbortSignal): Promise<() => Promise<void>> {
  const { designId } = useEditorStore.getState();
  useEditorStore.setState((s) => ({ autosaveHold: s.autosaveHold + 1 }));
  const giveBack = () => {
    useEditorStore.setState((s) => ({ autosaveHold: Math.max(0, s.autosaveHold - 1) }));
    checkDesignVersion();
  };
  let view: UserView;
  try {
    view = await readView(signal);
  } catch (error) {
    giveBack();
    throw error;
  }
  let given = false;
  return async () => {
    if (given) return;
    given = true;
    try {
      // Another design is open, now or while the view is awaited: its view is not ours.
      const isStale = () => useEditorStore.getState().designId !== designId;
      if (!isStale()) await putBack(view, isStale);
    } catch {
      // The canvas is gone: there is no view to put back, and the design must still be given back.
    } finally {
      giveBack();
    }
  };
}
