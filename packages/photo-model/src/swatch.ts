/**
 * OC-01 — a material's pattern from a photo. A flat patch of the material (wood grain, weave, leather) is cut out,
 * its lighting is evened out, its colour is set to the material's own colour, and it is mirrored into a tile that
 * repeats without a seam. The photo gives the pattern; the colour still comes from the blueprint, so a warm store
 * light or a dim corner does not tint the product.
 */
import sharp from 'sharp';
import { decodePhoto, type DecodedPhoto } from './photos.js';

/** The side of a tile's square in pixels: a wrapped tile is one square, a tile of mirror images two by two. */
export const SWATCH_TILE_PX = 256;
const TILE = SWATCH_TILE_PX;
/** A patch smaller than this in the photo has no pattern worth repeating. */
const MIN_PATCH_PX = 64;
/** The share of a tile's pixels that must stay below white after the colour is set. */
const HEADROOM_QUANTILE = 0.995;

/**
 * How the patch is made to repeat. `mirror`: the patch and its three mirror images, a `2·TILE` square, which repeats
 * without a seam whatever the patch shows, but turns a slanted or V-shaped pattern (a braid, a knit) into large
 * diamonds. `wrap`: the patch itself, `TILE` square, cross-faded towards its edges into itself shifted by half a tile
 * (across, then down: `wrapTile`), so that its edges meet; the pattern keeps its own direction, at the cost of a little blur near the edges.
 */
export type SwatchTiling = 'mirror' | 'wrap';

export interface SwatchTile {
  /** A square JPEG: `2·TILE` for a mirrored tile, `TILE` for a wrapped one. */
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
  photo: Uint8Array,
  rect: readonly [number, number, number, number],
  width: number,
  quarterTurn: boolean,
  colour: string,
  tiling: SwatchTiling = 'mirror',
): Promise<SwatchTile | null> {
  return swatchTileDecoded(await decodePhoto(photo), rect, width, quarterTurn, colour, tiling);
}

/**
 * The square a tile is cut from: the largest square in the middle of the patch `rect` (left, top, right, bottom,
 * normalised) of a photo `w` by `h` pixels, since a tile has one scale in both directions. Null when the patch is too
 * small to hold a pattern worth repeating.
 */
export function swatchSquare(w: number, h: number, rect: readonly [number, number, number, number]): { left: number; top: number; side: number; patchWidth: number } | null {
  const left = Math.round(rect[0] * w);
  const top = Math.round(rect[1] * h);
  const patchW = Math.round(rect[2] * w) - left;
  const patchH = Math.round(rect[3] * h) - top;
  const side = Math.min(patchW, patchH);
  if (side < MIN_PATCH_PX) return null;
  return { left: left + Math.floor((patchW - side) / 2), top: top + Math.floor((patchH - side) / 2), side, patchWidth: patchW };
}

/**
 * Makes a square raster (three channels, `side` pixels a side) repeat without a seam, one direction after the other:
 * across, each pixel is faded towards the raster shifted by half its width (whose own seam lies in the middle, where
 * the fade shows none of it), then the result is faded the same way down. Until 2026-11-15 both fades were one, with
 * a weight that was the product of the two: near the top and bottom edges that showed the shifted copy in full,
 * its seam included, as a hard line down the middle of the tile (and likewise across it near the sides). A line the
 * product does not have (plan rule 19).
 */
export function wrapTile(pixels: Uint8Array, side: number): Buffer {
  const half = side / 2;
  const weight = Float64Array.from({ length: side }, (_, i) => Math.sin((Math.PI * (i + 0.5)) / side));
  const across = new Float64Array(pixels.length);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const at = (y * side + x) * 3;
      const shifted = (y * side + ((x + half) % side)) * 3;
      for (let c = 0; c < 3; c++) across[at + c] = weight[x]! * pixels[at + c]! + (1 - weight[x]!) * pixels[shifted + c]!;
    }
  }
  const out = Buffer.alloc(pixels.length);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const at = (y * side + x) * 3;
      const shifted = (((y + half) % side) * side + x) * 3;
      for (let c = 0; c < 3; c++) out[at + c] = Math.round(weight[y]! * across[at + c]! + (1 - weight[y]!) * across[shifted + c]!);
    }
  }
  return out;
}

/** `swatchTile` on a photo that is already decoded (`decodePhoto`). */
export async function swatchTileDecoded(
  upright: DecodedPhoto,
  rect: readonly [number, number, number, number],
  width: number,
  quarterTurn: boolean,
  colour: string,
  tiling: SwatchTiling = 'mirror',
): Promise<SwatchTile | null> {
  // Raw pixels, three channels whatever the file had: a second JPEG generation here would blur a fine grain.
  const { width: w, height: h, channels } = upright;
  if (channels !== 3) return null;
  const cut = swatchSquare(w, h, rect);
  if (!cut) return null;
  const { side, patchWidth: patchW } = cut;
  const square = sharp(upright.data, { raw: { width: w, height: h, channels: 3 } }).extract({ left: cut.left, top: cut.top, width: side, height: side }).resize(TILE, TILE);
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
  if (tiling === 'wrap') {
    const own = await tile.raw().toBuffer();
    const out = wrapTile(own, TILE);
    const jpeg = await sharp(out, { raw: { width: TILE, height: TILE, channels: 3 } }).jpeg({ quality: 86 }).toBuffer();
    // The tile holds the square once across.
    return { jpeg, repeat: width * (side / patchW), photoColour: hex(photoMean) };
  }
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
