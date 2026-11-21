/**
 * OC-01 — a material's pattern from a photo. A flat patch of the material (wood grain, weave, leather) is cut out,
 * its lighting is evened out, its colour is set to the material's own colour, and it is mirrored into a tile that
 * repeats without a seam. The photo gives the pattern; the colour still comes from the blueprint, so a warm store
 * light or a dim corner does not tint the product.
 */
import sharp from 'sharp';

const TILE = 256;
/** A patch smaller than this in the photo has no pattern worth repeating. */
const MIN_PATCH_PX = 64;
/** The share of a tile's pixels that must stay below white after the colour is set. */
const HEADROOM_QUANTILE = 0.995;

export interface SwatchTile {
  /** A `2·TILE` square JPEG: the patch and its three mirror images. */
  jpeg: Buffer;
  /** Metres that one repeat of the tile covers on the product. */
  repeat: number;
  /** What the patch looked like before its colour was set, `#rrggbb`. */
  photoColour: string;
}

const hex = (rgb: readonly number[]) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;

/**
 * Makes the tile of one material. `rect` is left, top, right, bottom of the patch in the photo (normalised), `width`
 * what the patch measures across on the product in metres, `colour` the material's `#rrggbb`. Returns null when the
 * patch is too small to use.
 */
export async function swatchTile(
  photo: Buffer,
  rect: readonly [number, number, number, number],
  width: number,
  quarterTurn: boolean,
  colour: string,
): Promise<SwatchTile | null> {
  // Raw pixels, three channels whatever the file had: a second JPEG generation here would blur a fine grain.
  const upright = await sharp(photo).rotate().removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h, channels } = upright.info;
  if (channels !== 3) return null;
  const left = Math.round(rect[0] * w);
  const top = Math.round(rect[1] * h);
  const patchW = Math.round(rect[2] * w) - left;
  const patchH = Math.round(rect[3] * h) - top;
  // The largest square in the middle of the patch: a tile has one scale in both directions.
  const side = Math.min(patchW, patchH);
  if (side < MIN_PATCH_PX) return null;
  const square = sharp(upright.data, { raw: { width: w, height: h, channels } }).extract({ left: left + Math.floor((patchW - side) / 2), top: top + Math.floor((patchH - side) / 2), width: side, height: side }).resize(TILE, TILE);
  const sharpPixels = await square.clone().raw().toBuffer();
  // Light that changes slowly across the patch (a gradient, a soft shadow) is not pattern: divide it out.
  const light = await square.clone().blur(TILE / 5).raw().toBuffer();
  const flat = new Float32Array(TILE * TILE * 3);
  const mean = [0, 0, 0];
  const photoMean = [0, 0, 0];
  for (let i = 0; i < flat.length; i++) {
    flat[i] = sharpPixels[i]! / Math.max(1, light[i]!);
    mean[i % 3]! += flat[i]! / (TILE * TILE);
    photoMean[i % 3]! += sharpPixels[i]! / (TILE * TILE);
  }
  // The pattern is the variation around the mean; the mean becomes the material's own colour.
  const target = [1, 3, 5].map((offset) => parseInt(colour.slice(offset, offset + 2), 16));
  // A light colour has little room above it: the variation is scaled down, alike in every channel, until its bright
  // end (`HEADROOM_QUANTILE` of the pixels) fits under white. Otherwise the pattern clips and the mean falls short of the colour.
  let keep = 1;
  for (let c = 0; c < 3; c++) {
    const ratios = new Float32Array(TILE * TILE);
    for (let p = 0; p < ratios.length; p++) ratios[p] = flat[p * 3 + c]! / Math.max(1e-6, mean[c]!);
    ratios.sort();
    const bright = ratios[Math.floor(HEADROOM_QUANTILE * (ratios.length - 1))]!;
    if (bright > 1 && target[c]! > 0) keep = Math.min(keep, (255 - target[c]!) / (target[c]! * (bright - 1)));
  }
  const pixels = Buffer.alloc(flat.length);
  for (let i = 0; i < flat.length; i++) {
    const ratio = flat[i]! / Math.max(1e-6, mean[i % 3]!);
    pixels[i] = Math.round(Math.max(0, Math.min(255, target[i % 3]! * (1 + keep * (ratio - 1)))));
  }
  let tile = sharp(pixels, { raw: { width: TILE, height: TILE, channels: 3 } });
  if (quarterTurn) tile = sharp(await tile.rotate(90).raw().toBuffer(), { raw: { width: TILE, height: TILE, channels: 3 } });
  const base = await tile.png().toBuffer();
  const [flop, flip, both] = await Promise.all([sharp(base).flop().toBuffer(), sharp(base).flip().toBuffer(), sharp(base).flip().flop().toBuffer()]);
  const jpeg = await sharp({ create: { width: TILE * 2, height: TILE * 2, channels: 3, background: '#000000' } })
    .composite([
      { input: base, left: 0, top: 0 },
      { input: flop, left: TILE, top: 0 },
      { input: flip, left: 0, top: TILE },
      { input: both, left: TILE, top: TILE },
    ])
    .jpeg({ quality: 86 })
    .toBuffer();
  // The square is `side` of the patch's `patchW` pixels, and the tile holds it twice across.
  return { jpeg, repeat: 2 * width * (side / patchW), photoColour: hex(photoMean) };
}
