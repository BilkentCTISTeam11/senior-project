import {
  ORDINARY_RECESS,
  pickCurrentValidated,
  resolveRecessMetadata,
  type CurrentValidatedCandidate,
  type RecessAssetInput,
  type RecessResolution,
  type RecessRuleInput,
} from '@keyif/scene-engine';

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
  asset: (RecessAssetRow & {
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
      }
    : null;
}
