import { createHash } from 'node:crypto';
import sharp, { type Metadata } from 'sharp';

/**
 * OC-05 §4 (review: decode memory): a frame is refused above this many pixels, from its header, before anything is decoded.
 * A baseline JPEG at the limit decodes in well under the API's memory (see evidence-frames.spec.ts for the measured bound).
 */
export const EVIDENCE_PIXEL_LIMIT = 25_000_000;
export const EVIDENCE_MAX_EDGE = 1280;
/**
 * OC-10a (owner, 2026-11-14): photos of a product photo set are kept at 2048 px on the long side, so that a mark or a fabric
 * swatch cut from them stays sharp. Scan frames and the pre-check stay at `EVIDENCE_MAX_EDGE`. Cost, as measured in the review
 * of part 2a: about 30 MB of memory for one decode at this edge (not the 9 MB the spec first estimated), against the decoder
 * mutex's one decode at a time; a 2048 × 1536 photo is about 9.4 MB of raw pixels on top when the byte cap below re-encodes it.
 */
export const PRODUCT_PHOTO_MAX_EDGE = 2048;
/**
 * OC-10a: a stored product photo is at most this large (the upload limit of one photo). A photo that is larger at q85 is
 * encoded again at the next lower quality until it fits, as the phone does before it sends; one that does not fit at the
 * lowest is refused (IMAGE_INVALID, TOO_LARGE). Scan frames have no such cap (1280 px at q85 stays far below it).
 */
export const PRODUCT_PHOTO_MAX_BYTES = 2 * 1024 * 1024;
/** The qualities tried after `EVIDENCE_JPEG_QUALITY`, in order. */
export const PRODUCT_PHOTO_QUALITY_LADDER = [75, 65, 55, 45] as const;

/** What a route may change about how a frame is kept. Nothing given: the scan frame's 1280 px, q85, no byte cap. */
export interface FrameOptions {
  maxEdge?: number;
  maxBytes?: number;
}
export const EVIDENCE_JPEG_QUALITY = 85;
/** How long a request waits for the process-wide decoder before it gives up with 503. */
export const DECODE_WAIT_MS = 10_000;

export type FrameRejection = {
  code: 'IMAGE_FORMAT' | 'IMAGE_INVALID';
  reason: 'FORMAT' | 'PIXEL_LIMIT' | 'PROGRESSIVE' | 'DECODE' | 'TOO_LARGE';
};

export class FrameRejectedError extends Error {
  constructor(readonly rejection: FrameRejection) {
    super(`frame rejected: ${rejection.reason}`);
    this.name = 'FrameRejectedError';
  }
}

/** The decoder stayed busy longer than `DECODE_WAIT_MS`: the request answers 503 and may be repeated. */
export class DecoderBusyError extends Error {
  constructor() {
    super('frame decoder busy');
    this.name = 'DecoderBusyError';
  }
}

export interface ProcessedFrame {
  data: Buffer;
  width: number;
  height: number;
  bytes: number;
  sha256: string;
}

/**
 * Process-wide mutex around the decode: concurrent requests queue instead of multiplying the peak memory of one decode. A
 * waiter gives up after `waitMs` (its place in the queue is removed); the holder always releases, also when the decode throws.
 */
export class DecodeMutex {
  #held = false;
  readonly #queue: (() => void)[] = [];

  get waiting(): number {
    return this.#queue.length;
  }

  async run<T>(work: () => Promise<T>, waitMs = DECODE_WAIT_MS): Promise<T> {
    await this.acquire(waitMs);
    try {
      return await work();
    } finally {
      this.release();
    }
  }

  private acquire(waitMs: number): Promise<void> {
    if (!this.#held) {
      this.#held = true;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const grant = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => {
        const at = this.#queue.indexOf(grant);
        if (at >= 0) this.#queue.splice(at, 1);
        reject(new DecoderBusyError());
      }, waitMs);
      this.#queue.push(grant);
    });
  }

  private release(): void {
    const next = this.#queue.shift();
    if (next) next(); // ownership passes straight to the next waiter
    else this.#held = false;
  }
}

/** The one decoder of this process. */
export const frameDecoder = new DecodeMutex();

/** Only JPEG: phones send JPEG (HEIC converted on the device); every other container is refused before any decoder sees it. */
export function isJpeg(buffer: Buffer): boolean {
  return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}

const reject = (code: FrameRejection['code'], reason: FrameRejection['reason']) => new FrameRejectedError({ code, reason });

/**
 * Header checks only (no pixel buffer is allocated): JPEG magic bytes, then `metadata()`: the format must be JPEG, the pixel
 * count at most `EVIDENCE_PIXEL_LIMIT`, and the JPEG baseline (a progressive JPEG must be held whole while decoding).
 */
export async function inspectFrame(input: Buffer): Promise<{ width: number; height: number }> {
  if (!isJpeg(input)) throw reject('IMAGE_FORMAT', 'FORMAT');
  let meta: Metadata;
  try {
    meta = await sharp(input, { failOn: 'error', limitInputPixels: false }).metadata();
  } catch {
    throw reject('IMAGE_INVALID', 'DECODE');
  }
  if (meta.format !== 'jpeg') throw reject('IMAGE_FORMAT', 'FORMAT');
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width <= 0 || height <= 0) throw reject('IMAGE_INVALID', 'DECODE');
  if (width * height > EVIDENCE_PIXEL_LIMIT) throw reject('IMAGE_INVALID', 'PIXEL_LIMIT');
  if (meta.isProgressive) throw reject('IMAGE_INVALID', 'PROGRESSIVE');
  return { width, height };
}

/**
 * One frame, start to end: `inspectFrame`, then — inside the process-wide decoder mutex — decode with `failOn: 'error'` and
 * `limitInputPixels`, apply the EXIF orientation, fit inside `maxEdge` (1280 px unless the route says otherwise) and re-encode
 * as baseline JPEG q85. sharp writes no input metadata (EXIF, GPS, ICC, XMP, comments) unless asked to, and nothing here asks.
 * With `maxBytes`, a result over it is encoded again at lower qualities (see `PRODUCT_PHOTO_MAX_BYTES`); the first attempt is
 * the same as without it, so a photo that fits has the same bytes either way. Callers process frames one at a time.
 */
export async function processFrame(input: Buffer, decoder: DecodeMutex = frameDecoder, options: FrameOptions = {}): Promise<ProcessedFrame> {
  const maxEdge = options.maxEdge ?? EVIDENCE_MAX_EDGE;
  await inspectFrame(input);
  return decoder.run(async () => {
    const fitted = () => sharp(input, { failOn: 'error', limitInputPixels: EVIDENCE_PIXEL_LIMIT, sequentialRead: true })
      .rotate()
      .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true });
    let data: Buffer;
    let size: { width: number; height: number };
    try {
      const first = await fitted().jpeg({ quality: EVIDENCE_JPEG_QUALITY, progressive: false }).toBuffer({ resolveWithObject: true });
      data = first.data;
      size = { width: first.info.width, height: first.info.height };
      if (options.maxBytes !== undefined && data.length > options.maxBytes) {
        // Decoded once more, to raw pixels, and encoded from those: no quality step decodes the input again.
        const raw = await fitted().raw().toBuffer({ resolveWithObject: true });
        const { width, height, channels } = raw.info;
        for (const quality of PRODUCT_PHOTO_QUALITY_LADDER) {
          data = await sharp(raw.data, { raw: { width, height, channels } }).jpeg({ quality, progressive: false }).toBuffer();
          if (data.length <= options.maxBytes) break;
        }
      }
    } catch {
      throw reject('IMAGE_INVALID', 'DECODE');
    }
    if (options.maxBytes !== undefined && data.length > options.maxBytes) throw reject('IMAGE_INVALID', 'TOO_LARGE');
    return { data, ...size, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };
  });
}
