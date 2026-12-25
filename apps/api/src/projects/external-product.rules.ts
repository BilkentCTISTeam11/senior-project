import { imageLine, MAX_IMAGE_PIXELS, PhotoQueueFullError, photoQueue, type PhotoRefusal, prepareImage } from './image-step';

/** PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md): the pure rules for the link and the photo of an off-platform product. */

export const MAX_LINK_LENGTH = 2000;
/** The longest DNS name. */
const MAX_HOST_LENGTH = 253;
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const PHOTO_RULES = { formats: ['jpeg', 'png', 'webp'], maxPixels: MAX_IMAGE_PIXELS, sides: [1200] } as const;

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

export { PhotoQueueFullError, photoQueue, type PhotoRefusal };

/** The photo as a WebP of at most 1200 px without metadata, or the reason it is refused (`prepareImage`). */
export async function preparePhoto(source: Buffer): Promise<Buffer | PhotoRefusal> {
  const prepared = await prepareImage(source, PHOTO_RULES);
  return typeof prepared === 'string' ? prepared : prepared[0]!.data;
}

/** A line of single photos, one in memory at a time (`imageLine`). */
export const serialQueue = (max: number, perOwner: number) => imageLine({ places: max, perOwner, waiting: 0, waitMs: 0, prepareMs: 0 }).run;
