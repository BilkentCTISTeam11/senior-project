/**
 * CV2-09a2 — the one mapper from a catalogue product (API row or editor product) to the engine's
 * `ProductDims`. The server (`DesignsService.catalogFor`) and the web editor (`dimsOf`) both call it, so
 * the recess columns of the S-02 parity matrix cannot drift apart.
 */
import type { AnchorType, ProductParamSpec } from '@keyif/scene-schema';
import { geometricSize, type ProductWithBounds } from './geometricSize';
import type { HeightMap } from './openingCollision';
import { paramDimsOfSpec } from './paramQuant';
import { isRecessShape, type RecessPlacementReason } from './recessMetadata';
import type { RecessRootGeometry } from './recessPlacement';
import type { OpeningFitSpec } from './openingProducts';
import type { CurtainLayerRole } from './curtainLayers';
import type { ProductDims } from './validation';
import { drapeDescribesBounds, drapeRuleFor, type DrapeMeta } from './drape';

/** The strict `isCurrent && VALIDATED` asset (09a1 `pickCurrentValidated`); null when there is none. */
export interface CurrentValidatedSource {
  id: string;
  version: number;
  recessShape?: string | null;
  glbUrl?: string | null;
  boundsWidth?: number | null;
  boundsDepth?: number | null;
  boundsHeight?: number | null;
  heightMap?: unknown;
  /** 66-E E0: the asset's drape metadata and folded model (the DTO shape of `catalog/drape.ts`); null/absent for an ordinary asset. */
  drape?: DrapeMeta | null;
  fold?: { boundsWidth?: number | null; boundsDepth?: number | null; boundsHeight?: number | null } | null;
}

export interface ProductDimsSource extends ProductWithBounds {
  id: string;
  anchorType: AnchorType;
  allowedAnchors?: AnchorType[];
  carriesItems?: boolean;
  /** Task 63: soft-host capability of the category (see `ProductDims`). */
  softHostGuests?: readonly string[];
  softHostSeatFraction?: number | null;
  name?: string;
  categorySlug?: string;
  /** Task 61 review (C2): the product's fixture type; tells a rod-hung ceiling item from a flush fixture. */
  fixtureType?: string;
  categoryId?: string;
  /** Geometry and support map for ordinary use: the server's strict-current row, the editor's displayed model. */
  asset?: (NonNullable<ProductWithBounds['asset']> & { heightMap?: unknown; id?: string }) | null;
  /** Server-derived and gate-aware (0 / false / null while recess is off); never read from a raw asset. */
  acceptsRecessed?: boolean;
  resolvedRecessDepth?: number;
  recessEligible?: boolean;
  recessPlacementReason?: RecessPlacementReason | null;
  currentValidatedAsset?: CurrentValidatedSource | null;
  /**
   * 66-E E0: explicit opt-in for draped bedding (`BEDDING_DRAPE_ENABLED`). Only `true` lets `productDimsOf` set `drape` / `fold`; absent
   * or false (the AI solver, every caller until E1) gives the flat dims of today.
   */
  drapeEnabled?: boolean;
  /** CV2-16e0b: the product's `product_param_specs` row (null/absent for an ordinary product). */
  paramSpec?: ProductParamSpec | null;
  /**
   * CV2-21 21a0: the catalogue's curtain type (`product_curtain_specs`; the API already nulls it outside `perde`). Used only when the
   * product's leaf is `perde` (a stale row on a moved product is ignored, R8); null/absent = untyped (the layer role falls back to the name).
   */
  curtain?: { curtainType?: CurtainLayerRole | null } | null;
  /** CV2-16d0c: the product's door/window spec (`ProductOpeningSpec`), null for every other product. */
  opening?: (Omit<OpeningFitSpec, 'stackHint' | 'slideMode'> & { stackHint?: string | null; slideMode?: string | null; slideDepth?: number | null }) | null;
  /**
   * CV2-16g1b-1a-i: whether the product is still offered (the server's `placeable`, the editor product's `available`). Only an opening
   * product reads it (`openingSpec.available`). Absent means available, so callers that never knew (the AI pipeline) keep their result.
   */
  available?: boolean;
}

function slideModeOf(mode: string | null | undefined): 'SURFACE' | 'POCKET' | 'IN_FRAME' | null {
  return mode === 'SURFACE' || mode === 'POCKET' || mode === 'IN_FRAME' ? mode : null;
}

/**
 * 66-E E0: `drape` / `fold` only for the strict-current validated asset (the displayed asset is that same row), a drape leaf with an
 * accepted rule for the asset's version, measured bounds, and metadata that describes those bounds. Everything else is flat (no keys).
 */
function drapeDimsOf(source: ProductDimsSource, current: CurrentValidatedSource | null): Pick<ProductDims, 'drape' | 'fold'> {
  if (source.drapeEnabled !== true || !current?.drape || source.asset?.id === undefined || source.asset.id !== current.id) return {};
  const asset = source.asset;
  const rule = drapeRuleFor(current.drape.version, source.categorySlug);
  const num = (n: number | null | undefined) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null);
  const bounds = { width: num(asset.boundsWidth), depth: num(asset.boundsDepth), height: num(asset.boundsHeight) };
  if (!rule || asset.glbUrl == null || bounds.width === null || bounds.depth === null || bounds.height === null) return {};
  const { version, side, foot, down, refW, refL } = current.drape;
  const drape: DrapeMeta = { version, side, foot, down, refW, refL };
  if (!drapeDescribesBounds(rule, { width: bounds.width, depth: bounds.depth, height: bounds.height }, drape)) return {};
  const f = current.fold;
  const fold = f && num(f.boundsWidth) !== null && num(f.boundsDepth) !== null && num(f.boundsHeight) !== null
    ? { width: f.boundsWidth as number, depth: f.boundsDepth as number, height: f.boundsHeight as number }
    : null;
  return { drape, ...(fold ? { fold } : {}) };
}

/**
 * Shared dims. Geometry stays today's (`asset`); the recess fields come from the resolved fields and
 * `currentValidatedAsset` only, so a non-current asset's raw recess metadata can never reach the engine.
 */
export function productDimsOf(source: ProductDimsSource): ProductDims {
  const current = source.currentValidatedAsset ?? null;
  // The engine is the trust boundary on server and browser: a positive depth is only ever usable with an
  // authored admitted shape (RECTANGLE, or CIRCLE for ceiling spots, CV2-04g) on the strict-current asset. Anything else is a loud `recess-shape` BLOCK request
  // (never a silent downgrade to an ordinary sink), decided once here so both sides agree.
  const unusable = (source.resolvedRecessDepth ?? 0) > 0 && !isRecessShape(current?.recessShape);
  const resolved = unusable
    ? { resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: 'recess-shape' as RecessPlacementReason }
    : {
        resolvedRecessDepth: source.resolvedRecessDepth ?? 0,
        recessEligible: source.recessEligible ?? false,
        recessPlacementReason: source.recessPlacementReason ?? null,
      };
  return {
    productId: source.id,
    ...geometricSize(source),
    ...drapeDimsOf(source, current),
    anchorType: source.anchorType,
    allowedAnchors: source.allowedAnchors,
    carriesItems: source.carriesItems ?? false,
    ...(source.softHostGuests?.length ? { softHostGuests: source.softHostGuests, softHostSeatFraction: source.softHostSeatFraction ?? null } : {}),
    ...(source.name !== undefined ? { name: source.name } : {}),
    categorySlug: source.categorySlug,
    // CV2-21 21a0: only a typed `perde` product carries the key (no key otherwise, so old dims stay identical).
    ...(source.categorySlug === 'perde' && source.curtain?.curtainType ? { curtainType: source.curtain.curtainType } : {}),
    fixtureType: source.fixtureType,
    ...(source.categoryId !== undefined ? { categoryId: source.categoryId } : {}),
    heightMap: source.asset?.heightMap as ProductDims['heightMap'] | undefined,
    acceptsRecessed: source.acceptsRecessed ?? false,
    ...resolved,
    recessShape: current?.recessShape ?? null,
    recessAssetId: current?.id ?? null,
    recessAssetVersion: current?.version ?? null,
    // CV2-16e0b: only a product with a spec carries stretch facts (no keys at all otherwise, so old dims stay identical).
    ...paramDimsOfSpec(source.paramSpec),
    // The outer (frame-inclusive) listing size, not the model bounds: that is what the opening is fitted to.
    ...(source.opening
      ? {
          openingSpec: {
            openingType: source.opening.openingType,
            operation: source.opening.operation,
            sillHeight: source.opening.sillHeight ?? null,
            stackHint: source.opening.stackHint === 'LEFT' || source.opening.stackHint === 'RIGHT' ? source.opening.stackHint : null,
            slideDepth: source.opening.slideDepth ?? null,
            // CV2-16g1b-1a-i: carried for G1b-1a-ii (the hole of a SURFACE leaf) and the availability of the product.
            clearWidth: source.opening.clearWidth ?? null,
            clearHeight: source.opening.clearHeight ?? null,
            slideMode: slideModeOf(source.opening.slideMode),
            available: source.available !== false,
            width: source.width,
            height: source.height,
          },
        }
      : {}),
  };
}

/**
 * A root's strict-current geometry for the recess path: the current validated model's bounds and map,
 * or the listing size when the product has no current asset (same as the server today). It differs
 * from `productDimsOf(...)` only for a root without a current asset whose displayed model is a
 * historical one, and is passed per query, never merged into the shared dims map.
 */
export function recessRootGeometryOf(source: ProductDimsSource): RecessRootGeometry {
  const current = source.currentValidatedAsset ?? null;
  return {
    ...geometricSize({ width: source.width, depth: source.depth, height: source.height, asset: current }),
    heightMap: current?.heightMap as HeightMap | null | undefined,
  };
}

/** The recess slice of dims, as the API's per-product `recess` map exposes it (09a1). */
export function recessFieldsOf(dims: ProductDims) {
  return {
    resolvedRecessDepth: dims.resolvedRecessDepth ?? 0,
    recessEligible: dims.recessEligible ?? false,
    recessPlacementReason: dims.recessPlacementReason ?? null,
    acceptsRecessed: dims.acceptsRecessed ?? false,
    recessShape: dims.recessShape ?? null,
    recessAssetId: dims.recessAssetId ?? null,
    recessAssetVersion: dims.recessAssetVersion ?? null,
  };
}
