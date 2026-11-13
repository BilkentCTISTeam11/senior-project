import { createHash } from 'node:crypto';
import sharp, { type Metadata } from 'sharp';

/** OC-05 §4: the decoder refuses anything above this many pixels (16 000 × 4 000) before it allocates the image. */
export const EVIDENCE_PIXEL_LIMIT = 64_000_000;
export const EVIDENCE_MAX_EDGE = 1280;
export const EVIDENCE_JPEG_QUALITY = 85;

export type FrameRejection = { code: 'IMAGE_FORMAT' | 'IMAGE_INVALID'; reason: 'FORMAT' | 'PIXEL_LIMIT' | 'DECODE' };

export class FrameRejectedError extends Error {
  constructor(readonly rejection: FrameRejection) {
    super(`frame rejected: ${rejection.reason}`);
    this.name = 'FrameRejectedError';
  }
}

export interface ProcessedFrame {
  data: Buffer;
  width: number;
  height: number;
  bytes: number;
  sha256: string;
}

type Sniffed = 'jpeg' | 'png' | 'webp' | 'avif';

/**
 * Magic bytes first, so that a HEIC/HEIF photo (or anything else) is refused as a format without a decoder ever seeing it.
 * ISO-BMFF files are accepted only with an AVIF major brand.
 */
export function sniffFrameFormat(buffer: Buffer): Sniffed | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buffer.toString('ascii', 8, 12);
    return brand === 'avif' || brand === 'avis' ? 'avif' : null;
  }
  return null;
}

const reject = (code: FrameRejection['code'], reason: FrameRejection['reason']) => new FrameRejectedError({ code, reason });

/**
 * One frame, start to end: sniff, read the header only (`metadata()`), check the format and the pixel count, then decode with
 * `failOn: 'error'` and `limitInputPixels`, apply the EXIF orientation, fit inside 1280 px and re-encode as JPEG q85. sharp writes
 * no input metadata (EXIF, GPS, ICC, XMP, comments) unless asked to, and nothing here asks. Callers process frames one at a time.
 */
export async function processFrame(input: Buffer): Promise<ProcessedFrame> {
  const sniffed = sniffFrameFormat(input);
  if (!sniffed) throw reject('IMAGE_FORMAT', 'FORMAT');
  let meta: Metadata;
  try {
    // Header only: no pixel buffer is allocated here.
    meta = await sharp(input, { failOn: 'error', limitInputPixels: false }).metadata();
  } catch {
    throw reject('IMAGE_INVALID', 'DECODE');
  }
  const format = meta.format === 'heif' ? (meta.compression === 'av1' ? 'avif' : 'heic') : meta.format;
  if (format !== sniffed) throw reject('IMAGE_FORMAT', 'FORMAT');
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width <= 0 || height <= 0) throw reject('IMAGE_INVALID', 'DECODE');
  if (width * height > EVIDENCE_PIXEL_LIMIT) throw reject('IMAGE_INVALID', 'PIXEL_LIMIT');
  try {
    const { data, info } = await sharp(input, { failOn: 'error', limitInputPixels: EVIDENCE_PIXEL_LIMIT, sequentialRead: true })
      .rotate()
      .resize({ width: EVIDENCE_MAX_EDGE, height: EVIDENCE_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: EVIDENCE_JPEG_QUALITY })
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };
  } catch {
    throw reject('IMAGE_INVALID', 'DECODE');
  }
}
