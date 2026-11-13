import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { EVIDENCE_PIXEL_LIMIT, FrameRejectedError, processFrame, sniffFrameFormat } from './evidence-frames';

const rejectionOf = async (input: Buffer) => {
  try { await processFrame(input); } catch (error) { if (error instanceof FrameRejectedError) return error.rejection; throw error; }
  throw new Error('expected a rejection');
};

/** JPEG markers between SOI and SOS (APPn, COM …), read from the segment headers. */
function markers(jpeg: Buffer): number[] {
  const found: number[] = [];
  let at = 2;
  while (at + 4 <= jpeg.length && jpeg[at] === 0xff) {
    const marker = jpeg[at + 1]!;
    if (marker === 0xda) break; // start of scan
    found.push(marker);
    at += 2 + jpeg.readUInt16BE(at + 2);
  }
  return found;
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([length, body, crc]);
}

/** An 800-byte-class interlaced PNG whose header claims 16 000 × 16 000 (256 Mpx): only the header is real. */
function hugeInterlacedPng(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(16_000, 0); ihdr.writeUInt32BE(16_000, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 1; // 8-bit RGB, Adam7 interlace
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', Buffer.from([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])), chunk('IEND', Buffer.alloc(0))]);
}

describe('OC-05 frame processing (real sharp)', () => {
  it('a JPEG with EXIF GPS and orientation 6 comes out upright, within 1280 px, with no metadata segment', async () => {
    const input = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#a33' } })
      .withMetadata({ orientation: 6 })
      .withExifMerge({ IFD0: { Make: 'PhoneMaker', Model: 'Phone 1' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '39/1 55/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '32/1 51/1 0/1' } })
      .jpeg()
      .toBuffer();
    const before = await sharp(input).metadata();
    expect(before.orientation).toBe(6);
    expect(input.includes(Buffer.from('PhoneMaker'))).toBe(true);

    const frame = await processFrame(input);
    // Orientation 6 = rotate 90°: the 2000 × 1000 landscape becomes portrait, then fits inside 1280.
    expect([frame.width, frame.height]).toEqual([640, 1280]);
    const after = await sharp(frame.data).metadata();
    expect(after).toMatchObject({ format: 'jpeg', width: 640, height: 1280 });
    expect(after.orientation).toBeUndefined();
    expect(after.exif).toBeUndefined();
    expect(after.icc).toBeUndefined();
    expect(after.xmp).toBeUndefined();
    expect(after.iptc).toBeUndefined();
    expect(after.comments ?? []).toEqual([]);
    // No APP1 (EXIF/XMP), APP2 (ICC), APP13 (IPTC) or COM segment; only JFIF APP0 and the codec's own tables.
    expect(markers(frame.data).filter(m => (m >= 0xe1 && m <= 0xef) || m === 0xfe)).toEqual([]);
    for (const text of ['Exif', 'PhoneMaker', 'GPS', 'http://ns.adobe.com']) expect(frame.data.includes(Buffer.from(text))).toBe(false);
    expect(frame.bytes).toBe(frame.data.length);
    expect(frame.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('keeps a small image at its size and accepts PNG, WebP and AVIF', async () => {
    const base = () => sharp({ create: { width: 300, height: 200, channels: 3, background: '#345' } });
    for (const input of [await base().png().toBuffer(), await base().webp().toBuffer(), await base().avif().toBuffer()]) {
      const frame = await processFrame(input);
      expect([frame.width, frame.height]).toEqual([300, 200]);
      expect((await sharp(frame.data).metadata()).format).toBe('jpeg');
    }
  });

  it(`refuses an interlaced PNG above ${EVIDENCE_PIXEL_LIMIT} pixels from its header, without decoding it`, async () => {
    const png = hugeInterlacedPng();
    expect(png.length).toBeLessThan(1024);
    expect(await sharp(png).metadata()).toMatchObject({ width: 16_000, height: 16_000, isProgressive: true });
    const rss = process.memoryUsage().rss;
    const started = performance.now();
    expect(await rejectionOf(png)).toEqual({ code: 'IMAGE_INVALID', reason: 'PIXEL_LIMIT' });
    // A decode would allocate ~768 MB; the refusal is header-only.
    expect(process.memoryUsage().rss - rss).toBeLessThan(64 * 1024 * 1024);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('refuses a HEIC file as IMAGE_FORMAT (by its brand, before any decoder)', async () => {
    const heic = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypheic', 'ascii'), Buffer.from([0, 0, 0, 0]), Buffer.from('mif1heic', 'ascii'),
      Buffer.alloc(64),
    ]);
    expect(sniffFrameFormat(heic)).toBeNull();
    expect(await rejectionOf(heic)).toEqual({ code: 'IMAGE_FORMAT', reason: 'FORMAT' });
  });

  it('refuses other formats (GIF, TIFF, SVG, plain text) as IMAGE_FORMAT', async () => {
    const base = () => sharp({ create: { width: 20, height: 20, channels: 3, background: '#123' } });
    for (const input of [await base().gif().toBuffer(), await base().tiff().toBuffer(), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.from('hello')]) {
      expect(await rejectionOf(input)).toEqual({ code: 'IMAGE_FORMAT', reason: 'FORMAT' });
    }
  });

  it('refuses a truncated JPEG as IMAGE_INVALID', async () => {
    const jpeg = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#7a6b5c' } }).jpeg().toBuffer();
    expect(await rejectionOf(jpeg.subarray(0, Math.floor(jpeg.length / 2)))).toEqual({ code: 'IMAGE_INVALID', reason: 'DECODE' });
  });

  it('refuses a file whose content does not match its magic bytes', async () => {
    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#123' } }).png().toBuffer();
    const disguised = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), png]);
    const rejection = await rejectionOf(disguised);
    expect(rejection.code === 'IMAGE_FORMAT' || rejection.code === 'IMAGE_INVALID').toBe(true);
  });
});
