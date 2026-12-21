/**
 * FR-DSN-26 walkway clearance: is there a continuous floor path at least `width` wide
 * from the entrance (first door that is not folding glazing, `entranceOpeningIndex`) to every other opening? Solved on a grid: a cell is
 * walkable when a disc of diameter `width` centred on it fits inside the room and
 * clear of every obstacle footprint. Then BFS from the entrance cell.
 */
import { entranceOpeningIndex, type RoomOpening, type Vec2 } from '@keyif/scene-schema';
import { aabbOf, convexPolygonsOverlap, distancePointToSegment } from './geometry';
import { pointInPolygon, wallsOf } from './polygon';

const CELL = 0.1; // metres; 10 cm resolution is plenty for a 0.6 m corridor
export const WALKWAY_GRID_CELL_M = CELL;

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
export interface WalkwayReach {
  /** Shortest grid path length in metres, measured from the snapped source cell. */
  distM: number;
  /** Row-major cell index, as in freeMask(). */
  cell: number;
}

export interface WalkwayFlood {
  /** Row-major path lengths in metres; Infinity for blocked or unreached cells. */
  readonly dist: Float32Array;
  /** Minimum-distance reached cell whose centre is within radius metres of point; ties use the lowest index. */
  reached(point: Vec2, radius: number): WalkwayReach | null;
}

export interface WalkwayGrid {
  /** True when there is nothing to check (no door, or no other opening). */
  readonly trivial: boolean;
  /** Fresh copy of the obstacle-free walkable mask (1 = a disc of the walkway width fits). */
  freeMask(): Uint8Array;
  /** Indices of the walkable cells that one convex obstacle footprint makes unwalkable. */
  obstacleCells(corners: readonly Vec2[]): Int32Array;
  /** Indices of the walkable cells whose centre lies inside one polygon (a zone to walk through, not an obstacle: no clearance disc). */
  centreCells(polygon: readonly Vec2[]): Int32Array;
  /** Containing cell without snapping across blocked gaps. */
  cellAt(point: Vec2): number | null;
  /** Grid-centre coordinates. Cell indexes must come from this grid. */
  cellCentre(cell: number): Vec2;
  /** Four-neighbour component ids, 0 for blocked cells. Ids are local to this mask. */
  components(mask: Uint8Array): { labels: Int32Array; sizes: readonly number[] };
  /** Ids of the openings not reachable from the entrance over `mask` (see `walkwayClearance`). */
  unreachable(mask: Uint8Array): string[];
  /** 8-connected Dijkstra from the nearest walkable source cell, even when trivial. Diagonals require both flanks clear. */
  flood(mask: Uint8Array, source: Vec2): WalkwayFlood;
}

export function createWalkwayGrid(
  polygon: readonly Vec2[],
  openings: readonly RoomOpening[],
  width: number,
  cellM = CELL,
): WalkwayGrid {
  const entrance = openings[entranceOpeningIndex(openings)];
  const targets = entrance ? openings.filter((o) => o.id !== entrance.id) : [];
  const trivial = !entrance || targets.length === 0;
  const r = width / 2;
  const bb = aabbOf(polygon);
  const cols = Math.max(1, Math.ceil((bb.maxX - bb.minX) / cellM));
  const rows = Math.max(1, Math.ceil((bb.maxZ - bb.minZ) / cellM));
  let base: Uint8Array | null = null;

  const buildBase = (): Uint8Array => {
    const walls = wallsOf(polygon);
    const walkable = new Uint8Array(cols * rows);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const cx = bb.minX + (i + 0.5) * cellM;
        const cz = bb.minZ + (j + 0.5) * cellM;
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
    const i0 = Math.max(0, Math.floor((ob.minX - r - bb.minX) / cellM - 0.5) - 1);
    const i1 = Math.min(cols - 1, Math.ceil((ob.maxX + r - bb.minX) / cellM - 0.5) + 1);
    const j0 = Math.max(0, Math.floor((ob.minZ - r - bb.minZ) / cellM - 0.5) - 1);
    const j1 = Math.min(rows - 1, Math.ceil((ob.maxZ + r - bb.minZ) / cellM - 0.5) + 1);
    const cells: number[] = [];
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = j * cols + i;
        if (!base[k]) continue;
        const cx = bb.minX + (i + 0.5) * cellM;
        const cz = bb.minZ + (j + 0.5) * cellM;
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

  const centreCells = (zone: readonly Vec2[]): Int32Array => {
    base ??= buildBase();
    const zb = aabbOf(zone);
    const i0 = Math.max(0, Math.floor((zb.minX - bb.minX) / cellM) - 1);
    const i1 = Math.min(cols - 1, Math.ceil((zb.maxX - bb.minX) / cellM) + 1);
    const j0 = Math.max(0, Math.floor((zb.minZ - bb.minZ) / cellM) - 1);
    const j1 = Math.min(rows - 1, Math.ceil((zb.maxZ - bb.minZ) / cellM) + 1);
    const cells: number[] = [];
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = j * cols + i;
        if (base[k] && pointInPolygon([bb.minX + (i + 0.5) * cellM, bb.minZ + (j + 0.5) * cellM], zone)) cells.push(k);
      }
    }
    return Int32Array.from(cells);
  };

  const cellOf = (p: Vec2): number | null => {
    const i = Math.floor((p[0] - bb.minX) / cellM);
    const j = Math.floor((p[1] - bb.minZ) / cellM);
    if (i < 0 || j < 0 || i >= cols || j >= rows) return null;
    return j * cols + i;
  };
  /** Nearest walkable cell to a point within a small radius (openings sit on the wall line). */
  const nearestWalkable = (walkable: Uint8Array, p: Vec2): number | null => {
    const c = cellOf(p);
    if (c !== null && walkable[c]) return c;
    const ci = Math.floor((p[0] - bb.minX) / cellM);
    const cj = Math.floor((p[1] - bb.minZ) / cellM);
    const radius = Math.ceil((r + cellM) / cellM) + 1;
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

  function fill(walkable: Uint8Array, labels: Uint8Array | Int32Array, queue: Int32Array, start: number, label: number): number {
    let head = 0,
      tail = 0;
    queue[tail++] = start;
    labels[start] = label;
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
        if (labels[nk] || !walkable[nk]) continue;
        labels[nk] = label;
        queue[tail++] = nk;
      }
    }
    return tail;
  }

  const unreachable = (walkable: Uint8Array): string[] => {
    if (trivial) return [];
    const p = openingPoint(polygon, entrance!, r);
    const start = p ? nearestWalkable(walkable, p) : null;
    if (start === null) return targets.map((t) => t.id); // entrance itself is blocked
    const seen = new Uint8Array(cols * rows);
    fill(walkable, seen, new Int32Array(cols * rows), start, 1);

    const blocked: string[] = [];
    for (const t of targets) {
      const p = openingPoint(polygon, t, r);
      const c = p ? nearestWalkable(walkable, p) : null;
      if (c === null || !seen[c]) blocked.push(t.id);
    }
    return blocked;
  };

  const flood = (walkable: Uint8Array, source: Vec2): WalkwayFlood => {
    // Heap entries retain the same double-precision costs as best[], avoiding Float32 stale-entry comparisons.
    const best = new Float64Array(cols * rows).fill(Infinity);
    type Entry = { cell: number; cost: number };
    const heap: Entry[] = [];
    const before = (a: Entry, b: Entry) => a.cost < b.cost || (a.cost === b.cost && a.cell < b.cell);
    const push = (entry: Entry) => {
      let i = heap.length;
      heap.push(entry);
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (!before(entry, heap[parent]!)) break;
        heap[i] = heap[parent]!;
        i = parent;
      }
      heap[i] = entry;
    };
    const pop = (): Entry => {
      const first = heap[0]!;
      const last = heap.pop()!;
      if (heap.length) {
        let i = 0;
        while (2 * i + 1 < heap.length) {
          let child = 2 * i + 1;
          if (child + 1 < heap.length && before(heap[child + 1]!, heap[child]!)) child++;
          if (!before(heap[child]!, last)) break;
          heap[i] = heap[child]!;
          i = child;
        }
        heap[i] = last;
      }
      return first;
    };
    const start = source.every(Number.isFinite) ? nearestWalkable(walkable, source) : null;
    if (start !== null) {
      best[start] = 0;
      push({ cell: start, cost: 0 });
    }
    const steps = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;
    while (heap.length) {
      const { cell, cost } = pop();
      if (cost !== best[cell]) continue;
      const i = cell % cols, j = (cell - i) / cols;
      for (const [di, dj] of steps) {
        const ni = i + di, nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
        const next = nj * cols + ni;
        if (!walkable[next]) continue;
        // Each cardinal flank must be clear: a diagonal cannot pass through a blocked corner.
        if (di && dj && (!walkable[j * cols + ni] || !walkable[nj * cols + i])) continue;
        const candidate = cost + cellM * (di && dj ? Math.SQRT2 : 1);
        if (candidate >= best[next]!) continue;
        best[next] = candidate;
        push({ cell: next, cost: candidate });
      }
    }
    const dist = Float32Array.from(best);
    return {
      dist,
      reached: (point, radius) => {
        if (!point.every(Number.isFinite) || !Number.isFinite(radius) || radius < 0) return null;
        const i0 = Math.max(0, Math.floor((point[0] - radius - bb.minX) / cellM));
        const i1 = Math.min(cols - 1, Math.floor((point[0] + radius - bb.minX) / cellM));
        const j0 = Math.max(0, Math.floor((point[1] - radius - bb.minZ) / cellM));
        const j1 = Math.min(rows - 1, Math.floor((point[1] + radius - bb.minZ) / cellM));
        let cell: number | null = null, distM = Infinity;
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
          const k = j * cols + i;
          if (dist[k]! >= distM) continue; // Includes Infinity; row-major iteration fixes ties.
          const cx = bb.minX + (i + 0.5) * cellM, cz = bb.minZ + (j + 0.5) * cellM;
          if (Math.hypot(cx - point[0], cz - point[1]) > radius + 1e-9) continue;
          cell = k;
          distM = dist[k]!;
        }
        return cell === null ? null : { distM, cell };
      },
    };
  };

  return {
    trivial,
    freeMask: () => {
      base ??= buildBase();
      return base.slice();
    },
    obstacleCells,
    centreCells,
    cellAt: cellOf,
    cellCentre: (cell) => [bb.minX + (cell % cols + 0.5) * cellM, bb.minZ + (Math.floor(cell / cols) + 0.5) * cellM],
    components: (mask) => {
      const labels = new Int32Array(cols * rows);
      const queue = new Int32Array(labels.length);
      const sizes = [0];
      for (let i = 0; i < labels.length; i++) {
        if (mask[i] && !labels[i]) sizes.push(fill(mask, labels, queue, i, sizes.length));
      }
      return { labels, sizes };
    },
    unreachable,
    flood,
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
