/**
 * OC-30 step 1 (finish `f4`, spec "Step 1 specification" S6): a library material's colour map tinted to a photo colour, in
 * linear light. Pure apart from `sharp` (decode, blur, encode); deterministic for the same bytes and inputs.
 *
 *  - `tintGain`: out = target × ratio, ratio = (1 − k)·(Y / Ȳ) + k·(c / c̄), with k the row's chroma-keep. Hue-move rule: when
 *    the per-channel gains target / c̄ are far apart (max / min = spread), k falls linearly from its value at spread 1.5 to 0
 *    at 3, since a large hue move amplifies the weak channel's noise (C §4.1: `coated_pine`'s blue gain 105). Contrast:
 *    ratio^γ (`contrastGamma`). Two passes then set each channel's mean to the target. A clipped share over
 *    `TINT_CLIP_MAX_SHARE` lowers the target's luminance (×`TINT_CLIP_STEP`, at most `TINT_CLIP_STEPS` times; recorded).
 *  - `tintTwoPoint` (veined stone): the asset's luminance between its median and 99.5th percentile maps base → vein (t^1.2).
 *  - `twoPointBase`: the base is the reference with its L* clamped to the row's band (a glossy dark surface measures the room's
 *    reflection, C §4.1).
 *  - `logContrast`: the standard deviation of ln(luminance) after a wide low-pass (the spike's measure; flat renders read
 *    0.012–0.015, library materials 0.04–0.21).
 */
import type { LibraryClass } from './library-material';
import sharp from 'sharp';

/** The JPEG qualities of the runtime maps (C §2.3, measured in the spike). */
export const LIBRARY_COLOUR_QUALITY = 85;
export const LIBRARY_NORMAL_QUALITY = 85;
export const LIBRARY_MR_QUALITY = 82;
/** The contrast exponent's bounds (C §4.1: M49 oak 0.68, M60 oak 0.73). */
export const CONTRAST_GAMMA_MIN = 0.35;
export const CONTRAST_GAMMA_MAX = 1.1;
/** The hue-move rule: chroma-keep is kept fully up to this gain spread … */
export const HUE_MOVE_FULL = 1.5;
/** … and is 0 from this one. */
export const HUE_MOVE_ZERO = 3;
/** The share of channel values allowed to clip at 1 before the target's luminance is lowered. */
export const TINT_CLIP_MAX_SHARE = 0.01;
export const TINT_CLIP_STEP = 0.97;
export const TINT_CLIP_STEPS = 20;
/** Two-point: the luminance percentiles mapped to base and vein, and the curve's exponent. */
export const TWO_POINT_LOW = 0.5;
export const TWO_POINT_HIGH = 0.995;
export const TWO_POINT_EXPONENT = 1.2;

export const SRGB8_TO_LINEAR = Float64Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const encode = (v: number): number => {
  const c = Math.min(1, Math.max(0, v));
  return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
};
/** Relative luminance of linear RGB (D65, as `swatch-tile.ts`). */
export const yOf = (r: number, g: number, b: number): number => 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
const round4 = (v: number): number => Math.round(v * 10_000) / 10_000;

/** A colour map in linear light, three channels. */
export interface LinearImage { data: Float64Array; width: number; height: number }

/** Decodes an image, fitted inside `edge` (never enlarged), to linear RGB. */
export async function decodeLinear(bytes: Uint8Array, edge: number): Promise<LinearImage> {
  const { data, info } = await sharp(bytes).resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
    .removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const out = new Float64Array(info.width * info.height * 3);
  for (let i = 0; i < out.length; i++) out[i] = SRGB8_TO_LINEAR[data[i]!]!;
  return { data: out, width: info.width, height: info.height };
}

/** The per-channel mean of a linear image. */
export function meanOf(image: LinearImage): [number, number, number] {
  const n = image.width * image.height;
  const sum = [0, 0, 0];
  for (let p = 0; p < n; p++) for (let c = 0; c < 3; c++) sum[c]! += image.data[p * 3 + c]!;
  return n > 0 ? [sum[0]! / n, sum[1]! / n, sum[2]! / n] : [0, 0, 0];
}

/** The contrast exponent: photo contrast over asset contrast, clamped; 1 when either is unknown or not positive. */
export function contrastGamma(photo: number | null, asset: number | null): number {
  if (photo === null || asset === null || !(photo > 0) || !(asset > 0)) return 1;
  return Math.min(CONTRAST_GAMMA_MAX, Math.max(CONTRAST_GAMMA_MIN, photo / asset));
}

/** The hue-move rule: chroma-keep `k` after the gains' spread (max / min). */
export function hueMoveKeep(k: number, gains: readonly number[]): { keep: number; spread: number } {
  const finite = gains.filter((g) => Number.isFinite(g) && g > 0);
  const spread = finite.length === 3 ? Math.max(...finite) / Math.min(...finite) : Infinity;
  const factor = Number.isFinite(spread) ? Math.min(1, Math.max(0, (HUE_MOVE_ZERO - spread) / (HUE_MOVE_ZERO - HUE_MOVE_FULL))) : 0;
  return { keep: k * factor, spread };
}

export interface GainTint {
  /** sRGB bytes, three channels, the image's size. */
  srgb: Uint8Array;
  width: number;
  height: number;
  /** The target after the clip limit (linear). */
  target: [number, number, number];
  sourceMean: [number, number, number];
  gains: [number, number, number];
  gainSpread: number;
  chromaKeep: number;
  gamma: number;
  /** Share of channel values clipped at 1 in the result. */
  clipped: number;
  /** How many clip-limit steps were taken (γ lowered first, then the target's luminance; 0: none). */
  clipSteps: number;
}

/** See the file's comment. `target` linear; `chromaKeep` the row's; `gamma` from `contrastGamma`. */
export function tintGain(image: LinearImage, target: readonly [number, number, number], chromaKeep: number, gamma = 1): GainTint {
  const n = image.width * image.height;
  const mean = meanOf(image);
  const meanY = yOf(mean[0], mean[1], mean[2]);
  const gains = target.map((v, c) => v / mean[c]!) as [number, number, number];
  const { keep, spread } = hueMoveKeep(chromaKeep, gains);
  // The base ratio map (luminance detail and the kept own colour); the contrast exponent is applied per try.
  const base = new Float64Array(n * 3);
  for (let p = 0; p < n; p++) {
    const y = meanY > 0 ? yOf(image.data[p * 3]!, image.data[p * 3 + 1]!, image.data[p * 3 + 2]!) / meanY : 1;
    for (let c = 0; c < 3; c++) {
      const own = mean[c]! > 0 ? image.data[p * 3 + c]! / mean[c]! : 1;
      base[p * 3 + c] = Math.max(0, (1 - keep) * y + keep * own);
    }
  }
  const ratio = new Float64Array(n * 3);
  const out = new Uint8Array(n * 3);
  let aim = [...target] as [number, number, number];
  let clipped = 0;
  let steps = 0;
  // Architect A10: over the clip limit, the contrast is lowered first (towards CONTRAST_GAMMA_MIN), the luminance last.
  let g = gamma;
  for (;;) {
    for (let i = 0; i < n * 3; i++) ratio[i] = g === 1 ? base[i]! : base[i]! ** g;
    let scale = [1, 1, 1];
    for (let pass = 0; pass < 2; pass++) {
      const sum = [0, 0, 0];
      clipped = 0;
      for (let i = 0; i < n * 3; i++) {
        const c = i % 3;
        let v = aim[c]! * ratio[i]! * scale[c]!;
        if (v > 1) { v = 1; clipped++; }
        sum[c]! += v;
        out[i] = encode(v);
      }
      scale = scale.map((s, c) => (sum[c]! > 0 ? (s * aim[c]!) / (sum[c]! / n) : s));
    }
    if (clipped / (n * 3) <= TINT_CLIP_MAX_SHARE || steps >= TINT_CLIP_STEPS) break;
    if (g > CONTRAST_GAMMA_MIN + 1e-9) g = Math.max(CONTRAST_GAMMA_MIN, g - 0.15);
    else aim = aim.map((v) => v * TINT_CLIP_STEP) as [number, number, number];
    steps++;
  }
  return {
    srgb: out, width: image.width, height: image.height, target: aim.map(round4) as [number, number, number],
    sourceMean: mean.map(round4) as [number, number, number], gains: gains.map((g) => Math.round(g * 1000) / 1000) as [number, number, number],
    gainSpread: Number.isFinite(spread) ? Math.round(spread * 1000) / 1000 : -1, chromaKeep: round4(keep), gamma: round4(g),
    clipped: round4(clipped / (n * 3)), clipSteps: steps,
  };
}

export type VeinPolarity = 'LIGHT' | 'DARK';
/**
 * See the file's comment. `base` and `vein` linear. Architect A3: `LIGHT` veins (black marble) lie above the median and map
 * median → 99.5th percentile; `DARK` veins (white marble) lie below it and map median → 0.5th percentile. The base side keeps
 * its own variation (base × Y / Y_median, at most 1).
 */
export function tintTwoPoint(image: LinearImage, base: readonly number[], vein: readonly number[], polarity: VeinPolarity = 'LIGHT'): { srgb: Uint8Array; width: number; height: number } {
  const n = image.width * image.height;
  const ys = new Float64Array(n);
  for (let p = 0; p < n; p++) ys[p] = yOf(image.data[p * 3]!, image.data[p * 3 + 1]!, image.data[p * 3 + 2]!);
  const sorted = Float64Array.from(ys).sort();
  const at = (q: number): number => sorted[Math.min(n - 1, Math.max(0, Math.floor(n * q)))]!;
  const median = at(TWO_POINT_LOW);
  const end = polarity === 'LIGHT' ? at(TWO_POINT_HIGH) : at(1 - TWO_POINT_HIGH);
  const span = end - median;
  const out = new Uint8Array(n * 3);
  for (let p = 0; p < n; p++) {
    const y = ys[p]!;
    const onVeinSide = polarity === 'LIGHT' ? y > median : y < median;
    const t = onVeinSide && Math.abs(span) > 1e-6 ? Math.min(1, Math.max(0, (y - median) / span)) ** TWO_POINT_EXPONENT : 0;
    // The base side keeps its own variation (`encode` clamps at 1), both polarities (review item 3).
    const k = !onVeinSide && median > 0 ? y / median : 1;
    for (let c = 0; c < 3; c++) out[p * 3 + c] = encode(base[c]! * k + (vein[c]! - base[c]! * k) * t);
  }
  return { srgb: out, width: image.width, height: image.height };
}

// ------------------------------------------------------------------------------------------------ Lab (D65), linear RGB

/** Linear RGB to CIELAB (D65), unclamped input clamped to 0–1 (as `swatch-tile.ts`'s `linearToLab`). */
export function linearToLabExact(linear: readonly number[]): [number, number, number] {
  const [r, g, b] = linear.map((v) => Math.min(1, Math.max(0, v))) as [number, number, number];
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number): number => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}
/** CIELAB (D65) to linear RGB, clamped to 0–1. */
export function labToLinear(lab: readonly number[]): [number, number, number] {
  const fy = (lab[0]! + 16) / 116, fx = fy + lab[1]! / 500, fz = fy - lab[2]! / 200;
  const inv = (t: number): number => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
  const x = inv(fx) * 0.95047, y = inv(fy), z = inv(fz) * 1.08883;
  const r = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const g = -0.969266 * x + 1.8760108 * y + 0.041556 * z;
  const b = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
  return [r, g, b].map((v) => Math.min(1, Math.max(0, v))) as [number, number, number];
}

/** Two-point base: the reference with its L* clamped to `band` (recorded whether it moved). */
export function twoPointBase(reference: readonly number[], band: readonly [number, number]): { base: [number, number, number]; clamped: boolean } {
  const lab = linearToLabExact(reference);
  const l = Math.min(band[1], Math.max(band[0], lab[0]));
  if (l === lab[0]) return { base: [reference[0]!, reference[1]!, reference[2]!], clamped: false };
  return { base: labToLinear([l, lab[1], lab[2]]), clamped: true };
}

// ------------------------------------------------------------------------------------------------------------ contrast

/** See the file's comment: of an encoded image (optionally one region of it), at most 256 px on its longer side. */
export async function logContrast(bytes: Uint8Array, box?: { x0: number; y0: number; x1: number; y1: number }): Promise<number> {
  let img = sharp(bytes);
  if (box) img = sharp(await img.extract({ left: box.x0, top: box.y0, width: box.x1 - box.x0, height: box.y1 - box.y0 }).toBuffer());
  const { data, info } = await img.removeAlpha().toColourspace('srgb').resize({ width: 256, height: 256, fit: 'inside', withoutEnlargement: true })
    .raw().toBuffer({ resolveWithObject: true });
  return logContrastOfRgb(data, info.width, info.height);
}

/** `logContrast` of raw sRGB pixels (three channels); `mask` keeps only the pixels it marks (the low-pass still sees all). */
export async function logContrastOfRgb(data: Uint8Array, width: number, height: number, mask?: Uint8Array): Promise<number> {
  const n = width * height;
  const ly = new Float64Array(n);
  let lo = Infinity, hi = -Infinity;
  for (let p = 0; p < n; p++) {
    const v = Math.log(Math.max(1e-3, yOf(SRGB8_TO_LINEAR[data[p * 3]!]!, SRGB8_TO_LINEAR[data[p * 3 + 1]!]!, SRGB8_TO_LINEAR[data[p * 3 + 2]!]!)));
    ly[p] = v;
    if (!mask || mask[p]) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  }
  if (!(hi > lo)) return 0;
  const grey = Buffer.alloc(n);
  for (let p = 0; p < n; p++) grey[p] = Math.round((Math.min(hi, Math.max(lo, ly[p]!)) - lo) / (hi - lo) * 255);
  const blur = await sharp(grey, { raw: { width, height, channels: 1 } }).blur(Math.max(2, Math.min(width, height) / 4)).raw().toBuffer();
  let s = 0, s2 = 0, m = 0;
  for (let p = 0; p < n; p++) {
    if (mask && !mask[p]) continue;
    const d = ly[p]! - ((blur[p]! / 255) * (hi - lo) + lo);
    s += d; s2 += d * d; m++;
  }
  return m > 0 ? round4(Math.sqrt(Math.max(0, s2 / m - (s / m) ** 2))) : 0;
}

/** OC-34 (R13): a product is looked at from two or three metres: a pixel is then this many millimetres of it. */
export const VIEW_MM = 4;
/** What is much wider than a thread is a fold or a shade: this low-pass (sigma) keeps 9/10 of a 30 mm pattern and 1/5 of a 100 mm fold. */
const VIEW_SIGMA_MM = 10;
/**
 * The pattern that is left at `VIEW_MM`, of raw sRGB pixels that are `mm` millimetres each: the standard deviation of ln Y over its low-pass.
 * Contrast hangs on the size it is read at: a thread that is clear in a tile of 0.3 mm a pixel is an even tone from across the room. Null: too
 * small a piece, or coarser than that already. Not `logContrastOfRgb`, whose low-pass reads a blur of three channels as one: it lets shade
 * through, and the pinned versions and the signatures stand on its numbers.
 */
export async function viewContrast(data: Uint8Array, width: number, height: number, mm: number): Promise<number | null> {
  const w = Math.round((width * mm) / VIEW_MM), h = Math.round((height * mm) / VIEW_MM);
  if (!(mm > 0) || mm > VIEW_MM || Math.min(w, h) < 8) return null;
  const small = await sharp(data, { raw: { width, height, channels: 3 } }).resize({ width: w, height: h, fit: 'fill', kernel: 'linear' }).raw().toBuffer();
  const ln = Float64Array.from({ length: w * h }, (_v, p) => Math.log(Math.max(1e-3, yOf(SRGB8_TO_LINEAR[small[p * 3]!]!, SRGB8_TO_LINEAR[small[p * 3 + 1]!]!, SRGB8_TO_LINEAR[small[p * 3 + 2]!]!))));
  const low = blurred(blurred(ln, w, h, VIEW_SIGMA_MM / VIEW_MM), h, w, VIEW_SIGMA_MM / VIEW_MM);
  let sum = 0, squares = 0;
  for (let p = 0; p < ln.length; p++) { const d = ln[p]! - low[p]!; sum += d; squares += d * d; }
  return round4(Math.sqrt(Math.max(0, squares / ln.length - (sum / ln.length) ** 2)));
}
/** A Gaussian along the rows, its weights renewed at the edges; returned turned, so that two of them blur both ways. */
function blurred(from: Float64Array, w: number, h: number, sigma: number): Float64Array {
  const reach = Math.ceil(sigma * 3), weight = Array.from({ length: reach + 1 }, (_v, i) => Math.exp(-(i * i) / (2 * sigma * sigma))), to = new Float64Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let sum = 0, all = 0;
    for (let i = Math.max(0, x - reach); i <= Math.min(w - 1, x + reach); i++) { const k = weight[Math.abs(i - x)]!; sum += k * from[y * w + i]!; all += k; }
    to[x * h + y] = sum / all;
  }
  return to;
}

/** sRGB bytes (three channels) to a JPEG. */
export const jpegOf = (srgb: Uint8Array, width: number, height: number, quality: number): Promise<Buffer> =>
  sharp(srgb, { raw: { width, height, channels: 3 } }).jpeg({ quality }).toBuffer();

/** OC-34 (R14): a colour the vendor's hint says (`colour-words.ts`): its ranges of L*, hue (degrees, null: any) and C*, and of which class; `class` null: the main material. */
export interface SaidColour { class: LibraryClass | null; l: [number, number]; hue: [number, number] | null; c: [number, number] }
/** The nearest colour to `linear` that the word still covers: what is in range already does not move. */
export function within(linear: readonly number[], said: SaidColour): [number, number, number] {
  const [l, a, b] = linearToLabExact(linear), clamp = (v: number, [lo, hi]: readonly [number, number]): number => Math.min(hi, Math.max(lo, v));
  const chroma = clamp(Math.hypot(a, b), said.c), measured = (Math.atan2(b, a) * 180) / Math.PI;
  let hue = measured;
  if (said.hue) {
    // As the angle nearest to the range's middle, so that a range over 0 degrees reads as one.
    const middle = (said.hue[0] + said.hue[1]) / 2;
    // A grey has no hue of its own to go by.
    hue = Math.hypot(a, b) < 3 ? middle : clamp(middle + ((((measured - middle + 180) % 360) + 360) % 360) - 180, said.hue);
  }
  return labToLinear([clamp(l, said.l), chroma * Math.cos((hue * Math.PI) / 180), chroma * Math.sin((hue * Math.PI) / 180)]);
}
