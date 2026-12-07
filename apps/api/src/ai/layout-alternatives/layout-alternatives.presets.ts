/**
 * S4.5 Phase B (dev only): the server-side allowlists of constraint presets and preference-profile fixtures. A client names a preset or a
 * profile by id; it can never send constraints, poses, digests, reports or a profile. Constraints are authored here, by the server
 * (`source: 'server'`), bound to the design revision and the current layout.
 */
import { DESIGN_STANDARDS, itemDims, poseHashOf, profileHash, validateDesignPreferenceProfile, type CandidateConstraints, type DesignPreferenceProfile, type ProductDims } from '@keyif/scene-engine';
import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';

export const LAYOUT_PRESET_IDS = ['free', 'protect-seating', 'scope-living'] as const;
export type LayoutPresetId = (typeof LAYOUT_PRESET_IDS)[number];
export const LAYOUT_PROFILE_IDS = ['fixture-symmetric', 'fixture-asymmetric'] as const;
export type LayoutProfileId = (typeof LAYOUT_PROFILE_IDS)[number];

const SEATING = /^(kanepe|koltuk|berjer|sandalye|sofa|armchair|chair|puf|bench|tabure)/;
const LIVING = /^(kanepe|koltuk|berjer|sandalye|sofa|armchair|chair|puf|sehpa|yan-sehpa|coffee|tv-unitesi|televizyon|lambader|hali|rug|lamp)/;

export interface PresetInput {
  readonly baseVersion: number;
  readonly scene: SceneDocument;
  readonly products: ReadonlyMap<string, ProductDims>;
}
export interface PresetOutput { readonly constraints: CandidateConstraints; readonly movable: readonly string[] }

/** Free-standing floor items the optimizer may move (it skips run, slot, host, composition and child items by itself). */
const isFreeFloor = (i: PlacedItem): boolean => i.anchor === 'FLOOR' && !i.parentItemId && !i.runId && !i.slot && !i.host && !i.compositionId;
const slugOf = (i: PlacedItem, products: ReadonlyMap<string, ProductDims>): string => itemDims(i, products)?.categorySlug ?? '';

function build(input: PresetInput, scopeOf: (i: PlacedItem, slug: string) => boolean): PresetOutput {
  const { scene, products } = input;
  const hosts = new Set(scene.items.filter(isFreeFloor).filter((i) => scopeOf(i, slugOf(i, products))).map((i) => i.id));
  // a child resting on a movable host travels with it (verified as carried), so it is neither protected nor scoped on its own
  const travelling = new Set(scene.items.filter((i) => (i.parentItemId && hosts.has(i.parentItemId)) || (i.slot && hosts.has(i.slot.hostItemId))).map((i) => i.id));
  const movable = [...hosts].sort();
  const protectedObjectIds = scene.items.map((i) => i.id).filter((id) => !hosts.has(id) && !travelling.has(id)).sort();
  // `requiredRoutes` is deliberately ABSENT for every preset: the verifier then applies the default A1 rule (every door must reach every seat and
  // bed at the required width). None of these presets narrows or widens that rule; a preset that needs specific routes must set it explicitly.
  const constraints: CandidateConstraints = {
    source: 'server', baseRevision: String(input.baseVersion), baselineFingerprint: poseHashOf(scene), protectedObjectIds, protectedRegions: [],
    movementScopeIds: movable, mandatory: movable.map((itemId) => ({ id: `present:${itemId}`, kind: 'present' as const, itemId })),
    requiredCirculationWidthM: DESIGN_STANDARDS.circulation.walkwayM.hard,
  };
  return { constraints, movable };
}

type Preset = (input: PresetInput) => PresetOutput;
/** id -> `(design scene, catalogue) -> constraints`. */
export const LAYOUT_PRESETS: Readonly<Record<LayoutPresetId, Preset>> = Object.freeze({
  /** Every free floor item may move. */
  free: (input) => build(input, () => true),
  /** Everything but the seating may move; seating stays exactly where it is. */
  'protect-seating': (input) => build(input, (_i, slug) => !SEATING.test(slug)),
  /** Only the living-room group (seating, coffee and side tables, media unit, lamps, rugs) may move; the rest stays. */
  'scope-living': (input) => build(input, (_i, slug) => LIVING.test(slug)),
});

/** A named keep also protects every host that would otherwise carry it. */
export function chatLayoutConstraints(input: PresetInput, protectedIds: readonly string[]): PresetOutput {
  const items = new Map(input.scene.items.map((item) => [item.id, item]));
  const locked = new Set(protectedIds);
  for (const id of locked) {
    const item = items.get(id);
    if (item?.slot?.hostItemId) locked.add(item.slot.hostItemId);
    if (item?.parentItemId) locked.add(item.parentItemId);
  }
  return build(input, (item) => !locked.has(item.id));
}

export const isLayoutPresetId = (v: unknown): v is LayoutPresetId => typeof v === 'string' && (LAYOUT_PRESET_IDS as readonly string[]).includes(v);
export const isLayoutProfileId = (v: unknown): v is LayoutProfileId => typeof v === 'string' && (LAYOUT_PROFILE_IDS as readonly string[]).includes(v);

const AT = '2026-01-01T00:00:00Z';
const RAW_PROFILES: Readonly<Record<LayoutProfileId, (ownerId: string) => unknown>> = {
  'fixture-symmetric': (ownerId) => ({ version: 'preference-profile-v1', ownerId, revision: 1,
    balance: { provenance: 'explicit', value: 'symmetric', source: 'server-fixture', at: AT }, openness: { provenance: 'accepted_suggestion', value: 0.6, source: 'server-fixture', at: AT },
    rhythm: { provenance: 'unspecified' } }),
  'fixture-asymmetric': (ownerId) => ({ version: 'preference-profile-v1', ownerId, revision: 1,
    balance: { provenance: 'explicit', value: 'asymmetric', source: 'server-fixture', at: AT }, openness: { provenance: 'accepted_suggestion', value: 0.8, source: 'server-fixture', at: AT },
    rhythm: { provenance: 'unspecified' } }),
};

/** A validated fixture profile owned by `ownerId` (always validated through `validateDesignPreferenceProfile`; throws when the fixture itself is invalid). */
export function layoutProfile(id: LayoutProfileId, ownerId: string): { profile: DesignPreferenceProfile; ref: { id: string; revision: number; hash: string } } {
  const checked = validateDesignPreferenceProfile(JSON.parse(JSON.stringify(RAW_PROFILES[id](ownerId))));
  if (!checked.ok) throw new Error(`invalid server fixture profile ${id}`);
  return { profile: checked.profile, ref: { id, revision: checked.profile.revision, hash: profileHash(checked.profile) } };
}
