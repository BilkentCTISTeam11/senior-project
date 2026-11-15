import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { MATCHER_EMBEDDING } from '@keyif/jobs';
import * as ort from 'onnxruntime-node';
import sharp, { type OutputInfo } from 'sharp';
import { ImageDecodeError, type ImageEmbedder } from './vectors.js';

/**
 * The image embedder of the matcher: the SigLIP 2 base vision tower (google/siglip2-base-patch16-224 at MATCHER_EMBEDDING.revision, Apache-2.0)
 * exported to ONNX fp32 (opset 17, input `pixel_values` [b,3,224,224], output `image_embeds` [b,768]) and run on ONNX Runtime for Node (MIT), CPU
 * only. The file is mounted by the operator and pinned by sha256: a file whose hash differs is refused before it is loaded. int8 dynamic
 * quantisation broke parity in the P0 spike (mean cosine 0.94) and is not used.
 *
 * Preprocessing is the reference's (m9_match.embed.prepare_product_image + SiglipImageProcessor): transparent areas composited onto the neutral
 * background (240,240,240), RGB, a 224 x 224 squash (no aspect preservation) with Pillow's bilinear filter (ported: sharp has no equivalent), rescale
 * 1/255, mean 0.5 std 0.5, then the output is L2-normalised. Parity with the stored Python vectors is measured, not assumed
 * (docs/tasks/mobile/M9-4-scan-to-editor-matcher-worker.md, "P1b implementation notes").
 */
export const SIGLIP2_INPUT = 224;
export const NEUTRAL_BACKGROUND = { r: 240, g: 240, b: 240 } as const;
const OUTPUT_DIM = 768;
/** The API refuses crops over 4096 px a side (16.8 M pixels); the matcher is not the weaker gate. */
export const MAX_INPUT_PIXELS = 17_000_000;

const PRECISION_BITS = 22; // Pillow's fixed-point precision for 8-bit resampling (32 - 8 - 2)

interface Taps { start: Int32Array; count: Int32Array; weights: Int32Array; stride: number }

/** Pillow's bilinear coefficients for one axis (ImagingResample `precompute_coeffs`, triangle filter, support scaled by the reduction). */
function bilinearTaps(inSize: number, outSize: number): Taps {
  const scale = inSize / outSize;
  const filterScale = Math.max(scale, 1);
  const support = filterScale; // bilinear support is 1.0
  const stride = Math.ceil(support) * 2 + 1;
  const start = new Int32Array(outSize);
  const count = new Int32Array(outSize);
  const weights = new Int32Array(outSize * stride);
  const ss = 1 / filterScale;
  for (let xx = 0; xx < outSize; xx++) {
    const center = (xx + 0.5) * scale;
    const xmin = Math.max(Math.trunc(center - support + 0.5), 0);
    const xmax = Math.min(Math.trunc(center + support + 0.5), inSize) - xmin;
    const k = new Float64Array(xmax);
    let ww = 0;
    for (let x = 0; x < xmax; x++) {
      const t = Math.abs((x + xmin - center + 0.5) * ss);
      const w = t < 1 ? 1 - t : 0;
      k[x] = w;
      ww += w;
    }
    for (let x = 0; x < xmax; x++) {
      const w = ww === 0 ? k[x]! : k[x]! / ww;
      weights[xx * stride + x] = Math.trunc(w * (1 << PRECISION_BITS) + (w < 0 ? -0.5 : 0.5));
    }
    start[xx] = xmin;
    count[xx] = xmax;
  }
  return { start, count, weights, stride };
}

const clip8 = (v: number) => { const r = (v + (1 << (PRECISION_BITS - 1))) >> PRECISION_BITS; return r < 0 ? 0 : r > 255 ? 255 : r; };

/**
 * Pillow's `Image.resize((out, out), BILINEAR)` on an interleaved 8-bit RGB buffer: a horizontal pass, then a vertical pass, each rounded to 8 bits.
 * libvips' `linear` kernel (what sharp offers) differs from it by a few grey levels, which costs cosine 0.003 against the Python vectors; this
 * port is bit-exact for the integer arithmetic.
 */
export function resizeBilinearPil(rgb: Uint8Array, inW: number, inH: number, out: number): Uint8Array {
  const hx = bilinearTaps(inW, out);
  const vy = bilinearTaps(inH, out);
  const tmp = new Uint8Array(out * inH * 3); // out wide, inH high
  for (let y = 0; y < inH; y++) {
    for (let xx = 0; xx < out; xx++) {
      const a = hx.start[xx]!;
      const n = hx.count[xx]!;
      let r = 0, g = 0, b = 0;
      for (let x = 0; x < n; x++) {
        const w = hx.weights[xx * hx.stride + x]!;
        const i = (y * inW + a + x) * 3;
        r += rgb[i]! * w; g += rgb[i + 1]! * w; b += rgb[i + 2]! * w;
      }
      const o = (y * out + xx) * 3;
      tmp[o] = clip8(r); tmp[o + 1] = clip8(g); tmp[o + 2] = clip8(b);
    }
  }
  const res = new Uint8Array(out * out * 3);
  for (let yy = 0; yy < out; yy++) {
    const a = vy.start[yy]!;
    const n = vy.count[yy]!;
    for (let xx = 0; xx < out; xx++) {
      let r = 0, g = 0, b = 0;
      for (let y = 0; y < n; y++) {
        const w = vy.weights[yy * vy.stride + y]!;
        const i = ((a + y) * out + xx) * 3;
        r += tmp[i]! * w; g += tmp[i + 1]! * w; b += tmp[i + 2]! * w;
      }
      const o = (yy * out + xx) * 3;
      res[o] = clip8(r); res[o + 1] = clip8(g); res[o + 2] = clip8(b);
    }
  }
  return res;
}

/** Image bytes -> float32 [3,224,224] in CHW order, normalised to [-1, 1]. Pure and deterministic; exported for the parity checks and the tests. */
export async function preprocessSiglip2(image: Buffer): Promise<Float32Array> {
  let decoded: { data: Buffer; info: OutputInfo };
  try {
    decoded = await sharp(image, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
      .flatten({ background: NEUTRAL_BACKGROUND })
      .toColourspace('srgb')
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw new ImageDecodeError('image cannot be decoded');
  }
  const { data, info } = decoded;
  // `.raw()` of a 16-bit input would hand back 2 bytes per sample: only 8-bit RGB is what the model was calibrated on.
  if (info.channels !== 3 || info.width < 1 || info.height < 1 || data.length !== info.width * info.height * 3) throw new ImageDecodeError('unexpected decoded image shape');
  const small = resizeBilinearPil(data, info.width, info.height, SIGLIP2_INPUT);
  const plane = SIGLIP2_INPUT * SIGLIP2_INPUT;
  const out = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) out[c * plane + i] = (small[i * 3 + c]! / 255 - 0.5) / 0.5;
  }
  return out;
}

export async function sha256OfFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export interface OnnxEmbedderOptions {
  /** Path of the ONNX file (the operator's read-only mount). */
  modelPath: string;
  /** Hex sha256 the file must have. */
  sha256: string;
  /** Intra-op threads (default: ORT's choice). One crop at a time, so a small number is enough. */
  threads?: number;
}

/** Loads the session once per process (the caller keeps the embedder); throws when the file is missing or its hash differs. */
export async function createOnnxEmbedder(opts: OnnxEmbedderOptions): Promise<ImageEmbedder> {
  const actual = await sha256OfFile(opts.modelPath);
  if (actual !== opts.sha256.toLowerCase()) throw new Error('embedder model file does not match its pinned sha256');
  const session = await ort.InferenceSession.create(opts.modelPath, {
    executionProviders: ['cpu'],
    graphOptimizationLevel: 'all',
    ...(opts.threads ? { intraOpNumThreads: opts.threads } : {}),
  });
  if (!session.inputNames.includes('pixel_values') || !session.outputNames.includes('image_embeds')) throw new Error('embedder model has unexpected inputs or outputs');
  return {
    model: MATCHER_EMBEDDING.model,
    revision: MATCHER_EMBEDDING.revision,
    async embed(image) {
      const pixels = await preprocessSiglip2(image);
      const result = await session.run({ pixel_values: new ort.Tensor('float32', pixels, [1, 3, SIGLIP2_INPUT, SIGLIP2_INPUT]) });
      const embeds = result.image_embeds;
      if (!embeds || embeds.dims.length !== 2 || embeds.dims[1] !== OUTPUT_DIM) throw new Error('embedder returned an unexpected shape');
      const v = Float32Array.from(embeds.data as Float32Array);
      if (!v.every(Number.isFinite)) throw new Error('embedder returned a non-finite value');
      let n = 0;
      for (const x of v) n += x * x;
      n = Math.sqrt(n);
      return n > 1e-12 ? v.map((x) => x / n) : v;
    },
  };
}
