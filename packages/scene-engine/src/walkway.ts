/**
 * FR-DSN-26 walkway clearance: is there a continuous floor path at least `width` wide
 * from the entrance (first door) to every other opening? Solved on a grid: a cell is
 * walkable when a disc of diameter `width` centred on it fits inside the room and
 * clear of every obstacle footprint. Then BFS from the entrance cell.
 */
import { type RoomOpening, type Vec2 } from '@keyif/scene-schema';
import { aabbOf, convexPolygonsOverlap, distancePointToSegment } from './geometry';
import { pointInPolygon, wallsOf } from './polygon';

const CELL = 0.1; // metres; 10 cm resolution is plenty for a 0.6 m corridor

function openingPoint(polygon: readonly Vec2[], o: RoomOpening, inset: number): Vec2 | null {
  const wall = wallsOf(polygon)[o.wallIndex];
  if (!wall) return null;
  const along = o.offset + o.width / 2;
  return [
    wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * inset,
    wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * inset,
  ];
}

/**
 * Reusable walkway raster. The obstacle-independent part (cell inside the room and far enough from
 * every wall) is computed once; each obstacle contributes the list of cells it blocks, so a caller
 * that evaluates many scenes sharing most obstacles (the layout solver) can combine cached lists
 * instead of rasterising the whole room again. `walkwayClearance` below is a thin wrapper and keeps
 * the original behaviour exactly.
 */
export interface WalkwayGrid {
  /** True when there is no door, or neither another opening nor an interior-depth target. */
  readonly trivial: boolean;
  /** Fresh copy of the obstacle-free walkable mask (1 = a disc of the walkway width fits). */
  freeMask(): Uint8Array;
  /** Indices of the walkable cells that one convex obstacle footprint makes unwalkable. */
  obstacleCells(corners: readonly Vec2[]): Int32Array;
  /** Ids of the openings not reachable from the entrance over `mask` (see `walkwayClearance`). */
  unreachable(mask: Uint8Array): string[];
}

export function createWalkwayGrid(
  polygon: readonly Vec2[],
  openings: readonly RoomOpening[],
  width: number,
  /** Also require entry into the room, even when there is no second opening (AI-27b). Opt-in; existing solves are unchanged. */
  interiorDepthM?: number,
): WalkwayGrid {
  const doors = openings.filter((o) => o.type === 'DOOR');
  const entrance = doors[0];
  const targets = entrance ? openings.filter((o) => o.id !== entrance.id) : [];
  const trivial = !entrance || (targets.length === 0 && interiorDepthM === undefined);
  const r = width / 2;
  const bb = aabbOf(polygon);
  const cols = Math.max(1, Math.ceil((bb.maxX - bb.minX) / CELL));
  const rows = Math.max(1, Math.ceil((bb.maxZ - bb.minZ) / CELL));
  let base: Uint8Array | null = null;

  const buildBase = (): Uint8Array => {
    const walls = wallsOf(polygon);
    const walkable = new Uint8Array(cols * rows);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const cx = bb.minX + (i + 0.5) * CELL;
        const cz = bb.minZ + (j + 0.5) * CELL;
        if (!pointInPolygon([cx, cz], polygon)) continue;
        let ok = true;
        for (const w of walls) {
          if (distancePointToSegment([cx, cz], w.start, w.end) < r - 1e-6) {
            ok = false;
            break;
          }
        }
        if (ok) walkable[j * cols + i] = 1;
      }
    }
    return walkable;
  };

  const obstacleCells = (corners: readonly Vec2[]): Int32Array => {
    base ??= buildBase();
    const ob = aabbOf(corners);
    // Cell centres c satisfy c + r >= ob.min and c - r <= ob.max; widen by one cell for rounding.
    const i0 = Math.max(0, Math.floor((ob.minX - r - bb.minX) / CELL - 0.5) - 1);
    const i1 = Math.min(cols - 1, Math.ceil((ob.maxX + r - bb.minX) / CELL - 0.5) + 1);
    const j0 = Math.max(0, Math.floor((ob.minZ - r - bb.minZ) / CELL - 0.5) - 1);
    const j1 = Math.min(rows - 1, Math.ceil((ob.maxZ + r - bb.minZ) / CELL - 0.5) + 1);
    const cells: number[] = [];
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = j * cols + i;
        if (!base[k]) continue;
        const cx = bb.minX + (i + 0.5) * CELL;
        const cz = bb.minZ + (j + 0.5) * CELL;
        if (cx + r < ob.minX || cx - r > ob.maxX || cz + r < ob.minZ || cz - r > ob.maxZ) continue;
        const disc: Vec2[] = [
          [cx - r, cz - r],
          [cx + r, cz - r],
          [cx + r, cz + r],
          [cx - r, cz + r],
        ];
        if (convexPolygonsOverlap(disc, corners)) cells.push(k);
      }
    }
    return Int32Array.from(cells);
  };

  const unreachable = (walkable: Uint8Array): string[] => {
    if (trivial) return [];

    const cellOf = (p: Vec2): number | null => {
      const i = Math.floor((p[0] - bb.minX) / CELL);
      const j = Math.floor((p[1] - bb.minZ) / CELL);
      if (i < 0 || j < 0 || i >= cols || j >= rows) return null;
      return j * cols + i;
    };
    /** Nearest walkable cell to a point within a small radius (openings sit on the wall line). */
    const nearestWalkable = (p: Vec2): number | null => {
      const c = cellOf(p);
      if (c !== null && walkable[c]) return c;
      const ci = Math.floor((p[0] - bb.minX) / CELL);
      const cj = Math.floor((p[1] - bb.minZ) / CELL);
      const radius = Math.ceil((r + CELL) / CELL) + 1;
      let best: number | null = null;
      let bestD = Infinity;
      for (let dj = -radius; dj <= radius; dj++) {
        for (let di = -radius; di <= radius; di++) {
          const i = ci + di,
            j = cj + dj;
          if (i < 0 || j < 0 || i >= cols || j >= rows) continue;
          const k = j * cols + i;
          if (!walkable[k]) continue;
          const d = di * di + dj * dj;
          if (d < bestD) {
            bestD = d;
            best = k;
          }
        }
      }
      return best;
    };

    const start = (() => {
      const p = openingPoint(polygon, entrance!, r);
      return p ? nearestWalkable(p) : null;
    })();
    if (start === null) return [...targets.map((t) => t.id), ...(interiorDepthM === undefined ? [] : [entrance!.id])];

    const seen = new Uint8Array(cols * rows);
    const queue = new Int32Array(cols * rows);
    let head = 0,
      tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    while (head < tail) {
      const k = queue[head++]!;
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
        if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
        const nk = nj * cols + ni;
        if (seen[nk] || !walkable[nk]) continue;
        seen[nk] = 1;
        queue[tail++] = nk;
      }
    }

    const blocked: string[] = [];
    for (const t of targets) {
      const p = openingPoint(polygon, t, r);
      const c = p ? nearestWalkable(p) : null;
      if (c === null || !seen[c]) blocked.push(t.id);
    }
    if (interiorDepthM !== undefined) {
      const wall = wallsOf(polygon)[entrance!.wallIndex]!;
      const reachesInterior = queue.subarray(0, tail).some((k) => {
        const i = k % cols, j = (k - i) / cols;
        const x = bb.minX + (i + 0.5) * CELL, z = bb.minZ + (j + 0.5) * CELL;
        return (x - wall.start[0]) * wall.inwardNormal[0] + (z - wall.start[1]) * wall.inwardNormal[1] >= interiorDepthM;
      });
      if (!reachesInterior) blocked.push(entrance!.id);
    }
    return blocked;
  };

  return {
    trivial,
    freeMask: () => {
      base ??= buildBase();
      return base.slice();
    },
    obstacleCells,
    unreachable,
  };
}

/** Returns the ids of openings that cannot be reached from the entrance with the required width. */
export function walkwayClearance(
  polygon: readonly Vec2[],
  openings: readonly RoomOpening[],
  obstacles: readonly (readonly Vec2[])[],
  width: number,
): string[] {
  const grid = createWalkwayGrid(polygon, openings, width);
  if (grid.trivial) return [];
  const mask = grid.freeMask();
  for (const corners of obstacles) for (const k of grid.obstacleCells(corners)) mask[k] = 0;
  return grid.unreachable(mask);
}
