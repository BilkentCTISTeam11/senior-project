// S4.4 round 2 MAPPINGS, written and frozen BEFORE any result exists. They translate the benchmark's own representations (oracle.testkit.ts, corpus.ts)
// to the product types written by WB. Nothing here reads results, and nothing here is tuned afterwards (the freeze test pins this file and its outputs).
// Only the public types of layout/preferences and layout/alternatives are used.
import type { PoolSeedSpec, ConstraintFixture } from '../benchmark-v2/corpus';
import type { OProfile, Source, EligibilityCheck } from '../benchmark-v2/oracle.testkit';
import { PREFERENCE_PROFILE_VERSION, validateDesignPreferenceProfile, type ActivityId, type DesignPreferenceProfile, type Provenance, type Sourced } from '../../preferences';
import type { CandidateConstraints, CheckId } from '../../alternatives';
import { poseHashOf } from '../../graph/select';

// ---- (a) OProfile -> DesignPreferenceProfile ----------------------------------------------------------------------------------------
// Axis rules (fixed numbers, authored now):
//   orientation tv           -> activityPriorities.tv 1.0, conversation 0.2     | conversation -> conversation 1.0, tv 0.2
//   circulation open/compact -> openness 0.9 / 0.2
//   purpose work             -> activityPriorities.work 1.0                      | guest -> seating 0.9, conversation 0.7
//   symmetry                 -> balance symmetric | asymmetric  (asymmetric = intentional)
//   style                    -> styleTags, materials as given. `style.tags=false` means catalogue tags are unavailable: that is NOT a
//                               profile field; it is passed as `catalogueTagsAvailable` to usableTagPreferences.
//   source explicit -> provenance explicit; inferred -> inferred. Two axes writing the same activity: higher provenance wins, then higher value.
//   `overridden` (inferred values that lost to explicit ones on the same axis) are DROPPED: a profile holds one entry per field, and precedence
//   explicit > inferred is what the expectation encodes.  unspecified -> a profile with no preference fields.
export const PROFILE_OWNER = 'owner-s44-benchmark';
const AT = '2026-01-01T00:00:00Z';
const RANKS: Record<Provenance, number> = { explicit: 3, accepted_suggestion: 2, inferred: 1, unspecified: 0 };
const prov = (s: Source): 'explicit' | 'inferred' => s;
const sourced = <T>(profileId: string, axis: string, s: Source, value: T): Sourced<T> => ({ provenance: prov(s), value, source: `oracle-profile:${profileId}:${axis}`, at: AT });

export interface MappedProfile { readonly profile: DesignPreferenceProfile; readonly catalogueTagsAvailable: boolean }
export function mapProfile(p: OProfile): MappedProfile {
  const activities: Partial<Record<ActivityId, Sourced<number>>> = {};
  const put = (id: ActivityId, axis: string, s: Source, value: number): void => {
    const next = sourced(p.id, axis, s, value), cur = activities[id];
    if (!cur || RANKS[next.provenance] > RANKS[cur.provenance] || (RANKS[next.provenance] === RANKS[cur.provenance] && value > cur.value!)) activities[id] = next;
  };
  const raw: Record<string, unknown> = { version: PREFERENCE_PROFILE_VERSION, ownerId: PROFILE_OWNER, revision: 1 };
  if (p.orientation) { const { value, source } = p.orientation; if (value === 'tv') { put('tv', 'orientation', source, 1); put('conversation', 'orientation', source, 0.2); } else { put('conversation', 'orientation', source, 1); put('tv', 'orientation', source, 0.2); } }
  if (p.circulation) raw.openness = sourced(p.id, 'circulation', p.circulation.source, p.circulation.value === 'open' ? 0.9 : 0.2);
  if (p.purpose) { const { value, source } = p.purpose; if (value === 'work') put('work', 'purpose', source, 1); else { put('seating', 'purpose', source, 0.9); put('conversation', 'purpose', source, 0.7); } }
  if (p.symmetry) raw.balance = sourced(p.id, 'symmetry', p.symmetry.source, p.symmetry.value);
  if (p.style) {
    if (p.style.styleTags.length) raw.styleTags = sourced(p.id, 'style', p.style.source, [...p.style.styleTags]);
    if (p.style.materials.length) raw.materials = sourced(p.id, 'style', p.style.source, [...p.style.materials]);
  }
  if (Object.keys(activities).length) raw.activityPriorities = activities;
  const checked = validateDesignPreferenceProfile(JSON.parse(JSON.stringify(raw)));
  if (!checked.ok) throw new Error(`mapped profile ${p.id} invalid: ${checked.issues.map((i) => `${i.path}:${i.code}`).join(',')}`);
  return { profile: checked.profile, catalogueTagsAvailable: p.style?.tags ?? false };
}

// ---- (b) constraint fixture -> CandidateConstraints ---------------------------------------------------------------------------------
// source 'server' (the harness is the trusted authority); baseRevision = fixture base revision id; baselineFingerprint = poseHashOf(seed scene);
// protectedRegions get ids `<fixtureId>:region:<n>`; every mandatory id becomes a 'present' requirement (the oracle checks presence only);
// the oracle's `carried` pairs have NO counterpart in CandidateConstraints (WB derives carrying from scene host/slot links) and are not mapped.
// Verify mode: 'absolute' for every fixture (the default for presenting a candidate to a person).
export const VERIFY_MODE = 'absolute' as const;
export function mapConstraints(seed: PoolSeedSpec, fx: ConstraintFixture): CandidateConstraints {
  return {
    source: 'server', baseRevision: fx.baseRevisionId, baselineFingerprint: poseHashOf(seed.scene),
    protectedObjectIds: [...fx.protectedObjectIds], protectedRegions: fx.protectedRegions.map((polygon, i) => ({ id: `${fx.id}:region:${i}`, polygon: polygon.map(([x, z]): [number, number] => [x, z]) })),
    movementScopeIds: [...fx.movementScopeIds], mandatory: fx.mandatoryIds.map((itemId) => ({ id: `${fx.id}:present:${itemId}`, kind: 'present' as const, itemId })),
    requiredCirculationWidthM: fx.requiredCirculationWidth,
  };
}

// ---- (c) author-marked focals -> visual-v2 focal declaration: PLACEHOLDER until WB forwards the shape ---------------------------------
export interface FocalDeclarationPlaceholder { readonly id: string; readonly kind: string; readonly primary: boolean; readonly point?: readonly [number, number]; readonly itemId?: string }
export function mapFocals(focals: readonly FocalDeclarationPlaceholder[]): readonly FocalDeclarationPlaceholder[] { return focals.map((f) => ({ ...f })); }

// ---- (d) the oracle's 10 eligibility checks -> WB's 14 CHECK_IDS --------------------------------------------------------------------
// One-to-many where WB splits a check; WB-only checks (constraints, sceneEnvelope, dims) have no oracle label and are reported separately.
export const CHECK_MAP: Readonly<Record<EligibilityCheck, readonly CheckId[]>> = Object.freeze({
  inventory: ['inventory'], scope: ['scope'], protectedPoses: ['protectedPoses'], carried: ['carried'], protectedRegions: ['protectedRegions'],
  physicalSafety: ['physicalSafety', 'openingAccess'], mandatory: ['mandatory'], functionalFloor: ['functionalFloors'], circulation: ['circulation'], identity: ['identity'],
});
export const WB_ONLY_CHECKS: readonly CheckId[] = Object.freeze(['constraints', 'sceneEnvelope', 'dims']);
