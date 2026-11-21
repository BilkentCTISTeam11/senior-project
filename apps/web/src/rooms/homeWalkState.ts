import { buildHomeWalk, homeWalkSpawn, type HomeWalk, type WalkSpawn } from '@keyif/scene-engine';
import { isVillaHome } from './homeVilla';
import type { HomeDetail } from './homes.api';
import { overviewVoids } from './overviewHome';

/** The walk data of a villa and the entry spawn: one entry per saved version of the home (the key `overviewRooms` uses). */
export interface HomeWalkAvailability {
  walk: HomeWalk;
  /** Where a walk with no room starts (never null here: no valid spawn = no availability). */
  spawn: WalkSpawn;
}

let cached: { home: HomeDetail; value: HomeWalkAvailability | null } | null = null;

/**
 * P3-7 S11d: whether the home can be walked (spec Rev 2 items 5 and 8): it is a villa (`isVillaHome`) AND the engine finds a valid spawn. The cheap
 * villa check runs first, so a flat or a one-level house never builds the walk. Kept per saved version of the home; a failure of the engine is
 * "not walkable", never an error in the view.
 */
export function homeWalkAvailability(home: HomeDetail): HomeWalkAvailability | null {
  const same = cached && cached.home.id === home.id && cached.home.updatedAt === home.updatedAt && cached.home.spaces === home.spaces && cached.home.levels === home.levels
    && cached.home.connections === home.connections && cached.home.buildingUnit === home.buildingUnit;
  if (cached && same) return cached.value;
  let value: HomeWalkAvailability | null = null;
  if (isVillaHome(home)) {
    try {
      const walk = buildHomeWalk(home, { voids: overviewVoids(home) });
      const spawn = homeWalkSpawn(walk);
      if (spawn) value = { walk, spawn };
    } catch (error) {
      if (typeof console !== 'undefined') console.warn('[homeWalk] the home cannot be walked', error);
    }
  }
  cached = { home, value };
  return value;
}
