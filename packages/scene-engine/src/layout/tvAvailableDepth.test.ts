import type { Vec2 } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { tvViewingDistance } from './designStandards';
import { rayDistance, rayExitDistance, tvAvailableDepthM } from './seatingArchetypes';

/*
 * Phase 3 owner decision 2 (2026-12-02): `tvAvailableDepthM` on concave rooms. The depth is the extent along the viewer's path (the TV
 * axis from the screen across the seating area) to where the axis LEAVES the floor; a reflex corner the axis only grazes, or a wall it
 * runs along, does not cut it short. Rectangles (convex) are unchanged. Only the preferred band is clipped; the floor band never is.
 */
const UP: Vec2 = [0, 1], RIGHT: Vec2 = [1, 0];
const UNIT_D = 0.4, SEAT_D = 0.9;
const rect: Vec2[] = [[0, 0], [6, 0], [6, 5], [0, 5]];
/** L: 6 x 6 with the top-right 3 x 3 quarter missing; reflex corner at (3, 3). */
const L: Vec2[] = [[0, 0], [6, 0], [6, 3], [3, 3], [3, 6], [0, 6]];
/** U: 7 wide, 5 deep, a 3 x 2.5 notch in the top middle (reflex corners at (2, 2.5) and (5, 2.5)). */
const U: Vec2[] = [[0, 0], [7, 0], [7, 5], [5, 5], [5, 2.5], [2, 2.5], [2, 5], [0, 5]];
/** A wedge from the left wall whose tip (3, 3) points into the room: the axis x = 3 only grazes it. */
const wedge: Vec2[] = [[0, 0], [6, 0], [6, 6], [0, 6], [0, 4], [3, 3], [0, 2]];

describe('tvAvailableDepthM on rectangular and concave rooms (owner decision 2)', () => {
  it('rectangle: unchanged (room depth - unit depth - seat depth), also through an exact corner', () => {
    expect(tvAvailableDepthM(rect, [3, UNIT_D], UP, UNIT_D, SEAT_D)).toBeCloseTo(5 - UNIT_D - SEAT_D, 9);
    expect(tvAvailableDepthM(rect, [3, 2.5], RIGHT, UNIT_D, SEAT_D)).toBeCloseTo(6 - UNIT_D - SEAT_D, 9);
    const diag: Vec2 = [Math.SQRT1_2, Math.SQRT1_2];
    expect(rayExitDistance(rect, [1, 1], diag)).toBeCloseTo(rayDistance(rect, [1, 1], diag), 9); // exits at the corner (5, 5)
  });

  it('L room: the axis in the full-depth leg reaches the far wall; the axis under the short leg stops at the real wall', () => {
    expect(tvAvailableDepthM(L, [1.5, UNIT_D], UP, UNIT_D, SEAT_D)).toBeCloseTo(6 - UNIT_D - SEAT_D, 9);
    expect(tvAvailableDepthM(L, [4.5, UNIT_D], UP, UNIT_D, SEAT_D)).toBeCloseTo(3 - UNIT_D - SEAT_D, 9);
    expect(tvAvailableDepthM(L, [UNIT_D, 1.5], RIGHT, UNIT_D, SEAT_D)).toBeCloseTo(6 - UNIT_D - SEAT_D, 9);
  });

  it('L room: the axis running along the inner wall from the reflex corner is not cut at the corner (D4 cut it at 3.0 m)', () => {
    const screen: Vec2 = [3, UNIT_D];
    expect(rayDistance(L, screen, UP)).toBeCloseTo(3 - UNIT_D, 9); // the old first-contact value (the inner-corner artefact)
    expect(rayExitDistance(L, screen, UP)).toBeCloseTo(6 - UNIT_D, 9);
    expect(tvAvailableDepthM(L, screen, UP, UNIT_D, SEAT_D)).toBeCloseTo(6 - UNIT_D - SEAT_D, 9);
  });

  it('U room: inside the notch-free side the full depth; under the notch the notch wall; through a reflex corner the full depth', () => {
    expect(tvAvailableDepthM(U, [1, UNIT_D], UP, UNIT_D, SEAT_D)).toBeCloseTo(5 - UNIT_D - SEAT_D, 9);
    expect(tvAvailableDepthM(U, [3.5, UNIT_D], UP, UNIT_D, SEAT_D)).toBeCloseTo(2.5 - UNIT_D - SEAT_D, 9);
    expect(tvAvailableDepthM(U, [2, UNIT_D], UP, UNIT_D, SEAT_D)).toBeCloseTo(5 - UNIT_D - SEAT_D, 9);
  });

  it('a reflex tip the axis only grazes does not shrink the depth (D4: 2.6 m instead of 5.6 m)', () => {
    const screen: Vec2 = [3, UNIT_D];
    expect(rayDistance(wedge, screen, UP)).toBeCloseTo(3 - UNIT_D, 9);
    expect(tvAvailableDepthM(wedge, screen, UP, UNIT_D, SEAT_D)).toBeCloseTo(6 - UNIT_D - SEAT_D, 9);
    // The tip is still a wall for an axis that really meets it from the side.
    expect(rayExitDistance(wedge, [4.5, 3], [-1, 0])).toBeCloseTo(1.5, 9);
  });

  it('only the preferred band is clipped: the floor band is the same in a deep L leg and under its short leg', () => {
    const w = 1.43; // ~65"
    const deep = tvViewingDistance(w, tvAvailableDepthM(L, [1.5, UNIT_D], UP, UNIT_D, SEAT_D));
    const short = tvViewingDistance(w, tvAvailableDepthM(L, [4.5, UNIT_D], UP, UNIT_D, SEAT_D));
    expect(short.floor).toEqual(deep.floor);
    expect(short.clipped).toBe(true);
    expect(deep.clipped).toBe(false);
    expect(short.preferred[1]).toBeGreaterThanOrEqual(short.floor[0]);
  });
});
