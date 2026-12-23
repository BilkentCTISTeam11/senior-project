import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { parseLink, preparePhoto } from './external-product.rules';

describe('parseLink (PRO-V1-8 D5)', () => {
  it('keeps an http(s) address and its site name', () => {
    expect(parseLink('https://www.Example.com.tr/koltuk?a=1#x')).toEqual({ link: 'https://www.example.com.tr/koltuk?a=1#x', host: 'example.com.tr' });
    expect(parseLink(' http://magaza.example:8080/p ')).toEqual({ link: 'http://magaza.example:8080/p', host: 'magaza.example' });
  });
  it.each([
    'javascript:alert(1)',
    'data:text/html,x',
    'ftp://example.com/x',
    'example.com/x',
    '//example.com/x',
    'https://user:pass@example.com/',
    'https://user@example.com/',
    'http://localhost/x',
    'https://',
    `https://example.com/${'a'.repeat(2000)}`,
    `https://example.com/${'ş'.repeat(400)}`, // longer than the limit once it is percent-encoded
  ])('refuses %s', (value) => expect(parseLink(value)).toBeNull());
});

describe('preparePhoto (PRO-V1-8 section 4)', () => {
  const image = (width = 1600, height = 800) => sharp({ create: { width, height, channels: 3, background: '#a08060' } });

  it.each(['jpeg', 'png', 'webp'] as const)('turns a %s into a WebP of at most 1200 px', async (format) => {
    const out = await preparePhoto(await image().toFormat(format).toBuffer());
    const meta = await sharp(out!).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 1200, 600]);
  });

  it('drops EXIF and applies its rotation', async () => {
    const source = await image(400, 200).withExif({ IFD0: { Artist: 'Ayşe Yılmaz' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    expect((await sharp(source).metadata()).exif).toBeDefined();
    const meta = await sharp((await preparePhoto(source))!).metadata();
    expect(meta.exif).toBeUndefined();
    expect([meta.width, meta.height]).toEqual([200, 400]);
  });

  it('refuses by content: SVG, GIF, TIFF, AVIF, text and an empty file', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
    const others = [svg, await image(20, 20).gif().toBuffer(), await image(20, 20).tiff().toBuffer(), await image(20, 20).avif().toBuffer(), Buffer.from('not an image'), Buffer.alloc(0)];
    for (const buffer of others) expect(await preparePhoto(buffer)).toBeNull();
  });

  it('refuses a pixel bomb (a small file that decodes to too many pixels)', async () => {
    const bomb = await sharp({ create: { width: 12_000, height: 12_000, channels: 3, background: '#fff' }, limitInputPixels: false }).png({ compressionLevel: 9 }).toBuffer();
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(await preparePhoto(bomb)).toBeNull();
  });

  it('refuses a truncated photo', async () => {
    const whole = await image(800, 800).png({ compressionLevel: 0 }).toBuffer();
    expect(await preparePhoto(whole.subarray(0, whole.length / 2))).toBeNull();
  });
});
