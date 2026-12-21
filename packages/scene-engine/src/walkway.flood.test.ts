import { describe, expect, it } from 'vitest';
import type { RoomOpening, Vec2 } from '@keyif/scene-schema';
import { createWalkwayGrid, type WalkwayGrid } from './walkway';

const CELL = 0.1;
// Use the raster's exact arithmetic so a near-zero radius addresses one known cell centre.
const centre = (i: number, j: number): Vec2 => [(i + 0.5) * CELL, (j + 0.5) * CELL];
const rectangle = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
function maskWith(grid: WalkwayGrid, obstacles: readonly (readonly Vec2[])[]): Uint8Array {
  const mask = grid.freeMask();
  for (const obstacle of obstacles) for (const cell of grid.obstacleCells(obstacle)) mask[cell] = 0;
  return mask;
}
const at = (flood: ReturnType<WalkwayGrid['flood']>, point: Vec2) => flood.reached(point, 1e-6);

// All rooms begin at (0,0), making this independent index-to-metre oracle explicit.
function bestDistanceInCircle(dist: Float32Array, mask: Uint8Array, cols: number, point: Vec2, radius: number): number | null {
  let best = Infinity;
  for (let cell = 0; cell < dist.length; cell++) {
    if (!mask[cell] || !Number.isFinite(dist[cell])) continue;
    const candidate = centre(cell % cols, Math.floor(cell / cols));
    if (Math.hypot(candidate[0] - point[0], candidate[1] - point[1]) <= radius + 1e-12) best = Math.min(best, dist[cell]!);
  }
  return Number.isFinite(best) ? best : null;
}

describe('walkway flood distances', () => {
  it.each([
    { target: centre(50, 10), label: 'axis-aligned' },
    { target: centre(40, 40), label: '45-degree diagonal' },
  ])('stays within 3% of Euclidean in an empty rectangle ($label)', ({ target }) => {
    const grid = createWalkwayGrid(rectangle(0, 0, 7, 6), [], 0.6);
    const source = centre(10, 10);
    const flood = grid.flood(grid.freeMask(), source);
    const result = at(flood, target);
    expect(flood.dist).toBeInstanceOf(Float32Array);
    expect(at(flood, source)?.distM).toBe(0);
    expect(result).not.toBeNull();
    const direct = Math.hypot(target[0] - source[0], target[1] - source[1]);
    expect(Math.abs(result!.distM - direct) / direct).toBeLessThanOrEqual(0.03);
    expect(result!.distM).toBeCloseTo(direct, 4);
  });

  it('uses the octile metric for an off-axis target rather than charging every diagonal as 0.1m', () => {
    const grid = createWalkwayGrid(rectangle(0, 0, 7, 6), [], 0.6);
    const source = centre(10, 10), target = centre(50, 30);
    const result = at(grid.flood(grid.freeMask(), source), target);
    expect(result).not.toBeNull();
    // Forty x steps, twenty z steps: twenty diagonal steps and twenty orthogonal steps.
    expect(result!.distM).toBeCloseTo(20 * Math.SQRT2 * CELL + 20 * CELL, 5);
    // The 8-connected metric is intentionally not Euclidean at arbitrary slopes.
    expect(result!.distM).toBeGreaterThan(Math.hypot(target[0] - source[0], target[1] - source[1]) * 1.03);
  });

  it('goes around the missing corner of an L-shaped room rather than crossing outside the room', () => {
    const room: Vec2[] = [[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6]];
    const grid = createWalkwayGrid(room, [], 0.6);
    const source = centre(50, 10), target = centre(10, 50);
    const flood = grid.flood(grid.freeMask(), source);
    const result = at(flood, target);
    expect(result).not.toBeNull();
    // Even the zero-clearance route must turn at the concave (2,2) corner; the direct diagonal leaves the room.
    expect(result!.distM).toBeGreaterThan(6.4);
    expect(result!.distM).toBeLessThan(8.1);
    expect(result!.distM).toBeGreaterThan(Math.hypot(target[0] - source[0], target[1] - source[1]) * 1.1);
    expect(flood.dist[30 * 60 + 30]).toBe(Infinity);
    expect(at(flood, centre(30, 30))).toBeNull();
  });

  it('finds a best-route bottleneck of 0.7m when a real 0.75m obstacle gap is the only route', () => {
    const room = rectangle(0, 0, 6, 4);
    // The divider touches both outer walls. Its sole opening is exactly 0.75m high, centred at z=1.95.
    // At width .7 the z=1.95 cell row has .025m spare on each side; width .8 cannot fit any row.
    const divider = [rectangle(2.9, 0, 3.1, 1.575), rectangle(2.9, 2.325, 3.1, 4)];
    expect(2.325 - 1.575).toBeCloseTo(0.75, 12);
    const source = centre(10, 19), target = centre(50, 19);
    const widths = [0.9, 0.8, 0.7, 0.6];
    const outcomes = widths.map((width) => {
      const grid = createWalkwayGrid(room, [], width);
      const mask = maskWith(grid, divider);
      return { width, reached: at(grid.flood(mask, source), target) !== null };
    });
    expect(outcomes).toEqual([
      { width: 0.9, reached: false }, { width: 0.8, reached: false },
      { width: 0.7, reached: true }, { width: 0.6, reached: true },
    ]);
    expect(outcomes.find((outcome) => outcome.reached)?.width).toBe(0.7);
  });

  it('floods a single-opening room even though the legacy opening-to-opening check is trivial', () => {
    const entrance: RoomOpening = { id: 'door', type: 'DOOR', wallIndex: 0, offset: 0.5, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' };
    const grid = createWalkwayGrid(rectangle(0, 0, 5, 4), [entrance], 0.6);
    expect(grid.trivial).toBe(true);
    const mask = grid.freeMask();
    expect(grid.unreachable(mask)).toEqual([]);
    const source = centre(5, 5), target = centre(35, 25);
    const flood = grid.flood(mask, source);
    expect(at(flood, source)?.distM).toBe(0);
    expect(at(flood, target)?.distM).toBeGreaterThan(3);
  });

  it('snaps a blocked source to the existing bounded nearest-walkable cell with deterministic ties', () => {
    const grid = createWalkwayGrid(rectangle(0, 0, 2, 2), [], 0.02);
    const mask = maskWith(grid, [rectangle(1.04, 1.04, 1.06, 1.06)]);
    expect(mask[10 * 20 + 10]).toBe(0);
    const flood = grid.flood(mask, centre(10, 10));
    // Existing nearest-walkable scans z offsets before x offsets, so the first tied axial neighbour is row 9.
    expect(at(flood, centre(10, 9))?.distM).toBe(0);
    expect([...flood.dist].filter((distance) => distance === 0)).toHaveLength(1);
    expect(at(flood, centre(10, 10))).toBeNull();
    expect(at(flood, centre(15, 15))).not.toBeNull();
  });

  it('returns all Infinity and null when a blocked source has no walkable cell in the bounded source search', () => {
    const grid = createWalkwayGrid(rectangle(0, 0, 5, 5), [], 0.6);
    const mask = maskWith(grid, [rectangle(1, 1, 4, 4)]);
    expect(mask.some((cell) => cell === 1)).toBe(true); // A whole-grid nearest search would incorrectly escape to the edge.
    const flood = grid.flood(mask, centre(25, 25));
    expect([...flood.dist].every((distance) => distance === Infinity)).toBe(true);
    expect(at(flood, centre(25, 25))).toBeNull();
    expect(flood.reached(centre(5, 5), 1)).toBeNull();
  });
});

describe('walkway flood reached queries', () => {
  it('returns the minimum route distance among reachable cell centres inside a circular metric radius', () => {
    const grid = createWalkwayGrid(rectangle(0, 0, 4, 4), [], 0.6);
    const mask = grid.freeMask(), flood = grid.flood(mask, centre(5, 5));
    const point = centre(25, 25), radius = 0.25;
    const result = flood.reached(point, radius);
    expect(result).not.toBeNull();
    expect(result!.distM).toBe(bestDistanceInCircle(flood.dist, mask, 40, point, radius));
    expect(result!.distM).toBeLessThan(at(flood, point)!.distM);
    const selected = centre(result!.cell % 40, Math.floor(result!.cell / 40));
    expect(Math.hypot(selected[0] - point[0], selected[1] - point[1])).toBeLessThanOrEqual(radius + 1e-12);
    // This bounding-square corner is closer to the source, but lies outside the query circle and must not win.
    const squareCorner = 23 * 40 + 23;
    expect(Math.hypot(centre(23, 23)[0] - point[0], centre(23, 23)[1] - point[1])).toBeGreaterThan(radius);
    expect(flood.dist[squareCorner]).toBeLessThan(result!.distM);
  });

  it('excludes both blocked cells and walkable but disconnected cells from reached queries', () => {
    const grid = createWalkwayGrid(rectangle(0, 0, 4, 3), [], 0.2);
    const mask = maskWith(grid, [rectangle(1.9, 0, 2.1, 3)]);
    const flood = grid.flood(mask, centre(5, 15));
    const blocked = 15 * 40 + 20, disconnected = 15 * 40 + 25;
    expect(mask[blocked]).toBe(0); expect(flood.dist[blocked]).toBe(Infinity);
    expect(mask[disconnected]).toBe(1); expect(flood.dist[disconnected]).toBe(Infinity);
    expect(flood.reached(centre(20, 15), 0.01)).toBeNull();
    expect(flood.reached(centre(25, 15), 0.11)).toBeNull();
    const broad = flood.reached(centre(20, 15), 0.5);
    expect(broad).not.toBeNull();
    expect(mask[broad!.cell]).toBe(1); expect(Number.isFinite(flood.dist[broad!.cell])).toBe(true);
    expect(broad!.distM).toBe(bestDistanceInCircle(flood.dist, mask, 40, centre(20, 15), 0.5));
  });

  it('is deterministic for repeated arrays and tied reached candidates without changing the input mask', () => {
    const grid = createWalkwayGrid(rectangle(0, 0, 3, 3), [], 0.02);
    // The target centre is blocked; its west and south neighbours have equal route distance from the source.
    const mask = maskWith(grid, [rectangle(1.04, 1.04, 1.06, 1.06)]);
    const original = mask.slice(), source = centre(5, 5), target = centre(10, 10);
    const first = grid.flood(mask, source), second = grid.flood(mask, source);
    expect(first.dist).toEqual(second.dist); expect(mask).toEqual(original);
    const west = 10 * 30 + 9, south = 9 * 30 + 10;
    expect(first.dist[west]).toBeCloseTo(first.dist[south]!, 6);
    const reached = first.reached(target, 0.100001);
    expect(reached).not.toBeNull(); expect([west, south]).toContain(reached!.cell);
    for (let i = 0; i < 5; i++) {
      expect(first.reached(target, 0.100001)).toEqual(reached);
      expect(second.reached(target, 0.100001)).toEqual(reached);
    }
  });
});

describe('walkway flood strict diagonal clearance', () => {
  it.each([
    { east: true, north: false, distance: 0.2 },
    { east: false, north: true, distance: 0.2 },
    { east: true, north: true, distance: 0.6 },
  ])('does not cut a diagonal when either adjacent orthogonal cell is blocked: $east/$north', ({ east, north, distance }) => {
    const grid = createWalkwayGrid(rectangle(0, 0, 2, 2), [], 0.02);
    const obstacles = [
      ...(east ? [rectangle(0.54, 0.44, 0.56, 0.46)] : []),
      ...(north ? [rectangle(0.44, 0.54, 0.46, 0.56)] : []),
    ];
    const mask = maskWith(grid, obstacles);
    expect(mask[4 * 20 + 4]).toBe(1); expect(mask[5 * 20 + 5]).toBe(1);
    expect(mask[4 * 20 + 5]).toBe(east ? 0 : 1); expect(mask[5 * 20 + 4]).toBe(north ? 0 : 1);
    const result = at(grid.flood(mask, centre(4, 4)), centre(5, 5));
    expect(result).not.toBeNull();
    expect(result!.distM).toBeCloseTo(distance, 6);
    expect(result!.distM).toBeGreaterThan(Math.SQRT2 * CELL + 0.01);
  });
});

describe('walkway centreCells', () => {
  it('lists the walkable cells whose centre is inside the zone, ignoring the clearance disc', () => {
    const grid = createWalkwayGrid(rectangle(0, 0, 4, 4), [], 0.6);
    const cells = grid.centreCells(rectangle(1, 1, 2, 2));
    // 1 m x 1 m at 10 cm: ten by ten centres, all walkable (the room is open).
    expect(cells.length).toBe(100);
    const mask = grid.freeMask();
    for (const k of cells) expect(mask[k]).toBe(1);
    expect(cells[0]).toBe(10 * 40 + 10);
  });

  it('drops cells that are not walkable (inside the wall clearance) and is deterministic', () => {
    const grid = createWalkwayGrid(rectangle(0, 0, 4, 4), [], 0.6);
    const zone = rectangle(-1, -1, 0.5, 0.5);
    const cells = grid.centreCells(zone);
    // Walkable centres need >= 0.3 m from the walls, so only 0.3..0.5 survives on each axis: two by two.
    expect(cells.length).toBe(4);
    expect(Array.from(grid.centreCells(zone))).toEqual(Array.from(cells));
  });
});
