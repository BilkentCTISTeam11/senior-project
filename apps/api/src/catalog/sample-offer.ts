import { type DisplayOnlyInput, isDisplayOnly } from './display-only';

/**
 * PRO-V1-25: whether samples of a product can be asked for at all: the vendor ticked "Bu ürün için numune gönderiyoruz", it is one
 * thing (not a set of products) and it is not display-only (S5). The product page and the send use this one function.
 */
export const canOfferSamples = (
  product: DisplayOnlyInput & { offersSamples: boolean; isBundle: boolean },
): boolean => product.offersSamples && !product.isBundle && !isDisplayOnly(product);
