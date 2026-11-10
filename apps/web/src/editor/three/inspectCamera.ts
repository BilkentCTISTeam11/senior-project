import type { AnchorType } from '@keyif/scene-schema';
import type { CameraPose } from './cameraTransition';
import { lightingVisibleWindow, type SheetSnap } from '../sheets/sheetSnap';
import type { VisibleWindow } from './sunHandleFrame';

/**
 * INS-00 section 3.5: the pure camera maths of the product inspect mode. Boxes, the fit of an item into the visible
 * part of the canvas, zoom and angle limits, the wall cut-away test, and the pose save and restore. No three.js
 * objects, no store, no React: CameraRig (INS-3) and the visual treatment (INS-4) call these.
 *
 * Frames used here, the same as OrbitControls and `cameraTransition.ts`: the camera sits at
 * `target + distance * (sin polar * sin azimuth, cos polar, sin polar * cos azimuth)`. The azimuth is measured from +Z
 * towards +X (`atan2(x, z)` of the camera offset), the polar angle from +Y.
 */

export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];

/** Camera near plane of the editor viewport (`Viewport.tsx`); inspect never changes it. */
export const INSPECT_NEAR = 0.05;
/** Camera far plane of the editor viewport. */
export const INSPECT_FAR = 200;
/** No inspect camera sits further than half the far plane from its target. */
export const MAX_INSPECT_DISTANCE = INSPECT_FAR / 2;
/** The widest vertical field of view inspect widens to on a narrow canvas, in degrees. */
export const MAX_INSPECT_FOV = 100;
/** Vertical field of view of the editor perspective camera, in degrees. */
export const INSPECT_FOV = 50;
/** The item fills this share of the shorter side of the visible window at the start pose. */
export const FILL_TARGET = 0.55;
export const FILL_BAND = { min: 0.45, max: 0.65 } as const;
/** Zoom floor in metres, however small the item. */
export const MIN_DISTANCE_FLOOR = 0.25;
/** The camera never goes lower than this above the floor. */
export const FLOOR_CLEARANCE = 0.05;
/** A wall item can be orbited this far either side of its wall's inward normal. */
export const WALL_AZIMUTH_HALF_RANGE = (80 * Math.PI) / 180;
/** An item with two walls within this distance (m) of its box is a corner item. */
export const CORNER_WALL_DISTANCE = 0.3;

const DEG = Math.PI / 180;

// ---------------------------------------------------------------------------------------------------------------------
// Boxes
// ---------------------------------------------------------------------------------------------------------------------

/** A world axis-aligned box. */
export interface InspectBox {
  min: Vec3;
  max: Vec3;
}

export interface BoxSize {
  width: number;
  depth: number;
  height: number;
}

/**
 * The world AABB of an item: its `size` (the product's geometric size, or the item's own custom size: the caller
 * passes the effective one) standing on `position` (the base centre of its footprint, so y runs from `position.y` up
 * by `height`), turned by `rotationY` about Y. The same turn as `footprintCorners` in scene-engine. Never from the
 * mesh: that would include outlines, helpers and glow.
 */
export function itemBox(item: {
  position: { x: number; y: number; z: number };
  rotationY: number;
  size: BoxSize;
}): InspectBox {
  const c = Math.cos(item.rotationY);
  const s = Math.sin(item.rotationY);
  const hw = item.size.width / 2;
  const hd = item.size.depth / 2;
  // Half extents of a rotated rectangle on each world axis.
  const ex = Math.abs(hw * c) + Math.abs(hd * s);
  const ez = Math.abs(hw * s) + Math.abs(hd * c);
  return {
    min: [item.position.x - ex, item.position.y, item.position.z - ez],
    max: [item.position.x + ex, item.position.y + item.size.height, item.position.z + ez],
  };
}

/**
 * The oriented floor footprint of an item, four (x, z) corners (the same turn as `footprintCorners` in scene-engine).
 * Corner detection reads this, not the AABB, which is larger for a turned item.
 */
export function itemFootprint(item: {
  position: { x: number; z: number };
  rotationY: number;
  size: Pick<BoxSize, 'width' | 'depth'>;
}): [Vec2, Vec2, Vec2, Vec2] {
  const c = Math.cos(item.rotationY);
  const s = Math.sin(item.rotationY);
  const hw = item.size.width / 2;
  const hd = item.size.depth / 2;
  const corner = (x: number, z: number): Vec2 => [item.position.x + x * c + z * s, item.position.z - x * s + z * c];
  return [corner(-hw, -hd), corner(hw, -hd), corner(hw, hd), corner(-hw, hd)];
}

/** The union of several boxes (a modular composition is the union of its members). Throws on an empty list. */
export function unionBox(boxes: readonly InspectBox[]): InspectBox {
  if (boxes.length === 0) throw new Error('unionBox needs at least one box');
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const box of boxes) {
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i]!, box.min[i]!);
      max[i] = Math.max(max[i]!, box.max[i]!);
    }
  }
  return { min, max };
}

export function boxCenter(box: InspectBox): [number, number, number] {
  return [
    (box.min[0] + box.max[0]) / 2,
    (box.min[1] + box.max[1]) / 2,
    (box.min[2] + box.max[2]) / 2,
  ];
}

/** Half the box diagonal: the radius of the sphere round its centre that holds it. */
export function boxRadius(box: InspectBox): number {
  return Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) / 2;
}

export function boxCorners(box: InspectBox): Vec3[] {
  const corners: Vec3[] = [];
  for (const x of [box.min[0], box.max[0]])
    for (const y of [box.min[1], box.max[1]])
      for (const z of [box.min[2], box.max[2]]) corners.push([x, y, z]);
  return corners;
}

// ---------------------------------------------------------------------------------------------------------------------
// Projection with the R2 view offset
// ---------------------------------------------------------------------------------------------------------------------

export interface CanvasSize {
  width: number;
  height: number;
}

/** The arguments of `PerspectiveCamera.setViewOffset(fullWidth, fullHeight, x, y, width, height)`. */
export interface ViewOffset {
  fullWidth: number;
  fullHeight: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A pixel rectangle from the canvas's top-left corner. */
export interface PixelRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function windowPixels(canvas: CanvasSize, visible: VisibleWindow): PixelRect {
  return {
    left: visible.left * canvas.width,
    right: visible.right * canvas.width,
    top: visible.top * canvas.height,
    bottom: visible.bottom * canvas.height,
  };
}

const rectWidth = (rect: PixelRect) => rect.right - rect.left;
const rectHeight = (rect: PixelRect) => rect.bottom - rect.top;

/**
 * R2: the `setViewOffset` arguments that slide the projection so the point the camera looks at (the orbit target,
 * which sits at the canvas centre) lands at the centre of the visible window instead. The view keeps the canvas's own
 * size: the offset is the vector from the window centre to the canvas centre, so a window left of or above the middle
 * gets a positive offset. Not rounded; three.js takes fractions.
 */
export function viewOffsetFor(canvas: CanvasSize, visible: VisibleWindow): ViewOffset {
  const window = windowPixels(canvas, visible);
  const centreX = (window.left + window.right) / 2;
  const centreY = (window.top + window.bottom) / 2;
  return {
    fullWidth: canvas.width,
    fullHeight: canvas.height,
    x: canvas.width / 2 - centreX,
    y: canvas.height / 2 - centreY,
    width: canvas.width,
    height: canvas.height,
  };
}

export interface OrbitState {
  target: Vec3;
  azimuth: number;
  polar: number;
  distance: number;
}

export function orbitPosition(orbit: OrbitState): [number, number, number] {
  const sinPolar = Math.sin(orbit.polar);
  return [
    orbit.target[0] + orbit.distance * sinPolar * Math.sin(orbit.azimuth),
    orbit.target[1] + orbit.distance * Math.cos(orbit.polar),
    orbit.target[2] + orbit.distance * sinPolar * Math.cos(orbit.azimuth),
  ];
}

interface CameraBasis {
  position: Vec3;
  forward: Vec3;
  right: Vec3;
  up: Vec3;
}

/** The basis `Object3D.lookAt` gives a camera at `orbit` looking at its target, world up +Y. */
function basisOf(orbit: OrbitState): CameraBasis {
  const position = orbitPosition(orbit);
  const fx = orbit.target[0] - position[0];
  const fy = orbit.target[1] - position[1];
  const fz = orbit.target[2] - position[2];
  const flen = Math.hypot(fx, fy, fz) || 1;
  const forward: Vec3 = [fx / flen, fy / flen, fz / flen];
  // right = forward x up(0, 1, 0)
  const rlen = Math.hypot(forward[2], forward[0]);
  const right: Vec3 = rlen < 1e-9 ? [1, 0, 0] : [-forward[2] / rlen, 0, forward[0] / rlen];
  // up = right x forward
  const up: Vec3 = [
    right[1] * forward[2] - right[2] * forward[1],
    right[2] * forward[0] - right[0] * forward[2],
    right[0] * forward[1] - right[1] * forward[0],
  ];
  return { position, forward, right, up };
}

export interface ScreenPoint {
  /** Pixels from the canvas's left edge. */
  x: number;
  /** Pixels from the canvas's top edge. */
  y: number;
  /** Distance along the view direction; <= 0 is behind the camera. */
  depth: number;
}

function projectWith(
  basis: CameraBasis,
  point: Vec3,
  fov: number,
  canvas: CanvasSize,
  offset: ViewOffset | null,
): ScreenPoint {
  const dx = point[0] - basis.position[0];
  const dy = point[1] - basis.position[1];
  const dz = point[2] - basis.position[2];
  const depth = dx * basis.forward[0] + dy * basis.forward[1] + dz * basis.forward[2];
  const sideways = dx * basis.right[0] + dy * basis.right[1] + dz * basis.right[2];
  const upwards = dx * basis.up[0] + dy * basis.up[1] + dz * basis.up[2];
  const tanY = Math.tan((fov * DEG) / 2);
  const safeDepth = depth > 1e-9 ? depth : 1e-9;
  const ndcX = sideways / (safeDepth * tanY * (canvas.width / canvas.height));
  const ndcY = upwards / (safeDepth * tanY);
  // The full (unoffset) view maps NDC to the canvas; the view offset then shifts the rendered sub-rectangle.
  const fullX = (ndcX * 0.5 + 0.5) * (offset?.fullWidth ?? canvas.width);
  const fullY = (0.5 - ndcY * 0.5) * (offset?.fullHeight ?? canvas.height);
  return { x: fullX - (offset?.x ?? 0), y: fullY - (offset?.y ?? 0), depth };
}

/**
 * Where a world point lands on the canvas (CSS pixels from the top-left) for a camera at `orbit`, with the R2 view
 * offset applied the way `PerspectiveCamera.setViewOffset` applies it. `fov` is the vertical field of view in degrees
 * and the aspect is the canvas's. Pass `null` for no offset.
 */
export function projectPoint(
  point: Vec3,
  orbit: OrbitState,
  fov: number,
  canvas: CanvasSize,
  offset: ViewOffset | null,
): ScreenPoint {
  return projectWith(basisOf(orbit), point, fov, canvas, offset);
}

/**
 * The screen rectangle that holds all eight corners of `box`, or `null` when a corner is not in front of the camera
 * (the fit never goes there: its minimum distance keeps every corner past the near plane).
 */
export function projectedRect(
  box: InspectBox,
  orbit: OrbitState,
  fov: number,
  canvas: CanvasSize,
  offset: ViewOffset | null,
): PixelRect | null {
  const basis = basisOf(orbit);
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const corner of boxCorners(box)) {
    const p = projectWith(basis, corner, fov, canvas, offset);
    if (p.depth < INSPECT_NEAR) return null;
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
    top = Math.min(top, p.y);
    bottom = Math.max(bottom, p.y);
  }
  return { left, top, right, bottom };
}

/**
 * "Fills": `max(projected width, projected height)` over the shorter side of the visible window. `Infinity` for a
 * box that is not wholly in front of the camera.
 */
export function fillsOf(rect: PixelRect | null, visible: PixelRect): number {
  if (!rect) return Infinity;
  const shorter = Math.min(rectWidth(visible), rectHeight(visible));
  if (!(shorter > 0) || !Number.isFinite(shorter)) return Infinity;
  return Math.max(rectWidth(rect), rectHeight(rect)) / shorter;
}

function insideRect(rect: PixelRect | null, window: PixelRect): boolean {
  return (
    rect !== null &&
    rect.left >= window.left &&
    rect.right <= window.right &&
    rect.top >= window.top &&
    rect.bottom <= window.bottom
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Visible window
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Room kept clear at the top of the canvas for the × pill and the W×D×H label, in px (a 44 px pill, the label, gaps). It
 * is the same 90 px `lightingVisibleWindow` keeps below the top bar, so an open sheet and no sheet agree.
 */
export const INSPECT_TOP_RESERVE_PX = 90;
/** The visible window is never shorter than this many px (a full phone sheet leaves little). */
export const MIN_WINDOW_HEIGHT_PX = 160;

/**
 * The part of the canvas the inspect fit uses: what the open panel leaves (`lightingVisibleWindow`, the same sheet
 * maths as the lighting frame) below the × pill and label. `snap` is the phone sheet snap, `null` for no phone sheet;
 * `sheetOpen` says a panel is open at all (on desktop it is the right-hand card). With no panel the whole canvas
 * minus the top reserve is used. The item toolbar floats with the item (it is anchored to it), so it is not
 * subtracted here.
 */
export function inspectVisibleWindow(
  canvas: CanvasSize,
  snap: SheetSnap | null,
  sheetOpen: boolean,
): VisibleWindow {
  const height = Math.max(canvas.height, 1);
  const reserve = Math.min(0.3, INSPECT_TOP_RESERVE_PX / height);
  const minHeight = Math.max(0.1, MIN_WINDOW_HEIGHT_PX / height);
  if (!sheetOpen) return { left: 0, right: 1, top: reserve, bottom: 1 };
  const base = lightingVisibleWindow(canvas.width, canvas.height, canvas.width < 768 ? snap : null);
  const top = Math.max(base.top, reserve);
  return { ...base, top, bottom: Math.min(1, Math.max(base.bottom, top + minHeight)) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Zoom, fit and angle limits
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The vertical field of view inspect uses: `base` (50 degrees), widened on a narrow (portrait) canvas so the horizontal
 * field of view is at least `base` too, up to `MAX_INSPECT_FOV`. Carried in `CameraPose.fov`; exit restores the saved one.
 */
export function inspectFov(canvas: CanvasSize, base: number = INSPECT_FOV): number {
  const aspect = canvas.width / canvas.height;
  if (!(aspect > 0) || !Number.isFinite(aspect) || aspect >= 1) return base;
  const wide = 2 * Math.atan(Math.tan((base * DEG) / 2) / aspect) / DEG;
  return Math.min(MAX_INSPECT_FOV, Math.max(base, wide));
}

const finite3 = (v: Vec3) => Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
/** Finite, ordered box. */
export function isUsableBox(box: InspectBox): boolean {
  return finite3(box.min) && finite3(box.max) && box.max[0] >= box.min[0] && box.max[1] >= box.min[1] && box.max[2] >= box.min[2];
}
/** A canvas with a positive, finite size and a visible window with a positive, finite shorter side. */
export function isUsableView(canvas: CanvasSize, visible: VisibleWindow): boolean {
  if (!(canvas.width > 0 && canvas.height > 0 && Number.isFinite(canvas.width) && Number.isFinite(canvas.height))) return false;
  const window = windowPixels(canvas, visible);
  return Math.min(rectWidth(window), rectHeight(window)) > 0 && Number.isFinite(rectWidth(window)) && Number.isFinite(rectHeight(window));
}

/**
 * `max(r + 2 * near, 0.25 m)`, `r` the half diagonal of the box. Never above `MAX_INSPECT_DISTANCE`; a box so large that
 * `r + 2 * near` itself passes the cap cannot be inspected (`enterPose` returns null).
 */
export function minInspectDistance(box: InspectBox): number {
  return Math.min(Math.max(boxRadius(box) + 2 * INSPECT_NEAR, MIN_DISTANCE_FLOOR), MAX_INSPECT_DISTANCE);
}

/**
 * `min(3 * d0, 1.5 * roomSpan)`, and never below `d0`, never above `MAX_INSPECT_DISTANCE` (unless `d0` is, which the fit
 * keeps under it). A missing or invalid `roomSpan` leaves `3 * d0`.
 */
export function maxInspectDistance(startDistance: number, roomSpan: number): number {
  const span = roomSpan > 0 && Number.isFinite(roomSpan) ? 1.5 * roomSpan : Infinity;
  return Math.max(startDistance, Math.min(3 * startDistance, span, MAX_INSPECT_DISTANCE));
}

export interface FitResult {
  distance: number;
  /** The fills measure at `distance`. */
  fills: number;
  /**
   * True when the item already fills LESS than the target at the minimum zoom distance, so the minimum set the distance
   * (only tiny items, under about 10 cm). The item then fills `fills`, below the target.
   */
  atMinimum: boolean;
  /** True when even `MAX_INSPECT_DISTANCE` does not bring the fill down to the target: the distance is the cap. */
  capped: boolean;
}

/**
 * The start distance: the smallest distance, not below the minimum zoom distance, at which the projected box (all 8
 * corners, with the R2 view offset) fills `fillTarget` of the visible window's shorter side and lies wholly inside the
 * window. Bisection on the projected box, not a bounding sphere. The camera looks at the box centre. Distances stop at
 * `MAX_INSPECT_DISTANCE` (`capped`). Returns `null` for a non-finite or inverted box, an unusable canvas or window, or a
 * box too large to stand in front of within the cap.
 */
export function fitDistance(
  box: InspectBox,
  angles: { azimuth: number; polar: number },
  fov: number,
  canvas: CanvasSize,
  visible: VisibleWindow,
  fillTarget: number = FILL_TARGET,
): FitResult | null {
  if (!isUsableBox(box) || !isUsableView(canvas, visible) || !(fov > 0 && fov < 180)) return null;
  if (boxRadius(box) + 2 * INSPECT_NEAR > MAX_INSPECT_DISTANCE) return null;
  const target = boxCenter(box);
  const offset = viewOffsetFor(canvas, visible);
  const window = windowPixels(canvas, visible);
  const rectAt = (distance: number) =>
    projectedRect(box, { target, azimuth: angles.azimuth, polar: angles.polar, distance }, fov, canvas, offset);
  const fillsAt = (distance: number) => fillsOf(rectAt(distance), window);
  const fitsAt = (distance: number) =>
    fillsAt(distance) <= fillTarget && insideRect(rectAt(distance), window);

  const minimum = minInspectDistance(box);
  if (fitsAt(minimum)) return { distance: minimum, fills: fillsAt(minimum), atMinimum: true, capped: false };
  if (!fitsAt(MAX_INSPECT_DISTANCE))
    return { distance: MAX_INSPECT_DISTANCE, fills: fillsAt(MAX_INSPECT_DISTANCE), atMinimum: false, capped: true };
  let low = minimum;
  let high = Math.min(minimum * 2, MAX_INSPECT_DISTANCE);
  while (high < MAX_INSPECT_DISTANCE && !fitsAt(high)) {
    low = high;
    high = Math.min(high * 2, MAX_INSPECT_DISTANCE);
  }
  for (let i = 0; i < 60 && high - low > 1e-6; i++) {
    const mid = (low + high) / 2;
    if (fitsAt(mid)) high = mid;
    else low = mid;
  }
  return { distance: high, fills: fillsAt(high), atMinimum: false, capped: false };
}

export interface PolarAnchorLimits {
  min: number;
  max: number;
}

/** Per anchor: the inspect polar range before the floor clamp, in radians. Surface items orbit like floor items. */
export const POLAR_ANCHOR_LIMITS: Record<AnchorType, PolarAnchorLimits> = {
  FLOOR: { min: 15 * DEG, max: 85 * DEG },
  SURFACE: { min: 15 * DEG, max: 85 * DEG },
  CEILING: { min: 95 * DEG, max: 165 * DEG },
  WALL: { min: 20 * DEG, max: 160 * DEG },
};

/** Where the start pose looks from, as a polar angle per anchor: floor/surface 60, ceiling 120 (up), wall 80. */
export const START_POLAR: Record<AnchorType, number> = {
  FLOOR: 60 * DEG,
  SURFACE: 60 * DEG,
  CEILING: 120 * DEG,
  WALL: 80 * DEG,
};

export interface PolarLimits {
  min: number;
  max: number;
  /** True when the geometry would have put the max below the min (a flagged case); then `max === min`. */
  inverted: boolean;
}

/**
 * The polar range at the camera distance `distance` from a centre at height `centreY`. The max is
 * `min(anchorMax, acos(clamp((0.05 - centreY) / distance, -1, 1)))`, which keeps the camera at least 0.05 m above the
 * floor. The acos argument is clamped (R5), so a low item close up gives a finite angle. If the floor clamp ever pushes
 * the max under the min, the max is set to the min and `inverted` is set: OrbitControls never gets inverted limits.
 * Call it again whenever the distance changes.
 */
export function polarLimits(anchor: AnchorType, centreY: number, distance: number): PolarLimits {
  const anchorLimits = POLAR_ANCHOR_LIMITS[anchor];
  const argument = Math.max(
    -1,
    Math.min(1, (FLOOR_CLEARANCE - centreY) / Math.max(distance, 1e-6)),
  );
  const max = Math.min(anchorLimits.max, Math.acos(argument));
  if (!(max >= anchorLimits.min)) return { min: anchorLimits.min, max: anchorLimits.min, inverted: true };
  return { min: anchorLimits.min, max, inverted: false };
}

export interface AzimuthLimits {
  /** For OrbitControls `minAzimuthAngle`, in [-π, π]. */
  min: number;
  /** For OrbitControls `maxAzimuthAngle`, in [-π, π]. When the range crosses ±π, `min > max`. */
  max: number;
  /** True when the range crosses ±π (OrbitControls reads `min > max` as a range through the wrap). */
  wraps: boolean;
  /** The wall's inward-normal azimuth, the middle of the range. */
  centre: number;
}

const wrapPi = (angle: number): number => {
  const twoPi = Math.PI * 2;
  const wrapped = ((((angle + Math.PI) % twoPi) + twoPi) % twoPi) - Math.PI;
  // Keep +π as +π, so a range ending exactly on the seam stays well ordered.
  return wrapped === -Math.PI && angle > 0 ? Math.PI : wrapped;
};

/** Azimuth (OrbitControls frame, +Z towards +X) of a direction on the XZ plane. */
export function azimuthOfNormal(normal: Vec2): number {
  return Math.atan2(normal[0], normal[1]);
}

/**
 * Wall items: OrbitControls azimuth limits of the wall's inward normal ± 80°, converted into its frame (azimuth from
 * +Z towards +X, `atan2(nx, nz)`) with the wrap at ±π handled the way OrbitControls reads it: both ends are
 * normalised into [-π, π], and `min > max` means the allowed range runs through ±π.
 */
export function wallAzimuthLimits(
  inwardNormal: Vec2,
  halfRange: number = WALL_AZIMUTH_HALF_RANGE,
): AzimuthLimits {
  const centre = azimuthOfNormal(inwardNormal);
  const min = wrapPi(centre - halfRange);
  const max = wrapPi(centre + halfRange);
  return { min, max, wraps: min > max, centre };
}

// ---------------------------------------------------------------------------------------------------------------------
// Start angles
// ---------------------------------------------------------------------------------------------------------------------

/** A room wall as `wallsOf` returns it (extra fields are fine). */
export interface InspectWall {
  index: number;
  start: Vec2;
  end: Vec2;
  inwardNormal: Vec2;
}

function pointToSegmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const abx = b[0] - a[0];
  const abz = b[1] - a[1];
  const lengthSquared = abx * abx + abz * abz;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * abz) / lengthSquared));
  return Math.hypot(p[0] - (a[0] + t * abx), p[1] - (a[1] + t * abz));
}

/** Is `p` inside the convex polygon (either winding)? */
function insideConvex(p: Vec2, polygon: readonly Vec2[]): boolean {
  let sign = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    if (cross === 0) continue;
    const side = cross > 0 ? 1 : -1;
    if (sign === 0) sign = side;
    else if (side !== sign) return false;
  }
  return true;
}

function segmentsCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const orient = (p: Vec2, q: Vec2, r: Vec2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = orient(c, d, a);
  const d2 = orient(c, d, b);
  const d3 = orient(a, b, c);
  const d4 = orient(a, b, d);
  return d1 * d2 <= 0 && d3 * d4 <= 0;
}

/** The (x, z) rectangle of a box, as a quad. The fallback footprint when no oriented one is given. */
export function boxFootprint(box: InspectBox): [Vec2, Vec2, Vec2, Vec2] {
  return [
    [box.min[0], box.min[2]],
    [box.max[0], box.min[2]],
    [box.max[0], box.max[2]],
    [box.min[0], box.max[2]],
  ];
}

/**
 * Distance in the XZ plane between a wall segment and a convex footprint (an oriented quad: `itemFootprint`); 0 when they
 * touch or cross.
 */
export function wallDistanceToFootprint(
  wall: Pick<InspectWall, 'start' | 'end'>,
  footprint: readonly Vec2[],
): number {
  const edges = footprint.map((a, i) => [a, footprint[(i + 1) % footprint.length]!] as const);
  if (insideConvex(wall.start, footprint) || insideConvex(wall.end, footprint)) return 0;
  if (edges.some(([a, b]) => segmentsCross(wall.start, wall.end, a, b))) return 0;
  return Math.min(
    ...footprint.map((corner) => pointToSegmentDistance(corner, wall.start, wall.end)),
    ...edges.flatMap(([a, b]) => [pointToSegmentDistance(wall.start, a, b), pointToSegmentDistance(wall.end, a, b)]),
  );
}

/** The same against the box's XZ rectangle (the AABB): larger than the item for a turned one. Prefer the footprint. */
export function wallDistanceToBox(wall: Pick<InspectWall, 'start' | 'end'>, box: InspectBox): number {
  return wallDistanceToFootprint(wall, boxFootprint(box));
}

/**
 * Corner item: two walls (not parallel) within `CORNER_WALL_DISTANCE` of the item's footprints (oriented quads; the
 * members of a composition each give one; with none given, the box rectangle). Returns the azimuth of the bisector of
 * their inward normals, the way into the room, or `null` for anything else. With three or more near walls (an alcove)
 * the non-parallel pair with the smallest total distance is used.
 */
export function cornerBisectorAzimuth(
  box: InspectBox,
  walls: readonly InspectWall[],
  threshold: number = CORNER_WALL_DISTANCE,
  footprints?: readonly (readonly Vec2[])[],
): number | null {
  const quads = footprints && footprints.length > 0 ? footprints : [boxFootprint(box)];
  const near = walls
    .map((wall) => ({ wall, distance: Math.min(...quads.map((quad) => wallDistanceToFootprint(wall, quad))) }))
    .filter((entry) => entry.distance <= threshold);
  let best: { sum: [number, number]; total: number } | null = null;
  for (let i = 0; i < near.length; i++) {
    for (let j = i + 1; j < near.length; j++) {
      const a = near[i]!.wall.inwardNormal;
      const b = near[j]!.wall.inwardNormal;
      // Parallel (or opposite) walls make a passage, not a corner.
      if (Math.abs(a[0] * b[0] + a[1] * b[1]) > 0.95) continue;
      const total = near[i]!.distance + near[j]!.distance;
      if (!best || total < best.total) best = { sum: [a[0] + b[0], a[1] + b[1]], total };
    }
  }
  if (!best || Math.hypot(best.sum[0], best.sum[1]) < 1e-6) return null;
  return azimuthOfNormal(best.sum);
}

export interface StartAngles {
  azimuth: number;
  polar: number;
  source: 'camera' | 'corner' | 'wall';
}

/**
 * The start angles before the floor clamp: floor and surface items polar 60 degrees (a corner item on the bisector
 * into the room, otherwise the current camera azimuth around the item centre), ceiling items polar 120 (looking up,
 * azimuth carried over), wall items polar 80 on the wall's inward normal (no wall given: azimuth carried over).
 */
export function startAngles(input: {
  anchor: AnchorType;
  box: InspectBox;
  /** The camera's azimuth round the item centre now. */
  currentAzimuth: number;
  /** The inward normal of the wall a wall item is mounted on. */
  wallInwardNormal?: Vec2;
  walls?: readonly InspectWall[];
  /** Oriented floor footprints of the item (members of a composition each): what corner detection measures from. */
  footprints?: readonly (readonly Vec2[])[];
}): StartAngles {
  const polar = START_POLAR[input.anchor];
  if (input.anchor === 'WALL' && input.wallInwardNormal) {
    return { azimuth: azimuthOfNormal(input.wallInwardNormal), polar, source: 'wall' };
  }
  if (input.anchor === 'FLOOR' || input.anchor === 'SURFACE') {
    const corner = input.walls ? cornerBisectorAzimuth(input.box, input.walls, CORNER_WALL_DISTANCE, input.footprints) : null;
    if (corner !== null) return { azimuth: corner, polar, source: 'corner' };
  }
  return { azimuth: input.currentAzimuth, polar, source: 'camera' };
}

// ---------------------------------------------------------------------------------------------------------------------
// Wall cut-away
// ---------------------------------------------------------------------------------------------------------------------

/** A segment that ends within this distance (m) of a wall plane is not read as crossing it (the item stands against it). */
const WALL_TOUCH_TOLERANCE = 0.02;

/**
 * The walls to fade while inspecting: those whose quad (the wall segment up to `wallHeight`) a line of sight from the
 * camera crosses inside the wall's extent. With `box`, the sight lines are the centre ray plus the four top corners of
 * the box (a corner can be hidden behind a wall the centre ray clears); without, the centre ray alone. Walls in `ownWalls`
 * (the wall the item is mounted on or recessed in) are never returned. A ray parallel to a wall, or one that ends within
 * 2 cm of its plane, crosses nothing.
 */
export function wallsCutAway(
  camera: Vec3,
  centre: Vec3,
  walls: readonly Pick<InspectWall, 'index' | 'start' | 'end'>[],
  wallHeight: number,
  ownWalls: readonly number[] = [],
  box?: InspectBox,
): number[] {
  const own = new Set(ownWalls);
  const targets: Vec3[] = [centre];
  if (box)
    for (const x of [box.min[0], box.max[0]])
      for (const z of [box.min[2], box.max[2]]) targets.push([x, box.max[1], z]);
  const cut = new Set<number>();
  for (const wall of walls) {
    if (own.has(wall.index)) continue;
    const sx = wall.end[0] - wall.start[0];
    const sz = wall.end[1] - wall.start[1];
    for (const end of targets) {
      const rx = end[0] - camera[0];
      const rz = end[2] - camera[2];
      const denominator = rx * sz - rz * sx;
      if (Math.abs(denominator) < 1e-9) continue;
      const qx = wall.start[0] - camera[0];
      const qz = wall.start[1] - camera[2];
      // camera + t * r = start + u * s
      const t = (qx * sz - qz * sx) / denominator;
      const u = (qx * rz - qz * rx) / denominator;
      const length = Math.hypot(rx, rz, end[1] - camera[1]);
      if (t <= 1e-6 || (1 - t) * length < WALL_TOUCH_TOLERANCE) continue;
      if (u < 0 || u > 1) continue;
      const y = camera[1] + t * (end[1] - camera[1]);
      if (y < 0 || y > wallHeight) continue;
      cut.add(wall.index);
      break;
    }
  }
  return [...cut].sort((a, b) => a - b);
}

/**
 * True when the camera is outside the room: outside the floor polygon (the walls' start points) or above the ceiling.
 * INS-4 hides the ceiling and fades the walls whenever it holds. Pass the live camera position each frame; `enterPose`
 * reports it for the start pose.
 */
export function cameraOutsideRoom(
  position: Vec3,
  walls: readonly Pick<InspectWall, 'start'>[],
  ceilingHeight: number,
): boolean {
  if (position[1] > ceilingHeight) return true;
  if (walls.length < 3) return false;
  let inside = false;
  const polygon = walls.map((wall) => wall.start);
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if (a[1] > position[2] !== b[1] > position[2] && position[0] < ((b[0] - a[0]) * (position[2] - a[1])) / (b[1] - a[1]) + a[0])
      inside = !inside;
  }
  return !inside;
}

// ---------------------------------------------------------------------------------------------------------------------
// Enter and exit poses
// ---------------------------------------------------------------------------------------------------------------------

export interface InspectLimits {
  minDistance: number;
  maxDistance: number;
  /** Polar range at the start distance; recompute with `polarLimits` as the distance changes. */
  minPolar: number;
  maxPolar: number;
  /** Wall items only. */
  azimuth: AzimuthLimits | null;
  /** True when `polarLimits` had to flag an inverted range (R5). */
  polarInverted: boolean;
}

export interface InspectFrame {
  anchor: AnchorType;
  /** The box centre: the OrbitControls target. */
  target: [number, number, number];
  azimuth: number;
  polar: number;
  distance: number;
  /** The camera pose at the start angles, for the transition. `pose.fov` is the inspect field of view (`inspectFov`). */
  pose: CameraPose;
  limits: InspectLimits;
  /** The R2 `setViewOffset` arguments for the visible window. */
  viewOffset: ViewOffset;
  /** The fills measure at the start pose. */
  fills: number;
  startSource: StartAngles['source'];
  /** True when the fit ended at a distance cap, or the item fills less than the target at the minimum zoom. */
  fit: Pick<FitResult, 'atMinimum' | 'capped'>;
  /**
   * The start camera is outside the room (outside the floor polygon, or above the ceiling). INS-4 then hides the ceiling
   * and fades the walls; it keeps testing the live camera with `cameraOutsideRoom` as the user orbits and zooms. False
   * when `walls`/`ceilingHeight` were not given.
   */
  cameraOutsideRoom: boolean;
}

export interface InspectEnter<Mode> {
  frame: InspectFrame;
  /** A copy of the live pose and the camera mode, kept for `exitPose`. */
  returnPose: CameraPose;
  returnMode: Mode;
}

export interface EnterInput<Mode> {
  anchor: AnchorType;
  box: InspectBox;
  /** The live camera pose and mode when İncele is pressed. */
  current: CameraPose;
  currentMode: Mode;
  canvas: CanvasSize;
  visible: VisibleWindow;
  /** The larger side of the room's bounds (m), for the max zoom. */
  roomSpan: number;
  /** The base vertical field of view (default 50); the pose uses `inspectFov(canvas, fov)`. */
  fov?: number;
  wallInwardNormal?: Vec2;
  walls?: readonly InspectWall[];
  /** Oriented floor footprints for corner detection (`itemFootprint`; a composition passes one per member). */
  footprints?: readonly (readonly Vec2[])[];
  /** With `walls`, makes `frame.cameraOutsideRoom` meaningful (above the ceiling counts as outside). */
  ceilingHeight?: number;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/**
 * The inspect start frame for a box: start angles per anchor, the fit distance (which feeds back into the floor clamp
 * of the polar angle, so the two are solved together, a few rounds), zoom limits, polar and azimuth limits and the
 * R2 view offset. Pure: the live pose and mode are returned as copies for `exitPose`. Also the re-fit: call it again
 * with a new box or visible window (pass the live pose as `current`) when the box changes or a sheet snap changes
 * before the user has orbited.
 *
 * Returns `null`, so the caller skips entering, when the input cannot be framed: a non-finite or inverted box, a canvas
 * with no size, a visible window with no shorter side, or a box too large to stand in front of within
 * `MAX_INSPECT_DISTANCE`. Distances never exceed that cap (half the far plane).
 */
export function enterPose<Mode>(input: EnterInput<Mode>): InspectEnter<Mode> | null {
  if (!isUsableBox(input.box) || !isUsableView(input.canvas, input.visible)) return null;
  const fov = inspectFov(input.canvas, input.fov ?? INSPECT_FOV);
  const target = boxCenter(input.box);
  const azimuthOffset = Math.atan2(input.current.position[0] - target[0], input.current.position[2] - target[2]);
  const currentAzimuth = Number.isFinite(azimuthOffset) ? azimuthOffset : 0;
  const angles = startAngles({
    anchor: input.anchor,
    box: input.box,
    currentAzimuth,
    wallInwardNormal: input.wallInwardNormal,
    walls: input.walls,
    footprints: input.footprints,
  });

  let polar = angles.polar;
  let fit = fitDistance(input.box, { azimuth: angles.azimuth, polar }, fov, input.canvas, input.visible);
  if (!fit) return null;
  for (let round = 0; round < 4; round++) {
    const range = polarLimits(input.anchor, target[1], fit.distance);
    const next = clamp(polar, range.min, range.max);
    if (Math.abs(next - polar) < 1e-9) break;
    polar = next;
    const refit = fitDistance(input.box, { azimuth: angles.azimuth, polar }, fov, input.canvas, input.visible);
    if (!refit) return null;
    fit = refit;
  }
  // The last round may have moved the distance; the camera must stay above the floor at the distance it ends on.
  const range = polarLimits(input.anchor, target[1], fit.distance);
  polar = clamp(polar, range.min, range.max);

  const orbit: OrbitState = { target, azimuth: angles.azimuth, polar, distance: fit.distance };
  const viewOffset = viewOffsetFor(input.canvas, input.visible);
  const rect = projectedRect(input.box, orbit, fov, input.canvas, viewOffset);
  const position = orbitPosition(orbit);
  return {
    frame: {
      anchor: input.anchor,
      target,
      azimuth: orbit.azimuth,
      polar,
      distance: fit.distance,
      pose: { position, target: [...target], fov },
      limits: {
        minDistance: minInspectDistance(input.box),
        maxDistance: maxInspectDistance(fit.distance, input.roomSpan),
        minPolar: range.min,
        maxPolar: range.max,
        azimuth: input.anchor === 'WALL' && input.wallInwardNormal ? wallAzimuthLimits(input.wallInwardNormal) : null,
        polarInverted: range.inverted,
      },
      viewOffset,
      fills: fillsOf(rect, windowPixels(input.canvas, input.visible)),
      startSource: angles.source,
      fit: { atMinimum: fit.atMinimum, capped: fit.capped },
      cameraOutsideRoom:
        input.walls !== undefined && input.ceilingHeight !== undefined
          ? cameraOutsideRoom(position, input.walls, input.ceilingHeight)
          : false,
    },
    returnPose: {
      position: [...input.current.position],
      target: [...input.current.target],
      fov: input.current.fov,
    },
    returnMode: input.currentMode,
  };
}

/**
 * What exit restores: the pose and the camera mode saved on enter, as copies, and that the view offset is cleared
 * first (`clearViewOffset()`). The pose comes back exactly; the transition itself is CameraRig's.
 */
export function exitPose<Mode>(saved: { returnPose: CameraPose; returnMode: Mode }): {
  pose: CameraPose;
  mode: Mode;
  clearViewOffset: true;
} {
  return {
    pose: {
      position: [...saved.returnPose.position],
      target: [...saved.returnPose.target],
      fov: saved.returnPose.fov,
    },
    mode: saved.returnMode,
    clearViewOffset: true,
  };
}
