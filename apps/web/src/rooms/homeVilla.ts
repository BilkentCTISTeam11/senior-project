/**
 * P3-7 S11a/S11d: the villa predicate (the owner's rule), a literal mirror of `isVilla` in `apps/api/src/homes/homes.villa.ts`. A villa is a home
 * with >= 2 levels, one STAIR / RAMP / LIFT connection between two different levels, that is NOT a unit of a building with 2 or more units. A
 * one-unit building (made for the exterior) stays a villa; `buildingUnit` absent (an older API) is treated as "no building".
 */
export interface VillaInput {
  levels: readonly { id: string }[];
  spaces: readonly { id: string; levelId: string }[];
  connections: readonly { kind: string; spaceAId: string; spaceBId: string | null }[];
  buildingUnit?: { buildingId: string; unitCount: number } | null;
}

export function isVillaHome(home: VillaInput): boolean {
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
