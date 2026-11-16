import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { CropRefusedError } from './crop-reader.js';
import type { CropRow } from './db.js';
import { boxOfMeta, l2normalise, objectVectors, tightCrop } from './photo.js';
import { ImageDecodeError, type ImageEmbedder } from './vectors.js';

const jpeg = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: '#808080' } }).jpeg().toBuffer();
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
/** The crop every test below serves: the row's sha256 must match the bytes (the reference rejects a crop whose bytes differ). */
const CROP = await jpeg(64, 64);
const row = (ref: string, index: number, meta: unknown = null): CropRow => ({ object_ref: ref, kind: 'MATCH', index, storage_key: `k/${ref}/${index}`, sha256: sha(CROP), bytes: 1, width: 64, height: 64, azimuth_bin: 0, meta });
const scope = { userId: 'u', roomId: 'r' };
const emb = (embed: ImageEmbedder['embed']): ImageEmbedder => ({ model: 'siglip2-base', revision: 'r', embed });
const vec = (...xs: number[]) => Float32Array.from(xs);

describe('box of the crop metadata', () => {
  it('reads the production array form [x, y, w, h], the object forms and the objectRectInCrop fallback', () => {
    expect(boxOfMeta({ boxInCrop: [0.1, 0.2, 0.5, 0.6] })).toEqual({ x: 0.1, y: 0.2, w: 0.5, h: 0.6 });
    expect(boxOfMeta({ boxInCrop: { x: 0.1, y: 0.2, w: 0.5, h: 0.6 } })).toEqual({ x: 0.1, y: 0.2, w: 0.5, h: 0.6 });
    expect(boxOfMeta({ objectRectInCrop: { x: 0, y: 0, width: 0.5, height: 0.5 } })).toEqual({ x: 0, y: 0, w: 0.5, h: 0.5 });
    expect(boxOfMeta({ boxInCrop: [0.1, 0.2], objectRectInCrop: [0, 0, 1, 1] })).toBeNull(); // boxInCrop wins even when unusable
    for (const bad of [null, undefined, 3, {}, { boxInCrop: 'x' }, { boxInCrop: [NaN, 0, 1, 1] }]) expect(boxOfMeta(bad)).toBeNull();
  });
});

describe('tight crop', () => {
  it('cuts the box, and keeps the whole crop for a missing, tiny, negative or out-of-range box', async () => {
    const img = await jpeg(200, 100);
    expect((await sharp(await tightCrop(img, { boxInCrop: [0.25, 0.5, 0.5, 0.5] })).metadata())).toMatchObject({ width: 100, height: 50 });
    expect(await tightCrop(img, null)).toBe(img);
    expect(await tightCrop(img, { boxInCrop: [0, 0, 0.05, 0.05] })).toBe(img); // under 16 px
    expect((await sharp(await tightCrop(img, { boxInCrop: [-0.5, -0.5, 1.0, 1.0] })).metadata())).toMatchObject({ width: 100, height: 50 }); // clamped to the image
    expect(await tightCrop(img, { boxInCrop: [2, 2, 1, 1] })).toBe(img); // entirely outside
  });
  it('is refused for bytes that are not an image', async () => {
    await expect(tightCrop(Buffer.from('nope'), { boxInCrop: [0, 0, 1, 1] })).rejects.toThrow();
  });
});

describe('l2normalise', () => {
  it('normalises, and leaves a zero or non-finite vector alone', () => {
    expect(l2normalise(vec(3, 4))).toEqual(vec(0.6, 0.8));
    expect(l2normalise(vec(0, 0))).toEqual(vec(0, 0));
    expect(l2normalise(vec(NaN, 1)).some(Number.isNaN)).toBe(true);
  });
});

describe('objectVectors', () => {
  const run = async (crops: CropRow[], ids: string[], reader: (key: string) => Promise<Buffer>, embedder: ImageEmbedder, extra: Record<string, unknown> = {}) =>
    objectVectors(crops, ids, { reader: { read: reader }, embedder, scope, maxCropsPerObject: 8, yieldFn: async () => undefined, ...extra } as never);

  it('averages an object\'s crop vectors into one unit vector, in the order given, and ignores objects that are not asked for', async () => {
    const img = CROP;
    const calls: string[] = [];
    const res = await run([row('a', 0), row('a', 1), row('b', 0), row('ghost', 0)], ['b', 'a'], async (k) => { calls.push(k); return img; }, emb(async () => vec(1, 0)));
    expect(calls).toEqual(['k/b/0', 'k/a/0', 'k/a/1']); // b first (as ordered), the ghost never read
    expect(res.vecs.get('a')).toEqual(vec(1, 0));
    expect(res.stats).toMatchObject({ objectsWithCrops: 2, objectsWithVectors: 2, crops: 3, cropsEmbedded: 3, cropsFailed: 0 });
  });

  it('stops at the budget and says so, keeping what it has', async () => {
    const img = CROP;
    let t = 0;
    const res = await run([row('a', 0), row('b', 0), row('c', 0)], ['a', 'b', 'c'], async () => img, emb(async () => vec(1, 0)), { budgetMs: 10, now: () => (t += 6) });
    expect(res.stats.budgetHit).toBe(true);
    expect(res.vecs.size).toBeLessThan(3);
    expect(res.vecs.size).toBeGreaterThanOrEqual(1);
  });

  it('counts decode and refusal failures as that crop\'s own problem, never as infrastructure', async () => {
    const img = CROP;
    let n = 0;
    const box = { boxInCrop: [0, 0, 1, 1] };
    const res = await run([row('a', 0, box), row('a', 1, box), row('a', 2, box)], ['a'], async () => { if (n++ === 0) throw new CropRefusedError('key'); return n === 2 ? Buffer.from('not an image') : img; }, emb(async () => vec(1, 0)));
    expect(res.stats).toMatchObject({ crops: 3, cropsEmbedded: 1, cropsFailed: 2, infraFailures: 0 });
    const allBad = await run([row('a', 0)], ['a'], async () => { throw new ImageDecodeError('x'); }, emb(async () => vec(1, 0)));
    expect(allBad.vecs.size).toBe(0); // no throw: the run is PARTIAL with the SIZE result
  });

  it('refuses a crop whose bytes do not match the row\'s sha256 (swapped or corrupted object) without embedding it', async () => {
    const embed = vi.fn(async () => vec(1, 0));
    const res = await run([row('a', 0)], ['a'], async () => await jpeg(32, 32), emb(embed));
    expect(embed).not.toHaveBeenCalled();
    expect(res.stats).toMatchObject({ cropsEmbedded: 0, cropsFailed: 1, infraFailures: 0 });
  });

  it('throws only when every crop failed for infrastructure reasons', async () => {
    const img = CROP;
    await expect(run([row('a', 0)], ['a'], async () => { throw new Error('socket hang up'); }, emb(async () => vec(1, 0)))).rejects.toThrow();
    await expect(run([row('a', 0)], ['a'], async () => img, emb(async () => { throw new Error('ort session'); }))).rejects.toThrow();
    // a refusal next to a transport failure is not "all infrastructure": the run is PARTIAL with the SIZE result, not a retry
    const mixed = await run([row('a', 0), row('a', 1)], ['a'], async (k: string) => { if (k.endsWith('/0')) throw new CropRefusedError('x'); throw new Error('net'); }, emb(async () => vec(1, 0)));
    expect(mixed.stats).toMatchObject({ cropsEmbedded: 0, cropsFailed: 2, infraFailures: 1 });
  });

  it('ends a hung read or embedding by its own timeout instead of holding the job', async () => {
    const img = CROP;
    const hang = () => new Promise<Buffer>(() => undefined);
    const res = run([row('a', 0)], ['a'], hang, emb(async () => vec(1, 0)), { stepTimeoutMs: 20 });
    await expect(res).rejects.toThrow(); // the only crop failed for infrastructure reasons
    const hungEmbed = run([row('a', 0), row('a', 1)], ['a'], async () => img, emb((() => { let n = 0; return async () => (n++ === 0 ? new Promise<Float32Array>(() => undefined) : vec(1, 0)); })()), { stepTimeoutMs: 20 });
    expect((await hungEmbed).stats).toMatchObject({ cropsEmbedded: 1, cropsFailed: 1, infraFailures: 1 });
  });

  it('rejects a non-finite embedding as a failed crop and stops when the job is aborted', async () => {
    const img = CROP;
    const res = await run([row('a', 0), row('a', 1)], ['a'], async () => img, emb((() => { let n = 0; return async () => (n++ === 0 ? vec(NaN, 1) : vec(1, 0)); })()));
    expect(res.stats).toMatchObject({ cropsEmbedded: 1, cropsFailed: 1 });
    const ac = new AbortController();
    ac.abort();
    await expect(run([row('a', 0)], ['a'], async () => img, emb(async () => vec(1, 0)), { signal: ac.signal })).rejects.toThrow('aborted');
  });
});
void vi;
