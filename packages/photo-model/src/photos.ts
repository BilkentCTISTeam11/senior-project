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
 * A photo with more pixels than this is refused before it is decoded (4096 x 4096: 48 MB raw). A stored photo is at
 * most 2048 px on its long side and the CLI's prepared photos at most 2576; sharp's own limit is 268 megapixels,
 * which is 800 MB raw.
 */
export const MAX_PHOTO_PIXELS = 4096 * 4096;

/**
 * Decodes one photo. Always to sRGB: a greyscale or CMYK file comes out with three channels like any other, so
 * every reader can index it alike (an RGB file is unchanged by this).
 */
export async function decodePhoto(photo: Uint8Array): Promise<DecodedPhoto> {
  const { data, info } = await sharp(photo, { limitInputPixels: MAX_PHOTO_PIXELS }).rotate().removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

export interface PhotoDecoder {
  /**
   * The decoded photo at `index`, or undefined when there is none. Each call spends one of the uses announced for
   * that photo; after the last one the pixels are let go.
   */
  take(index: number): Promise<DecodedPhoto | undefined>;
  /** How many decodes have been started so far. */
  readonly decodes: number;
}

/**
 * The decoder of one build. `uses` lists the photo index of every read the build is going to make (an index may
 * appear many times): a photo is decoded at its first read and held only until its last, so a build never keeps
 * more raw photos than it still needs. A read that was not announced is decoded and not kept. Nothing here outlives
 * the object: there is no module-level cache.
 */
export function photoDecoder(photos: readonly Uint8Array[], uses: readonly number[]): PhotoDecoder {
  const left = new Map<number, number>();
  for (const index of uses) left.set(index, (left.get(index) ?? 0) + 1);
  const held = new Map<number, Promise<DecodedPhoto>>();
  let decodes = 0;
  return {
    get decodes() {
      return decodes;
    },
    take(index) {
      const photo = photos[index];
      if (!photo) return Promise.resolve(undefined);
      const remaining = (left.get(index) ?? 0) - 1;
      let decoded = held.get(index);
      if (!decoded) {
        decodes += 1;
        decoded = decodePhoto(photo);
        if (remaining > 0) held.set(index, decoded);
      }
      if (remaining > 0) left.set(index, remaining);
      else {
        left.delete(index);
        held.delete(index);
      }
      return decoded;
    },
  };
}
