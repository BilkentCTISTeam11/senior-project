import { describe, expect, it, vi } from 'vitest';
import { CubeReflectionMapping, CubeTexture, type DataTexture, DataUtils, HalfFloatType, LinearSRGBColorSpace, RGBAFormat } from 'three';
import type { BakeProbeRecord } from './bake.api';
import { DEFAULT_PROBE_ENCODING, decodeProbeChannel, encodeProbeByte, probeBlockSize, probeFaceOrigin } from './probeCodec';
import { buildProbeCube, decodeBakeProbe, decodeProbeFaces, disposeBakeProbe, isUsableProbeRecord, probeBlockFits } from './probeDecode';

const P = 16;

const record = (over: Partial<BakeProbeRecord> = {}): BakeProbeRecord => ({
  x: 32,
  y: 16,
  face: P,
  position: [2, 1.5, 1.5],
  box: { center: [2, 1.35, 1.5], halfExtents: [2, 1.35, 1.5], yaw: 0 },
  encoding: { ...DEFAULT_PROBE_ENCODING },
  ...over,
});

/** A synthetic block: face f has byte 40·f + 10 in R, its index in G, 255 − 40·f in B; one marker texel per face. */
function syntheticBlock(face = P): Uint8ClampedArray {
  const { width, height } = probeBlockSize(face);
  const block = new Uint8ClampedArray(width * height * 4);
  for (let f = 0; f < 6; f++) {
    const o = probeFaceOrigin(f, face);
    for (let j = 0; j < face; j++)
      for (let i = 0; i < face; i++) {
        const at = ((o.y + j) * width + o.x + i) * 4;
        const marker = i === 2 && j === 5;
        block[at] = marker ? 255 : 40 * f + 10;
        block[at + 1] = f;
        block[at + 2] = 255 - 40 * f;
        block[at + 3] = 255;
      }
  }
  return block;
}

const half = (h: number) => DataUtils.fromHalfFloat(h);
/** Half floats keep 11 significant bits: compare relatively. */
const nearHalf = (h: number, x: number) => expect(Math.abs(half(h) - x)).toBeLessThanOrEqual(Math.abs(x) * 1e-3 + 1e-6);

describe('S7-07b probe decode', () => {
  it('decodes each face of the block to HalfFloat linear radiance, rows unchanged, alpha 1', () => {
    const faces = decodeProbeFaces(syntheticBlock(), P, DEFAULT_PROBE_ENCODING);
    expect(faces).toHaveLength(6);
    for (let f = 0; f < 6; f++) {
      const face = faces[f]!;
      expect(face).toHaveLength(P * P * 4);
      // Texel (0, 0) and the marker at column 2, row 5.
      nearHalf(face[0]!, decodeProbeChannel((40 * f + 10) / 255));
      nearHalf(face[1]!, decodeProbeChannel(f / 255));
      nearHalf(face[2]!, decodeProbeChannel((255 - 40 * f) / 255));
      expect(half(face[3]!)).toBe(1);
      const marker = (5 * P + 2) * 4;
      nearHalf(face[marker]!, 64);
      expect(half(face[(2 * P + 5) * 4]!)).toBeLessThan(40);
    }
  });

  it('an encoded radiance survives byte → half within the encoding step', () => {
    const { width, height } = probeBlockSize(P);
    const block = new Uint8ClampedArray(width * height * 4);
    const values = [0, 0.02, 0.18, 0.9, 4, 30];
    for (let k = 0; k < values.length; k++) block[k * 4] = encodeProbeByte(values[k]!);
    const face0 = decodeProbeFaces(block, P, DEFAULT_PROBE_ENCODING)[0]!;
    for (let k = 0; k < values.length; k++) {
      const back = half(face0[k * 4]!);
      expect(Math.abs(back - values[k]!)).toBeLessThanOrEqual(values[k]! * 0.03 + 0.002);
    }
  });

  it('builds a HalfFloat CubeTexture of DataTexture faces: linear, no flip, no mipmaps', () => {
    const cube = buildProbeCube(decodeProbeFaces(syntheticBlock(), P, DEFAULT_PROBE_ENCODING), P);
    expect(cube.isCubeTexture).toBe(true);
    expect(cube.mapping).toBe(CubeReflectionMapping);
    expect(cube.image).toHaveLength(6);
    for (const img of cube.image as DataTexture[]) {
      expect(img.isDataTexture).toBe(true);
      expect(img.image.width).toBe(P);
      expect(img.type).toBe(HalfFloatType);
    }
    expect(cube.type).toBe(HalfFloatType);
    expect(cube.format).toBe(RGBAFormat);
    expect(cube.colorSpace).toBe(LinearSRGBColorSpace);
    expect(cube.flipY).toBe(false);
    expect(cube.generateMipmaps).toBe(false);
    expect(cube.isRenderTargetTexture).toBe(false);
  });

  it('accepts only usable records and blocks inside the texture', () => {
    expect(isUsableProbeRecord(record())).toBe(true);
    expect(isUsableProbeRecord(undefined)).toBe(false);
    expect(isUsableProbeRecord(record({ face: 8 }))).toBe(false);
    expect(isUsableProbeRecord(record({ x: 1.5 }))).toBe(false);
    expect(isUsableProbeRecord(record({ encoding: { kind: 'linear' as 'log2', c: 0.05, hp: 64 } }))).toBe(false);
    expect(isUsableProbeRecord(record({ encoding: { kind: 'log2', c: 0, hp: 64 } }))).toBe(false);
    expect(isUsableProbeRecord(record({ box: { center: [0, 0, 0], halfExtents: [1, 0, 1], yaw: 0 } }))).toBe(false);
    expect(isUsableProbeRecord(record({ position: [0, Number.NaN, 0] }))).toBe(false);
    const image = { width: 32 + 3 * P, height: 16 + 2 * P };
    expect(probeBlockFits(record(), image)).toBe(true);
    expect(probeBlockFits(record(), { width: image.width - 1, height: image.height })).toBe(false);
    expect(probeBlockFits(record(), { naturalWidth: 1024, naturalHeight: 1024, width: 0, height: 0 })).toBe(true);
    expect(probeBlockFits(record(), null)).toBe(false);
  });

  it('decodeBakeProbe reads the block of both shells; an unlit night reuses the day cube at intensity 0', async () => {
    const day = { width: 1024, height: 1024 };
    const night = { width: 1024, height: 1024 };
    const read = vi.fn(async () => syntheticBlock());
    const lit = await decodeBakeProbe(record(), day, night, true, read);
    expect(read).toHaveBeenCalledWith(day, 32, 16, 3 * P, 2 * P);
    expect(read).toHaveBeenCalledWith(night, 32, 16, 3 * P, 2 * P);
    expect(lit).not.toBeNull();
    expect(lit!.night).not.toBe(lit!.day);
    expect([lit!.dayIntensity, lit!.nightIntensity]).toEqual([1, 1]);

    read.mockClear();
    const unlit = await decodeBakeProbe(record(), day, night, false, read);
    expect(read).toHaveBeenCalledTimes(1);
    expect(unlit!.night).toBe(unlit!.day);
    expect(unlit!.nightIntensity).toBe(0);
    const dispose = vi.spyOn(unlit!.day, 'dispose');
    disposeBakeProbe(unlit);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('falls back to no probe: no record, block outside a shell, or a failed read', async () => {
    const image = { width: 1024, height: 1024 };
    const read = vi.fn(async () => syntheticBlock());
    expect(await decodeBakeProbe(undefined, image, image, true, read)).toBeNull();
    expect(await decodeBakeProbe(record({ x: 1000 }), image, image, true, read)).toBeNull();
    expect(await decodeBakeProbe(record(), image, { width: 40, height: 40 }, true, read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    // An unlit night never reads the night shell, so its size does not matter.
    expect(await decodeBakeProbe(record(), image, { width: 40, height: 40 }, false, read)).not.toBeNull();
    const failing = vi.fn(async () => {
      throw new Error('tainted canvas');
    });
    expect(await decodeBakeProbe(record(), image, image, true, failing)).toBeNull();
    const short = vi.fn(async () => new Uint8ClampedArray(4));
    expect(await decodeBakeProbe(record(), image, image, true, short)).toBeNull();
    // A night that fails after the day cube exists (read or decode) gives the day cube back.
    let calls = 0;
    const nightShort = vi.fn(async () => (++calls === 1 ? syntheticBlock() : new Uint8ClampedArray(4)));
    const dispose = vi.spyOn(CubeTexture.prototype, 'dispose');
    expect(await decodeBakeProbe(record(), image, image, true, nightShort)).toBeNull();
    expect(dispose).toHaveBeenCalledTimes(1);
    dispose.mockRestore();
  });
});
