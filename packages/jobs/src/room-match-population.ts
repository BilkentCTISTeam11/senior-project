/**
 * M9-4 P1d: the one definition of "which labelled candidates may decide a per-family T_auto" and of a capture key's family. The API's
 * calibration page labels and derives with it; a later worker phase must test AUTO with the same function (the worker cannot drift
 * from the predicate the owner calibrated on). Pure, no I/O.
 */

/** The family of a capture key: its first dotted segment (`seating.chair` -> `seating`). */
export function familyOf(key: string): string {
  const head = key.split('.')[0]?.trim().toLowerCase();
  return head && /^[a-z0-9_]{1,40}$/.test(head) ? head : 'unknown';
}

export interface AutoPopulationFields {
  matcherVersion: string;
  rank: number;
  /** The entry's weight basis: 'photo' only when the group had a crop gallery. */
  basis: string;
  /** The candidate itself was scored with appearance (a product without a vector is scored on size/colour against another bar). */
  appearanceScored: boolean;
  fits: boolean;
  approximate: boolean;
  tier: string;
  /** No editor replace slug but a match slug (parent F16): CHOOSE at most, never AUTO. */
  matchOnly: boolean;
  score: number;
}

/** A candidate counts toward `T_auto` only if AUTO could place it: rank 1, photo basis with its own appearance score, fits at scale 1, not approximate, CHOOSE/AUTO tier, not match-only. */
export function isAutoPopulation(r: AutoPopulationFields, matcherVersion: string): boolean {
  return (
    r.matcherVersion === matcherVersion && r.rank === 1 && r.basis === 'photo' && r.appearanceScored && r.fits && !r.approximate &&
    (r.tier === 'CHOOSE' || r.tier === 'AUTO') && !r.matchOnly && Number.isFinite(r.score)
  );
}
