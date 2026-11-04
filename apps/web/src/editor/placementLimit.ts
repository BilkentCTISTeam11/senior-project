import { type EditorProduct } from './editor.api';

/**
 * Whether one more item may be placed: only products with a 3D model, and only below the plan's placements-per-design
 * limit (null: unlimited). Shared by the catalogue deep link (`usePlaceProduct`) and duplicate (task 58-A).
 * `itemCount` is the number of COUNTED placements (`countedPlacements`: default spots up to the room's cap are free).
 */
export function placeDecision(product: Pick<EditorProduct, 'asset'> | undefined, itemCount: number, limit: number | null) {
  if (!product?.asset?.glbUrl) return 'no3d';
  if (limit !== null && itemCount >= limit) return 'quota';
  return 'place';
}
