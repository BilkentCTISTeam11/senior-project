import { type EditorProduct } from './editor.api';

/** OC-42: how many counted placements adding this product makes: a set is as many as its pieces, anything else is one. */
export function placedPieces(product: Pick<EditorProduct, 'isBundle' | 'bundleMembers'> | undefined): number {
  return product?.isBundle ? (product.bundleMembers?.length ?? 0) : 1;
}

/**
 * Whether the product may be placed: only with a 3D model (a set: one for every piece), and only while everything it adds stays within the
 * plan's placements-per-design limit (null: unlimited). Shared by the catalogue, its deep link (`usePlaceProduct`) and duplicate (task 58-A).
 * `itemCount` is the number of COUNTED placements (`countedPlacements`: default spots up to the room's cap are free).
 */
export function placeDecision(product: Pick<EditorProduct, 'asset' | 'isBundle' | 'bundleMembers'> | undefined, itemCount: number, limit: number | null) {
  const placeable = product?.isBundle
    ? !!product.bundleMembers?.length && product.bundleMembers.every((m) => !!m.product.asset?.glbUrl)
    : !!product?.asset?.glbUrl;
  if (!placeable) return 'no3d';
  if (limit !== null && itemCount + placedPieces(product) > limit) return 'quota';
  return 'place';
}
