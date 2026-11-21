import { type CanvasSize, type InspectBox, INSPECT_NEAR, boxCorners, projectPoint, type OrbitState, type PixelRect, type Vec3, type ViewOffset } from './inspectCamera';

/** INS-00 3.8 (R1): the alpha an occluder fades to. Composed with the wall/ceiling fade by `min()`. */
export { INSPECT_OCCLUDER_ALPHA as OCCLUDER_ALPHA } from './shellFade';
/** An occluder leaves the set only when it no longer overlaps the target rect grown by `max(10 %, 8 px)` on each side. */
export const LEAVE_MARGIN_FRACTION = 0.1;
export const LEAVE_MARGIN_MIN_PX = 8;
/** An item already in the set stays while its nearest depth is under the target centre's depth times this (depth hysteresis). */
export const DEPTH_HOLD_FACTOR = 1.1;
/** A floor item whose top is within this of the target's base (a rug, a support) is never an occluder. */
export const BASE_TOLERANCE = 0.05;

export interface OcclusionCamera {
  /** The camera position and the point it looks at (the orbit target, the item's box centre). */
  position: Vec3;
  target: Vec3;
  /** Vertical field of view in degrees. */
  fov: number;
  canvas: CanvasSize;
  /** The R2 view offset the camera renders with, or null. */
  offset: ViewOffset | null;
}

export interface OtherBox {
  id: string;
  box: InspectBox;
}

/** The orbit that puts a camera at `position` looking at `target` (inverse of `orbitPosition`). */
function orbitOf(position: Vec3, target: Vec3): OrbitState {
  const dx = position[0] - target[0];
  const dy = position[1] - target[1];
  const dz = position[2] - target[2];
  const distance = Math.hypot(dx, dy, dz) || 1e-9;
  return { target, distance, polar: Math.acos(Math.max(-1, Math.min(1, dy / distance))), azimuth: Math.atan2(dx, dz) };
}

interface Projected {
  rect: PixelRect;
  /** The nearest depth of the box in front of the camera. */
  nearest: number;
}

const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/**
 * The screen rect and nearest depth of the part of `box` in front of the near plane, or null when none is (wholly behind). An edge
 * that crosses the near plane is clipped to it, so a box around or beside the camera yields the rect of what is really visible
 * rather than a rect that covers everything.
 */
function projectBox(box: InspectBox, orbit: OrbitState, camera: OcclusionCamera): Projected | null {
  const corners = boxCorners(box);
  const projected = corners.map((corner) => projectPoint(corner, orbit, camera.fov, camera.canvas, camera.offset));
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  let nearest = Infinity;
  const include = (p: { x: number; y: number; depth: number }) => {
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
    top = Math.min(top, p.y);
    bottom = Math.max(bottom, p.y);
    nearest = Math.min(nearest, p.depth);
  };
  projected.forEach((p) => {
    if (p.depth >= INSPECT_NEAR) include(p);
  });
  for (let i = 0; i < 8; i++)
    for (let bit = 1; bit < 8; bit <<= 1) {
      const j = i | bit;
      if (j === i) continue;
      const a = projected[i]!;
      const b = projected[j]!;
      if (a.depth >= INSPECT_NEAR === b.depth >= INSPECT_NEAR) continue;
      const t = (INSPECT_NEAR - a.depth) / (b.depth - a.depth);
      include(projectPoint(lerp3(corners[i]!, corners[j]!, t), orbit, camera.fov, camera.canvas, camera.offset));
    }
  if (nearest === Infinity) return null;
  return { rect: { left, top, right, bottom }, nearest };
}

const overlaps = (a: PixelRect, b: PixelRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

function grown(rect: PixelRect): PixelRect {
  const mx = Math.max((rect.right - rect.left) * LEAVE_MARGIN_FRACTION, LEAVE_MARGIN_MIN_PX);
  const my = Math.max((rect.bottom - rect.top) * LEAVE_MARGIN_FRACTION, LEAVE_MARGIN_MIN_PX);
  return { left: rect.left - mx, right: rect.right + mx, top: rect.top - my, bottom: rect.bottom + my };
}

/**
 * R1: which other items hide the target from this camera. Continuous screen-space test, no ray sampling: an item is an
 * occluder when its projected rect overlaps the target's AND its nearest depth is less than the depth of the target centre.
 * Hysteresis by margin: it enters on any overlap and leaves only once clear of the target rect grown by `max(10 %, 8 px)`.
 * Returns `previous` itself when nothing changed, so a caller can compare by identity and touch materials only on a change.
 */
export function occluderSet(
  previous: ReadonlySet<string>,
  targetBox: InspectBox,
  others: readonly OtherBox[],
  camera: OcclusionCamera,
): ReadonlySet<string> {
  const orbit = orbitOf(camera.position, camera.target);
  const target = projectBox(targetBox, orbit, camera);
  const centre = projectPoint(
    [(targetBox.min[0] + targetBox.max[0]) / 2, (targetBox.min[1] + targetBox.max[1]) / 2, (targetBox.min[2] + targetBox.max[2]) / 2],
    orbit,
    camera.fov,
    camera.canvas,
    camera.offset,
  );
  const next = new Set<string>();
  if (target) {
    const leaveRect = grown(target.rect);
    for (const other of others) {
      // Something at or under the target's base (a rug, the support it stands on) cannot hide it.
      if (other.box.max[1] <= targetBox.min[1] + BASE_TOLERANCE) continue;
      const held = previous.has(other.id);
      const projected = projectBox(other.box, orbit, camera);
      if (!projected || projected.nearest >= centre.depth * (held ? DEPTH_HOLD_FACTOR : 1)) continue;
      if (overlaps(projected.rect, held ? leaveRect : target.rect)) next.add(other.id);
    }
  }
  if (next.size === previous.size && [...next].every((id) => previous.has(id))) return previous;
  return next;
}
