import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { imageLine, type ImageRules, PhotoQueueFullError, prepareImage, PreparationTooLongError } from './image-step';

/** docs/tasks/pro/PRO-PRESENTATION-IMAGE-STEP.md. The product photos' own suite (`external-product.rules.spec.ts`) runs on the same code. */
const image = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#a08060' } });
const RULES: ImageRules = { formats: ['jpeg', 'png', 'webp'], maxPixels: 40_000_000, sides: [2400] };
const sizes = async (source: Buffer, rules = RULES) => {
  const out = await prepareImage(source, rules);
  if (typeof out === 'string') return out;
  return Promise.all(
    out.map(async (file) => {
      const meta = await sharp(file.data).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual(['webp', file.width, file.height]);
      return [file.width, file.height];
    }),
  );
};

describe('prepareImage', () => {
  it('gives one WebP for each side, in the asked order, with its size, from one decode', async () => {
    const source = await image(3200, 1600).jpeg().toBuffer();
    expect(await sizes(source)).toEqual([[2400, 1200]]);
    expect(await sizes(source, { ...RULES, sides: [480, 2400] })).toEqual([[480, 240], [2400, 1200]]);
    const proto = Object.getPrototypeOf(sharp(source)) as { rotate: () => unknown };
    const decode = vi.spyOn(proto, 'rotate');
    await prepareImage(source, { ...RULES, sides: [480, 2400] });
    expect(decode).toHaveBeenCalledTimes(1);
    decode.mockRestore();
  });
  it('never enlarges, turns a photo by its EXIF and drops the metadata', async () => {
    expect(await sizes(await image(300, 200).png().toBuffer(), { ...RULES, sides: [2400, 480] })).toEqual([[300, 200], [300, 200]]);
    const turned = await image(3200, 1600).withExif({ IFD0: { Artist: 'Test' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    expect(await sizes(turned, { ...RULES, sides: [2400, 480] })).toEqual([[1200, 2400], [240, 480]]);
    const out = await prepareImage(turned, { ...RULES, sides: [2400, 480] });
    for (const file of out as { data: Buffer }[]) expect((await sharp(file.data).metadata()).exif).toBeUndefined();
  });
  it('keeps the transparency and the colours in every side', async () => {
    const source = await sharp({ create: { width: 800, height: 400, channels: 4, background: { r: 200, g: 40, b: 40, alpha: 0.5 } } }).png().toBuffer();
    const out = (await prepareImage(source, { ...RULES, sides: [600, 200] })) as { data: Buffer }[];
    for (const file of out) {
      const { data, info } = await sharp(file.data).raw().toBuffer({ resolveWithObject: true });
      expect(info.channels).toBe(4);
      const [r, g, b, a] = data;
      expect([Math.abs(r! - 200) < 8, Math.abs(g! - 40) < 8, Math.abs(b! - 40) < 8, Math.abs(a! - 128) < 8]).toEqual([true, true, true, true]);
    }
  });
  it('reads the format from the content, and takes only the asked formats', async () => {
    const small = image(20, 20);
    for (const format of ['jpeg', 'png', 'webp'] as const) {
      const source = await small.clone().toFormat(format).toBuffer();
      expect(await sizes(source), format).toEqual([[20, 20]]);
      expect(await sizes(source, { ...RULES, formats: ['jpeg'] }), format).toEqual(format === 'jpeg' ? [[20, 20]] : 'INVALID_IMAGE');
    }
    for (const other of [await small.clone().gif().toBuffer(), await small.clone().tiff().toBuffer(), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.alloc(0)])
      expect(await prepareImage(other, RULES)).toBe('INVALID_IMAGE');
  });
  it('reads a file as well as a buffer', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'image-step-')), 'x');
    writeFileSync(path, await image(3200, 1600).jpeg().toBuffer());
    expect(((await prepareImage(path, RULES)) as { width: number }[])[0]!.width).toBe(2400);
    writeFileSync(path, 'no image');
    expect(await prepareImage(path, RULES)).toBe('INVALID_IMAGE');
    rmSync(join(path, '..'), { recursive: true });
    expect(await prepareImage(path, RULES)).toBe('INVALID_IMAGE');
  });
  it('refuses above the asked pixel limit, and a complex PNG above 10 megapixels', async () => {
    const source = await image(400, 300).png().toBuffer();
    expect(await sizes(source, { ...RULES, maxPixels: 120_000 })).toEqual([[400, 300]]);
    expect(await prepareImage(source, { ...RULES, maxPixels: 119_999 })).toBe('INVALID_IMAGE');
    expect(await prepareImage(await image(4000, 2600).png({ progressive: true }).toBuffer(), RULES)).toBe('PHOTO_TOO_COMPLEX');
  });
});

describe('imageLine', () => {
  const gate = () => {
    let open!: () => void;
    const wait = new Promise<void>((r) => { open = r; });
    return { wait, open };
  };
  const line = (patch: object = {}) => imageLine({ places: 8, perOwner: 2, waiting: 2, waitMs: 30_000, prepareMs: 60_000, ...patch });
  const full = (job: Promise<unknown>) => expect(job).rejects.toBeInstanceOf(PhotoQueueFullError);

  it('a request with many images keeps one place until its last one is done, also while the line fills up', async () => {
    const l = line({ places: 3 });
    const order: string[] = [];
    const step = (name: string) => async () => { order.push(name); };
    const last = gate();
    const reached = gate();
    const batch = l.batch('a', async (turn) => {
      for (let i = 1; i <= 11; i++) await turn(step(`a${i}`));
      reached.open();
      await turn(async () => { await last.wait; order.push('a12'); });
    });
    // Two photos take the other two places; the line is full while the request still has images to go.
    const photos = [l.run('b', step('b')), l.run('c', step('c'))];
    await full(l.run('d', step('d')));
    await reached.wait;
    await Promise.all(photos);
    const again = [l.run('b', step('b2')), l.run('c', step('c2'))];
    await full(l.run('d', step('d')));
    last.open();
    await Promise.all([batch, ...again]);
    expect(order.filter((n) => n.startsWith('a'))).toEqual(Array.from({ length: 12 }, (_, i) => `a${i + 1}`));
    await expect(l.run('d', async () => 'now')).resolves.toBe('now');
  });
  it('a photo gets its turn between two images of a request, and never two images run at once', async () => {
    const l = line();
    const order: string[] = [];
    let active = 0;
    const step = (name: string) => async () => {
      expect(++active).toBe(1);
      await new Promise((r) => setTimeout(r, 1));
      active--;
      order.push(name);
    };
    const many = (name: string) => l.batch(name, async (turn) => { for (let i = 1; i <= 3; i++) await turn(step(`${name}${i}`)); });
    await Promise.all([many('a'), many('b'), l.run('c', step('c'))]);
    expect(order).toEqual(['a1', 'c', 'a2', 'a3', 'b1', 'b2', 'b3']);
  });
  it('one user has two places, whatever takes them', async () => {
    const l = line();
    const g = gate();
    const mine = [l.batch('u', (turn) => turn(() => g.wait)), l.run('u', async () => undefined)];
    await full(l.run('u', async () => undefined));
    await full(l.batch('u', async () => undefined));
    g.open();
    await Promise.all(mine);
  });
  it('one request with many images at a time; two more wait and follow in their order, photos go in between, a fourth is refused at once', async () => {
    const l = line();
    const g = gate();
    const order: string[] = [];
    const many = (name: string, wait?: Promise<void>) =>
      l.batch(name, async (turn) => { for (let i = 1; i <= 2; i++) await turn(async () => { await wait; order.push(`${name}${i}`); }); });
    const three = [many('a', g.wait), many('b'), many('c')];
    const fourth = vi.fn();
    await full(l.batch('d', fourth));
    expect(fourth).not.toHaveBeenCalled();
    const photo = l.run('d', async () => { order.push('photo'); });
    g.open();
    await Promise.all([...three, photo]);
    expect(order).toEqual(['a1', 'photo', 'a2', 'b1', 'b2', 'c1', 'c2']);
    await expect(l.batch('d', async () => 'later')).resolves.toBe('later');
  });
  it('a request that waited too long is refused before its first image and gives its place back; the next one still follows', async () => {
    vi.useFakeTimers();
    try {
      const l = line({ places: 3, waitMs: 1000 });
      const g = gate();
      const first = l.batch('a', (turn) => turn(() => g.wait));
      const late = vi.fn();
      const refused = full(l.batch('b', late));
      await vi.advanceTimersByTimeAsync(600);
      const next = l.batch('c', async () => 'c');
      await vi.advanceTimersByTimeAsync(400);
      await refused;
      expect(late).not.toHaveBeenCalled();
      const photo = l.run('b', async () => 'photo'); // the third place is free again
      g.open();
      await first;
      await expect(photo).resolves.toBe('photo');
      await expect(next).resolves.toBe('c');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it('the turn goes to another account before a second request of the same one', async () => {
    const l = line();
    const g = gate();
    const order: string[] = [];
    const many = (owner: string, name: string, wait?: Promise<void>) => l.batch(owner, (turn) => turn(async () => { await wait; order.push(name); }));
    const all = [many('a', 'a1', g.wait), many('a', 'a2'), many('b', 'b')];
    g.open();
    await Promise.all(all);
    expect(order).toEqual(['a1', 'b', 'a2']);
  });
  it('one account has one waiting place; its next request is refused and leaves the other place free', async () => {
    const l = line({ perOwner: 3 });
    const g = gate();
    const all = [l.batch('x', (turn) => turn(() => g.wait)), l.batch('a', async () => 'a')];
    await full(l.batch('a', async () => undefined));
    all.push(l.batch('b', async () => 'b'));
    g.open();
    await expect(Promise.all(all)).resolves.toEqual([undefined, 'a', 'b']);
  });
  it('a request whose images take too long ends before its next image and passes the turn on', async () => {
    vi.useFakeTimers();
    try {
      const l = line();
      const done: number[] = [];
      const slow = l.batch('a', async (turn) => {
        for (let i = 1; i <= 12; i++) await turn(async () => { await new Promise((r) => setTimeout(r, 9000)); done.push(i); });
      });
      const ended = expect(slow).rejects.toBeInstanceOf(PreparationTooLongError);
      await vi.advanceTimersByTimeAsync(50_000);
      const next = l.batch('b', (turn) => turn(async () => 'b'));
      await vi.advanceTimersByTimeAsync(13_000);
      await ended;
      expect(done).toEqual([1, 2, 3, 4, 5, 6, 7]); // the seventh began before the minute was over
      await expect(next).resolves.toBe('b');
      await expect(l.batch('a', async () => 'again')).resolves.toBe('again');
    } finally {
      vi.useRealTimers();
    }
  });
  it('a client that left: out of the waiting line at once, no further image, and the turn goes on', async () => {
    const l = line();
    const g = gate();
    const [first, second] = [new AbortController(), new AbortController()];
    const seen: string[] = [];
    const a = l.batch('a', async (turn) => { await turn(async () => { seen.push('a1'); await g.wait; }); await turn(async () => { seen.push('a2'); }); }, first.signal);
    const b = l.batch('b', async () => { seen.push('b'); }, second.signal);
    const c = l.batch('c', async () => 'c');
    const gone = [expect(a).rejects.toThrow('left a'), expect(b).rejects.toThrow('left b')];
    second.abort(new Error('left b'));
    await gone[1];
    const d = l.batch('d', async () => 'd'); // b's waiting place is free
    first.abort(new Error('left a'));
    g.open();
    await gone[0];
    await expect(Promise.all([c, d])).resolves.toEqual(['c', 'd']);
    expect(seen).toEqual(['a1']);
    const before = new AbortController();
    before.abort(new Error('left before'));
    await expect(l.batch('e', async () => 'e', before.signal)).rejects.toThrow('left before');
    await expect(l.batch('e', async () => 'e')).resolves.toBe('e');
  });
  it.each([1500, 2500, 4500])('an account that keeps two publishes going does not hold back another one (%i ms an image)', async (ms) => {
    vi.useFakeTimers();
    try {
      const l = line();
      const publish = (owner: string) =>
        l.batch(owner, async (turn) => { for (let i = 0; i < 12; i++) await turn(() => new Promise((r) => setTimeout(r, ms))); });
      let on = true;
      const keepGoing = async () => { while (on) { await publish('a').catch(() => undefined); await new Promise((r) => setTimeout(r, 1000)); } };
      const loops = [keepGoing(), keepGoing()];
      await vi.advanceTimersByTimeAsync(5000);
      // The other account asks, and asks again a second after a refusal, as a person would.
      let refusals = 0;
      let served = 0;
      const start = Date.now();
      const other = (async () => {
        for (;;) {
          try { await publish('b'); served = Date.now() - start; return; } catch { refusals++; await new Promise((r) => setTimeout(r, 1000)); }
        }
      })();
      await vi.advanceTimersByTimeAsync(180_000);
      on = false;
      expect(served).toBeGreaterThan(0);
      // It waits for one publish of the other account at most, and then prepares its own.
      expect(served).toBeLessThanOrEqual(2 * 12 * ms + 2000);
      expect(refusals).toBeLessThanOrEqual(ms > 2500 ? 1 : 0);
      await vi.advanceTimersByTimeAsync(300_000);
      await Promise.all([other, ...loops]);
    } finally {
      vi.useRealTimers();
    }
  });
  it('gives the places back after a success, a refusal and an error, and goes on after an image that fails', async () => {
    const l = line({ places: 1, perOwner: 1, waiting: 0 });
    await expect(l.batch('a', (turn) => turn(async () => 'INVALID_IMAGE'))).resolves.toBe('INVALID_IMAGE');
    await expect(l.batch('a', (turn) => turn(async () => { throw new Error('bad'); }))).rejects.toThrow('bad');
    await expect(l.batch('a', async () => { throw new Error('before'); })).rejects.toThrow('before');
    await expect(l.batch('a', (turn) => turn(async () => 'ok'))).resolves.toBe('ok');
    await expect(l.run('a', async () => 'ok')).resolves.toBe('ok');
  });
});
