/**
 * P3-7 S11a (docs/tasks/mobile/P3-7-S11-villa-walk.md "S11a contract"): the building membership of a home on `GET /homes/:id`, so a
 * client can decide "villa" (the walk gate). Detail only, owner only, no capability: an old API omits the field = unknown.
 */

/** `null` = not a unit of any building of the caller; otherwise the building and its number of LIVE units (this home included). */
export interface BuildingUnitView {
  buildingId: string;
  unitCount: number;
}

/** The row read for it: the home's unit row (when the caller owns its building) and the building's live-unit count. */
export interface BuildingUnitRow {
  buildingId: string;
  liveUnitCount: number;
}

export function buildingUnitOf(row: BuildingUnitRow | null | undefined): BuildingUnitView | null {
  if (!row) return null;
  // The home itself is live (it is being read), so at least itself counts.
  return { buildingId: row.buildingId, unitCount: Math.max(1, row.liveUnitCount) };
}

/**
 * The villa predicate the web mirrors (pure; the owner's rule): >= 2 levels, one STAIR/RAMP/LIFT connection between two different
 * levels, and NOT a unit of a building with 2 or more units. `buildingUnit` undefined (old API) = unknown: the caller decides.
 */
export function isVilla(home: {
  levels: readonly { id: string }[];
  spaces: readonly { id: string; levelId: string }[];
  connections: readonly { kind: string; spaceAId: string; spaceBId: string | null }[];
  buildingUnit: BuildingUnitView | null;
}): boolean {
  if (home.levels.length < 2) return false;
  if (home.buildingUnit && home.buildingUnit.unitCount >= 2) return false;
  const levelOf = new Map(home.spaces.map((s) => [s.id, s.levelId]));
  return home.connections.some((c) => {
    if (c.kind !== 'STAIR' && c.kind !== 'RAMP' && c.kind !== 'LIFT') return false;
    const a = levelOf.get(c.spaceAId);
    const b = c.spaceBId ? levelOf.get(c.spaceBId) : undefined;
    return a !== undefined && b !== undefined && a !== b;
  });
}
