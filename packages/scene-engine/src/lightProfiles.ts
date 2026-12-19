import { type FixtureLight, type LightOptic } from '@keyif/scene-schema';
import { SPOT_ASSET_BY_PRODUCT_ID } from './defaultSpotProduct';

/**
 * S7-02 (Işık-2): Canonical light profile catalogue and LightType → allowed profiles map.
 * Mirrors `apps/api/prisma/seed/ies/profiles.json` (24 Renoda-generated CC0-1.0 IES LM-63-2002 profiles)
 * so `@keyif/scene-engine`, `@keyif/api`, and `@keyif/web` agree by construction (pinned by `lightProfiles.test.ts`).
 */

export const LIGHT_PROFILE_TYPES = [
  'spot',
  'track-spot',
  'downlight',
  'led-panel',
  'linear',
  'ceiling-flush',
  'pendant',
  'chandelier',
  'wall-sconce',
  'floor-lamp',
  'table-lamp',
  'led-strip',
  'wall-washer',
] as const;

export type LightProfileType = (typeof LIGHT_PROFILE_TYPES)[number];

export interface BuiltInLightProfile {
  readonly id: string;
  readonly name: { readonly tr: string; readonly en: string };
  readonly file: string;
  readonly symmetric: boolean;
  readonly lumens: number;
  readonly cct: number;
}

export const BUILT_IN_LIGHT_PROFILES: readonly BuiltInLightProfile[] = Object.freeze([
  Object.freeze({ id: 'spot-10', name: Object.freeze({ tr: 'Dar spot 10°', en: 'Narrow spot 10°' }), file: 'spot-10.ies', symmetric: true, lumens: 400, cct: 3000 }),
  Object.freeze({ id: 'spot-15', name: Object.freeze({ tr: 'Dar spot 15°', en: 'Narrow spot 15°' }), file: 'spot-15.ies', symmetric: true, lumens: 450, cct: 3000 }),
  Object.freeze({ id: 'spot-24', name: Object.freeze({ tr: 'Spot 24°', en: 'Spot 24°' }), file: 'spot-24.ies', symmetric: true, lumens: 500, cct: 3000 }),
  Object.freeze({ id: 'spot-36', name: Object.freeze({ tr: 'Spot 36°', en: 'Spot 36°' }), file: 'spot-36.ies', symmetric: true, lumens: 550, cct: 3000 }),
  Object.freeze({ id: 'spot-45', name: Object.freeze({ tr: 'Geniş spot 45°', en: 'Wide spot 45°' }), file: 'spot-45.ies', symmetric: true, lumens: 600, cct: 3000 }),
  Object.freeze({ id: 'spot-60', name: Object.freeze({ tr: 'Geniş spot 60°', en: 'Wide spot 60°' }), file: 'spot-60.ies', symmetric: true, lumens: 650, cct: 3000 }),
  Object.freeze({ id: 'flood-90', name: Object.freeze({ tr: 'Taşkın 90°', en: 'Flood 90°' }), file: 'flood-90.ies', symmetric: true, lumens: 800, cct: 3000 }),
  Object.freeze({ id: 'flood-120', name: Object.freeze({ tr: 'Taşkın 120°', en: 'Flood 120°' }), file: 'flood-120.ies', symmetric: true, lumens: 900, cct: 3000 }),
  Object.freeze({ id: 'downlight-lambert', name: Object.freeze({ tr: 'Gömme downlight, yaygın', en: 'Downlight, diffuse' }), file: 'downlight-lambert.ies', symmetric: true, lumens: 900, cct: 3000 }),
  Object.freeze({ id: 'downlight-batwing', name: Object.freeze({ tr: 'Gömme downlight, yarasa kanadı', en: 'Downlight, batwing' }), file: 'downlight-batwing.ies', symmetric: true, lumens: 900, cct: 4000 }),
  Object.freeze({ id: 'downlight-darklight', name: Object.freeze({ tr: 'Gömme downlight, kamaşmasız', en: 'Downlight, low glare' }), file: 'downlight-darklight.ies', symmetric: true, lumens: 800, cct: 3000 }),
  Object.freeze({ id: 'panel-lambert', name: Object.freeze({ tr: 'LED panel', en: 'LED panel' }), file: 'panel-lambert.ies', symmetric: true, lumens: 3600, cct: 4000 }),
  Object.freeze({ id: 'linear-troffer', name: Object.freeze({ tr: 'Lineer armatür', en: 'Linear luminaire' }), file: 'linear-troffer.ies', symmetric: false, lumens: 3000, cct: 4000 }),
  Object.freeze({ id: 'wallwasher', name: Object.freeze({ tr: 'Duvar yıkayıcı', en: 'Wall washer' }), file: 'wallwasher.ies', symmetric: false, lumens: 1200, cct: 3000 }),
  Object.freeze({ id: 'cove-strip', name: Object.freeze({ tr: 'Gizli LED (kornis)', en: 'Cove LED strip' }), file: 'cove-strip.ies', symmetric: false, lumens: 800, cct: 2700 }),
  Object.freeze({ id: 'sconce-updown', name: Object.freeze({ tr: 'Aplik, aşağı-yukarı', en: 'Wall sconce, up/down' }), file: 'sconce-updown.ies', symmetric: true, lumens: 500, cct: 2700 }),
  Object.freeze({ id: 'sconce-up', name: Object.freeze({ tr: 'Aplik, yukarı', en: 'Wall sconce, uplight' }), file: 'sconce-up.ies', symmetric: true, lumens: 500, cct: 2700 }),
  Object.freeze({ id: 'pendant-down', name: Object.freeze({ tr: 'Sarkıt, aşağı', en: 'Pendant, downlight' }), file: 'pendant-down.ies', symmetric: true, lumens: 1200, cct: 2700 }),
  Object.freeze({ id: 'pendant-diffuse', name: Object.freeze({ tr: 'Sarkıt, yaygın (opal)', en: 'Pendant, diffuse (opal)' }), file: 'pendant-diffuse.ies', symmetric: true, lumens: 1200, cct: 2700 }),
  Object.freeze({ id: 'chandelier', name: Object.freeze({ tr: 'Avize', en: 'Chandelier' }), file: 'chandelier.ies', symmetric: true, lumens: 2400, cct: 2700 }),
  Object.freeze({ id: 'globe-omni', name: Object.freeze({ tr: 'Glob, her yöne', en: 'Globe, omnidirectional' }), file: 'globe-omni.ies', symmetric: true, lumens: 800, cct: 2700 }),
  Object.freeze({ id: 'lamp-shade', name: Object.freeze({ tr: 'Abajurlu lamba (masa/lambader)', en: 'Shaded lamp (table/floor)' }), file: 'lamp-shade.ies', symmetric: true, lumens: 800, cct: 2700 }),
  Object.freeze({ id: 'uplight-floor', name: Object.freeze({ tr: 'Yukarı aydınlatan lambader', en: 'Floor uplight' }), file: 'uplight-floor.ies', symmetric: true, lumens: 1500, cct: 2700 }),
  Object.freeze({ id: 'track-spot-24', name: Object.freeze({ tr: 'Ray spot 24°', en: 'Track spot 24°' }), file: 'track-spot-24.ies', symmetric: true, lumens: 900, cct: 3000 }),
]);

export const LIGHT_PROFILE_BY_ID: Readonly<Record<string, BuiltInLightProfile>> = Object.freeze(
  Object.fromEntries(BUILT_IN_LIGHT_PROFILES.map((p) => [p.id, p])),
);

export const LIGHT_TYPE_ALLOWED_PROFILES: Readonly<Record<LightProfileType, readonly string[]>> = Object.freeze({
  spot: Object.freeze(['spot-10', 'spot-15', 'spot-24', 'spot-36', 'spot-45', 'spot-60', 'downlight-darklight']),
  'track-spot': Object.freeze(['track-spot-24', 'spot-10', 'spot-15', 'spot-36', 'spot-60', 'flood-90', 'wallwasher']),
  downlight: Object.freeze(['downlight-lambert', 'downlight-batwing', 'downlight-darklight', 'spot-36', 'spot-60', 'wallwasher']),
  'led-panel': Object.freeze(['panel-lambert', 'downlight-batwing']),
  linear: Object.freeze(['linear-troffer', 'panel-lambert']),
  'ceiling-flush': Object.freeze(['pendant-diffuse', 'panel-lambert', 'globe-omni']),
  pendant: Object.freeze(['pendant-down', 'pendant-diffuse', 'globe-omni', 'flood-90']),
  chandelier: Object.freeze(['chandelier', 'pendant-diffuse', 'globe-omni']),
  'wall-sconce': Object.freeze(['sconce-updown', 'sconce-up', 'globe-omni', 'wallwasher']),
  'floor-lamp': Object.freeze(['lamp-shade', 'uplight-floor', 'flood-90']),
  'table-lamp': Object.freeze(['lamp-shade', 'globe-omni']),
  'led-strip': Object.freeze(['cove-strip', 'flood-120']),
  'wall-washer': Object.freeze(['wallwasher', 'linear-troffer']),
});

export type LightingFixtureType =
  | 'CHANDELIER'
  | 'PENDANT'
  | 'SPOT'
  | 'LED_STRIP'
  | 'FLOOR_LAMP'
  | 'TABLE_LAMP'
  | 'SCONCE'
  | 'PANEL'
  | 'LINEAR';

/** Valid LightProfileType subtypes for each Prisma FixtureType (first is the default when no category/recess cue applies). */
export const FIXTURE_TYPE_LIGHT_TYPES: Readonly<Record<LightingFixtureType, readonly LightProfileType[]>> = Object.freeze({
  SPOT: Object.freeze(['spot', 'track-spot', 'downlight', 'wall-washer'] as const),
  PENDANT: Object.freeze(['pendant', 'ceiling-flush'] as const),
  CHANDELIER: Object.freeze(['chandelier'] as const),
  PANEL: Object.freeze(['led-panel'] as const),
  LINEAR: Object.freeze(['linear'] as const),
  SCONCE: Object.freeze(['wall-sconce'] as const),
  FLOOR_LAMP: Object.freeze(['floor-lamp'] as const),
  TABLE_LAMP: Object.freeze(['table-lamp'] as const),
  LED_STRIP: Object.freeze(['led-strip'] as const),
});

const LIGHT_TYPE_SET: ReadonlySet<string> = new Set(LIGHT_PROFILE_TYPES);

export function isLightProfileType(value: string | null | undefined): value is LightProfileType {
  return typeof value === 'string' && LIGHT_TYPE_SET.has(value);
}

export function isLightTypeValidForFixture(fixtureType: string, lightType: string | null | undefined): lightType is LightProfileType {
  if (!isLightProfileType(lightType)) return false;
  if (!(fixtureType in FIXTURE_TYPE_LIGHT_TYPES)) return false;
  return FIXTURE_TYPE_LIGHT_TYPES[fixtureType as LightingFixtureType].includes(lightType);
}

export interface ProductLightSpecData {
  lightType?: string | null;
  profileId?: string | null;
  lumens?: number | null;
  cct?: number | null;
  customIesUrl?: string | null;
}

/**
 * Pure refinement from `(fixtureType, categorySlug, recessShape, productId, explicitLightType)` to `LightProfileType`.
 * Returns `null` for non-lighting products (`NONE` or unknown).
 */
export function resolveLightProfileType(input: {
  fixtureType: string;
  categorySlug?: string | null;
  recessShape?: string | null;
  productId?: string | null;
  explicitLightType?: string | null;
}): LightProfileType | null {
  if (!(input.fixtureType in FIXTURE_TYPE_LIGHT_TYPES)) return null;
  const ft = input.fixtureType as LightingFixtureType;
  if (isLightTypeValidForFixture(ft, input.explicitLightType)) return input.explicitLightType;

  if (ft === 'SPOT') {
    if (input.categorySlug === 'ray-spot') return 'track-spot';
    if (input.recessShape === 'CIRCLE') return 'downlight';
    const asset = input.productId && Object.hasOwn(SPOT_ASSET_BY_PRODUCT_ID, input.productId)
      ? SPOT_ASSET_BY_PRODUCT_ID[input.productId]
      : undefined;
    if (asset && (asset.startsWith('spot-rec-') || asset.startsWith('spot-recd-'))) return 'downlight';
    return 'spot';
  }
  if (ft === 'PENDANT') {
    if (input.categorySlug === 'plafonyer') return 'ceiling-flush';
    return 'pendant';
  }
  return FIXTURE_TYPE_LIGHT_TYPES[ft][0]!;
}

export function allowedLightProfileIds(lightType: LightProfileType | null): readonly string[] {
  return lightType ? LIGHT_TYPE_ALLOWED_PROFILES[lightType] : [];
}

/** Nominal full beam angle (deg) for built-in spot/downlight/flood/washer profiles. */
const SPOT_PROFILE_FALLBACK: Readonly<Record<string, { beamDeg: number; isWallWash: boolean }>> = Object.freeze({
  'spot-10': { beamDeg: 10, isWallWash: false },
  'spot-15': { beamDeg: 15, isWallWash: false },
  'spot-24': { beamDeg: 24, isWallWash: false },
  'track-spot-24': { beamDeg: 24, isWallWash: false },
  'spot-36': { beamDeg: 36, isWallWash: false },
  'spot-45': { beamDeg: 45, isWallWash: false },
  'spot-60': { beamDeg: 60, isWallWash: false },
  'flood-90': { beamDeg: 90, isWallWash: false },
  'flood-120': { beamDeg: 120, isWallWash: false },
  'downlight-lambert': { beamDeg: 100, isWallWash: false },
  'downlight-batwing': { beamDeg: 90, isWallWash: false },
  'downlight-darklight': { beamDeg: 60, isWallWash: false },
  wallwasher: { beamDeg: 60, isWallWash: true },
});

/**
 * Fallback spot beam angle & wall-wash flag for `renderLights.ts` (before Işık-3 evaluates IES textures directly).
 */
export function spotFallbackFromProfileId(profileId: string | null | undefined): { beamDeg: number; isWallWash: boolean } | null {
  if (!profileId || !Object.hasOwn(SPOT_PROFILE_FALLBACK, profileId)) return null;
  return SPOT_PROFILE_FALLBACK[profileId]!;
}

function firstAllowed(candidates: readonly string[], allowed: readonly string[]): string {
  for (const candidate of candidates) {
    if (allowed.includes(candidate)) return candidate;
  }
  return allowed[0]!;
}

/**
 * Deterministic mapping from legacy CV2-20 `(beam, optic)` or `angle` to a profile id.
 * Strictly guaranteed to return a member of `allowedLightProfileIds(lightType)`.
 */
export function profileIdFromLegacySpotLook(input: {
  beam?: number;
  angle?: number;
  optic?: LightOptic;
  lightType: LightProfileType;
}): string {
  const allowed = LIGHT_TYPE_ALLOWED_PROFILES[input.lightType];
  if (input.optic === 'WASH') return firstAllowed(['wallwasher', 'flood-90', 'spot-60'], allowed);
  if (input.optic === 'HONEYCOMB') return firstAllowed(['downlight-darklight', 'spot-24', 'track-spot-24'], allowed);
  if (input.optic === 'OPAL') return firstAllowed(['downlight-lambert', 'flood-90', 'spot-60'], allowed);
  if (input.optic === 'SPREAD') return firstAllowed(['flood-90', 'downlight-batwing', 'spot-60'], allowed);

  const beamDeg = input.beam ?? (input.angle !== undefined ? Math.min(150, 2 * input.angle) : 100);
  // Pick the allowed profile whose nominal beamDeg is closest to beamDeg.
  let best: string | null = null;
  let bestDiff = Infinity;
  for (const id of allowed) {
    const fb = SPOT_PROFILE_FALLBACK[id];
    if (!fb || fb.isWallWash) continue;
    const diff = Math.abs(fb.beamDeg - beamDeg);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = id;
    }
  }
  return best ?? allowed[0]!;
}

export interface ResolvedFixtureProfile {
  lightType: LightProfileType | null;
  allowedProfileIds: readonly string[];
  /** Active built-in profile id, or `null` when using the product's custom manufacturer IES (or non-lighting product). */
  activeProfileId: string | null;
  /** True when the active distribution comes from `productLightSpec.customIesUrl`. */
  usesCustomIes: boolean;
  /** Product's default built-in profile id (first allowed when no vendor choice). */
  defaultProfileId: string | null;
  /** True when the user or product explicitly chose a built-in profile. */
  explicitProfileChoice: boolean;
}

/**
 * LV-10: an unprofiled wide spot must not silently become the first 10° chip. Old hand-edited
 * optics also keep their exact cone and transmission, rather than a nearest-neighbour IES.
 * A null result means analytic light or manufacturer IES (distinguish via usesCustomIes).
 */
export function photometricProfileId(
  resolved: ResolvedFixtureProfile,
  look?: Pick<FixtureLight, 'beam' | 'optic' | 'angle'>,
): string | null {
  if (!resolved.explicitProfileChoice &&
      (resolved.lightType === 'spot' || look?.beam !== undefined || look?.optic !== undefined || look?.angle !== undefined)) return null;
  return resolved.activeProfileId;
}

/**
 * Single choke point resolving a placed fixture's active photometric profile.
 * Precedence:
 *   1. Valid `override.profileId` (in `allowedProfileIds`; invalid values are ignored)
 *   2. Legacy `override.beam !== undefined || override.optic !== undefined` → `profileIdFromLegacySpotLook`
 *   3. Product's custom manufacturer IES (`productLightSpec.customIesUrl`)
 *   4. Product's vendor-picked `productLightSpec.profileId` (if in `allowedProfileIds`)
 *   5. First allowed profile for `lightType`
 */
export function resolveFixtureProfile(input: {
  fixtureType: string;
  categorySlug?: string | null;
  recessShape?: string | null;
  productId?: string | null;
  productLightSpec?: ProductLightSpecData | null;
  override?: Pick<FixtureLight, 'profileId' | 'beam' | 'optic' | 'angle'>;
}): ResolvedFixtureProfile {
  const lightType = resolveLightProfileType({
    fixtureType: input.fixtureType,
    categorySlug: input.categorySlug,
    recessShape: input.recessShape,
    productId: input.productId,
    explicitLightType: input.productLightSpec?.lightType,
  });
  if (!lightType) {
    return {
      lightType: null,
      allowedProfileIds: [],
      activeProfileId: null,
      usesCustomIes: false,
      defaultProfileId: null,
      explicitProfileChoice: false,
    };
  }
  const allowedProfileIds = LIGHT_TYPE_ALLOWED_PROFILES[lightType];
  const vendorProfileId =
    input.productLightSpec?.profileId && allowedProfileIds.includes(input.productLightSpec.profileId)
      ? input.productLightSpec.profileId
      : null;
  const defaultProfileId = vendorProfileId ?? allowedProfileIds[0]!;
  const hasCustomIes = Boolean(input.productLightSpec?.customIesUrl);

  // 1. Explicit user profileId
  if (input.override?.profileId && allowedProfileIds.includes(input.override.profileId)) {
    return {
      lightType,
      allowedProfileIds,
      activeProfileId: input.override.profileId,
      usesCustomIes: false,
      defaultProfileId,
      explicitProfileChoice: true,
    };
  }

  // 2. Legacy spot beam/optic
  if (input.override && (input.override.beam !== undefined || input.override.optic !== undefined)) {
    const mapped = profileIdFromLegacySpotLook({
      ...(input.override.beam === undefined ? {} : { beam: input.override.beam }),
      ...(input.override.angle === undefined ? {} : { angle: input.override.angle }),
      ...(input.override.optic === undefined ? {} : { optic: input.override.optic }),
      lightType,
    });
    return {
      lightType,
      allowedProfileIds,
      activeProfileId: mapped,
      usesCustomIes: false,
      defaultProfileId,
      explicitProfileChoice: false,
    };
  }

  // 3. Product custom manufacturer IES
  if (hasCustomIes) {
    return {
      lightType,
      allowedProfileIds,
      activeProfileId: null,
      usesCustomIes: true,
      defaultProfileId,
      explicitProfileChoice: false,
    };
  }

  // 4 & 5. Vendor profile or type default
  return {
    lightType,
    allowedProfileIds,
    activeProfileId: defaultProfileId,
    usesCustomIes: false,
    defaultProfileId,
    explicitProfileChoice: vendorProfileId !== null,
  };
}
