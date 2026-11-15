import type { CapturedObject, PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { effectiveAnchor } from '@keyif/scene-schema';
import {
  capturedYawToGlbFront,
  clampFootprintClear,
  createLevelIndex,
  FLOOR_PLACEMENT,
  geometricSize,
  productDimsOf,
  productKind,
  resolveFloorPlacement,
  structureCorners,
  type LevelIndex,
} from '@keyif/scene-engine';
import { buildPlacedItem } from '../buildPlacedItem';
import type { EditorProduct } from '../editor.api';

/** The `resolveFloorPlacement` refusals (LV-8h): the item is not placed, never moved or lifted (P1c spec 3.2). */
export type MatchBlockReason = 'BLOCKED_STRADDLE' | 'BLOCKED_WALL' | 'BLOCKED_COLUMN' | 'LEVEL_MISMATCH';

/** Metres a scan's noise may be slid onto the level it was seen on (spec 3.2). */
export const MATCH_SLIDE_BUDGET = 0.05;
/** A resolved level further than this from the observed base height is refused (an object seen on the floor is not put on a podium). */
export const MATCH_LEVEL_TOLERANCE = 0.1;

/** The level the scan saw the object on: the room floor or the raised level within `HINT_BAND` of the observed base height (nearest wins). */
export function observedLevel(index: LevelIndex, observedBaseY: number): { levelId: string | null } | undefined {
  let best: { levelId: string | null; gap: number } | undefined;
  const consider = (levelId: string | null, elevation: number) => {
    const gap = Math.abs(elevation - observedBaseY);
    if (gap <= FLOOR_PLACEMENT.HINT_BAND && (!best || gap < best.gap)) best = { levelId, gap };
  };
  consider(null, 0);
  for (const level of index.levels) consider(level.id, level.elevation);
  return best ? { levelId: (best as { levelId: string | null }).levelId } : undefined;
}

export type MatchedItemResult =
  | { ok: true; item: Omit<PlacedItem, 'id'> }
  | { ok: false; reason: MatchBlockReason };

/**
 * M9-4 P1c (spec 3.2): the placed item for a scanned object that a matcher proposal replaces. Pure.
 *
 * A FLOOR item takes its centre and its `y` from `resolveFloorPlacement` (LV-8h), never from `floorElevationAt`: `observedBaseY` = the scan's
 * box bottom (V6); `previous` = the level that observation names (without it a crossing edge could only answer BLOCKED_STRADDLE and the
 * observation would be a mere tie-break); a slide of at most `MATCH_SLIDE_BUDGET` (scan noise); no attraction, no `from`. Blocked results
 * are refused, and in a room with levels a result more than `MATCH_LEVEL_TOLERANCE` from the observation is `LEVEL_MISMATCH`. A flat room
 * goes through the same call (it answers `FLAT`, y 0). WALL and CEILING items follow the
 * replace flow (`buildPlacedItem`: wall snap, structures, lowest ceiling). The origin is always `'MATCH'`.
 * `at` overrides the centre (a merged curtain run is placed at the run's centre, `entry.place`). `rotationY` replaces the scan's yaw (the resolved front
 * yaw of M9-7a; it feeds the clamp, the level resolution and the item).
 *
 * M9-7b S1a-3: `level` is the worker's `entry.level` for a DETECTOR box: the normaliser saves y = 0 for every floor box, so `object.position.y` is not an
 * observation. When given (and the box is an uncorrected DETECTOR box), the level it names is the observed one at BOTH comparison sites: `observedBaseY` and
 * `previous` of `resolveFloorPlacement`, and the `LEVEL_MISMATCH` test against `level.y`. The order is: the yaw is resolved on the raw box (the caller), the
 * footprint is clamped with that turned footprint, then the level is resolved for the footprint that will really stand there; a footprint that crosses the
 * level's edge (a product larger than the box, or placed direct where the box was read sideways) is slid by at most 5 cm or refused, never lifted or buried.
 */
export function buildMatchedItem(
  room: RoomDocument,
  scene: SceneDocument,
  product: EditorProduct,
  object: CapturedObject,
  options: { at?: { x: number; z: number }; index?: LevelIndex; rotationY?: number; level?: { levelId: string | null; y: number } } = {},
): MatchedItemResult {
  const anchor = effectiveAnchor(object);
  // M9-7a: `options.rotationY` is the resolved front yaw (`resolveMatchYaw`); without it the item takes the scan's yaw as before (a merged curtain run).
  const rotationY = options.rotationY ?? capturedYawToGlbFront(object.rotationY);
  const x = options.at?.x ?? object.position.x;
  const z = options.at?.z ?? object.position.z;
  if (anchor !== 'FLOOR') {
    // `depth`: the scanned box's own depth (a wall box touches its wall with its back face, so the wall is chosen from there). Not for an `at` point (a bound curtain
    // run's centre): it is already the box centre the worker computed from the opening and the leader's depth, and the leader's raw yaw (a detector's may be a
    // quarter turn off) would move the back point sideways.
    const built = buildPlacedItem(room, scene, { ...product, anchorType: anchor }, { position: { x, y: object.position.y, z }, rotationY, ...(options.at ? {} : { depth: object.depth }) });
    return { ok: true, item: { ...built, origin: 'MATCH' } };
  }
  const size = geometricSize(product);
  const rug = productKind(productDimsOf(product), 'FLOOR') === 'rug';
  const obstacles = rug ? [] : (room.structures ?? []).map((s) => structureCorners(s));
  const clamped = clampFootprintClear({ cx: x, cz: z, width: size.width, depth: size.depth, rotationY }, room.floorPolygon, { obstacles });
  const index = options.index ?? createLevelIndex(room);
  // M9-7b: the level the worker named for an uncorrected detector box replaces the box's saved y = 0 (an observation it never was) at both sites below.
  const named = options.level !== undefined && object.source === 'DETECTOR' && !object.userCorrected ? options.level : undefined;
  const observedY = named ? named.y : object.position.y;
  const previous = named ? { levelId: named.levelId } : observedLevel(index, object.position.y);
  const placed = resolveFloorPlacement({
    room,
    footprint: { cx: clamped.cx, cz: clamped.cz, width: size.width, depth: size.depth, rotationY },
    observedBaseY: observedY,
    ...(previous ? { previous } : {}),
    slideBudget: MATCH_SLIDE_BUDGET,
    attract: false,
    index,
    ...(rug ? { ignoreStructures: true } : {}),
  });
  if (placed.reason === 'BLOCKED_STRADDLE' || placed.reason === 'BLOCKED_WALL' || placed.reason === 'BLOCKED_COLUMN') return { ok: false, reason: placed.reason };
  if (index.levels.length > 0 && Math.abs(placed.y - observedY) > MATCH_LEVEL_TOLERANCE) return { ok: false, reason: 'LEVEL_MISMATCH' };
  return {
    ok: true,
    item: {
      productId: product.id,
      variantId: null,
      assetVersion: product.asset?.version ?? 1,
      position: { x: placed.position[0], y: placed.y, z: placed.position[1] },
      rotationY,
      anchor: 'FLOOR',
      origin: 'MATCH',
    },
  };
}
