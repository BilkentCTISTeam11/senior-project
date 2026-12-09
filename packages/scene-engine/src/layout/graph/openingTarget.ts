import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { doorSwingPolygon, footprintCorners, openingFrameFootprint, placedItemRotationY, polygonDistance, polygonsOverlapArea } from '../../geometry';
import { itemDims } from '../../itemDims';
import { wallsOf, type WallSegment } from '../../polygon';
import { footprintOf, type ProductDims } from '../../validation';
import { DESIGN_STANDARDS } from '../designStandards';
import { BESIDE_DEFAULT_GAP_M } from '../relations';
import type { ObjectiveContext } from './types';

/**
 * FIX-01 Part 7: a wall OPENING (door / window of `room.openings`, never an interior structure opening) as the reference of a destination
 * clause. The geometry, the side convention and the two hard rules live here, once, for the verdict (`measureDestination`) and the candidate
 * generators alike:
 *  - WINDOW rule: a FLOOR item whose top reaches the sill is never "near" / "beside" a window by standing in front of the glass; it stands
 *    beside the span. An item below the sill may stand in front.
 *  - DOOR rule: no solid FLOOR item inside the swing arc or the walkway strip in front of the door (the validator only warns about the strip).
 * Side convention: `left` / `right` as seen from INSIDE the room facing the opening (the viewer's right is (n_z, -n_x) for the wall's inward
 * normal n, the same hand as `directionVector`'s view frame).
 */
export interface OpeningGeo {
  id: string; type: 'DOOR' | 'WINDOW' | 'OPENING'; wall: WallSegment; offset: number; width: number; sill: number; height: number;
  /** The opening frame on the wall (centre of the opening span at the wall line). */
  centre: Vec2; frame: Vec2[];
  /** +1 when `right` (seen from inside) points toward increasing along-wall distance, else -1. */
  rightSign: 1 | -1;
  /** Floor areas a solid item must not occupy (a door's swing arc and walkway strip); empty for a window. */
  keepOut: Vec2[][];
}
/** Footprint overlap along the wall (m) above which an item counts as standing in front of the span. */
/**
 * Owner decision (FIX-01 Part 7 review): a FLOOR item counts as reaching a window sill (so it may not stand in front of the glass) only when its top is
 * more than this above the sill; a 0.92 m armchair under a 0.9 m sill may stand in front. Kept here, not in DESIGN_STANDARDS, so the pinned design-knowledge
 * hashes do not move. Metres.
 */
export const SILL_REACH_TOLERANCE_M = 0.05;
export const FRONT_OVERLAP_M = 0.02;
const WALKWAY_M = 0.6;

export function openingGeo(room: ObjectiveContext['room'], openingId: string): OpeningGeo | undefined {
  const opening = room.openings.find((o) => o.id === openingId);
  const wall = opening && wallsOf(room.floorPolygon)[opening.wallIndex];
  if (!opening || !wall) return undefined;
  const frame = openingFrameFootprint(wall, opening, 0.06).corners;
  const along = opening.offset + opening.width / 2;
  const n = wall.inwardNormal, rightVector: Vec2 = [n[1], -n[0]];
  const keepOut: Vec2[][] = [];
  if (opening.type === 'DOOR') {
    keepOut.push(openingFrameFootprint(wall, opening, WALKWAY_M).corners);
    const arc = doorSwingPolygon(room.floorPolygon, opening);
    if (arc) keepOut.push(arc);
  }
  return {
    id: opening.id, type: opening.type, wall, offset: opening.offset, width: opening.width, sill: opening.sillHeight, height: opening.height,
    centre: [wall.start[0] + wall.dir[0] * along, wall.start[1] + wall.dir[1] * along], frame,
    rightSign: wall.dir[0] * rightVector[0] + wall.dir[1] * rightVector[1] >= 0 ? 1 : -1, keepOut,
  };
}

/** The item's footprint corners at its current pose. */
export function cornersOf(ctx: ObjectiveContext, item: PlacedItem, dims: ProductDims): Vec2[] {
  return footprintCorners(footprintOf(item, dims, ctx.room.floorPolygon));
}
/** Along-wall interval (m from the wall start) the corners project onto. */
export function alongRangeOf(corners: readonly Vec2[], geo: OpeningGeo): [number, number] {
  const values = corners.map((c) => (c[0] - geo.wall.start[0]) * geo.wall.dir[0] + (c[1] - geo.wall.start[1]) * geo.wall.dir[1]);
  return [Math.min(...values), Math.max(...values)];
}
/** Metres of the footprint's along-wall extent that lie over the opening span. */
export const spanOverlap = (corners: readonly Vec2[], geo: OpeningGeo): number => {
  const [lo, hi] = alongRangeOf(corners, geo);
  return Math.max(0, Math.min(hi, geo.offset + geo.width) - Math.max(lo, geo.offset));
};
/** A FLOOR item whose top reaches the window sill cannot stand in front of that window. */
export const reachesSill = (item: PlacedItem, dims: ProductDims, geo: OpeningGeo): boolean =>
  geo.type === 'WINDOW' && item.anchor === 'FLOOR' && item.position.y + dims.height > geo.sill + SILL_REACH_TOLERANCE_M;
/** The window rule for one pose: a window the item reaches must not have the item standing in front of its span. */
export const inFrontOfWindow = (item: PlacedItem, dims: ProductDims, corners: readonly Vec2[], geo: OpeningGeo): boolean =>
  reachesSill(item, dims, geo) && spanOverlap(corners, geo) > FRONT_OVERLAP_M;
/** True when a solid FLOOR item's footprint intrudes on a door's swing arc or walkway strip. */
export const blocksDoor = (item: PlacedItem, corners: readonly Vec2[], geo: OpeningGeo): boolean =>
  geo.type === 'DOOR' && item.anchor === 'FLOOR' && geo.keepOut.some((area) => polygonsOverlapArea(corners as Vec2[], area) > 1e-4);
/** Footprint-to-frame separation (m). */
export const openingGap = (corners: readonly Vec2[], geo: OpeningGeo): number => polygonDistance(corners as Vec2[], geo.frame);

/**
 * "Near / beside this opening" for one pose: within `nextToMaxGapM` of the frame, not blocking a door, and (a window that the item reaches)
 * not in front of the span. `side` narrows it to one side of the opening (as seen from inside).
 */
export function nearOpening(ctx: ObjectiveContext, item: PlacedItem, geo: OpeningGeo, side?: 'left' | 'right'): boolean | undefined {
  const dims = itemDims(item, ctx.products);
  if (!dims) return undefined;
  const corners = cornersOf(ctx, item, dims);
  if (openingGap(corners, geo) > DESIGN_STANDARDS.targeted.nextToMaxGapM + 1e-7) return false;
  if (blocksDoor(item, corners, geo)) return false;
  if (inFrontOfWindow(item, dims, corners, geo)) return false;
  if (side) {
    const [lo, hi] = alongRangeOf(corners, geo);
    const wantsHigh = (side === 'right') === (geo.rightSign === 1);
    if (wantsHigh ? lo < geo.offset + geo.width - FRONT_OVERLAP_M : hi > geo.offset + FRONT_OVERLAP_M) return false;
  }
  return true;
}

/**
 * Wall-flush poses beside the opening span, on each requested side: the item's back against the wall, `gapM` clear of the span edge, plus
 * the turn that makes it face into the room. The generators offer these; the executor still validates the whole scene.
 */
export function openingSidePoses(ctx: ObjectiveContext, item: PlacedItem, geo: OpeningGeo, sides: readonly ('left' | 'right')[], gaps: readonly number[] = [BESIDE_DEFAULT_GAP_M, 0.3, 0.05, 0.45, 0.1, 0.2, 0.4, 0.5]): { offset: Vec2; rotation: number }[] {
  const dims = itemDims(item, ctx.products);
  if (!dims) return [];
  const out: { offset: Vec2; rotation: number }[] = [];
  const reach = dims.depth / 2 + 0.02;
  const rotation = Math.atan2(geo.wall.inwardNormal[0], geo.wall.inwardNormal[1]) - placedItemRotationY(item, ctx.room.floorPolygon);
  const wrapped = Math.atan2(Math.sin(rotation), Math.cos(rotation));
  for (const side of sides) {
    const high = (side === 'right') === (geo.rightSign === 1);
    for (const gap of gaps) {
      const edge = high ? geo.offset + geo.width + gap + dims.width / 2 : geo.offset - gap - dims.width / 2;
      if (edge - dims.width / 2 < -1e-6 || edge + dims.width / 2 > geo.wall.length + 1e-6) continue;
      const x = geo.wall.start[0] + geo.wall.dir[0] * edge + geo.wall.inwardNormal[0] * reach, z = geo.wall.start[1] + geo.wall.dir[1] * edge + geo.wall.inwardNormal[1] * reach;
      out.push({ offset: [x - item.position.x, z - item.position.z], rotation: wrapped });
    }
  }
  return out;
}

/** Footprint-to-frame separation of one item to one wall opening of the room (the gap a notCloser / notFarther prohibition measures); undefined when unknown. */
export function itemOpeningGap(
  room: ObjectiveContext['room'], products: ObjectiveContext['products'], item: PlacedItem, openingId: string,
): number | undefined {
  const geo = openingGeo(room, openingId), dims = itemDims(item, products);
  return geo && dims ? openingGap(footprintCorners(footprintOf(item, dims, room.floorPolygon)), geo) : undefined;
}
