import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DecodeMutex, DecoderBusyError, EVIDENCE_MAX_EDGE, EVIDENCE_PIXEL_LIMIT, FrameRejectedError, isJpeg, processFrame, PRODUCT_PHOTO_MAX_BYTES, PRODUCT_PHOTO_MAX_EDGE,
  PRODUCT_PHOTO_QUALITY_LADDER,
} from './evidence-frames';
import { frameHttpError } from './frame-errors';

/** Counts pixel decodes (`toBuffer`) of every sharp instance, so a test can prove a refusal happened before any decode. */
const decodes = vi.hoisted(() => ({ count: 0 }));
vi.mock('sharp', async (importOriginal) => {
  type Factory = (...args: unknown[]) => { toBuffer: (...a: unknown[]) => unknown };
  const actual = (await importOriginal<{ default: unknown }>()).default as Factory;
  const wrapped = ((...args: unknown[]) => {
    const instance = actual(...args);
    const toBuffer = instance.toBuffer.bind(instance) as (...a: unknown[]) => unknown;
    (instance as unknown as { toBuffer: (...a: unknown[]) => unknown }).toBuffer = (...a: unknown[]) => { decodes.count++; return toBuffer(...a); };
    return instance;
  }) as Factory;
  Object.assign(wrapped, actual);
  return { default: wrapped };
});

const rejectionOf = async (input: Buffer) => {
  decodes.count = 0;
  try { await processFrame(input); } catch (error) { if (error instanceof FrameRejectedError) return { ...error.rejection, decodes: decodes.count }; throw error; }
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

/** A tiny interlaced 16-bit PNG whose header claims 16 000 × 16 000: only the header is real. */
function hugeInterlacedPng(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(16_000, 0); ihdr.writeUInt32BE(16_000, 4);
  ihdr[8] = 16; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 1;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', Buffer.from([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])), chunk('IEND', Buffer.alloc(0))]);
}

const solid = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#7a6b5c' } });

describe('OC-05 frame processing (real sharp)', () => {
  it('a JPEG with EXIF GPS and orientation 6 comes out upright, within 1280 px, with no metadata segment', async () => {
    const input = await solid(2000, 1000)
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
    expect(markers(frame.data).filter(m => (m >= 0xe1 && m <= 0xef) || m === 0xfe)).toEqual([]);
    for (const text of ['Exif', 'PhoneMaker', 'GPS', 'http://ns.adobe.com']) expect(frame.data.includes(Buffer.from(text))).toBe(false);
    expect(frame.bytes).toBe(frame.data.length);
    expect(frame.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('OC-10a: a product photo is kept at 2048 px on the long side when the route asks for it; the default stays 1280; the output is baseline', async () => {
    expect([EVIDENCE_MAX_EDGE, PRODUCT_PHOTO_MAX_EDGE]).toEqual([1280, 2048]);
    const input = await solid(4000, 3000).jpeg().toBuffer();
    const scan = await processFrame(input);
    expect([scan.width, scan.height]).toEqual([1280, 960]);
    const photo = await processFrame(input, undefined, { maxEdge: PRODUCT_PHOTO_MAX_EDGE });
    expect([photo.width, photo.height]).toEqual([2048, 1536]);
    expect(await sharp(photo.data).metadata()).toMatchObject({ format: 'jpeg', isProgressive: false });
    // A photo smaller than the edge is not enlarged.
    const small = await processFrame(await solid(1600, 900).jpeg().toBuffer(), undefined, { maxEdge: PRODUCT_PHOTO_MAX_EDGE });
    expect([small.width, small.height]).toEqual([1600, 900]);
  });

  it('OC-10a: a stored photo over the byte cap is encoded again at lower qualities until it fits; one that fits keeps the q85 bytes; one that never fits is refused', async () => {
    expect(PRODUCT_PHOTO_MAX_BYTES).toBe(2 * 1024 * 1024);
    expect([...PRODUCT_PHOTO_QUALITY_LADDER]).toEqual([75, 65, 55, 45]);
    // Noise does not compress: 900 × 700 of it is far larger at q85 than a real photo of that size.
    const noise = await sharp(randomBytes(900 * 700 * 3), { raw: { width: 900, height: 700, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
    const plain = await processFrame(noise);
    const sameWithRoom = await processFrame(noise, undefined, { maxBytes: plain.bytes });
    expect(sameWithRoom.sha256).toBe(plain.sha256);

    const capped = await processFrame(noise, undefined, { maxBytes: Math.floor(plain.bytes * 0.85) });
    expect(capped.bytes).toBeLessThanOrEqual(Math.floor(plain.bytes * 0.85));
    expect(capped.bytes).toBe(capped.data.length);
    expect([capped.width, capped.height]).toEqual([plain.width, plain.height]);
    expect(await sharp(capped.data).metadata()).toMatchObject({ format: 'jpeg', width: 900, height: 700, isProgressive: false });
    expect(capped.sha256).not.toBe(plain.sha256);
    // The highest quality of the ladder that fits is the one kept: a looser cap gives a larger file.
    const tighter = await processFrame(noise, undefined, { maxBytes: Math.floor(plain.bytes * 0.6) });
    expect(tighter.bytes).toBeLessThan(capped.bytes);

    await expect(processFrame(noise, undefined, { maxBytes: 2000 })).rejects.toMatchObject({ rejection: { code: 'IMAGE_INVALID', reason: 'TOO_LARGE' } });
    expect(frameHttpError(await processFrame(noise, undefined, { maxBytes: 2000 }).catch((error: unknown) => error), 4)).toMatchObject({ status: 400, response: { code: 'IMAGE_INVALID', details: { frame: 4, reason: 'TOO_LARGE' } } });
  });

  it('keeps a small baseline JPEG at its size', async () => {
    const frame = await processFrame(await solid(300, 200).jpeg().toBuffer());
    expect([frame.width, frame.height]).toEqual([300, 200]);
  });

  describe('refused before any decode', () => {
    let fixtures: Record<string, Buffer>;
    beforeAll(async () => {
      fixtures = {
        png: await solid(300, 200).png().toBuffer(),
        webp: await solid(300, 200).webp().toBuffer(),
        avif: await solid(300, 200).avif().toBuffer(),
        gif: await solid(30, 20).gif().toBuffer(),
        tiff: await solid(30, 20).tiff().toBuffer(),
        heic: Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic', 'ascii'), Buffer.alloc(4), Buffer.from('mif1heic', 'ascii'), Buffer.alloc(64)]),
        svg: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        text: Buffer.from('hello'),
        hugePng: hugeInterlacedPng(),
      };
    });

    it.each(['png', 'webp', 'avif', 'gif', 'tiff', 'heic', 'svg', 'text', 'hugePng'])('%s → IMAGE_FORMAT, no decode', async (name) => {
      expect(isJpeg(fixtures[name]!)).toBe(false);
      expect(await rejectionOf(fixtures[name]!)).toEqual({ code: 'IMAGE_FORMAT', reason: 'FORMAT', decodes: 0 });
    });

    it('a progressive JPEG → IMAGE_INVALID PROGRESSIVE, no decode', async () => {
      const progressive = await solid(800, 600).jpeg({ progressive: true }).toBuffer();
      expect((await sharp(progressive).metadata()).isProgressive).toBe(true);
      expect(await rejectionOf(progressive)).toEqual({ code: 'IMAGE_INVALID', reason: 'PROGRESSIVE', decodes: 0 });
    });

    it(`a baseline JPEG one row above ${EVIDENCE_PIXEL_LIMIT} pixels → IMAGE_INVALID PIXEL_LIMIT, no decode`, async () => {
      // A JPEG header claiming 5000 × 5001: only the SOF dimensions matter for the refusal.
      const atLimit = await solid(64, 64).jpeg().toBuffer();
      const sof = atLimit.indexOf(Buffer.from([0xff, 0xc0]));
      const over = Buffer.from(atLimit);
      over.writeUInt16BE(5001, sof + 5); over.writeUInt16BE(5000, sof + 7);
      expect(await rejectionOf(over)).toEqual({ code: 'IMAGE_INVALID', reason: 'PIXEL_LIMIT', decodes: 0 });
    });
  });

  it('refuses a truncated JPEG as IMAGE_INVALID', async () => {
    const jpeg = await solid(800, 600).jpeg().toBuffer();
    const result = await rejectionOf(jpeg.subarray(0, Math.floor(jpeg.length / 2)));
    expect(result).toMatchObject({ code: 'IMAGE_INVALID', reason: 'DECODE' });
  });

  it('decodes a baseline JPEG exactly at the limit (5000 × 5000) within a bounded memory growth, measured in a fresh process', async () => {
    const input = await sharp({ create: { width: 5000, height: 5000, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 30 } } } as never).jpeg({ quality: 90 }).toBuffer();
    expect(await sharp(input).metadata()).toMatchObject({ width: 5000, height: 5000, isProgressive: false });
    expect(5000 * 5000).toBe(EVIDENCE_PIXEL_LIMIT);
    const dir = mkdtempSync(join(tmpdir(), 'oc05-frame-'));
    try {
      const file = join(dir, 'at-limit.jpg');
      writeFileSync(file, input);
      // A fresh process: this worker's RSS already holds the fixture generation, which would hide the decode's own peak.
      const script = [
        `const { readFileSync } = require('node:fs');`,
        `const { processFrame } = require(${JSON.stringify(resolve(__dirname, 'evidence-frames.ts'))});`,
        `const input = readFileSync(${JSON.stringify(file)});`,
        `const base = process.memoryUsage().rss; let peak = base;`,
        `const t = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 2);`,
        `processFrame(input).then((f) => { clearInterval(t); peak = Math.max(peak, process.memoryUsage().rss);`,
        `  console.log(JSON.stringify({ growth: peak - base, width: f.width, height: f.height })); });`,
      ].join('\n');
      const tsx = resolve(__dirname, '../../node_modules/.bin/tsx');
      const out = execFileSync(tsx, ['-e', script], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' } });
      const result = JSON.parse(out.trim().split('\n').at(-1)!) as { growth: number; width: number; height: number };
      const growthMb = Math.round(result.growth / 1024 / 1024);
      console.info(`OC-05 at-limit decode: input ${(input.length / 1024 / 1024).toFixed(1)} MB, peak RSS growth ${growthMb} MB`);
      expect([result.width, result.height]).toEqual([1280, 1280]);
      expect(growthMb).toBeLessThan(160);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('OC-05 decoder mutex', () => {
  it('runs one decode at a time, in order', async () => {
    const mutex = new DecodeMutex();
    let active = 0;
    let maxActive = 0;
    const order: number[] = [];
    const job = (n: number) => mutex.run(async () => {
      active++; maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 5));
      order.push(n); active--;
      return n;
    });
    expect(await Promise.all([job(1), job(2), job(3)])).toEqual([1, 2, 3]);
    expect(maxActive).toBe(1);
    expect(order).toEqual([1, 2, 3]);
  });

  it('releases when the work throws (no deadlock)', async () => {
    const mutex = new DecodeMutex();
    await expect(mutex.run(async () => { throw new Error('decode failed'); })).rejects.toThrow('decode failed');
    await expect(mutex.run(async () => 'next')).resolves.toBe('next');
  });

  it('a waiter gives up after its bound with DecoderBusyError and leaves the queue; the holder is unaffected', async () => {
    const mutex = new DecodeMutex();
    let release!: () => void;
    const holder = mutex.run(() => new Promise<string>(resolve => { release = () => resolve('held'); }));
    await expect(mutex.run(async () => 'never', 20)).rejects.toBeInstanceOf(DecoderBusyError);
    expect(mutex.waiting).toBe(0);
    release();
    expect(await holder).toBe('held');
    await expect(mutex.run(async () => 'after')).resolves.toBe('after');
  });

  it('frames of concurrent requests go through the one process-wide decoder', async () => {
    const jpeg = await solid(400, 300).jpeg().toBuffer();
    const mutex = new DecodeMutex();
    const run = vi.spyOn(mutex, 'run');
    await Promise.all([processFrame(jpeg, mutex), processFrame(jpeg, mutex), processFrame(jpeg, mutex)]);
    expect(run).toHaveBeenCalledTimes(3);
  });
});
