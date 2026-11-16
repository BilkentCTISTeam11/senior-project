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

/**
 * M9-4 P1d-2: the owner's approved per-family thresholds as the matcher reads them (`room_match_threshold_configs.params`, status APPROVED). The API writes
 * this shape (propose, then approve with `autoApply`), the worker parses it with `parseApprovedThresholds`, so the two cannot drift. A row without
 * `autoApply: true` (an approval that was only a record) is never read as live thresholds.
 */
export interface ApprovedThresholds {
  version: 1;
  /** Capture-key family -> the smallest score at which a rank-1 candidate may be AUTO (photo basis only). */
  tAuto: Record<string, number>;
  /** `model@revision` the labels were scored with: a run of another embedder ignores the table. */
  embedder: string;
  basis: 'photo';
  autoApply: true;
  /** The owner's own test accounts the approval covers (the worker cannot read users): any other account never gets AUTO. */
  sourceUserIds: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The shared embedder key of a run's or a table's scoring space. */
export const embedderKey = (e: { model: string; revision: string }): string => `${e.model}@${e.revision}`;

/** Strict parse of a stored `params`; anything else is null (never partially trusted). */
export function parseApprovedThresholds(raw: unknown): ApprovedThresholds | null {
  if (!isObj(raw) || raw.version !== 1 || raw.basis !== 'photo' || raw.autoApply !== true) return null;
  if (typeof raw.embedder !== 'string' || !/^[\w.-]{1,64}@[\w.-]{1,128}$/.test(raw.embedder)) return null;
  if (!isObj(raw.tAuto) || !Array.isArray(raw.sourceUserIds)) return null;
  const sourceUserIds = raw.sourceUserIds;
  if (sourceUserIds.length < 1 || sourceUserIds.length > 20 || !sourceUserIds.every((u) => typeof u === 'string' && UUID.test(u))) return null;
  const tAuto: Record<string, number> = {};
  for (const [family, t] of Object.entries(raw.tAuto)) {
    if (!/^[a-z0-9_]{1,40}$/.test(family) || typeof t !== 'number' || !Number.isFinite(t) || t <= 0 || t > 1) return null;
    tAuto[family] = t;
  }
  if (!Object.keys(tAuto).length) return null;
  return { version: 1, tAuto, embedder: raw.embedder, basis: 'photo', autoApply: true, sourceUserIds: sourceUserIds as string[] };
}

/** What the matcher reads at run start: the table to apply (or null) and why not, for the log line. */
export type ThresholdResolution =
  | { kind: 'use'; configId: string; thresholds: ApprovedThresholds }
  | { kind: 'none'; reason: 'no-approved-row' | 'other-version' | 'other-embedder' | 'not-live' | 'invalid' };

/**
 * Picks the live table for one matcher version and embedder from the APPROVED rows (newest decision first). A row of another version or embedder, one
 * that was only a record (no `autoApply`), or an invalid one is skipped; the reason of the best skipped row is returned so the caller can log it.
 */
export function resolveThresholds(rows: readonly { id: string; matcher_version: string; params: unknown }[], version: string, embedder: string): ThresholdResolution {
  let reason: Extract<ThresholdResolution, { kind: 'none' }>['reason'] = 'no-approved-row';
  for (const r of rows) {
    if (r.matcher_version !== version) { reason = 'other-version'; continue; }
    const parsed = parseApprovedThresholds(r.params);
    if (!parsed) { reason = isObj(r.params) && r.params.autoApply !== true ? 'not-live' : 'invalid'; continue; }
    if (parsed.embedder !== embedder) { reason = 'other-embedder'; continue; }
    return { kind: 'use', configId: r.id, thresholds: parsed };
  }
  return { kind: 'none', reason };
}

/** AUTO for one candidate of one entry: the shared population predicate plus the family's threshold and the account scope. */
export function isAutoByThreshold(
  t: ApprovedThresholds, userId: string, family: string, cand: Omit<AutoPopulationFields, 'matcherVersion' | 'rank'>, matcherVersion: string,
): boolean {
  if (!t.sourceUserIds.includes(userId)) return false;
  const limit = t.tAuto[family];
  return limit !== undefined && cand.score >= limit && isAutoPopulation({ ...cand, matcherVersion, rank: 1 }, matcherVersion);
}
