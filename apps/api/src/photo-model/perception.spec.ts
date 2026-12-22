import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { classifierBoxesOf, cropsWorthSending, httpPerceptionClient, maskUsable, perceptionOf, type PerceptionPhoto } from './perception';
import { shareOnMask } from './photo-mask';
import { hasScoreKey } from './run-state';

const servers: Server[] = [];
afterEach(() => { for (const server of servers.splice(0)) { server.closeAllConnections(); server.close(); } });
async function serve(handler: (req: IncomingMessage, body: Record<string, unknown>, res: ServerResponse) => void): Promise<string> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk)).on('end', () => handler(req, chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown> : {}, res));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const halfMask = async (width: number, height: number) => (await sharp({ create: { width, height, channels: 3, background: '#000' } })
  .composite([{ input: { create: { width: width / 2, height, channels: 3, background: '#fff' } }, left: 0, top: 0 }]).toColourspace('b-w').png({ palette: false }).toBuffer()).toString('base64');
const answer = async (over: Record<string, unknown> = {}) => ({
  width: 64, height: 48, mask_png_b64: await halfMask(64, 48), crop_box: [0, 0, 34, 48], outline: [], quality: { confidence: 0.98, pieces: 1, stability: 0.99, box_iou: 0.97, area_share: 0.5 },
  flags: { cut: true, cut_sides: ['left'], ambiguous: false, ambiguous_why: [], occluded: null }, ...over,
});
const photo = (index = 0) => ({ photo: index, image: new Uint8Array([1, 2, 3]), box: [1, 2, 30, 40] as [number, number, number, number], size: { width: 64, height: 48 } });
const client = (url: string, timeoutMs?: number, signal = new AbortController().signal) => httpPerceptionClient({ url, key: 'k'.repeat(24), signal, ...(timeoutMs ? { timeoutMs } : {}) });

describe('OC-30 step 6: the product-mask client', () => {
  it('sends the photo, the box and the key; reads the mask and the numbers', async () => {
    const seen: unknown[] = [];
    const url = await serve(async (req, body, res) => { seen.push([req.url, req.headers.authorization, body.box, body.image_b64, typeof body.timeout_ms]); json(res, 200, await answer()); });
    const { results, failed } = await client(url).masks([photo(3)]);
    expect(failed).toBeNull();
    expect(seen).toEqual([['/v1/mask', `Key ${'k'.repeat(24)}`, [1, 2, 30, 40], 'AQID', 'number']]);
    expect(results[0]!.numbers).toEqual({ crop: [0, 0, 34, 48], cut: true, ambiguous: false, confidence: 0.98, pieces: 1, stability: 0.99, boxIou: 0.97 });
    expect(shareOnMask(results[0]!.mask, { x0: 0, y0: 0, x1: 32, y1: 48 })).toBe(1);
    expect(shareOnMask(results[0]!.mask, { x0: 16, y0: 0, x1: 48, y1: 48 })).toBe(0.5);
    expect(shareOnMask(results[0]!.mask, { x0: 40, y0: 0, x1: 65, y1: 48 })).toBeNull();
  });

  it('nobody there, busy, or an answer that is not a mask of the photo: no throw, a closed code; what came is kept', async () => {
    expect(await client('http://127.0.0.1:9').ready()).toBe(false);
    expect(await client('http://127.0.0.1:9').masks([photo()])).toEqual({ results: [], failed: 'UNAVAILABLE' });
    let n = 0;
    const url = await serve(async (_req, _body, res) => { n += 1; if (n === 1) json(res, 200, await answer()); else json(res, 503, { error_type: 'busy' }); });
    const partial = await client(url).masks([photo(0), photo(1), photo(2)]);
    expect([partial.results.map((entry) => entry.mask.photo), partial.failed, n]).toEqual([[0], 'UNAVAILABLE', 2]);
    for (const over of [{ width: 48, height: 64 }, { mask_png_b64: 'AAAA' }, { crop_box: [0, 0, 900, 48] }, { flags: {} }, { mask_png_b64: await halfMask(32, 48) }]) {
      const odd = await serve(async (_req, _body, res) => json(res, 200, await answer(over)));
      expect(await client(odd).masks([photo()])).toEqual({ results: [], failed: null });
    }
    // A photo the service finds nothing in is left out; the others are asked.
    let k = 0;
    const empty = await serve(async (_req, _body, res) => { k += 1; if (k === 1) json(res, 422, { error_type: 'empty_mask' }); else json(res, 200, await answer()); });
    expect((await client(empty).masks([photo(0), photo(1)])).results.map((entry) => entry.mask.photo)).toEqual([1]);
  });

  it('a slow service costs the time limit once, for all photos; a shutdown ends it at once', async () => {
    const url = await serve(() => undefined);
    const started = Date.now();
    expect(await client(url, 150).masks([photo(0), photo(1), photo(2)])).toEqual({ results: [], failed: 'SLOW' });
    expect(Date.now() - started).toBeLessThan(3_000);
    const stop = new AbortController();
    const waiting = client(url, 60_000, stop.signal).masks([photo()]);
    stop.abort();
    expect(await waiting).toEqual({ results: [], failed: 'UNAVAILABLE' });
  });

  it('ready only when the service says it can load its model; a redirect is not followed', async () => {
    expect(await client(await serve((_req, _body, res) => json(res, 200, { ok: true }))).ready()).toBe(true);
    expect(await client(await serve((_req, _body, res) => json(res, 200, { ok: false }))).ready()).toBe(false);
    const other = await serve((_req, _body, res) => json(res, 200, { ok: true }));
    expect(await client(await serve((_req, _body, res) => { res.writeHead(302, { Location: `${other}/health` }); res.end(); })).ready()).toBe(false);
  });
});

describe('OC-30 step 6: boxes, crops and what is stored', () => {
  const stored = [{ width: 1080, height: 1920 }, { width: 2000, height: 1000 }];
  const shown = new Map([[0, { width: 432, height: 768 }], [1, { width: 768, height: 384 }]]);

  it('the classifier\'s boxes are scaled to stored pixels, clamped, and a bad entry is left out', () => {
    expect(classifierBoxesOf([
      { photo: 0, box: [100, 200, 300, 9000], single: true }, { photo: 0, box: [1, 1, 400, 400], single: true }, { photo: 1, box: [10, 10, 100, 100], single: false },
      { photo: 7, box: [1, 1, 99, 99], single: true }, { photo: 1, box: [1, 2, 3], single: true }, null, { photo: 1, box: [50, 50, 40, 90] }, { photo: 0.5, box: [1, 1, 99, 99] },
    ], shown, stored)).toEqual([{ photo: 0, box: [250, 500, 750, 1920], single: true }, { photo: 1, box: [26, 26, 260, 260], single: false }]);
    for (const value of [undefined, null, 'x', {}]) expect(classifierBoxesOf(value, shown, stored)).toEqual([]);
  });

  const entry = (over: Partial<PerceptionPhoto> = {}, mask: Partial<NonNullable<PerceptionPhoto['mask']>> = {}): PerceptionPhoto =>
    ({ photo: 0, box: [0, 0, 500, 500], single: true, mask: { crop: [100, 100, 500, 600], cut: false, ambiguous: false, confidence: 0.98, pieces: 1, stability: 0.99, boxIou: 0.98, ...mask }, ...over });

  it('a mask is used only when it is clear and the classifier saw one product; a cut one still is', () => {
    expect(maskUsable(entry())).toBe(true);
    expect(maskUsable(entry({}, { cut: true }))).toBe(true);
    expect(maskUsable(entry({}, { ambiguous: true }))).toBe(false);
    expect(maskUsable(entry({ single: false }))).toBe(false);
    expect(maskUsable({ photo: 0, box: [0, 0, 9, 9], single: true })).toBe(false);
  });

  it('at most three crops, no close-up, and none that shows the product hardly larger than the overview', () => {
    const sizes = Array.from({ length: 6 }, () => ({ width: 1080, height: 1920 }));
    const photos = [0, 1, 2, 3, 4, 5].map((n) => entry({ photo: n }, n === 1 ? { crop: [0, 0, 1080, 1900] } : {}));
    expect(cropsWorthSending(photos, sizes, [0], () => 0.5, (box) => 700 / Math.max(box.x1 - box.x0, box.y1 - box.y0))).toEqual([2, 3, 4]);
  });

  it('what is stored reads back closed, holds no key the store refuses, and a broken one is off', () => {
    const work = { state: 'on' as const, code: null, photos: [entry(), { photo: 1, box: [1, 1, 50, 50] as [number, number, number, number], single: false }], crops: [0], told: ['oak'] };
    expect(perceptionOf(JSON.parse(JSON.stringify(work)))).toEqual(work);
    expect(hasScoreKey(work)).toBe(false);
    expect(perceptionOf(undefined)).toBeNull();
    for (const broken of [{}, 'x', { state: 'on' }, { ...work, state: 'yes' }]) expect(perceptionOf(broken)).toMatchObject({ state: 'off' });
    expect(perceptionOf({ ...work, photos: [{ ...entry(), mask: { crop: [0, 0, 9, 9] } }], code: '<x>', extra: 1 })).toEqual({ state: 'on', code: null, photos: [{ photo: 0, box: [0, 0, 500, 500], single: true }], crops: [0], told: ['oak'] });
  });
});
