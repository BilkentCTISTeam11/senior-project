import { type CanvasSize, type InspectBox, INSPECT_NEAR, boxCorners, projectPoint, type OrbitState, type PixelRect, type Vec3, type ViewOffset } from './inspectCamera';

/** INS-00 3.8 (R1): the alpha an occluder fades to. Composed with the wall/ceiling fade by `min()`. */
export { INSPECT_OCCLUDER_ALPHA as OCCLUDER_ALPHA } from './shellFade';
/** An occluder leaves the set only when it no longer overlaps the target rect grown by `max(10 %, 8 px)` on each side. */
export const LEAVE_MARGIN_FRACTION = 0.1;
export const LEAVE_MARGIN_MIN_PX = 8;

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
  /** The nearest depth of the corners that are in front of the camera. */
  nearest: number;
}

/** The screen rect and nearest depth of the corners of `box` in front of the camera, or null when none is (wholly behind). */
function projectBox(box: InspectBox, orbit: OrbitState, camera: OcclusionCamera): Projected | null {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  let nearest = Infinity;
  let behind = false;
  for (const corner of boxCorners(box)) {
    const p = projectPoint(corner, orbit, camera.fov, camera.canvas, camera.offset);
    if (p.depth < INSPECT_NEAR) {
      behind = true;
      continue;
    }
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
    top = Math.min(top, p.y);
    bottom = Math.max(bottom, p.y);
    nearest = Math.min(nearest, p.depth);
  }
  if (nearest === Infinity) return null;
  // A box that crosses the camera plane fills the view on that side: it covers the target's side of the screen.
  if (behind) return { rect: { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity }, nearest: INSPECT_NEAR };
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
      const projected = projectBox(other.box, orbit, camera);
      if (!projected || projected.nearest >= centre.depth) continue;
      if (overlaps(projected.rect, previous.has(other.id) ? leaveRect : target.rect)) next.add(other.id);
    }
  }
  if (next.size === previous.size && [...next].every((id) => previous.has(id))) return previous;
  return next;
}
