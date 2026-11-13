import { wallsOf } from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument } from '@keyif/scene-schema';
import { resolveDescriptor, type ResolveContext, type ResolveFailure, type TargetSelector } from '../propose/target-resolver';
import { distanceToWall } from './wall-finish';

/**
 * Chat removal ("klimayı kaldır"). The model only names the items (a category slug plus a selector, like the targeted move, and
 * optionally a wall number, or itemIds it read from get_my_design); THIS code decides which items are meant, checks every id against
 * the design and lists what rests on them. Nothing is changed here: the editor's own delete does the removal after the user's click.
 */
export const REMOVE_ITEMS_MAX = 8;
export interface RemoveTarget { category: string; selector: TargetSelector; wallNumber?: number }
export type RemoveFailure =
  | ResolveFailure
  | { error: 'ITEM_NOT_FOUND'; unknown: string[] }
  | { error: 'ITEM_IN_MODULAR_GROUP'; itemIds: string[] };
export type RemoveResolution = { ok: true; itemIds: string[] } | ({ ok: false } & RemoveFailure);

/** The wall (0-based) an item belongs to: the one a wall item hangs on, else the nearest wall to a floor item. */
function wallIndexOf(room: RoomDocument, item: PlacedItem): number | null {
  if (item.anchor === 'WALL' && item.wallIndex !== undefined) return item.wallIndex;
  const walls = wallsOf([...room.floorPolygon]);
  const ranked = walls.map((wall) => ({ index: wall.index, d: distanceToWall({ x: item.position.x, z: item.position.z }, wall) })).sort((a, b) => a.d - b.d || a.index - b.index);
  return ranked[0]?.index ?? null;
}

/** Everything that rests on or is built into one of `roots` (`parentItemId` and `slot.hostItemId`, transitively): the editor's own delete removes these too. */
export function restingOn(items: readonly PlacedItem[], roots: readonly string[]): PlacedItem[] {
  const gone = new Set(roots);
  const children: PlacedItem[] = [];
  for (let grew = true; grew;) {
    grew = false;
    for (const item of items) {
      if (gone.has(item.id)) continue;
      const host = item.slot?.hostItemId ?? item.parentItemId;
      if (host !== undefined && gone.has(host)) { gone.add(item.id); children.push(item); grew = true; }
    }
  }
  return children;
}

export function resolveRemoval(ctx: ResolveContext, input: { itemIds?: readonly string[]; targets?: readonly RemoveTarget[] }): RemoveResolution {
  const known = new Map(ctx.items.map((item) => [item.id, item]));
  const unknown = (input.itemIds ?? []).filter((id) => !known.has(id));
  if (unknown.length) return { ok: false, error: 'ITEM_NOT_FOUND', unknown };
  const ids: string[] = [...(input.itemIds ?? [])];
  for (const target of input.targets ?? []) {
    const wall = target.wallNumber;
    const found = resolveDescriptor(ctx, target, new Set(), wall === undefined ? undefined : (item) => wallIndexOf(ctx.room, item) === wall - 1);
    if (!found.ok) return found;
    for (const id of found.itemIds) if (!ids.includes(id)) ids.push(id);
  }
  // An item that rests on another selected item goes with it anyway: keep only the roots.
  const nested = new Set(ids.flatMap((id) => restingOn(ctx.items, [id]).map((item) => item.id)));
  const roots = [...new Set(ids)].filter((id) => !nested.has(id));
  if (roots.length > REMOVE_ITEMS_MAX) return { ok: false, error: 'TOO_MANY_TARGETS' };
  // A member of a modular sofa group leaves through the editor's own "Modülü çıkar" / "Kanepeyi sil" dialog, never silently from chat.
  const grouped = roots.filter((id) => known.get(id)?.compositionId !== undefined);
  if (grouped.length) return { ok: false, error: 'ITEM_IN_MODULAR_GROUP', itemIds: grouped };
  return { ok: true, itemIds: roots };
}
