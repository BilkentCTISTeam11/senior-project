/**
 * OC-30 step 1 (spec S4 "Normalise", "Measure", "Dedup", A16 zips): pure-ish helpers of the ingest (sharp and the system
 * `unzip` only). Masters are never modified; the runtime pack is made from them.
 */
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { grainOf } from '../../../src/photo-model/swatch-grain';
import { linearToLabExact, logContrast, yOf } from '../../../src/photo-model/material-tint';

export const RUNTIME_COLOUR_EDGE = 1024;
export const RUNTIME_MAP_EDGE = 512;
export const THUMB_EDGE = 256;

/** The map files an ambientCG 2K-JPG zip may carry that the ingest keeps (anything else is left inside the zip). */
export const ACG_MAP_NAME = /^([A-Za-z]+[0-9]+[A-Z]?)_2K-JPG_(Color|NormalGL|Roughness|Metalness|Opacity|Displacement|AmbientOcclusion)\.jpg$/;
export const ACG_MAX_UNZIPPED_BYTES = 120 * 1024 * 1024;

/** The entries of a zip to extract (A16): listed and sized first; only expected names, no folders, no `..`; size capped. */
export function zipPlan(listing: { name: string; size: number }[], assetId: string): string[] {
  const total = listing.reduce((sum, e) => sum + e.size, 0);
  if (total > ACG_MAX_UNZIPPED_BYTES) throw new Error(`zip too large unpacked (${total})`);
  return listing.map((e) => e.name).filter((name) => {
    if (name.includes('/') || name.includes('\\') || name.includes('..')) return false;
    const m = ACG_MAP_NAME.exec(name);
    return m !== null && m[1] === assetId;
  });
}

/** The zip listed with `unzip -Z` (zipinfo: permissions, sizes, names), planned (`zipPlan`), then `unzip -j -o` the planned names into `dir`. */
export function unzipExpected(zipPath: string, dir: string, assetId: string): string[] {
  const out = execFileSync('unzip', ['-Z', zipPath], { encoding: 'utf8' });
  const listing: { name: string; size: number }[] = [];
  for (const line of out.split('\n')) {
    // -rw-a--     6.3 fat  2340108 bx defN 23-Jan-01 00:00 Marble016_2K-JPG_Color.jpg
    const m = /^[-dlrwxsStTa]{7,10}\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+\S+\s+(.+)$/.exec(line.trim());
    if (m) listing.push({ size: Number(m[1]), name: m[2]! });
    if (/^l/.test(line.trim())) throw new Error(`zip holds a symlink: ${line.trim()}`);
  }
  const names = zipPlan(listing, assetId);
  if (names.length > 0) execFileSync('unzip', ['-j', '-o', '-q', zipPath, ...names, '-d', dir]);
  return names;
}

/** Colour runtime map: sRGB JPEG q85, at most 1024 (never enlarged). */
export async function runtimeColour(master: Buffer): Promise<Buffer> {
  return sharp(master).removeAlpha().toColourspace('srgb').resize({ width: RUNTIME_COLOUR_EDGE, height: RUNTIME_COLOUR_EDGE, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
}
/** Normal runtime map (OpenGL convention as delivered): JPEG q85 at most 512. */
export async function runtimeNormal(master: Buffer): Promise<Buffer> {
  return sharp(master).removeAlpha().resize({ width: RUNTIME_MAP_EDGE, height: RUNTIME_MAP_EDGE, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
}
/**
 * Metallic-roughness runtime map (glTF: G roughness, B metallic; R 255): the roughness map rescaled so its mean is the class
 * roughness (A nit 21: `roughnessFactor` is then 1), B 255 (the row's metallic factor scales it). JPEG q82, at most 512.
 */
export async function runtimeMr(roughness: Buffer, mean: number): Promise<Buffer> {
  const { data, info } = await sharp(roughness).greyscale().resize({ width: RUNTIME_MAP_EDGE, height: RUNTIME_MAP_EDGE, fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
  const n = info.width * info.height;
  let m = 0;
  for (let i = 0; i < n; i++) m += data[i]!;
  m = m / n / 255;
  const out = Buffer.alloc(n * 3);
  for (let i = 0; i < n; i++) {
    out[i * 3] = 255;
    out[i * 3 + 1] = Math.round(Math.min(1, Math.max(0.03, (data[i]! / 255) * (m > 0 ? mean / m : 1))) * 255);
    out[i * 3 + 2] = 255;
  }
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 3 } }).jpeg({ quality: 82 }).toBuffer();
}
/** The fluted-glass normal (one convex flute a period, an arc of ±70°), 128 × 8 PNG; deterministic (C §7). */
export async function flutedNormal(): Promise<Buffer> {
  const w = 128, h = 8, out = Buffer.alloc(w * h * 3);
  for (let x = 0; x < w; x++) {
    const a = (((x + 0.5) / w) * 2 - 1) * ((70 * Math.PI) / 180);
    for (let y = 0; y < h; y++) { const i = (y * w + x) * 3; out[i] = Math.round((Math.sin(a) * 0.5 + 0.5) * 255); out[i + 1] = 128; out[i + 2] = Math.round((Math.cos(a) * 0.5 + 0.5) * 255); }
  }
  return sharp(out, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
}
/** A flat thumbnail of a map, or of a colour (parametric rows). */
export async function thumbOf(colour: Buffer | null, linear: readonly number[]): Promise<Buffer> {
  if (colour) return sharp(colour).resize({ width: THUMB_EDGE, height: THUMB_EDGE, fit: 'cover' }).jpeg({ quality: 82 }).toBuffer();
  const enc = (v: number) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
  return sharp({ create: { width: THUMB_EDGE, height: THUMB_EDGE, channels: 3, background: { r: enc(linear[0]!), g: enc(linear[1]!), b: enc(linear[2]!) } } }).jpeg({ quality: 82 }).toBuffer();
}

export interface Measured { colourLab: [number, number, number]; contrast: number; grainAngleDeg: number | null; anisotropy: number; hueSpreadDeg: number; dctHash: string }

/** The colour map's measures (spec S4 "Measure"). */
export async function measureColour(colour: Buffer): Promise<Measured> {
  const { data, info } = await sharp(colour).removeAlpha().resize({ width: 384, height: 384, fit: 'inside' }).raw().toBuffer({ resolveWithObject: true });
  const n = info.width * info.height;
  const lut = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const mean = [0, 0, 0];
  let sx = 0, sy = 0, count = 0;
  for (let p = 0; p < n; p++) {
    const rgb = [lut(data[p * 3]!), lut(data[p * 3 + 1]!), lut(data[p * 3 + 2]!)];
    for (let c = 0; c < 3; c++) mean[c]! += rgb[c]!;
    const lab = linearToLabExact(rgb);
    const chroma = Math.hypot(lab[1], lab[2]);
    if (chroma > 8) { const h = Math.atan2(lab[2], lab[1]); sx += Math.cos(h); sy += Math.sin(h); count++; }
  }
  const colourLab = linearToLabExact(mean.map((v) => v / n)).map((v) => Math.round(v * 100) / 100) as [number, number, number];
  // Circular standard deviation of hue over the chromatic pixels (0 when there are none).
  const r = count > 0 ? Math.hypot(sx, sy) / count : 1;
  const hueSpreadDeg = Math.round((Math.sqrt(-2 * Math.log(Math.max(1e-9, r))) * 180) / Math.PI * 10) / 10;
  const grain = grainOf({ data: new Uint8Array(data), width: info.width, height: info.height });
  return { colourLab, contrast: await logContrast(colour), grainAngleDeg: grain.angle, anisotropy: grain.coherence, hueSpreadDeg, dctHash: await dctHash(colour) };
}

/** A 64-bit DCT hash of a 32 px grey copy (the 8 × 8 low frequencies against their median), as 16 hex digits. */
export async function dctHash(image: Buffer): Promise<string> {
  const { data } = await sharp(image).greyscale().resize(32, 32, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  const coeffs: number[] = [];
  for (let u = 0; u < 8; u++) for (let v = 0; v < 8; v++) {
    let s = 0;
    for (let x = 0; x < 32; x++) for (let y = 0; y < 32; y++) s += data[y * 32 + x]! * Math.cos(((2 * x + 1) * u * Math.PI) / 64) * Math.cos(((2 * y + 1) * v * Math.PI) / 64);
    coeffs.push(s);
  }
  const rest = coeffs.slice(1);
  const median = [...rest].sort((a, b) => a - b)[Math.floor(rest.length / 2)]!;
  let bits = 0n;
  coeffs.forEach((c, i) => { if (i > 0 && c > median) bits |= 1n << BigInt(i); });
  return bits.toString(16).padStart(16, '0');
}
export const hamming = (a: string, b: string): number => { let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`), n = 0; while (x) { n += Number(x & 1n); x >>= 1n; } return n; };

/** The automatic tint mode (spec S4): FIXED for multi-colour, TWO_POINT for veined marble/onyx, GAIN otherwise. */
export function autoTintMode(m: Pick<Measured, 'hueSpreadDeg'>, category: string): 'GAIN' | 'TWO_POINT' | 'FIXED' {
  if (m.hueSpreadDeg > 35) return 'FIXED';
  if (/^(marble|onyx)$/i.test(category)) return 'TWO_POINT';
  return 'GAIN';
}

export { yOf };
