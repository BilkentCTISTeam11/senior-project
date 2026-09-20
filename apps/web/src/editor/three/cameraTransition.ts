export interface CameraPose {
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
}

/** Smooth, symmetric acceleration and deceleration for the editor camera. */
export function easeInOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return clamped < 0.5
    ? 4 * clamped * clamped * clamped
    : 1 - Math.pow(-2 * clamped + 2, 3) / 2;
}

/** Interpolates every component of a camera pose after applying the standard editor easing. */
export function interpolatePose(from: CameraPose, to: CameraPose, t: number): CameraPose {
  const amount = easeInOutCubic(t);
  const lerp = (a: number, b: number) => a + (b - a) * amount;
  return {
    position: [
      lerp(from.position[0], to.position[0]),
      lerp(from.position[1], to.position[1]),
      lerp(from.position[2], to.position[2]),
    ],
    target: [
      lerp(from.target[0], to.target[0]),
      lerp(from.target[1], to.target[1]),
      lerp(from.target[2], to.target[2]),
    ],
    fov: lerp(from.fov, to.fov),
  };
}

/** The pure transition boundary used by the rig and its restart-from-current tests. */
export function transitionPose(
  from: CameraPose,
  to: CameraPose,
  elapsedMs: number,
  durationMs: number,
): { pose: CameraPose; complete: boolean } {
  if (durationMs <= 0) return { pose: to, complete: true };
  const progress = Math.max(0, Math.min(1, elapsedMs / durationMs));
  return { pose: interpolatePose(from, to, progress), complete: progress === 1 };
}
