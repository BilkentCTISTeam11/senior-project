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

export function screenToPlan(point: Vec2, camera: CanvasCamera, viewport: CanvasViewport, projection: PlanProjection): Vec2 {
  'worklet';
  const [sx, , , sy, tx, ty] = canvasMatrix(camera, viewport);
  const x = (point[0] * viewport.viewBoxWidth / viewport.width - tx) / sx;
  const z = (point[1] * viewport.viewBoxHeight / viewport.height - ty) / sy;
  return [(x - projection.origin[0]) / projection.pixelsPerMetre, (z - projection.origin[1]) / projection.pixelsPerMetre];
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
