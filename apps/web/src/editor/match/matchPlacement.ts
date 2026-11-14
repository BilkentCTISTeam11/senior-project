import type { CapturedObject, PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { effectiveAnchor } from '@keyif/scene-schema';
import {
  capturedYawToGlbFront,
  clampFootprintClear,
  createLevelIndex,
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
export type MatchBlockReason = 'BLOCKED_STRADDLE' | 'BLOCKED_WALL' | 'BLOCKED_COLUMN';

export type MatchedItemResult =
  | { ok: true; item: Omit<PlacedItem, 'id'> }
  | { ok: false; reason: MatchBlockReason };

/**
 * M9-4 P1c (spec 3.2): the placed item for a scanned object that a matcher proposal replaces. Pure.
 *
 * A FLOOR item takes its centre and its `y` from `resolveFloorPlacement` with `observedBaseY` = the scan's box bottom (V6), no
 * attraction, no slide, no `from`/`previous`: a straddle or a blocked footprint is refused, the item is not placed. A flat room goes
 * through the same call (it answers `FLAT`, y 0), so this never reads `floorElevationAt` itself. WALL and CEILING items follow the
 * replace flow (`buildPlacedItem`: wall snap, structures, lowest ceiling). The origin is always `'MATCH'`.
 * `at` overrides the centre (a merged curtain run is placed at the run's centre, `entry.place`).
 */
export function buildMatchedItem(
  room: RoomDocument,
  scene: SceneDocument,
  product: EditorProduct,
  object: CapturedObject,
  options: { at?: { x: number; z: number }; index?: LevelIndex } = {},
): MatchedItemResult {
  const anchor = effectiveAnchor(object);
  const rotationY = capturedYawToGlbFront(object.rotationY);
  const x = options.at?.x ?? object.position.x;
  const z = options.at?.z ?? object.position.z;
  if (anchor !== 'FLOOR') {
    const built = buildPlacedItem(room, scene, { ...product, anchorType: anchor }, { position: { x, y: object.position.y, z }, rotationY });
    return { ok: true, item: { ...built, origin: 'MATCH' } };
  }
  const size = geometricSize(product);
  const rug = productKind(productDimsOf(product), 'FLOOR') === 'rug';
  const obstacles = rug ? [] : (room.structures ?? []).map((s) => structureCorners(s));
  const clamped = clampFootprintClear({ cx: x, cz: z, width: size.width, depth: size.depth, rotationY }, room.floorPolygon, { obstacles });
  const placed = resolveFloorPlacement({
    room,
    footprint: { cx: clamped.cx, cz: clamped.cz, width: size.width, depth: size.depth, rotationY },
    observedBaseY: object.position.y,
    index: options.index ?? createLevelIndex(room),
    ...(rug ? { ignoreStructures: true } : {}),
  });
  if (placed.reason === 'BLOCKED_STRADDLE' || placed.reason === 'BLOCKED_WALL' || placed.reason === 'BLOCKED_COLUMN') return { ok: false, reason: placed.reason };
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
