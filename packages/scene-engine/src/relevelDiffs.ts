/**
 * LV-8h §16 condition 2: the relevel writers (`settleFloorItems`, `relevelForRoom`, the editor's load pass) keep today's rule
 * (`floorElevationAt` at the item's centre) and never write the footprint rule onto a saved item. This pure helper only
 * REPORTS where the two rules disagree, so that a validator or a note can surface it; nothing here writes and no UI is wired.
 *
 * The rules agree for every item that fits a level; they differ for a straddler whose centre is on a higher level than the
 * lowest level it touches (the writers lift it to the centre's level, the footprint rule would keep the lowest).
 */
import type { PlacedItem, RoomDocument } from '@keyif/scene-schema';
import { floorElevationAt } from './raisedAreas';
import { levelOfFootprint, createLevelIndex } from './floorPlacement';
import { itemDims } from './itemDims';
import { footprintOf, type ProductDims } from './validation';
import { runOwnedPredicate } from './runs/frame';

export interface RelevelDiff {
  itemId: string;
  /** The level the relevel writers stand the item on (`floorElevationAt` at its centre). */
  writerY: number;
  /** The level `levelOfFootprint` gives (the fitted level, else the lowest touched). */
  footprintY: number;
  footprintLevelId: string | null;
}

export function relevelDiffs(
  room: Pick<RoomDocument, 'floorPolygon' | 'raisedAreas'>,
  items: readonly PlacedItem[],
  dims: ReadonlyMap<string, ProductDims>,
  options?: { runOwned?: (item: PlacedItem) => boolean },
): RelevelDiff[] {
  if (room.raisedAreas.length === 0) return [];
  const index = createLevelIndex(room);
  const runOwned = options?.runOwned ?? runOwnedPredicate({ items: items as PlacedItem[] });
  const out: RelevelDiff[] = [];
  for (const item of items) {
    if (item.anchor !== 'FLOOR' || runOwned(item)) continue;
    const d = itemDims(item, dims);
    if (!d) continue;
    const writerY = floorElevationAt(room, item.position.x, item.position.z);
    const level = levelOfFootprint(room, footprintOf(item, d, room.floorPolygon), undefined, index);
    if (Math.abs(level.y - writerY) < 1e-9) continue;
    out.push({ itemId: item.id, writerY, footprintY: level.y, footprintLevelId: level.levelId });
  }
  return out;
}
