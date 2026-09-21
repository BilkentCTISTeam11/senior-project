/** One zoom-button press changes the view by this factor. */
export const ZOOM_STEP = 1.25;

export interface Bounds {
  min: number;
  max: number;
}

/** Orthographic cameras (2D top view, wall view): `camera.zoom`, 1 = the framed room. */
export const ORTHO_ZOOM: Bounds = { min: 0.4, max: 4 };
/** 2D floor plan (SVG): factor applied to the plan's viewBox. */
export const PLAN_ZOOM: Bounds = { min: 0.5, max: 3 };

export type ZoomDirection = 'in' | 'out';

/** True once the view cannot go further in / out. */
export interface ZoomAtLimit {
  in: boolean;
  out: boolean;
}

// Floating-point slack so "1.25^n" reaching the bound counts as being at the bound.
const EPSILON = 1e-6;

/** Scale-style zoom (bigger = closer): multiply to zoom in, divide to zoom out, stay inside `bounds`. */
export function clampZoom(current: number, direction: ZoomDirection, bounds: Bounds): number {
  const next = direction === 'in' ? current * ZOOM_STEP : current / ZOOM_STEP;
  return Math.min(bounds.max, Math.max(bounds.min, next));
}

export function zoomLimitsOf(zoom: number, bounds: Bounds): ZoomAtLimit {
  return { in: zoom >= bounds.max - EPSILON, out: zoom <= bounds.min + EPSILON };
}

/** Distance-style zoom (perspective dolly, smaller = closer): shrink to zoom in, grow to zoom out. */
export function dollyDistance(distance: number, direction: ZoomDirection, bounds: Bounds): number {
  const next = direction === 'in' ? distance / ZOOM_STEP : distance * ZOOM_STEP;
  return Math.min(bounds.max, Math.max(bounds.min, next));
}

export function dollyLimitsOf(distance: number, bounds: Bounds): ZoomAtLimit {
  return { in: distance <= bounds.min + EPSILON, out: distance >= bounds.max - EPSILON };
}

/**
 * Perspective distance that fits a room's largest floor span with a small visual margin.
 * The span is used for both axes, making this deliberately safe for rooms whose long side
 * is aligned with either the viewport's horizontal or vertical dimension.
 */
export function topViewDistanceToFit(
  span: number,
  aspect: number,
  verticalFovDegrees = 50,
  margin = 1.15,
): number {
  const halfVerticalFov = (verticalFovDegrees * Math.PI) / 360;
  const halfHorizontalFov = Math.atan(Math.tan(halfVerticalFov) * Math.max(aspect, 1e-6));
  const halfSpan = span / 2;
  return Math.max(
    halfSpan / Math.tan(halfVerticalFov),
    halfSpan / Math.tan(halfHorizontalFov),
  ) * margin;
}
