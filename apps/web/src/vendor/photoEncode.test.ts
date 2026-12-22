// @vitest-environment jsdom
import { Blob as NodeBlob } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import { encodeUnderLimit, jpegHasExif, jpegKind, PHOTO_LONG_EDGE, PHOTO_MAX_BYTES, PHOTO_MIN_EDGE, PHOTO_QUALITIES, PhotoEncodeError, planPhotoSize, type PhotoSize, encodeProductPhoto, stripJpegMetadata } from './photoEncode';

/** OC-10a part 11 (spec D2): the pure part of the browser's re-encode: the size a photo is drawn at and the quality loop. */
describe('planPhotoSize', () => {
  it('brings the long side to 2048 px and keeps the proportions, landscape and portrait', () => {
    expect(planPhotoSize({ width: 4032, height: 3024 })).toEqual({ width: 2048, height: 1536 });
    expect(planPhotoSize({ width: 3024, height: 4032 })).toEqual({ width: 1536, height: 2048 });
    expect(planPhotoSize({ width: 6000, height: 6000 })).toEqual({ width: 2048, height: 2048 });
  });

  it('never enlarges a photo, and never gives a side of zero', () => {
    expect(planPhotoSize({ width: 1600, height: 1200 })).toEqual({ width: 1600, height: 1200 });
    expect(planPhotoSize({ width: 2048, height: 10 })).toEqual({ width: 2048, height: 10 });
    expect(planPhotoSize({ width: 20000, height: 3 })).toEqual({ width: 2048, height: 1 });
  });

  it('refuses a size that is not one', () => {
    for (const size of [{ width: 0, height: 100 }, { width: 100, height: Number.NaN }, { width: Number.POSITIVE_INFINITY, height: 5 }]) {
      expect(() => planPhotoSize(size)).toThrow(PhotoEncodeError);
    }
  });

  it('the limits are the route\'s: 2048 px, and a target under 2 MiB', () => {
    expect(PHOTO_LONG_EDGE).toBe(2048);
    expect(PHOTO_MAX_BYTES).toBeLessThan(2 * 1024 * 1024);
    expect(PHOTO_MAX_BYTES).toBeGreaterThan(1.9 * 1024 * 1024);
    expect([...PHOTO_QUALITIES]).toEqual([...PHOTO_QUALITIES].sort((a, b) => b - a));
  });
});

describe('encodeUnderLimit', () => {
  const source: PhotoSize = { width: 4032, height: 3024 };
  /** An encoder whose output weighs `bytesPerPixel(quality)` per pixel. */
  const encoder = (bytesPerPixel: (quality: number) => number) =>
    vi.fn(async (size: PhotoSize, quality: number) => new Blob([new Uint8Array(Math.round(size.width * size.height * bytesPerPixel(quality)))], { type: 'image/jpeg' }));

  it('takes the first quality that fits, at the full 2048 px', async () => {
    const encode = encoder((quality) => quality * 0.4);
    const result = await encodeUnderLimit(source, encode);
    expect(result).toMatchObject({ width: 2048, height: 1536, quality: 0.9 });
    expect(encode).toHaveBeenCalledTimes(1);
    expect(result.blob.size).toBeLessThanOrEqual(PHOTO_MAX_BYTES);
  });

  it('goes down the qualities in order and stops at the first that fits', async () => {
    // 2048 × 1536 = 3 145 728 px; under the limit from 0.65 bytes a pixel down.
    const encode = encoder((quality) => quality);
    const result = await encodeUnderLimit(source, encode);
    expect(result.quality).toBe(0.64);
    expect(encode.mock.calls.map(([, quality]) => quality)).toEqual([0.9, 0.84, 0.78, 0.72, 0.64]);
    expect(encode.mock.calls.every(([size]) => size.width === 2048)).toBe(true);
    expect(result.blob.size).toBeLessThanOrEqual(PHOTO_MAX_BYTES);
  });

  it('when no quality fits, shrinks the long side and starts from the best quality again', async () => {
    const encode = encoder(() => 0.8);
    const result = await encodeUnderLimit(source, encode);
    expect(result.width).toBeLessThan(2048);
    expect(result.width).toBeGreaterThanOrEqual(PHOTO_MIN_EDGE);
    expect(result.quality).toBe(0.9);
    expect(result.width / result.height).toBeCloseTo(4 / 3, 2);
    expect(result.blob.size).toBeLessThanOrEqual(PHOTO_MAX_BYTES);
    // Every quality was tried at 2048 px before the size went down.
    expect(encode.mock.calls.slice(0, PHOTO_QUALITIES.length).every(([size]) => size.width === 2048)).toBe(true);
    expect(encode.mock.calls[PHOTO_QUALITIES.length]![0].width).toBe(Math.floor(2048 * 0.85));
  });

  it('gives up with TOO_LARGE rather than send a photo over the limit or under 1024 px', async () => {
    const encode = encoder(() => 50);
    await expect(encodeUnderLimit(source, encode)).rejects.toMatchObject({ reason: 'TOO_LARGE' });
    expect(Math.min(...encode.mock.calls.map(([size]) => Math.max(size.width, size.height)))).toBeGreaterThanOrEqual(PHOTO_MIN_EDGE);
  });

  it('a small source is tried once at its own size and never enlarged', async () => {
    const encode = encoder(() => 0.1);
    expect(await encodeUnderLimit({ width: 800, height: 600 }, encode)).toMatchObject({ width: 800, height: 600, quality: 0.9 });
    const heavy = encoder(() => 50);
    await expect(encodeUnderLimit({ width: 800, height: 600 }, heavy)).rejects.toMatchObject({ reason: 'TOO_LARGE' });
    expect(heavy).toHaveBeenCalledTimes(PHOTO_QUALITIES.length);
  });

  it('an encoder that returns nothing is UNREADABLE, not a silent skip', async () => {
    await expect(encodeUnderLimit(source, async () => null)).rejects.toMatchObject({ reason: 'UNREADABLE' });
  });

  it('honours other limits when given', async () => {
    const encode = encoder(() => 1);
    const result = await encodeUnderLimit(source, encode, { edge: 1000, maxBytes: 800_000, qualities: [0.5], minEdge: 100 });
    expect(Math.max(result.width, result.height)).toBeLessThanOrEqual(1000);
    expect(result.blob.size).toBeLessThanOrEqual(800_000);
  });
});

describe('jpegKind and jpegHasExif', () => {
  const segment = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
  const jpeg = (...segments: number[][]) => new Uint8Array([0xff, 0xd8, ...segments.flat(), 0xff, 0xda, 0, 2]);
  const app0 = segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const exif = segment(0xe1, [0x45, 0x78, 0x69, 0x66, 0, 0, 1, 2, 3, 4]);
  const tables = segment(0xdb, new Array<number>(65).fill(1));
  const frame = (marker: number) => segment(marker, [8, 0, 16, 0, 16, 1, 1, 0x11, 0]);

  it('tells baseline from progressive and other frames, and a non-JPEG from both', () => {
    expect(jpegKind(jpeg(app0, tables, frame(0xc0)))).toBe('baseline');
    expect(jpegKind(jpeg(app0, tables, frame(0xc2)))).toBe('other');
    expect(jpegKind(jpeg(app0, tables, frame(0xc1)))).toBe('other');
    // Huffman tables (C4) before the frame are not a frame.
    expect(jpegKind(jpeg(app0, segment(0xc4, [0, 1, 2, 3]), frame(0xc0)))).toBe('baseline');
    expect(jpegKind(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBeNull();
    expect(jpegKind(new Uint8Array([]))).toBeNull();
    // No frame before the scan: not a JPEG the server would read.
    expect(jpegKind(jpeg(app0, tables))).toBeNull();
  });

  it('sees an EXIF block (where GPS and the device name live), and its absence', () => {
    expect(jpegHasExif(jpeg(app0, exif, tables, frame(0xc0)))).toBe(true);
    expect(jpegHasExif(jpeg(app0, tables, frame(0xc0)))).toBe(false);
    expect(jpegHasExif(new Uint8Array([0xff, 0xd8]))).toBe(false);
  });

  it('takes the metadata out and leaves every other byte: an iPhone canvas writes an EXIF block of its own', () => {
    const colour = segment(0xe2, [0x49, 0x43, 0x43, 1, 2]);
    const image = [...tables, ...frame(0xc0)];
    const full = new Uint8Array([...jpeg(app0, exif, colour, segment(0xed, [1, 2]), segment(0xfe, [3]), image), 9, 0xff, 0, 7, 0xff, 0xd9]);
    const clean = stripJpegMetadata(full);
    expect(jpegHasExif(clean)).toBe(false);
    expect(jpegKind(clean)).toBe('baseline');
    expect([...clean]).toEqual([...jpeg(app0, colour, image), 9, 0xff, 0, 7, 0xff, 0xd9]);
  });

  it('gives back bytes it cannot read as they are', () => {
    for (const bytes of [new Uint8Array([]), new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]), new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1])]) expect(stripJpegMetadata(bytes)).toBe(bytes);
  });

  it('a photo the canvas encoded with an EXIF block is sent without it, not refused; a progressive one still is', async () => {
    // jsdom's Blob has no arrayBuffer().
    vi.stubGlobal('Blob', NodeBlob);
    let out: Uint8Array = jpeg(app0, exif, tables, frame(0xc0));
    const create = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const element = create(tag);
      if (tag === 'canvas') {
        (element as HTMLCanvasElement).getContext = (() => ({ fillRect: vi.fn(), drawImage: vi.fn() })) as never;
        (element as HTMLCanvasElement).toBlob = (done) => done(new Blob([out as BlobPart], { type: 'image/jpeg' }));
      }
      return element;
    }) as typeof document.createElement);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1200, height: 900, close: vi.fn() })));
    const sent = await encodeProductPhoto(new Blob(['x']));
    expect(sent.blob.type).toBe('image/jpeg');
    expect(sent.blob.size).toBe(jpeg(app0, tables, frame(0xc0)).length);
    out = jpeg(app0, exif, tables, frame(0xc2));
    await expect(encodeProductPhoto(new Blob(['x']))).rejects.toMatchObject({ reason: 'NOT_BASELINE' });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
});
