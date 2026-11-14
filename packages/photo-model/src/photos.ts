/**
 * OC-10a part 1b — a photo decoded once. Sampling a colour, straightening the front and cutting a swatch all need a
 * photo's raw pixels; each used to decode the file again (a material's colour sample alone decoded the whole photo
 * once per material). A build now decodes a photo the first time something asks for it and frees it after the last.
 */
import sharp from 'sharp';

/** A photo as raw pixels: upright (EXIF orientation applied), without alpha, sRGB, 8 bits, `channels` per pixel. */
export interface DecodedPhoto {
  data: Buffer;
  width: number;
  height: number;
  channels: number;
}

/**
 * The pixels of a stored photo at most: its long side is 2048 px (OC-10a, owner answer), so 2048 x 2048 bounds it
 * whatever its shape: 12.6 MB raw. This is the default limit of a decode. The CLI's prepared photos may be larger
 * (up to 2576 px) and pass their own limit; sharp's own is 268 megapixels, which is 800 MB raw.
 */
export const STORED_PHOTO_PIXELS = 2048 * 2048;
/**
 * The decoded pixels a build keeps at one time, by default: four stored photos, 50 MB raw. A photo that would take
 * the total above this is decoded for the read that asked and not kept (so it is decoded again at its next read):
 * a draft that reads all twelve photos of a set many times costs time, never memory.
 */
export const HELD_PHOTO_PIXELS = 4 * STORED_PHOTO_PIXELS;
/** The files a photo may be. Anything else (TIFF, GIF, SVG, HEIF, a PDF page) is refused before it is decoded. */
export const PHOTO_FORMATS = ['jpeg', 'png', 'webp'] as const;

export interface DecodeLimits {
  /** A photo with more pixels than this is refused before it is decoded. Default `STORED_PHOTO_PIXELS`. */
  maxPixels?: number;
}

/**
 * Decodes one photo. Always to sRGB, three channels: a greyscale or CMYK file comes out like any other, so every
 * reader can index it alike. sharp does that by default for raw output; it is asked for by name here because the
 * readers depend on it. The header is read first: a file that is not
 * a JPEG, PNG or WebP, or that has more pixels than the limit, is refused without decoding a pixel.
 */
export async function decodePhoto(photo: Uint8Array, limits: DecodeLimits = {}): Promise<DecodedPhoto> {
  const maxPixels = limits.maxPixels ?? STORED_PHOTO_PIXELS;
  if (!(Number.isSafeInteger(maxPixels) && maxPixels > 0)) throw new Error('The pixel limit of a photo must be a positive whole number');
  const meta = await sharp(photo, { limitInputPixels: maxPixels }).metadata();
  if (!(PHOTO_FORMATS as readonly string[]).includes(meta.format)) throw new Error(`A photo must be a JPEG, PNG or WebP file, not ${meta.format}`);
  if (meta.width * meta.height > maxPixels) throw new Error(`A photo of ${meta.width} x ${meta.height} pixels exceeds the pixel limit of ${maxPixels}`);
  const { data, info } = await sharp(photo, { limitInputPixels: maxPixels }).rotate().removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

export interface PhotoDecoder {
  /**
   * The decoded photo at `index`, or undefined when there is none. Each call spends one of the uses announced for
   * that photo; after the last one the pixels are let go. A build reads one photo after another: calls are awaited
   * in turn (two calls for one photo at the same time would both decode it).
   */
  take(index: number): Promise<DecodedPhoto | undefined>;
  /** How many decodes have been started so far. */
  readonly decodes: number;
  /** The decoded pixels kept at this moment; never above the limit. */
  readonly heldPixels: number;
}

export interface PhotoDecoderLimits extends DecodeLimits {
  /** The decoded pixels kept at one time. Default `HELD_PHOTO_PIXELS`. */
  maxHeldPixels?: number;
}

/**
 * The decoder of one build. `uses` lists the photo index of every read the build is going to make (an index may
 * appear many times): a photo is decoded at its first read and held only until its last, and only while the pixels
 * held stay within `maxHeldPixels`, so a build never keeps more raw photos than it still needs or than fit. A read
 * that was not announced is decoded and not kept. Nothing here outlives the object: there is no module-level cache.
 */
export function photoDecoder(photos: readonly Uint8Array[], uses: readonly number[], limits: PhotoDecoderLimits = {}): PhotoDecoder {
  const maxHeldPixels = limits.maxHeldPixels ?? HELD_PHOTO_PIXELS;
  const left = new Map<number, number>();
  for (const index of uses) left.set(index, (left.get(index) ?? 0) + 1);
  const held = new Map<number, DecodedPhoto>();
  let decodes = 0;
  let heldPixels = 0;
  const pixels = (photo: DecodedPhoto) => photo.width * photo.height;
  return {
    get decodes() {
      return decodes;
    },
    get heldPixels() {
      return heldPixels;
    },
    async take(index) {
      const photo = photos[index];
      if (!photo) return undefined;
      const remaining = (left.get(index) ?? 0) - 1;
      if (remaining > 0) left.set(index, remaining);
      else left.delete(index);
      const kept = held.get(index);
      if (kept) {
        if (remaining <= 0) {
          held.delete(index);
          heldPixels -= pixels(kept);
        }
        return kept;
      }
      decodes += 1;
      const decoded = await decodePhoto(photo, limits);
      if (remaining > 0 && !held.has(index) && heldPixels + pixels(decoded) <= maxHeldPixels) {
        held.set(index, decoded);
        heldPixels += pixels(decoded);
      }
      return decoded;
    },
  };
}
