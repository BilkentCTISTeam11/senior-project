import { describe, expect, it } from 'vitest';
import { type Vec2 } from '@keyif/scene-schema';
import { clampMoveToPolygon, insidePolygonWithMargin, walkthroughSpawn } from './walkthrough';

// 4 × 3 rectangle, CCW in (x, z).
const rect: Vec2[] = [
  [0, 0],
  [4, 0],
  [4, 3],
  [0, 3],
];
// L-shape: 4 × 4 with the top-right 2 × 2 quadrant cut away (concave).
const lShape: Vec2[] = [
  [0, 0],
  [4, 0],
  [4, 2],
  [2, 2],
  [2, 4],
  [0, 4],
];
const m = 0.25;

describe('insidePolygonWithMargin', () => {
  it('accepts interior points and rejects points hugging a wall', () => {
    expect(insidePolygonWithMargin([2, 1.5], rect, m)).toBe(true);
    expect(insidePolygonWithMargin([0.1, 1.5], rect, m)).toBe(false);
    expect(insidePolygonWithMargin([5, 1.5], rect, m)).toBe(false);
  });
});

describe('clampMoveToPolygon', () => {
  it('returns the target when it is inside the margin', () => {
    expect(clampMoveToPolygon([2, 1.5], [2.5, 1.7], rect, m)).toEqual([2.5, 1.7]);
  });

  it('slides along a wall when moving diagonally into it (edge)', () => {
    const r = clampMoveToPolygon([2, 0.3], [2.4, -0.1], rect, m);
    expect(r[0]).toBeCloseTo(2.4);
    expect(r[1]).toBeCloseTo(0.3);
  });

  it('stays put in a corner when the move is blocked on both walls', () => {
    expect(clampMoveToPolygon([0.3, 0.3], [-0.2, -0.2], rect, m)).toEqual([0.3, 0.3]);
  });

  it('never leaves the room on a large jump outside', () => {
    const r = clampMoveToPolygon([2, 1.5], [20, 1.5], rect, m);
    expect(insidePolygonWithMargin(r, rect, m)).toBe(true);
    expect(r).toEqual([2, 1.5]); // no wall direction helps a straight push through the wall
  });

  it('respects the notch of a concave polygon', () => {
    // Walking from the bottom wing straight up into the cut-away quadrant.
    const r = clampMoveToPolygon([3, 1.5], [3, 2.5], lShape, m);
    expect(insidePolygonWithMargin(r, lShape, m)).toBe(true);
    expect(r[1]).toBeLessThanOrEqual(2 - m + 1e-9);
    // Sliding along the notch edge is allowed.
    const s = clampMoveToPolygon([3, 1.5], [2.6, 2.2], lShape, m);
    expect(insidePolygonWithMargin(s, lShape, m)).toBe(true);
    expect(s[0]).toBeCloseTo(2.6);
  });
});

describe('walkthroughSpawn', () => {
  it('starts just inside the door, looking into the room', () => {
    const s = walkthroughSpawn(rect, [{ wallIndex: 0, offset: 0.4, width: 0.9, type: 'DOOR' }], m);
    expect(s.position[0]).toBeCloseTo(0.85);
    expect(s.position[1]).toBeCloseTo(0.6);
    expect(insidePolygonWithMargin(s.position, rect, m)).toBe(true);
    expect(s.look[1]).toBeGreaterThan(0); // towards the centre (+z)
    expect(Math.hypot(s.look[0], s.look[1])).toBeCloseTo(1);
  });

  it('falls back to the centre without a door', () => {
    const s = walkthroughSpawn(rect, [{ wallIndex: 1, offset: 1, width: 1, type: 'WINDOW' }], m);
    expect(s.position).toEqual([2, 1.5]);
    expect(s.look).toEqual([1, 0]);
  });
});
