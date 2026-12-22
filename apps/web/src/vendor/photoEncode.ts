/**
 * OC-10a part 11 (spec D2): a product photo as the photo-set route takes it. The server's decoder accepts baseline JPEG
 * of at most 2 MB and nothing else, and keeps 2048 px on the long side; so every chosen file is drawn on a canvas and
 * encoded again in the browser. Drawing is also what removes the file's metadata: the canvas holds pixels only, so the
 * result has no EXIF block, no GPS position and no device name, and the photo's orientation is baked into the pixels.
 *
 * The sizing and quality loop is pure (`planPhotoSize`, `encodeUnderLimit`) and is tested without a canvas.
 */

/** The long side kept by the server (owner's answer to open question 1). A photo is never enlarged to it. */
export const PHOTO_LONG_EDGE = 2048;
/** The route's limit per photo is 2 MiB; the target stays a little under it. */
export const PHOTO_MAX_BYTES = 2 * 1024 * 1024 - 48 * 1024;
/** JPEG qualities tried in this order at one size. */
export const PHOTO_QUALITIES = [0.9, 0.84, 0.78, 0.72, 0.64, 0.56, 0.48, 0.4] as const;
/** When no quality fits at a size, the long side shrinks by this factor and the qualities are tried again. */
export const PHOTO_SHRINK = 0.85;
/** Below this long side the photo is given up: a photo that cannot fit 2 MB at 1024 px is not a photo of a product. */
export const PHOTO_MIN_EDGE = 1024;

export type PhotoEncodeFailure = 'UNREADABLE' | 'NOT_JPEG' | 'NOT_BASELINE' | 'TOO_LARGE';
export class PhotoEncodeError extends Error {
  readonly reason: PhotoEncodeFailure;
  constructor(reason: PhotoEncodeFailure) {
    super(`photo encode: ${reason}`);
    this.name = 'PhotoEncodeError';
    this.reason = reason;
  }
}

export interface PhotoSize {
  width: number;
  height: number;
}

/** The size a photo is drawn at: its long side at most `edge`, the proportions kept, never larger than the source. */
export function planPhotoSize(source: PhotoSize, edge: number = PHOTO_LONG_EDGE): PhotoSize {
  const long = Math.max(source.width, source.height);
  if (!(source.width >= 1) || !(source.height >= 1) || !Number.isFinite(long)) throw new PhotoEncodeError('UNREADABLE');
  const scale = Math.min(1, edge / long);
  return { width: Math.max(1, Math.round(source.width * scale)), height: Math.max(1, Math.round(source.height * scale)) };
}

export interface EncodedPhoto extends PhotoSize {
  blob: Blob;
  quality: number;
}

/**
 * The first encoding that fits `maxBytes`: at the planned size from the best quality down, then at a smaller size from
 * the best quality down again, until the long side would fall under `minEdge`. `encode` draws and encodes once; it
 * answers null when the browser could not.
 */
export async function encodeUnderLimit(
  source: PhotoSize,
  encode: (size: PhotoSize, quality: number) => Promise<Blob | null>,
  {
    edge = PHOTO_LONG_EDGE,
    maxBytes = PHOTO_MAX_BYTES,
    qualities = PHOTO_QUALITIES,
    shrink = PHOTO_SHRINK,
    minEdge = PHOTO_MIN_EDGE,
  }: { edge?: number; maxBytes?: number; qualities?: readonly number[]; shrink?: number; minEdge?: number } = {},
): Promise<EncodedPhoto> {
  let size = planPhotoSize(source, edge);
  for (;;) {
    for (const quality of qualities) {
      const blob = await encode(size, quality);
      if (!blob) throw new PhotoEncodeError('UNREADABLE');
      if (blob.size <= maxBytes) return { blob, quality, ...size };
    }
    const next = Math.floor(Math.max(size.width, size.height) * shrink);
    // A source already under `minEdge` gets its one pass above and is then given up, like any other.
    if (next < minEdge || next >= Math.max(size.width, size.height)) throw new PhotoEncodeError('TOO_LARGE');
    size = planPhotoSize(source, next);
  }
}

/**
 * What kind of JPEG these bytes are, read from the first start-of-frame marker: `baseline` (SOF0), `other` (extended,
 * progressive, lossless, arithmetic: the server refuses them), or null when they are not a JPEG at all.
 */
export function jpegKind(bytes: Uint8Array): 'baseline' | 'other' | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 3 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    // Fill bytes before a marker, and markers without a length.
    if (marker === 0xff) { at += 1; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { at += 2; continue; }
    if (marker === 0xc0) return 'baseline';
    // Every other start of frame; C4 (tables), C8 (reserved) and CC (arithmetic conditioning) are not frames.
    if (marker >= 0xc1 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return 'other';
    if (marker === 0xda || marker === 0xd9) return null;
    at += 2 + ((bytes[at + 2]! << 8) | bytes[at + 3]!);
  }
  return null;
}

/** True when the bytes carry an EXIF block (APP1 "Exif"): what a canvas encoding must not have. */
export function jpegHasExif(bytes: Uint8Array): boolean {
  let at = 2;
  while (at + 9 < bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1]!;
    if (marker === 0xda || marker === 0xd9) return false;
    if (marker === 0xe1 && bytes[at + 4] === 0x45 && bytes[at + 5] === 0x78 && bytes[at + 6] === 0x69 && bytes[at + 7] === 0x66) return true;
    at += 2 + ((bytes[at + 2]! << 8) | bytes[at + 3]!);
  }
  return false;
}

/**
 * The same JPEG without its EXIF, XMP, IPTC and comment segments; the image data is copied byte for byte. An iPhone's
 * canvas (every browser there, and the app's own web panel) writes an EXIF block of its own into a fresh encoding, so a
 * file is cleaned here and not refused for it. The canvas has already drawn the photo upright: no orientation is lost.
 * Bytes that do not read as a JPEG come back as they are.
 */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let at = 2;
  while (at + 3 < bytes.length) {
    if (bytes[at] !== 0xff) return bytes;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) { at += 1; continue; }
    // The scan: everything from here on is image data.
    if (marker === 0xda) {
      kept.push(bytes.subarray(at));
      const out = new Uint8Array(kept.reduce((sum, part) => sum + part.length, 0));
      let to = 0;
      for (const part of kept) {
        out.set(part, to);
        to += part.length;
      }
      return out;
    }
    const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
    if (length < 2 || at + 2 + length > bytes.length) return bytes;
    // APP1 (EXIF, XMP), APP13 (IPTC) and comments go; JFIF, the colour profile and the tables stay.
    if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) kept.push(bytes.subarray(at, at + 2 + length));
    at += 2 + length;
  }
  return bytes;
}

type Drawable = { source: CanvasImageSource; width: number; height: number; close: () => void };

/** The file as something a canvas can draw, turned the way its EXIF orientation says. */
async function decode(file: Blob): Promise<Drawable> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch {
      // Some browsers decode a format in <img> that createImageBitmap refuses; try that below.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new PhotoEncodeError('UNREADABLE'));
      image.src = url;
    });
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, close: () => undefined };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * One chosen file as a baseline JPEG of at most 2048 px and 2 MB without metadata. Throws `PhotoEncodeError`:
 * `UNREADABLE` (not an image this browser can open), `NOT_JPEG` / `NOT_BASELINE` (the browser's encoder gave something
 * the server would refuse; nothing is sent), `TOO_LARGE` (no size down to 1024 px fits 2 MB).
 */
export async function encodeProductPhoto(file: Blob): Promise<EncodedPhoto> {
  let drawable: Drawable;
  try {
    drawable = await shrunk(await decode(file));
  } catch {
    throw new PhotoEncodeError('UNREADABLE');
  }
  const canvas = document.createElement('canvas');
  try {
    const encoded = await encodeUnderLimit({ width: drawable.width, height: drawable.height }, (size, quality) => {
      canvas.width = size.width;
      canvas.height = size.height;
      const context = canvas.getContext('2d');
      if (!context) return Promise.resolve(null);
      // JPEG has no transparency: a transparent PNG gets a white ground instead of the canvas's black.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, size.width, size.height);
      context.imageSmoothingQuality = 'high';
      context.drawImage(drawable.source, 0, 0, size.width, size.height);
      return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    });
    if (encoded.blob.type !== 'image/jpeg') throw new PhotoEncodeError('NOT_JPEG');
    const bytes = new Uint8Array(await encoded.blob.arrayBuffer());
    const clean = stripJpegMetadata(bytes);
    const kind = jpegKind(clean);
    if (kind === null) throw new PhotoEncodeError('NOT_JPEG');
    if (kind !== 'baseline' || jpegHasExif(clean)) throw new PhotoEncodeError('NOT_BASELINE');
    return clean.length === bytes.length ? encoded : { ...encoded, blob: new Blob([clean as BlobPart], { type: 'image/jpeg' }) };
  } finally {
    // Release the canvas's pixels now (up to 16 MB for one photo) instead of at the next garbage collection, also when
    // `encodeUnderLimit` throws (review minor).
    canvas.width = canvas.height = 0;
    drawable.close();
  }
}

/**
 * Review minor (phone memory): the decoded file at the size it will be encoded at, not at the camera's 12 to 48
 * megapixels: `createImageBitmap` with `resizeWidth`/`resizeHeight` gives a bitmap of the planned size and the full one
 * is closed at once, so the encode loop draws from about 4 megapixels. Where that is not available the full one is used.
 */
async function shrunk(full: Drawable): Promise<Drawable> {
  const plan = planPhotoSize({ width: full.width, height: full.height });
  if (typeof createImageBitmap !== 'function' || (plan.width >= full.width && plan.height >= full.height)) return full;
  try {
    const bitmap = await createImageBitmap(full.source as ImageBitmapSource, { resizeWidth: plan.width, resizeHeight: plan.height, resizeQuality: 'high' });
    full.close();
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  } catch {
    return full;
  }
}

/** The long side of a chosen photo's thumbnail on the page. */
export const PHOTO_THUMB_EDGE = 160;

/**
 * Review minor (phone memory): a small JPEG of a chosen file for its thumbnail, so the page does not keep a full-size
 * decoded camera photo per thumbnail. Null where the browser cannot make one (the caller then shows the file itself).
 */
export async function photoThumbnail(file: Blob): Promise<Blob | null> {
  if (typeof createImageBitmap !== 'function') return null;
  let bitmap: ImageBitmap | null = null;
  const canvas = document.createElement('canvas');
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image', resizeWidth: PHOTO_THUMB_EDGE, resizeQuality: 'medium' });
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0);
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.7));
  } catch {
    return null;
  } finally {
    canvas.width = canvas.height = 0;
    bitmap?.close();
  }
}
