import type { ClosedFootprint } from '@keyif/scene-engine';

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
 * Production runs one API container; with more, each keeps its own, which stays correct because the key carries the
 * version. `lockRoomHome` bumps `home.updatedAt` for every floor-polygon change, so a room edit is a new key.
 */
export class FootprintCache {
  private readonly map = new Map<string, ClosedFootprint>();
  hits = 0;
  misses = 0;

  constructor(private readonly max = FOOTPRINT_CACHE_MAX) {}

  static key(homeId: string, homeUpdatedAt: Date, homeLevelId: string): string {
    return `${homeId}|${homeUpdatedAt.getTime()}|${homeLevelId}`;
  }

  get size(): number {
    return this.map.size;
  }

  get(key: string): ClosedFootprint | undefined {
    const hit = this.map.get(key);
    if (hit === undefined) {
      this.misses++;
      return undefined;
    }
    this.hits++;
    this.map.delete(key); // refresh: the most recently used goes last
    this.map.set(key, hit);
    return hit;
  }

  set(key: string, value: ClosedFootprint): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }

  /** Cached value, or computed once with `compute` and stored. */
  async getOrCompute(key: string, compute: () => Promise<ClosedFootprint>): Promise<ClosedFootprint> {
    const hit = this.get(key);
    if (hit) return hit;
    const value = await compute();
    this.set(key, value);
    return value;
  }
}
