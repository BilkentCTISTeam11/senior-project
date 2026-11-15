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

// ------------------------------------------------------------------------------------------ OC-10a part 7: the picker (D9)

/** The client's limits for one capture request (`ai.client.ts`): images, and the sum of their base64 lengths (12 MiB). */
export const CALL_MAX_IMAGES = 20;
export const CALL_MAX_IMAGE_DATA_CHARS = 12 * 1_048_576;
/** A photo set holds at most 12 photos (D2); a call never carries more. */
export const CALL_MAX_PHOTOS = 12;
/** The long edge a photo is sent at: 1280 px, and 1024 px for every photo when the request would still be over 12 MiB (D9). */
export const CALL_PHOTO_EDGES = [1280, 1024] as const;
export type CallPhotoEdge = (typeof CALL_PHOTO_EDGES)[number];

/**
 * Images other than photos, per task (D9's table): none for a draft, its repair and the fix; a revise call gets the sheet of
 * the six renders and one composed image per point (at most 5); a frame call the landmark map and at most two crops.
 */
export const CALL_OTHER_IMAGES_MAX = { draft: 0, repair: 0, fix: 0, revise: 6, frame: 3, frameFix: 3 } as const satisfies Record<string, number>;
export type CallImageTask = keyof typeof CALL_OTHER_IMAGES_MAX;

/** One photo of the set as the picker sees it: its number in the set, its slot, and its file size at the edge it would be sent at. */
export interface CallPhoto {
  index: number;
  slot: string | null;
  bytes: number;
}

export interface CallImagePick {
  /** The photos to send, by their number in the set, in set order. */
  photos: number[];
  /** CLOSEUP photos left out to fit the request. */
  dropped: number[];
  /** How many of the other images are sent (the first ones). */
  others: number;
  /** Images in the request: never more than `CALL_MAX_IMAGES`. */
  images: number;
  /** The sum of the base64 lengths of what is sent. */
  dataChars: number;
  /** False: even without every droppable close-up the request is over the limit; the caller picks again at the next smaller edge. */
  fits: boolean;
}

const base64Chars = (bytes: number): number => 4 * Math.ceil(Math.max(0, bytes) / 3);

/**
 * Spec D9 / review M9: which images one call carries. Pure: sizes in, a choice out; it reads no pixel.
 *  - Photos come first, in set order, at most 12; then at most the task's other images. The total never exceeds the client's
 *    20 images, whatever is passed in (other images are cut first: photos are the evidence every task rests on).
 *  - Over 12 MiB of image data: CLOSEUP photos no correction point refers to are dropped, last first, until it fits. When
 *    that is not enough `fits` is false and the caller asks again with every photo's size at 1024 px.
 * A photo keeps its number in the set whatever is dropped: the request labels each photo with it, so a draft's photo
 * numbers are the set's and never move between the calls of a run.
 */
export function pickCallImages(input: {
  task: CallImageTask;
  photos: readonly CallPhoto[];
  /** File sizes of the task's other images (sheet, composed looks, landmark map), in the order they would be sent. */
  otherBytes?: readonly number[];
  /** Photo numbers a correction point marks: such a close-up is never dropped. */
  referredPhotos?: readonly number[];
  maxDataChars?: number;
}): CallImagePick {
  const limit = input.maxDataChars ?? CALL_MAX_IMAGE_DATA_CHARS;
  const photos = input.photos.slice(0, CALL_MAX_PHOTOS);
  const otherBytes = (input.otherBytes ?? []).slice(0, Math.min(CALL_OTHER_IMAGES_MAX[input.task], Math.max(0, CALL_MAX_IMAGES - photos.length)));
  const referred = new Set(input.referredPhotos ?? []);
  const kept = [...photos];
  const dropped: number[] = [];
  const total = () => kept.reduce((sum, photo) => sum + base64Chars(photo.bytes), 0) + otherBytes.reduce((sum, bytes) => sum + base64Chars(bytes), 0);
  while (total() > limit) {
    const at = kept.findLastIndex((photo) => photo.slot === 'CLOSEUP' && !referred.has(photo.index));
    if (at < 0) break;
    dropped.unshift(kept.splice(at, 1)[0]!.index);
  }
  const dataChars = total();
  return { photos: kept.map((photo) => photo.index), dropped, others: otherBytes.length, images: kept.length + otherBytes.length, dataChars, fits: dataChars <= limit };
}
