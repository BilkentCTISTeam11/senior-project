import sharp from 'sharp';

/** PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md): the pure rules for the link and the photo of an off-platform product. */

export const MAX_LINK_LENGTH = 2000;
/** The longest DNS name. */
const MAX_HOST_LENGTH = 253;
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
/** The same as the other image inputs (ai/chat/visual-images.ts). */
const MAX_PHOTO_PIXELS = 40_000_000;
/** Photos in line, the running one included; each holds its upload (at most 10 MB) in memory. */
const MAX_PHOTOS_IN_LINE = 8;
const PHOTO_MAX_SIDE = 1200;
const PHOTO_FORMATS: ReadonlySet<string> = new Set(['jpeg', 'png', 'webp']);

/**
 * One line of plain text: runs of white space become one space, invisible format characters (soft hyphen, zero-width space and
 * joiner, direction marks: common in names pasted from web shops) go. Other control characters stay, for the validation to refuse.
 */
export const cleanText = (value: unknown): unknown => (typeof value === 'string' ? value.replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim() : value);

/** D5: an absolute http(s) address without user info, and its site name for the report. Null for anything else. Never fetched. */
export function parseLink(value: string): { link: string; host: string } | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  const name = url.hostname.replace(/\.$/, '');
  if (name.length > MAX_HOST_LENGTH || !/^[^.]+(\.[^.]+)+$/.test(name)) return null;
  if (url.href.length > MAX_LINK_LENGTH) return null;
  return { link: url.href, host: name.replace(/^www\.(?=.+\.)/, '') };
}

/**
 * The photo as a WebP without metadata, or null when it is refused. The decoded format decides, never the client's MIME type, and it
 * is read before any pixel is processed, so an SVG or another format never reaches the pipeline.
 */
export async function preparePhoto(source: Buffer): Promise<Buffer | null> {
  try {
    const options = { limitInputPixels: MAX_PHOTO_PIXELS };
    const { format } = await sharp(source, options).metadata();
    if (!format || !PHOTO_FORMATS.has(format)) return null;
    return await sharp(source, options)
      .rotate()
      .resize({ width: PHOTO_MAX_SIDE, height: PHOTO_MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer();
  } catch {
    return null;
  } finally {
    forgetDecodedImages();
  }
}

/**
 * Empties the libvips operation cache and puts its limits back. The cache keeps the last images, and does not count what libjpeg
 * holds for a progressive JPEG: a handful of photos near the pixel limit stay in memory (1 GB) although its own limit is 50 MB.
 */
function forgetDecodedImages(): void {
  const { memory, files, items } = sharp.cache();
  sharp.cache(false);
  sharp.cache({ memory: memory.max, files: files.max, items: items.max });
}

export class PhotoQueueFullError extends Error {}

/** Runs jobs one after the other. A failed job does not stop the line; a job that finds `max` jobs in line is refused at once. */
export function serialQueue(max: number): <T>(job: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  let inLine = 0;
  return async (job) => {
    if (inLine >= max) throw new PhotoQueueFullError();
    inLine += 1;
    const mine = last.then(job);
    last = mine.catch(() => undefined);
    try {
      return await mine;
    } finally {
      inLine -= 1;
    }
  };
}

/** One per process: decoding a photo near the pixel limit takes a few hundred MB, and the API container has 1 GB. */
export const photoQueue = { run: serialQueue(MAX_PHOTOS_IN_LINE) };
