/**
 * Design preference profile v1: what a person likes, never what is protected or required.
 *
 * Protected furniture and regions, movement scope, mandatory items and required circulation belong to the trusted constraint
 * contract (`../alternatives/constraints.ts`). A profile can never widen or relax them.
 *
 * Every value carries its provenance. Precedence is explicit > accepted_suggestion > inferred. `unspecified` is a real state and
 * never becomes a value: nothing is inferred from missing information. An `inferred` entry must name its evidence in `source`.
 *
 * FUTURE SERVER-SIDE REQUIREMENTS (not implemented here, this module persists nothing):
 *  - ownership: the server binds a profile to the authenticated owner; a client-sent `ownerId` is ignored and overwritten.
 *  - revision: the server increments `revision` on every accepted write and rejects a write whose revision is not current
 *    (optimistic concurrency), so a stale client cannot overwrite a newer choice.
 *  - validation: the server re-runs `validateDesignPreferenceProfile` on every write and on every read that feeds ranking, and
 *    rejects `inferred` writes over `explicit` or `accepted_suggestion` values. `at` timestamps are server-assigned.
 *  - deletion/export: a profile is personal data and needs the platform's usual export and deletion paths.
 */
import { hashOf } from '../graph/hash';

export const PREFERENCE_PROFILE_VERSION = 'preference-profile-v1' as const;
export type Provenance = 'explicit' | 'accepted_suggestion' | 'inferred' | 'unspecified';
const RANK: Record<Provenance, number> = { explicit: 3, accepted_suggestion: 2, inferred: 1, unspecified: 0 };

export interface Sourced<T> {
  readonly provenance: Provenance;
  /** Absent exactly when the provenance is `unspecified`. */
  readonly value?: T;
  /** Where the value came from: a message id, a suggestion id or, for `inferred`, the evidence. Required unless unspecified. */
  readonly source?: string;
  /** ISO-8601 instant of the choice. */
  readonly at?: string;
}

export type ActivityId = 'seating' | 'dining' | 'work' | 'sleeping' | 'reading' | 'tv' | 'conversation' | 'storage';
export const ACTIVITY_IDS: readonly ActivityId[] = Object.freeze(['seating', 'dining', 'work', 'sleeping', 'reading', 'tv', 'conversation', 'storage']);
export type PreferenceBalanceIntent = 'symmetric' | 'asymmetric' | 'unconstrained';
export type WeightPreference = 'centred' | 'offset' | 'unconstrained';
export type AlignmentPreference = 'strict' | 'relaxed' | 'unconstrained';
export type RhythmPreference = 'regular' | 'varied' | 'unconstrained';

/** Fields that can be overridden for one room or one functional group. */
export interface ScalarPreferences {
  readonly balance?: Sourced<PreferenceBalanceIntent>;
  readonly visualWeight?: Sourced<WeightPreference>;
  readonly alignment?: Sourced<AlignmentPreference>;
  readonly rhythm?: Sourced<RhythmPreference>;
  /** 0 = dense and furnished, 1 = open and airy. */
  readonly openness?: Sourced<number>;
  /** Tag sets. Usable only when catalogue tags exist for the items (see `usableTagPreferences`). */
  readonly styleTags?: Sourced<readonly string[]>;
  readonly materials?: Sourced<readonly string[]>;
  readonly colours?: Sourced<readonly string[]>;
}
export interface DesignPreferenceProfile extends ScalarPreferences {
  readonly version: typeof PREFERENCE_PROFILE_VERSION;
  readonly ownerId: string;
  /** Server-owned monotonically increasing revision of this owner's profile. */
  readonly revision: number;
  /** Weight 0..1 per activity. */
  readonly activityPriorities?: Readonly<Partial<Record<ActivityId, Sourced<number>>>>;
  /** Weight 0..1 per functional-zone id (hierarchy ids). */
  readonly zonePriorities?: Readonly<Record<string, Sourced<number>>>;
  readonly roomOverrides?: Readonly<Record<string, ScalarPreferences>>;
  readonly groupOverrides?: Readonly<Record<string, ScalarPreferences>>;
}

export type ProfileIssueCode = 'unknown_field' | 'bad_type' | 'out_of_range' | 'missing_source' | 'value_on_unspecified' | 'missing_value'
  | 'bad_timestamp' | 'bad_enum' | 'inferred_overrides_stronger' | 'bad_tags' | 'bad_version' | 'bad_revision' | 'bad_owner' | 'weaker_provenance' | 'unspecified_clears_value';
export interface ProfileIssue { readonly path: string; readonly code: ProfileIssueCode }
export type ProfileValidation = { readonly ok: true; readonly profile: DesignPreferenceProfile } | { readonly ok: false; readonly issues: readonly ProfileIssue[] };

const SCALAR_FIELDS = ['balance', 'visualWeight', 'alignment', 'rhythm', 'openness', 'styleTags', 'materials', 'colours'] as const;
const TOP_FIELDS = new Set<string>(['version', 'ownerId', 'revision', 'activityPriorities', 'zonePriorities', 'roomOverrides', 'groupOverrides', ...SCALAR_FIELDS]);
const ENUMS: Record<string, readonly string[]> = {
  balance: ['symmetric', 'asymmetric', 'unconstrained'], visualWeight: ['centred', 'offset', 'unconstrained'],
  alignment: ['strict', 'relaxed', 'unconstrained'], rhythm: ['regular', 'varied', 'unconstrained'],
};
const TAG_FIELDS = new Set<string>(['styleTags', 'materials', 'colours']);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const PROVENANCES = new Set<string>(['explicit', 'accepted_suggestion', 'inferred', 'unspecified']);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function checkSourced(path: string, field: string, raw: unknown, issues: ProfileIssue[]): void {
  if (!isRecord(raw)) { issues.push({ path, code: 'bad_type' }); return; }
  for (const key of Object.keys(raw)) if (!['provenance', 'value', 'source', 'at'].includes(key)) issues.push({ path: `${path}.${key}`, code: 'unknown_field' });
  const provenance = raw.provenance;
  if (typeof provenance !== 'string' || !PROVENANCES.has(provenance)) { issues.push({ path: `${path}.provenance`, code: 'bad_enum' }); return; }
  if (provenance === 'unspecified') {
    if (raw.value !== undefined) issues.push({ path: `${path}.value`, code: 'value_on_unspecified' });
    return;
  }
  if (raw.value === undefined) issues.push({ path: `${path}.value`, code: 'missing_value' });
  if (typeof raw.source !== 'string' || raw.source.trim() === '' || raw.source.length > 200) issues.push({ path: `${path}.source`, code: 'missing_source' });
  if (raw.at !== undefined && (typeof raw.at !== 'string' || !ISO.test(raw.at) || Number.isNaN(Date.parse(raw.at)))) issues.push({ path: `${path}.at`, code: 'bad_timestamp' });
  const value = raw.value;
  if (value === undefined) return;
  if (field === 'weight' || field === 'openness') {
    if (typeof value !== 'number' || !Number.isFinite(value)) issues.push({ path: `${path}.value`, code: 'bad_type' });
    else if (value < 0 || value > 1) issues.push({ path: `${path}.value`, code: 'out_of_range' });
  } else if (TAG_FIELDS.has(field)) {
    if (!Array.isArray(value) || value.length > 32 || value.some((t) => typeof t !== 'string' || t.trim() === '' || t.length > 40)) issues.push({ path: `${path}.value`, code: 'bad_tags' });
  } else if (!ENUMS[field]?.includes(value as string)) issues.push({ path: `${path}.value`, code: 'bad_enum' });
}

const join = (path: string, key: string) => (path ? `${path}.${key}` : key);
function checkScalars(path: string, raw: unknown, base: Record<string, unknown> | undefined, issues: ProfileIssue[]): void {
  if (!isRecord(raw)) { issues.push({ path, code: 'bad_type' }); return; }
  for (const key of Object.keys(raw)) {
    if (!(SCALAR_FIELDS as readonly string[]).includes(key)) { issues.push({ path: join(path, key), code: 'unknown_field' }); continue; }
    checkSourced(join(path, key), key, raw[key], issues);
    const mine = raw[key], theirs = base?.[key];
    if (base && isRecord(mine) && isRecord(theirs) && mine.provenance === 'inferred' && RANK[theirs.provenance as Provenance] >= RANK.accepted_suggestion) {
      issues.push({ path: join(path, key), code: 'inferred_overrides_stronger' });
    }
  }
}

/** Strict validation of an untrusted profile; on success returns a frozen deep COPY (never the caller's object). Rejects unknown fields, out-of-range weights and an inferred value over a stronger one. */
export function validateDesignPreferenceProfile(raw: unknown): ProfileValidation {
  const issues: ProfileIssue[] = [];
  if (!isRecord(raw)) return { ok: false, issues: [{ path: '', code: 'bad_type' }] };
  for (const key of Object.keys(raw)) if (!TOP_FIELDS.has(key)) issues.push({ path: key, code: 'unknown_field' });
  if (raw.version !== PREFERENCE_PROFILE_VERSION) issues.push({ path: 'version', code: 'bad_version' });
  if (typeof raw.ownerId !== 'string' || raw.ownerId.trim() === '' || raw.ownerId.length > 128) issues.push({ path: 'ownerId', code: 'bad_owner' });
  if (!Number.isInteger(raw.revision) || (raw.revision as number) < 0) issues.push({ path: 'revision', code: 'bad_revision' });
  checkScalars('', Object.fromEntries(Object.entries(raw).filter(([k]) => (SCALAR_FIELDS as readonly string[]).includes(k))), undefined, issues);
  const record = (name: string, each: (key: string, value: unknown) => void) => {
    const value = raw[name];
    if (value === undefined) return;
    if (!isRecord(value)) { issues.push({ path: name, code: 'bad_type' }); return; }
    for (const [k, v] of Object.entries(value)) each(k, v);
  };
  record('activityPriorities', (k, v) => {
    if (!(ACTIVITY_IDS as readonly string[]).includes(k)) issues.push({ path: `activityPriorities.${k}`, code: 'unknown_field' });
    else checkSourced(`activityPriorities.${k}`, 'weight', v, issues);
  });
  record('zonePriorities', (k, v) => checkSourced(`zonePriorities.${k}`, 'weight', v, issues));
  record('roomOverrides', (k, v) => checkScalars(`roomOverrides.${k}`, v, raw, issues));
  record('groupOverrides', (k, v) => checkScalars(`groupOverrides.${k}`, v, raw, issues));
  return issues.length ? { ok: false, issues } : { ok: true, profile: freezeProfile(JSON.parse(JSON.stringify(raw)) as DesignPreferenceProfile) };
}

function freezeProfile<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const v of Object.values(value)) freezeProfile(v); }
  return value;
}

/** Deterministic content hash (key order independent). Includes owner and revision. */
export function profileHash(profile: DesignPreferenceProfile): string { return hashOf(profile); }

/** The strongest usable candidate; `unspecified` and empty entries never win, and an empty list yields undefined. */
export function resolveSourced<T>(candidates: readonly (Sourced<T> | undefined)[]): (Sourced<T> & { readonly value: T }) | undefined {
  let best: (Sourced<T> & { readonly value: T }) | undefined;
  for (const c of candidates) {
    if (!c || c.provenance === 'unspecified' || c.value === undefined) continue;
    if (!best || RANK[c.provenance] > RANK[best.provenance]) best = c as Sourced<T> & { readonly value: T };
  }
  return best;
}

export type EffectivePreferences = { readonly [K in keyof ScalarPreferences]?: ScalarPreferences[K] extends Sourced<infer V> | undefined ? Sourced<V> & { readonly value: V; readonly scope: 'profile' | 'room' | 'group' } : never };
/**
 * Effective value per field for one room and group. A narrower scope wins over a wider one only when its provenance is at least as
 * strong; within a scope the strongest provenance wins. Unspecified fields are simply absent.
 */
export function effectivePreferences(profile: DesignPreferenceProfile, scope: { readonly roomId?: string; readonly groupId?: string } = {}): EffectivePreferences {
  const layers: [ScalarPreferences | undefined, 'profile' | 'room' | 'group'][] = [
    [profile, 'profile'], [scope.roomId ? profile.roomOverrides?.[scope.roomId] : undefined, 'room'], [scope.groupId ? profile.groupOverrides?.[scope.groupId] : undefined, 'group'],
  ];
  const out: Record<string, unknown> = {};
  for (const field of SCALAR_FIELDS) {
    let best: (Sourced<unknown> & { value: unknown; scope: string }) | undefined;
    for (const [layer, name] of layers) {
      const s = layer?.[field] as Sourced<unknown> | undefined;
      if (!s || s.provenance === 'unspecified' || s.value === undefined) continue;
      if (!best || RANK[s.provenance] >= RANK[best.provenance]) best = { ...s, value: s.value, scope: name };
    }
    if (best) out[field] = best;
  }
  return out as EffectivePreferences;
}

/** Tag preferences are usable only when the items actually have catalogue tags; otherwise they are withheld, never guessed. */
export function usableTagPreferences(effective: EffectivePreferences, catalogueTagsAvailable: boolean): Pick<EffectivePreferences, 'styleTags' | 'materials' | 'colours'> {
  if (!catalogueTagsAvailable) return {};
  const { styleTags, materials, colours } = effective;
  return { ...(styleTags ? { styleTags } : {}), ...(materials ? { materials } : {}), ...(colours ? { colours } : {}) };
}

export interface ProfilePatch extends ScalarPreferences {
  readonly activityPriorities?: Readonly<Partial<Record<ActivityId, Sourced<number>>>>;
  readonly zonePriorities?: Readonly<Record<string, Sourced<number>>>;
}
/**
 * Applies a change to a profile and returns the next revision (previous + 1) or the issues. A change may never lower the provenance
 * of an existing value (accepted_suggestion cannot replace explicit; inferred cannot replace either), `unspecified` never clears a
 * value, and unknown patch keys are rejected. Patchable: the scalar fields and, per key, activityPriorities and zonePriorities.
 * Room and group overrides, ownerId and version are NOT patchable here (replace the profile through the validator instead).
 */
export function updateProfile(profile: DesignPreferenceProfile, patch: ProfilePatch): ProfileValidation {
  const issues: ProfileIssue[] = [];
  const next: Record<string, unknown> = { ...profile, revision: profile.revision + 1 };
  const gate = (path: string, incoming: Sourced<unknown> | undefined, current: Sourced<unknown> | undefined): boolean => {
    if (!incoming || !isRecord(incoming)) { issues.push({ path, code: 'bad_type' }); return false; }
    const have = current?.provenance ?? 'unspecified';
    const inRank = RANK[incoming.provenance as Provenance];
    if (inRank === undefined) { issues.push({ path, code: 'bad_enum' }); return false; }
    if (incoming.provenance === 'unspecified' && have !== 'unspecified') { issues.push({ path, code: 'unspecified_clears_value' }); return false; }
    if (inRank < RANK[have]) { issues.push({ path, code: incoming.provenance === 'inferred' ? 'inferred_overrides_stronger' : 'weaker_provenance' }); return false; }
    return true;
  };
  for (const key of Object.keys(patch)) {
    if ((SCALAR_FIELDS as readonly string[]).includes(key)) {
      const incoming = (patch as Record<string, Sourced<unknown>>)[key];
      if (gate(key, incoming, profile[key as keyof ScalarPreferences] as Sourced<unknown> | undefined)) next[key] = incoming;
    } else if (key === 'activityPriorities' || key === 'zonePriorities') {
      const group = (patch as Record<string, Record<string, Sourced<unknown>>>)[key];
      const merged: Record<string, unknown> = { ...(profile[key] as Record<string, unknown> | undefined) };
      for (const [k, v] of Object.entries(group ?? {})) if (gate(`${key}.${k}`, v, merged[k] as Sourced<unknown> | undefined)) merged[k] = v;
      next[key] = merged;
    } else issues.push({ path: key, code: 'unknown_field' });
  }
  if (issues.length) return { ok: false, issues };
  return validateDesignPreferenceProfile(JSON.parse(JSON.stringify(next)));
}
