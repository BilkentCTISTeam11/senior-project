import { MathUtils, PerspectiveCamera } from 'three';
import type { SavedCamera } from '@keyif/scene-schema';
import { savedCameraPose } from '../savedCameraSource';
import type { CameraPose } from './cameraTransition';
import type { OrbitLimits } from './orbitLimits';

/**
 * v1-7a: the lens of the 3D view. Pure pose maths; the rig applies the poses. "Correction on" is a pose with `verticalShift`: the camera
 * looks level (`target.y === position.y`), so vertical edges stay vertical, and the frame moves by that fraction of its height
 * (three.js `setViewOffset` y: positive = down).
 */

/** The slider's focal length range (mm, whole steps) and the presets for interiors. */
export const LENS_FOCAL = { min: 16, max: 70, presets: [24, 28, 35] } as const;
/** The most the frame may move: one frame height (also the limit of the stored field). */
export const LENS_SHIFT_MAX = 1;
/** The eye stays this far above the floor and below the ceiling, metres. */
export const EYE_ABOVE_FLOOR = 0.3;
export const EYE_BELOW_CEILING = 0.1;

const HALF_FRAME_MM = 18;
const FOV = { min: 10, max: 120 };
/** Keeps a pushed or turned target a hair inside the limit, so OrbitControls' own rounding never moves the camera. */
const INSIDE = 1e-9;

const tanHalf = (fov: number) => Math.tan(MathUtils.degToRad(fov) / 2);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The 35 mm equivalent focal length: a 36 mm frame on the longer side of the picture (three.js `filmGauge = 36`). */
export function focalOfFov(fov: number, aspect: number): number {
  return HALF_FRAME_MM / (Math.max(aspect, 1) * tanHalf(fov));
}

/** The vertical field of view (degrees) of a focal length, inside what a saved camera accepts. */
export function fovOfFocal(mm: number, aspect: number): number {
  return clamp(2 * MathUtils.radToDeg(Math.atan(HALF_FRAME_MM / (mm * Math.max(aspect, 1)))), FOV.min, FOV.max);
}

/** The shift that puts a point `below` metres under a level eye, `flat` metres away, in the middle of the picture. */
export function levelShift(below: number, flat: number, fov: number): number {
  return below / flat / (2 * tanHalf(fov));
}

/** The horizontal direction from the eye to the target and the distance along it (straight down: towards -z). */
function headingOf(pose: CameraPose) {
  const dx = pose.target[0] - pose.position[0];
  const dz = pose.target[2] - pose.position[2];
  const flat = Math.hypot(dx, dz);
  return flat > 1e-6 ? { x: dx / flat, z: dz / flat, flat } : { x: 0, z: -1, flat: 1e-6 };
}

/**
 * The same eye with its target inside the orbit limits. Too near or too far, the target slides along the view ray (the picture does not
 * change); too flat or too steep, it moves up or down until the view is at the limit. A corrected pose stays level, whatever the polar
 * limits are. A pose inside the limits is returned as it is.
 */
export function withinOrbit(pose: CameraPose, limits: OrbitLimits): CameraPose {
  const heading = headingOf(pose);
  if (pose.verticalShift !== undefined) {
    if (heading.flat >= limits.minDistance && heading.flat <= limits.maxDistance) return pose;
    const level = clamp(heading.flat, limits.minDistance + INSIDE, limits.maxDistance - INSIDE);
    return { ...pose, target: [pose.position[0] + heading.x * level, pose.position[1], pose.position[2] + heading.z * level] };
  }
  const drop = pose.position[1] - pose.target[1];
  const polar = Math.atan2(heading.flat, drop);
  const distance = Math.hypot(heading.flat, drop);
  if (polar >= limits.minPolar && polar <= limits.maxPolar && distance >= limits.minDistance && distance <= limits.maxDistance) return pose;
  const angle = clamp(polar, limits.minPolar + INSIDE, limits.maxPolar - INSIDE);
  const reach = clamp(heading.flat / Math.sin(angle), limits.minDistance + INSIDE, limits.maxDistance - INSIDE);
  const flat = reach * Math.sin(angle);
  return {
    ...pose,
    target: [pose.position[0] + heading.x * flat, pose.position[1] - reach * Math.cos(angle), pose.position[2] + heading.z * flat],
  };
}

/** Correction on: the same eye and lens, level, shifted so the aimed point stays where it is on screen. Null: too steep (over one frame height). */
export function correctPose(pose: CameraPose, limits: OrbitLimits): CameraPose | null {
  const heading = headingOf(pose);
  const shift = levelShift(pose.position[1] - pose.target[1], heading.flat, pose.fov);
  if (Math.abs(shift) > LENS_SHIFT_MAX) return null;
  return withinOrbit({ ...pose, target: [pose.target[0], pose.position[1], pose.target[2]], verticalShift: shift }, limits);
}

/** Correction off: the same eye looks at the point that is in the middle of the shifted picture, as far as the orbit limits allow. */
export function uncorrectPose(pose: CameraPose, limits: OrbitLimits): CameraPose {
  const { verticalShift = 0, ...level } = pose;
  const drop = 2 * verticalShift * tanHalf(pose.fov) * headingOf(pose).flat;
  return withinOrbit({ ...level, target: [pose.target[0], pose.position[1] - drop, pose.target[2]] }, limits);
}

/**
 * Another lens on the same tripod. With correction on, the shift is rescaled so the aimed point stays put. `from` is the lens and shift
 * the change started with: rescaling from there loses nothing when the way passes through a clamped shift.
 */
export function withFocal(pose: CameraPose, fov: number, from?: { fov: number; shift: number }): CameraPose {
  if (pose.verticalShift === undefined) return { ...pose, fov };
  const start = from ?? { fov: pose.fov, shift: pose.verticalShift };
  return { ...pose, fov, verticalShift: clamp((start.shift * tanHalf(start.fov)) / tanHalf(fov), -LENS_SHIFT_MAX, LENS_SHIFT_MAX) };
}

/**
 * The eye at world height `y`, still aimed at what is in the middle of the picture. Corrected: the view stays level and the shift does it, up
 * to one frame height. Else the view tilts, as far as the orbit limits allow. A run of changes passes the pose it started with, so nothing
 * a limit took on the way is lost.
 */
export function withEyeHeight(pose: CameraPose, y: number, limits: OrbitLimits): CameraPose {
  const position: CameraPose['position'] = [pose.position[0], y, pose.position[2]];
  if (pose.verticalShift !== undefined) {
    const { flat } = headingOf(pose);
    const below = y - pose.position[1] + 2 * pose.verticalShift * tanHalf(pose.fov) * flat;
    const verticalShift = clamp(levelShift(below, flat, pose.fov), -LENS_SHIFT_MAX, LENS_SHIFT_MAX);
    return { ...pose, position, target: [pose.target[0], y, pose.target[2]], verticalShift };
  }
  return withinOrbit({ ...pose, position }, limits);
}

/** The camera has not moved from `a` to `b`: a micrometre (or its angle) is the rounding of OrbitControls, not a move. */
export function samePose(a: CameraPose, b: CameraPose): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) < 1e-6;
  return (
    a.position.every((v, i) => near(v, b.position[i]!)) &&
    a.target.every((v, i) => near(v, b.target[i]!)) &&
    near(a.fov, b.fov) &&
    a.verticalShift === b.verticalShift
  );
}

/** v1-7b: the camera of a saved entry, from its stored fields alone. `aspect` falls back to `fallbackAspect` on an entry without one. */
export function cameraFromSaved(
  saved: Pick<SavedCamera, 'mode' | 'position' | 'target' | 'fov' | 'aspect' | 'verticalShift'>,
  fallbackAspect = 1.6,
): PerspectiveCamera {
  const pose = savedCameraPose(saved);
  const aspect = saved.aspect ?? fallbackAspect;
  const camera = new PerspectiveCamera(pose.fov, aspect, 0.05, 200);
  camera.position.set(...pose.position);
  camera.lookAt(...pose.target);
  if (pose.verticalShift) camera.setViewOffset(aspect, 1, 0, pose.verticalShift, aspect, 1);
  camera.updateMatrixWorld(true);
  return camera;
}
