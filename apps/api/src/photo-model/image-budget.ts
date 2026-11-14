/**
 * OC-10a part 1a: generous token counts for the images and the text of one call, moved as they are from the OC-01 spike
 * (`apps/api/test/live/capture/spend.ts`). Pure. Spec D9 puts the function that picks a call's images in this file too
 * (part 7); today it holds the estimate only.
 */

/** Pixels an image costs one token for, taken on the dear side (current models count about 784, older ones 750). */
const PIXELS_PER_TOKEN = 750;
/** The API shrinks a larger image to this before it counts it. */
const MAX_IMAGE_PIXELS = 3_750_000;
/** Headroom over the pixel count, as the fixed figures for photos and renders have it. */
const IMAGE_HEADROOM = 1.25;

/**
 * A generous count of the tokens of one image of a known size: its pixels (as far as the API keeps them) at the dear
 * rate, and a quarter on top. A composed look of 1024 x 512 comes to 874, the sheet of renders (1536 x 1024) to 2622,
 * where a photo is reserved at 2 400 whatever its size.
 */
export function estimateImageTokens(width: number, height: number): number {
  const pixels = Math.min(MAX_IMAGE_PIXELS, Math.max(0, width) * Math.max(0, height));
  if (!Number.isFinite(pixels)) return Math.ceil((MAX_IMAGE_PIXELS / PIXELS_PER_TOKEN) * IMAGE_HEADROOM);
  return Math.ceil((pixels / PIXELS_PER_TOKEN) * IMAGE_HEADROOM);
}

/**
 * A generous count of a prompt's tokens from what is in it: about three characters to a token (JSON is dense), a
 * prepared photo at its largest allowed size, a 640 px render, and every other image by its own pixels (`images`:
 * the composed looks and the sheet of renders, which are much smaller than a photo). Used only to reserve money
 * before a call.
 */
export function estimatePromptTokens(parts: { textChars: number; photos: number; renders: number; images?: readonly { width: number; height: number }[] }): number {
  const sized = (parts.images ?? []).reduce((sum, image) => sum + estimateImageTokens(image.width, image.height), 0);
  return Math.ceil(parts.textChars / 3) + parts.photos * 2_400 + parts.renders * 700 + sized + 500;
}
