import type { RoomDocument, SavedCamera, SceneDocument } from '@keyif/scene-schema';
import { effectiveRoom } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import { readSavedCameraSource, savedCameraPose, type SavedCameraSourcePose } from '../savedCameraSource';
import { insidePolygon } from './renderBounds';

/**
 * S1-04 (R2): render from a saved camera. Only cameras the render accepts are offered: 3D room cameras (ORBIT; `buildRenderScene` refuses
 * TOP_3D, DOLLHOUSE and ELEVATION) whose eye is inside the room (the same footprint, floor and ceiling test as its CAMERA_OUTSIDE refusal,
 * on the same effective room `prepareRender` uses), so the list and the refusal cannot disagree.
 *
 * Picking one restores it INSTANTLY (`restoreCamera(id, { instant: true })`, no flight), then waits until the rig's pose source reports the
 * camera at rest on that pose (within 1e-6) before the render is prepared from the live camera; 2 s at most.
 */
export const POSE_TOLERANCE = 1e-6;
export const RESTORE_TIMEOUT_MS = 2000;
export const RESTORE_POLL_MS = 30;

/** The eye is inside the room: footprint, above the floor, below the ceiling (`buildRenderScene` CAMERA_OUTSIDE). */
export function isRenderableCamera(camera: SavedCamera, room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'>): boolean {
  if (camera.mode !== 'ORBIT') return false;
  const [x, y, z] = camera.position;
  return insidePolygon(x, z, room.floorPolygon) && y > 0 && y < room.ceilingHeight;
}

/** The saved cameras the render can use, in their saved order. `shown` is the scene the view draws (`aiPreview ?? scene`), whose design
 * layer shapes the room exactly as `prepareRender` sees it. */
export function renderableCameras(room: RoomDocument | null, cameras: readonly SavedCamera[] | undefined, shown: SceneDocument | null): SavedCamera[] {
  if (!room || !shown || !cameras?.length) return [];
  const designed = effectiveRoom(room, shown);
  return cameras.filter((camera) => isRenderableCamera(camera, designed));
}

const near = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) <= POSE_TOLERANCE);

/** The live pose is the saved camera's, at rest (the source answers null while the camera moves). */
export function poseMatches(live: SavedCameraSourcePose | null, camera: Pick<SavedCamera, 'mode' | 'position' | 'target' | 'fov' | 'verticalShift'>): boolean {
  if (!live || live.mode !== camera.mode) return false;
  const pose = savedCameraPose(camera);
  const shifts = [live.verticalShift, pose.verticalShift];
  const sameShift = shifts.includes(undefined) ? shifts[0] === shifts[1] : near([shifts[0]!], [shifts[1]!]);
  return sameShift && near(live.position, pose.position) && near(live.target, pose.target) && Math.abs(live.fov - pose.fov) <= POSE_TOLERANCE;
}

export type RestoreForRenderResult = { ok: true; aspect?: number } | { ok: false; reason?: 'STALE' };

/** The caller's run ended (another choice, Kapat, unmount): stop polling at once; `signal` also clears a pending poll timer. */
export interface RestoreOptions {
  isStale?: () => boolean;
  signal?: AbortSignal;
}

export interface RestoreDeps {
  now(): number;
  /** Resolves after `ms`, or at once (timer cleared) when `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  readPose(): SavedCameraSourcePose | null;
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/** A hidden tab draws no frame, so no rig moves in it. Resolves once the tab is shown, or when `signal` aborts. */
function tabShown(signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const look = () => {
      if (document.hidden && !signal?.aborted) return;
      document.removeEventListener('visibilitychange', look);
      signal?.removeEventListener('abort', look);
      resolve();
    };
    document.addEventListener('visibilitychange', look);
    signal?.addEventListener('abort', look);
    look();
  });
}

const realDeps: RestoreDeps = {
  now: () => performance.now(),
  sleep: abortableSleep,
  readPose: readSavedCameraSource,
};

/** Looks until the live view is `there`, for at most 2 s in which the tab is shown. */
export async function waitForView(there: () => boolean, { isStale, signal }: RestoreOptions = {}, deps: RestoreDeps = realDeps): Promise<boolean> {
  const stale = () => isStale?.() === true || signal?.aborted === true;
  let started = deps.now();
  while (!there()) {
    if (stale()) return false;
    if (typeof document !== 'undefined' && document.hidden) {
      await tabShown(signal);
      started = deps.now();
    } else if (deps.now() - started >= RESTORE_TIMEOUT_MS) return false;
    await deps.sleep(RESTORE_POLL_MS, signal);
    if (stale()) return false;
  }
  return true;
}

/**
 * Restores the camera instantly and resolves once the live camera is on its pose; `{ ok: false }` when it is gone or not there in 2 s,
 * and `{ ok: false, reason: 'STALE' }` as soon as the caller's run has ended (no further polling, no timer left behind).
 */
export async function restoreForRender(id: string, options: RestoreOptions = {}, deps: RestoreDeps = realDeps): Promise<RestoreForRenderResult> {
  const stale = () => options.isStale?.() === true || options.signal?.aborted === true;
  if (stale()) return { ok: false, reason: 'STALE' };
  const state = useEditorStore.getState();
  const camera = renderableCameras(state.room, state.scene?.cameras, state.aiPreview ?? state.scene).find((candidate) => candidate.id === id);
  if (!camera || !state.restoreCamera(id, { instant: true }).ok) return { ok: false };
  const there = () => {
    const pose = deps.readPose();
    if (poseMatches(pose, camera)) return true;
    // The canvas of the 2D top view takes the request with it when it goes, and the new one stands where a view opens: ask that one.
    if (pose && useEditorStore.getState().cameraRestore === null) useEditorStore.getState().restoreCamera(id, { instant: true });
    return false;
  };
  if (!(await waitForView(there, options, deps))) return stale() ? { ok: false, reason: 'STALE' } : { ok: false };
  return camera.aspect !== undefined && camera.aspect > 0 ? { ok: true, aspect: camera.aspect } : { ok: true };
}
