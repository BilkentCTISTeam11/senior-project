import type { PlacedItem } from '@keyif/scene-schema';

/** A targeted move names a handful of items; more than this is a rearrange of the room. */
export const MOVE_ITEM_IDS_MAX = 8;

/**
 * AI-29 targeted move: the ids of the items a rearrange may move when the user named specific existing items ("move the armchair next
 * to the other armchair"): the named items plus everything resting on them (a lamp on a moved table travels with it). Every other
 * item is fixed. Pure; ids that are not in the scene are ignored (the service refuses them before the pipeline runs).
 */
export function targetedMoveIds(items: readonly Pick<PlacedItem, 'id' | 'parentItemId'>[], ids: readonly string[] | undefined): Set<string> | null {
  if (!ids?.length) return null;
  const moved = new Set(items.filter((i) => ids.includes(i.id)).map((i) => i.id));
  for (let grew = true; grew;) {
    grew = false;
    for (const i of items) if (i.parentItemId && moved.has(i.parentItemId) && !moved.has(i.id)) { moved.add(i.id); grew = true; }
  }
  return moved;
}

/** Server-made line appended to the A5 brief of a targeted move so the relations stay on the named items (aliases are request-local). */
export function targetedBriefNote(brief: string, movedAliases: readonly string[]): string {
  return `${brief}\n[Targeted move: only ${movedAliases.join(', ')} may move; every other item stays exactly where it is and is only a reference. Place ${movedAliases.join(', ')} as the request says, relative to those fixed items.]`;
}
