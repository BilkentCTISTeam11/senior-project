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

function openingPoint(polygon: readonly Vec2[], o: RoomOpening, inset: number): Vec2 | null {
  const wall = wallsOf(polygon)[o.wallIndex];
  if (!wall) return null;
  const along = o.offset + o.width / 2;
  return [
    wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * inset,
    wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * inset,
  ];
}

/** Returns the ids of openings that cannot be reached from the entrance with the required width. */
export function walkwayClearance(
  polygon: readonly Vec2[],
  openings: readonly RoomOpening[],
  obstacles: readonly (readonly Vec2[])[],
  width: number,
): string[] {
  const entrance = openings[entranceOpeningIndex(openings)];
  if (!entrance) return [];
  const targets = openings.filter((o) => o.id !== entrance.id);
  if (targets.length === 0) return [];

  const r = width / 2;
  const bb = aabbOf(polygon);
  const cols = Math.max(1, Math.ceil((bb.maxX - bb.minX) / CELL));
  const rows = Math.max(1, Math.ceil((bb.maxZ - bb.minZ) / CELL));
  const walls = wallsOf(polygon);
  const obstacleBoxes = obstacles.map((o) => ({ corners: o, bb: aabbOf(o) }));

  const walkable = new Uint8Array(cols * rows);
  const discPoly = (cx: number, cz: number): Vec2[] => [
    [cx - r, cz - r],
    [cx + r, cz - r],
    [cx + r, cz + r],
    [cx - r, cz + r],
  ];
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
      if (!ok) continue;
      const disc = discPoly(cx, cz);
      for (const ob of obstacleBoxes) {
        if (cx + r < ob.bb.minX || cx - r > ob.bb.maxX || cz + r < ob.bb.minZ || cz - r > ob.bb.maxZ) continue;
        if (convexPolygonsOverlap(disc, ob.corners)) {
          ok = false;
          break;
        }
      }
      if (ok) walkable[j * cols + i] = 1;
    }
  }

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
        const i = ci + di, j = cj + dj;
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
    const p = openingPoint(polygon, entrance, r);
    return p ? nearestWalkable(p) : null;
  })();
  if (start === null) return targets.map((t) => t.id); // entrance itself is blocked

  const seen = new Uint8Array(cols * rows);
  const queue: number[] = [start];
  seen[start] = 1;
  while (queue.length) {
    const k = queue.shift()!;
    const i = k % cols, j = (k - i) / cols;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ni = i + di, nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
      const nk = nj * cols + ni;
      if (seen[nk] || !walkable[nk]) continue;
      seen[nk] = 1;
      queue.push(nk);
    }
  }

  const blocked: string[] = [];
  for (const t of targets) {
    const p = openingPoint(polygon, t, r);
    const c = p ? nearestWalkable(p) : null;
    if (c === null || !seen[c]) blocked.push(t.id);
  }
  return blocked;
}
