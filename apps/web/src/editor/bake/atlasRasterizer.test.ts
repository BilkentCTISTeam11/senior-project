import { describe, expect, it } from 'vitest';
import { rasterizeAtlasGBuffer, recoverAndEncodeLightmap } from './atlasRasterizer';

function srgbByteToLinear(b: number): number {
  const s = b / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

describe('S7-03 atlasRasterizer & irradiance recovery (B-2)', () => {
  it('rasterizes UV1 triangles into posTex/normTex/oidnNormalTex/albedoTex with flipY=false', async () => {
    // One quad covering UV1 [0.25..0.75] x [0.25..0.75] on a 16x16 atlas
    const gbuf = await rasterizeAtlasGBuffer(
      [
        {
          worldPositions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, 4, 0, 0, 4]),
          worldNormals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
          uv1: new Float32Array([0.25, 0.25, 0.75, 0.25, 0.75, 0.75, 0.25, 0.75]),
          indices: [0, 1, 2, 0, 2, 3],
          albedoRgb: [0.5, 0.5, 0.5],
        },
      ],
      16,
      16,
    );

    expect(gbuf.validTexels).toBe(64); // 8x8 covered pixels
    // Center pixel (8, 8) -> valid=1, worldY=0, normal=(0,1,0), oidnNormal=(0.5, 1.0, 0.5)
    const center = (8 * 16 + 8) * 4;
    expect(gbuf.posData[center + 3]).toBe(1);
    expect(gbuf.normData[center + 1]).toBeCloseTo(1, 5);
    expect(gbuf.oidnNormalData[center]).toBeCloseTo(0.5, 5);
    expect(gbuf.oidnNormalData[center + 1]).toBeCloseTo(1, 5);
    expect(gbuf.albedoData[center]).toBeCloseTo(0.5, 5);

    // Corner pixel (0, 0) -> empty
    expect(gbuf.posData[3]).toBe(0);
  });

  it('recovers physical irradiance E = pi * L / albedo, dilates gutters without altering interior, and round-trips HDR', async () => {
    const gbuf = await rasterizeAtlasGBuffer(
      [
        {
          worldPositions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, 4, 0, 0, 4]),
          worldNormals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
          uv1: new Float32Array([0.25, 0.25, 0.75, 0.25, 0.75, 0.75, 0.25, 0.75]),
          indices: [0, 1, 2, 0, 2, 3],
          albedoRgb: [0.5, 0.5, 0.5],
        },
      ],
      16,
      16,
    );

    // Known true irradiance E = 4.0 -> Lambertian traced radiance L = (albedo / pi) * E = (0.5 / pi) * 4.0
    const trueE = 4.0;
    const tracedL = (0.5 / Math.PI) * trueE;
    const denoised = new Float32Array(16 * 16 * 4);
    for (let i = 0; i < 16 * 16; i++) {
      if (gbuf.posData[i * 4 + 3] === 1) {
        denoised[i * 4] = tracedL;
        denoised[i * 4 + 1] = tracedL;
        denoised[i * 4 + 2] = tracedL;
        denoised[i * 4 + 3] = 1;
      }
    }

    const encoded = recoverAndEncodeLightmap(denoised, gbuf.albedoData, gbuf.posData, 16, 16, 4);
    expect(encoded.exposureScale).toBeCloseTo(4.0, 2);

    // Reconstruct irradiance from encoded sRGB * exposureScale at interior pixel (8, 8)
    const center = (8 * 16 + 8) * 4;
    const recoveredE = srgbByteToLinear(encoded.srgbRgba[center]!) * encoded.exposureScale;
    expect(recoveredE).toBeCloseTo(trueE, 1);

    // Gutter pixel (3, 8) just outside [4..11] should be dilated to the same irradiance
    const gutter = (8 * 16 + 3) * 4;
    const gutterE = srgbByteToLinear(encoded.srgbRgba[gutter]!) * encoded.exposureScale;
    expect(gutterE).toBeCloseTo(trueE, 1);
  });

  it('handles completely dark night scenes with exposureScale = 1 and zero NaN', () => {
    const n = 8 * 8;
    const pos = new Float32Array(n * 4);
    const alb = new Float32Array(n * 4);
    const rad = new Float32Array(n * 4);
    pos[3] = 1;
    alb[0] = 0.8;
    alb[1] = 0.8;
    alb[2] = 0.8;
    const encoded = recoverAndEncodeLightmap(rad, alb, pos, 8, 8, 2);
    expect(encoded.exposureScale).toBe(1);
    expect(encoded.srgbRgba[0]).toBe(0);
    expect(encoded.srgbRgba[3]).toBe(255);
  });
});
