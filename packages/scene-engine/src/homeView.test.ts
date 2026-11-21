import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { homeViewAngle, normaliseQuarterAngle, rotatePlanPoint, viewBoundsOf } from './homeView';
import type { HomePlanInput, HomePlanSpace } from './homePlan';

const deg = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;

function space(id: string, floorPolygon: Vec2[], extra: Partial<HomePlanSpace> = {}): HomePlanSpace {
  return {
    id, levelId: 'l1', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: id, floorPolygon, openings: [], structureOpenings: [], structures: [], invalid: false },
    ...extra,
  };
}
const home = (spaces: HomePlanSpace[]): HomePlanInput => ({ levels: [{ id: 'l1', sortOrder: 0, elevation: 0 }, { id: 'l2', sortOrder: 1, elevation: 3 }], spaces, connections: [] });
const rect = (w: number, h: number): Vec2[] => [[0, 0], [w, 0], [w, h], [0, h]];
const L: Vec2[] = [[0, 0], [6, 0], [6, 2], [3, 2], [3, 5], [0, 5]];
/** A polygon turned by `d` degrees about the origin, the way the home frame would hold a scan that was captured off axis. */
const turned = (poly: Vec2[], d: number): Vec2[] => poly.map((p) => rotatePlanPoint(p, deg(d)));

describe('homeViewAngle', () => {
  it('an empty home gives 0', () => {
    expect(homeViewAngle(home([]))).toBe(0);
    expect(homeViewAngle(home([space('a', rect(4, 3), { placed: false })]))).toBe(0);
    expect(homeViewAngle(home([space('a', rect(4, 3), { room: { ...space('a', []).room, invalid: true, floorPolygon: rect(4, 3) } })]))).toBe(0);
  });

  it('an axis-aligned home gives 0', () => {
    expect(homeViewAngle(home([space('a', rect(4, 3)), space('b', L, { x: 6 })]))).toBe(0);
  });

  it('a home turned by 16 degrees gives -16 degrees', () => {
    expect(toDeg(homeViewAngle(home([space('a', turned(rect(5, 4), 16))])))).toBeCloseTo(-16, 6);
    expect(toDeg(homeViewAngle(home([space('a', turned(rect(5, 4), -16))])))).toBeCloseTo(16, 6);
  });

  it('works for an L-shaped room and for rooms turned by the space transform', () => {
    expect(toDeg(homeViewAngle(home([space('a', turned(L, 16))])))).toBeCloseTo(-16, 6);
    // The room outline is axis-aligned; the placement turns it (rotationY is about +y, see spaceToHome).
    const placed = homeViewAngle(home([space('a', rect(5, 4), { rotationY: deg(20) })]));
    // Whichever way rotationY turns, the answer is a quarter-turn-equivalent of 20 degrees and brings the walls straight.
    expect(Math.abs(toDeg(placed))).toBeCloseTo(20, 6);
  });

  it('a view angle makes the walls axis-aligned on screen (rotate(home, angle))', () => {
    const poly = turned(L, 23);
    const angle = homeViewAngle(home([space('a', poly)]));
    const screen = poly.map((p) => rotatePlanPoint(p, angle));
    for (let i = 0; i < screen.length; i++) {
      const a = screen[i]!, b = screen[(i + 1) % screen.length]!;
      expect(Math.min(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]))).toBeLessThan(1e-9);
    }
  });

  it('is normalised to (-45, 45] degrees', () => {
    for (const d of [-80, -50, -44, 10, 44, 50, 80, 100, 170]) {
      const a = toDeg(homeViewAngle(home([space('a', turned(rect(5, 4), d))])));
      expect(a).toBeGreaterThan(-45 - 1e-9);
      expect(a).toBeLessThanOrEqual(45 + 1e-9);
    }
    expect(toDeg(homeViewAngle(home([space('a', turned(rect(5, 4), 80))])))).toBeCloseTo(10, 6); // 80 is 10 off the next axis
  });

  it('returns 0 inside the 1 degree dead band', () => {
    expect(homeViewAngle(home([space('a', turned(rect(5, 4), 0.9))]))).toBe(0);
    expect(homeViewAngle(home([space('a', turned(rect(5, 4), 1.2))]))).not.toBe(0);
  });

  it('weights walls by length: the long walls win over a short slanted bay', () => {
    const bay: Vec2[] = [[0, 0], [10, 0], [10, 6], [0, 6]];
    const slanted: Vec2[] = turned([[0, 0], [1, 0], [1, 1], [0, 1]], 30);
    const a = homeViewAngle(home([space('a', bay), space('b', slanted, { x: 12 })]));
    expect(Math.abs(toDeg(a))).toBeLessThan(3);
  });

  it('can be limited to one level', () => {
    const input = home([space('a', rect(4, 3)), space('b', turned(rect(5, 4), 16), { levelId: 'l2' })]);
    expect(homeViewAngle(input, 'l1')).toBe(0);
    expect(toDeg(homeViewAngle(input, 'l2'))).toBeCloseTo(-16, 6);
  });
});

describe('rotatePlanPoint / viewBoundsOf / normaliseQuarterAngle', () => {
  it('rotates clockwise on the plan (x right, z down) and keeps 0 exact', () => {
    const r = rotatePlanPoint([1, 0], deg(90));
    expect(r[0]).toBeCloseTo(0, 12);
    expect(r[1]).toBeCloseTo(1, 12);
    expect(rotatePlanPoint([3, 4], 0)).toEqual([3, 4]);
  });
  it('bounds in the view frame', () => {
    expect(viewBoundsOf([], 1)).toBeNull();
    const b = viewBoundsOf(turned(rect(5, 4), 16), deg(-16))!;
    expect(b.maxX - b.minX).toBeCloseTo(5, 9);
    expect(b.maxZ - b.minZ).toBeCloseTo(4, 9);
  });
  it('normalises to (-45, 45]', () => {
    expect(toDeg(normaliseQuarterAngle(deg(-45)))).toBeCloseTo(45, 9);
    expect(toDeg(normaliseQuarterAngle(deg(45)))).toBeCloseTo(45, 9);
    expect(toDeg(normaliseQuarterAngle(deg(100)))).toBeCloseTo(10, 9);
    expect(toDeg(normaliseQuarterAngle(deg(-100)))).toBeCloseTo(-10, 9);
  });
});
