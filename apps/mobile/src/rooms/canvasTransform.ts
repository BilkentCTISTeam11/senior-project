import type { Vec2 } from '@keyif/scene-schema';

export type CanvasCamera = { scale: number; offset: Vec2 };
export type CanvasViewport = { width: number; height: number; viewBoxWidth: number; viewBoxHeight: number };
export type PlanProjection = { origin: Vec2; pixelsPerMetre: number };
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

export function pinchScale(startScale: number, gestureScale: number): number {
  'worklet';
  return Math.min(4, Math.max(0.5, startScale * gestureScale));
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

export function screenToPlan(point: Vec2, camera: CanvasCamera, viewport: CanvasViewport, projection: PlanProjection): Vec2 {
  'worklet';
  const [sx, , , sy, tx, ty] = canvasMatrix(camera, viewport);
  const x = (point[0] * viewport.viewBoxWidth / viewport.width - tx) / sx;
  const z = (point[1] * viewport.viewBoxHeight / viewport.height - ty) / sy;
  return [(x - projection.origin[0]) / projection.pixelsPerMetre, (z - projection.origin[1]) / projection.pixelsPerMetre];
}

/**
 * P3-2f7e: the camera that brings a wall into view: zoom from the wall's projected extent (SVG units, plus a 0.6 m
 * margin) so it fills 80 % of the view, clamped to 1–4; the offset puts the wall midpoint at the viewport centre under
 * `canvasMatrix`.
 */
export function wallFocusCamera(wall: { start: Vec2; end: Vec2 }, projection: PlanProjection, viewport: CanvasViewport): CanvasCamera {
  const project = (p: Vec2): Vec2 => [projection.origin[0] + p[0] * projection.pixelsPerMetre, projection.origin[1] + p[1] * projection.pixelsPerMetre];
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
