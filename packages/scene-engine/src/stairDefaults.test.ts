import { describe, expect, it } from 'vitest';
import { StairParamsSchema, type StairParams, type Vec2 } from '@keyif/scene-schema';
import {
  defaultStairParams, fitStair, flipTurn, nudgeStair, rotateStair, stairFits, stairFootprintCentre,
} from './stairDefaults';
import { stairLayout } from './stairs';

const hall: Vec2[] = [[0, 0], [3, 0], [3, 1.64], [0, 1.64]];
const close = (a: Vec2, b: Vec2) => { expect(a[0]).toBeCloseTo(b[0], 9); expect(a[1]).toBeCloseTo(b[1], 9); };

describe('defaultStairParams', () => {
  it('2.8 m and 4.2 m rises', () => {
    expect(defaultStairParams('STRAIGHT', 2.8).riserCount).toBe(16);
    const p = defaultStairParams('U', 4.2);
    expect(p.riserCount).toBe(24);
    expect(p).toMatchObject({ flightSplit: 12, landingDepth: 0.9, turn: 'LEFT', flightGap: 0.1, treadDepth: 0.27, width: 0.9 });
    expect(StairParamsSchema.safeParse(p).success).toBe(true);
  });
  it('STRAIGHT has no L/U fields and no steps', () => {
    const p = defaultStairParams('STRAIGHT', 2.8, { turn: 'RIGHT', flightSplit: 5, landingDepth: 1, steps: [{ rise: 0.2 }] });
    expect('turn' in p || 'flightSplit' in p || 'landingDepth' in p || 'flightGap' in p || 'steps' in p).toBe(false);
  });
  it('switching to L/U drops steps and keeps width/riser count', () => {
    const p = defaultStairParams('L', 2.8, { width: 1.2, riserCount: 10, steps: [{ rise: 0.2 }] });
    expect(p.steps).toBeUndefined();
    expect(p).toMatchObject({ width: 1.2, riserCount: 10, flightSplit: 5 });
  });
  it('clamps riser count 2..40 and flightSplit 1..n-1', () => {
    expect(defaultStairParams('STRAIGHT', 0.1).riserCount).toBe(2);
    expect(defaultStairParams('STRAIGHT', 20).riserCount).toBe(40);
    expect(defaultStairParams('L', 2.8, { riserCount: 4, flightSplit: 9 }).flightSplit).toBe(3);
    expect(defaultStairParams('L', 2.8, { riserCount: 4, flightSplit: 0 }).flightSplit).toBe(1);
    expect(StairParamsSchema.safeParse(defaultStairParams('L', 0.2)).success).toBe(true);
  });
});

describe('fitStair', () => {
  it('U (0.75 m wide) centres in the 3 x 1.64 m hall, 0.10 m from the short side', () => {
    const u = defaultStairParams('U', 2.8, { width: 0.75, riserCount: 14 });
    const f = fitStair(u, hall, 0, 2.8);
    expect(f.fits).toBe(true);
    const placed = { ...u, origin: f.origin, direction: f.direction };
    const fp = stairLayout(placed, 0, 2.8).footprint;
    const xs = fp.map((p) => p[0]); const zs = fp.map((p) => p[1]);
    expect(Math.min(...xs)).toBeCloseTo(0.1, 6);
    expect((Math.min(...zs) + Math.max(...zs)) / 2).toBeCloseTo(0.82, 6);
    expect(stairFits(placed, hall, 0, 2.8)).toBe(true);
  });
  it('default 0.9 m U does not fit 1.64 m across', () => {
    expect(fitStair(defaultStairParams('U', 2.8), hall, 0, 2.8).fits).toBe(false);
  });
  it('straight with explicit numbers that does not fit (14 risers x 0.30 m in a 3 m hall)', () => {
    const p: StairParams = { version: 1, type: 'STRAIGHT', origin: [0, 0], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.3 };
    expect(fitStair(p, hall, 0, 2.8).fits).toBe(false);
    // the same stair with 9 risers (8 treads x 0.27 = 2.16 m) fits
    expect(fitStair({ ...p, riserCount: 9, treadDepth: 0.27 }, hall, 0, 1.6).fits).toBe(true);
  });
  it('works along the long axis of a rotated room', () => {
    const a = 0.7;
    const rot = ([x, z]: Vec2): Vec2 => [x * Math.cos(a) - z * Math.sin(a) + 4, x * Math.sin(a) + z * Math.cos(a) + 1];
    const poly = hall.map(rot);
    const p = defaultStairParams('STRAIGHT', 2.0, { width: 0.9 });
    const f = fitStair(p, poly, 0, 2.0);
    expect(f.fits).toBe(true);
    const c = stairFootprintCentre({ ...p, origin: f.origin, direction: f.direction }, 0, 2.0);
    const rc = rot([1.5, 0.82]);
    // lateral centring: the centre lies on the rectangle's long axis
    const nx = -Math.sin(a), nz = Math.cos(a);
    expect((c[0] - rc[0]) * nx + (c[1] - rc[1]) * nz).toBeCloseTo(0, 6);
  });
  it('concave polygon: fits is checked against the real outline, not the bounding box', () => {
    // 4 x 3 bounding box, but the lateral centre line runs through the notch of an L: does not fit
    const lShape: Vec2[] = [[0, 0], [4, 0], [4, 1], [1, 1], [1, 3], [0, 3]];
    expect(fitStair(defaultStairParams('STRAIGHT', 2.0, { width: 0.9 }), lShape, 0, 2.0).fits).toBe(false);
    // a small corner notch away from the stair does not stop it
    const notched: Vec2[] = [[0, 0], [3, 0], [3, 0.4], [2.7, 0.4], [2.7, 1.64], [0, 1.64]];
    const p = defaultStairParams('STRAIGHT', 1.6, { width: 0.9, riserCount: 9 });
    const f = fitStair(p, notched, 0, 1.6);
    expect(f.fits).toBe(true);
    expect(stairFits({ ...p, origin: [f.origin[0], f.origin[1] + 0.5], direction: f.direction }, notched, 0, 1.6)).toBe(false);
  });
  it('degenerate polygon does not fit', () => {
    expect(fitStair(defaultStairParams('STRAIGHT', 2.8), [], 0, 2.8).fits).toBe(false);
  });
});

describe('nudge / rotate / flip', () => {
  const u = { ...defaultStairParams('U', 2.8, { width: 0.75, riserCount: 14 }), origin: [1, 1] as [number, number], direction: 0.3 };
  it('nudge moves the origin', () => {
    expect(nudgeStair(u, 0.1, -0.1).origin).toEqual([1.1, 0.9]);
  });
  it('rotate keeps the footprint centre, quarter turns compose', () => {
    const c = stairFootprintCentre(u, 0, 2.8);
    for (const q of [1, 2, 3, -1]) close(stairFootprintCentre(rotateStair(u, q, 0, 2.8), 0, 2.8), c);
    const full = rotateStair(rotateStair(rotateStair(rotateStair(u, 1, 0, 2.8), 1, 0, 2.8), 1, 0, 2.8), 1, 0, 2.8);
    expect(full.direction).toBeCloseTo(u.direction, 9);
    close(full.origin, u.origin);
  });
  it('rotate turns the footprint rigidly', () => {
    const l0 = stairLayout(u, 0, 2.8).footprint;
    const r = rotateStair(u, 1, 0, 2.8);
    const l1 = stairLayout(r, 0, 2.8).footprint;
    const c = stairFootprintCentre(u, 0, 2.8);
    // each point rotated by +90 deg about c in the engine's rotateY sense: (x,z) -> (z', -x')
    l0.forEach((p, i) => close(l1[i]!, [c[0] + (p[1] - c[1]), c[1] - (p[0] - c[0])]));
  });
  it('flip keeps the centre and mirrors the turn', () => {
    const f = flipTurn(u, 0, 2.8);
    expect(f.turn).toBe('RIGHT');
    close(stairFootprintCentre(f, 0, 2.8), stairFootprintCentre(u, 0, 2.8));
    expect(flipTurn(f, 0, 2.8).turn).toBe('LEFT');
  });
  it('flip leaves STRAIGHT alone', () => {
    const s = defaultStairParams('STRAIGHT', 2.8);
    expect(flipTurn(s, 0, 2.8)).toBe(s);
  });
});

describe('more defaults and fit', () => {
  it('flightGap is clamped to 0..0.5', () => {
    expect(defaultStairParams('U', 2.8, { flightGap: 2 }).flightGap).toBe(0.5);
    expect(defaultStairParams('U', 2.8, { flightGap: -1 }).flightGap).toBe(0);
  });
  it('fits in a hall rotated by a negative angle', () => {
    const a = -0.9;
    const rot = ([x, z]: Vec2): Vec2 => [x * Math.cos(a) - z * Math.sin(a) + 6, x * Math.sin(a) + z * Math.cos(a) + 3];
    const poly = hall.map(rot);
    const p = defaultStairParams('STRAIGHT', 2.0, { width: 0.9 });
    const f = fitStair(p, poly, 0, 2.0);
    expect(f.fits).toBe(true);
    const u = defaultStairParams('U', 2.8, { width: 0.75, riserCount: 14 });
    expect(fitStair(u, poly, 0, 2.8).fits).toBe(true);
  });
});
