import { MathUtils, Spherical, Vector3 } from 'three';
import type { CameraMode } from '../editor.store';
import type { CameraPose } from './cameraTransition';

/** The closest a room view lets the camera come to its target (the wall view has its own, see `elevationCamera`). */
export const MIN_DISTANCE = 1.2;

/** The distance and polar limits the rig hands OrbitControls (radians; polar 0 = straight down onto the target). */
export interface OrbitLimits {
  minDistance: number;
  maxDistance: number;
  minPolar: number;
  maxPolar: number;
}

/**
 * FR-DSN-20/22/23/25: the per-mode limits. They are not a function of the mode alone: `maxDistance` is `span*4.5` with the lighting
 * sheet open (or more, to fit its frame) and `span*3` without (or more, to zoom out past the start pose of a narrow screen); the TOP_3D
 * maximum and the ELEVATION minimum follow the canvas aspect.
 */
export function orbitModeLimits(args: {
  mode: CameraMode;
  span: number;
  /** The lighting frame's distance while the lighting sheet is open in ORBIT / DOLLHOUSE, else null. */
  lightingDistance: number | null;
  /** The straight-down fit distance of TOP_3D at the current aspect. */
  top3dDistance: number;
  /** `elevationCamera(...).minDistance` at the current aspect. */
  elevationMinDistance: number;
  /** GENEL-09: how far the start pose stands from its target; on a narrow screen that can be more than the usual maximum. */
  startDistance?: number;
}): OrbitLimits {
  const { mode, span, lightingDistance, top3dDistance, elevationMinDistance, startDistance = 0 } = args;
  const usual =
    lightingDistance !== null
      ? Math.max(span * 4.5, lightingDistance * 1.25)
      : mode === 'TOP_3D' ? Math.max(span * 3, top3dDistance * 1.25) : span * 3;
  // A start pose that already sets the limit (a narrow screen) gets about two zoom steps beyond it; elsewhere `usual` stays.
  const maxDistance = startDistance * 1.25 >= usual ? startDistance * 1.5 : usual;
  // 3D top-down needs a minimum polar of 0 (not 10°) to be reachable, the wall view a maximum of 90° (not 88°).
  const polar =
    mode === 'DOLLHOUSE'
      ? { minPolar: MathUtils.degToRad(25), maxPolar: MathUtils.degToRad(60) }
      : {
          minPolar: mode === 'TOP_3D' ? 0 : MathUtils.degToRad(10),
          maxPolar: MathUtils.degToRad(mode === 'ELEVATION' ? 90 : 88),
        };
  return { minDistance: mode === 'ELEVATION' ? elevationMinDistance : MIN_DISTANCE, maxDistance, ...polar };
}

/** v1-7a: while vertical correction is on the camera stays level, whatever the mode's or a restored pose's limits are. */
export const LEVEL_LOCK = { minPolar: Math.PI / 2, maxPolar: Math.PI / 2 } as const;

/** Slack so a pose that sits exactly on a widened limit is not clamped by a last-bit difference of a later update. */
const RESTORE_SLACK = 1e-9;

/**
 * S1-01 §5: the mode limits widened so a saved pose fits (it may have been saved under other conditions: the lighting sheet open,
 * another aspect). Distance and polar are computed the way OrbitControls computes them (`Spherical` of position − target, camera
 * up = +Y), so its per-frame `update()` leaves the pose where it is. A corrected pose (v1-7a) is locked level: the lock wins.
 */
export function restoreLimitsFor(pose: Pick<CameraPose, 'position' | 'target' | 'verticalShift'>, mode: OrbitLimits): OrbitLimits {
  const offset = new Vector3(...pose.position).sub(new Vector3(...pose.target));
  const spherical = new Spherical().setFromVector3(offset);
  return {
    minDistance: Math.min(mode.minDistance, spherical.radius - RESTORE_SLACK),
    maxDistance: Math.max(mode.maxDistance, spherical.radius + RESTORE_SLACK),
    ...(pose.verticalShift !== undefined
      ? LEVEL_LOCK
      : {
          minPolar: Math.max(0, Math.min(mode.minPolar, spherical.phi - RESTORE_SLACK)),
          maxPolar: Math.min(Math.PI, Math.max(mode.maxPolar, spherical.phi + RESTORE_SLACK)),
        }),
  };
}
