import type { RoomDocument } from '@keyif/scene-schema';
import { footprintInsidePolygon, productFitsOpening } from '@keyif/scene-engine';

/** Metres. */
export type Size3 = { width: number; depth: number; height: number };

export const FIT_LENGTH_EPSILON = 1e-6;
export const FIT_AREA_EPSILON = 1e-6;

const positiveFinite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

export function isValidSize(size: Size3): boolean {
  return positiveFinite(size.width) && positiveFinite(size.depth) && positiveFinite(size.height);
}

/** The room's XZ bounding rectangle and ceiling height; null for a degenerate or non-finite room. */
export function roomBounds(room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'>): Size3 | null {
  if (room.floorPolygon.length < 3) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of room.floorPolygon) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const bounds = { width: maxX - minX, depth: maxZ - minZ, height: room.ceilingHeight };
  return isValidSize(bounds) ? bounds : null;
}

/**
 * Conservative NECESSARY conditions for a product to fit a rectangle at some yaw: height, footprint area,
 * footprint diagonal and shorter side. Failing any of them means no yaw can fit; passing them all proves
 * nothing (L-shaped rooms, columns, clearances stay with the scene validator).
 */
export function fitsBound(product: Size3, bound: Size3): boolean {
  if (!isValidSize(product) || !isValidSize(bound)) return false;
  if (product.height > bound.height + FIT_LENGTH_EPSILON) return false;
  if (product.width * product.depth > bound.width * bound.depth + FIT_AREA_EPSILON) return false;
  if (Math.hypot(product.width, product.depth) > Math.hypot(bound.width, bound.depth) + FIT_LENGTH_EPSILON) return false;
  if (Math.min(product.width, product.depth) > Math.min(bound.width, bound.depth) + FIT_LENGTH_EPSILON) return false;
  return true;
}

/** The room rectangle screen plus the optional slot `maxDims`; both must pass. */
export function fitsRoomAndMax(product: Size3, room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'>, maxDims?: Size3): boolean {
  const bounds = roomBounds(room);
  if (!bounds || !fitsBound(product, bounds)) return false;
  return maxDims === undefined || fitsBound(product, maxDims);
}

/** `STRAIGHT`: parallel to a wall. `ANGLED`: only turned away from the walls. `UNKNOWN`: not a rectangle, and no place parallel to a wall was found. */
export type RoomFit = 'STRAIGHT' | 'ANGLED' | 'NO' | 'UNKNOWN';
type Point = readonly [number, number];
const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
/** How far a product is drawn in on every side when it is tested against the walls, so touching a wall is not crossing it. */
const WALL_TOUCH = 1e-4;
const MAX_WALL_DIRECTIONS = 6;
/** The search grows with the cube of the corners; a rounder outline than this is answered with `UNKNOWN`. */
const MAX_SEARCH_CORNERS = 40;

/** The outline without repeated points and without points in the middle of a straight wall. */
function corners(polygon: readonly Point[]): Point[] {
  const points = polygon.filter((p, i) => Math.hypot(...sub(p, polygon[(i + 1) % polygon.length]!)) > FIT_LENGTH_EPSILON);
  return points.filter((p, i) => {
    const a = sub(p, points[(i + points.length - 1) % points.length]!);
    const b = sub(points[(i + 1) % points.length]!, p);
    return Math.abs(a[0] * b[1] - a[1] * b[0]) > 1e-6 * Math.hypot(...a) * Math.hypot(...b);
  });
}

/** The sides of a room whose outline is a rectangle (at any turn); null for every other outline. */
function rectangleSides(points: readonly Point[]): [number, number] | null {
  if (points.length !== 4) return null;
  const sides = points.map((p, i) => sub(points[(i + 1) % 4]!, p));
  const square = sides.every((a, i) => { const b = sides[(i + 1) % 4]!; return Math.abs(a[0] * b[0] + a[1] * b[1]) <= 1e-6 * Math.hypot(...a) * Math.hypot(...b); });
  return square ? [Math.hypot(...sides[0]!), Math.hypot(...sides[1]!)] : null;
}

/** Exact, over all turns (Carver 1957): does a p x q rectangle fit into an a x b one? */
function rectangleFit(size: Size3, sideA: number, sideB: number): 'STRAIGHT' | 'ANGLED' | 'NO' {
  const [p, q] = [Math.max(size.width, size.depth), Math.min(size.width, size.depth)];
  const [a, b] = [Math.max(sideA, sideB) + FIT_LENGTH_EPSILON, Math.min(sideA, sideB) + FIT_LENGTH_EPSILON];
  if (q > b) return 'NO';
  if (p <= a) return 'STRAIGHT';
  const diagonal = p * p + q * q;
  return b * diagonal >= 2 * p * q * a + (p * p - q * q) * Math.sqrt(Math.max(0, diagonal - a * a)) ? 'ANGLED' : 'NO';
}

/**
 * A place parallel to one of the walls. A rectangle that fits can be pushed until its sides meet corners of the outline, so only those places are
 * tried: exact for outlines with right angles, a proof of "fits" (never of "does not fit") for the others.
 */
function fitsAlongWalls(size: Size3, points: readonly Point[]): boolean {
  if (points.length > MAX_SEARCH_CORNERS) return false;
  const directions = new Map<number, { angle: number; length: number }>();
  points.forEach((p, i) => {
    const [dx, dz] = sub(points[(i + 1) % points.length]!, p);
    const angle = ((Math.atan2(dz, dx) % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
    const key = Math.round(angle * 1e4) % Math.round((Math.PI / 2) * 1e4);
    const seen = directions.get(key) ?? { angle, length: 0 };
    directions.set(key, { ...seen, length: seen.length + Math.hypot(dx, dz) });
  });
  const longest = [...directions.values()].sort((a, b) => b.length - a.length).slice(0, MAX_WALL_DIRECTIONS);
  return longest.some(({ angle }) => {
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const outline = points.map(([x, z]): [number, number] => [x * cos + z * sin, z * cos - x * sin]);
    return [[size.width, size.depth], [size.depth, size.width]].some(([w, d]) => {
      const starts = (axis: 0 | 1, length: number) => [...new Set(outline.flatMap((p) => [p[axis], p[axis] - length]))];
      const zs = starts(1, d!);
      return starts(0, w!).some((x) => zs.some((z) => {
        const [x0, x1, z0, z1] = [x + WALL_TOUCH, x + w! - WALL_TOUCH, z + WALL_TOUCH, z + d! - WALL_TOUCH];
        return footprintInsidePolygon([[x0, z0], [x1, z0], [x1, z1], [x0, z1]], outline);
      }));
    });
  });
}

/**
 * GENEL-29: what may be SAID about a product in an empty room ("does it fit?"), unlike `fitsRoomAndMax`, which only screens candidates. Exact for a
 * rectangular room; for every other outline `NO` and `STRAIGHT` are proven and the rest is `UNKNOWN`. Items, columns and clearances are not looked at.
 */
export function roomFit(product: Size3, room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'>): RoomFit {
  const bounds = roomBounds(room);
  if (!bounds || !isValidSize(product) || product.height > bounds.height + FIT_LENGTH_EPSILON) return 'NO';
  const points = corners(room.floorPolygon);
  const sides = rectangleSides(points);
  if (sides) return rectangleFit(product, ...sides);
  // No place in the bounding rectangle means no place in the room.
  if (rectangleFit(product, bounds.width, bounds.depth) === 'NO') return 'NO';
  return fitsAlongWalls(product, points) ? 'STRAIGHT' : 'UNKNOWN';
}

/**
 * AI-07 E6f: the largest change of an opening the nearest-size suggestion may propose (spec values, owner question 4). A product
 * further away than this is never offered: the user would be asked to rebuild the opening rather than fit a frame.
 */
export const MAX_RESIZE_WIDTH_M = 0.8;
export const MAX_RESIZE_HEIGHT_M = 0.4;

/** True when a frame is within the suggestion caps of the opening (`MAX_RESIZE_WIDTH_M`, `MAX_RESIZE_HEIGHT_M`). */
export function withinResizeCaps(product: { width: number; height: number }, opening: { width: number; height: number }): boolean {
  return Math.abs(product.width - opening.width) <= MAX_RESIZE_WIDTH_M + 1e-9 && Math.abs(product.height - opening.height) <= MAX_RESIZE_HEIGHT_M + 1e-9;
}

/** Frame-inclusive listing size within the editor's resize tolerance of the opening (never a licence to resize it). */
export function openingFits(product: { width: number; height: number }, opening: { width: number; height: number }): boolean {
  if (![product.width, product.height, opening.width, opening.height].every(positiveFinite)) return false;
  return productFitsOpening(product, opening);
}
