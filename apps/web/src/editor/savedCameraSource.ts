import { SAVED_CAMERA_MODES, type SavedCamera, type SavedCameraMode, type SceneDocument } from '@keyif/scene-schema';

/**
 * S1-01 §4/§5: the live camera pose the store's `saveCamera` reads. The 3D rig registers the getter (like `registerKitchenCamera`); it
 * answers null while the camera is not at rest (a flight, a mode transition, an inspect session) or no 3D rig is mounted.
 */
export type SavedCameraSourcePose = Pick<SavedCamera, 'mode' | 'position' | 'target' | 'fov' | 'elevationWall' | 'aspect' | 'verticalShift'>;

let source: (() => SavedCameraSourcePose | null) | null = null;

export function registerSavedCameraSource(get: () => SavedCameraSourcePose | null): () => void {
  source = get;
  return () => {
    if (source === get) source = null;
  };
}

/** The live pose to save, or null (no rig, or the camera is moving). */
export function readSavedCameraSource(): SavedCameraSourcePose | null {
  return source?.() ?? null;
}

/** A stored vertical shift counts on a camera that looks level within this, metres. */
const LEVEL_TOLERANCE = 1e-6;

/**
 * v1-7a: the one rule for reading a stored pose. `verticalShift` counts only on an ORBIT camera that looks level (then exactly level);
 * otherwise the camera is an uncorrected one. The restore, the render's pose check and `cameraFromSaved` all read through this.
 */
export function savedCameraPose(camera: Pick<SavedCamera, 'mode' | 'position' | 'target' | 'fov' | 'verticalShift'>): {
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
  verticalShift?: number;
} {
  const { mode, position, target, fov, verticalShift } = camera;
  if (verticalShift === undefined || mode !== 'ORBIT' || Math.abs(target[1] - position[1]) > LEVEL_TOLERANCE)
    return { position: [...position], target: [...target], fov };
  return { position: [...position], target: [target[0], position[1], target[2]], fov, verticalShift };
}

/** Whether a camera mode can be saved (spec D3: the four perspective orbit views). */
export function isSavedCameraMode(mode: string): mode is SavedCameraMode {
  return (SAVED_CAMERA_MODES as readonly string[]).includes(mode);
}

/** Names compare trimmed and case-insensitively (Turkish casing), so "Salon" and "salon " are the same camera name. */
export function sameCameraName(a: string, b: string): boolean {
  return a.trim().toLocaleLowerCase('tr') === b.trim().toLocaleLowerCase('tr');
}

/** `format(N)` from N = count + 1 up, skipping taken names (5 cameras suggest "Kamera 6", or "Kamera 7" when 6 is taken). */
export function nextCameraName(cameras: readonly Pick<SavedCamera, 'name'>[], format: (n: number) => string): string {
  for (let n = cameras.length + 1; ; n++) {
    const name = format(n);
    if (!cameras.some((camera) => sameCameraName(camera.name, name))) return name;
  }
}

/** S1-01 D2: a whole-snapshot swap (undo, redo, drag cancel, a kitchen run drag) keeps the current saved cameras; they live outside the undo history. */
export function withCurrentCameras(snapshot: SceneDocument, current: SceneDocument | null): SceneDocument {
  const cameras = current?.cameras;
  if (snapshot.cameras === cameras) return snapshot;
  if (cameras === undefined) {
    const { cameras: _dropped, ...rest } = snapshot;
    return rest;
  }
  return { ...snapshot, cameras };
}
