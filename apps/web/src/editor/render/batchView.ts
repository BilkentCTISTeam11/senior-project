import type { CameraMode } from '../editor.store';
import { useEditorStore } from '../editor.store';
import { checkDesignVersion } from '../conflict/versionCheck';
import { isSavedCameraMode, readSavedCameraSource, type SavedCameraSourcePose } from '../savedCameraSource';
import { abortableSleep, poseMatches, RESTORE_POLL_MS, RESTORE_TIMEOUT_MS } from './renderCamera';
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
  const until = Date.now() + RESTORE_TIMEOUT_MS;
  let pose = readSavedCameraSource();
  while (!pose && !signal.aborted && Date.now() < until) {
    await abortableSleep(RESTORE_POLL_MS, signal);
    pose = readSavedCameraSource();
  }
  return { ...view, pose };
}

async function putBack({ mode, elevationWall, pose, live }: UserView): Promise<void> {
  useEditorStore.getState().restoreView({ mode, elevationWall, pose });
  const until = Date.now() + RESTORE_TIMEOUT_MS;
  if (pose) {
    while (!poseMatches(readSavedCameraSource(), pose) && Date.now() < until) await abortableSleep(RESTORE_POLL_MS);
    return;
  }
  if (!live) return;
  for (let steady = 0; steady < STEADY_POLLS && Date.now() < until; ) {
    steady = currentRenderSource()?.view?.write(live) ? steady + 1 : 0;
    await abortableSleep(RESTORE_POLL_MS);
  }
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
      // Another design is open: its view is not ours.
      if (useEditorStore.getState().designId === designId) await putBack(view);
    } catch {
      // The canvas is gone: there is no view to put back, and the design must still be given back.
    } finally {
      giveBack();
    }
  };
}
