import { createHash } from 'node:crypto';
import type { EnrichProduct } from './enrich.prompt';

/** Explicit key order makes equivalent object construction hash identically; prices/counters/URLs are intentionally absent. */
export function inputHash(product: EnrichProduct): string {
  const canonical = {
    name: product.name, description: (product.description ?? '').slice(0, 250), categoryId: product.category.id,
    dimensions: { width: product.width, depth: product.depth, height: product.height },
    colours: product.colours, materials: product.materials, styleTags: product.styleTags,
    mainImageId: product.mainImage?.id ?? null,
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
