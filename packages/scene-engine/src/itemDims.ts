/**
 * CV3-01a Part C — the size of a placed item. A configured module (`item.config`, CV3 custom furniture) has its own
 * width/height/depth, no measured model bounds and no height map (surface support falls back to the box top); every
 * other item keeps its product's values unchanged. Every size read in the engine and the editor goes through these
 * helpers (`itemDims.guard.test.ts` keeps it so); non-size facts (price, category, anchors, recess metadata) stay
 * keyed by `productId`.
 */
import type { PlacedItem, PlacedItemConfig } from '@keyif/scene-schema';
import type { FoldMeta } from './drape';
import { geometricSize, type GeometricSize, type ProductWithBounds } from './geometricSize';
import { productDimsOf, type ProductDimsSource } from './productDims';
import { paramDimsOfProduct, stretchOf, type ParamDims } from './paramQuant';
import { withRootGeometry, type RecessRootGeometryMap } from './recessPlacement';
import type { ProductDims } from './validation';
import { externalItemDims } from './externalItems';

type ConfiguredItem = (Pick<PlacedItem, 'config' | 'params'> & Partial<Pick<PlacedItem, 'fold' | 'assetVersion'>>) | null | undefined;

/** The folded model of a product's asset (66-E E0 DTO shape). */
export interface FoldedAsset {
  glbUrl?: string | null;
  mobileGlbUrl?: string | null;
  boundsWidth: number;
  boundsDepth: number;
  boundsHeight: number;
}

type FoldCarrier = { version?: number; fold?: FoldedAsset | null } | null | undefined;

/**
 * 66-E E2b: the folded model an item with `fold === true` shows, or null. Only the strict-current validated asset carries
 * one, and only an item bound to that version (or to none) uses it: a pinned older `assetVersion` is a flat product, matching
 * `productDimsOf`. `asset` (the tier-mapped copy the editor renders) is preferred when it is the same version, so its mapped
 * URLs are kept.
 */
export function foldedAssetOf(item: { fold?: boolean; assetVersion?: number } | null | undefined, product: unknown): FoldedAsset | null {
  if (item?.fold !== true || !product) return null;
  // Same acceptance as the engine's dims (`drapeDimsOf`): the product opted in (`drapeEnabled`, the build's flag) and its strict-current
  // asset carries accepted drape + fold metadata for the leaf. Otherwise the engine sees a flat product and so does the renderer.
  // A product `effectiveProduct` already turned into the folded one (its drape is dropped, `foldedModel` set) was accepted then.
  if ((product as { foldedModel?: boolean }).foldedModel !== true) {
    if ((product as { drapeEnabled?: boolean }).drapeEnabled !== true) return null;
    const accepted = productDimsOf(product as ProductDimsSource);
    if (!accepted.drape || !accepted.fold) return null;
  }
  const { currentValidatedAsset: current, asset } = product as { currentValidatedAsset?: FoldCarrier; asset?: FoldCarrier };
  const valid = (f: FoldedAsset | null | undefined): f is FoldedAsset =>
    !!f && [f.boundsWidth, f.boundsDepth, f.boundsHeight].every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0);
  if (!current?.fold || !valid(current.fold)) return null;
  if (item.assetVersion !== undefined && current.version !== undefined && item.assetVersion !== current.version) return null;
  return asset?.fold && asset.version === current.version && valid(asset.fold) ? asset.fold : current.fold;
}

/** The asset as the folded model: its URLs and bounds, no height map and no drape. */
function asFolded<A>(asset: A, fold: FoldedAsset): A {
  return asset && {
    ...asset,
    glbUrl: fold.glbUrl ?? null,
    mobileGlbUrl: fold.mobileGlbUrl ?? null,
    boundsWidth: fold.boundsWidth,
    boundsDepth: fold.boundsDepth,
    boundsHeight: fold.boundsHeight,
    heightMap: null,
    drape: null,
  };
}

const sizeOf = (config: PlacedItemConfig): GeometricSize => ({
  width: config.width,
  depth: config.depth,
  height: config.height,
});

/** Measured bounds and the support map describe the product's own model, never a configured size. */
function withoutMeasured<A>(asset: A): A {
  return asset && { ...asset, boundsWidth: null, boundsDepth: null, boundsHeight: null, heightMap: null };
}

/**
 * The product as this item occupies space: the product object itself without a config or a stretched size (same
 * identity, so memoised consumers are unaffected), else a copy with the configured (or CV2-16e0b stretched) size and no
 * measured bounds or height map.
 */
export function effectiveProduct<P extends ProductWithBounds>(item: ConfiguredItem, product: P): P;
export function effectiveProduct<P extends ProductWithBounds>(item: ConfiguredItem, product: P | null | undefined): P | undefined;
export function effectiveProduct<P extends ProductWithBounds>(item: ConfiguredItem, product: P | null | undefined): P | undefined {
  if (!product) return undefined;
  if (!item) return product;
  if (!item.config) {
    // 66-E E2b: a folded item (strict-current fold only) is the folded model: its URLs, bounds, no height map or drape.
    const fold = foldedAssetOf(item, product);
    if (fold) {
      const current = (product as { currentValidatedAsset?: unknown }).currentValidatedAsset;
      return {
        ...product,
        width: fold.boundsWidth,
        depth: fold.boundsDepth,
        height: fold.boundsHeight,
        foldedModel: true,
        asset: asFolded(product.asset, fold),
        ...(current !== undefined ? { currentValidatedAsset: asFolded(current, fold) } : {}),
      };
    }
    // CV2-16e0b: a stretched item (`params` on a product with a spec) keeps the default size on the other axes.
    const stretch = item.params ? stretchOf(paramDimsOfProduct(product), item.params) : null;
    if (!stretch) return product;
    const current = (product as { currentValidatedAsset?: unknown }).currentValidatedAsset;
    return {
      ...product,
      ...geometricSize(product),
      [stretch.axis]: stretch.value,
      asset: withoutMeasured(product.asset),
      ...(current !== undefined ? { currentValidatedAsset: withoutMeasured(current) } : {}),
    };
  }
  const current = (product as { currentValidatedAsset?: unknown }).currentValidatedAsset;
  return {
    ...product,
    ...sizeOf(item.config),
    asset: withoutMeasured(product.asset),
    ...(current !== undefined ? { currentValidatedAsset: withoutMeasured(current) } : {}),
  };
}

/**
 * 66-E: drape and fold describe the strict-current asset only. An item pinned to an older asset version is a flat product (the
 * renderer draws its own pinned model), so it gets neither, matching `foldedAssetOf`/`modelUrlOf`.
 */
function flatIfPinnedOlder<D>(item: Partial<Pick<PlacedItem, 'assetVersion'>>, dims: D): D {
  const { recessAssetVersion: current, drape, fold } = dims as { recessAssetVersion?: number | null; drape?: unknown; fold?: unknown };
  if (item.assetVersion === undefined || current == null || item.assetVersion === current || (!drape && !fold)) return dims;
  const { drape: _drape, fold: _fold, ...flat } = dims as D & { drape?: unknown; fold?: unknown };
  return flat as unknown as D;
}

/** The engine dims of one item from a productId-keyed catalogue (`ProductDims`, `FixtureDims`, ...). */
export function itemDims<D extends GeometricSize>(
  item: Pick<PlacedItem, 'productId' | 'config' | 'params' | 'fold'> & Partial<Pick<PlacedItem, 'assetVersion' | 'external' | 'anchor'>>,
  catalogue: ReadonlyMap<string, D>,
): D | undefined {
  const catalogued = catalogue.get(item.productId);
  // PRO-V1-8: an off-platform item whose product is not in the catalogue has the size it was saved with.
  if (!catalogued) return externalItemDims(item) as unknown as D | undefined;
  const dims = flatIfPinnedOlder(item, catalogued);
  if (item.config) return { ...dims, ...sizeOf(item.config), heightMap: null };
  // 66-E E2: a folded guest occupies the folded bounds and has no drape (the folded model is a different, flat shape).
  if (item.fold === true) {
    const { fold, drape: _drape, ...rest } = dims as D & { fold?: FoldMeta; drape?: unknown };
    if (fold) return { ...rest, width: fold.width, depth: fold.depth, height: fold.height, heightMap: null, fold } as unknown as D;
  }
  // CV2-16e0b: the stretched size (clamped and snapped through the spec); the height map describes the default shape.
  const stretch = item.params ? stretchOf(dims as D & ParamDims, item.params) : null;
  return stretch ? { ...dims, [stretch.axis]: stretch.value, heightMap: null } : dims;
}

/**
 * A recess root's geometry for this item (CV2-09a2): the product's strict-current override, or, for a configured
 * root, its own configured size (the override describes the product's model, so it never applies).
 */
export function itemRootGeometry(
  item: ConfiguredItem,
  dims: ProductDims,
  overrides: RecessRootGeometryMap | undefined,
): ProductDims {
  return item?.config ? dims : withRootGeometry(dims, overrides);
}
