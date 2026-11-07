import type { RoomDocument } from '@keyif/scene-schema';
import { productFitsOpening } from '@keyif/scene-engine';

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
