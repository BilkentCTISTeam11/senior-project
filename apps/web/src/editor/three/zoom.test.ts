import { describe, expect, it } from 'vitest';
import {
  clampZoom,
  dollyDistance,
  dollyLimitsOf,
  ORTHO_ZOOM,
  PLAN_ZOOM,
  topViewDistanceToFit,
  ZOOM_STEP,
  zoomLimitsOf,
} from './zoom';

describe('clampZoom (scale zoom)', () => {
  it('steps in and out by the zoom step', () => {
    expect(clampZoom(1, 'in', ORTHO_ZOOM)).toBeCloseTo(ZOOM_STEP);
    expect(clampZoom(1, 'out', ORTHO_ZOOM)).toBeCloseTo(1 / ZOOM_STEP);
  });

  it('never leaves the bounds, however many times it is pressed', () => {
    let zoom = 1;
    for (let i = 0; i < 40; i++) zoom = clampZoom(zoom, 'in', ORTHO_ZOOM);
    expect(zoom).toBe(ORTHO_ZOOM.max);
    for (let i = 0; i < 80; i++) zoom = clampZoom(zoom, 'out', ORTHO_ZOOM);
    expect(zoom).toBe(ORTHO_ZOOM.min);
  });

  it('reports which direction is exhausted', () => {
    expect(zoomLimitsOf(1, PLAN_ZOOM)).toEqual({ in: false, out: false });
    expect(zoomLimitsOf(PLAN_ZOOM.max, PLAN_ZOOM)).toEqual({ in: true, out: false });
    expect(zoomLimitsOf(PLAN_ZOOM.min, PLAN_ZOOM)).toEqual({ in: false, out: true });
  });
});

describe('dollyDistance (perspective zoom)', () => {
  const bounds = { min: 1.2, max: 30 };

  it('zooming in shrinks the camera distance, zooming out grows it', () => {
    expect(dollyDistance(10, 'in', bounds)).toBeCloseTo(10 / ZOOM_STEP);
    expect(dollyDistance(10, 'out', bounds)).toBeCloseTo(10 * ZOOM_STEP);
  });

  it('stops at the minimum and maximum distance', () => {
    expect(dollyDistance(1.3, 'in', bounds)).toBe(1.2);
    expect(dollyDistance(29, 'out', bounds)).toBe(30);
  });

  it('reports the limits in terms of "cannot zoom in / out further"', () => {
    expect(dollyLimitsOf(10, bounds)).toEqual({ in: false, out: false });
    expect(dollyLimitsOf(1.2, bounds)).toEqual({ in: true, out: false });
    expect(dollyLimitsOf(30, bounds)).toEqual({ in: false, out: true });
  });
});

describe('topViewDistanceToFit', () => {
  it('fits a square and expands for narrow viewports', () => {
    const square = topViewDistanceToFit(5, 1);
    expect(square).toBeGreaterThan(5);
    expect(topViewDistanceToFit(5, 0.45)).toBeGreaterThan(square);
  });

  it('uses the largest span for both long and tall rooms', () => {
    const wideRoom = topViewDistanceToFit(10, 16 / 9);
    const tallRoom = topViewDistanceToFit(10, 9 / 16);
    expect(wideRoom).toBeGreaterThan(5);
    expect(tallRoom).toBeGreaterThan(wideRoom);
  });
});
