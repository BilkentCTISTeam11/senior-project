import { describe, expect, it } from 'vitest';
import type { RoomOpening, Vec2 } from '@keyif/scene-schema';
import {
  aabbOf,
  convexPolygonsOverlap,
  distancePointToSegment,
  footprintCorners,
} from './geometry';
import { pointInPolygon, wallsOf } from './polygon';
import { createWalkwayGrid, walkwayClearance } from './walkway';

/** Straight transcription of the original per-call raster, used as an independent reference. */
function reference(
  polygon: readonly Vec2[],
  openings: readonly RoomOpening[],
  obstacles: readonly (readonly Vec2[])[],
  width: number,
): string[] {
  const CELL = 0.1;
  const doors = openings.filter((o) => o.type === 'DOOR');
  if (doors.length === 0) return [];
  const entrance = doors[0]!;
  const targets = openings.filter((o) => o.id !== entrance.id);
  if (targets.length === 0) return [];
  const r = width / 2;
  const bb = aabbOf(polygon);
  const cols = Math.max(1, Math.ceil((bb.maxX - bb.minX) / CELL));
  const rows = Math.max(1, Math.ceil((bb.maxZ - bb.minZ) / CELL));
  const walls = wallsOf(polygon);
  const walkable = new Uint8Array(cols * rows);
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const cx = bb.minX + (i + 0.5) * CELL,
        cz = bb.minZ + (j + 0.5) * CELL;
      if (!pointInPolygon([cx, cz], polygon)) continue;
      if (walls.some((w) => distancePointToSegment([cx, cz], w.start, w.end) < r - 1e-6)) continue;
      const disc: Vec2[] = [
        [cx - r, cz - r],
        [cx + r, cz - r],
        [cx + r, cz + r],
        [cx - r, cz + r],
      ];
      if (obstacles.some((ob) => convexPolygonsOverlap(disc, ob))) continue;
      walkable[j * cols + i] = 1;
    }
  const point = (o: RoomOpening): Vec2 => {
    const wall = walls[o.wallIndex]!;
    const along = o.offset + o.width / 2;
    return [
      wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * r,
      wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * r,
    ];
  };
  const nearest = (p: Vec2): number | null => {
    const ci = Math.floor((p[0] - bb.minX) / CELL),
      cj = Math.floor((p[1] - bb.minZ) / CELL);
    if (ci >= 0 && cj >= 0 && ci < cols && cj < rows && walkable[cj * cols + ci])
      return cj * cols + ci;
    const radius = Math.ceil((r + CELL) / CELL) + 1;
    let best: number | null = null,
      bestD = Infinity;
    for (let dj = -radius; dj <= radius; dj++)
      for (let di = -radius; di <= radius; di++) {
        const i = ci + di,
          j = cj + dj;
        if (i < 0 || j < 0 || i >= cols || j >= rows || !walkable[j * cols + i]) continue;
        if (di * di + dj * dj < bestD) {
          bestD = di * di + dj * dj;
          best = j * cols + i;
        }
      }
    return best;
  };
  const start = nearest(point(entrance));
  if (start === null) return targets.map((t) => t.id);
  const seen = new Uint8Array(cols * rows);
  const queue = [start];
  seen[start] = 1;
  while (queue.length) {
    const k = queue.shift()!;
    const i = k % cols,
      j = (k - i) / cols;
    for (const [di, dj] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const ni = i + di,
        nj = j + dj;
      if (
        ni < 0 ||
        nj < 0 ||
        ni >= cols ||
        nj >= rows ||
        seen[nj * cols + ni] ||
        !walkable[nj * cols + ni]
      )
        continue;
      seen[nj * cols + ni] = 1;
      queue.push(nj * cols + ni);
    }
  }
  return targets
    .filter((t) => {
      const c = nearest(point(t));
      return c === null || !seen[c];
    })
    .map((t) => t.id);
}

const opening = (
  id: string,
  type: 'DOOR' | 'WINDOW',
  wallIndex: number,
  offset: number,
): RoomOpening => ({
  id,
  type,
  wallIndex,
  offset,
  width: 0.9,
  height: 1.4,
  sillHeight: type === 'DOOR' ? 0 : 0.9,
  swing: 'NONE',
});

describe('walkway grid', () => {
  const polygon: Vec2[] = [
    [0, 0],
    [6, 0],
    [6, 2],
    [3, 2],
    [3, 5],
    [0, 5],
  ];
  const openings = [
    opening('door', 'DOOR', 0, 0.5),
    opening('far-window', 'WINDOW', 4, 1),
    opening('second-door', 'DOOR', 1, 0.5),
  ];
  // Deterministic pseudo-random rectangles, some rotated, to cover blocked and open layouts.
  const rect = (cx: number, cz: number, w: number, d: number, rotationY: number) =>
    footprintCorners({ cx, cz, width: w, depth: d, rotationY });
  const layouts: Vec2[][][] = [
    [],
    [rect(3, 1, 0.2, 2, 0)],
    [rect(1.5, 1.5, 3, 0.3, 0.4), rect(4.5, 1, 0.3, 1.5, 0)],
    [rect(3, 1, 0.3, 2.2, 0), rect(1.5, 2.5, 3, 0.3, 0)],
    [rect(1.5, 3.5, 3, 0.4, 0.2), rect(2, 2, 0.5, 0.5, 0.8), rect(5, 1, 0.4, 0.4, 0)],
  ];

  it('labels all free components without joining diagonal corners or mutating the mask', () => {
    const grid = createWalkwayGrid([[0, 0], [0.2, 0], [0.2, 0.2], [0, 0.2]], [], 0.02);
    const mask = Uint8Array.from([1, 0, 0, 1]);
    expect(grid.components(mask)).toEqual({ labels: Int32Array.from([1, 0, 0, 2]), sizes: [0, 1, 1] });
    expect(grid.components(Uint8Array.from([1, 1, 0, 1])).sizes).toEqual([0, 3]);
    expect([...mask]).toEqual([1, 0, 0, 1]);
    expect(grid.cellCentre(3)[0]).toBeCloseTo(0.15);
    expect(grid.cellCentre(3)[1]).toBeCloseTo(0.15);
  });

  it.each(layouts.map((obstacles, index) => [index, obstacles] as const))(
    'matches the original raster for layout %i',
    (_index, obstacles) => {
      const expected = reference(polygon, openings, obstacles, 0.6);
      expect(walkwayClearance(polygon, openings, obstacles, 0.6)).toEqual(expected);
      // Combining independently cached per-obstacle cells must give the same answer.
      const grid = createWalkwayGrid(polygon, openings, 0.6);
      const mask = grid.freeMask();
      for (const corners of obstacles) for (const k of grid.obstacleCells(corners)) mask[k] = 0;
      expect(grid.unreachable(mask)).toEqual(expected);
    },
  );

  it('exercises both outcomes and leaves the free mask reusable', () => {
    const open = walkwayClearance(polygon, openings, [], 0.6);
    const sealed = walkwayClearance(polygon, openings, layouts[3]!, 0.6);
    expect(open).toEqual([]);
    expect(sealed.length).toBeGreaterThan(0);
    const grid = createWalkwayGrid(polygon, openings, 0.6);
    const first = grid.freeMask();
    first.fill(0);
    expect(grid.freeMask().some((v) => v === 1)).toBe(true);
  });

  it('is trivial without a door or without a second opening', () => {
    expect(createWalkwayGrid(polygon, [opening('w', 'WINDOW', 0, 1)], 0.6).trivial).toBe(true);
    expect(createWalkwayGrid(polygon, [opening('d', 'DOOR', 0, 1)], 0.6).trivial).toBe(true);
    expect(walkwayClearance(polygon, [opening('d', 'DOOR', 0, 1)], [], 0.6)).toEqual([]);
  });
});

describe('walkwayClearance entrance (P3-2f4)', () => {
  const room: Vec2[] = [[0, 0], [4, 0], [4, 3], [0, 3]];
  const opening = (id: string, wallIndex: number, extra: Partial<RoomOpening> = {}): RoomOpening => ({
    id, wallIndex, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE', ...extra,
  });
  // A wall across the middle (z 1.4–1.6) that leaves no gap: the two halves are not connected.
  const divider: Vec2[] = [[0, 1.4], [4, 1.4], [4, 1.6], [0, 1.6]];

  describe('walkwayClearance entrance (P3-2f4)', () => {
    it('skips folding glazing when picking the entrance door', () => {
      const glazing = opening('g', 0, { kind: 'FOLDING_GLAZING' });
      const door = opening('d', 2);
      const window = opening('w', 2, { type: 'WINDOW', offset: 2.5, width: 0.6, sillHeight: 0.9, height: 1 });
      // From the door (wall 2, far side) the folding glazing on wall 0 is cut off by the divider.
      expect(walkwayClearance(room, [glazing, door, window], [divider], 0.6)).toEqual(['g']);
      // A plain door on wall 0 is the entrance: the far side is the blocked one.
      expect(walkwayClearance(room, [opening('e', 0), door, window], [divider], 0.6).sort()).toEqual(['d', 'w']);
    });
    it('a sliding door is the entrance; only folding glazing doors means no entrance', () => {
      expect(walkwayClearance(room, [opening('s', 0, { kind: 'SLIDING_DOOR' }), opening('d', 2)], [divider], 0.6)).toEqual(['d']);
      expect(walkwayClearance(room, [opening('g', 0, { kind: 'FOLDING_GLAZING' }), opening('w', 2, { type: 'WINDOW', sillHeight: 0.9, height: 1 })], [divider], 0.6)).toEqual([]);
    });
  });
});
