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

/*
 * S7-07c Part B (architect B2 / S4 / S5): Render's night exposure, normalised by the room shell instead of the whole picture.
 *
 * At prepare time the tracer chunk casts a coarse ray grid from the render camera (`renderKeySamples.ts`) and keeps, per first
 * hit on an opaque diffuse surface, the pixel, the surface albedo and a world-area weight. After each picture the pure helpers
 * below turn the stored HDR radiance at those pixels into the bake's key (`E = π·L / max(ρ, 0.08)`, weighted log-average,
 * 1 % occlusion floor, same `LOG_DELTA` / `BLACK_LEVEL` as `computeBakeExposure`) and into `L̄_shell`, the weighted
 * log-average radiance of the same samples. Night exposure = `0.18 · nightShare(E_key) / L̄_shell`, then 2^EV: a dark night
 * window in frame no longer pulls the room up (it is not a shell sample).
 */

/** Grid of key rays for a landscape picture (long × short); a portrait picture swaps it. */
export const KEY_GRID_LONG = 64;
export const KEY_GRID_SHORT = 36;
/** Fewest samples a key may be measured from (S4 / D4); below it the next source in the fallback chain is used. */
export const MIN_KEY_SAMPLES = 32;
/** Floor on the albedo the irradiance is recovered with: the bake's `ALBEDO_RECOVERY_FLOOR` (a test keeps them equal). */
export const KEY_ALBEDO_FLOOR = 0.08;
/** The albedo a sample with a non-finite albedo is read with (spec §7). */
export const KEY_FALLBACK_ALBEDO = 0.75;
/** Samples whose irradiance is under this share of the weighted mean are occluded and left out: the bake's `BAKE_OCCLUDED_SHARE`. */
export const KEY_OCCLUDED_SHARE = 0.01;
/** A sample's weight is capped at this many times the median weight of the samples in use (S5). */
export const KEY_WEIGHT_CAP = 8;
/**
 * Last fallback (S4): with too few surface samples the key is estimated from the picture, `E ≈ π · L̄_image / KEY_IMAGE_ALBEDO`.
 * Rough by nature (a room's albedo log-average spans about 0.25–0.7; a night window in frame lowers L̄_image), but never share 1.
 */
export const KEY_IMAGE_ALBEDO = 0.5;

/** Sample flags (`KeySamples.flags`). */
export const KEY_SAMPLE_SHELL = 1;
export const KEY_SAMPLE_GLOSSY = 2;

/** The ray grid over the output picture: `cols × rows` cells, one ray through the pixel at each cell centre, row 0 = top. */
export interface KeySampleGrid {
  width: number;
  height: number;
  cols: number;
  rows: number;
}

/**
 * First hits of the key rays on opaque, non-emitting surfaces, as plain typed arrays (no three objects cross into the session).
 * `pixel` = `y · width + x` of the output picture (row 0 = top); `albedo` = linear RGB at the hit (3 per sample); `weight` =
 * world area the sample stands for (`t² · cos³α / max(|cos θ|, 0.2)`, uncapped); `flags` = `KEY_SAMPLE_SHELL` for a
 * room-facing shell surface, `KEY_SAMPLE_GLOSSY` for metal / smooth / clearcoat. `rays` = rays cast.
 */
export interface KeySamples {
  count: number;
  rays: number;
  pixel: Uint32Array;
  albedo: Float32Array;
  weight: Float32Array;
  flags: Uint8Array;
}

export function keySampleGrid(width: number, height: number): KeySampleGrid {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const landscape = w >= h;
  return {
    width: w,
    height: h,
    cols: Math.min(w, landscape ? KEY_GRID_LONG : KEY_GRID_SHORT),
    rows: Math.min(h, landscape ? KEY_GRID_SHORT : KEY_GRID_LONG),
  };
}

/** The output pixel (x, y) a grid cell's ray goes through; row 0 = top. */
export function keyGridPixel(grid: KeySampleGrid, col: number, row: number): { x: number; y: number } {
  return {
    x: Math.min(grid.width - 1, Math.floor(((col + 0.5) * grid.width) / grid.cols)),
    y: Math.min(grid.height - 1, Math.floor(((row + 0.5) * grid.height) / grid.rows)),
  };
}

export type KeySource = 'shell' | 'hits';
/** The sample sets the night key tries, in order (S3 / S4): shell without glossy, shell with glossy, every diffuse hit. */
export type KeySampleSet = 'shell' | 'shell-glossy' | 'hits';
export const KEY_SAMPLE_SETS: readonly KeySampleSet[] = ['shell', 'shell-glossy', 'hits'];

/**
 * The samples of one set: `shell` = room-facing shell samples without the glossy ones; `shell-glossy` = every shell sample;
 * `hits` = every diffuse hit (shell and furniture). Fewer than `MIN_KEY_SAMPLES`: empty. Whether glossy shell samples are
 * needed is decided after the occlusion drop (`pictureExposure` tries `shell-glossy` when `shell` keeps too few in
 * `shellKeyLux`).
 */
export function keySampleIndices(samples: KeySamples, set: KeySampleSet): Uint32Array {
  const diffuse = (f: number) => (f & KEY_SAMPLE_GLOSSY) === 0;
  const shell = (f: number) => (f & KEY_SAMPLE_SHELL) !== 0;
  const test = set === 'shell' ? (f: number) => shell(f) && diffuse(f) : set === 'shell-glossy' ? shell : diffuse;
  const out: number[] = [];
  for (let i = 0; i < samples.count; i++) if (test(samples.flags[i]!)) out.push(i);
  return out.length >= MIN_KEY_SAMPLES ? Uint32Array.from(out) : new Uint32Array(0);
}

/** The weights of the chosen samples, each capped at `KEY_WEIGHT_CAP` × their median (S5); non-finite or negative → 0. */
export function cappedKeyWeights(weight: ArrayLike<number>, index: ArrayLike<number>): Float64Array {
  const out = new Float64Array(index.length);
  for (let j = 0; j < index.length; j++) {
    const w = weight[index[j]!]!;
    out[j] = Number.isFinite(w) && w > 0 ? w : 0;
  }
  const sorted = Float64Array.from(out).sort();
  const n = sorted.length;
  const median = n === 0 ? 0 : n % 2 ? sorted[(n - 1) / 2]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
  if (median > 0) {
    const cap = KEY_WEIGHT_CAP * median;
    for (let j = 0; j < n; j++) out[j] = Math.min(out[j]!, cap);
  }
  return out;
}

/** 3 × 3 box mean of the HDR picture around a pixel (edges average the pixels that exist), into `out`. */
export function boxMean3(image: HdrImage, pixel: number, out: [number, number, number]): [number, number, number] {
  const { width, height, data } = image;
  const x = pixel % width;
  const y = Math.floor(pixel / width);
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let dy = -1; dy <= 1; dy++) {
    const ny = y + dy;
    if (ny < 0 || ny >= height) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx;
      if (nx < 0 || nx >= width) continue;
      const o = (ny * width + nx) * 4;
      r += data[o]!;
      g += data[o + 1]!;
      b += data[o + 2]!;
      n++;
    }
  }
  out[0] = n ? r / n : NaN;
  out[1] = n ? g / n : NaN;
  out[2] = n ? b / n : NaN;
  return out;
}

export interface ShellKey {
  /** E_key: weighted log-average recovered irradiance (lux) of the kept samples. */
  keyLux: number;
  /** L̄: weighted log-average radiance luminance (nits) of the same samples. */
  logLuminance: number;
  /** Samples kept after the non-finite and occlusion drops. */
  count: number;
}

/**
 * The bake's key on Render's own picture: per chosen sample `L` = `boxMean3` of the (sanitised, firefly-clamped) HDR image,
 * `E_c = π·L_c / max(ρ_c, 0.08)`, `y = luminance(E)`; samples under `KEY_OCCLUDED_SHARE` of the weighted mean `y` are dropped
 * (as `forEachKeyTexel`); then `E_key = exp(Σw·ln(δ + y) / Σw) − δ` and `L̄` likewise on `luminance(L)`. Weights are capped
 * (`cappedKeyWeights`). Null when fewer than `MIN_KEY_SAMPLES` remain or the key is black (≤ `BLACK_LEVEL`).
 */
export function shellKeyLux(image: HdrImage, samples: KeySamples, index: ArrayLike<number>): ShellKey | null {
  const weights = cappedKeyWeights(samples.weight, index);
  const n = index.length;
  const y = new Float64Array(n);
  const l = new Float64Array(n);
  const ok = new Uint8Array(n);
  const box: [number, number, number] = [0, 0, 0];
  let msum = 0;
  let mw = 0;
  for (let j = 0; j < n; j++) {
    const i = index[j]!;
    const w = weights[j]!;
    const pixel = samples.pixel[i]!;
    if (!(w > 0) || pixel >= image.width * image.height) continue;
    boxMean3(image, pixel, box);
    if (!box.every((v) => Number.isFinite(v))) continue;
    const e = [0, 1, 2].map((c) => {
      const a = samples.albedo[i * 3 + c]!;
      const rho = Number.isFinite(a) ? a : KEY_FALLBACK_ALBEDO;
      return (Math.PI * Math.max(0, box[c]!)) / Math.max(KEY_ALBEDO_FLOOR, rho);
    });
    y[j] = Math.max(0, luminanceOf(e[0]!, e[1]!, e[2]!));
    l[j] = Math.max(0, luminanceOf(box[0], box[1], box[2]));
    ok[j] = 1;
    msum += w * y[j]!;
    mw += w;
  }
  const floor = mw > 0 ? (KEY_OCCLUDED_SHARE * msum) / mw : 0;
  let ysum = 0;
  let lsum = 0;
  let wsum = 0;
  let count = 0;
  for (let j = 0; j < n; j++) {
    if (!ok[j] || y[j]! < floor) continue;
    const w = weights[j]!;
    ysum += w * Math.log(LOG_DELTA + y[j]!);
    lsum += w * Math.log(LOG_DELTA + l[j]!);
    wsum += w;
    count++;
  }
  if (count < MIN_KEY_SAMPLES || !(wsum > 0)) return null;
  const keyLux = Math.max(0, Math.exp(ysum / wsum) - LOG_DELTA);
  const logLuminance = Math.max(0, Math.exp(lsum / wsum) - LOG_DELTA);
  if (!(keyLux > BLACK_LEVEL) || !(logLuminance > BLACK_LEVEL)) return null;
  return { keyLux, logLuminance, count };
}

/** Where the night exposure came from: the shell samples, all diffuse hits, the picture estimate, or a black picture (share 1). */
export type NightExposureSource = KeySource | 'image' | 'black';

export interface ExposureInfo {
  mode: 'day' | 'night';
  /** Day: always 'image' (unchanged automatic exposure). */
  source: NightExposureSource;
  /** The base exposure the EV slider multiplies (`exposureScale(exposure, ev)`). */
  exposure: number;
  /** Day: 1. */
  share: number;
  /** Samples the key was measured from (0 for the picture estimate and by day). */
  samples: number;
  /** E_key (lux); the picture estimate's for 'image'; null by day and for a black picture. */
  keyLux: number | null;
  /** L̄_shell (nits) for 'shell' / 'hits'; null otherwise. */
  shellLuminance: number | null;
}

/**
 * The base exposure of one picture (S7-07c B2 / S4). Day: `autoExposure` (unchanged). Night: the first sample set that measures a
 * key after the occlusion drop — shell without glossy, shell with glossy, every diffuse hit (`KEY_SAMPLE_SETS`) — gives `min(MAX_AUTO_GAIN, 0.18 · nightShare(E_key) / L̄)`; otherwise the picture
 * estimate `auto · nightShare(π · L̄_image / KEY_IMAGE_ALBEDO)`; a black picture keeps `auto` (1) with share 1 and says so.
 * `image` is the stored (sanitised, firefly-clamped) picture `autoExposure` reads; `samples` null = none were cast.
 */
export function pictureExposure(image: HdrImage, night: boolean, samples: KeySamples | null): ExposureInfo {
  const auto = autoExposure(image);
  if (!night) return { mode: 'day', source: 'image', exposure: auto, share: 1, samples: 0, keyLux: null, shellLuminance: null };
  if (samples) {
    let previous = -1;
    for (const set of KEY_SAMPLE_SETS) {
      const index = keySampleIndices(samples, set);
      // `shell-glossy` without any glossy shell sample is the same set as `shell`: not measured twice.
      if (index.length === 0 || (set === 'shell-glossy' && index.length === previous)) continue;
      if (set !== 'hits') previous = index.length;
      const source: KeySource = set === 'hits' ? 'hits' : 'shell';
      const key = shellKeyLux(image, samples, index);
      const share = key ? nightShare(key.keyLux) : null;
      if (!key || share === null) continue;
      return {
        mode: 'night',
        source,
        exposure: Math.min(MAX_AUTO_GAIN, (EXPOSURE_KEY * share) / key.logLuminance),
        share,
        samples: key.count,
        keyLux: key.keyLux,
        shellLuminance: key.logLuminance,
      };
    }
  }
  const average = logAverageLuminance(image);
  const estimate = average > BLACK_LEVEL ? (Math.PI * average) / KEY_IMAGE_ALBEDO : NaN;
  const share = nightShare(estimate);
  if (share === null) return { mode: 'night', source: 'black', exposure: auto, share: 1, samples: 0, keyLux: null, shellLuminance: null };
  return { mode: 'night', source: 'image', exposure: auto * share, share, samples: 0, keyLux: estimate, shellLuminance: null };
}
