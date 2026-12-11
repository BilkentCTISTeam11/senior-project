/**
 * Where a table's lower structure really stands (legs of any shape, pedestal, base plate, stretchers, low shelf), read
 * from the triangles of its model, so a tucked chair is checked against it (`validation.ts`).
 */

/** An axis-aligned rectangle in the item's local floor plane (metres, same frame as the model and its footprint). */
export interface LocalRect {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

/**
 * The heights that can hit a chair. A chair's legs fill floor → seat (about 0.45 m) under its footprint, and the tuck rule
 * only lets the seat go under the table, so anything of the table up to seat height is in the way; aprons and tops of
 * dining tables sit well above it. The 5 mm floor skips flat decals (a shadow plane) but keeps a thin base plate.
 */
export const TABLE_OBSTACLE_BAND = { minY: 0.005, maxY: 0.45 } as const;
/** Metres: raster cell. The zones are conservative by up to one cell. */
export const TABLE_OBSTACLE_CELL = 0.02;

const EPS = 1e-9;
type Point = [number, number, number];

/** Sutherland-Hodgman against one horizontal plane; `keep` > 0 keeps the part above it. */
function clipY(polygon: Point[], y: number, keep: 1 | -1): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!,
      b = polygon[(i + 1) % polygon.length]!;
    const da = (a[1] - y) * keep,
      db = (b[1] - y) * keep;
    if (da >= 0) out.push(a);
    if (da >= 0 !== db >= 0) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, y, a[2] + (b[2] - a[2]) * t]);
    }
  }
  return out;
}

/** Separating-axis test of a projected (convex, possibly degenerate) polygon's edge normals against one cell. */
function touchesCell(polygon: Point[], x0: number, z0: number, size: number): boolean {
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!,
      b = polygon[(i + 1) % polygon.length]!;
    const nx = b[2] - a[2],
      nz = a[0] - b[0];
    if (Math.abs(nx) < EPS && Math.abs(nz) < EPS) continue;
    let min = Infinity,
      max = -Infinity;
    for (const p of polygon) {
      const d = p[0] * nx + p[2] * nz;
      min = Math.min(min, d);
      max = Math.max(max, d);
    }
    const base = x0 * nx + z0 * nz;
    const cellMin = base + Math.min(0, nx * size) + Math.min(0, nz * size);
    const cellMax = base + Math.max(0, nx * size) + Math.max(0, nz * size);
    if (cellMax < min - EPS || cellMin > max + EPS) return false;
  }
  return true;
}

/**
 * `triangles` is a flat triangle soup (9 numbers each: x, y, z of three corners) in item-local metres, origin on the
 * floor. Each triangle is cut to the height band, dropped onto the floor and rasterised; the filled cells are merged into
 * rectangles. Never a convex hull: the open space between legs stays open.
 */
export function tableObstacleZones(triangles: ArrayLike<number>): LocalRect[] {
  const size = TABLE_OBSTACLE_CELL;
  const cells = new Map<string, [number, number]>();
  for (let t = 0; t + 8 < triangles.length; t += 9) {
    let polygon: Point[] = [0, 3, 6].map((o) => [triangles[t + o]!, triangles[t + o + 1]!, triangles[t + o + 2]!]);
    polygon = clipY(clipY(polygon, TABLE_OBSTACLE_BAND.minY, 1), TABLE_OBSTACLE_BAND.maxY, -1);
    if (!polygon.length) continue;
    const xs = polygon.map((p) => p[0]),
      zs = polygon.map((p) => p[2]);
    const lastX = Math.floor((Math.max(...xs) - EPS) / size),
      lastZ = Math.floor((Math.max(...zs) - EPS) / size);
    const firstX = Math.floor((Math.min(...xs) + EPS) / size),
      firstZ = Math.floor((Math.min(...zs) + EPS) / size);
    // A face lying exactly on a grid line has last < first: it still fills one cell.
    for (let i = Math.min(firstX, lastX); i <= Math.max(firstX, lastX); i++)
      for (let j = Math.min(firstZ, lastZ); j <= Math.max(firstZ, lastZ); j++) {
        const key = `${i},${j}`;
        if (!cells.has(key) && touchesCell(polygon, i * size, j * size, size)) cells.set(key, [i, j]);
      }
  }

  const zones: LocalRect[] = [];
  const ordered = [...cells.values()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  for (const [i, j] of ordered) {
    if (!cells.has(`${i},${j}`)) continue;
    let width = 1;
    while (cells.has(`${i + width},${j}`)) width++;
    const row = (z: number) => Array.from({ length: width }, (_, k) => `${i + k},${z}`);
    let depth = 1;
    while (row(j + depth).every((key) => cells.has(key))) depth++;
    for (let z = j; z < j + depth; z++) for (const key of row(z)) cells.delete(key);
    zones.push({ minX: i * size, minZ: j * size, maxX: (i + width) * size, maxZ: (j + depth) * size });
  }
  return zones;
}
