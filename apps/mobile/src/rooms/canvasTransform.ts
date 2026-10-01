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
