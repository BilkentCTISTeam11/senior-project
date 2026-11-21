import { fluxBoost, OPTIC_TRANSMISSION } from './spotOptics';

/**
 * CV2-20 20b (spec 6.3, 6.4, 14.3, 14.16.1): the procedural cookies (`SpotLight.map`) of the OVAL and WASH optics, as plain numbers; the
 * editor turns them into 64 x 64 `DataTexture`s. A cookie darkens the part of a spot's cone it does not want lit.
 */
export const COOKIE_SIZE = 64;

/** An oval pool is 2:1 (short over long axis). */
export const OVAL_RATIO = 0.5;
/** Width of the soft edge, as a fraction of the radius. */
export const OVAL_SOFT = 0.12;
/**
 * The half-max contour of the soft edge sits at 1 - OVAL_SOFT / 2 = 0.94 of the nominal radius (S0). The edge is scaled by this so the pool
 * reaches the nominal one (the half-angle cone, long axis) at half intensity.
 */
const OVAL_EDGE_SCALE = 1 - OVAL_SOFT / 2;

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** The oval cookie at (u, v) in [-1, 1]: a white ellipse whose long semi-axis spans the cone's full width (u), black outside. */
export function ovalCookieValue(u: number, v: number): number {
  return 1 - smoothstep(1 - OVAL_SOFT, 1, Math.hypot(u, v / OVAL_RATIO) * OVAL_EDGE_SCALE);
}

/** The oval cookie as 64 x 64 bytes (row j = v from -1 to 1, column i = u from -1 to 1). */
export function ovalCookieBytes(): Uint8Array {
  const data = new Uint8Array(COOKIE_SIZE * COOKIE_SIZE);
  for (let j = 0; j < COOKIE_SIZE; j += 1)
    for (let i = 0; i < COOKIE_SIZE; i += 1)
      data[j * COOKIE_SIZE + i] = Math.round(
        255 * ovalCookieValue(((i + 0.5) / COOKIE_SIZE) * 2 - 1, ((j + 0.5) / COOKIE_SIZE) * 2 - 1),
      );
  return data;
}

/** The wall irradiance the wash evens out to, in render units (spec 6.4 `E_target`), for the nominal intensity of a wash. */
export const WASH_TARGET_IRRADIANCE = 1;
/** The roll-off power of the soft minimum: the hard `min(1, target / raw)` of S0 left a visible kink; 6 keeps the plateau and rounds the knee. */
export const WASH_ROLLOFF_POWER = 6;
/** Where the wash is not damped any more: its wall irradiance is leveled for everything above this many metres below the light, and falls off naturally below. */
export const WASH_FLAT_REACH = 1.5;

/** The cookie weight of one point of the wall: a soft minimum of `1` and `target / raw`: 1 where the wall is dim, `target / raw` where it is bright. */
export function washWeight(raw: number): number {
  if (!(raw > 0)) return 1;
  return Math.pow(
    1 + Math.pow(raw / WASH_TARGET_IRRADIANCE, WASH_ROLLOFF_POWER),
    -1 / WASH_ROLLOFF_POWER,
  );
}

/**
 * The wash cookie as one column of `COOKIE_SIZE` weights (row j = v from -1 to 1, every column of the texture is the same), for a spot at
 * height `height` (m) whose nearest wall is `distance` (m) away, aimed at the foot of the perpendicular at half its height (spec 6.4) with
 * cone half-angle `halfAngle` (radians). Row v maps to the point of the wall the light-space v axis reaches (`lookAt`, up = +Y), so the
 * profile follows world up whatever the wall's direction (S0: weight error <= 0.006 at every yaw). The raw wall irradiance per unit
 * intensity is `cos(incidence) / d^2`; it is scaled by the intensity of a nominal wash (`6 * 0.9 * T * boost`) before `washWeight`.
 */
export function washCookieColumn(distance: number, height: number, halfAngle: number): number[] {
  // Light at the origin height, wall plane at z = -distance (the rig's own frame; the wall's real direction only rotates it about Y).
  const target = { y: 0.5 * height, z: -distance };
  const zAxis = norm([0, height - target.y, distance]); // pos - target
  const xAxis = norm(cross([0, 1, 0], zAxis));
  const yAxis = cross(zAxis, xAxis);
  const tan = Math.tan(halfAngle);
  const nominal = 6 * 0.9 * OPTIC_TRANSMISSION.WASH * fluxBoost(halfAngle);
  const column: number[] = [];
  for (let j = 0; j < COOKIE_SIZE; j += 1) {
    const v = ((j + 0.5) / COOKIE_SIZE) * 2 - 1;
    const dir = norm([
      yAxis[0] * v * tan - zAxis[0],
      yAxis[1] * v * tan - zAxis[1],
      yAxis[2] * v * tan - zAxis[2],
    ]);
    if (dir[2] >= -1e-6) {
      column.push(1);
      continue;
    }
    const t = -distance / dir[2];
    // The wall point is at distance t along dir from the light (origin at height `height`); cos(incidence) = |dir.z|.
    column.push(washWeight((nominal * Math.abs(dir[2])) / (t * t)));
  }
  return column;
}

/**
 * The wash cookie fades towards its sides (|u| from `WASH_SIDE_FADE_START` to 1) so the washed stretch of wall has soft ends: the cone itself
 * has an almost hard edge (`WASH_PENUMBRA`), which the top of the wall needs.
 */
export const WASH_SIDE_FADE_START = 0.5;
export function washSideWeight(u: number): number {
  return 1 - smoothstep(WASH_SIDE_FADE_START, 1, Math.abs(u));
}

/** The wash cookie as 64 x 64 bytes: the vertical profile in every row, softened towards the left and right edges. */
export function washCookieBytes(distance: number, height: number, halfAngle: number): Uint8Array {
  const column = washCookieColumn(distance, height, halfAngle);
  const data = new Uint8Array(COOKIE_SIZE * COOKIE_SIZE);
  for (let j = 0; j < COOKIE_SIZE; j += 1)
    for (let i = 0; i < COOKIE_SIZE; i += 1)
      data[j * COOKIE_SIZE + i] = Math.round(
        255 * column[j]! * washSideWeight(((i + 0.5) / COOKIE_SIZE) * 2 - 1),
      );
  return data;
}

/** The cache key of a wash texture: distance and height in 5 cm steps, half-angle in half degrees (a texture is cheap, but never rebuilt each frame). */
export function washCookieKey(distance: number, height: number, halfAngle: number): string {
  const step = (value: number, size: number) => Math.round(value / size);
  return `wash:${step(distance, 0.05)}:${step(height, 0.05)}:${step((halfAngle * 180) / Math.PI, 0.5)}`;
}

type V3 = [number, number, number];
function cross(a: readonly number[], b: readonly number[]): V3 {
  return [
    a[1]! * b[2]! - a[2]! * b[1]!,
    a[2]! * b[0]! - a[0]! * b[2]!,
    a[0]! * b[1]! - a[1]! * b[0]!,
  ];
}
function norm(a: readonly number[]): V3 {
  const l = Math.hypot(a[0]!, a[1]!, a[2]!) || 1;
  return [a[0]! / l, a[1]! / l, a[2]! / l];
}
