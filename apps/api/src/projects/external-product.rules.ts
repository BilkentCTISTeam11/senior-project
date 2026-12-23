import sharp from 'sharp';

/** PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md): the pure rules for the link and the photo of an off-platform product. */

export const MAX_LINK_LENGTH = 2000;
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_PHOTO_PIXELS = 50_000_000;
const PHOTO_MAX_SIDE = 1200;
const PHOTO_FORMATS: ReadonlySet<string> = new Set(['jpeg', 'png', 'webp']);

/** D5: an absolute http(s) address without user info, and its site name for the report. Null for anything else. Never fetched. */
export function parseLink(value: string): { link: string; host: string } | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || !url.hostname.includes('.')) return null;
  if (url.href.length > MAX_LINK_LENGTH) return null;
  return { link: url.href, host: url.hostname.replace(/^www\./, '') };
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
  }
}
