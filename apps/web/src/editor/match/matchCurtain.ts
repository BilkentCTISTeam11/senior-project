import type { CurtainRail, PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import {
  curtainOnRail,
  geometricSize,
  isCurtain,
  openingTakesCurtainRail,
  railForOpening,
  railHeight,
  railOverOpening,
  railsOverlap,
  wallsOf,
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
  room: RoomDocument,
  scene: SceneDocument,
  item: PlacedItem,
  product: EditorProduct,
  newId: () => string,
): SceneDocument | undefined {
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
