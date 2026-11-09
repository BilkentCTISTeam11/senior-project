/**
 * Stair editor arrow buttons that move the stair the way they point on screen.
 *
 * Home frame: x right and z down on the plan. The 3B dollhouse camera can be anywhere around the home, so a fixed
 * "right is +x" would move the stair diagonally (or leftwards) on screen. These helpers map an arrow to a home axis from the
 * camera's azimuth. Pure; shared by the web editor and the phone editor.
 *
 * Azimuth convention (radians): the angle of the camera-to-target direction projected onto the XZ plane, `atan2(fx, fz)` with
 * `f = target - camera`. 0 looks towards +z, pi/2 towards +x, pi (or -pi) towards -z, -pi/2 towards -x.
 * With y up the screen-right direction is `(-fz, fx)` and screen-up (away from the viewer) is `(fx, fz)`.
 */
export type NudgeDirection = 'left' | 'right' | 'up' | 'down';
export type NudgeView = 'plan' | '3d';

/** A home-frame direction on the plan, `[x, z]`. */
export type HomeAxis = readonly [number, number];

export interface ScreenAxes {
  right: HomeAxis;
  up: HomeAxis;
}

/** The plan's own axes: x to the right, up is -z. */
const PLAN_AXES: ScreenAxes = { right: [1, 0], up: [0, -1] };
const TIE_EPS = 1e-6;
/** The default step of one press, metres. */
export const NUDGE_STEP = 0.1;

/** Azimuth of a camera looking from `camera` to `target`, `[x, z]` each (see the convention above). */
export function cameraAzimuth(camera: { x: number; z: number }, target: { x: number; z: number }): number {
  return Math.atan2(target.x - camera.x, target.z - camera.z);
}

/**
 * The home-frame unit vectors that point to the right and up (away from the viewer) of the screen for a camera azimuth,
 * each snapped to a multiple of 90 degrees. Right is snapped first and up follows from it, so the two arrows never share an
 * axis. At the exact 45 degree diagonals the x axis wins (stable: the default dollhouse view then maps like the plan).
 * A non-finite azimuth gives the plan axes.
 */
export function screenAxes(azimuth: number): ScreenAxes {
  if (!Number.isFinite(azimuth)) return PLAN_AXES;
  const fx = Math.sin(azimuth), fz = Math.cos(azimuth);
  const rx = -fz, rz = fx;
  const right: [number, number] = Math.abs(rx) >= Math.abs(rz) - TIE_EPS
    ? [rx >= 0 ? 1 : -1, 0]
    : [0, rz >= 0 ? 1 : -1];
  // up = right rotated by -90 degrees: (rz, -rx); `+ 0` turns -0 into 0.
  return { right: [right[0], right[1]], up: [right[1] + 0, -right[0] + 0] };
}

/** The nudge action for an arrow. On the plan (or with no azimuth yet) the arrows keep their plan meaning. */
export function nudgeFor(dir: NudgeDirection, view: NudgeView, azimuth: number | null | undefined, step: number = NUDGE_STEP): { type: 'nudge'; dx: number; dz: number } {
  const axes = view === '3d' && azimuth !== null && azimuth !== undefined ? screenAxes(azimuth) : PLAN_AXES;
  const sign = dir === 'right' || dir === 'up' ? 1 : -1;
  const axis = dir === 'left' || dir === 'right' ? axes.right : axes.up;
  return { type: 'nudge', dx: sign * axis[0] * step + 0, dz: sign * axis[1] * step + 0 };
}
