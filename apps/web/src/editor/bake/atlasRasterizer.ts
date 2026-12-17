/**
 * S7-03 (Işık-3): UV2 lightmap G-buffer rasterizer, physical irradiance recovery (with π factor),
 * 4 px seam dilation, and (S7-06a) display exposure + HDR sRGB encoder with a highlight shoulder.
 *
 * Coordinate convention: `flipY = false` (row 0 = v = 0, top-down) everywhere — matches WebGPU
 * `copyTextureToBuffer`, `BakeAtlasCamera` `vec2i(floor(uv * resolution))`, and Three.js `lightMap`
 * when loaded with `texture.flipY = false`.
 */

import { nightShare } from '../render/exposure';
import { encodeRgbaToWebp } from './webpEncode';

export const ALBEDO_RECOVERY_FLOOR = 0.08;
export const DEFAULT_DILATION_PASSES = 4;

export interface RasterizeMeshInput {
  /** World-space positions (3 floats per vertex). */
  worldPositions: Float32Array;
  /** World-space unit normals (3 floats per vertex). */
  worldNormals: Float32Array;
  /** UV1 lightmap coordinates in `[0, 1]` (2 floats per vertex). */
  uv1: Float32Array;
  /** Triangle index buffer (or null for non-indexed geometry). */
  indices: ArrayLike<number> | null;
  /** Receiver's flattened linear diffuse albedo RGB in `[0, 1]`. */
  albedoRgb: readonly [number, number, number];
}

export interface AtlasGBuffer {
  width: number;
  height: number;
  /** RGBA32F: `(worldX, worldY, worldZ, valid)` where `valid = 1` for covered texels, `0.75` for denoise padding and `0` for empty. */
  posData: Float32Array;
  /** RGBA32F: `(worldNx, worldNy, worldNz, 1)` for `BakeAtlasCamera`. */
  normData: Float32Array;
  /** RGBA32F in `[0, 1]`: `(nx*0.5+0.5, ny*0.5+0.5, nz*0.5+0.5, 1)` for `OIDNDenoiser.denoise()`. */
  oidnNormalData: Float32Array;
  /** RGBA32F in `[0, 1]`: `(albedoR, albedoG, albedoB, 1)` for `OIDNDenoiser.denoise()` and irradiance recovery. */
  albedoData: Float32Array;
  validTexels: number;
  /** Number of sampled texels, including temporary padding. */
  traceTexels: number;
}

const abortErr = (): Error => Object.assign(new Error('aborted'), { name: 'AbortError' });

function edgeFn(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (cx - ax) * (by - ay) - (cy - ay) * (bx - ax);
}

/**
 * Software-rasterizes meshes into UV1 G-buffer textures (`flipY = false`).
 * Yields every `yieldEveryTris` triangles so the editor main thread stays responsive.
 */
export async function rasterizeAtlasGBuffer(
  meshes: readonly RasterizeMeshInput[],
  width: number,
  height: number,
  options?: { signal?: AbortSignal; yieldEveryTris?: number; padForDenoise?: boolean },
): Promise<AtlasGBuffer> {
  const count = width * height;
  const posData = new Float32Array(count * 4);
  const normData = new Float32Array(count * 4);
  const oidnNormalData = new Float32Array(count * 4);
  const albedoData = new Float32Array(count * 4);
  let validTexels = 0;

  const yieldEvery = options?.yieldEveryTris ?? 2500;
  let processedTris = 0;

  for (const mesh of meshes) {
    if (options?.signal?.aborted) throw abortErr();
    const { worldPositions, worldNormals, uv1, indices, albedoRgb } = mesh;
    const triCount = indices ? Math.floor(indices.length / 3) : Math.floor(worldPositions.length / 9);
    const ar = Math.max(0, Math.min(1, albedoRgb[0]));
    const ag = Math.max(0, Math.min(1, albedoRgb[1]));
    const ab = Math.max(0, Math.min(1, albedoRgb[2]));

    for (let t = 0; t < triCount; t++) {
      if (++processedTris % yieldEvery === 0) {
        if (options?.signal?.aborted) throw abortErr();
        await new Promise<void>((r) => setTimeout(r, 0));
      }

      const i0 = indices ? indices[t * 3]! : t * 3;
      const i1 = indices ? indices[t * 3 + 1]! : t * 3 + 1;
      const i2 = indices ? indices[t * 3 + 2]! : t * 3 + 2;

      const x0 = uv1[i0 * 2]! * width;
      const y0 = uv1[i0 * 2 + 1]! * height;
      const x1 = uv1[i1 * 2]! * width;
      const y1 = uv1[i1 * 2 + 1]! * height;
      const x2 = uv1[i2 * 2]! * width;
      const y2 = uv1[i2 * 2 + 1]! * height;

      const area = edgeFn(x0, y0, x1, y1, x2, y2);
      if (Math.abs(area) < 1e-6) continue;
      const invArea = 1 / area;

      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
      const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2)));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
      const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2)));

      const p0x = worldPositions[i0 * 3]!;
      const p0y = worldPositions[i0 * 3 + 1]!;
      const p0z = worldPositions[i0 * 3 + 2]!;
      const p1x = worldPositions[i1 * 3]!;
      const p1y = worldPositions[i1 * 3 + 1]!;
      const p1z = worldPositions[i1 * 3 + 2]!;
      const p2x = worldPositions[i2 * 3]!;
      const p2y = worldPositions[i2 * 3 + 1]!;
      const p2z = worldPositions[i2 * 3 + 2]!;

      const n0x = worldNormals[i0 * 3]!;
      const n0y = worldNormals[i0 * 3 + 1]!;
      const n0z = worldNormals[i0 * 3 + 2]!;
      const n1x = worldNormals[i1 * 3]!;
      const n1y = worldNormals[i1 * 3 + 1]!;
      const n1z = worldNormals[i1 * 3 + 2]!;
      const n2x = worldNormals[i2 * 3]!;
      const n2y = worldNormals[i2 * 3 + 1]!;
      const n2z = worldNormals[i2 * 3 + 2]!;

      for (let py = minY; py <= maxY; py++) {
        const cy = py + 0.5;
        for (let px = minX; px <= maxX; px++) {
          const cx = px + 0.5;
          const w0 = edgeFn(x1, y1, x2, y2, cx, cy) * invArea;
          const w1 = edgeFn(x2, y2, x0, y0, cx, cy) * invArea;
          const w2 = edgeFn(x0, y0, x1, y1, cx, cy) * invArea;
          if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;

          const idx = (py * width + px) * 4;
          if (posData[idx + 3] === 0) validTexels++;

          posData[idx] = w0 * p0x + w1 * p1x + w2 * p2x;
          posData[idx + 1] = w0 * p0y + w1 * p1y + w2 * p2y;
          posData[idx + 2] = w0 * p0z + w1 * p1z + w2 * p2z;
          posData[idx + 3] = 1;

          let nx = w0 * n0x + w1 * n1x + w2 * n2x;
          let ny = w0 * n0y + w1 * n1y + w2 * n2y;
          let nz = w0 * n0z + w1 * n1z + w2 * n2z;
          const nLen = Math.hypot(nx, ny, nz);
          if (nLen > 1e-6) {
            nx /= nLen;
            ny /= nLen;
            nz /= nLen;
          } else {
            nx = 0;
            ny = 1;
            nz = 0;
          }

          normData[idx] = nx;
          normData[idx + 1] = ny;
          normData[idx + 2] = nz;
          normData[idx + 3] = 1;

          oidnNormalData[idx] = nx * 0.5 + 0.5;
          oidnNormalData[idx + 1] = ny * 0.5 + 0.5;
          oidnNormalData[idx + 2] = nz * 0.5 + 0.5;
          oidnNormalData[idx + 3] = 1;

          albedoData[idx] = ar;
          albedoData[idx + 1] = ag;
          albedoData[idx + 2] = ab;
          albedoData[idx + 3] = 1;
        }
      }
    }
  }

  const result = { width, height, posData, normData, oidnNormalData, albedoData, validTexels, traceTexels: validTexels };
  if (options?.padForDenoise && validTexels && validTexels < count) await padDenoiseGuides(result, options.signal);
  return result;
}

// The camera traces samples with w >= 0.5. Only w = 1 belongs to a real chart.
// A small, exact binary fraction lets us use the same allocation even on 2048² atlases.
const GUIDE_PADDING = 0.75;
const offsets: { x: number; y: number; d2: number }[] = [];
for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
  if (x || y) offsets.push({ x, y, d2: x * x + y * y });
}
offsets.sort((a, b) => a.d2 - b.d2);

/**
 * Black gaps between small UV islands become coloured seams when denoised as a single image.
 * Extend the closest real surface by two pixels BEFORE tracing. Copy all four guides from the
 * same texel, never extend a previous copy and never include a copy in exposure or final dilation.
 */
async function padDenoiseGuides(gbuf: AtlasGBuffer, signal?: AbortSignal): Promise<void> {
  const { width, height, posData } = gbuf;
  const channels = [posData, gbuf.normData, gbuf.oidnNormalData, gbuf.albedoData];
  for (let y = 0; y < height; y++) {
    if (y && y % 64 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (signal?.aborted) throw abortErr();
    for (let x = 0; x < width; x++) {
      const dest = (y * width + x) * 4;
      if (posData[dest + 3]) continue;
      for (const delta of offsets) {
        const nx = x + delta.x;
        const ny = y + delta.y;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const src = (ny * width + nx) * 4;
        if (posData[src + 3] !== 1) continue;
        for (const channel of channels) channel.copyWithin(dest, src, src + 4);
        posData[dest + 3] = GUIDE_PADDING;
        gbuf.traceTexels++;
        break;
      }
    }
  }
}

export function linearToSrgbByte(v: number): number {
  const c = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, s)) * 255);
}

/**
 * S7-06a: display exposure of the bake. three r186 adds `lightMapTexel.rgb * lightMapIntensity` to the indirect diffuse
 * irradiance with no π factor, in the display rig's units (`three/displayRig.ts`: a wall at display irradiance ≈ 2.2 reads
 * ≈ 194/255 under NeutralToneMapping). The tracer recovers lux, so the lightmap stores `k · E_lux` (display irradiance).
 */
/** Displayed key (log-average room-facing shell irradiance), by day and (S7-07c layout C) at night. The display rig stays at
 * 0.08× base with no directional key while a lightmap is bound. */
export const BAKE_DISPLAY_TARGET = 2.0;
/** A local desk light can exceed the log-average shell by more than an order of magnitude.
 * Leave five stops above the key for this contrast before camera tone mapping. The v2 binder
 * reads the recorded headroom per bake, including the original value of 8 on older lightmaps. */
export const LIGHTMAP_HEADROOM = 64;
/** Begin the shared RGB shoulder at 12 times the key, preserving hue through highlights. */
export const HIGHLIGHT_KNEE = 24;
export const BAKE_K_MIN = 1e-4;
export const BAKE_K_MAX = 50;
/** Same guards as the render path (`render/exposure.ts`): log delta and the black level of a scene with no light. */
export const BAKE_LOG_DELTA = 1e-4;
export const BAKE_BLACK_LEVEL = 1e-6;
/** Texels darker than this share of the weighted mean luminance count as occluded and stay out of the exposure key. */
export const BAKE_OCCLUDED_SHARE = 0.01;

const luminance = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

export interface RecoveredIrradiance {
  /** Physical irradiance (lux), RGB per texel, gutters dilated. */
  irr: Float32Array;
  /** 1 for texels covered by a chart (before dilation), 0 for gutters / empty atlas. */
  valid: Uint8Array;
  width: number;
  height: number;
}

/**
 * Recovers physical diffuse irradiance `E = π · L_denoised / max(ρ, 0.08)` on valid texels (B-2) and dilates valid texels
 * into empty chart gutters (`dilationPasses`, 8-connected, interior texels never altered).
 */
export function recoverIrradiance(
  denoisedRadianceRgba: Float32Array,
  albedoRgba: Float32Array,
  posRgba: Float32Array,
  width: number,
  height: number,
  dilationPasses = DEFAULT_DILATION_PASSES,
): RecoveredIrradiance {
  const count = width * height;
  const irr = new Float32Array(count * 3);
  const valid = new Uint8Array(count);
  const finite = (v: number | undefined) => (v !== undefined && Number.isFinite(v) ? Math.max(0, v) : 0);

  for (let i = 0; i < count; i++) {
    const idx = i * 4;
    if (posRgba[idx + 3] !== 1) continue;
    valid[i] = 1;
    irr[i * 3] = (Math.PI * finite(denoisedRadianceRgba[idx])) / Math.max(ALBEDO_RECOVERY_FLOOR, albedoRgba[idx]!);
    irr[i * 3 + 1] = (Math.PI * finite(denoisedRadianceRgba[idx + 1])) / Math.max(ALBEDO_RECOVERY_FLOOR, albedoRgba[idx + 1]!);
    irr[i * 3 + 2] = (Math.PI * finite(denoisedRadianceRgba[idx + 2])) / Math.max(ALBEDO_RECOVERY_FLOOR, albedoRgba[idx + 2]!);
  }

  let curIrr = irr;
  let curValid: Uint8Array = new Uint8Array(valid);
  for (let pass = 0; pass < dilationPasses; pass++) {
    const nextIrr = new Float32Array(curIrr);
    const nextValid = new Uint8Array(curValid);
    let filled = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (curValid[i]) continue;
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= width) continue;
            const ni = ny * width + nx;
            if (!curValid[ni]) continue;
            sr += curIrr[ni * 3]!;
            sg += curIrr[ni * 3 + 1]!;
            sb += curIrr[ni * 3 + 2]!;
            n++;
          }
        }
        if (n > 0) {
          nextIrr[i * 3] = sr / n;
          nextIrr[i * 3 + 1] = sg / n;
          nextIrr[i * 3 + 2] = sb / n;
          nextValid[i] = 1;
          filled++;
        }
      }
    }
    curIrr = nextIrr;
    curValid = nextValid;
    if (filled === 0) break;
  }

  return { irr: curIrr, valid, width, height };
}

export type BakeTimeOfDayMode = 'day' | 'night';

export interface BakeExposure {
  /** Multiplier from lux to display irradiance. */
  k: number;
  /** Area-weighted log-average luminance (lux) of the weighted texels; 0 for a black scene. */
  keyIrradiance: number;
  /**
   * S7-07a (§9 item 2) / S7-07c: the share of the day level the baked camera displays: 1 by day, `nightShare(E_key)`
   * (`NIGHT_SHARE_MIN`..`NIGHT_SHARE_MAX`, `render/exposure.ts`) at night, 0 for a black scene. Layout C: the texels carry no
   * share (k puts both times of day at `BAKE_DISPLAY_TARGET`), the camera applies it. Independent of the k clamp.
   */
  adaptation: number;
}

/**
 * The texels the exposure key reads, each with its weight: valid, `weight > 0` (room-facing shell), and not occluded
 * (irradiance luminance at least `BAKE_OCCLUDED_SHARE` of the weighted mean). Shared by `computeBakeExposure` and
 * `displayLogLuminance` so both average over the same texels (S7-07a §9 item 4).
 */
function forEachKeyTexel(
  recovered: Pick<RecoveredIrradiance, 'irr' | 'valid'>,
  weight: Float32Array | undefined,
  visit: (index: number, weight: number, irradianceLuminance: number) => void,
): void {
  const { irr, valid } = recovered;
  const lum = (i: number): number => {
    const y = luminance(irr[i * 3]!, irr[i * 3 + 1]!, irr[i * 3 + 2]!);
    return Number.isFinite(y) && y > 0 ? y : 0;
  };
  let msum = 0;
  let mw = 0;
  for (let i = 0; i < valid.length; i++) {
    if (!valid[i]) continue;
    const w = weight ? weight[i]! : 1;
    if (!(w > 0)) continue;
    msum += w * lum(i);
    mw += w;
  }
  const floor = mw > 0 ? (BAKE_OCCLUDED_SHARE * msum) / mw : 0;
  for (let i = 0; i < valid.length; i++) {
    if (!valid[i]) continue;
    const w = weight ? weight[i]! : 1;
    if (!(w > 0)) continue;
    const y = lum(i);
    if (y < floor) continue;
    visit(i, w, y);
  }
}

/**
 * The display exposure of one time of day: `E_key` = area-weighted log-average luminance over the texels whose `weight` is
 * > 0 (room-facing shell texels, weight = the chart's world area / its valid texels), then `k = BAKE_DISPLAY_TARGET / E_key`
 * for both times of day. S7-07c (layout C, architect D1): night texels keep the day's key, precision, highlight headroom and
 * rig ratio; the night share (`nightShare`, owner decision 3b) is recorded as `adaptation` and applied by the baked camera
 * (`bakedExposure`). A black scene keeps `k = 1`. `weight` omitted = every valid texel counts with weight 1.
 *
 * Occluded texels (floor under flush furniture, wall behind a wardrobe, shell inside intersecting geometry) are valid and
 * room-facing but receive ~0 lux; in a log-average a few of them would halve the key and blow the room out. Texels below
 * `BAKE_OCCLUDED_SHARE` of the weighted mean luminance are therefore left out of the key (review S7-06 #1).
 */
export function computeBakeExposure(
  recovered: Pick<RecoveredIrradiance, 'irr' | 'valid'>,
  mode: BakeTimeOfDayMode,
  weight?: Float32Array,
  skyOnly = false,
): BakeExposure {
  let sum = 0;
  let wsum = 0;
  forEachKeyTexel(recovered, weight, (_i, w, y) => {
    sum += w * Math.log(BAKE_LOG_DELTA + y);
    wsum += w;
  });
  const key = wsum > 0 ? Math.max(0, Math.exp(sum / wsum) - BAKE_LOG_DELTA) : 0;
  if (!(key > BAKE_BLACK_LEVEL)) return { k: 1, keyIrradiance: 0, adaptation: 0 };
  const adaptation = mode === 'day' ? 1 : nightShare(key, skyOnly);
  if (adaptation === null) return { k: 1, keyIrradiance: 0, adaptation: 0 };
  const k = Math.min(BAKE_K_MAX, Math.max(BAKE_K_MIN, BAKE_DISPLAY_TARGET / key));
  return { k, keyIrradiance: key, adaptation };
}

/** Per-channel white-balance gains (linear sRGB); `[1, 1, 1]` is no balance. */
export type WhiteBalanceGains = readonly [number, number, number];
export const NEUTRAL_WHITE_BALANCE: WhiteBalanceGains = [1, 1, 1];

const finiteGain = (g: number | undefined): number => (g !== undefined && Number.isFinite(g) && g > 0 ? g : 1);

/**
 * The mode's display transform before any encoding: `x = gains ⊙ (k · v)`. The lightmap applies it to irradiance
 * (`storedDisplayIrradiance`), the S7-07b reflection probe to radiance. A non-finite or non-positive k gives 0; a
 * non-finite or non-positive gain counts as 1. Writes into `out`.
 */
export function displayExposed(
  r: number,
  g: number,
  b: number,
  k: number,
  gains: WhiteBalanceGains,
  out: [number, number, number],
): [number, number, number] {
  const scale = Number.isFinite(k) && k > 0 ? k : 0;
  out[0] = r * scale * finiteGain(gains[0]);
  out[1] = g * scale * finiteGain(gains[1]);
  out[2] = b * scale * finiteGain(gains[2]);
  return out;
}

/**
 * The display irradiance a texel stores, before the 8-bit sRGB encode (S7-07a §9 item 12): `x = gains ⊙ (k · E)`, then the
 * highlight shoulder on the brightest channel. One scale keeps the RGB ratios of bright warm patches.
 */
export function storedDisplayIrradiance(
  r: number,
  g: number,
  b: number,
  k: number,
  gains: WhiteBalanceGains,
  out: [number, number, number],
): [number, number, number] {
  displayExposed(r, g, b, k, gains, out);
  let x = out[0];
  let y = out[1];
  let z = out[2];
  const peak = Math.max(x, y, z);
  if (peak > HIGHLIGHT_KNEE && Number.isFinite(peak)) {
    const f = highlightShoulder(peak) / peak;
    x *= f;
    y *= f;
    z *= f;
  }
  out[0] = Math.min(LIGHTMAP_HEADROOM, x);
  out[1] = Math.min(LIGHTMAP_HEADROOM, y);
  out[2] = Math.min(LIGHTMAP_HEADROOM, z);
  return out;
}

/**
 * S7-07a §5 / §9 item 4: area-weighted log-average luminance of the displayed radiance `albedo · stored / π` (three's
 * Lambert, `stored` = `storedDisplayIrradiance`, white balance included). Same texels and weights as the exposure key:
 * room-facing shell texels, occlusion tested on the irradiance. 8-bit quantisation is not modelled. At most
 * `BAKE_BLACK_LEVEL` for a black field.
 */
export function displayLogLuminance(
  recovered: Pick<RecoveredIrradiance, 'irr' | 'valid'>,
  albedoRgba: Float32Array,
  k: number,
  gains: WhiteBalanceGains = NEUTRAL_WHITE_BALANCE,
  weight?: Float32Array,
): number {
  const { irr } = recovered;
  const stored: [number, number, number] = [0, 0, 0];
  let sum = 0;
  let wsum = 0;
  forEachKeyTexel(recovered, weight, (i, w) => {
    storedDisplayIrradiance(irr[i * 3]!, irr[i * 3 + 1]!, irr[i * 3 + 2]!, k, gains, stored);
    const a = i * 4;
    const y = luminance(albedoRgba[a]! * stored[0], albedoRgba[a + 1]! * stored[1], albedoRgba[a + 2]! * stored[2]) / Math.PI;
    sum += w * Math.log(BAKE_LOG_DELTA + (Number.isFinite(y) && y > 0 ? y : 0));
    wsum += w;
  });
  return wsum > 0 ? Math.max(0, Math.exp(sum / wsum) - BAKE_LOG_DELTA) : 0;
}

/**
 * Highlight shoulder: identity up to `knee`, then `knee + (H − knee)(1 − e^{−(x − knee)/(H − knee)})` (C¹ at the knee,
 * asymptote `H`), so a scallop under a spot keeps its gradient instead of clipping.
 */
export function highlightShoulder(x: number, knee = HIGHLIGHT_KNEE, headroom = LIGHTMAP_HEADROOM): number {
  if (!(x > 0)) return 0;
  if (x <= knee) return x;
  const span = headroom - knee;
  return knee + span * (1 - Math.exp(-(x - knee) / span));
}

export interface EncodedLightmap {
  /** sRGB RGBA8 pixels of `T(k · E) / LIGHTMAP_HEADROOM`, ready for `ImageData` -> WebP encoding. */
  srgbRgba: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * S7-06a: encodes recovered irradiance as display irradiance `x = k · E`, compressed above the knee on the peak channel (colour
 * kept), stored as `linearToSrgb(T / H)`. The binder sets `lightMapIntensity = H`. S7-07a: white-balance `gains` are applied
 * to `k · E` before the shoulder (`storedDisplayIrradiance`); omitted = no balance.
 */
export function encodeLightmap(
  recovered: Pick<RecoveredIrradiance, 'irr' | 'width' | 'height'>,
  k: number,
  gains: WhiteBalanceGains = NEUTRAL_WHITE_BALANCE,
): EncodedLightmap {
  const { irr, width, height } = recovered;
  const count = width * height;
  const srgbRgba = new Uint8ClampedArray(count * 4);
  const invH = 1 / LIGHTMAP_HEADROOM;
  const stored: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    storedDisplayIrradiance(irr[i * 3]!, irr[i * 3 + 1]!, irr[i * 3 + 2]!, k, gains, stored);
    srgbRgba[i * 4] = linearToSrgbByte(stored[0] * invH);
    srgbRgba[i * 4 + 1] = linearToSrgbByte(stored[1] * invH);
    srgbRgba[i * 4 + 2] = linearToSrgbByte(stored[2] * invH);
    srgbRgba[i * 4 + 3] = 255;
  }
  return { srgbRgba, width, height };
}

/**
 * Encodes `srgbRgba` pixels into a WebP `Blob`. S7-06a: `quality = 1` = lossless (`VP8L`), so the 8-bit range is not degraded
 * further by block artefacts. S7-06f: canvas first, libwebp in a WASM worker where the canvas cannot write WebP (Safari).
 */
export async function encodeLightmapToWebp(encoded: EncodedLightmap, quality = 1): Promise<Blob> {
  return encodeRgbaToWebp(encoded.srgbRgba, encoded.width, encoded.height, quality);
}
