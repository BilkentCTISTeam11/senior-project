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
import { grainOf, type GrainReading } from './swatch-grain';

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

/**
 * OC-27 step 1 (spec §4.1): the finish's version. `f1` is the finish above, unchanged. `f2` adds B1 (§4.2): a unimodal
 * region passes a wrong-patch guard on its luminance ratio and a hue/chroma guard, and its tile is scaled in linear light
 * so that its mean relative luminance Y is the material's colour's (after pins); and B2 (`agent-finish.ts`, §4.3).
 */
export type FinishVersion = 'f1' | 'f2';
export const FINISH_VERSIONS: readonly FinishVersion[] = ['f1', 'f2'];
/**
 * The f2 wrong-patch guard on region Y ÷ reference Y (spec §4.2 start values; to calibrate before f2 is enabled). The
 * region's Y is the Y of its mean colour, the metric the spec's bounds were set in (the armchair's fabric 3.8x, its wood
 * 4.5x); the per-pixel linear mean reads a textured region 10-15 % higher (4.2x, 5.2x) and is used only for the gain.
 */
export const SWATCH_F2_MIN_Y_RATIO = 0.2;
export const SWATCH_F2_MAX_Y_RATIO = 5;
/** The f2 hue/chroma guard: CIEDE2000 with kL = 4 (lightness counts a quarter: normalisation corrects it), start ≤ 12. */
export const SWATCH_F2_MAX_DELTA_E = 12;
export const SWATCH_F2_DELTA_E_KL = 4;
/**
 * The bimodal test (spec §4.2 "Multi-colour fabric"): two luminance clusters of a low-pass copy, each at least this share of
 * its pixels, at least `SWATCH_BIMODAL_MIN_SEPARATION` L* apart and separated by Fisher's ratio
 * (μ₂ − μ₁)² ÷ (σ₁² + σ₂²) ≥ `SWATCH_BIMODAL_MIN_FISHER`. A threshold always splits a region in two; the ratio is about 3.5
 * for one normal cluster and 6 for an even spread (a lighting gradient), so 8 asks for two clusters with a gap between them.
 * The low-pass copy (`SWATCH_BIMODAL_SIDE` px on its short side, σ `SWATCH_BIMODAL_SIGMA` px there) keeps stripes, tweed
 * flecks and a patch half on the floor, and averages away a weave's fine light and dark threads.
 */
export const SWATCH_BIMODAL_MIN_SHARE = 0.2;
export const SWATCH_BIMODAL_MIN_SEPARATION = 10;
export const SWATCH_BIMODAL_MIN_FISHER = 8;
export const SWATCH_BIMODAL_SIDE = 128;
const SWATCH_BIMODAL_SIGMA = 1.6;
/** B1's clipping rule: when brightening, at most this share of the pixels may clip in any channel; the gain is capped there. */
export const SWATCH_CLIP_MAX_SHARE = 0.01;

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
    /** OC-27 B1, `f2` only: the guards' values and the normalisation of the tile. */
    normalise?: SwatchNormalisation;
    /** OC-27 B2, `f2` only: the streak direction measured on the flattened region (`swatch-grain.ts`). */
    grain?: GrainReading;
  }
  | { ok: false; code: SwatchRefusal; deltaE: number | null; deltaL: number | null; glare: GlareShares | null; normalise?: SwatchNormalisation };

export interface GlareShares { glare: number; reflection: number }

/**
 * OC-27 B1 (`f2`): what the guards measured and what the normalisation did, closed numbers only. `bimodal`: the region is two
 * luminance clusters, so the f1 guards held it and it was not normalised. `yRatio`: region Y ÷ reference Y (the Y of the region's mean colour, as the guard's bounds; the gain is on the tile's per-pixel linear mean).
 * `deltaE4`: CIEDE2000 with kL = 4 against the reference. `gain`: the factor on the tile's linear RGB (null: not normalised).
 * `clipped`: the share of the tile's pixels clipped in some channel after the gain. `capped`: the gain was capped at the
 * clipping rule. Without a reference colour every value is null and nothing is normalised.
 */
export interface SwatchNormalisation {
  bimodal: boolean;
  yRatio: number | null;
  deltaE4: number | null;
  gain: number | null;
  clipped: number | null;
  capped: boolean;
}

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

// --------------------------------------------------------------------------------------- OC-27 B1 (`f2`): linear light

/** sRGB 8-bit to linear light, per value (the sRGB EOTF), as a table: the same numbers every time. */
const SRGB_TO_LINEAR = Float64Array.from({ length: 256 }, (_, v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
/** Linear light (clamped to 0–1) to an sRGB 8-bit value. */
const linearToByte = (v: number): number => {
  const c = clamp01(v);
  return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
};
/** Relative luminance Y of linear RGB (the D65 row `srgbToLab` uses). */
const yOfLinear = (r: number, g: number, b: number): number => 0.2126729 * r + 0.7151522 * g + 0.072175 * b;

/** The relative luminance Y of one sRGB colour, 0–255 per channel (a declared colour may be fractional). */
export function luminanceYOf(srgb: readonly number[]): number {
  const lin = srgb.map((v) => {
    const c = clamp01(v / 255);
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return yOfLinear(lin[0]!, lin[1]!, lin[2]!);
}

/** The mean relative luminance Y of a raster, per pixel in linear light (not the Y of its encoded mean colour). */
export function meanLuminanceY(image: RgbImage): number {
  const n = image.width * image.height;
  let sum = 0;
  for (let p = 0; p < n; p++) sum += yOfLinear(SRGB_TO_LINEAR[image.data[p * 3]!]!, SRGB_TO_LINEAR[image.data[p * 3 + 1]!]!, SRGB_TO_LINEAR[image.data[p * 3 + 2]!]!);
  return n > 0 ? sum / n : 0;
}

/** The f2 hue/chroma guard's distance (kL = 4) between a region's mean and a reference colour, both sRGB 0–255. */
export const swatchDeltaE4 = (mean: readonly number[], reference: readonly number[]): number =>
  deltaE2000(srgbToLab(mean), srgbToLab(reference), SWATCH_F2_DELTA_E_KL);
/** Whether the f2 guards pass a unimodal region (its Y ratio and its kL = 4 distance; no reference: it passes). */
export const f2ColourPasses = (yRatio: number | null, deltaE4: number | null): boolean =>
  (yRatio === null || (yRatio >= SWATCH_F2_MIN_Y_RATIO && yRatio <= SWATCH_F2_MAX_Y_RATIO)) && (deltaE4 === null || deltaE4 <= SWATCH_F2_MAX_DELTA_E);

/** L* of every pixel of a raster (from its relative luminance). */
function lightnessOf(image: RgbImage): Float64Array {
  const n = image.width * image.height;
  const out = new Float64Array(n);
  for (let p = 0; p < n; p++) {
    const y = yOfLinear(SRGB_TO_LINEAR[image.data[p * 3]!]!, SRGB_TO_LINEAR[image.data[p * 3 + 1]!]!, SRGB_TO_LINEAR[image.data[p * 3 + 2]!]!);
    out[p] = 116 * (y > 216 / 24389 ? Math.cbrt(y) : (24389 / 27 * y + 16) / 116) - 16;
  }
  return out;
}

/**
 * The bimodal test of a raster's lightness values: Otsu's threshold (on 0.5 L* bins) splits them in two; they are two
 * clusters when each side holds at least `SWATCH_BIMODAL_MIN_SHARE`, the sides' means are at least
 * `SWATCH_BIMODAL_MIN_SEPARATION` L* apart, and Fisher's ratio is at least `SWATCH_BIMODAL_MIN_FISHER`. Returns the split too.
 */
export function bimodalSplit(lightness: Float64Array): { bimodal: boolean; shares: [number, number]; means: [number, number]; fisher: number } {
  const bins = 201;
  const hist = new Float64Array(bins);
  for (const l of lightness) hist[Math.max(0, Math.min(bins - 1, Math.round(l * 2)))]! += 1;
  const n = lightness.length;
  let total = 0;
  for (let i = 0; i < bins; i++) total += i * hist[i]!;
  let weight = 0, sum = 0, best = -1, threshold = 0;
  for (let i = 0; i < bins - 1; i++) {
    weight += hist[i]!;
    sum += i * hist[i]!;
    if (weight === 0 || weight === n) continue;
    const m0 = sum / weight, m1 = (total - sum) / (n - weight);
    const between = weight * (n - weight) * (m0 - m1) ** 2;
    if (between > best) { best = between; threshold = i; }
  }
  const stats = [[0, 0, 0], [0, 0, 0]] as [number, number, number][];
  for (const l of lightness) {
    const side = stats[Math.round(l * 2) <= threshold ? 0 : 1]!;
    side[0] += 1; side[1] += l; side[2] += l * l;
  }
  const mean = (s: [number, number, number]): number => (s[0] > 0 ? s[1] / s[0] : 0);
  const variance = (s: [number, number, number]): number => (s[0] > 0 ? Math.max(0, s[2] / s[0] - mean(s) ** 2) : 0);
  const shares: [number, number] = [n > 0 ? stats[0]![0] / n : 0, n > 0 ? stats[1]![0] / n : 0];
  const means: [number, number] = [mean(stats[0]!), mean(stats[1]!)];
  const fisher = (means[1] - means[0]) ** 2 / Math.max(1e-9, variance(stats[0]!) + variance(stats[1]!));
  const bimodal = Math.min(...shares) >= SWATCH_BIMODAL_MIN_SHARE && means[1] - means[0] >= SWATCH_BIMODAL_MIN_SEPARATION && fisher >= SWATCH_BIMODAL_MIN_FISHER;
  return { bimodal, shares, means, fisher };
}

/** Whether a region is two luminance clusters (spec §4.2), measured on its low-pass copy (see `SWATCH_BIMODAL_SIDE`). */
export async function isBimodal(image: RgbImage): Promise<boolean> {
  const k = Math.min(1, SWATCH_BIMODAL_SIDE / Math.min(image.width, image.height));
  const w = Math.max(1, Math.round(image.width * k)), h = Math.max(1, Math.round(image.height * k));
  const small = await sharp(Buffer.from(image.data), { raw: { width: image.width, height: image.height, channels: 3 } })
    .resize({ width: w, height: h, fit: 'fill', kernel: 'cubic' }).blur(SWATCH_BIMODAL_SIGMA).raw().toBuffer();
  return bimodalSplit(lightnessOf({ data: new Uint8Array(small.buffer, small.byteOffset, small.byteLength), width: w, height: h })).bimodal;
}

/**
 * OC-27 B1 (spec §4.2 "Where", "Clipping"): the tile scaled in linear light so that its mean relative luminance Y is
 * `referenceY`; hue and chroma are the tile's own (every channel takes the same gain). When brightening, the gain is capped
 * where more than `SWATCH_CLIP_MAX_SHARE` of the pixels would clip in some channel. Decoded, scaled and encoded once.
 */
export function normaliseLuminance(tile: RgbImage, referenceY: number): { image: RgbImage; gain: number; clipped: number; capped: boolean } {
  const n = tile.width * tile.height;
  const meanY = meanLuminanceY(tile);
  if (!(meanY > 0) || !(referenceY > 0) || n === 0) return { image: tile, gain: 1, clipped: 0, capped: false };
  let gain = referenceY / meanY;
  let capped = false;
  const peak = new Float64Array(n);
  for (let p = 0; p < n; p++) peak[p] = Math.max(SRGB_TO_LINEAR[tile.data[p * 3]!]!, SRGB_TO_LINEAR[tile.data[p * 3 + 1]!]!, SRGB_TO_LINEAR[tile.data[p * 3 + 2]!]!);
  if (gain > 1) {
    // The largest peak with at most the allowed share of the pixels above it: past 1 ÷ that, more of them would clip.
    const sorted = Float64Array.from(peak).sort();
    const q = sorted[Math.max(0, n - 1 - Math.floor(SWATCH_CLIP_MAX_SHARE * n))]!;
    if (q > 0 && gain > 1 / q) {
      gain = Math.max(1, 1 / q);
      capped = true;
    }
  }
  const out = new Uint8Array(n * 3);
  let clipped = 0;
  for (let p = 0; p < n; p++) {
    if (peak[p]! * gain > 1) clipped++;
    for (let c = 0; c < 3; c++) out[p * 3 + c] = linearToByte(SRGB_TO_LINEAR[tile.data[p * 3 + c]!]! * gain);
  }
  return { image: { data: out, width: tile.width, height: tile.height }, gain, clipped: clipped / n, capped };
}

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
  photo: Uint8Array, region: SwatchRegion, widthMm: number, declared: readonly number[] | null, maxEdge = SWATCH_MAX_EDGE, finish: FinishVersion = 'f1',
): Promise<SwatchTexture> {
  return swatchTextureOf([{ photo, region, widthMm }], declared, maxEdge, finish);
}

interface Patch { image: RgbImage; region: SwatchRegion; widthMm: number }
interface Verdict { glare: GlareShares; deltaE: number | null; deltaL: number | null; code: SwatchRefusal | null; normalise?: SwatchNormalisation }

/**
 * The texture of a material's swatch from up to three candidates, in the agent's order. The first candidate whose whole
 * region passes both guards is used. When none does, every candidate the glare guard refused is searched for windows
 * (`SWATCH_WINDOW_SHARES` of its sides, every `SWATCH_WINDOW_STEP`, at least `SWATCH_WINDOW_MIN_PX` px a side) and the
 * window that passes both guards with the fewest glare and reflection pixels is used (then the nearest colour, then the
 * larger, then the earlier). A candidate the colour guard refused is not searched: a wrong patch has no right window. When
 * nothing passes, the refusal is the first readable candidate's.
 *
 * OC-27 step 1: `finish` `f2` holds a unimodal region to the f2 guards and normalises its tile (B1, `verdictOf`,
 * `textureOf`) and measures its grain (B2); `f1` (the default) is the code as it was.
 */
export async function swatchTextureOf(candidates: readonly SwatchCandidate[], declared: readonly number[] | null, maxEdge = SWATCH_MAX_EDGE, finish: FinishVersion = 'f1'): Promise<SwatchTexture> {
  const read: { index: number; patch: Patch; verdict: Verdict }[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const patch = candidate.photo ? await readPatch(candidate.photo, candidate.region, candidate.widthMm, maxEdge) : null;
    if (!patch) continue;
    const verdict = await verdictOf(patch.image, declared, finish);
    if (verdict.code === null) return textureOf(patch, verdict, index, false, finish, declared);
    read.push({ index, patch, verdict });
  }
  if (read.length === 0) return { ok: false, code: 'SWATCH_UNREADABLE', deltaE: null, deltaL: null, glare: null };

  let best: { index: number; patch: Patch; verdict: Verdict; score: [number, number, number, number] } | null = null;
  for (const { index, patch, verdict } of read) {
    if (verdict.code !== 'SWATCH_GLARE') continue;
    for (const window of windowsOf(patch)) {
      const found = await verdictOf(window.image, declared, finish);
      if (found.code !== null) continue;
      const score: [number, number, number, number] = [found.glare.glare + found.glare.reflection, found.deltaE ?? 0, -window.image.width * window.image.height, index];
      if (!best || lessThan(score, best.score)) best = { index, patch: window, verdict: found, score };
    }
  }
  if (best) return textureOf(best.patch, best.verdict, best.index, true, finish, declared);
  const first = read[0]!.verdict;
  return { ok: false, code: first.code!, deltaE: first.deltaE, deltaL: first.deltaL, glare: shares(first.glare), ...(first.normalise ? { normalise: first.normalise } : {}) };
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

async function verdictOf(image: RgbImage, declared: readonly number[] | null, finish: FinishVersion = 'f1'): Promise<Verdict> {
  const glare = await glareOf(image);
  const mean = meanColour(image);
  const deltaE = declared ? round2(swatchDeltaE(mean, declared)) : null;
  const deltaL = declared ? round2(swatchDeltaL(mean, declared)) : null;
  if (finish !== 'f2') {
    const code: SwatchRefusal | null = isGlare(glare) ? 'SWATCH_GLARE' : colourPasses(deltaE, deltaL) ? null : 'SWATCH_COLOUR';
    return { glare, deltaE, deltaL, code };
  }
  // OC-27 B1 (spec §4.2 "Guards"): a bimodal region keeps the f1 guards and is not normalised; a unimodal one is held to its
  // luminance ratio (a wrong patch) and its hue and chroma (kL = 4), before it is normalised (after, a lightness guard would
  // pass by construction). Both on the region's mean colour as cut (the metric of the spec's bounds, `SWATCH_F2_MIN_Y_RATIO`).
  const bimodal = declared ? await isBimodal(image) : false;
  const yRatio = declared ? round4(luminanceYOf(mean) / Math.max(1e-9, luminanceYOf(declared))) : null;
  const deltaE4 = declared ? round2(swatchDeltaE4(mean, declared)) : null;
  const passes = bimodal ? colourPasses(deltaE, deltaL) : f2ColourPasses(yRatio, deltaE4);
  const code: SwatchRefusal | null = isGlare(glare) ? 'SWATCH_GLARE' : passes ? null : 'SWATCH_COLOUR';
  return { glare, deltaE, deltaL, code, normalise: { bimodal, yRatio, deltaE4, gain: null, clipped: null, capped: false } };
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

/**
 * The tile of an accepted patch. OC-27 step 1 (`f2`): the grain is measured on the flattened region before the cross-fade
 * (its band and seams add 0°/90° energy, spec §4.3), and a unimodal region's tile is normalised to the reference's Y in
 * linear light after the cross-fade, so the texture as stored has the reference's mean Y (B1, spec §4.2), then encoded.
 */
async function textureOf(patch: Patch, verdict: Verdict, candidate: number, window: boolean, finish: FinishVersion = 'f1', declared: readonly number[] | null = null): Promise<SwatchTexture> {
  const { image } = patch;
  const light = await lightOf(image);
  const flat = flattenLighting(image, light);
  const grain = finish === 'f2' ? grainOf(flat) : undefined;
  let tile = seamlessTile(flat);
  let normalise = verdict.normalise;
  if (finish === 'f2' && declared && normalise && !normalise.bimodal) {
    const scaled = normaliseLuminance(tile, luminanceYOf(declared));
    tile = scaled.image;
    normalise = { ...normalise, gain: round4(scaled.gain), clipped: round4(scaled.clipped), capped: scaled.capped };
  }
  const jpeg = await sharp(Buffer.from(tile.data), { raw: { width: tile.width, height: tile.height, channels: 3 } }).jpeg({ quality: SWATCH_JPEG_QUALITY }).toBuffer();
  const mmPerPx = patch.widthMm / image.width;
  return {
    ok: true, jpeg, width: tile.width, height: tile.height, repeatMm: [round2(tile.width * mmPerPx), round2(tile.height * mmPerPx)],
    deltaE: verdict.deltaE, deltaL: verdict.deltaL, glare: shares(verdict.glare), candidate, region: patch.region, window,
    ...(normalise ? { normalise } : {}), ...(grain ? { grain } : {}),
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
