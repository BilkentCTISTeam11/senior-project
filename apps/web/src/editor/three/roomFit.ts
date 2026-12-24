import { MathUtils, Vector3 } from 'three';
import type { CameraPose } from './cameraTransition';
import type { VisibleWindow } from './sunHandleFrame';

/**
 * GENEL-09: the start pose of a view shows the whole room in the part of the canvas that no control covers, at any aspect ratio.
 * Pure maths; `CameraRig` applies the poses.
 */

export const WHOLE_CANVAS: VisibleWindow = { left: 0, right: 1, top: 0, bottom: 1 };
/** Tailwind's `md`: below it the editor has its phone layout. */
const PHONE_BELOW = 768;
/** What the editor's controls take from each edge, with a small gap (EditorShell, ToolRail and Fab classes), CSS px. */
const PHONE_CHROME = { left: 8, right: 68, top: 64, bottom: 68 };
/** From 768 px up the top and bottom rows sit in the corners, where a room does not reach; notices come up in the middle of the top. */
const DESKTOP_CHROME = { left: 8, right: 96, top: 72, bottom: 16 };
const GAP = 8;
/** A panel that leaves less than this has nothing to frame a room into. */
const MIN_FREE_PX = 160;
/** The controls never take more than this share of a side (a tiny canvas). */
const MAX_CHROME = 0.7;

/** The fractions `from`..`to` of a side that is free between two insets in px. */
function between(start: number, end: number, size: number): [number, number] {
  const scale = Math.min(1, (size * MAX_CHROME) / (start + end));
  return [(start * scale) / size, 1 - (end * scale) / size];
}

/** The part of the canvas no control covers. `covered`: px under an open panel, from the bottom on a phone, from the right above it. */
export function freeWindow(width: number, height: number, covered = 0): VisibleWindow {
  const w = Math.max(width, 1);
  const h = Math.max(height, 1);
  const phone = w < PHONE_BELOW;
  const chrome = { ...(phone ? PHONE_CHROME : DESKTOP_CHROME) };
  const edge = phone ? 'bottom' : 'right';
  const free = (phone ? h : w) - covered - GAP - (phone ? chrome.top : chrome.left);
  if (covered > 0 && free >= MIN_FREE_PX) chrome[edge] = Math.max(chrome[edge], covered + GAP);
  const [left, right] = between(chrome.left, chrome.right, w);
  const [top, bottom] = between(chrome.top, chrome.bottom, h);
  return { left, right, top, bottom };
}

/** What has to be on screen: the room's corners on the floor and at the ceiling. */
export function roomPoints(floorPolygon: readonly (readonly [number, number])[], ceilingHeight: number): Vector3[] {
  return floorPolygon.flatMap(([x, z]) => [new Vector3(x, 0, z), new Vector3(x, ceilingHeight, z)]);
}

/** The camera's axes, and the window's edges as slopes from the view ray. */
function viewOf(pose: CameraPose, aspect: number, window: VisibleWindow) {
  const forward = new Vector3(...pose.target).sub(new Vector3(...pose.position)).normalize();
  const right = forward.clone().cross(new Vector3(0, 1, 0));
  // Straight down: the screen's right is the world's x.
  if (right.lengthSq() < 1e-12) right.set(1, 0, 0);
  right.normalize();
  const up = right.clone().cross(forward);
  const tanY = Math.tan(MathUtils.degToRad(pose.fov) / 2);
  const tanX = tanY * aspect;
  return {
    forward, right, up,
    x: { min: (2 * window.left - 1) * tanX, max: (2 * window.right - 1) * tanX },
    y: { min: (1 - 2 * window.bottom) * tanY, max: (1 - 2 * window.top) * tanY },
  };
}

/** True when `pose` already shows every point inside `window`. */
export function posePointsFit(pose: CameraPose, points: readonly Vector3[], aspect: number, window: VisibleWindow): boolean {
  const view = viewOf(pose, aspect, window);
  const eye = new Vector3(...pose.position);
  return points.every((p) => {
    const from = p.clone().sub(eye);
    const depth = from.dot(view.forward);
    if (depth <= 0) return false;
    const x = from.dot(view.right) / depth;
    const y = from.dot(view.up) / depth;
    return x >= view.x.min && x <= view.x.max && y >= view.y.min && y <= view.y.max;
  });
}

/**
 * The nearest pose with the direction and the lens of `pose` that shows every point inside `window`, in its middle on the axis with room to
 * spare. The target keeps its depth, so the camera orbits about the same distance into the room as before.
 *
 * Along one screen axis a point at (r, depth f) is inside while `min <= (r - eye) / (f - eyeDepth) <= max`. That gives the eye an
 * interval, `[a + max * eyeDepth, b + min * eyeDepth]` with `a = max(r - max * f)` and `b = min(r - min * f)`; it closes at the
 * largest `eyeDepth` that still fits.
 */
export function fitPose(pose: CameraPose, points: readonly Vector3[], aspect: number, window: VisibleWindow): CameraPose {
  const view = viewOf(pose, aspect, window);
  const depths = points.map((p) => p.dot(view.forward));
  const axis = (direction: Vector3, { min, max }: { min: number; max: number }) => {
    let a = -Infinity;
    let b = Infinity;
    points.forEach((p, i) => {
      const r = p.dot(direction);
      a = Math.max(a, r - max * depths[i]!);
      b = Math.min(b, r - min * depths[i]!);
    });
    return { nearest: (b - a) / (max - min), at: (depth: number) => (a + max * depth + b + min * depth) / 2 };
  };
  const x = axis(view.right, view.x);
  const y = axis(view.up, view.y);
  const depth = Math.min(x.nearest, y.nearest);
  const eye = new Vector3()
    .addScaledVector(view.right, x.at(depth))
    .addScaledVector(view.up, y.at(depth))
    .addScaledVector(view.forward, depth);
  const target = eye.clone().addScaledVector(view.forward, new Vector3(...pose.target).dot(view.forward) - depth);
  return { ...pose, position: eye.toArray(), target: target.toArray() };
}

/**
 * The orthographic 2D top view: half the height of the frame in metres, and how far the camera moves from the room's centre so the room
 * lands in the middle of `window`. A room that fits `keep` at the usual size keeps it.
 */
export function fitOrthoTop(
  room: { width: number; depth: number; span: number },
  aspect: number,
  keep: VisibleWindow,
  window: VisibleWindow = keep,
): { half: number; x: number; z: number } {
  const usual = room.span * 0.62;
  const edge = Math.min(1 - 2 * keep.left, 2 * keep.right - 1);
  const edgeY = Math.min(1 - 2 * keep.top, 2 * keep.bottom - 1);
  if (room.width / 2 <= usual * aspect * edge && room.depth / 2 <= usual * edgeY) return { half: usual, x: 0, z: 0 };
  const half = Math.max(room.width / (2 * aspect * (window.right - window.left)), room.depth / (2 * (window.bottom - window.top)));
  // The window's centre in normalised device coordinates; the screen's up is the world's -z.
  const centreX = window.left + window.right - 1;
  const centreY = 1 - (window.top + window.bottom);
  return { half, x: -centreX * half * aspect || 0, z: centreY * half || 0 };
}
