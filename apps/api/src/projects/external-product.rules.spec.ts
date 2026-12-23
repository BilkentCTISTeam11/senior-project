import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { cleanText, parseLink, PhotoQueueFullError, preparePhoto, serialQueue } from './external-product.rules';

describe('parseLink (PRO-V1-8 D5)', () => {
  it('keeps an http(s) address and its site name', () => {
    expect(parseLink('https://www.Example.com.tr/koltuk?a=1#x')).toEqual({ link: 'https://www.example.com.tr/koltuk?a=1#x', host: 'example.com.tr' });
    expect(parseLink(' http://magaza.example:8080/p ')).toEqual({ link: 'http://magaza.example:8080/p', host: 'magaza.example' });
    expect(parseLink('https://example.com./x')).toEqual({ link: 'https://example.com./x', host: 'example.com' });
    expect(parseLink('https://www.com/')).toMatchObject({ host: 'www.com' });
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
    'https://www./x',
    'https://./x',
    'https://a..b.example/x',
    `https://${'a.'.repeat(140)}example/`, // longer than a host name can be
    `https://example.com/${'a'.repeat(2000)}`,
    `https://example.com/${'ş'.repeat(400)}`, // longer than the limit once it is percent-encoded
  ])('refuses %s', (value) => expect(parseLink(value)).toBeNull());
});

describe('preparePhoto (PRO-V1-8 section 4)', () => {
  /** The stored photo; fails the test when the photo is refused. */
  const taken = async (source: Buffer): Promise<Buffer> => {
    const result = await preparePhoto(source);
    if (typeof result === 'string') throw new Error(`refused: ${result}`);
    return result;
  };
  const image = (width = 1600, height = 800) => sharp({ create: { width, height, channels: 3, background: '#a08060' } });

  it.each(['jpeg', 'png', 'webp'] as const)('turns a %s into a WebP of at most 1200 px', async (format) => {
    const out = await taken(await image().toFormat(format).toBuffer());
    const meta = await sharp(out).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 1200, 600]);
  });

  it('drops EXIF and applies its rotation', async () => {
    const source = await image(400, 200).withExif({ IFD0: { Artist: 'Ayşe Yılmaz' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    expect((await sharp(source).metadata()).exif).toBeDefined();
    const meta = await sharp(await taken(source)).metadata();
    expect(meta.exif).toBeUndefined();
    expect([meta.width, meta.height]).toEqual([200, 400]);
  });

  it('refuses by content: SVG, GIF, TIFF, AVIF, text and an empty file', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
    const others = [svg, await image(20, 20).gif().toBuffer(), await image(20, 20).tiff().toBuffer(), await image(20, 20).avif().toBuffer(), Buffer.from('not an image'), Buffer.alloc(0)];
    for (const buffer of others) expect(await preparePhoto(buffer)).toBe('INVALID_IMAGE');
  });

  it('leaves no decoded photo behind in the libvips cache, and keeps the cache settings of the process', async () => {
    const limits = () => { const c = sharp.cache(); return [c.memory.max, c.files.max, c.items.max]; };
    const before = limits();
    const jpeg = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#a08060' } }).jpeg({ progressive: true }).toBuffer();
    await taken(jpeg);
    expect(sharp.cache().items.current).toBe(0);
    expect(limits()).toEqual(before);
  });

  it('refuses a photo above 40 megapixels, however small the file', async () => {
    const bomb = await sharp({ create: { width: 7000, height: 6000, channels: 3, background: '#fff' }, limitInputPixels: false }).png({ compressionLevel: 9 }).toBuffer();
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(await preparePhoto(bomb)).toBe('INVALID_IMAGE');
  });

  it('refuses a 16-bit or interlaced PNG above 10 megapixels before it is decoded, and takes smaller ones and ordinary large photos', async () => {
    const big = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#a08060' } });
    const forms = { 'interlaced': { progressive: true }, '16-bit': {}, 'interlaced 16-bit': { progressive: true } };
    for (const [name, options] of Object.entries(forms)) {
      const png = (w: number, h: number) => (name.includes('16') ? big(w, h).toColourspace('rgb16') : big(w, h)).png(options).toBuffer();
      const large = await png(4000, 2600);
      const resize = vi.spyOn(Object.getPrototypeOf(sharp(large)) as { resize: () => unknown }, 'resize');
      expect(await preparePhoto(large), name).toBe('PHOTO_TOO_COMPLEX');
      expect(resize).not.toHaveBeenCalled();
      resize.mockRestore();
      expect((await sharp(await taken(await png(1500, 1000))).metadata()).width, name).toBe(1200);
    }
    for (const file of [big(5000, 4000).png(), big(5000, 4000).jpeg({ progressive: true })]) await taken(await file.toBuffer());
  }, 30_000);

  it('gives a photo a limited processing time', async () => {
    const source = await image(50, 50).png().toBuffer();
    const timeout = vi.spyOn(Object.getPrototypeOf(sharp(source)) as { timeout: (o: { seconds: number }) => unknown }, 'timeout');
    await taken(source);
    expect(timeout).toHaveBeenCalledWith({ seconds: 10 });
    timeout.mockRestore();
  });

  it('refuses a truncated photo', async () => {
    const whole = await image(800, 800).png({ compressionLevel: 0 }).toBuffer();
    expect(await preparePhoto(whole.subarray(0, whole.length / 2))).toBe('INVALID_IMAGE');
  });
});

describe('cleanText (names pasted from web shops)', () => {
  it('drops invisible format characters and collapses spaces, and keeps other control characters for the refusal', () => {
    expect(cleanText('  Kadi\u00ADfe\u200B  kol\u200Dtuk\uFEFF ')).toBe('Kadife koltuk');
    expect(cleanText('a\u0000b')).toBe('a\u0000b');
    expect(cleanText(5)).toBe(5);
  });
});

describe('serialQueue (one photo in memory at a time)', () => {
  const gate = () => {
    let open!: () => void;
    const wait = new Promise<void>((r) => { open = r; });
    return { wait, open };
  };

  it('runs one job at a time, in order, and goes on after a job that fails', async () => {
    const run = serialQueue(10, 10);
    let active = 0;
    let most = 0;
    const order: number[] = [];
    const job = (n: number) => run('u', async () => {
      most = Math.max(most, ++active);
      await new Promise((r) => setTimeout(r, 1));
      active -= 1;
      order.push(n);
      if (n === 1) throw new Error('bad photo');
      return n;
    });
    const results = await Promise.allSettled([0, 1, 2, 3].map(job));
    expect(most).toBe(1);
    expect(order).toEqual([0, 1, 2, 3]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
  });

  it('refuses a job when the line is full, and takes jobs again once there is room', async () => {
    const run = serialQueue(2, 2);
    const { wait, open } = gate();
    const first = run('u', () => wait);
    const second = run('v', async () => 'second');
    await expect(run('w', async () => 'third')).rejects.toBeInstanceOf(PhotoQueueFullError);
    open();
    await Promise.all([first, second]);
    await expect(run('w', async () => 'later')).resolves.toBe('later');
  });

  it('gives one person at most their share of the line, so others still get in', async () => {
    const run = serialQueue(8, 2);
    const { wait, open } = gate();
    const mine = [run('u', () => wait), run('u', () => wait)];
    await expect(run('u', () => wait)).rejects.toBeInstanceOf(PhotoQueueFullError);
    const other = run('v', async () => 'other');
    open();
    await Promise.all(mine);
    await expect(other).resolves.toBe('other');
    await expect(run('u', async () => 'again')).resolves.toBe('again');
  });
});
