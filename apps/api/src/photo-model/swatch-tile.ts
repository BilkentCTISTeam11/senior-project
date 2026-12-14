/**
 * OC-17 part A4 (spec §7.3): a material's photo texture for the DETAILED engine. The region the agent named (`finish`'s
 * swatch) is cut from the stored photo, its lighting is flattened, and it is made to repeat without a seam by an offset
 * cross-fade: never by mirroring (F0 defect 2: mirror tiling made a diamond pattern on the console top).
 *
 * Two guards, owner-approved after the measurement (spec §17 "A4 as built"), reject a region before anything is made of
 * it, and the material keeps its flat colour:
 *  - SWATCH_COLOUR: the region's mean colour is far from the material's declared colour (CIEDE2000 with kL = 2 above
 *    `SWATCH_MAX_DELTA_E`), or much darker or lighter than it (CIELAB L* apart by more than `SWATCH_MAX_DELTA_L`): Sonnet
 *    once took a blue sofa for a cream chair's swatch, and a dim photo of a light champagne pedestal once passed at 17.2
 *    and made it dark (the texture's colour replaces the material's).
 *  - SWATCH_GLARE: blown highlights (§7: more than 8 % of the pixels with luminance > 0.92 and saturation < 0.08), or a
 *    reflection (on a blurred small copy, more than 8 % of the pixels brighter than its median by 0.25 and less than half
 *    as saturated): a reflective patch once became stripes.
 *
 * Several candidate regions may name one material (`swatchTextureOf`): the first whose whole region passes is used; when none
 * does, the windows inside each region the glare guard refused are searched, and the least reflective window that passes
 * both guards is used (a gloss top's patch that also caught a reflection, or the rug beside it).
 *
 * Pure apart from `sharp` (pinned, `apps/api/package.json`), deterministic, and nothing it makes is stored but the final
 * texture: the crop is made again from the stored photo whenever it is needed.
 */
import sharp from 'sharp';

/** The texture's longest edge in pixels (§7: ≤ 1024 px). */
export const SWATCH_MAX_EDGE = 1024;
/** The share of each side that the offset cross-fade blends away (§7: a 20 % band). */
export const SWATCH_BAND = 0.2;
export const SWATCH_JPEG_QUALITY = 85;
/** §7's glare rule. */
export const SWATCH_GLARE_LUMINANCE = 0.92;
export const SWATCH_GLARE_SATURATION = 0.08;
export const SWATCH_GLARE_MAX_SHARE = 0.08;
/**
 * The reflection rule: a pixel this much brighter than the region's median luminance, at under this share of its median
 * saturation or under `SWATCH_GLARE_SATURATION`, whichever is higher (the floor: on a neutral material, black or grey
 * lacquer, the median saturation is about 0 and a grey reflection band would otherwise never count).
 */
export const SWATCH_REFLECTION_LIFT = 0.25;
export const SWATCH_REFLECTION_DESATURATION = 0.5;
export const SWATCH_REFLECTION_MAX_SHARE = 0.08;
/**
 * The colour guard: CIEDE2000 with the lightness weight kL = 2 (the textile convention, so the photo's exposure counts half),
 * between the region's mean and the material's declared colour, both sRGB. Measured on the real swatches (spec §17, the
 * texture fixes): good wood patches 2.8–8.9, wrong ones 16.0–29.8 (a dim photo of a light pedestal 16.0–19.7, a blue sofa
 * for a cream chair 29.8); 12 lies in the gap. The first coffee-table run accepted 17.2 under the old 20.
 */
export const SWATCH_MAX_DELTA_E = 12;
const SWATCH_DELTA_E_KL = 2;
/**
 * The lightness guard: the region's mean and the declared colour more than this apart in CIELAB L*, either way, whatever
 * the hue. Good patches were within 15.1 (a walnut top lit brighter than its declared colour), wrong ones 30.2–58.7 (a dim
 * pedestal 31.8–40.3, a patch half on the floor for a cream chair 30.2, which the colour guard alone passed at 10.9).
 */
export const SWATCH_MAX_DELTA_L = 22;

/** An 8-bit RGB raster, rows top to bottom. */
export interface RgbImage { data: Uint8Array; width: number; height: number }
export interface SwatchRegion { x0: number; y0: number; x1: number; y1: number }

export type SwatchRefusal = 'SWATCH_GLARE' | 'SWATCH_COLOUR' | 'SWATCH_UNREADABLE';
export type SwatchTexture =
  | {
    ok: true;
    jpeg: Buffer;
    width: number;
    height: number;
    /** Millimetres that one repeat of the texture covers on the product, across and down. */
    repeatMm: [number, number];
    deltaE: number | null;
    /** The region's L* less the declared colour's (negative: the patch is darker); null without a declared colour. */
    deltaL: number | null;
    glare: GlareShares;
    /** Which candidate was used (0 the first), and the part of it, in its photo's pixels (the whole region, or a window). */
    candidate: number;
    region: SwatchRegion;
    /** True when a window inside the candidate was used, not its whole region. */
    window: boolean;
  }
  | { ok: false; code: SwatchRefusal; deltaE: number | null; deltaL: number | null; glare: GlareShares | null };

export interface GlareShares { glare: number; reflection: number }

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const luminance = (r: number, g: number, b: number): number => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
const saturation = (r: number, g: number, b: number): number => {
  const max = Math.max(r, g, b);
  return max === 0 ? 0 : (max - Math.min(r, g, b)) / max;
};

/** Per pixel luminance and HSV saturation of a raster. */
function lumSat(image: RgbImage): { lum: Float32Array; sat: Float32Array } {
  const n = image.width * image.height;
  const lum = new Float32Array(n);
  const sat = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const r = image.data[p * 3]!, g = image.data[p * 3 + 1]!, b = image.data[p * 3 + 2]!;
    lum[p] = luminance(r, g, b);
    sat[p] = saturation(r, g, b);
  }
  return { lum, sat };
}
const median = (values: Float32Array): number => {
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.floor((sorted.length - 1) / 2)]!;
};

/**
 * The shares of blown-highlight pixels (§7's rule, per pixel of `image`) and of reflection pixels. The reflection rule is
 * measured on `lowPass`, a blurred small copy of the region (`glareOf`), so that a fine light pattern on a dark ground (a
 * pinstripe, a weave) averages out and only a broad reflection is left; without it, on `image` itself.
 */
export function glareShares(image: RgbImage, lowPass: RgbImage = image): GlareShares {
  const full = lumSat(image);
  let glare = 0;
  for (let p = 0; p < full.lum.length; p++) if (full.lum[p]! > SWATCH_GLARE_LUMINANCE && full.sat[p]! < SWATCH_GLARE_SATURATION) glare++;
  const low = lowPass === image ? full : lumSat(lowPass);
  const lumMedian = median(low.lum);
  const satMedian = median(low.sat);
  let reflection = 0;
  for (let p = 0; p < low.lum.length; p++) if (low.lum[p]! > lumMedian + SWATCH_REFLECTION_LIFT && low.sat[p]! < Math.max(SWATCH_REFLECTION_DESATURATION * satMedian, SWATCH_GLARE_SATURATION)) reflection++;
  return { glare: glare / full.lum.length, reflection: reflection / low.lum.length };
}

/** The low-pass copy's short side, and its blur (in its own pixels): about σ 1/40 of the region's short side. */
export const SWATCH_LOW_PASS_SIDE = 64;
const SWATCH_LOW_PASS_SIGMA = 1.6;

/** Both guard shares of a region, the reflection rule on its low-pass copy (see `glareShares`). */
export async function glareOf(image: RgbImage): Promise<GlareShares> {
  const k = Math.min(1, SWATCH_LOW_PASS_SIDE / Math.min(image.width, image.height));
  const w = Math.max(1, Math.round(image.width * k)), h = Math.max(1, Math.round(image.height * k));
  const small = await sharp(Buffer.from(image.data), { raw: { width: image.width, height: image.height, channels: 3 } })
    .resize({ width: w, height: h, fit: 'fill', kernel: 'cubic' }).blur(SWATCH_LOW_PASS_SIGMA).raw().toBuffer();
  return glareShares(image, { data: new Uint8Array(small.buffer, small.byteOffset, small.byteLength), width: w, height: h });
}

export const isGlare = (shares: GlareShares): boolean => shares.glare > SWATCH_GLARE_MAX_SHARE || shares.reflection > SWATCH_REFLECTION_MAX_SHARE;

/** The mean colour of a raster, 0–255 per channel (sRGB, as stored). */
export function meanColour(image: RgbImage): [number, number, number] {
  const sum = [0, 0, 0];
  const n = image.width * image.height;
  for (let p = 0; p < n; p++) for (let c = 0; c < 3; c++) sum[c]! += image.data[p * 3 + c]!;
  return [sum[0]! / n, sum[1]! / n, sum[2]! / n];
}

/** A glTF colour factor (linear, 0–1) as sRGB 0–255. */
export function linearToSrgb255(linear: readonly number[]): [number, number, number] {
  const one = (v: number): number => {
    const c = clamp01(v);
    return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  };
  return [one(linear[0]!), one(linear[1]!), one(linear[2]!)];
}

/** sRGB 0–255 to CIELAB (D65). */
export function srgbToLab(rgb: readonly number[]): [number, number, number] {
  const lin = rgb.map((v) => {
    const c = clamp01(v / 255);
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const [r, g, b] = lin as [number, number, number];
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number): number => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** CIEDE2000 (Sharma, Wu and Dalal 2005), with the lightness weight `kL`. */
export function deltaE2000(lab1: readonly number[], lab2: readonly number[], kL = 1): number {
  const [L1, a1, b1] = lab1 as [number, number, number];
  const [L2, a2, b2] = lab2 as [number, number, number];
  const rad = Math.PI / 180;
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
  const Cm = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)));
  const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  const hue = (b: number, a: number): number => {
    if (a === 0 && b === 0) return 0;
    const h = Math.atan2(b, a) / rad;
    return h < 0 ? h + 360 : h;
  };
  const h1p = hue(b1, a1p), h2p = hue(b2, a2p);
  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp / 2) * rad);
  const Lpm = (L1 + L2) / 2;
  const Cpm = (C1p + C2p) / 2;
  let hpm = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) hpm = (h1p + h2p) / 2;
    else hpm = h1p + h2p < 360 ? (h1p + h2p + 360) / 2 : (h1p + h2p - 360) / 2;
  }
  const T = 1 - 0.17 * Math.cos((hpm - 30) * rad) + 0.24 * Math.cos(2 * hpm * rad) + 0.32 * Math.cos((3 * hpm + 6) * rad) - 0.2 * Math.cos((4 * hpm - 63) * rad);
  const dTheta = 30 * Math.exp(-(((hpm - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(Cpm ** 7 / (Cpm ** 7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lpm - 50) ** 2) / Math.sqrt(20 + (Lpm - 50) ** 2);
  const Sc = 1 + 0.045 * Cpm;
  const Sh = 1 + 0.015 * Cpm * T;
  const Rt = -Math.sin(2 * dTheta * rad) * Rc;
  return Math.sqrt((dLp / (kL * Sl)) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2 + Rt * (dCp / Sc) * (dHp / Sh));
}

/** The colour guard's distance between a region's mean and a declared colour, both sRGB 0–255. */
export const swatchDeltaE = (mean: readonly number[], declared: readonly number[]): number =>
  deltaE2000(srgbToLab(mean), srgbToLab(declared), SWATCH_DELTA_E_KL);
/** The lightness guard's difference: the mean's L* less the declared colour's, both sRGB 0–255. */
export const swatchDeltaL = (mean: readonly number[], declared: readonly number[]): number => srgbToLab(mean)[0] - srgbToLab(declared)[0];
/** Whether a region's mean passes both colour guards against a declared colour (none declared: it passes). */
export const colourPasses = (deltaE: number | null, deltaL: number | null): boolean =>
  (deltaE === null || deltaE <= SWATCH_MAX_DELTA_E) && (deltaL === null || Math.abs(deltaL) <= SWATCH_MAX_DELTA_L);

/**
 * Flattens slowly changing light: each pixel divided by the blurred image (`light`, the same size), then scaled back to
 * the region's own mean per channel (§7: "divide by a Gaussian blur, then rescale to the patch mean").
 */
export function flattenLighting(image: RgbImage, light: Uint8Array): RgbImage {
  const n = image.width * image.height;
  const ratio = new Float32Array(n * 3);
  const mean = meanColour(image);
  const ratioMean = [0, 0, 0];
  for (let i = 0; i < n * 3; i++) {
    ratio[i] = image.data[i]! / Math.max(1, light[i]!);
    ratioMean[i % 3]! += ratio[i]! / n;
  }
  const out = new Uint8Array(n * 3);
  for (let i = 0; i < n * 3; i++) out[i] = Math.round(Math.max(0, Math.min(255, (ratio[i]! / Math.max(1e-6, ratioMean[i % 3]!)) * mean[i % 3]!)));
  return { data: out, width: image.width, height: image.height };
}

/**
 * Makes a raster repeat without a seam by an offset cross-fade (§7.3), across and then down. The tile is the raster less a
 * band of `band` of each side; its first `b` columns fade from the columns just past the tile's right edge (which follow
 * its last column in the photo) into the raster's own first columns, so the last column of one repeat meets what
 * followed it in the photo. Everything past the band is the raster itself: the pattern keeps its direction and scale,
 * with no mirror image anywhere (F0's mirror tiling made diamonds).
 */
export function seamlessTile(image: RgbImage, band = SWATCH_BAND): RgbImage {
  return fadeDown(fadeAcross(image, band), band);
}

function fadeAcross(image: RgbImage, band: number): RgbImage {
  const { width: w, height: h, data } = image;
  const b = Math.max(1, Math.round(band * w));
  const t = w - b;
  const out = new Uint8Array(t * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < t; x++) {
      const to = (y * t + x) * 3;
      const own = (y * w + x) * 3;
      if (x >= b) {
        out[to] = data[own]!; out[to + 1] = data[own + 1]!; out[to + 2] = data[own + 2]!;
        continue;
      }
      const alpha = (x + 0.5) / b;
      const past = (y * w + x + t) * 3;
      for (let c = 0; c < 3; c++) out[to + c] = Math.round((1 - alpha) * data[past + c]! + alpha * data[own + c]!);
    }
  }
  return { data: out, width: t, height: h };
}

function fadeDown(image: RgbImage, band: number): RgbImage {
  const { width: w, height: h, data } = image;
  const b = Math.max(1, Math.round(band * h));
  const t = h - b;
  const out = new Uint8Array(w * t * 3);
  for (let y = 0; y < t; y++) {
    const alpha = (y + 0.5) / b;
    for (let x = 0; x < w; x++) {
      const to = (y * w + x) * 3;
      const own = (y * w + x) * 3;
      if (y >= b) {
        out[to] = data[own]!; out[to + 1] = data[own + 1]!; out[to + 2] = data[own + 2]!;
        continue;
      }
      const past = ((y + t) * w + x) * 3;
      for (let c = 0; c < 3; c++) out[to + c] = Math.round((1 - alpha) * data[past + c]! + alpha * data[own + c]!);
    }
  }
  return { data: out, width: w, height: t };
}

/**
 * How well a tile repeats, for tests and the record: the mean absolute step across the repeat's seams (last column to first,
 * last row to first) over the mean step between neighbouring columns and rows inside the tile. About 1 for a seamless tile.
 */
export function seamRatio(tile: RgbImage): { across: number; down: number } {
  const { width: w, height: h, data } = tile;
  const at = (x: number, y: number, c: number): number => data[(y * w + x) * 3 + c]!;
  let seamX = 0, innerX = 0, seamY = 0, innerY = 0;
  for (let y = 0; y < h; y++) for (let c = 0; c < 3; c++) {
    seamX += Math.abs(at(w - 1, y, c) - at(0, y, c));
    for (let x = 0; x < w - 1; x++) innerX += Math.abs(at(x + 1, y, c) - at(x, y, c));
  }
  for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    seamY += Math.abs(at(x, h - 1, c) - at(x, 0, c));
    for (let y = 0; y < h - 1; y++) innerY += Math.abs(at(x, y + 1, c) - at(x, y, c));
  }
  return { across: (seamX / h) / Math.max(1e-6, innerX / (h * (w - 1))), down: (seamY / w) / Math.max(1e-6, innerY / (w * (h - 1))) };
}

/** One candidate region for a material's swatch: its stored photo (null when it could not be read), the region, its real width. */
export interface SwatchCandidate { photo: Uint8Array | null; region: SwatchRegion; widthMm: number }

/** The window sizes searched inside a refused region, as a share of each of its sides, and the step between windows. */
export const SWATCH_WINDOW_SHARES = [0.75, 0.5] as const;
export const SWATCH_WINDOW_STEP = 0.125;
/** A window is never smaller than this in its photo's pixels (the finish tool's own minimum, `AGENT_SWATCH_MIN_PX`). */
export const SWATCH_WINDOW_MIN_PX = 64;

/**
 * The texture of one swatch: the region cut from the stored photo (as `zoom` cuts it), the guards, the flattened light,
 * the seamless tile, a JPEG of at most `maxEdge` px. `declared` is the material's colour as sRGB 0–255, null for none.
 */
export async function swatchTexture(
  photo: Uint8Array, region: SwatchRegion, widthMm: number, declared: readonly number[] | null, maxEdge = SWATCH_MAX_EDGE,
): Promise<SwatchTexture> {
  return swatchTextureOf([{ photo, region, widthMm }], declared, maxEdge);
}

interface Patch { image: RgbImage; region: SwatchRegion; widthMm: number }
interface Verdict { glare: GlareShares; deltaE: number | null; deltaL: number | null; code: SwatchRefusal | null }

/**
 * The texture of a material's swatch from up to three candidates, in the agent's order. The first candidate whose whole
 * region passes both guards is used. When none does, every candidate the glare guard refused is searched for windows
 * (`SWATCH_WINDOW_SHARES` of its sides, every `SWATCH_WINDOW_STEP`, at least `SWATCH_WINDOW_MIN_PX` px a side) and the
 * window that passes both guards with the fewest glare and reflection pixels is used (then the nearest colour, then the
 * larger, then the earlier). A candidate the colour guard refused is not searched: a wrong patch has no right window. When
 * nothing passes, the refusal is the first readable candidate's.
 */
export async function swatchTextureOf(candidates: readonly SwatchCandidate[], declared: readonly number[] | null, maxEdge = SWATCH_MAX_EDGE): Promise<SwatchTexture> {
  const read: { index: number; patch: Patch; verdict: Verdict }[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const patch = candidate.photo ? await readPatch(candidate.photo, candidate.region, candidate.widthMm, maxEdge) : null;
    if (!patch) continue;
    const verdict = await verdictOf(patch.image, declared);
    if (verdict.code === null) return textureOf(patch, verdict, index, false);
    read.push({ index, patch, verdict });
  }
  if (read.length === 0) return { ok: false, code: 'SWATCH_UNREADABLE', deltaE: null, deltaL: null, glare: null };

  let best: { index: number; patch: Patch; verdict: Verdict; score: [number, number, number, number] } | null = null;
  for (const { index, patch, verdict } of read) {
    if (verdict.code !== 'SWATCH_GLARE') continue;
    for (const window of windowsOf(patch)) {
      const found = await verdictOf(window.image, declared);
      if (found.code !== null) continue;
      const score: [number, number, number, number] = [found.glare.glare + found.glare.reflection, found.deltaE ?? 0, -window.image.width * window.image.height, index];
      if (!best || lessThan(score, best.score)) best = { index, patch: window, verdict: found, score };
    }
  }
  if (best) return textureOf(best.patch, best.verdict, best.index, true);
  const first = read[0]!.verdict;
  return { ok: false, code: first.code!, deltaE: first.deltaE, deltaL: first.deltaL, glare: shares(first.glare) };
}

const lessThan = (a: readonly number[], b: readonly number[]): boolean => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! < b[i]!;
  return false;
};
const shares = (glare: GlareShares): GlareShares => ({ glare: round4(glare.glare), reflection: round4(glare.reflection) });

/** The region cut from the photo at the size whose tile (less the band) is at most `maxEdge`, never enlarged; null when it cannot be read. */
async function readPatch(photo: Uint8Array, region: SwatchRegion, widthMm: number, maxEdge: number): Promise<Patch | null> {
  try {
    const left = Math.round(region.x0), top = Math.round(region.y0);
    const width = Math.round(region.x1) - left, height = Math.round(region.y1) - top;
    if (!(width > 0 && height > 0 && widthMm > 0)) return null;
    const scale = Math.min(1, maxEdge / (1 - SWATCH_BAND) / Math.max(width, height));
    const w = Math.max(8, Math.round(width * scale)), h = Math.max(8, Math.round(height * scale));
    const { data, info } = await sharp(photo).extract({ left, top, width, height }).removeAlpha().toColourspace('srgb')
      .resize({ width: w, height: h, fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer({ resolveWithObject: true });
    if (info.channels !== 3) return null;
    return { image: { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height }, region: { x0: left, y0: top, x1: left + width, y1: top + height }, widthMm };
  } catch {
    return null;
  }
}

async function verdictOf(image: RgbImage, declared: readonly number[] | null): Promise<Verdict> {
  const glare = await glareOf(image);
  const mean = meanColour(image);
  const deltaE = declared ? round2(swatchDeltaE(mean, declared)) : null;
  const deltaL = declared ? round2(swatchDeltaL(mean, declared)) : null;
  const code: SwatchRefusal | null = isGlare(glare) ? 'SWATCH_GLARE' : colourPasses(deltaE, deltaL) ? null : 'SWATCH_COLOUR';
  return { glare, deltaE, deltaL, code };
}

/**
 * The windows searched inside a patch, one at a time (each a copy of its pixels), with its region in the photo's pixels
 * and its real width (the same mm per pixel).
 */
export function* windowsOf(patch: Patch): Generator<Patch> {
  const { image, region } = patch;
  const kx = (region.x1 - region.x0) / image.width, ky = (region.y1 - region.y0) / image.height;
  for (const share of SWATCH_WINDOW_SHARES) {
    const w = Math.round(image.width * share), h = Math.round(image.height * share);
    if (w * kx < SWATCH_WINDOW_MIN_PX || h * ky < SWATCH_WINDOW_MIN_PX || w < 8 || h < 8) continue;
    const steps = Math.round((1 - share) / SWATCH_WINDOW_STEP);
    for (let j = 0; j <= steps; j++) {
      for (let i = 0; i <= steps; i++) {
        const x = Math.min(image.width - w, Math.round(image.width * i * SWATCH_WINDOW_STEP));
        const y = Math.min(image.height - h, Math.round(image.height * j * SWATCH_WINDOW_STEP));
        const data = new Uint8Array(w * h * 3);
        for (let row = 0; row < h; row++) data.set(image.data.subarray(((y + row) * image.width + x) * 3, ((y + row) * image.width + x + w) * 3), row * w * 3);
        yield {
          image: { data, width: w, height: h },
          region: { x0: Math.round(region.x0 + x * kx), y0: Math.round(region.y0 + y * ky), x1: Math.round(region.x0 + (x + w) * kx), y1: Math.round(region.y0 + (y + h) * ky) },
          widthMm: (patch.widthMm * w) / image.width,
        };
      }
    }
  }
}

async function textureOf(patch: Patch, verdict: Verdict, candidate: number, window: boolean): Promise<SwatchTexture> {
  const { image } = patch;
  const light = await lightOf(image);
  const tile = seamlessTile(flattenLighting(image, light));
  const jpeg = await sharp(Buffer.from(tile.data), { raw: { width: tile.width, height: tile.height, channels: 3 } }).jpeg({ quality: SWATCH_JPEG_QUALITY }).toBuffer();
  const mmPerPx = patch.widthMm / image.width;
  return {
    ok: true, jpeg, width: tile.width, height: tile.height, repeatMm: [round2(tile.width * mmPerPx), round2(tile.height * mmPerPx)],
    deltaE: verdict.deltaE, deltaL: verdict.deltaL, glare: shares(verdict.glare), candidate, region: patch.region, window,
  };
}

/** The blur a region's light is measured with: σ of a quarter of its short side, in the region's pixels (§7.3). */
export const lightSigma = (image: Pick<RgbImage, 'width' | 'height'>): number => Math.max(0.3, Math.min(image.width, image.height) / 4);
/** Above this σ the blur is made on a smaller copy (σ of 8 px there) and scaled back: a σ of 300 px directly takes seconds. */
const LIGHT_DIRECT_SIGMA = 8;

/** The region's slowly changing light: its Gaussian blur at `lightSigma`, the same size as the region. */
export async function lightOf(image: RgbImage): Promise<Uint8Array> {
  const sigma = lightSigma(image);
  const raw = { raw: { width: image.width, height: image.height, channels: 3 as const } };
  let light: Buffer;
  if (sigma <= LIGHT_DIRECT_SIGMA) {
    light = await sharp(Buffer.from(image.data), raw).blur(sigma).raw().toBuffer();
  } else {
    const k = sigma / LIGHT_DIRECT_SIGMA;
    const w = Math.max(4, Math.round(image.width / k)), h = Math.max(4, Math.round(image.height / k));
    const small = await sharp(Buffer.from(image.data), raw).resize({ width: w, height: h, fit: 'fill', kernel: 'cubic' }).raw().toBuffer();
    const blurred = await sharp(small, { raw: { width: w, height: h, channels: 3 } }).blur(LIGHT_DIRECT_SIGMA * (w / image.width) * k).raw().toBuffer();
    light = await sharp(blurred, { raw: { width: w, height: h, channels: 3 } }).resize({ width: image.width, height: image.height, fit: 'fill', kernel: 'cubic' }).raw().toBuffer();
  }
  return new Uint8Array(light.buffer, light.byteOffset, light.byteLength);
}

const round2 = (v: number): number => Math.round(v * 100) / 100;
const round4 = (v: number): number => Math.round(v * 10_000) / 10_000;
