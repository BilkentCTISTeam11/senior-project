import {
  ORDINARY_RECESS,
  pickCurrentValidated,
  resolveRecessMetadata,
  type CurrentValidatedCandidate,
  type RecessAssetInput,
  type RecessResolution,
  type RecessRuleInput,
} from '@keyif/scene-engine';
import { Prisma } from '../generated/prisma/client';
import { drapeFieldsOf, type AssetDrapeColumns } from './drape';

/**
 * CV2-09a1 — the one place the API turns a category rule and a product's asset rows into the recess
 * fields every consumer exposes (design validation inputs, editor batch incl. bundle members, detail).
 * The asset is always `pickCurrentValidated` (isCurrent && VALIDATED), never a newest or legacy
 * fallback; the pure resolver stays flag-free and the `RECESS_ENABLED` gate is applied here, once.
 */
export interface RecessAssetRow extends CurrentValidatedCandidate, RecessAssetInput {
  id: string;
  version: number;
}

export interface ProductRecess<A extends RecessAssetRow> extends RecessResolution {
  /** The strict current validated row (or null); never gated, it is data not capability. */
  currentValidated: A | null;
}

/**
 * Gate off, and bundle containers, resolve to the inert `0 / false / null` triple whatever metadata is
 * stored. A bundle's members resolve individually through their own call.
 */
export function assembleRecess<A extends RecessAssetRow>(input: {
  enabled: boolean;
  isBundle: boolean;
  rule: RecessRuleInput | null | undefined;
  assets: readonly A[] | null | undefined;
}): ProductRecess<A> {
  const currentValidated = pickCurrentValidated(input.assets);
  const resolution =
    input.enabled && !input.isBundle
      ? resolveRecessMetadata(input.rule, currentValidated)
      : { ...ORDINARY_RECESS };
  return { ...resolution, currentValidated };
}

/** Response shape of `currentValidatedAsset` (editor batch and detail): geometry plus raw recess fields. */
export function currentValidatedAssetOf(
  asset: (RecessAssetRow & AssetDrapeColumns & {
    tier: string;
    glbUrl: string | null;
    mobileGlbUrl: string | null;
    heightMap: unknown;
    boundsWidth: number | null;
    boundsDepth: number | null;
    boundsHeight: number | null;
  }) | null,
) {
  return asset
    ? {
        id: asset.id,
        version: asset.version,
        tier: asset.tier,
        glbUrl: asset.glbUrl,
        mobileGlbUrl: asset.mobileGlbUrl,
        heightMap: asset.heightMap,
        boundsWidth: asset.boundsWidth,
        boundsDepth: asset.boundsDepth,
        boundsHeight: asset.boundsHeight,
        recessDepth: asset.recessDepth ?? null,
        recessShape: asset.recessShape ?? null,
        ...drapeFieldsOf(asset),
      }
    : null;
}

/**
 * CV2-04g §9.1 — picker-hide while `RECESS_ENABLED` is off. A product whose strict current VALIDATED asset has
 * `recess_shape = 'CIRCLE'` (a recessed ceiling spot) must not be offered: with the flag off it would hang at full height like a
 * surface spot. RECTANGLE products (sinks, hobs: CV2-09, CV3-06) stay visible as today. A non-current or non-validated asset
 * never counts. Ids already in a saved design still resolve through `editorBatch?placement=saved`, so existing designs keep
 * rendering and pricing. SQL form over the alias `p` (products) for the list query; Prisma forms for cards, detail and family.
 */
export const CEILING_RECESS_SQL = Prisma.sql`EXISTS (SELECT 1 FROM assets_3d ra WHERE ra.product_id = p.id AND ra.is_current AND ra.status = 'VALIDATED' AND ra.recess_shape = 'CIRCLE')`;
export const CEILING_RECESS_INPUT = {
  assets: { some: { isCurrent: true, status: 'VALIDATED', recessShape: 'CIRCLE' } },
} as const satisfies Prisma.ProductWhereInput;
export const NOT_CEILING_RECESS_INPUT = { NOT: CEILING_RECESS_INPUT } as const satisfies Prisma.ProductWhereInput;

/** Whether a product row (editor batch shape) has a CIRCLE (recessed ceiling) strict current VALIDATED asset. */
export function hasCeilingRecess(assets: readonly (CurrentValidatedCandidate & Pick<RecessAssetInput, 'recessShape'>)[] | null | undefined): boolean {
  return pickCurrentValidated(assets)?.recessShape === 'CIRCLE';
}
