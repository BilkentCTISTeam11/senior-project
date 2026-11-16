import type { CurtainRail, PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import {
  addDesignWallOpening,
  curtainOnRail,
  geometricSize,
  isCurtain,
  openingTakesCurtainRail,
  railForOpening,
  railHeight,
  railOverOpening,
  railsOverlap,
  effectiveRoom,
  wallsOf,
  withDesignedOpenings,
} from '@keyif/scene-engine';
import type { EditorProduct } from '../editor.api';

/**
 * M9-7 review H2 (i): a matched curtain hangs on a rail, and the editor's validator refuses a curtain wherever no rail hangs (`CURTAIN_NOT_ON_RAIL`, rule 57-D, unchanged). A curtain
 * the matcher bound to a window or an outer-wall door therefore gets that opening's rail in the SAME commit as the item: the rail the window card's "perde rayı ekle" would make
 * (`railForOpening`, one per opening), or the one already there, and the curtain hangs on it exactly as `hangCurtains` hangs it. A rail made here carries `createdByItemId`, so
 * `withoutItems` removes it with the item (a swap, a revert, the delete key) unless another item hangs on it; a rail that was already there is never touched.
 *
 * Returns the scene with the rail (if one had to be made) and the item hung, or undefined when the item is no curtain, or no opening that can carry a rail lies under it (then nothing
 * changes and the validator decides, as before).
 */
export function hangMatchedCurtain(
  rawRoom: RoomDocument,
  scene: SceneDocument,
  item: PlacedItem,
  product: EditorProduct,
  newId: () => string,
): SceneDocument | undefined {
  // The openings under the curtain are the scanned ones AND the ones this design added (`dz:`): a curtain hangs on a designed window that already exists.
  const room = withDesignedOpenings(rawRoom, effectiveRoom(rawRoom, scene));
  if (item.anchor !== 'WALL' || item.wallIndex === undefined || !isCurtain({ anchor: item.anchor, categorySlug: product.categorySlug })) return undefined;
  const wall = wallsOf(room.floorPolygon)[item.wallIndex];
  if (!wall) return undefined;
  const size = geometricSize(product);
  const along = (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1];
  const from = along - size.width / 2;
  const to = along + size.width / 2;
  // The opening under the curtain that can carry a rail: the larger overlap wins, a window before a door.
  const under = room.openings
    .filter((o) => o.wallIndex === item.wallIndex && openingTakesCurtainRail(o))
    .map((o) => ({ o, overlap: Math.min(to, o.offset + o.width) - Math.max(from, o.offset) }))
    .filter(({ overlap }) => overlap > 0.05)
    .sort((a, b) => b.overlap - a.overlap || (a.o.type === 'WINDOW' ? -1 : 1) - (b.o.type === 'WINDOW' ? -1 : 1) || (a.o.id < b.o.id ? -1 : 1))[0]?.o;
  if (!under) return undefined;
  let rails: CurtainRail[] = [...(scene.curtainRails ?? [])];
  let rail = railOverOpening(rails, under, room.openings);
  if (!rail) {
    const made = railForOpening(under, wall, room, newId(), 'WALL', rails);
    // The same refusals as the window card's "add rail": never over another rail, and a door's rail must still be over the door.
    if (rails.some((r) => railsOverlap(r, made))) return undefined;
    if (under.type === 'DOOR' && !railOverOpening([made], under, room.openings)) return undefined;
    rail = { ...made, createdByItemId: item.id };
    rails = [...rails, rail];
  }
  const hung = curtainOnRail(rail, wall, along, size.height, railHeight(rail, room), size.width);
  return {
    ...scene,
    curtainRails: rails,
    items: scene.items.map((i) => (i.id === item.id ? { ...i, position: { x: hung.x, y: hung.y, z: hung.z } } : i)),
  };
}

/** The answer of the S1c curtain question that adds an opening to THIS design (owner decision 2026-11-16): a window or a balcony door (a glazed door). */
export type CurtainOpeningKind = 'window' | 'balcony-door';

export type CurtainOpeningResult = { ok: true; scene: SceneDocument } | { ok: false; code: string };

/**
 * LV-8f-4 + M9 (the curtain question answered "Evet"): adds a window (or a glazed balcony door) of the curtain span's width to THIS design only, then hangs the curtain on the
 * rail over it, all as one pure scene change the caller commits once. `room` is the RAW room (never an effective one); `scene` already holds `item`. The opening carries
 * `createdByItemId: item.id`, so `withoutItems` (a swap, a revert, the delete key) takes it away with the item unless a user rail still lies over it.
 *
 * Refused (`ok: false`, nothing written, no window without its curtain): the opening cannot be added (the layer's code, e.g. `WALL_SHARED`, `WALL_IDS_MISSING`), or
 * the curtain cannot hang on the opening that was made (`RAIL_REFUSED`).
 */
export function hangMatchedCurtainOnNewOpening(
  room: RoomDocument,
  scene: SceneDocument,
  item: PlacedItem,
  product: EditorProduct,
  newId: () => string,
  opening: { kind: CurtainOpeningKind; width: number; sharedWallIds?: ReadonlySet<string> },
): CurtainOpeningResult {
  if (item.anchor !== 'WALL' || item.wallIndex === undefined) return { ok: false, code: 'RAIL_REFUSED' };
  // An opening (scanned or designed) already under the curtain carries it: nothing is added.
  const existing = hangMatchedCurtain(room, scene, item, product, newId);
  if (existing) return { ok: true, scene: existing };
  const wall = wallsOf(room.floorPolygon)[item.wallIndex];
  if (!wall) return { ok: false, code: 'RAIL_REFUSED' };
  const along = (item.position.x - wall.start[0]) * wall.dir[0] + (item.position.z - wall.start[1]) * wall.dir[1];
  const added = addDesignWallOpening(
    room,
    scene,
    {
      wallIndex: item.wallIndex,
      along,
      width: opening.width,
      type: opening.kind === 'balcony-door' ? 'DOOR' : 'WINDOW',
      ...(opening.kind === 'balcony-door' ? { style: 'GLAZED' as const } : {}),
      createdByItemId: item.id,
    },
    opening.sharedWallIds ? { sharedWallIds: opening.sharedWallIds } : {},
  );
  if (!added.ok) return { ok: false, code: added.issue.code };
  const hung = hangMatchedCurtain(added.room, added.scene, item, product, newId);
  return hung ? { ok: true, scene: hung } : { ok: false, code: 'RAIL_REFUSED' };
}
