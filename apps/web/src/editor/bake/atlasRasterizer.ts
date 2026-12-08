/**
 * S7-03 (Işık-3): UV2 lightmap G-buffer rasterizer, physical irradiance recovery (with π factor),
 * 4 px seam dilation, and HDR sRGB-normalized encoder.
 *
 * Coordinate convention: `flipY = false` (row 0 = v = 0, top-down) everywhere — matches WebGPU
 * `copyTextureToBuffer`, `BakeAtlasCamera` `vec2i(floor(uv * resolution))`, and Three.js `lightMap`
 * when loaded with `texture.flipY = false`.
 */

export const ALBEDO_RECOVERY_FLOOR = 0.08;
export const MAX_EXPOSURE_SCALE = 16;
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
  /** RGBA32F: `(worldX, worldY, worldZ, valid)` where `valid = 1` for covered texels, `0` for empty. */
  posData: Float32Array;
  /** RGBA32F: `(worldNx, worldNy, worldNz, 1)` for `BakeAtlasCamera`. */
  normData: Float32Array;
  /** RGBA32F in `[0, 1]`: `(nx*0.5+0.5, ny*0.5+0.5, nz*0.5+0.5, 1)` for `OIDNDenoiser.denoise()`. */
  oidnNormalData: Float32Array;
  /** RGBA32F in `[0, 1]`: `(albedoR, albedoG, albedoB, 1)` for `OIDNDenoiser.denoise()` and irradiance recovery. */
  albedoData: Float32Array;
  validTexels: number;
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
  options?: { signal?: AbortSignal; yieldEveryTris?: number },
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

  return { width, height, posData, normData, oidnNormalData, albedoData, validTexels };
}

function linearToSrgbByte(v: number): number {
  const c = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, s)) * 255);
}

export interface EncodedLightmap {
  /** Normalized sRGB RGBA8 pixels ready for `ImageData` -> WebP encoding. */
  srgbRgba: Uint8ClampedArray;
  /** Scalar HDR multiplier (`lightMapIntensity` in Three.js). Always finite in `[1, MAX_EXPOSURE_SCALE]`. */
  exposureScale: number;
  width: number;
  height: number;
}

/**
 * Recovers physical diffuse irradiance `E = π * L_denoised / max(ρ, 0.08)` on valid texels (B-2),
 * dilates valid texels into empty chart gutters (preserving interior texels), computes scalar
 * `exposureScale = clamp(p995, 1, 16)`, and encodes normalized sRGB RGBA8 bytes.
 */
export function recoverAndEncodeLightmap(
  denoisedRadianceRgba: Float32Array,
  albedoRgba: Float32Array,
  posRgba: Float32Array,
  width: number,
  height: number,
  dilationPasses = DEFAULT_DILATION_PASSES,
): EncodedLightmap {
  const count = width * height;
  const irr = new Float32Array(count * 3);
  const valid = new Uint8Array(count);
  const peaks: number[] = [];

  for (let i = 0; i < count; i++) {
    const idx = i * 4;
    if (posRgba[idx + 3]! < 0.5) continue;
    valid[i] = 1;

    const ar = Math.max(ALBEDO_RECOVERY_FLOOR, albedoRgba[idx]!);
    const ag = Math.max(ALBEDO_RECOVERY_FLOOR, albedoRgba[idx + 1]!);
    const ab = Math.max(ALBEDO_RECOVERY_FLOOR, albedoRgba[idx + 2]!);

    const lr = Math.max(0, Number.isFinite(denoisedRadianceRgba[idx]!) ? denoisedRadianceRgba[idx]! : 0);
    const lg = Math.max(0, Number.isFinite(denoisedRadianceRgba[idx + 1]!) ? denoisedRadianceRgba[idx + 1]! : 0);
    const lb = Math.max(0, Number.isFinite(denoisedRadianceRgba[idx + 2]!) ? denoisedRadianceRgba[idx + 2]! : 0);

    const er = (Math.PI * lr) / ar;
    const eg = (Math.PI * lg) / ag;
    const eb = (Math.PI * lb) / ab;

    irr[i * 3] = er;
    irr[i * 3 + 1] = eg;
    irr[i * 3 + 2] = eb;

    const m = Math.max(er, eg, eb);
    if (m > 0) peaks.push(m);
  }

  // Compute 99.5th percentile peak irradiance across valid lit texels (dark scenes stay at exposureScale = 1).
  let exposureScale = 1;
  if (peaks.length > 0) {
    peaks.sort((a, b) => a - b);
    const p995 = peaks[Math.min(peaks.length - 1, Math.floor(peaks.length * 0.995))]!;
    if (Number.isFinite(p995) && p995 > 1) {
      exposureScale = Math.min(MAX_EXPOSURE_SCALE, Math.ceil(p995 * 100) / 100);
    }
  }

  // Seam dilation: fill empty gutter pixels from 8-connected valid neighbours without altering interior texels.
  let curIrr = irr;
  let curValid = valid;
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

  const srgbRgba = new Uint8ClampedArray(count * 4);
  const invScale = 1 / exposureScale;
  for (let i = 0; i < count; i++) {
    srgbRgba[i * 4] = linearToSrgbByte(curIrr[i * 3]! * invScale);
    srgbRgba[i * 4 + 1] = linearToSrgbByte(curIrr[i * 3 + 1]! * invScale);
    srgbRgba[i * 4 + 2] = linearToSrgbByte(curIrr[i * 3 + 2]! * invScale);
    srgbRgba[i * 4 + 3] = 255;
  }

  return { srgbRgba, exposureScale, width, height };
}

/** Encodes `srgbRgba` pixels into a compressed WebP `Blob` (`quality = 0.92`). */
export async function encodeLightmapToWebp(encoded: EncodedLightmap, quality = 0.92): Promise<Blob> {
  const { srgbRgba, width, height } = encoded;
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.putImageData(new ImageData(new Uint8ClampedArray(srgbRgba), width, height), 0, 0);
      return canvas.convertToBlob({ type: 'image/webp', quality });
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable for WebP lightmap encoding');
  ctx.putImageData(new ImageData(new Uint8ClampedArray(srgbRgba), width, height), 0, 0);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('WebP encoding returned null'))),
      'image/webp',
      quality,
    );
  });
}
