/** OC-30 step 6: a product mask in memory and how much of a region lies on it. Alone in its file: the finish thread loads it (`material-pick.ts`). */

/** A photo's mask, row by row, 1 on the product. Only in memory. */
export interface PhotoMask { photo: number; width: number; height: number; data: Uint8Array }

/** The share of a region's pixels on the mask (0 to 1); null when it is not inside the photo the mask is of. */
export function shareOnMask(mask: PhotoMask, region: { x0: number; y0: number; x1: number; y1: number }): number | null {
  const { x0, y0, x1, y1 } = region;
  if (x0 < 0 || y0 < 0 || x1 > mask.width || y1 > mask.height || x1 <= x0 || y1 <= y0) return null;
  let on = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) on += mask.data[y * mask.width + x]!;
  return on / ((x1 - x0) * (y1 - y0));
}
