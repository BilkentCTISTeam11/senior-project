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
import { paramDimsOfProduct, stretchOf, type ParamDims } from './paramQuant';
import { withRootGeometry, type RecessRootGeometryMap } from './recessPlacement';
import type { ProductDims } from './validation';

type ConfiguredItem = Pick<PlacedItem, 'config' | 'params'> | null | undefined;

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

/** The engine dims of one item from a productId-keyed catalogue (`ProductDims`, `FixtureDims`, ...). */
export function itemDims<D extends GeometricSize>(
  item: Pick<PlacedItem, 'productId' | 'config' | 'params' | 'fold'>,
  catalogue: ReadonlyMap<string, D>,
): D | undefined {
  const dims = catalogue.get(item.productId);
  if (!dims) return dims;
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
