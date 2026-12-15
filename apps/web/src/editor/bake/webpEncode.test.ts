import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isWebpBytes, jsquashWebpOptions, type WebpWorkerRequest, type WebpWorkerResponse } from './webpEncode.shared';
import { __webpEncodeTesting, encodeRgbaToWebp, encodeWebpInWorker, isLosslessWebpBlob, isWebpBlob } from './webpEncode';

const require_ = createRequire(import.meta.url);
const jsquashDir = dirname(require_.resolve('@jsquash/webp/package.json'));

/** jSquash in node: hand it the compiled WASM (it would fetch the file URL in a browser). */
async function jsquash() {
  const enc = await import('@jsquash/webp/encode');
  const dec = await import('@jsquash/webp/decode');
  // Node supports WASM SIMD, so jSquash picks its SIMD glue; it needs the matching module.
  const encWasm = 'codec/enc/webp_enc_simd.wasm';
  await enc.init(await WebAssembly.compile(readFileSync(join(jsquashDir, encWasm))));
  await dec.init(await WebAssembly.compile(readFileSync(join(jsquashDir, 'codec/dec/webp_dec.wasm'))));
  return { encode: enc.default, decode: dec.default };
}

/** A lightmap-like test image: smooth gradients, a hard edge and an opaque alpha channel. */
function lightmapPixels(w: number, h: number): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      px[i] = (x * 255) / (w - 1);
      px[i + 1] = x < w / 2 ? (y * 200) / (h - 1) : 30;
      px[i + 2] = (x * 7 + y * 13) % 256;
      px[i + 3] = 255;
    }
  }
  return px;
}

describe('S7-06f WebP encoding (Safari fallback)', () => {
  afterEach(() => __webpEncodeTesting.reset());

  it('the WASM (libwebp) path is lossless: VP8L, and decoding returns the exact input bytes', async () => {
    const { encode, decode } = await jsquash();
    const w = 96;
    const h = 64;
    const rgba = lightmapPixels(w, h);
    const webp = new Uint8Array(
      await encode({ data: rgba, width: w, height: h } as unknown as ImageData, jsquashWebpOptions(1)),
    );
    expect(isWebpBytes(webp)).toBe(true);
    expect(String.fromCharCode(...webp.slice(12, 16))).toBe('VP8L');
    const back = await decode(webp.buffer);
    expect(back.width).toBe(w);
    expect(back.height).toBe(h);
    expect(Buffer.from(back.data).equals(Buffer.from(rgba))).toBe(true);
  });

  it('lossy fallback quality (0.95) maps to libwebp quality 95, not lossless', () => {
    expect(jsquashWebpOptions(1)).toMatchObject({ lossless: 1, exact: 1 });
    expect(jsquashWebpOptions(0.95)).toMatchObject({ quality: 95 });
    expect(jsquashWebpOptions(0.95).lossless).toBeUndefined();
  });

  it('falls back to the worker when the canvas does not produce WebP, and remembers it for the page', async () => {
    const { encode } = await jsquash();
    const requests: WebpWorkerRequest[] = [];
    // A worker double running the real encoder in-process (same code path as webpEncode.worker.ts).
    class FakeWorker {
      onmessage: ((e: MessageEvent<WebpWorkerResponse>) => void) | null = null;
      onerror: ((e: ErrorEvent) => void) | null = null;
      postMessage(req: WebpWorkerRequest) {
        requests.push(req);
        void (async () => {
          const webp = await encode(
            { data: new Uint8ClampedArray(req.rgba), width: req.width, height: req.height } as unknown as ImageData,
            jsquashWebpOptions(req.quality),
          );
          this.onmessage?.({ data: { id: req.id, ok: true, webp } } as MessageEvent<WebpWorkerResponse>);
        })();
      }
      terminate() {}
    }
    __webpEncodeTesting.setWorkerFactory(() => new FakeWorker() as unknown as Worker);
    // Node has no canvas, so the canvas attempt fails like Safari's PNG fallback would.
    const rgba = lightmapPixels(16, 8);
    const a = await encodeRgbaToWebp(rgba, 16, 8, 1);
    expect(await isWebpBlob(a)).toBe(true);
    expect(__webpEncodeTesting.canvasWritesWebp).toBe(false);
    const b = await encodeRgbaToWebp(rgba, 16, 8, 1);
    expect(await isWebpBlob(b)).toBe(true);
    expect(requests).toHaveLength(2);
    // The caller's buffer is not detached by the transfer (the bake may re-encode it lossy).
    expect(rgba.byteLength).toBe(16 * 8 * 4);
  });

  it('rejects (and resets the worker) when the worker fails to load', async () => {
    class BrokenWorker {
      onmessage: unknown = null;
      onerror: ((e: { message: string; preventDefault?: () => void }) => void) | null = null;
      postMessage() {
        queueMicrotask(() => this.onerror?.({ message: 'wasm blocked' }));
      }
      terminate() {}
    }
    __webpEncodeTesting.setWorkerFactory(() => new BrokenWorker() as unknown as Worker);
    await expect(encodeRgbaToWebp(lightmapPixels(4, 4), 4, 4, 1)).rejects.toThrow(/wasm blocked/);
  });

  it('isWebpBytes rejects PNG', () => {
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    expect(isWebpBytes(png)).toBe(false);
  });

  it('runs worker jobs one at a time and fails the queue (terminating the worker) when one times out', async () => {
    vi.useFakeTimers();
    try {
      let posted = 0;
      let terminated = 0;
      class SilentWorker {
        onmessage: unknown = null;
        onerror: unknown = null;
        postMessage() {
          posted++;
        }
        terminate() {
          terminated++;
        }
      }
      __webpEncodeTesting.setWorkerFactory(() => new SilentWorker() as unknown as Worker);
      const a = encodeWebpInWorker(lightmapPixels(4, 4), 4, 4, 1);
      const b = encodeWebpInWorker(lightmapPixels(4, 4), 4, 4, 1);
      const settled = Promise.allSettled([a, b]);
      expect(posted).toBe(1); // the second waits for the first
      await vi.advanceTimersByTimeAsync(120_001);
      const [ra, rb] = await settled;
      expect(ra.status).toBe('rejected');
      expect(rb.status).toBe('rejected');
      expect(terminated).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});


describe('S7-07b isLosslessWebpBlob', () => {
  const chunk = (fourcc: string, payload: number) => {
    const out = new Uint8Array(8 + payload + (payload & 1));
    for (let i = 0; i < 4; i++) out[i] = fourcc.charCodeAt(i);
    new DataView(out.buffer).setUint32(4, payload, true);
    return out;
  };
  const riff = (...chunks: Uint8Array<ArrayBuffer>[]) => {
    const body = chunks.reduce((n, c) => n + c.length, 4);
    const head = new Uint8Array(12);
    head.set([82, 73, 70, 70], 0);
    new DataView(head.buffer).setUint32(4, body, true);
    head.set([87, 69, 66, 80], 8);
    return new Blob([head, ...chunks], { type: 'image/webp' });
  };

  it('accepts simple VP8L and VP8X-wrapped VP8L (after ICCP / EXIF); refuses VP8 , ALPH, ANIM and malformed files', async () => {
    expect(await isLosslessWebpBlob(riff(chunk('VP8L', 20)))).toBe(true);
    expect(await isLosslessWebpBlob(riff(chunk('VP8X', 10), chunk('ICCP', 33), chunk('VP8L', 20)))).toBe(true);
    expect(await isLosslessWebpBlob(riff(chunk('VP8 ', 20)))).toBe(false);
    expect(await isLosslessWebpBlob(riff(chunk('VP8X', 10), chunk('ALPH', 9), chunk('VP8 ', 20)))).toBe(false);
    expect(await isLosslessWebpBlob(riff(chunk('VP8X', 10), chunk('ANIM', 6), chunk('VP8L', 20)))).toBe(false);
    expect(await isLosslessWebpBlob(riff(chunk('VP8X', 10)))).toBe(false);
    expect(await isLosslessWebpBlob(new Blob([new Uint8Array(20)]))).toBe(false);
  });
});
