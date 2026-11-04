/**
 * CV3-03 §9.2 (03d) — the one wall resolver for WALL items. A member of a laid-out run hangs on its run frame's wall
 * (a room wall or an interior-wall face, which has no `wallIndex`); every other WALL item on `walls[wallIndex]` as
 * before. `itemWalls.guard.test.ts` keeps new direct reads of an item's wall index out of the code base.
 */
import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { ensureCounterClockwise, wallsOf, type WallSegment } from '../polygon';
import type { RunsLayout } from './types';

export function itemWallSegment(
  item: Pick<PlacedItem, 'id' | 'runId' | 'wallIndex'>,
  room: { floorPolygon: readonly Vec2[] },
  layout?: Pick<RunsLayout, 'runs' | 'memberOf'> | null,
  walls: readonly WallSegment[] = wallsOf(ensureCounterClockwise(room.floorPolygon)),
): WallSegment | null {
  if (item.runId !== undefined && layout?.memberOf.get(item.id) === item.runId) {
    const frame = layout.runs.get(item.runId)?.frame;
    if (frame) return frame.wall;
  }
  return item.wallIndex === undefined ? null : (walls[item.wallIndex] ?? null);
}
