/** Dimensions occupied by a placed product, in the normalised model's X/Y/Z frame. */
export interface GeometricSize { width: number; depth: number; height: number }

export interface ProductWithBounds extends GeometricSize {
  asset?: ({
    glbUrl?: string | null;
    boundsWidth?: number | null;
    boundsDepth?: number | null;
    boundsHeight?: number | null;
  }) | null;
}

/** Use measured GLB bounds for geometry; a missing model/bound uses the listing dimension. */
export function geometricSize(product: ProductWithBounds): GeometricSize {
  const asset = product.asset?.glbUrl === null ? null : product.asset;
  const measured = (value: number | null | undefined, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
  return {
    width: measured(asset?.boundsWidth, product.width),
    depth: measured(asset?.boundsDepth, product.depth),
    height: measured(asset?.boundsHeight, product.height),
  };
}
