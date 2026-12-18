import { describe, expect, it } from 'vitest';
import { kelvinToLinearRgb } from '@keyif/scene-engine';
import { NIGHT_REF_LUX, NIGHT_SHARE_MAX, NIGHT_SHARE_MIN, luminanceOf, nightShare, whiteBalanceGains } from '../render/exposure';
import {
  BAKE_BLACK_LEVEL,
  BAKE_DISPLAY_TARGET,
  BAKE_K_MAX,
  HIGHLIGHT_KNEE,
  LIGHTMAP_HEADROOM,
  computeBakeExposure,
  displayLogLuminance,
  encodeLightmap,
  highlightShoulder,
  rasterizeAtlasGBuffer,
  recoverIrradiance,
  storedDisplayIrradiance,
} from './atlasRasterizer';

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

  it('traces only two pixels of extra OIDN guides and never meters or stores them as receivers', async () => {
    const padded = await rasterizeAtlasGBuffer([{
      worldPositions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 0, 4, 0, 0, 4]),
      worldNormals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      uv1: new Float32Array([0.25, 0.25, 0.75, 0.25, 0.75, 0.75, 0.25, 0.75]),
      indices: [0, 1, 2, 0, 2, 3], albedoRgb: [0.25, 0.5, 0.75],
    }], 16, 16, { padForDenoise: true });
    expect(padded.validTexels).toBe(64);
    expect(padded.traceTexels).toBe(144);
    const i = (2 * 16 + 2) * 4;
    expect(padded.posData[i + 3]).toBe(0.75);
    expect(padded.posData[i - 1]).toBe(0);
    expect(padded.albedoData.slice(i, i + 4)).toEqual(new Float32Array([0.25, 0.5, 0.75, 1]));
    expect(padded.normData[i + 1]).toBe(1);
    const result = recoverIrradiance(padded.albedoData, padded.albedoData, padded.posData, 16, 16, 0);
    expect(result.valid.reduce((sum, v) => sum + v, 0)).toBe(64);
    expect(result.irr[i / 4 * 3]).toBe(0);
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

    const recovered = recoverIrradiance(denoised, gbuf.albedoData, gbuf.posData, 16, 16, 4);
    const center = 8 * 16 + 8;
    expect(recovered.valid[center]).toBe(1);
    expect(recovered.irr[center * 3]).toBeCloseTo(trueE, 4);

    // Gutter pixel (3, 8) just outside [4..11] is dilated to the same irradiance but stays invalid for the exposure key.
    const gutter = 8 * 16 + 3;
    expect(recovered.valid[gutter]).toBe(0);
    expect(recovered.irr[gutter * 3]).toBeCloseTo(trueE, 4);

    // Day exposure maps the key to the display target; the encoded texel times the headroom decodes back to it.
    const { k, keyIrradiance } = computeBakeExposure(recovered, 'day');
    expect(keyIrradiance).toBeCloseTo(trueE, 3);
    expect(k).toBeCloseTo(BAKE_DISPLAY_TARGET / trueE, 4);
    const encoded = encodeLightmap(recovered, k);
    expect(srgbByteToLinear(encoded.srgbRgba[center * 4]!) * LIGHTMAP_HEADROOM).toBeCloseTo(BAKE_DISPLAY_TARGET, 1);
    expect(srgbByteToLinear(encoded.srgbRgba[gutter * 4]!) * LIGHTMAP_HEADROOM).toBeCloseTo(BAKE_DISPLAY_TARGET, 1);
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
    const recovered = recoverIrradiance(rad, alb, pos, 8, 8, 2);
    const exposure = computeBakeExposure(recovered, 'night');
    expect(exposure).toEqual({ k: 1, keyIrradiance: 0, adaptation: 0 });
    const encoded = encodeLightmap(recovered, exposure.k);
    expect(encoded.srgbRgba[0]).toBe(0);
    expect(encoded.srgbRgba[3]).toBe(255);
    expect([...encoded.srgbRgba].every(Number.isFinite)).toBe(true);
  });

  it('highlight shoulder is the identity below the knee, C1 at the knee and stays under the headroom', () => {
    expect(highlightShoulder(1)).toBe(1);
    expect(highlightShoulder(HIGHLIGHT_KNEE)).toBe(HIGHLIGHT_KNEE);
    const eps = 1e-4;
    const slope = (highlightShoulder(HIGHLIGHT_KNEE + eps) - highlightShoulder(HIGHLIGHT_KNEE)) / eps;
    expect(slope).toBeCloseTo(1, 3);
    expect(highlightShoulder(1e6)).toBeLessThanOrEqual(LIGHTMAP_HEADROOM);
    expect(highlightShoulder(20)).toBeLessThan(LIGHTMAP_HEADROOM);
    expect(highlightShoulder(-1)).toBe(0);
    expect(highlightShoulder(Number.NaN)).toBe(0);
  });

  it('S7-07c layout C: night texels keep the day key; the night share goes to the camera (adaptation)', () => {
    const field = (lux: number) => ({ irr: new Float32Array([lux, lux, lux]), valid: new Uint8Array([1]) });
    for (const lux of [3, 30, 100, NIGHT_REF_LUX, 300, 600]) {
      const day = computeBakeExposure(field(lux), 'day');
      const night = computeBakeExposure(field(lux), 'night');
      expect(day.k * lux).toBeCloseTo(BAKE_DISPLAY_TARGET, 6);
      // Same k by day and at night: the stored key, precision and highlight headroom are the day's.
      expect(night.k).toBe(day.k);
      expect(night.keyIrradiance).toBeCloseTo(lux, 6);
      expect(night.adaptation).toBe(nightShare(night.keyIrradiance));
      expect(night.adaptation).toBeCloseTo(nightShare(lux)!, 9);
    }
    // A dim night is shown darker than day, a brightly lit one brighter (owner: 30 lx → 32 %, 300 lx → 160 %).
    expect(computeBakeExposure(field(30), 'night').adaptation).toBeCloseTo(0.324, 3);
    expect(computeBakeExposure(field(600), 'night').adaptation).toBe(NIGHT_SHARE_MAX);
    expect(computeBakeExposure(field(1), 'night').adaptation).toBe(NIGHT_SHARE_MIN);
  });

  it('S7-07c: a night at share 1.6 stores the same texels as the day (no extra highlight compression)', () => {
    const lux = [300, 600, 1200, 3000, 6000];
    const irr = new Float32Array(lux.length * 3);
    lux.forEach((v, i) => irr.fill(v, i * 3, i * 3 + 3));
    const recovered = { irr, valid: new Uint8Array(lux.length).fill(1), width: lux.length, height: 1 };
    const day = computeBakeExposure(recovered, 'day');
    const night = computeBakeExposure(recovered, 'night');
    expect(night.adaptation).toBe(NIGHT_SHARE_MAX);
    expect([...encodeLightmap(recovered, night.k).srgbRgba]).toEqual([...encodeLightmap(recovered, day.k).srgbRgba]);
  });

  it('weights restrict the key to room-facing texels', () => {
    const recovered = { irr: new Float32Array([100, 100, 100, 1, 1, 1]), valid: new Uint8Array([1, 1]) };
    const roomOnly = computeBakeExposure(recovered, 'day', new Float32Array([1, 0]));
    expect(roomOnly.keyIrradiance).toBeCloseTo(100, 3);
  });

  it('occluded texels (floor under furniture, wall behind a wardrobe) do not drag the key down', () => {
    const n = 1000;
    const irr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) irr.fill(i < 950 ? 100 : 0, i * 3, i * 3 + 3);
    const { keyIrradiance } = computeBakeExposure({ irr, valid: new Uint8Array(n).fill(1) }, 'day');
    expect(keyIrradiance).toBeCloseTo(100, 3);
  });

  it('a lit-room distribution clips < 2 % of texels and puts walls at 150-210/255 on screen', () => {
    // Room-like distribution (lux): floor scallops up to 10x the walls, walls 60, ceiling 15 (bounce only).
    const texels: number[] = [];
    for (let i = 0; i < 2000; i++) texels.push(60 * (0.85 + 0.3 * ((i * 7919) % 100) / 100)); // walls
    for (let i = 0; i < 800; i++) texels.push(15 * (0.8 + 0.4 * ((i * 104729) % 100) / 100)); // ceiling
    for (let i = 0; i < 1000; i++) texels.push(120 + 480 * Math.pow(((i * 31) % 100) / 100, 3)); // floor + scallops
    const n = texels.length;
    const irr = new Float32Array(n * 3);
    texels.forEach((v, i) => irr.fill(v, i * 3, i * 3 + 3));
    const recovered = { irr, valid: new Uint8Array(n).fill(1), width: n, height: 1 };
    const { k } = computeBakeExposure(recovered, 'day');
    const encoded = encodeLightmap(recovered, k);
    let clipped = 0;
    for (let i = 0; i < n; i++) if (encoded.srgbRgba[i * 4]! >= 254) clipped++;
    expect(clipped / n).toBeLessThan(0.02);

    // On screen (display rig model, displayRig.ts): wall paint #f3f0ea (linear 0.873), L = albedo · E_d / π, NeutralToneMapping
    // subtracts its 0.04 toe and is the identity below 0.76, then sRGB.
    const wallAlbedo = 0.873;
    const onScreen = (texel: number) => {
      const ed = srgbByteToLinear(texel) * LIGHTMAP_HEADROOM;
      const radiance = (wallAlbedo * ed) / Math.PI - 0.04;
      const s = radiance <= 0.0031308 ? radiance * 12.92 : 1.055 * Math.pow(radiance, 1 / 2.4) - 0.055;
      return Math.round(s * 255);
    };
    // Every wall texel (the first 2000), not just one.
    let sum = 0;
    for (let i = 0; i < 2000; i++) {
      const screen = onScreen(encoded.srgbRgba[i * 4]!);
      expect(screen).toBeGreaterThanOrEqual(150);
      expect(screen).toBeLessThanOrEqual(210);
      sum += screen;
    }
    expect(sum / 2000).toBeGreaterThan(160);
  });
});

describe('S7-07a baked camera inputs: adaptation, displayed log-average, white balance', () => {
  const field = (lux: number, n = 1) => ({ irr: new Float32Array(n * 3).fill(lux), valid: new Uint8Array(n).fill(1) });
  const albedo = (n: number, rho: number) => {
    const a = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) a.set([rho, rho, rho, 1], i * 4);
    return a;
  };

  it('records the adaptation share: 1 by day, the night share at night, independent of the k clamp', () => {
    expect(computeBakeExposure(field(30), 'day').adaptation).toBe(1);
    const night = computeBakeExposure(field(30), 'night');
    expect(night.adaptation).toBeCloseTo(Math.pow(30 / NIGHT_REF_LUX, 0.7), 9);
    expect(night.adaptation).toBeLessThan(1);
    expect(computeBakeExposure(field(1), 'night').adaptation).toBe(NIGHT_SHARE_MIN);
    // A very dim night: k clamped at BAKE_K_MAX; the share is still the law's (the camera divides by the measured log-average).
    const dimNight = computeBakeExposure(field(0.01), 'night');
    expect(dimNight.k).toBe(BAKE_K_MAX);
    expect(dimNight.adaptation).toBe(NIGHT_SHARE_MIN);
    // A very dim day: k is clamped at BAKE_K_MAX, so k · E_key no longer equals the target; the adaptation stays 1.
    const dim = computeBakeExposure(field(0.01), 'day');
    expect(dim.k).toBe(BAKE_K_MAX);
    expect(dim.k * dim.keyIrradiance).toBeLessThan(BAKE_DISPLAY_TARGET);
    expect(dim.adaptation).toBe(1);
  });

  it('a uniform field gives the analytic displayed log-average albedo · k · E / π', () => {
    const n = 16;
    const lux = 50;
    const { k } = computeBakeExposure(field(lux, n), 'day');
    const value = displayLogLuminance(field(lux, n), albedo(n, 0.7), k);
    expect(value).toBeCloseTo((0.7 * BAKE_DISPLAY_TARGET) / Math.PI, 4);
  });

  it('S7-07c: the night log-average is the day\'s, so the baked camera e = 0.18 · share / L carries the whole share', () => {
    const n = 16;
    for (const lux of [5, 30, 300]) {
      const day = computeBakeExposure(field(lux, n), 'day');
      const night = computeBakeExposure(field(lux, n), 'night');
      const dayL = displayLogLuminance(field(lux, n), albedo(n, 0.7), day.k);
      const nightL = displayLogLuminance(field(lux, n), albedo(n, 0.7), night.k);
      expect(nightL).toBeCloseTo(dayL, 9);
      const e = (share: number, l: number) => (0.18 * share) / l;
      expect(e(night.adaptation, nightL) / e(day.adaptation, dayL)).toBeCloseTo(nightShare(lux)!, 9);
    }
  });

  it('applies the shoulder like the encoder (a texel above the knee reads the stored, compressed value)', () => {
    const peak = HIGHLIGHT_KNEE * 2;
    const value = displayLogLuminance(field(peak), albedo(1, 1), 1);
    expect(value).toBeCloseTo(highlightShoulder(peak) / Math.PI, 4);
    expect(value).toBeLessThan(peak / Math.PI);
  });

  it('averages over the key texels only: weight 0 and occluded texels are left out', () => {
    const n = 100;
    const irr = new Float32Array(n * 3);
    // 90 lit texels, 5 occluded (0 lux), 5 bright texels with weight 0 (an item, a hidden face).
    for (let i = 0; i < n; i++) irr.fill(i < 90 ? 40 : i < 95 ? 0 : 4000, i * 3, i * 3 + 3);
    const weight = new Float32Array(n).fill(1);
    for (let i = 95; i < n; i++) weight[i] = 0;
    const recovered = { irr, valid: new Uint8Array(n).fill(1) };
    const k = 0.05;
    const value = displayLogLuminance(recovered, albedo(n, 0.5), k, [1, 1, 1], weight);
    expect(value).toBeCloseTo((0.5 * 40 * k) / Math.PI, 4);
  });

  it('is at the black level for a black field (exp(log δ) − δ leaves ~1e-20)', () => {
    expect(displayLogLuminance(field(0, 4), albedo(4, 0.8), 1)).toBeLessThanOrEqual(BAKE_BLACK_LEVEL);
  });

  it('white balance: gains of 1 for a neutral illuminant; a 3000 K wall keeps its luminance', () => {
    expect(whiteBalanceGains([1, 1, 1], 0)).toEqual([1, 1, 1]);
    const warm = kelvinToLinearRgb(3000);
    const y = luminanceOf(warm[0], warm[1], warm[2]);
    const illuminant: [number, number, number] = [warm[0] / y, warm[1] / y, warm[2] / y];
    const gains = whiteBalanceGains(illuminant, 0.7);
    expect(gains[2]).toBeGreaterThan(gains[0]);
    // A white wall lit by 3000 K light at display irradiance 2 (below the knee): balanced, same luminance.
    const out: [number, number, number] = [0, 0, 0];
    storedDisplayIrradiance(illuminant[0] * 2, illuminant[1] * 2, illuminant[2] * 2, 1, gains, out);
    expect(luminanceOf(out[0], out[1], out[2])).toBeCloseTo(2, 6);
    // Less orange than unbalanced: the blue/red ratio moves towards 1.
    expect(out[2] / out[0]).toBeGreaterThan(illuminant[2] / illuminant[0]);
    expect(out[2] / out[0]).toBeLessThan(1);
  });

  it('keeps even highly saturated highlights in gamut at the original colour ratio', () => {
    const gains: [number, number, number] = [0.8, 1, 1.6];
    const out: [number, number, number] = [0, 0, 0];
    storedDisplayIrradiance(6, 6, 6, 1, gains, out);
    const x = [4.8, 6, 9.6];
    const f = highlightShoulder(9.6) / 9.6;
    expect(out[0]).toBeCloseTo(x[0]! * f, 6);
    expect(out[1]).toBeCloseTo(x[1]! * f, 6);
    expect(out[2]).toBeCloseTo(Math.min(LIGHTMAP_HEADROOM, x[2]! * f), 6);
    // A saturated channel stays within the headroom without independent clipping.
    storedDisplayIrradiance(1, 1, 40, 1, [1, 1, 1], out);
    expect(out[2]).toBeLessThanOrEqual(LIGHTMAP_HEADROOM);
    expect(out[2] / out[0]).toBeCloseTo(40, 6);
  });

  it('preserves a task light over a dim room without losing the shell key or crushing nearby shadow detail', () => {
    // A warm task lamp over a desk in a room keyed at 29 lx. Read back the actual 8-bit
    // storage path. Values are display irradiance, before material reflectance and the camera.
    const irradiance = [0.025, 0.075, 0.15, 2, 5.3, 21];
    const data = new Float32Array(irradiance.flatMap((v) => [1.6 * v, v, 0.4 * v]));
    const out = encodeLightmap({ irr: data, width: irradiance.length, height: 1 }, 1);
    const green = irradiance.map((_, i) => srgbByteToLinear(out.srgbRgba[i * 4 + 1]!) * LIGHTMAP_HEADROOM);
    expect(green[0]).toBeGreaterThan(0);
    expect(green[1]).toBeGreaterThan(green[0]!);
    expect(green[2]).toBeGreaterThan(green[1]!);
    expect(green[3]).toBeCloseTo(2, 1);
    expect(green[5]! / 21).toBeGreaterThan(0.9);
    expect(green[5]! / green[4]!).toBeGreaterThan(3.5);
  });

  it('the encoder stores the balanced value, and gains of 1 match the default', () => {
    const recovered = { irr: new Float32Array([30, 30, 30]), width: 1, height: 1 };
    const plain = encodeLightmap(recovered, 0.05);
    expect([...encodeLightmap(recovered, 0.05, [1, 1, 1]).srgbRgba]).toEqual([...plain.srgbRgba]);
    const balanced = encodeLightmap(recovered, 0.05, [0.9, 1, 1.3]);
    expect(balanced.srgbRgba[0]).toBeLessThan(plain.srgbRgba[0]!);
    expect(balanced.srgbRgba[1]).toBe(plain.srgbRgba[1]);
    expect(balanced.srgbRgba[2]).toBeGreaterThan(plain.srgbRgba[2]!);
  });
});
