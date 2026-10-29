import { type EditorProduct } from './editor.api';

/** Variants a shopper can actually pick: the vendor may keep unavailable ones on the product. */
export function availableVariants(product: Pick<EditorProduct, 'variants'>) {
  return product.variants.filter((v) => v.available);
}

/** CV2-05v-3b: the placed product has colour/material/size siblings to switch to (family of at least two visible options). */
export function hasFamily(product: Pick<EditorProduct, 'familyMemberCount'>): boolean {
  return (product.familyMemberCount ?? 0) >= 2;
}
