import { describe, expect, it } from 'vitest';
import type { StairParams, Vec2 } from '@keyif/scene-schema';
import { defaultStairParams, stairFits } from './stairDefaults';
import { fitStairBest } from './stairFitBest';
import { fitStairOrShrink } from './stairShrinkToFit';
import { polygonIntersectionArea } from './stairOverlap';
import { polygonArea } from './polygon';
import { stairLayout } from './stairs';

/** Owner test E29f: the real 'Stairs' hall of 'Evim' (2.994 x 1.637 m with a notch), rise 3.258 m (15 risers about). */
const HALL: Vec2[] = [[0, 0], [2.994, 0], [2.994, 0.194], [2.664, 0.194], [2.664, 1.637], [0, 1.637]];
const LOWER = 0;
const UPPER = 3.258;
const make = (type: 'STRAIGHT' | 'L' | 'U', turn: 'LEFT' | 'RIGHT', width: number, riserCount: number, winders?: number): StairParams => {
  const p = defaultStairParams(type, UPPER, { width, riserCount, turn });
  return winders ? { ...p, version: 2, landing: { kind: 'WINDERS', winderCount: winders } } : p;
};
const inside = (p: StairParams) => {
  const fp = stairLayout(p, LOWER, UPPER).footprint;
  return polygonIntersectionArea(fp, HALL) / Math.abs(polygonArea(fp));
};

describe('fitStairOrShrink (Alana sığdır)', () => {
  it('L with 4 winders, 0.8 m, 14 risers: the plain fit says no but a different flight split fits at full width and tread', () => {
    for (const turn of ['LEFT', 'RIGHT'] as const) {
      const p = make('L', turn, 0.8, 14, 4);
      expect(fitStairBest(p, HALL, LOWER, UPPER).fits).toBe(false);
      const r = fitStairOrShrink(p, HALL, LOWER, UPPER);
      expect(r.fits).toBe(true);
      expect(r.widthReduced).toBe(false);
      expect(r.treadReduced).toBe(false);
      expect(r.splitChanged).toBe(true);
      expect(r.params.width).toBe(0.8);
      expect(r.params.treadDepth).toBe(p.treadDepth);
      expect(stairFits(r.params, HALL, LOWER, UPPER)).toBe(true);
      expect(inside(r.params)).toBeGreaterThan(0.995);
    }
  });
  it('L with 4 winders, 0.9 m, 14 risers: only the tread is cut (0.27 -> 0.25), never the width', () => {
    const r = fitStairOrShrink(make('L', 'LEFT', 0.9, 14, 4), HALL, LOWER, UPPER);
    expect(r.fits).toBe(true);
    expect(r.widthReduced).toBe(false);
    expect(r.treadReduced).toBe(true);
    expect(r.params.treadDepth).toBe(0.25);
  });
  it('a stair that already fits is returned as the plain fit (nothing cut)', () => {
    const p = { ...make('L', 'LEFT', 0.8, 14, 4), treadDepth: 0.25 };
    const r = fitStairOrShrink(p, HALL, LOWER, UPPER);
    expect(r).toMatchObject({ fits: true, widthReduced: false, treadReduced: false, splitChanged: false });
    expect(r.params.treadDepth).toBe(0.25);
  });
  it('U stairs (two flights side by side need about 2 m of depth) do not fit this hall even shrunk: honest failure, unshrunk params', () => {
    const p = make('U', 'LEFT', 1, 15);
    const r = fitStairOrShrink(p, HALL, LOWER, UPPER);
    expect(r.fits).toBe(false);
    expect(r.params.width).toBe(1);
    expect(r.params.treadDepth).toBe(p.treadDepth);
  });
  it('a pose refused by `avoid` is never returned', () => {
    const p = make('L', 'LEFT', 0.9, 14, 4);
    const free = fitStairOrShrink(p, HALL, LOWER, UPPER);
    expect(free.fits).toBe(true);
    const refused = fitStairOrShrink(p, HALL, LOWER, UPPER, () => true);
    expect(refused.fits).toBe(false);
    const nearOld = (c: StairParams) => Math.hypot(c.origin[0] - free.params.origin[0], c.origin[1] - free.params.origin[1]) < 0.3 && c.direction === free.params.direction;
    const moved = fitStairOrShrink(p, HALL, LOWER, UPPER, nearOld);
    if (moved.fits) expect(nearOld(moved.params)).toBe(false);
  });
  it('a spiral is placed as before', () => {
    const p = defaultStairParams('SPIRAL', UPPER);
    expect(fitStairOrShrink(p, HALL, LOWER, UPPER)).toMatchObject({ fits: true, widthReduced: false });
  });
});
