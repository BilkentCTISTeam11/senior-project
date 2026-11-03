/**
 * CV2-16b1b §3.2–§3.4 + §7 sample sheet: derive, screen and compare the fetched CC0 surface textures (Mac, offline).
 *
 *  - Input: one fetched item directory `<in>/<source>/<key>/` (the `receipt.json` and map files written by `surface-fetch.ts`), plus the
 *    directories of its upstream-colourway variants (`<in>/<source>/<variantKey>/`).
 *  - Output: `<out>/<source>/<key>/derive.json` (the manifest's `DerivedSurfaceItem`, exactly) and the encoded objects
 *    `<out>/objects/<sha256>.webp` (exclusive writes; an existing file must be byte-equal), or the screen failures (item dropped).
 *  - Deterministic on one machine: sharp 0.35 with fixed options, then plain arithmetic (same input → same bytes).
 *  - Out of scope here: the app-viewer 4 × 3 m compare renders of §3.4 (headless Playwright, 16g camera); this file only writes the
 *    compare record and a thumbnail contact sheet.
 */
import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { stableJson } from '@keyif/catalog-manifest';
import {
  SURFACE_ASPECT_TOLERANCE,
  SURFACE_ENCODING,
  SURFACE_MAX_VARIANTS,
  SURFACE_RECOLOUR_MIN_DELTA_E,
  deltaE2000,
  loadSurfacePriceTiers,
  type DerivedMap,
  type DerivedSurfaceItem,
  type SurfaceSelectionItem,
  type SurfaceSet,
} from '@keyif/catalog-manifest/surface-import';
import { z } from 'zod';
import { ensurePrivateDir, readRegular, writeNewFile } from './fsutil.js';

/** sharp (libvips) is loaded lazily, as in `surface.ts`. */
const loadSharp = async () => (await import('sharp')).default;
/**
 * Security review L3: every decode of a downloaded (untrusted) image is bounded to 8192 × 8192 input pixels and fails on any decoder
 * error instead of returning a partly decoded image (the fetch step already refuses headers above 8192 px).
 */
export const UNTRUSTED_DECODE = Object.freeze({
  limitInputPixels: 8192 * 8192,
  failOn: 'error' as const,
});

export const DERIVE_PX = SURFACE_ENCODING.px;
/**
 * §3.2 tileability (rev 4.1, recalibrated from the step-0 evidence and review). Per axis, the wrap seam is compared with the same map in
 * linear luminance, by two tests that must BOTH say seam:
 *  - band: the difference of the mean of the `TILE_BAND_PX` columns (rows) before and after the seam, divided by the
 *    `TILE_PERCENTILE` of the same quantity over every cut whose bands do not overlap the seam (reference floored at
 *    `TILE_BAND_FLOOR`); a ratio above
 *    `TILE_BAND_RATIO_MAX` says seam. Uneven lighting or a cropped photo shifts the band means across the seam; a plank end or a grout
 *    joint on the edge does not, so a joint aligned with the map edge (as ambientCG lays out its planks and tiles) passes.
 *  - step: the mean |Δ| across the seam against `TILE_RATIO_MAX` × max(the mean |Δ| of the `TILE_NEIGHBOUR_STEPS` × 2 boundaries beside
 *    it, the `TILE_PERCENTILE` of the step over every boundary), floored at `TILE_FLOOR`.
 * Either axis being a seam fails the item. A map under 2 px on a side fails closed (`map_too_small`).
 */
export const TILE_BAND_PX = 32;
export const TILE_BAND_RATIO_MAX = 2;
/** About 2/3 of one 8-bit level at mid grey (sRGB 120 → 121 is 0.0031 in linear luminance): a sub-level band shift never counts. */
export const TILE_BAND_FLOOR = 0.002;
export const TILE_RATIO_MAX = 1.5;
export const TILE_NEIGHBOUR_STEPS = 8;
export const TILE_FLOOR = 0.005;
export const TILE_PERCENTILE = 0.95;
export const REPEAT_MIN_M = 0.05;
export const REPEAT_MAX_M = 5;
export const SOURCE_MIN_PX = 2048;
export const NORMAL_MIN_MEAN_BLUE = 0.5;
export const DERIVE_SOURCES = Object.freeze(['ambientcg', 'polyhaven'] as const);
export type DeriveSource = (typeof DERIVE_SOURCES)[number];
const MAP_READ_CAP = 128 * 1024 * 1024;

/** 8-bit raw pixels, interleaved, `channels` 1 (grey) or 3 (RGB). */
export interface Raw {
  data: Buffer;
  width: number;
  height: number;
  channels: number;
}

const sha256Hex = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/* ------------------------------------------------------------------ colour */

const SRGB_TO_LINEAR = Float64Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const linearTo8 = (c: number) => {
  const v = c <= 0 ? 0 : c >= 1 ? 1 : c;
  const s = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  return Math.round(s * 255);
};
const labF = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
const labFInv = (t: number) => {
  const t3 = t * t * t;
  return t3 > 216 / 24389 ? t3 : (116 * t - 16) / (24389 / 27);
};
/** Linear sRGB → CIELAB (D65), the same constants as `hexToLab` of the manifest. */
function linearToLab(r: number, g: number, b: number, out: number[]): void {
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z2 = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z2);
  out[0] = 116 * fy - 16;
  out[1] = 500 * (fx - fy);
  out[2] = 200 * (fy - fz);
}
/** CIELAB (D65) → 8-bit sRGB, clamped. */
function labTo8(L: number, a: number, b: number, out: number[]): void {
  const fy = (L + 16) / 116;
  const x = labFInv(fy + a / 500) * 0.95047;
  const y = labFInv(fy);
  const z2 = labFInv(fy - b / 200) * 1.08883;
  out[0] = linearTo8(3.2404542 * x - 1.5371385 * y - 0.4985314 * z2);
  out[1] = linearTo8(-0.969266 * x + 1.8760108 * y + 0.041556 * z2);
  out[2] = linearTo8(0.0556434 * x - 0.2040259 * y + 1.0572252 * z2);
}

/** An encoded map back to 8-bit RGB raw pixels (the thumbnail input; `render --set w1b` decodes the served objects the same way). */
export async function decodeRgb(bytes: Uint8Array): Promise<Raw> {
  const sharp = (await import('sharp')).default;
  const { data, info } = await sharp(bytes, UNTRUSTED_DECODE)
    .removeAlpha()
    .toColourspace('srgb')
    .raw({ depth: 'uchar' })
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

/* -------------------------------------------------------------- resize */

/**
 * §3.2: the long side to `px` with Lanczos3, aspect kept (short side rounded), 8-bit raw without alpha: 3 channels (sRGB) or, with
 * `channels: 1`, greyscale (roughness, AO).
 */
export async function resizeMap(
  bytes: Uint8Array,
  px: number = DERIVE_PX,
  opts: { channels?: 1 | 3 } = {},
): Promise<Raw> {
  const sharp = await loadSharp();
  const meta = await sharp(bytes, UNTRUSTED_DECODE).metadata();
  if (!meta.width || !meta.height) throw new Error('map_unreadable');
  const long = Math.max(meta.width, meta.height);
  const width = Math.max(1, Math.round((meta.width * px) / long));
  const height = Math.max(1, Math.round((meta.height * px) / long));
  let pipe = sharp(bytes, UNTRUSTED_DECODE)
    .removeAlpha()
    .resize(width, height, { kernel: 'lanczos3', fit: 'fill' });
  pipe = opts.channels === 1 ? pipe.toColourspace('b-w') : pipe.toColourspace('srgb');
  const { data, info } = await pipe.raw({ depth: 'uchar' }).toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

/** Pixel size of an encoded image (sharp metadata). */
export async function imagePx(bytes: Uint8Array): Promise<{ w: number; h: number }> {
  const meta = await (await loadSharp())(bytes, UNTRUSTED_DECODE).metadata();
  if (!meta.width || !meta.height) throw new Error('map_unreadable');
  return { w: meta.width, h: meta.height };
}

/* ------------------------------------------------------------- screens */

const linearLuminance = (raw: Raw, i: number) => {
  const o = i * raw.channels;
  if (raw.channels < 3) return SRGB_TO_LINEAR[raw.data[o]!]!;
  return (
    0.2126 * SRGB_TO_LINEAR[raw.data[o]!]! +
    0.7152 * SRGB_TO_LINEAR[raw.data[o + 1]!]! +
    0.0722 * SRGB_TO_LINEAR[raw.data[o + 2]!]!
  );
};

type Axis = 'x' | 'y';
/** Linear luminance at (u along `axis`, v across it), wrapping u. */
const lumAt = (raw: Raw, axis: Axis, u: number, v: number) => {
  const n = axis === 'x' ? raw.width : raw.height;
  const uu = ((u % n) + n) % n;
  return linearLuminance(raw, axis === 'x' ? v * raw.width + uu : uu * raw.width + v);
};
/** Mean |L(at − 1) − L(at)| over every line across `axis`. */
function stepAt(raw: Raw, axis: Axis, at: number): number {
  const m = axis === 'x' ? raw.height : raw.width;
  let sum = 0;
  for (let v = 0; v < m; v++)
    sum += Math.abs(lumAt(raw, axis, at - 1, v) - lumAt(raw, axis, at, v));
  return sum / m;
}
/** |mean of the `width` line means before cut `at` − mean of the `width` after it|, wrapping (prefix sums over a tripled profile). */
function bandProfile(raw: Raw, axis: Axis): { width: number; at: (at: number) => number } {
  const n = axis === 'x' ? raw.width : raw.height;
  const m = axis === 'x' ? raw.height : raw.width;
  const width = Math.min(TILE_BAND_PX, Math.floor(n / 2));
  const means = new Float64Array(n);
  for (let u = 0; u < n; u++) {
    let s = 0;
    for (let v = 0; v < m; v++) s += lumAt(raw, axis, u, v);
    means[u] = s / m;
  }
  const pre = new Float64Array(3 * n + 1);
  for (let i = 0; i < 3 * n; i++) pre[i + 1] = pre[i]! + means[i % n]!;
  // Cut `at` (0..n−1) sits between u = at − 1 and u = at; shifted by n so both bands stay inside the tripled range.
  return {
    width,
    at: (at) => {
      const c = at + n;
      const before = (pre[c]! - pre[c - width]!) / width;
      const after = (pre[c + width]! - pre[c]!) / width;
      return Math.abs(before - after);
    },
  };
}
const r5 = (v: number) => Math.round(v * 1e5) / 1e5;
const percentile = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
};
export interface TileAxisScore {
  /** Band-mean difference across the seam, its `TILE_PERCENTILE` over every cut, and their ratio (reference floored). */
  band: number;
  bandHigh: number;
  bandRatio: number;
  bandSeam: boolean;
  seamStep: number;
  neighbourStep: number;
  /** `TILE_PERCENTILE` of the step over every interior column/row boundary. */
  stepHigh: number;
  stepSeam: boolean;
}
export interface TileScore {
  x: TileAxisScore;
  y: TileAxisScore;
  /** True when on some axis BOTH tests say seam (`not_tileable`). */
  seam: boolean;
  /** Set when the map could not be measured (fail closed). */
  reason?: 'map_too_small';
}
/** §3.2 tileability of a map (see `TILE_BAND_RATIO_MAX`); numbers rounded to 1e-5 for the prepare report. */
export function tileability(raw: Raw): TileScore {
  const axis = (a: Axis): TileAxisScore => {
    const n = a === 'x' ? raw.width : raw.height;
    const all = Array.from({ length: n - 1 }, (_, i) => i + 1);
    const profile = bandProfile(raw, a);
    const band = profile.at(0);
    // The reference cuts are those whose bands do not overlap the seam (|cut| ≥ band width); otherwise a seam jump would raise its
    // own reference.
    const clear = Array.from({ length: n - 2 * profile.width + 1 }, (_, i) => i + profile.width);
    const bandHigh = percentile(clear.map(profile.at), TILE_PERCENTILE);
    const bandRatio = band / Math.max(TILE_BAND_FLOOR, bandHigh);
    const seamStep = stepAt(raw, a, 0);
    const near: number[] = [];
    for (let k = 1; k <= TILE_NEIGHBOUR_STEPS; k++)
      near.push(stepAt(raw, a, k), stepAt(raw, a, n - k));
    const neighbourStep = near.reduce((x, y) => x + y, 0) / near.length;
    const stepHigh = percentile(
      all.map((at) => stepAt(raw, a, at)),
      TILE_PERCENTILE,
    );
    return {
      band: r5(band),
      bandHigh: r5(bandHigh),
      bandRatio: Math.round(bandRatio * 1000) / 1000,
      bandSeam: bandRatio > TILE_BAND_RATIO_MAX,
      seamStep: r5(seamStep),
      neighbourStep: r5(neighbourStep),
      stepHigh: r5(stepHigh),
      stepSeam: seamStep > Math.max(TILE_FLOOR, TILE_RATIO_MAX * Math.max(neighbourStep, stepHigh)),
    };
  };
  if (raw.width < 2 || raw.height < 2) {
    // Fail closed: a 1 px wide or tall map has no interior to compare the seam with.
    const none: TileAxisScore = {
      band: 0,
      bandHigh: 0,
      bandRatio: 0,
      bandSeam: true,
      seamStep: 0,
      neighbourStep: 0,
      stepHigh: 0,
      stepSeam: true,
    };
    return { x: none, y: none, seam: true, reason: 'map_too_small' };
  }
  const x = axis('x');
  const y = axis('y');
  return { x, y, seam: (x.bandSeam && x.stepSeam) || (y.bandSeam && y.stepSeam) };
}

/**
 * §3.1 AO baked into colour: `colour × (1 − 0.5·(1 − AO))` per channel (AO greyscale 0..1, first channel). Same size required.
 * The product is taken on the 8-bit sRGB-ENCODED values, not in linear light: a deliberate, cheap approximation (at most half darkening,
 * so the error stays small) that every derive run applies identically; items without an AO map are listed as `aoSkipped` in the prepare
 * report.
 */
export function bakeAo(colorRaw: Raw, aoRaw: Raw): Raw {
  if (colorRaw.width !== aoRaw.width || colorRaw.height !== aoRaw.height)
    throw new Error('ao_size_mismatch');
  const n = colorRaw.width * colorRaw.height;
  const out = Buffer.alloc(colorRaw.data.length);
  for (let i = 0; i < n; i++) {
    const f = 1 - 0.5 * (1 - aoRaw.data[i * aoRaw.channels]! / 255);
    for (let c = 0; c < colorRaw.channels; c++) {
      const o = i * colorRaw.channels + c;
      out[o] = Math.round(colorRaw.data[o]! * f);
    }
  }
  return { ...colorRaw, data: out };
}

/**
 * §3.2 recolour: per pixel, the Lab hue is rotated by `hueShiftDeg` and the chroma scaled by `chromaScale`; L is kept; back to sRGB
 * (clamped to the gamut).
 */
export function recolour(colorRaw: Raw, p: { hueShiftDeg: number; chromaScale: number }): Raw {
  if (colorRaw.channels !== 3) throw new Error('recolour_needs_rgb');
  const rad = (p.hueShiftDeg * Math.PI) / 180;
  const cs = Math.cos(rad) * p.chromaScale;
  const sn = Math.sin(rad) * p.chromaScale;
  const out = Buffer.alloc(colorRaw.data.length);
  const lab = [0, 0, 0];
  const rgb = [0, 0, 0];
  for (let o = 0; o < colorRaw.data.length; o += 3) {
    linearToLab(
      SRGB_TO_LINEAR[colorRaw.data[o]!]!,
      SRGB_TO_LINEAR[colorRaw.data[o + 1]!]!,
      SRGB_TO_LINEAR[colorRaw.data[o + 2]!]!,
      lab,
    );
    const a = lab[1]! * cs - lab[2]! * sn;
    const b = lab[1]! * sn + lab[2]! * cs;
    labTo8(lab[0]!, a, b, rgb);
    out[o] = rgb[0]!;
    out[o + 1] = rgb[1]!;
    out[o + 2] = rgb[2]!;
  }
  return { ...colorRaw, data: out };
}

/** The mean of the per-pixel CIELAB values (D65) of an RGB raw. */
export function meanLab(raw: Raw): [number, number, number] {
  if (raw.channels !== 3) throw new Error('mean_lab_needs_rgb');
  const lab = [0, 0, 0];
  let L = 0;
  let A = 0;
  let B = 0;
  const n = raw.width * raw.height;
  for (let o = 0; o < raw.data.length; o += 3) {
    linearToLab(
      SRGB_TO_LINEAR[raw.data[o]!]!,
      SRGB_TO_LINEAR[raw.data[o + 1]!]!,
      SRGB_TO_LINEAR[raw.data[o + 2]!]!,
      lab,
    );
    L += lab[0]!;
    A += lab[1]!;
    B += lab[2]!;
  }
  return [L / n, A / n, B / n];
}

/** §3.2: colourway siblings closer than ΔE2000 8 (mean colour), as `[key, 'recolour_too_close:<other>']`, pairwise in order. */
export function recolourViolations(
  siblings: readonly { key: string; lab: readonly number[] }[],
): [string, string][] {
  const out: [string, string][] = [];
  for (let i = 0; i < siblings.length; i++)
    for (let j = 0; j < i; j++)
      if (deltaE2000(siblings[j]!.lab, siblings[i]!.lab) < SURFACE_RECOLOUR_MIN_DELTA_E)
        out.push([siblings[i]!.key, `recolour_too_close:${siblings[j]!.key}`]);
  return out;
}

/**
 * 64-bit dHash as 16 hex chars: the image (Rec. 601 luma of the 8-bit values) area-averaged to 9 × 8 cells in plain arithmetic, then per
 * row bit = left cell < right cell, row-major, most significant bit first.
 */
export function perceptualHash(raw: Raw): string {
  const { width: w, height: h, channels: ch } = raw;
  if (w < 9 || h < 8) throw new Error('phash_too_small');
  const cells = new Float64Array(9 * 8);
  for (let cy = 0; cy < 8; cy++) {
    const y0 = Math.floor((cy * h) / 8);
    const y1 = Math.floor(((cy + 1) * h) / 8);
    for (let cx = 0; cx < 9; cx++) {
      const x0 = Math.floor((cx * w) / 9);
      const x1 = Math.floor(((cx + 1) * w) / 9);
      let sum = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const o = (y * w + x) * ch;
          sum +=
            ch < 3
              ? raw.data[o]!
              : 0.299 * raw.data[o]! + 0.587 * raw.data[o + 1]! + 0.114 * raw.data[o + 2]!;
        }
      cells[cy * 9 + cx] = sum / ((y1 - y0) * (x1 - x0));
    }
  }
  let hex = '';
  for (let nib = 0; nib < 16; nib++) {
    let v = 0;
    for (let k = 0; k < 4; k++) {
      const bit = nib * 4 + k;
      const row = Math.floor(bit / 8);
      const col = bit % 8;
      v = (v << 1) | (cells[row * 9 + col]! < cells[row * 9 + col + 1]! ? 1 : 0);
    }
    hex += v.toString(16);
  }
  return hex;
}

/** Mean of the blue channel of a normal map, 0..1 (§3.2: > 0.5 required). */
export function normalStats(raw: Raw): { meanBlue: number } {
  if (raw.channels < 3) throw new Error('normal_needs_rgb');
  let sum = 0;
  for (let o = 2; o < raw.data.length; o += raw.channels) sum += raw.data[o]!;
  return { meanBlue: sum / (raw.width * raw.height * 255) };
}
/** §3.1: a DirectX-convention normal map (ambientCG `NormalDX`, Poly Haven `nor_dx`) is refused. */
export const refuseDxNormal = (fileName: string) => /normal_?dx|nor_dx/i.test(fileName);

/* ------------------------------------------------------------ encoding */

export interface EncodedMap {
  buffer: Buffer;
  map: DerivedMap;
}
const mapFacts = (buffer: Buffer, raw: Raw): DerivedMap => ({
  sha256: sha256Hex(buffer),
  bytes: buffer.length,
  width: raw.width,
  height: raw.height,
});
/** The colour qualities tried in order (rev 4.2): q85, then down in steps of 5 to the q70 floor while the map is over the cap. */
export const COLOR_QUALITIES: readonly number[] = Object.freeze(
  Array.from(
    {
      length:
        Math.floor(
          (SURFACE_ENCODING.color.quality - SURFACE_ENCODING.color.qualityFloor) /
            SURFACE_ENCODING.color.qualityStep,
        ) + 1,
    },
    (_, i) => SURFACE_ENCODING.color.quality - i * SURFACE_ENCODING.color.qualityStep,
  ),
);
/**
 * §3.3 colour: WebP lossy at q85; when that is over `capBytes`, re-encoded at the next lower quality of `COLOR_QUALITIES` until it fits.
 * A map under the cap at q85 is byte-identical to the plain q85 encode. If even the q70 floor is over the cap, the q70 result is returned
 * and the bytes screen fails the item (`bytes_over_cap:color`).
 */
export async function encodeColour(raw: Raw): Promise<EncodedMap & { quality: number }> {
  if (raw.channels !== 3) throw new Error('colour_needs_rgb');
  const sharp = await loadSharp();
  let last: (EncodedMap & { quality: number }) | null = null;
  for (const quality of COLOR_QUALITIES) {
    const buffer = await sharp(raw.data, {
      raw: { width: raw.width, height: raw.height, channels: 3 },
    })
      .webp({ quality, lossless: false, smartSubsample: false, effort: 4 })
      .toBuffer();
    last = { buffer, map: mapFacts(buffer, raw), quality };
    if (buffer.length <= SURFACE_ENCODING.color.capBytes) break;
  }
  return last!;
}
/** §3.3 `SURFACE_ENCODING`: colour WebP q85 lossy, normal WebP lossless RGB, roughness WebP lossless greyscale (R = G = B). */
export async function encodeMaps(maps: { color: Raw; normal: Raw; roughness: Raw }): Promise<{
  color: EncodedMap & { quality: number };
  normal: EncodedMap;
  roughness: EncodedMap;
}> {
  if (maps.normal.channels !== 3) throw new Error('normal_needs_rgb');
  if (maps.roughness.channels !== 1) throw new Error('roughness_needs_grey');
  const sharp = await loadSharp();
  const lossless = async (raw: Raw) => {
    const buffer = await sharp(raw.data, {
      raw: { width: raw.width, height: raw.height, channels: raw.channels as 1 | 3 },
    })
      .webp({ lossless: true, effort: 4 })
      .toBuffer();
    return { buffer, map: mapFacts(buffer, raw) };
  };
  return {
    color: await encodeColour(maps.color),
    normal: await lossless(maps.normal),
    roughness: await lossless(maps.roughness),
  };
}

/* ------------------------------------------------------------ screening */

export interface ScreenInput {
  source: string;
  repeat: { x: number; y: number } | null;
  /** Derived (resized) map sizes per slot. */
  derivedPx: {
    color: { w: number; h: number };
    normal: { w: number; h: number };
    roughness: { w: number; h: number };
  };
  /** Source map sizes per slot (AO included when present). */
  sourcePx: Record<string, { w: number; h: number }>;
  /** §3.2 rev 4: true when `tileability` found a seam. */
  tileSeam: boolean;
  /** Why tileability could not be measured (`map_too_small`), reported next to `not_tileable`. */
  tileReason?: string;
  normalMeanBlue: number;
  normalFileName: string;
  bytes: { color: number; normal: number; roughness: number };
}
/** §3.2 screens; an empty list passes. */
export function screenItem(s: ScreenInput): string[] {
  const out: string[] = [];
  if (!(DERIVE_SOURCES as readonly string[]).includes(s.source)) out.push('source_not_allowed');
  if (!s.repeat || ![s.repeat.x, s.repeat.y].every((v) => v >= REPEAT_MIN_M && v <= REPEAT_MAX_M))
    out.push('repeat_out_of_range');
  if (s.repeat && s.repeat.x > 0 && s.repeat.y > 0) {
    const px = s.derivedPx.color;
    if (Math.abs(s.repeat.x / s.repeat.y / (px.w / px.h) - 1) > SURFACE_ASPECT_TOLERANCE)
      out.push('aspect_mismatch');
  }
  if (s.tileSeam) out.push('not_tileable');
  if (s.tileReason) out.push(s.tileReason);
  const same = (list: { w: number; h: number }[]) =>
    list.every((p) => p.w === list[0]!.w && p.h === list[0]!.h);
  const src = Object.values(s.sourcePx);
  const der = [s.derivedPx.color, s.derivedPx.normal, s.derivedPx.roughness];
  if (!same(src) || !same(der)) out.push('px_unequal');
  if (s.normalMeanBlue <= NORMAL_MIN_MEAN_BLUE || refuseDxNormal(s.normalFileName))
    out.push('normal_not_opengl');
  for (const slot of ['color', 'normal', 'roughness'] as const)
    if (s.bytes[slot] > SURFACE_ENCODING[slot].capBytes) out.push(`bytes_over_cap:${slot}`);
  if (!src.length || Math.min(...src.map((p) => Math.max(p.w, p.h))) < SOURCE_MIN_PX)
    out.push('source_too_small');
  return out;
}

/* ----------------------------------------------------------- thumbnail */

/** The fixed light of `renderPaintThumbnail` (`surface.ts`): top-left, towards the viewer, unit length. */
const LIGHT = (() => {
  const v = [-0.3, 0.4, 0.866];
  const n = Math.hypot(v[0]!, v[1]!, v[2]!);
  return v.map((x) => x / n) as [number, number, number];
})();
const THUMB_PX = SURFACE_ENCODING.thumbnail.px;
const PATCH_M = SURFACE_ENCODING.thumbnail.patchMetres;

/**
 * §3.2 thumbnail: 512 × 512 WebP q85 of a 1.2 m × 1.2 m patch. Thumbnail pixel (x, y) is at metres (x/512·1.2, y/512·1.2); the colour
 * and normal maps repeat every `repeatWidth` × `repeatHeight` metres (uv = metres mod repeat, nearest texel). Each pixel averages s × s
 * pixel-centred sub-samples at (x + (i + ½)/s, y + (j + ½)/s), s = ceil(texels per pixel) clamped to 1..4 (no aliasing of fine maps), each shaded like
 * `renderPaintThumbnail`: colour × (0.85 + 0.15·max(0, n·l)). Plain arithmetic + libwebp with fixed options: same input, same bytes.
 */
export async function renderTexturedThumbnail(o: {
  colorRaw: Raw;
  normalRaw: Raw;
  repeatWidth: number;
  repeatHeight: number;
}): Promise<Buffer> {
  const { colorRaw: col, normalRaw: nor, repeatWidth: rw, repeatHeight: rh } = o;
  if (col.channels !== 3 || nor.channels < 3) throw new Error('thumbnail_needs_rgb');
  if (!(rw > 0 && rh > 0)) throw new Error('thumbnail_repeat_invalid');
  const metresPerPx = PATCH_M / THUMB_PX;
  const texelsPerPx = Math.max((metresPerPx * col.width) / rw, (metresPerPx * col.height) / rh);
  const s = Math.min(4, Math.max(1, Math.ceil(texelsPerPx - 1e-9)));
  const out = Buffer.alloc(THUMB_PX * THUMB_PX * 3);
  const wrap = (m: number, r: number) => {
    const u = m / r;
    return u - Math.floor(u);
  };
  const acc = [0, 0, 0];
  for (let y = 0; y < THUMB_PX; y++)
    for (let x = 0; x < THUMB_PX; x++) {
      acc[0] = acc[1] = acc[2] = 0;
      for (let j = 0; j < s; j++) {
        const v = wrap((y + (j + 0.5) / s) * metresPerPx, rh);
        const cy = Math.min(col.height - 1, Math.floor(v * col.height));
        const ny = Math.min(nor.height - 1, Math.floor(v * nor.height));
        for (let i = 0; i < s; i++) {
          const u = wrap((x + (i + 0.5) / s) * metresPerPx, rw);
          const cx = Math.min(col.width - 1, Math.floor(u * col.width));
          const nx = Math.min(nor.width - 1, Math.floor(u * nor.width));
          const no = (ny * nor.width + nx) * nor.channels;
          const vx = (nor.data[no]! / 255) * 2 - 1;
          const vy = (nor.data[no + 1]! / 255) * 2 - 1;
          const vz = (nor.data[no + 2]! / 255) * 2 - 1;
          const len = Math.hypot(vx, vy, vz) || 1;
          const dot = (vx * LIGHT[0] + vy * LIGHT[1] + vz * LIGHT[2]) / len;
          const f = 0.85 + 0.15 * Math.max(0, dot);
          const co = (cy * col.width + cx) * 3;
          acc[0] += col.data[co]! * f;
          acc[1] += col.data[co + 1]! * f;
          acc[2] += col.data[co + 2]! * f;
        }
      }
      const p = (y * THUMB_PX + x) * 3;
      for (let c = 0; c < 3; c++) out[p + c] = Math.min(255, Math.round(acc[c]! / (s * s)));
    }
  const sharp = await loadSharp();
  return sharp(out, { raw: { width: THUMB_PX, height: THUMB_PX, channels: 3 } })
    .webp({ quality: SURFACE_ENCODING.thumbnail.quality, effort: 4, smartSubsample: false })
    .toBuffer();
}

/* ------------------------------------------------------- colourway merge */

/**
 * §3.2 upstream colourways: separate upstream items whose derived normal and roughness shas are equal become variants of the first
 * item (input order). Returns only the groups with more than one member.
 */
export function mergeUpstreamColourways(
  items: readonly Pick<DerivedSurfaceItem, 'key' | 'maps'>[],
): { base: string; variants: string[] }[] {
  const groups = new Map<string, { base: string; variants: string[] }>();
  for (const item of items) {
    const id = `${item.maps.normal.sha256}:${item.maps.roughness.sha256}`;
    const g = groups.get(id);
    if (g) g.variants.push(item.key);
    else groups.set(id, { base: item.key, variants: [] });
  }
  return [...groups.values()].filter((g) => g.variants.length > 0);
}

/* ------------------------------------------------------------ deriveItem */

const ReceiptSchema = z.object({
  source: z.enum(DERIVE_SOURCES),
  upstreamId: z.string().min(1),
  key: z.string().regex(/^[a-z0-9-]{1,64}$/),
  url: z.url({ protocol: /^https$/ }),
  zipSha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  files: z.array(
    z.object({
      name: z.string().min(1),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      bytes: z.number().int().nonnegative(),
    }),
  ),
  licence: z.literal('CC0-1.0'),
  physicalSize: z
    .object({
      x: z.number().positive(),
      y: z.number().positive(),
      unit: z.literal('m'),
      evidence: z.literal('stated'),
    })
    .nullable(),
  authors: z.array(z.string().min(1)).optional(),
  variantOf: z.string().optional(),
  /** Security review L4 (absent on receipts of an older fetch: reported as `integrity_unknown`). */
  integrity: z
    .union([
      z.object({ assetIdChecked: z.boolean() }),
      z.object({ md5Unverified: z.array(z.string()) }),
    ])
    .optional(),
});
export type SurfaceReceipt = z.infer<typeof ReceiptSchema>;

/** The upstream checks a receipt says did not happen (security review L4). */
export function integrityGaps(receipt: SurfaceReceipt): string[] {
  const i = receipt.integrity;
  if (!i) return ['integrity_unknown'];
  if ('assetIdChecked' in i) return i.assetIdChecked ? [] : ['asset_id_unchecked'];
  return i.md5Unverified.map((f) => `md5_unverified:${f}`);
}

/** Map slots by file name: ambientCG `_Color`/`_NormalGL`/`_Roughness`/`_AmbientOcclusion`, Poly Haven `_diff_`/`_nor_gl_`/`_rough_`/`_ao_`. */
const SLOT_PATTERNS = {
  color: /(_Color\.|_diff_2k\.)/i,
  normal: /(_NormalGL\.|_nor_gl_2k\.)/i,
  roughness: /(_Roughness\.|_rough_2k\.)/i,
  ao: /(_AmbientOcclusion\.|_ao_2k\.)/i,
} as const;
type Slot = keyof typeof SLOT_PATTERNS;
const IMAGE_NAME = /\.(png|jpe?g)$/i;

interface LoadedMaps {
  receipt: SurfaceReceipt;
  failures: string[];
  files: Partial<Record<Slot, { name: string; bytes: Buffer }>>;
  dxName: string | null;
}

async function loadFetched(dir: string): Promise<LoadedMaps> {
  const receipt = ReceiptSchema.parse(
    JSON.parse((await readRegular(join(dir, 'receipt.json'), 1024 * 1024)).toString('utf8')),
  );
  const failures: string[] = [];
  const files: LoadedMaps['files'] = {};
  const images = receipt.files.filter((f) => IMAGE_NAME.test(f.name));
  const dx = images.find((f) => refuseDxNormal(f.name));
  for (const slot of Object.keys(SLOT_PATTERNS) as Slot[]) {
    const hits = images.filter((f) => SLOT_PATTERNS[slot].test(f.name) && !refuseDxNormal(f.name));
    if (hits.length > 1) throw new Error(`map_ambiguous:${slot}`);
    const hit = hits[0];
    if (!hit) {
      if (slot !== 'ao')
        failures.push(slot === 'normal' && dx ? 'normal_not_opengl' : `map_missing:${slot}`);
      continue;
    }
    if (hit.name.startsWith('/') || hit.name.split('/').some((p) => p === '..' || p === ''))
      throw new Error('receipt_file_name_invalid');
    const bytes = await readRegular(join(dir, hit.name), MAP_READ_CAP);
    if (sha256Hex(bytes) !== hit.sha256 || bytes.length !== hit.bytes)
      throw new Error(`receipt_sha_mismatch:${hit.name}`);
    files[slot] = { name: hit.name, bytes };
  }
  return { receipt, failures, files, dxName: dx?.name ?? null };
}

interface ColourDerivation {
  raw: Raw;
  aoBaked: boolean;
  sourcePx: Record<string, { w: number; h: number }>;
}
async function deriveColour(m: LoadedMaps): Promise<ColourDerivation> {
  const color = m.files.color!;
  const sourcePx: Record<string, { w: number; h: number }> = { color: await imagePx(color.bytes) };
  let raw = await resizeMap(color.bytes, DERIVE_PX);
  let aoBaked = false;
  if (m.files.ao) {
    sourcePx.ao = await imagePx(m.files.ao.bytes);
    const ao = await resizeMap(m.files.ao.bytes, DERIVE_PX, { channels: 1 });
    if (ao.width === raw.width && ao.height === raw.height) {
      raw = bakeAo(raw, ao);
      aoBaked = true;
    }
  }
  return { raw, aoBaked, sourcePx };
}
const colourChanges = (aoBaked: boolean) =>
  `resized to ${DERIVE_PX} px, ${aoBaked ? 'AO baked into colour, ' : ''}WebP`;
const RECOLOUR_CHANGE = 'recoloured (Lab hue/chroma shift)';

/** Writes `<out>/objects/<sha>.webp` exclusively; an existing object must be byte-equal (`object_conflict`). */
export async function writeObject(out: string, buffer: Buffer): Promise<string> {
  const dir = join(out, 'objects');
  await ensurePrivateDir(dir);
  const path = join(dir, `${sha256Hex(buffer)}.webp`);
  await writeOnceEqual(path, buffer);
  return path;
}
/** Exclusive write; when the file exists it must hold exactly these bytes (`file_conflict:<path>`). */
export async function writeOnceEqual(path: string, data: string | Buffer): Promise<void> {
  try {
    await writeNewFile(path, data);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    const existing = await readRegular(path, MAP_READ_CAP);
    if (!existing.equals(typeof data === 'string' ? Buffer.from(data, 'utf8') : data))
      throw new Error(`file_conflict:${path}`, { cause: e });
  }
}

export type DeriveResult =
  | {
      ok: true;
      item: DerivedSurfaceItem;
      /** Mean Lab of the product colour map and its dHash (§2 rule 5 near-duplicate check). */
      lab: [number, number, number];
      phash: string;
      /** colour + normal + roughness bytes (§3.4 tie-break). */
      totalBytes: number;
      path: string;
      /** False when the item had no AO map (the prepare report lists it under `aoSkipped`). */
      aoBaked: boolean;
      /** Upstream checks that did not happen (security review L4), e.g. `asset_id_unchecked`, `md5_unverified:<file>`. */
      integrityGaps: string[];
      /** §3.2 rev 4 tileability numbers of the product colour map (logged in the prepare report). */
      tileability: TileScore;
      /** Rev 4.2: the WebP quality of each colour map that needed the step-down below q85 (product key and variant keys). */
      colorQualityStepDown: Record<string, number>;
    }
  | { ok: false; key: string; source: string; failures: string[]; tileability?: TileScore };

/**
 * One fetched item → screened, encoded derivative (§3.2, §3.3). `variantDirs` maps each upstream-variant key of the selection item to
 * its fetched directory. Screen failures return `{ ok: false }`, and a `derive.json` an earlier run left for the item is removed, so a
 * later `generate` can never pick up a stale derivative (review item 1); integrity problems (receipt or file sha) throw.
 */
export async function deriveItem(o: {
  itemDir: string;
  selectionItem: SurfaceSelectionItem;
  variantDirs?: Readonly<Record<string, string>>;
  out: string;
}): Promise<DeriveResult> {
  const result = await deriveItemOnce(o);
  if (!result.ok)
    await rm(join(o.out, o.selectionItem.source, o.selectionItem.key, 'derive.json'), {
      force: true,
    });
  return result;
}
async function deriveItemOnce(o: {
  itemDir: string;
  selectionItem: SurfaceSelectionItem;
  variantDirs?: Readonly<Record<string, string>>;
  out: string;
}): Promise<DeriveResult> {
  const sel = o.selectionItem;
  const seen: { tile?: TileScore } = {};
  const fail = (failures: string[]): DeriveResult => ({
    ok: false,
    key: sel.key,
    source: sel.source,
    failures: [...new Set(failures)],
    ...(seen.tile ? { tileability: seen.tile } : {}),
  });
  if (!(DERIVE_SOURCES as readonly string[]).includes(sel.source))
    return fail(['source_not_allowed']);
  const base = await loadFetched(o.itemDir);
  if (
    base.receipt.source !== sel.source ||
    base.receipt.upstreamId !== sel.upstreamId ||
    base.receipt.key !== sel.key
  )
    throw new Error('receipt_selection_mismatch');
  const variants = sel.variants ?? [];
  const failures = [...base.failures];
  if (variants.length > SURFACE_MAX_VARIANTS) failures.push('too_many_variants');
  if (failures.length) return fail(failures);

  // Physical size: the stated receipt size, else the selection's measured one.
  const physicalSize = base.receipt.physicalSize
    ? { ...base.receipt.physicalSize }
    : sel.physicalSize
      ? { ...sel.physicalSize, evidence: 'measured' as const }
      : null;

  const colour = await deriveColour(base);
  const tile = tileability(colour.raw);
  seen.tile = tile;
  const normalFile = base.files.normal!;
  const roughFile = base.files.roughness!;
  const normalRaw = await resizeMap(normalFile.bytes, DERIVE_PX);
  const roughRaw = await resizeMap(roughFile.bytes, DERIVE_PX, { channels: 1 });
  const sourcePx = {
    ...colour.sourcePx,
    normal: await imagePx(normalFile.bytes),
    roughness: await imagePx(roughFile.bytes),
  };
  const enc = await encodeMaps({ color: colour.raw, normal: normalRaw, roughness: roughRaw });
  const px = (r: Raw) => ({ w: r.width, h: r.height });
  failures.push(
    ...screenItem({
      source: sel.source,
      repeat: physicalSize,
      derivedPx: { color: px(colour.raw), normal: px(normalRaw), roughness: px(roughRaw) },
      sourcePx,
      tileSeam: tile.seam,
      ...(tile.reason ? { tileReason: tile.reason } : {}),
      normalMeanBlue: normalStats(normalRaw).meanBlue,
      normalFileName: normalFile.name,
      bytes: {
        color: enc.color.map.bytes,
        normal: enc.normal.map.bytes,
        roughness: enc.roughness.map.bytes,
      },
    }),
  );
  if (!physicalSize) failures.push('size_missing');
  if (failures.length) return fail(failures);
  const repeat = { repeatWidth: physicalSize!.x, repeatHeight: physicalSize!.y };

  // Variants (selection order): upstream colourways must share normal + roughness by sha; recolours share them by construction.
  const objects: Buffer[] = [enc.color.buffer, enc.normal.buffer, enc.roughness.buffer];
  const stepDown: Record<string, number> = {};
  if (enc.color.quality !== SURFACE_ENCODING.color.quality) stepDown[sel.key] = enc.color.quality;
  // Thumbnails are rendered from the ENCODED maps as they will be served (decoded again), so `render --kind surface --set w1b` can re-derive
  // them from the uploaded objects alone and compare shas (the normal map is lossless, so it decodes to `normalRaw`).
  const thumbnail = await renderTexturedThumbnail({
    colorRaw: await decodeRgb(enc.color.buffer),
    normalRaw: await decodeRgb(enc.normal.buffer),
    ...repeat,
  });
  objects.push(thumbnail);
  const baseLab = meanLab(colour.raw);
  const recolourSiblings: { key: string; lab: number[] }[] = [{ key: sel.key, lab: baseLab }];
  const derivedVariants: DerivedSurfaceItem['variants'] = [];
  for (const v of variants) {
    let raw: Raw;
    let changes: string;
    if (v.kind === 'upstream') {
      const dir = o.variantDirs?.[v.key];
      if (!dir) {
        failures.push(`variant_dir_missing:${v.key}`);
        continue;
      }
      const m = await loadFetched(dir);
      if (
        m.receipt.source !== sel.source ||
        m.receipt.upstreamId !== v.upstreamId ||
        m.receipt.key !== v.key
      )
        throw new Error('receipt_selection_mismatch');
      if (m.failures.length) {
        failures.push(...m.failures.map((f) => `${f}@${v.key}`));
        continue;
      }
      const c = await deriveColour(m);
      const vEnc = await encodeMaps({
        color: c.raw,
        normal: await resizeMap(m.files.normal!.bytes, DERIVE_PX),
        roughness: await resizeMap(m.files.roughness!.bytes, DERIVE_PX, { channels: 1 }),
      });
      if (
        vEnc.normal.map.sha256 !== enc.normal.map.sha256 ||
        vEnc.roughness.map.sha256 !== enc.roughness.map.sha256
      )
        failures.push(`variant_maps_not_shared:${v.key}`);
      if (tileability(c.raw).seam) failures.push(`not_tileable@${v.key}`);
      raw = c.raw;
      changes = colourChanges(c.aoBaked);
    } else {
      raw = recolour(colour.raw, v);
      changes = `${colourChanges(colour.aoBaked)}, ${RECOLOUR_CHANGE}`;
      recolourSiblings.push({ key: v.key, lab: meanLab(raw) });
    }
    const vColour = await encodeColour(raw);
    if (vColour.quality !== SURFACE_ENCODING.color.quality) stepDown[v.key] = vColour.quality;
    if (vColour.map.bytes > SURFACE_ENCODING.color.capBytes)
      failures.push(`bytes_over_cap:color@${v.key}`);
    const vThumb = await renderTexturedThumbnail({
      colorRaw: await decodeRgb(vColour.buffer),
      normalRaw: await decodeRgb(enc.normal.buffer),
      ...repeat,
    });
    objects.push(vColour.buffer, vThumb);
    derivedVariants.push({
      key: v.key,
      color: vColour.map,
      thumbnail: { sha256: sha256Hex(vThumb), bytes: vThumb.length },
      changes,
    });
  }
  if (recolourSiblings.length > 1)
    failures.push(...recolourViolations(recolourSiblings).map(([k, c]) => `${c}@${k}`));
  if (failures.length) return fail(failures);

  const item: DerivedSurfaceItem = {
    key: sel.key,
    source: sel.source,
    upstreamId: base.receipt.upstreamId,
    upstreamUrl: base.receipt.url,
    zipSha256: base.receipt.zipSha256,
    physicalSize: physicalSize!,
    ...(base.receipt.authors && base.receipt.authors.length
      ? { authors: [...base.receipt.authors] }
      : {}),
    colorChanges: colourChanges(colour.aoBaked),
    maps: { color: enc.color.map, normal: enc.normal.map, roughness: enc.roughness.map },
    thumbnail: { sha256: sha256Hex(thumbnail), bytes: thumbnail.length },
    variants: derivedVariants,
  };
  for (const b of objects) await writeObject(o.out, b);
  const dir = join(o.out, sel.source, sel.key);
  await ensurePrivateDir(dir);
  const path = join(dir, 'derive.json');
  await writeOnceEqual(path, stableJson(item));
  return {
    ok: true,
    item,
    lab: baseLab,
    phash: perceptualHash(colour.raw),
    totalBytes: enc.color.map.bytes + enc.normal.map.bytes + enc.roughness.map.bytes,
    path,
    aoBaked: colour.aoBaked,
    integrityGaps: integrityGaps(base.receipt),
    tileability: tile,
    colorQualityStepDown: stepDown,
  };
}

/* -------------------------------------------------------------- compare */

export interface CompareCandidate {
  key: string;
  source: string;
  upstreamId?: string;
  /** Screen failures (empty = passed). */
  failures: readonly string[];
  /** colour + normal + roughness bytes; null when not derived. */
  totalBytes: number | null;
  thumbnailSha256?: string | null;
}
export interface CompareDecision {
  winner: string | null;
  reason: 'screen' | 'owner' | 'bytes' | 'source' | 'order' | 'both_failed';
}
/**
 * §3.4 decision rule: a screen failure loses; otherwise the owner's pick (when given); on a tie the smaller total bytes win, then
 * ambientCG, then the first candidate.
 */
export function compareDecision(
  a: CompareCandidate,
  b: CompareCandidate,
  owner?: string,
): CompareDecision {
  const okA = a.failures.length === 0;
  const okB = b.failures.length === 0;
  if (!okA && !okB) return { winner: null, reason: 'both_failed' };
  if (!okA || !okB) return { winner: okA ? a.key : b.key, reason: 'screen' };
  if (owner !== undefined) {
    if (owner !== a.key && owner !== b.key) throw new Error('compare_owner_unknown');
    return { winner: owner, reason: 'owner' };
  }
  const ba = a.totalBytes ?? Infinity;
  const bb = b.totalBytes ?? Infinity;
  if (ba !== bb) return { winner: ba < bb ? a.key : b.key, reason: 'bytes' };
  if (a.source !== b.source)
    return { winner: a.source === 'ambientcg' ? a.key : b.key, reason: 'source' };
  return { winner: a.key, reason: 'order' };
}
/** The JSON of `docs/tasks/catalog/cv2-16g/compare-surface-<group>.json`. */
export function compareRecord(
  group: string,
  a: CompareCandidate,
  b: CompareCandidate,
  decision: CompareDecision,
) {
  const row = (c: CompareCandidate) => ({
    key: c.key,
    source: c.source,
    upstreamId: c.upstreamId ?? null,
    failures: [...c.failures],
    totalBytes: c.totalBytes,
    thumbnailSha256: c.thumbnailSha256 ?? null,
  });
  return {
    schemaVersion: 1,
    kind: 'surface-compare',
    group,
    rule: 'screen failure loses; else owner pick; tie: smaller total bytes, then ambientCG',
    derive: { px: DERIVE_PX, thumbnail: `${THUMB_PX}px, ${PATCH_M} m patch, fixed light` },
    candidates: [row(a), row(b)],
    decision,
    renders: 'app-viewer 4 x 3 m renders (16g) are produced outside surface-derive.ts',
  };
}

export const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
const SHA_RE = /^[0-9a-f]{64}$/;
const objectImg = (sha: string | null | undefined, base: string, alt: string, px: number) =>
  sha && SHA_RE.test(sha)
    ? `<img src="${escapeHtml(`${base}${sha}.webp`)}" width="${px}" height="${px}" alt="${escapeHtml(alt)}">`
    : `<div class="none" style="width:${px}px;height:${px}px">—</div>`;
const SHEET_STYLE =
  'body{font-family:system-ui,sans-serif;margin:16px;color:#222;background:#fff}' +
  'table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:6px;vertical-align:top;text-align:left}' +
  '.none{display:flex;align-items:center;justify-content:center;background:#eee}' +
  '.chips{display:flex;flex-wrap:wrap;gap:6px}.chip{font-size:12px;text-align:center}.bad{color:#b00020}';
const page = (title: string, body: string) =>
  `<!doctype html>\n<html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${SHEET_STYLE}</style></head><body>\n${body}\n</body></html>\n`;

/** One contact sheet: per group both thumbnails side by side at the same size, names, bytes, screens and the decision. */
export function compareSheet(
  pairs: readonly {
    group: string;
    a: CompareCandidate;
    b: CompareCandidate;
    decision: CompareDecision;
  }[],
  objectsBase = '../objects/',
): string {
  const cell = (c: CompareCandidate, d: CompareDecision) =>
    `<td>${objectImg(c.thumbnailSha256, objectsBase, c.key, 256)}<br><b>${escapeHtml(c.key)}</b>${d.winner === c.key ? ' ✓' : ''}<br>${escapeHtml(c.source)}${c.upstreamId ? ` · ${escapeHtml(c.upstreamId)}` : ''}<br>${c.totalBytes === null ? '—' : `${c.totalBytes} B`}<br>${c.failures.length ? `<span class="bad">${escapeHtml(c.failures.join(', '))}</span>` : 'ekranlar geçti'}</td>`;
  const rows = pairs
    .map(
      (p) =>
        `<tr><th>${escapeHtml(p.group)}<br><small>${escapeHtml(p.decision.reason)}</small></th>${cell(p.a, p.decision)}${cell(p.b, p.decision)}</tr>`,
    )
    .join('\n');
  return page(
    'Yüzey karşılaştırma',
    `<h1>Yüzey karşılaştırma (CV2-16b1b §3.4)</h1>\n<p>Aynı 1024 px, aynı tekrar ölçüsü, aynı ışık; ${PATCH_M} m × ${PATCH_M} m yama. Uygulama görüntüleyici 4 × 3 m görüntüleri (16g) ayrıca üretilir.</p>\n<table>\n<tr><th>Grup</th><th>A</th><th>B</th></tr>\n${rows}\n</table>`,
  );
}

/* ---------------------------------------------------------- sample sheet */

/**
 * §7 sample sheet for the owner's signature: per record the thumbnail, Turkish name, leaf, repeat size, tier, price "TL/m² (tahmini)"
 * and the variant chips with their thumbnails; a signature line at the end. All text is HTML-escaped.
 */
export function surfaceSampleSheet(set: SurfaceSet, objectsBase = '../objects/'): string {
  const tiers = loadSurfacePriceTiers();
  const fmt = new Intl.NumberFormat('tr-TR');
  const rows = set.records
    .map((r) => {
      const tierName = r.tier
        ? ((tiers.leaves[r.categorySlug] ?? []).find((t) => t.key === r.tier)?.nameTr ?? r.tier)
        : '—';
      const rw = Number(r.spec.repeatWidth);
      const rh = Number(r.spec.repeatHeight);
      const size = rw > 0 && rh > 0 ? `${rw} m × ${rh} m` : '—';
      const chips = (r.variants ?? [])
        .map(
          (v, i) =>
            `<div class="chip">${objectImg(r.images[i + 1]?.sha256, objectsBase, v.nameTr, 64)}<br>${escapeHtml(v.nameTr)}</div>`,
        )
        .join('');
      return `<tr><td>${objectImg(r.images[0]?.sha256, objectsBase, r.nameTr, 128)}</td><td><b>${escapeHtml(r.nameTr)}</b><br><small>${escapeHtml(r.productKey)}</small></td><td>${escapeHtml(r.categorySlug)}</td><td>${escapeHtml(size)}</td><td>${escapeHtml(tierName)}</td><td>${escapeHtml(`${fmt.format(r.price)} TL/m² (tahmini)`)}</td><td><div class="chips">${chips || '—'}</div></td></tr>`;
    })
    .join('\n');
  return page(
    'Yüzey numune föyü',
    `<h1>Yüzey numune föyü — ${escapeHtml(set.setId)}</h1>\n<p>${set.records.length} ürün. Fiyatlar m² başına tahminidir.</p>\n<table>\n<tr><th>Görsel</th><th>Ad</th><th>Kategori</th><th>Tekrar ölçüsü</th><th>Seviye</th><th>Fiyat</th><th>Renk seçenekleri</th></tr>\n${rows}\n</table>\n<p style="margin-top:32px">Onaylayan: ______________________ &nbsp; Tarih: ____________ &nbsp; İmza: ______________________</p>`,
  );
}
