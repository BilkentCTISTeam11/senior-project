import type { Vec2 } from '@keyif/scene-schema';

export type CanvasCamera = { scale: number; offset: Vec2 };
export type CanvasViewport = { width: number; height: number; viewBoxWidth: number; viewBoxHeight: number };
/**
 * Plan metres → SVG units: `origin + pixelsPerMetre · rotate(p, angle)`. `angle` (radians, optional, default 0) is the plan's view
 * angle (`homeViewAngle`): the drawing is turned about the home origin so the walls of a home captured off axis are horizontal
 * and vertical on screen. `rotate([x, z], a) = [x cos a − z sin a, x sin a + z cos a]`.
 */
export type PlanProjection = { origin: Vec2; pixelsPerMetre: number; angle?: number };
export type CanvasBounds = { left: number; top: number; right: number; bottom: number };

export function wallLabelLayout(start: Vec2, end: Vec2, inwardNormal: Vec2, corners: Vec2[], textLength: number, pixelsPerMetre: number, svgPerScreenPoint: number, zoom: number, bounds?: CanvasBounds) {
  'worklet';
  const fontSize = 14 * svgPerScreenPoint / zoom;
  const halfWidth = textLength * fontSize * 0.65 / 2;
  const halfHeight = fontSize * 1.2 / 2;
  const gap = 4 * svgPerScreenPoint / zoom;
  const mx = (start[0] + end[0]) / 2;
  const my = (start[1] + end[1]) / 2;
  const bx = halfWidth + 10 + gap;
  const by = halfHeight + 10 + gap;
  function place(side: number) {
    'worklet';
    const nx = inwardNormal[0] * side;
    const ny = inwardNormal[1] * side;
    // Keep at least 0.35 m from the wall, plus clearance for horizontal text and dots.
    let distance = Math.max(0.35 * pixelsPerMetre, Math.abs(nx) * halfWidth + Math.abs(ny) * halfHeight + 10 + gap);
    for (let pass = 0; pass <= corners.length; pass++) {
      let moved = false;
      for (const corner of corners) {
        const x = mx + nx * distance;
        const y = my + ny * distance;
        if (Math.abs(x - corner[0]) >= bx || Math.abs(y - corner[1]) >= by) continue;
        const dx = nx ? (corner[0] + Math.sign(nx) * bx - x) / nx : Infinity;
        const dy = ny ? (corner[1] + Math.sign(ny) * by - y) / ny : Infinity;
        distance += Math.min(dx, dy) + 0.01;
        moved = true;
      }
      if (!moved) break;
    }
    return { x: mx + nx * distance, y: my + ny * distance, fontSize };
  }
  const outward = place(-1);
  if (!bounds) return outward;
  const left = bounds.left + halfWidth + gap;
  const right = bounds.right - halfWidth - gap;
  const top = bounds.top + halfHeight + gap;
  const bottom = bounds.bottom - halfHeight - gap;
  if (outward.x >= left && outward.x <= right && outward.y >= top && outward.y <= bottom) return outward;
  const inward = place(1);
  // If neither side fits, keep the whole label inside the visible viewport.
  return { x: Math.min(right, Math.max(left, inward.x)), y: Math.min(bottom, Math.max(top, inward.y)), fontSize };
}

/** The camera zoom range; pinch and the fitted view both stay inside it. */
export const ZOOM_LIMITS = { min: 0.5, max: 4 } as const;
export const IDENTITY_CAMERA: CanvasCamera = { scale: 1, offset: [0, 0] };

export function pinchScale(startScale: number, gestureScale: number): number {
  'worklet';
  return Math.min(ZOOM_LIMITS.max, Math.max(ZOOM_LIMITS.min, startScale * gestureScale));
}

// Gesture translation and camera offset are both measured in screen points.
export function panOffset(startOffset: Vec2, translation: Vec2): Vec2 {
  'worklet';
  return [startOffset[0] + translation[0], startOffset[1] + translation[1]];
}

// Zoom about the viewport centre, then pan. SVG translation uses viewBox units.
export function canvasMatrix(camera: CanvasCamera, viewport: CanvasViewport): [number, number, number, number, number, number] {
  'worklet';
  return [camera.scale, 0, 0, camera.scale,
    viewport.viewBoxWidth / 2 * (1 - camera.scale) + camera.offset[0] * viewport.viewBoxWidth / viewport.width,
    viewport.viewBoxHeight / 2 * (1 - camera.scale) + camera.offset[1] * viewport.viewBoxHeight / viewport.height];
}

/**
 * The camera during a pinch and two-finger pan that started from `start`: zoom by `factor` about the pinch `focal`
 * point (screen points in the canvas), keeping the drawing under it in place, then move by the pan `translation`.
 * With canvasMatrix, screen = s·(X·k − c) + c + offset (k = width / viewBoxWidth, c = canvas centre), so the point
 * under F stays put when offset = (F − c)·(1 − s/s₀) + offset₀·s/s₀.
 */
export function gestureCamera(start: CanvasCamera, factor: number, focal: Vec2, translation: Vec2, viewport: CanvasViewport): CanvasCamera {
  const scale = pinchScale(start.scale, factor);
  const ratio = scale / start.scale;
  const centre: Vec2 = [viewport.width / 2, viewport.height / 2];
  return { scale, offset: [
    (focal[0] - centre[0]) * (1 - ratio) + start.offset[0] * ratio + translation[0],
    (focal[1] - centre[1]) * (1 - ratio) + start.offset[1] * ratio + translation[1],
  ] };
}

/** The part of the untransformed drawing (view-box units) that the camera shows. */
export function visibleBounds(camera: CanvasCamera, viewport: CanvasViewport): CanvasBounds {
  const [scale, , , , tx, ty] = canvasMatrix(camera, viewport);
  return { left: (0 - tx) / scale, top: (0 - ty) / scale, right: (viewport.viewBoxWidth - tx) / scale, bottom: (viewport.viewBoxHeight - ty) / scale };
}

/**
 * The camera that centres `bounds` (view-box units, untransformed) in the viewport and fits it inside `padding`
 * view-box units on each side, within the zoom limits. An empty or degenerate box keeps the identity view.
 */
export function fitCamera(bounds: CanvasBounds, viewport: CanvasViewport, padding: Vec2): CanvasCamera {
  const width = bounds.right - bounds.left;
  const height = bounds.bottom - bounds.top;
  if (![width, height].every(Number.isFinite) || width <= 0 || height <= 0) return IDENTITY_CAMERA;
  const room = [Math.max(1, viewport.viewBoxWidth - 2 * padding[0]), Math.max(1, viewport.viewBoxHeight - 2 * padding[1])] as const;
  const scale = Math.min(ZOOM_LIMITS.max, Math.max(ZOOM_LIMITS.min, Math.min(room[0] / width, room[1] / height)));
  const cx = (bounds.left + bounds.right) / 2;
  const cy = (bounds.top + bounds.bottom) / 2;
  // canvasMatrix maps x to scale·x + W/2·(1 − scale) + offset·W/width; solve for the centre landing on W/2.
  return { scale, offset: [scale * (viewport.viewBoxWidth / 2 - cx) * viewport.width / viewport.viewBoxWidth,
    scale * (viewport.viewBoxHeight / 2 - cy) * viewport.height / viewport.viewBoxHeight] };
}

/** Plan metres → SVG units (the viewBox) with the projection's view angle applied. */
export function projectPlanPoint(p: Vec2, projection: PlanProjection): Vec2 {
  'worklet';
  const angle = projection.angle ?? 0;
  if (angle === 0) return [projection.origin[0] + p[0] * projection.pixelsPerMetre, projection.origin[1] + p[1] * projection.pixelsPerMetre];
  const c = Math.cos(angle), s = Math.sin(angle);
  return [
    projection.origin[0] + (p[0] * c - p[1] * s) * projection.pixelsPerMetre,
    projection.origin[1] + (p[0] * s + p[1] * c) * projection.pixelsPerMetre,
  ];
}

export function screenToPlan(point: Vec2, camera: CanvasCamera, viewport: CanvasViewport, projection: PlanProjection): Vec2 {
  'worklet';
  const [sx, , , sy, tx, ty] = canvasMatrix(camera, viewport);
  const x = (point[0] * viewport.viewBoxWidth / viewport.width - tx) / sx;
  const z = (point[1] * viewport.viewBoxHeight / viewport.height - ty) / sy;
  const u = (x - projection.origin[0]) / projection.pixelsPerMetre;
  const v = (z - projection.origin[1]) / projection.pixelsPerMetre;
  const angle = projection.angle ?? 0;
  if (angle === 0) return [u, v];
  // Undo the view angle: rotate by its negative.
  const c = Math.cos(angle), s = Math.sin(angle);
  return [u * c + v * s, -u * s + v * c];
}

/** The freeform grid: 15 × 12 m at 40 px/m in a 600 × 480 view box. */
export const FREEFORM_GRID = { width: 15, depth: 12, pixelsPerMetre: 40 } as const;
export type FreeformFrame = { minX: number; minZ: number; maxX: number; maxZ: number; pixelsPerMetre: number; origin: Vec2 };

/**
 * The freeform drawing area. An empty or small plan keeps the fixed grid (tap-to-add-corner unchanged); a plan that
 * reaches outside it (an AI draft up to 30 × 30 m) grows the area to its bounds plus a 0.5 m margin and scales down.
 */
export function freeformFrame(points: readonly Vec2[], viewBoxWidth: number, viewBoxHeight: number): FreeformFrame {
  const xs = points.map(([x]) => x).filter(Number.isFinite);
  const zs = points.map(([, z]) => z).filter(Number.isFinite);
  const fits = xs.every((x) => x >= 0 && x <= FREEFORM_GRID.width) && zs.every((z) => z >= 0 && z <= FREEFORM_GRID.depth);
  if (fits) return { minX: 0, minZ: 0, maxX: FREEFORM_GRID.width, maxZ: FREEFORM_GRID.depth, pixelsPerMetre: FREEFORM_GRID.pixelsPerMetre, origin: [0, 0] };
  const margin = 0.5;
  const minX = Math.min(0, Math.floor(Math.min(...xs) - margin));
  const minZ = Math.min(0, Math.floor(Math.min(...zs) - margin));
  const maxX = Math.max(FREEFORM_GRID.width, Math.ceil(Math.max(...xs) + margin));
  const maxZ = Math.max(FREEFORM_GRID.depth, Math.ceil(Math.max(...zs) + margin));
  const pixelsPerMetre = Math.min(viewBoxWidth / (maxX - minX), viewBoxHeight / (maxZ - minZ));
  return { minX, minZ, maxX, maxZ, pixelsPerMetre, origin: [-minX * pixelsPerMetre, -minZ * pixelsPerMetre] };
}

/**
 * P3-2f7e: the camera that brings a wall into view: zoom from the wall's projected extent (SVG units, plus a 0.6 m
 * margin) so it fills 80 % of the view, clamped to 1–4; the offset puts the wall midpoint at the viewport centre under
 * `canvasMatrix`.
 */
export function wallFocusCamera(wall: { start: Vec2; end: Vec2 }, projection: PlanProjection, viewport: CanvasViewport): CanvasCamera {
  const project = (p: Vec2): Vec2 => projectPlanPoint(p, projection);
  const a = project(wall.start), b = project(wall.end);
  const margin = 0.6 * projection.pixelsPerMetre;
  const dx = Math.abs(b[0] - a[0]) + margin, dy = Math.abs(b[1] - a[1]) + margin;
  const zoom = Math.min(4, Math.max(1, Math.min(0.8 * viewport.viewBoxWidth / dx, 0.8 * viewport.viewBoxHeight / dy)));
  const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  return { scale: zoom, offset: [
    zoom * (viewport.viewBoxWidth / 2 - mid[0]) * viewport.width / viewport.viewBoxWidth,
    zoom * (viewport.viewBoxHeight / 2 - mid[1]) * viewport.height / viewport.viewBoxHeight,
  ] };
}

/** A wall as `wallsOf` gives it (plan metres). */
export type PlanWall = { index: number; start: Vec2; end: Vec2; length: number; dir: Vec2; inwardNormal: Vec2 };

const add = (a: Vec2, b: Vec2, k = 1): Vec2 => [a[0] + b[0] * k, a[1] + b[1] * k];

/** Distance along the ray `origin + t·dir` (t > 0) to the nearest polygon edge other than `skip`, or Infinity. */
function rayToEdge(origin: Vec2, dir: Vec2, polygon: readonly Vec2[], skip: number): number {
  let best = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    if (i === skip) continue;
    const a = polygon[i]!, b = polygon[(i + 1) % polygon.length]!;
    const ex = b[0] - a[0], ez = b[1] - a[1];
    const denom = dir[0] * ez - dir[1] * ex;
    if (Math.abs(denom) < 1e-12) continue;
    const wx = a[0] - origin[0], wz = a[1] - origin[1];
    const t = (wx * ez - wz * ex) / denom;
    const u = (wx * dir[1] - wz * dir[0]) / denom;
    if (t > 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) best = Math.min(best, t);
  }
  return best;
}

/**
 * P3-2f6a: where a wall's number badge sits (plan metres): the wall midpoint moved inward by `inset` (0.3 m, or the
 * badge radius when larger), and never past half the room's depth there, so it stays inside a narrow room.
 */
export function wallBadgePoint(wall: PlanWall, polygon: readonly Vec2[], radiusMetres = 0): Vec2 {
  const mid: Vec2 = [(wall.start[0] + wall.end[0]) / 2, (wall.start[1] + wall.end[1]) / 2];
  const depth = rayToEdge(mid, wall.inwardNormal, polygon, wall.index);
  const inset = Math.min(Math.max(0.3, radiusMetres), Number.isFinite(depth) ? depth / 2 : 0.3);
  return add(mid, wall.inwardNormal, inset);
}

/** The badge radius in SVG units: 12 screen points. */
export const wallBadgeRadius = (svgPerPoint: number) => 12 * svgPerPoint;

/** A badge is drawn only when the wall's drawn length (SVG units) is at least 2.5 badge diameters. */
export function wallBadgeVisible(wall: Pick<PlanWall, 'length'>, scale: number, svgPerPoint: number): boolean {
  return wall.length * scale >= 2.5 * 2 * wallBadgeRadius(svgPerPoint);
}

/** An arrowhead (plan metres) with its tip at `tip`, pointing along unit `dir`. */
export function arrowHead(tip: Vec2, dir: Vec2, length: number, halfWidth: number): [Vec2, Vec2, Vec2] {
  const base = add(tip, dir, -length);
  const normal: Vec2 = [-dir[1], dir[0]];
  return [tip, add(base, normal, halfWidth), add(base, normal, -halfWidth)];
}

/** P3-2f6a: the wall-start arrow, from the start vertex to a tip `along` metres (0.25 m) along the wall. */
export function wallStartArrow(wall: Pick<PlanWall, 'start' | 'dir' | 'length'>, along = 0.25): { start: Vec2; tip: Vec2 } {
  const distance = Math.min(along, wall.length);
  return { start: wall.start, tip: add(wall.start, wall.dir, distance) };
}

/**
 * P3-2f6a: the offset dimension line, parallel to the wall at `+inwardNormal · gap`, from the wall start to `offset`
 * along it; null for a non-finite offset or one below 0.02 m.
 */
export function offsetDimensionPoints(wall: Pick<PlanWall, 'start' | 'dir' | 'inwardNormal'>, offset: number, gap = 0.2): { from: Vec2; to: Vec2 } | null {
  if (!Number.isFinite(offset) || offset < 0.02) return null;
  const from = add(wall.start, wall.inwardNormal, gap);
  return { from, to: add(from, wall.dir, offset) };
}

/**
 * P3-2f8b: the matrix of a wall-length label's group: the label's anchor at `layout` (SVG units), scaled by 1/zoom
 * about it, so text drawn at 14 · svgPerPoint inside it is 14 pt on screen at any zoom (the canvas group scales by zoom).
 */
export function labelMatrix(layout: { x: number; y: number }, zoom: number): [number, number, number, number, number, number] {
  'worklet';
  return [1 / zoom, 0, 0, 1 / zoom, layout.x, layout.y];
}

/**
 * P3-2f8c: a span on a wall as plain numbers, so the handle gesture can use it on the UI thread: the wall (plan
 * metres), the span along it (metres from the wall start) and the plan projection (SVG units).
 */
export type SpanGeometry = {
  start: Vec2; dir: Vec2; length: number; offset: number; width: number; origin: Vec2; pixelsPerMetre: number;
};

/** P3-2f8c: plan metres on the span's wall at `along` → screen points under `camera`. */
function spanScreenPoint(geometry: SpanGeometry, along: number, camera: CanvasCamera, viewport: CanvasViewport): Vec2 {
  'worklet';
  const [s, , , , e, f] = canvasMatrix(camera, viewport);
  const x = geometry.origin[0] + (geometry.start[0] + geometry.dir[0] * along) * geometry.pixelsPerMetre;
  const z = geometry.origin[1] + (geometry.start[1] + geometry.dir[1] * along) * geometry.pixelsPerMetre;
  return [(s * x + e) * viewport.width / viewport.viewBoxWidth, (s * z + f) * viewport.height / viewport.viewBoxHeight];
}

/** P3-2f8c: a screen point projected onto the span's wall line: metres from the wall start (not clamped). */
export function wallAlongAtScreen(point: Vec2, geometry: SpanGeometry, camera: CanvasCamera, viewport: CanvasViewport): number {
  'worklet';
  const plan = screenToPlan(point, camera, viewport, { origin: geometry.origin, pixelsPerMetre: geometry.pixelsPerMetre });
  return (plan[0] - geometry.start[0]) * geometry.dir[0] + (plan[1] - geometry.start[1]) * geometry.dir[1];
}

/**
 * P3-2f8c: what a touch (screen points) grabs on a span: the start or end bar within `slop` points of the bar point
 * (the nearer wins, a tie goes to the start), else the span body within `slop` of the segment, else null. A touch in
 * the reset overlay's corner (`resetCorner` > 0 while it shows; top-right square of that size) is never a handle.
 */
export function spanHandleHit(
  touch: Vec2, geometry: SpanGeometry, camera: CanvasCamera, viewport: CanvasViewport, slop: number, resetCorner = 0,
): 'start' | 'end' | 'body' | null {
  'worklet';
  if (resetCorner > 0 && touch[0] >= viewport.width - resetCorner && touch[1] <= resetCorner) return null;
  const a = spanScreenPoint(geometry, geometry.offset, camera, viewport);
  const b = spanScreenPoint(geometry, geometry.offset + geometry.width, camera, viewport);
  const toA = Math.hypot(touch[0] - a[0], touch[1] - a[1]);
  const toB = Math.hypot(touch[0] - b[0], touch[1] - b[1]);
  if (Math.min(toA, toB) <= slop) return toA <= toB ? 'start' : 'end';
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared > 0 ? Math.max(0, Math.min(1, ((touch[0] - a[0]) * dx + (touch[1] - a[1]) * dy) / lengthSquared)) : 0;
  return Math.hypot(touch[0] - (a[0] + dx * t), touch[1] - (a[1] + dy * t)) <= slop ? 'body' : null;
}

/** P3-6h3b: true when `point` is inside `polygon` (even-odd rule, any winding); a point on an edge may go either way. */
export function pointInPolygon(point: Vec2, polygon: readonly Vec2[]): boolean {
  'worklet';
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!, b = polygon[j]!;
    if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** P3-6h3b: the distance from `point` to the nearest edge of the closed `polygon` (Infinity for an empty one). */
export function distanceToPolygon(point: Vec2, polygon: readonly Vec2[]): number {
  'worklet';
  let best = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!, b = polygon[(i + 1) % polygon.length]!;
    const dx = b[0] - a[0], dz = b[1] - a[1], lengthSquared = dx * dx + dz * dz;
    const t = lengthSquared > 0 ? Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / lengthSquared)) : 0;
    best = Math.min(best, Math.hypot(point[0] - (a[0] + dx * t), point[1] - (a[1] + dz * t)));
  }
  return best;
}

/**
 * P3-6h3b: does a touch (screen points) land on a stair? True inside the footprint (plan metres) or within `margin`
 * screen points of its outline; the margin is converted to metres with the current zoom. Runs on the UI thread.
 */
export function hitStair(touch: Vec2, footprint: readonly Vec2[], camera: CanvasCamera, viewport: CanvasViewport, projection: PlanProjection, margin = 12): boolean {
  'worklet';
  if (footprint.length < 3) return false;
  const point = screenToPlan(touch, camera, viewport, projection);
  if (pointInPolygon(point, footprint)) return true;
  const metres = margin * (viewport.viewBoxWidth / viewport.width) / (projection.pixelsPerMetre * camera.scale);
  return distanceToPolygon(point, footprint) <= metres;
}
