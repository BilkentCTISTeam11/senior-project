import { type EditorProduct } from './editor.api';

/** Variants a shopper can actually pick: the vendor may keep unavailable ones on the product. */
export function availableVariants(product: Pick<EditorProduct, 'variants'>) {
  return product.variants.filter((v) => v.available);
}
