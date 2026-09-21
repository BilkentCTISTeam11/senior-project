export interface CameraPose {
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
}

/**
 * A pose seen from its target: yaw (`atan2(x, z)` of the camera offset), polar angle from +Y and
 * distance. Flying between two of these keeps the camera-to-target vector well defined all the way;
 * a straight blend of positions and targets collapses it to ~0 when the two poses look at each
 * other's side of the room (wall-to-wall elevation), which flips the view.
 */
export interface OrbitPose {
  target: [number, number, number];
  yaw: number;
  polar: number;
  distance: number;
  fov: number;
}

/**
 * Where the 3D top-down view puts the 3D camera: straight above `center` (x, z), `distance` over the
 * target at floor level, looking down — 0° from the vertical. It is only a position: from there the
 * camera orbits, tilts, pans and zooms like any 3D view. The 1 mm shift toward +z only fixes the
 * screen orientation, the same as the 2D top view (the first wall, at -z, at the top).
 */
export function overheadPose(
  center: [x: number, z: number],
  distance: number,
  fov: number,
  targetY = 0.3,
): CameraPose {
  return {
    position: [center[0], targetY + distance, center[1] + 0.001],
    target: [center[0], targetY, center[1]],
    fov,
  };
}

/** Smooth, symmetric acceleration and deceleration for the editor camera. */
export function easeInOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return clamped < 0.5
    ? 4 * clamped * clamped * clamped
    : 1 - Math.pow(-2 * clamped + 2, 3) / 2;
}

export function orbitPoseOf(pose: CameraPose): OrbitPose {
  const dx = pose.position[0] - pose.target[0];
  const dy = pose.position[1] - pose.target[1];
  const dz = pose.position[2] - pose.target[2];
  const distance = Math.hypot(dx, dy, dz);
  return {
    target: [pose.target[0], pose.target[1], pose.target[2]],
    yaw: Math.atan2(dx, dz),
    polar: distance > 0 ? Math.acos(Math.max(-1, Math.min(1, dy / distance))) : Math.PI / 2,
    distance,
    fov: pose.fov,
  };
}

/** Signed angle from `from` to `to` along the shorter way round, in (-π, π]. */
export function shortestAngle(from: number, to: number): number {
  const twoPi = Math.PI * 2;
  const wrapped = (((to - from) % twoPi) + twoPi + Math.PI) % twoPi;
  return wrapped - Math.PI === -Math.PI ? Math.PI : wrapped - Math.PI;
}

/**
 * Pose `amount` (0…1, already eased) of the way from one orbit pose to another, written into `out`
 * so the frame loop allocates nothing. Target, polar angle, distance and fov blend linearly, the
 * yaw along its shorter arc; at 0 and 1 the result is the pose itself.
 */
export function interpolateOrbit(
  from: OrbitPose,
  to: OrbitPose,
  amount: number,
  out: CameraPose,
): CameraPose {
  const lerp = (a: number, b: number) => a + (b - a) * amount;
  const tx = lerp(from.target[0], to.target[0]);
  const ty = lerp(from.target[1], to.target[1]);
  const tz = lerp(from.target[2], to.target[2]);
  const yaw = from.yaw + shortestAngle(from.yaw, to.yaw) * amount;
  const polar = lerp(from.polar, to.polar);
  const distance = lerp(from.distance, to.distance);
  const flat = distance * Math.sin(polar);
  out.target[0] = tx;
  out.target[1] = ty;
  out.target[2] = tz;
  out.position[0] = tx + flat * Math.sin(yaw);
  out.position[1] = ty + distance * Math.cos(polar);
  out.position[2] = tz + flat * Math.cos(yaw);
  out.fov = lerp(from.fov, to.fov);
  return out;
}
