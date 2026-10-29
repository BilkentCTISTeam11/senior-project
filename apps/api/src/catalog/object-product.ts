/** Legacy catalogue identity is explicit. Missing kind is never treated as an OBJECT. */
export function isObjectProduct<T extends { kind?: unknown }>(product: T | null | undefined): product is T & { kind: 'OBJECT' } {
  return product?.kind === 'OBJECT';
}

/** Structural narrowing only: no positivity/finite/placement policy or fabricated dimensions. */
export function hasRequiredDimensions<T extends { width?: unknown; depth?: unknown; height?: unknown }>(
  product: T,
): product is T & { width: number; depth: number; height: number } {
  return typeof product.width === 'number' && typeof product.depth === 'number' && typeof product.height === 'number';
}

/** Only richer root/engine boundaries need an anchor; minimal member summaries do not. */
export function hasRequiredGeometry<T extends { width?: unknown; depth?: unknown; height?: unknown; anchorType?: unknown }>(
  product: T,
): product is T & { width: number; depth: number; height: number; anchorType: string } {
  return hasRequiredDimensions(product) && typeof product.anchorType === 'string';
}

/** Editor/placement boundary: geometry plus the fixture type that placement shares with the anchor. */
export function hasRequiredPlacement<
  T extends { width?: unknown; depth?: unknown; height?: unknown; anchorType?: unknown; fixtureType?: unknown },
>(product: T): product is T & { width: number; depth: number; height: number; anchorType: string; fixtureType: string } {
  return hasRequiredGeometry(product) && typeof product.fixtureType === 'string';
}
