import type { ClosedFootprint } from '@keyif/scene-engine';
import { SizeCappedCache } from './buildings.cache';

// P3-8a Rev 3 R3-1: the outline code lives in the engine (`homeFootprint.ts`); re-exported so every API import and the spec stay as they were.
export {
  capRings,
  closeFootprint,
  FOOTPRINT_CLOSE,
  FOOTPRINT_MAX_VERTICES,
  FOOTPRINT_TOLERANCE,
  homeFramePolygons,
  unionOutlines,
} from '@keyif/scene-engine';
export type { ClosedFootprint, FootprintSpaceRow } from '@keyif/scene-engine';

/** Per-process cache size; the key carries `home.updatedAt`, so without a cap it would grow with every edit. */
export const FOOTPRINT_CACHE_MAX = 2000;

/**
 * A per-process, size-capped (oldest first out) cache of closed outlines keyed by `(homeId, home.updatedAt, homeLevelId)`.
 * Production runs one API container; with more, each keeps its own, which stays correct because the key carries the version.
 * `lockRoomHome` bumps `home.updatedAt` for every floor-polygon change, so a room edit is a new key. R3-3: the value may carry
 * more than the outline (the level's heights, which every writer of an elevation or a ceiling height also keys by `home.updatedAt`).
 */
export class FootprintCache<V extends ClosedFootprint = ClosedFootprint> extends SizeCappedCache<V> {
  constructor(max = FOOTPRINT_CACHE_MAX) {
    super(max);
  }

  static key(homeId: string, homeUpdatedAt: Date, homeLevelId: string): string {
    return `${homeId}|${homeUpdatedAt.getTime()}|${homeLevelId}`;
  }
}
