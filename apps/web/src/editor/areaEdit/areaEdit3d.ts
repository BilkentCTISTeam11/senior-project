import { Vector3, type Camera, type OrthographicCamera, type PerspectiveCamera, type Raycaster } from 'three';
import type { Vec2 } from '@keyif/scene-schema';
import type { CameraMode } from '../editor.store';

/**
 * LV-8b step 4: the pure geometry of the 3D "Düzenle" handles (no React, no R3F): which camera modes offer them, whether the
 * camera is steep enough for a horizontal drag plane, the pointer ray -> plane mapping and the metres-per-pixel at a point (the
 * 44 px targets and the 12 px snap tolerance follow the camera, never a metre constant).
 */
export const EDIT3D_MODES: readonly CameraMode[] = ['ORBIT', 'TOP_3D', 'DOLLHOUSE'];
export const isEdit3dMode = (mode: CameraMode): boolean => EDIT3D_MODES.includes(mode);

/** Spec §1.1: beyond this angle from straight down the handle plane is not editable (handles dim, hint "Yukarıdan bak"). */
export const HANDLE_POLAR_LIMIT_DEG = 75;
/** Hit target radius (a 44 px target) and the drawn dot radius (a 14 px dot), in screen pixels. */
export const HIT_PX = 22;
export const DOT_PX = 7;

const scratch = new Vector3();

/** The angle between the view direction and straight down, degrees (0 = looking straight down, 90 = level). */
export function polarFromVerticalDeg(camera: Camera): number {
  camera.getWorldDirection(scratch);
  return (Math.acos(Math.max(-1, Math.min(1, -scratch.y))) * 180) / Math.PI;
}
export const isTooFlat = (camera: Camera, limitDeg = HANDLE_POLAR_LIMIT_DEG): boolean => polarFromVerticalDeg(camera) > limitDeg;

/** Where the pointer ray (from client coordinates over `rect`) meets the horizontal plane `y`: plan metres [x, z], or `null`. */
export function pointerOnPlane(
  raycaster: Raycaster,
  camera: Camera,
  rect: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
  y: number,
): Vec2 | null {
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  const ndc = { x: ((clientX - rect.left) / rect.width) * 2 - 1, y: -((clientY - rect.top) / rect.height) * 2 + 1 };
  raycaster.setFromCamera(ndc as never, camera as PerspectiveCamera | OrthographicCamera);
  const { origin, direction } = raycaster.ray;
  if (Math.abs(direction.y) < 1e-6) return null;
  const t = (y - origin.y) / direction.y;
  if (!(t > 0) || !Number.isFinite(t)) return null; // the plane is behind the camera
  return [origin.x + direction.x * t, origin.z + direction.z * t];
}

/** Metres covered by one screen pixel at `world` (perspective: by its distance; orthographic: by the zoom). */
export function metresPerPxAt(camera: Camera, world: Vector3, viewportHeightPx: number): number {
  const h = Math.max(1, viewportHeightPx);
  if ((camera as OrthographicCamera).isOrthographicCamera) {
    const o = camera as OrthographicCamera;
    return (o.top - o.bottom) / o.zoom / h;
  }
  const p = camera as PerspectiveCamera;
  // Depth along the view axis (what the projection scales by), not the Euclidean distance.
  camera.getWorldDirection(scratch);
  const dist = Math.max(1e-6, (world.x - camera.position.x) * scratch.x + (world.y - camera.position.y) * scratch.y + (world.z - camera.position.z) * scratch.z);
  return (2 * dist * Math.tan((p.fov * Math.PI) / 360)) / h;
}
