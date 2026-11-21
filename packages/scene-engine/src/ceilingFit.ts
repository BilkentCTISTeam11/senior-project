/**
 * Task 61 — how ceiling-hung and wall items fit under the ceiling when the room's ceiling changes.
 *
 * D1: for a hanging item (a chandelier or pendant: a CEILING item that is not a flush fixture) the
 * invariant is its **drop** = local ceiling − item top. `position.y` stays the stored truth; the drop
 * is derived from it. D4 (owner Q3): when the local ceiling over an item goes down, its drop is
 * shortened so its bottom stays at or above `min(HEADROOM_BOTTOM, old bottom)` — never lifted above
 * where it was, never above flush. Pure; shared by the editor's `setRoom`/`load`/`moveItem` and the
 * validator.
 */
import { type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { minCeilingOverFootprint, type CeilingMembersField } from './ceilingSurface';
import { footprintCorners, placedItemRotationY } from './geometry';
import { geometricSize, type ProductWithBounds } from './geometricSize';
import { effectiveProduct } from './itemDims';
import { isHeightAdjustable, type HeightSubject } from './mountRules';
import { ensureCounterClockwise } from './polygon';
import { floorElevationAt } from './raisedAreas';
import { runOwnedPredicate } from './runs/frame';

/** Metres: the lowest a hanging item's bottom may be dragged to above its local floor (owner Q2). */
export const HANG_MIN_BOTTOM = 1.0;
/** Metres: a hanging item whose bottom is lower than this over walkable floor gets `CEILING_ITEM_LOW` (owner Q2). */
export const HEADROOM_BOTTOM = 1.9;
/** Metres: the drop handle / field step. */
export const DROP_SNAP = 0.01;
/** Metres: a drop that rounds (to `DROP_SNAP`) to this or less snaps flush to the ceiling. */
export const FLUSH_SNAP = 0.03;

type CeilingRoom = Pick<RoomDocument, 'ceilingHeight' | 'ceilingAreas' | 'floorPolygon' | 'ceilingFrame'> &
  CeilingMembersField;
type FitItem = Pick<PlacedItem, 'position' | 'rotationY' | 'anchor'> & Partial<Pick<PlacedItem, 'wallIndex'>>;
type FitSize = { width: number; depth: number; height: number };
/** What the fit helpers read about a product: its bounds and the two height-rule facts. */
export type FitProduct = Omit<HeightSubject, 'anchor'> & ProductWithBounds;

/**
 * The lowest local ceiling over an item's footprint (CV2-07b D4/C7): the footprint minimum over every ceiling face
 * (LV-5e-m1b, `minCeilingOverFootprint`), so a dropped-ceiling edge, a slope kink or a thin step between the
 * corners counts. The validator's vertical check, the room-change impact and the server's room-save check all read it.
 */
export function localCeilingOver(room: CeilingRoom, item: FitItem, size: Pick<FitSize, 'width' | 'depth'>): number {
  const rotationY = placedItemRotationY(item, ensureCounterClockwise(room.floorPolygon));
  const { x, z } = item.position;
  return minCeilingOverFootprint(room, footprintCorners({ cx: x, cz: z, width: size.width, depth: size.depth, rotationY }));
}

/** D1: how far an item's top hangs below the lowest local ceiling over it (0 when flush or poking through). */
export function dropOf(room: CeilingRoom, item: FitItem, size: FitSize): number {
  return Math.max(0, localCeilingOver(room, item, size) - (item.position.y + size.height));
}

/** The `position.y` that gives an item `drop` below the lowest local ceiling over it (never below 0). */
export function itemYForDrop(room: CeilingRoom, item: FitItem, size: FitSize, drop: number): number {
  return Math.max(0, localCeilingOver(room, item, size) - size.height - Math.max(0, drop));
}

/**
 * Task 61-D: the drop range for the handle and the toolbar field: `[0, max]` with
 * `max = localCeiling − height − (localFloor + HANG_MIN_BOTTOM)`, clamped at 0 for a tall fixture in
 * a low room (N3).
 */
export function dropRange(
  room: CeilingRoom & Pick<RoomDocument, 'raisedAreas'>,
  item: FitItem,
  size: FitSize,
): { min: 0; max: number } {
  const floor = floorElevationAt(room, item.position.x, item.position.z);
  return { min: 0, max: Math.max(0, localCeilingOver(room, item, size) - size.height - (floor + HANG_MIN_BOTTOM)) };
}

/**
 * Task 61-D: a drop the user asked for, normalised: clamped to `dropRange`, rounded to `DROP_SNAP`
 * and snapped flush within `FLUSH_SNAP`. Returns the drop in metres.
 */
export function snapDrop(drop: number, max: number): number {
  if (!Number.isFinite(drop)) return 0;
  const clamped = Math.max(0, Math.min(max, drop));
  const rounded = Math.round(clamped / DROP_SNAP) * DROP_SNAP;
  // 61-G: snap on the rounded value the user sees, so a drag reading "3 cm" (3.0–3.4 cm) goes flush.
  if (rounded <= FLUSH_SNAP + 1e-9) return 0;
  // Rounding up past `max` would break the lowest-bottom rule; step back down instead.
  const snapped = rounded > max + 1e-9 ? Math.floor(max / DROP_SNAP) * DROP_SNAP : rounded;
  return Math.round(Math.max(0, snapped) * 1000) / 1000;
}

/** A chandelier or pendant: a CEILING item that hangs on a rod (not a spot, LED strip, panel or linear light). */
export function isHangingItem(item: Pick<PlacedItem, 'anchor'>, product: Omit<HeightSubject, 'anchor'>): boolean {
  return item.anchor === 'CEILING' && isHeightAdjustable({ ...product, anchor: 'CEILING' });
}

const sameRoomCeiling = (a: CeilingRoom, b: CeilingRoom) =>
  a === b ||
  JSON.stringify([a.ceilingHeight, a.ceilingAreas ?? [], a.ceilingFrame ?? null, a.floorPolygon, a.ceilingMembers ?? []]) ===
    JSON.stringify([b.ceilingHeight, b.ceilingAreas ?? [], b.ceilingFrame ?? null, b.floorPolygon, b.ceilingMembers ?? []]);

/**
 * D1/D4 (rev 2, B2): re-places every hanging item after a room edit so it keeps its drop under the new
 * local ceiling. Where the local ceiling went **down**, the drop is shortened (down to flush) so the
 * bottom stays at or above `min(HEADROOM_BOTTOM, old bottom)` over the local floor; it is never lifted
 * above its previous bottom. Where the local ceiling is unchanged (opening/structure edits, a room
 * refresh) nothing moves; where it went up the drop is kept and the item rises with it. An item taller
 * than its new headroom ends at y = 0 (validation reports it). Returns the same scene object when
 * nothing moves.
 */
export function keepHangingDrops(
  oldRoom: CeilingRoom & Pick<RoomDocument, 'raisedAreas'>,
  newRoom: CeilingRoom & Pick<RoomDocument, 'raisedAreas'>,
  scene: SceneDocument,
  products: Readonly<Record<string, FitProduct>>,
): SceneDocument {
  if (sameRoomCeiling(oldRoom, newRoom)) return scene;
  let changed = false;
  // Merge with CV3: run members and their slot guests move only with their run (`deriveRuns`), as in `pinFixedItems`.
  const runOwned = runOwnedPredicate(scene);
  const items = scene.items.map((item) => {
    if (runOwned(item)) return item;
    const product = effectiveProduct(item, products[item.productId]);
    if (!product || !isHangingItem(item, product)) return item;
    const size = geometricSize(product);
    const oldCeiling = localCeilingOver(oldRoom, item, size);
    const newCeiling = localCeilingOver(newRoom, item, size);
    if (Math.abs(newCeiling - oldCeiling) < 1e-9) return item;
    const drop = Math.max(0, oldCeiling - (item.position.y + size.height));
    const flushY = newCeiling - size.height;
    let y = flushY - drop;
    if (newCeiling < oldCeiling) {
      const oldBottom = item.position.y - floorElevationAt(oldRoom, item.position.x, item.position.z);
      const floor = floorElevationAt(newRoom, item.position.x, item.position.z);
      const lowest = floor + Math.min(HEADROOM_BOTTOM, oldBottom);
      if (y < lowest) y = Math.min(flushY, lowest);
    }
    y = Math.max(0, y);
    if (Math.abs(y - item.position.y) < 1e-9) return item;
    changed = true;
    return { ...item, position: { ...item.position, y } };
  });
  return changed ? { ...scene, items } : scene;
}

/**
 * S5 / owner Q4: the load-time fallback when the previous room is unknown (another design of the same
 * room was saved under a higher ceiling). Only a height-adjustable ceiling or wall item whose top pokes
 * through the lowest local ceiling over it moves, to `max(0, localCeiling − height)` (flush). Idempotent;
 * returns the same scene object when nothing moves.
 */
export function liftUnderCeiling(
  room: CeilingRoom,
  scene: SceneDocument,
  products: Readonly<Record<string, FitProduct>>,
): SceneDocument {
  let changed = false;
  // Merge with CV3: a run wall module is placed by its run (`deriveRuns` tops it under the local ceiling); one that still
  // pokes through is reported, never moved here.
  const runOwned = runOwnedPredicate(scene);
  const items = scene.items.map((item) => {
    if (item.anchor !== 'CEILING' && item.anchor !== 'WALL') return item;
    if (runOwned(item)) return item;
    const product = effectiveProduct(item, products[item.productId]);
    if (!product || !isHeightAdjustable({ ...product, anchor: item.anchor })) return item;
    const size = geometricSize(product);
    const ceiling = localCeilingOver(room, item, size);
    // Height-adjustable items are never recessed spots, so the slab recess is 0 here.
    if (item.position.y + size.height <= ceiling + 1e-6) return item;
    const y = Math.max(0, ceiling - size.height);
    if (Math.abs(y - item.position.y) < 1e-9) return item;
    changed = true;
    return { ...item, position: { ...item.position, y } };
  });
  return changed ? { ...scene, items } : scene;
}

/**
 * B1: whether an item is taller than the room allows **anywhere** — taller than the room's full ceiling
 * height above the lowest floor (dropped areas and the ceiling frame only ever lower the ceiling, raised
 * areas only raise the floor). Such an item cannot be fixed by moving it.
 */
export function tallerThanRoom(room: Pick<RoomDocument, 'ceilingHeight'>, height: number): boolean {
  return height > room.ceilingHeight + 1e-6;
}

/**
 * Task 61-H: the one vertical predicate (the validator's VERTICAL_BOUNDARY / TOO_TALL_FOR_ROOM test, the room form's
 * impact and the server's room-save check all use it). `localFloor` is the floor elevation under a FLOOR/SURFACE item
 * and 0 for wall and ceiling items; the ceiling is the lowest local ceiling over the footprint plus a recessed spot's
 * recess. `overflow` is how far the item's top is above that ceiling (negative when it fits).
 *
 * CV2-04g: `recess` is the already-resolved effective depth from `effectiveCeilingRecess(scene, item, dims)` (a 54-B spot's
 * per-item value, or a recessed ceiling guest's product depth); this function never reads `fixtures[].recess` itself, so the
 * validator, the room-change impact and the room-save check cannot disagree. It counts for CEILING items only.
 */
export function verticalFit(
  room: CeilingRoom & Pick<RoomDocument, 'raisedAreas'>,
  _scene: Pick<SceneDocument, 'lighting'>,
  item: FitItem,
  size: FitSize,
  recess: number,
): { belowFloor: boolean; overflow: number } {
  const localFloor =
    item.anchor === 'FLOOR' || item.anchor === 'SURFACE' ? floorElevationAt(room, item.position.x, item.position.z) : 0;
  return {
    belowFloor: item.position.y < localFloor - 1e-6,
    overflow:
      Math.max(item.position.y, localFloor) +
      size.height -
      (localCeilingOver(room, item, size) + (item.anchor === 'CEILING' ? Math.max(0, recess) : 0)),
  };
}

/** Task 61-H: whether `verticalFit` says the item pokes through the ceiling (and is not below the floor). */
export const isAboveCeiling = (fit: { belowFloor: boolean; overflow: number }): boolean =>
  !fit.belowFloor && fit.overflow > 1e-6;
