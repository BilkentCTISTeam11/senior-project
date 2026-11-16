import { existsSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { createOnnxEmbedder, preprocessSiglip2, resizeBilinearPil, sha256OfFile, SIGLIP2_INPUT } from './onnx-embedder.js';

const hex = (h: string) => Uint8Array.from(Buffer.from(h, 'hex'));

describe('SigLIP 2 preprocessing (parity with Pillow)', () => {
  // A 10 x 6 RGB image of random bytes (Python random.seed(3)) and what `Image.resize(.., BILINEAR)` returned for it (Pillow, run once).
  const src = hex('7942bdf22106f0847762f0f3cb4d764dc7072051159a0f89f2c6dacae344bb311245fd6f84df9ad7c5b3d076ac0e8f53a7356c88913f20f6f72db022d24d0a96dad43c1617c1a98e78129e0327371065d095864f15ada0b846c1c0ebc5348adc799adf849bad05d4a10ac0441eaaeeb4b48efa0b1f0abd80e998a35aba5ea0bd8799c1350d439e71897aa75fde3134a4aa72e05628ac6fe68a733d1161a15d8eae2bb042d7958aedb1d594d6d112d34f6602f4de');
  it('reproduces Pillow bilinear down-scaling bit for bit', () => {
    expect(Buffer.from(resizeBilinearPil(src, 10, 6, 4)).toString('hex')).toBe('ab7262a2a696696c4d96ac8b8b956f837d874b677d5f948c85a9aa5c9d8f4c8c9e8466877f9b5c818b76998da1868596');
  });
  it('reproduces Pillow bilinear up-scaling too (first row of 16 pixels)', () => {
    expect(Buffer.from(resizeBilinearPil(src, 10, 6, 16).subarray(0, 48)).toString('hex')).toBe('7942bdae346df2270df16554c4a69e6be9eb9d94adb3646165b01c39930d284d1c742465b648a2edbbd5dcd686cae344'.slice(0, 96));
  });
  it('keeps a flat colour flat', () => {
    const flat = new Uint8Array(30 * 20 * 3).fill(137);
    expect(new Set(resizeBilinearPil(flat, 30, 20, 7))).toEqual(new Set([137]));
  });

  it('produces a CHW float tensor in [-1, 1], squashing any aspect ratio, and composites transparency onto the neutral grey', async () => {
    const png = await sharp({ create: { width: 40, height: 10, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const t = await preprocessSiglip2(png);
    expect(t).toHaveLength(3 * SIGLIP2_INPUT * SIGLIP2_INPUT);
    // fully transparent -> (240,240,240) -> (240/255 - 0.5) / 0.5
    expect(t[0]).toBeCloseTo((240 / 255 - 0.5) / 0.5, 5);
    expect(t[SIGLIP2_INPUT * SIGLIP2_INPUT]).toBeCloseTo((240 / 255 - 0.5) / 0.5, 5);
    const red = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 255, g: 0, b: 0 } } }).jpeg({ quality: 100 }).toBuffer();
    const r = await preprocessSiglip2(red);
    expect(r.every((v) => v >= -1 && v <= 1)).toBe(true);
    expect(r[0]).toBeGreaterThan(0.9); // red plane high
    expect(r[2 * SIGLIP2_INPUT * SIGLIP2_INPUT]).toBeLessThan(-0.9); // blue plane low
  });

  it('refuses something that is not an image', async () => {
    await expect(preprocessSiglip2(Buffer.from('not an image'))).rejects.toThrow();
  });
});

describe('ONNX embedder loading', () => {
  it('refuses a file whose sha256 differs from the pin, before loading it', async () => {
    await expect(createOnnxEmbedder({ modelPath: new URL(import.meta.url).pathname, sha256: '0'.repeat(64) })).rejects.toThrow(/sha256/);
    expect(await sha256OfFile(new URL(import.meta.url).pathname)).toMatch(/^[0-9a-f]{64}$/);
  });

  // The real weights (372 MB) are never in the repo. With them (KEYIF_ONNX_MODEL + KEYIF_ONNX_SHA256) the embedder is checked for shape and determinism.
  const model = process.env.KEYIF_ONNX_MODEL;
  const sha = process.env.KEYIF_ONNX_SHA256;
  it.skipIf(!model || !sha || !existsSync(model))('embeds to a unit 768-d vector, deterministically, and tells different images apart', async () => {
    const emb = await createOnnxEmbedder({ modelPath: model!, sha256: sha! });
    const a = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#cc3322' } }).jpeg().toBuffer();
    const b = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#2233cc' } }).jpeg().toBuffer();
    const [va, va2, vb] = [await emb.embed(a), await emb.embed(a), await emb.embed(b)];
    expect(va).toHaveLength(768);
    expect(Math.hypot(...va)).toBeCloseTo(1, 5);
    expect(va).toEqual(va2);
    const cos = va.reduce((s, x, i) => s + x * vb[i]!, 0);
    expect(cos).toBeLessThan(0.99);
  }, 60_000);
});
