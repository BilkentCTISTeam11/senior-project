/** Derived product families (port of m9_match/families.py `dedupe_family_candidates`): the best row of a family stays, the others are hidden. */
export function dedupeFamilyCandidates<T extends { productId: string; familyId: string | null }>(rows: readonly T[]): { kept: T[]; hidden: number } {
  const kept: T[] = [];
  const seen = new Set<string>();
  let hidden = 0;
  for (const r of rows) {
    if (r.familyId && seen.has(r.familyId)) { hidden++; continue; }
    if (r.familyId) seen.add(r.familyId);
    kept.push(r);
  }
  return { kept, hidden };
}
