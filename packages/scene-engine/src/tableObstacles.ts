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

/** The chair categories of the tuck rule (`validation.ts`). */
export type ChairCategory = 'sandalye' | 'tabure' | 'bar-taburesi';
/**
 * Metres above the model's lowest point: the highest table structure each kind of seat can run into. A chair's legs fill
 * floor → seat (about 0.45 m) and the tuck rule only lets the seat go under the table; a stool's seat is higher, and so
 * are the footrests and stretchers it meets. Aprons and tops of dining tables sit well above a chair's seat.
 */
export const TABLE_OBSTACLE_TOP: Readonly<Record<ChairCategory, number>> = { sandalye: 0.45, tabure: 0.55, 'bar-taburesi': 0.8 };
/** Metres above the model's lowest point: skips flat decals (a shadow plane) but keeps a thin base plate. */
export const TABLE_OBSTACLE_MIN_Y = 0.005;
/** Metres: raster cell. The zones are conservative by up to one cell. */
export const TABLE_OBSTACLE_CELL = 0.02;
/**
 * Metres: without the table's model, a square leg of this side stands at each corner of the footprint. The overlap check
 * (`validation.ts`) uses it. Equal to `DESIGN_STANDARDS.dining.tuck.legInsetM` (D3, provisional): the layout solver tucks a
 * chair that far inside the table's end, so a larger leg here would warn about the solver's own seats. Change both together.
 */
export const TABLE_LEG_SIZE = 0.05;
/** A table model's zones, one set per kind of seat. */
export type TableZonesByChair = Readonly<Record<ChairCategory, readonly LocalRect[]>>;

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

/** Cells are numbers: row (z) in the high half, column (x) in the low half, so ascending order is row by row. */
const ROW = 0x10000;
const HALF = 0x8000;

/** Fills the cells under a clipped triangle in every set of `into`. */
function rasterise(polygon: Point[], into: readonly Set<number>[]): void {
  const size = TABLE_OBSTACLE_CELL;
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (const [x, , z] of polygon) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const lastX = Math.floor((maxX - EPS) / size),
    lastZ = Math.floor((maxZ - EPS) / size);
  const firstX = Math.floor((minX + EPS) / size),
    firstZ = Math.floor((minZ + EPS) / size);
  // A face lying exactly on a grid line has last < first: it still fills one cell.
  for (let i = Math.min(firstX, lastX); i <= Math.max(firstX, lastX); i++)
    for (let j = Math.min(firstZ, lastZ); j <= Math.max(firstZ, lastZ); j++) {
      const key = (j + HALF) * ROW + i + HALF;
      if (into.every((cells) => cells.has(key))) continue;
      if (touchesCell(polygon, i * size, j * size, size)) for (const cells of into) cells.add(key);
    }
}

/** Merges filled cells into rectangles (consumes the set). Never a convex hull: the open space between legs stays open. */
function mergeCells(cells: Set<number>): LocalRect[] {
  const size = TABLE_OBSTACLE_CELL;
  const zones: LocalRect[] = [];
  for (const key of [...cells].sort((a, b) => a - b)) {
    if (!cells.has(key)) continue;
    let width = 1;
    while (cells.has(key + width)) width++;
    const rowFilled = (row: number) => {
      for (let k = 0; k < width; k++) if (!cells.has(key + row * ROW + k)) return false;
      return true;
    };
    let depth = 1;
    while (rowFilled(depth)) depth++;
    for (let row = 0; row < depth; row++) for (let k = 0; k < width; k++) cells.delete(key + row * ROW + k);
    const i = (key % ROW) - HALF,
      j = Math.floor(key / ROW) - HALF;
    zones.push({ minX: i * size, minZ: j * size, maxX: (i + width) * size, maxZ: (j + depth) * size });
  }
  return zones;
}

/**
 * Builds a model's zones one triangle at a time, so a large mesh is never copied. `floorY` is the model's lowest point.
 * A triangle is 9 numbers from `offset` (x, y, z of three corners) in item-local metres; each is cut to a seat's height
 * band, dropped onto the floor and rasterised. The caller may reuse the buffer.
 */
export function createTableZoneRaster(floorY: number) {
  const low = floorY + TABLE_OBSTACLE_MIN_Y;
  // Ascending by top: each band holds everything the one before it does.
  const bands = (Object.entries(TABLE_OBSTACLE_TOP) as [ChairCategory, number][])
    .sort((a, b) => a[1] - b[1])
    .map(([chair, top]) => ({ chair, high: floorY + top, cells: new Set<number>() }));
  const lowest = bands[0]!.high,
    highest = bands[bands.length - 1]!.high;
  const all = bands.map((b) => b.cells);
  return {
    add(t: ArrayLike<number>, offset = 0): void {
      const y0 = t[offset + 1]!,
        y1 = t[offset + 4]!,
        y2 = t[offset + 7]!;
      const minY = Math.min(y0, y1, y2),
        maxY = Math.max(y0, y1, y2);
      // Most of a table is its top: out before anything is allocated.
      if (maxY < low || minY > highest) return;
      const triangle: Point[] = [0, 3, 6].map((o) => [t[offset + o]!, t[offset + o + 1]!, t[offset + o + 2]!]);
      const above = clipY(triangle, low, 1);
      if (!above.length) return;
      if (maxY <= lowest) return rasterise(above, all);
      for (const band of bands) {
        const polygon = clipY(above, band.high, -1);
        if (polygon.length) rasterise(polygon, [band.cells]);
      }
    },
    /** Call once: it consumes the cells. */
    zones(): TableZonesByChair {
      return Object.fromEntries(bands.map((b) => [b.chair, mergeCells(b.cells)])) as unknown as TableZonesByChair;
    },
  };
}

/** The zones of a flat triangle soup (9 numbers each) for one kind of seat; the soup's lowest point is the floor. */
export function tableObstacleZones(triangles: ArrayLike<number>, chair: ChairCategory = 'sandalye'): LocalRect[] {
  let floorY = Infinity;
  for (let i = 1; i < triangles.length; i += 3) floorY = Math.min(floorY, triangles[i]!);
  const raster = createTableZoneRaster(floorY);
  for (let t = 0; t + 8 < triangles.length; t += 9) raster.add(triangles, t);
  return [...raster.zones()[chair]];
}
