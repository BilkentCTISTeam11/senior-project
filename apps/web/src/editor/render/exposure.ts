/**
 * LV-8i-1c: exposure, firefly clamp and tone mapping of the accumulated HDR image. Pure functions on a `Float32Array` (linear RGBA, rows top
 * down); no canvas, no GPU. The slider (Parlaklık) only changes the EV offset handed to `tonemapToRgba8`, so it never re-renders.
 *
 * Exposure is automatic (spec 9): the log-average luminance of the image is mapped to the photographic key 0.18, then the user's EV offset
 * multiplies by 2^EV. No lux accuracy is claimed. The tone mapper is the Narkowicz ACES filmic fit (explicit, applied at display / export
 * time on the HDR buffer), then the sRGB transfer function.
 */

export interface HdrImage {
  /** Linear RGBA floats, width * height * 4, first row = top of the picture. */
  data: Float32Array;
  width: number;
  height: number;
}

export const EXPOSURE_KEY = 0.18;
export const EV_RANGE = { min: -2, max: 2 } as const;
/** Added inside the log so black pixels do not send the average to minus infinity. */
export const LOG_DELTA = 1e-4;
/** A log-average at or below this is a black image (floating point leaves ~1e-20 of `exp(log(delta)) - delta`): no exposure is applied. */
export const BLACK_LEVEL = 1e-6;
/** The most an automatic exposure may brighten: a (nearly) black render stays dark instead of showing amplified noise. */
export const MAX_AUTO_GAIN = 200;
/** A pixel brighter than this many times its brightest neighbour is a firefly and is pulled down to that level. */
export const FIREFLY_RATIO = 8;
/** ... but only when it is also brighter than this (nits), so ordinary dark noise is left alone. */
export const FIREFLY_MIN_LUMINANCE = 1;

export const luminanceOf = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** An infinite channel is a hot pixel, not a dark one: it is clamped to this (nits), where the firefly clamp and the tone mapper take it on. */
export const HDR_CEILING = 1e5;

/**
 * NaN and negative channels become 0 (they must not poison the average); +Infinity becomes `HDR_CEILING` (a firefly stays bright instead
 * of turning into a black hole); finite values above it are capped too. Returns a new image.
 */
export function sanitizeHdr(image: HdrImage): HdrImage {
  const data = new Float32Array(image.data.length);
  for (let i = 0; i < data.length; i++) {
    const v = image.data[i]!;
    data[i] = v > 0 ? Math.min(v, HDR_CEILING) : 0;
  }
  for (let i = 3; i < data.length; i += 4) data[i] = 1;
  return { data, width: image.width, height: image.height };
}

/** exp(mean(ln(delta + L))) - delta over all pixels; 0 for an empty image. */
export function logAverageLuminance(image: HdrImage): number {
  const n = image.width * image.height;
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const d = image.data;
    const l = luminanceOf(d[i * 4]!, d[i * 4 + 1]!, d[i * 4 + 2]!);
    sum += Math.log(LOG_DELTA + (Number.isFinite(l) && l > 0 ? l : 0));
  }
  return Math.max(0, Math.exp(sum / n) - LOG_DELTA);
}

/** The multiplier that puts the log-average at the key; 1 for a black image; never above `MAX_AUTO_GAIN`. */
export function autoExposure(image: HdrImage): number {
  const average = logAverageLuminance(image);
  if (!(average > BLACK_LEVEL)) return 1;
  return Math.min(MAX_AUTO_GAIN, EXPOSURE_KEY / average);
}

/**
 * S7-07c (owner decision 3b, option B "mild", 2026-12-14): at night the picture follows how much light the fixtures give. The displayed
 * key is the day's times `share = clamp((E_key / NIGHT_REF_LUX)^NIGHT_SHARE_EXPONENT, NIGHT_SHARE_MIN, NIGHT_SHARE_MAX)`, with `E_key` the
 * log-average room irradiance in lux (30 lx → 0.32, 100 lx → 0.75, 150 lx → 1, ≥ 300 lx → 1.6, ≤ 10 lx → 0.15). The one definition of the
 * law: the bake (`computeBakeExposure`), the baked camera and Render read it from here (S7-07c §11 S6).
 */
export const NIGHT_REF_LUX = 150;
export const NIGHT_SHARE_EXPONENT = 0.7;
export const NIGHT_SHARE_MIN = 0.15;
export const NIGHT_SHARE_MAX = 1.6;

/** The night share of the day level for a key irradiance (lux); null for a non-finite or black key (≤ `BLACK_LEVEL`). */
export function nightShare(keyLux: number): number | null {
  if (!Number.isFinite(keyLux) || !(keyLux > BLACK_LEVEL)) return null;
  return Math.min(NIGHT_SHARE_MAX, Math.max(NIGHT_SHARE_MIN, Math.pow(keyLux / NIGHT_REF_LUX, NIGHT_SHARE_EXPONENT)));
}

export const clampEv = (ev: number): number => (Number.isFinite(ev) ? Math.min(EV_RANGE.max, Math.max(EV_RANGE.min, ev)) : 0);

/** Automatic exposure times 2^EV (the EV is clamped to the slider's range). */
export const exposureScale = (auto: number, ev: number): number => auto * Math.pow(2, clampEv(ev));

/**
 * Pulls isolated bright pixels down to `FIREFLY_RATIO` times their brightest 8-neighbour (colour kept). A bright region (a window, a lamp
 * face) is untouched, because its neighbours are bright too. Returns a new image.
 */
export function clampFireflies(image: HdrImage, ratio = FIREFLY_RATIO, minLuminance = FIREFLY_MIN_LUMINANCE): HdrImage {
  const { width, height } = image;
  const src = image.data;
  const out = new Float32Array(src);
  const lum = new Float32Array(width * height);
  for (let i = 0; i < lum.length; i++) lum[i] = luminanceOf(src[i * 4]!, src[i * 4 + 1]!, src[i * 4 + 2]!);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const l = lum[y * width + x]!;
      if (!(l > minLuminance)) continue;
      let brightest = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          brightest = Math.max(brightest, lum[ny * width + nx]!);
        }
      }
      const limit = Math.max(brightest * ratio, minLuminance);
      if (l > limit) {
        const k = limit / l;
        const o = (y * width + x) * 4;
        out[o] = src[o]! * k;
        out[o + 1] = src[o + 1]! * k;
        out[o + 2] = src[o + 2]! * k;
      }
    }
  }
  return { data: out, width, height };
}

/** Narkowicz ACES filmic fit; 0 at 0, monotonic, 1 above about 16. */
export function acesFilmic(x: number): number {
  if (!(x > 0)) return 0;
  return Math.min(1, Math.max(0, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)));
}

export const linearToSrgb = (v: number): number => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

/**
 * White balance, a LOOK choice and not colorimetry: a von Kries-style gain per linear sRGB channel. The scene's white point (the flux-weighted
 * lamp / daylight colour, Y = 1) is adapted PARTLY towards neutral, `WB_ADAPTATION` by default (a 3000 K room keeps some of its warmth);
 * the gains are `lerp(1, 1 / illuminant, adaptation)`, then scaled so a surface lit by that illuminant (a wall) keeps its luminance. Applied to the stored HDR image at paint /
 * export time, after the exposure scale and before the tone curve: no resampling.
 */
export const WB_ADAPTATION = 0.7;
/** The Renk slider: -1 (Sıcak, less correction) .. +1 (Soğuk, more correction), as an adaptation of 0.4 .. 1.0 around the default. */
export const WB_ADAPTATION_SPAN = 0.3;
export const WB_RANGE = { min: -1, max: 1 } as const;
export const clampWb = (value: number): number => (Number.isFinite(value) ? Math.min(WB_RANGE.max, Math.max(WB_RANGE.min, value)) : 0);
export const wbAdaptation = (colour: number): number => WB_ADAPTATION + WB_ADAPTATION_SPAN * clampWb(colour);

export function whiteBalanceGains(illuminant: readonly [number, number, number], colour = 0): [number, number, number] {
  const adaptation = wbAdaptation(colour);
  const raw = illuminant.map((v) => {
    const inverse = Number.isFinite(v) && v > 1e-6 ? 1 / v : 1;
    return 1 + (inverse - 1) * adaptation;
  });
  const lit = luminanceOf(raw[0]! * illuminant[0], raw[1]! * illuminant[1], raw[2]! * illuminant[2]);
  const k = lit > 0 ? luminanceOf(illuminant[0], illuminant[1], illuminant[2]) / lit : 1;
  return [raw[0]! * k, raw[1]! * k, raw[2]! * k];
}

/**
 * The ACES + sRGB curve as a table over the scaled value 0..`LUT_MAX` (ACES is 1 beyond ~16), in 8-bit units with linear interpolation, so
 * the Parlaklık slider re-tone-maps a 1920 picture without a pow() per channel.
 */
export const LUT_MAX = 16;
export const LUT_SIZE = 4096;
let lut: Float32Array | null = null;
const toneLut = (): Float32Array => {
  if (!lut) {
    lut = new Float32Array(LUT_SIZE + 1);
    for (let i = 0; i <= LUT_SIZE; i++) lut[i] = linearToSrgb(acesFilmic((i / LUT_SIZE) * LUT_MAX)) * 255;
  }
  return lut;
};

/** The display / export picture: scale, ACES, sRGB, 8 bit RGBA (alpha 255). NaN is black, +Infinity white. */
export function tonemapToRgba8(image: HdrImage, scale: number, gains: readonly [number, number, number] = [1, 1, 1]): Uint8ClampedArray {
  const table = toneLut();
  const n = image.width * image.height;
  const out = new Uint8ClampedArray(n * 4);
  const k = (LUT_SIZE / LUT_MAX) * scale;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const v = image.data[i * 4 + c]!;
      const x = v * k * gains[c]!;
      let value: number;
      if (!(x > 0)) value = 0;
      else if (x >= LUT_SIZE) value = 255;
      else {
        const lo = Math.floor(x);
        value = table[lo]! + (table[lo + 1]! - table[lo]!) * (x - lo);
      }
      out[i * 4 + c] = Math.round(value);
    }
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** Output size for a long side and the live view's aspect (width / height); both even, at least 2. */
export function renderSize(longSide: number, aspect: number): { width: number; height: number } {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  return a >= 1 ? { width: even(longSide), height: even(longSide / a) } : { width: even(longSide * a), height: even(longSide) };
}
