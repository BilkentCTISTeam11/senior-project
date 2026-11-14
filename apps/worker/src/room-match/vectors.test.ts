import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import type { MatchDb } from './db.js';
import { backfill, dominantLab, EMBEDDERS, fetchPublicImage, IMAGE_MAX_BYTES, type ImageEmbedder, insertVector, isPublicAssetUrl, rgbToLab, SIGLIP2_BASE_MODEL, VECTOR_DIM } from './vectors.js';

const vec = (n = VECTOR_DIM) => Array.from({ length: n }, (_, i) => i / n);
const PUBLIC = 'https://assets.renoda.app/renoda-assets';

describe('rgbToLab', () => {
  it('matches the reference CIE Lab values (D65)', () => {
    const near = (got: number[], want: number[]) => got.forEach((g, i) => expect(g).toBeCloseTo(want[i]!, 1));
    near(rgbToLab(255, 255, 255), [100, 0, 0]);
    near(rgbToLab(0, 0, 0), [0, 0, 0]);
    near(rgbToLab(255, 0, 0), [53.24, 80.09, 67.2]);
    near(rgbToLab(0, 128, 0), [46.23, -51.7, 49.9]);
  });
  it('refuses a format that is not jpeg, png or webp before decoding it', async () => {
    const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).gif().toBuffer();
    await expect(dominantLab(gif)).rejects.toThrow(/format/);
    await expect(dominantLab(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>'))).rejects.toThrow();
  });
  it('dominantLab reads a flat image', async () => {
    const red = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#ff0000' } }).png().toBuffer();
    const [L, a] = await dominantLab(red);
    expect(L).toBeGreaterThan(40); expect(L).toBeLessThan(60); expect(a).toBeGreaterThan(60);
  });
  it('dominantLab returns the object, not its white backdrop (a brown object on white, a brown object on transparency)', async () => {
    const square = await sharp({ create: { width: 80, height: 80, channels: 3, background: '#643c1e' } }).png().toBuffer();
    const onWhite = await sharp({ create: { width: 160, height: 160, channels: 3, background: '#ffffff' } }).composite([{ input: square, left: 40, top: 40 }]).png().toBuffer();
    const [L1, a1] = await dominantLab(onWhite);
    expect(L1).toBeLessThan(40); // the object (L about 30), never the backdrop (L about 100)
    expect(a1).toBeGreaterThan(3);
    const onClear = await sharp({ create: { width: 160, height: 160, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } } }).composite([{ input: square, left: 40, top: 40 }]).png().toBuffer();
    expect((await dominantLab(onClear))[0]).toBeLessThan(40);
    // an object that fills the frame (no uniform border): the whole image is used
    expect((await dominantLab(square))[0]).toBeLessThan(40);
  });
  it('dominantLab is deterministic', async () => {
    const img = await sharp({ create: { width: 90, height: 90, channels: 3, background: '#cccccc' } }).composite([{ input: await sharp({ create: { width: 40, height: 40, channels: 3, background: '#2040a0' } }).png().toBuffer(), left: 10, top: 10 }]).png().toBuffer();
    expect(await dominantLab(img)).toEqual(await dominantLab(img));
  });
});

describe('insertVector', () => {
  const db = (rowCount = 1) => ({ query: vi.fn(async () => ({ rows: [], rowCount })) }) as unknown as MatchDb & { query: ReturnType<typeof vi.fn> };
  it('writes a 768-d vector literal with parameterised SQL and keeps an existing row', async () => {
    const d = db();
    expect(await insertVector(d, { imageId: 'img', model: SIGLIP2_BASE_MODEL, revision: 'abc1234', vec: vec(), lab: [50, 1, 2] })).toBe(true);
    const [sql, values] = d.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('ON CONFLICT (image_id, model, revision) DO NOTHING');
    expect(sql).not.toContain('img');
    expect(values.slice(0, 3)).toEqual(['img', 'siglip2-base', 'abc1234']);
    expect(String(values[3])).toMatch(/^\[[0-9.,e-]+\]$/);
    expect(String(values[3]).split(',')).toHaveLength(768);
    expect(values[4]).toBe('{50,1,2}');
    expect(await insertVector(db(0), { imageId: 'img', model: 'm', revision: 'r', vec: vec() })).toBe(false);
  });
  it('refuses a wrong length, a non-finite component and a malformed Lab before any query', async () => {
    const d = db();
    await expect(insertVector(d, { imageId: 'i', model: 'm', revision: 'r', vec: vec(512) })).rejects.toThrow(/768/);
    await expect(insertVector(d, { imageId: 'i', model: 'm', revision: 'r', vec: [...vec(767), Number.NaN] })).rejects.toThrow(/finite/);
    await expect(insertVector(d, { imageId: 'i', model: 'm', revision: 'r', vec: vec(), lab: [1, 2] })).rejects.toThrow(/Lab/i);
    expect(d.query).not.toHaveBeenCalled();
  });
});

describe('catalogue image fetch (same-origin only)', () => {
  it('accepts only the origin of the public asset URL', () => {
    expect(isPublicAssetUrl(`${PUBLIC}/p/1.jpg`, PUBLIC)).toBe(true);
    for (const bad of ['https://evil.example/p/1.jpg', 'http://assets.renoda.app/p/1.jpg', 'https://assets.renoda.app.evil.example/p.jpg', 'https://user:pw@assets.renoda.app/p.jpg', 'file:///etc/passwd', 'not a url', 'ftp://assets.renoda.app/x']) {
      expect(isPublicAssetUrl(bad, PUBLIC)).toBe(false);
    }
  });
  const response = (body: Uint8Array, over: Record<string, unknown> = {}) => ({ ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength), ...over });
  it('never follows redirects, checks status and size, and refuses another host without a request', async () => {
    const ok = vi.fn(async () => response(new Uint8Array([1, 2, 3])));
    expect([...(await fetchPublicImage(`${PUBLIC}/a.jpg`, PUBLIC, ok as never))]).toEqual([1, 2, 3]);
    expect(ok.mock.calls[0]![1]).toMatchObject({ redirect: 'error' });
    await expect(fetchPublicImage(`${PUBLIC}/a.jpg`, PUBLIC, (async () => response(new Uint8Array(1), { ok: false, status: 404 })) as never)).rejects.toThrow(/404/);
    await expect(fetchPublicImage(`${PUBLIC}/a.jpg`, PUBLIC, (async () => response(new Uint8Array(1), { headers: { get: () => String(IMAGE_MAX_BYTES + 1) } })) as never)).rejects.toThrow(/too large/);
    await expect(fetchPublicImage(`${PUBLIC}/a.jpg`, PUBLIC, (async () => response(new Uint8Array(IMAGE_MAX_BYTES + 1))) as never)).rejects.toThrow(/too large/);
    const never = vi.fn();
    await expect(fetchPublicImage('https://evil.example/a.jpg', PUBLIC, never as never)).rejects.toThrow(/origin/);
    expect(never).not.toHaveBeenCalled();
  });
});

describe('backfill', () => {
  const embedder = (over: Partial<ImageEmbedder> = {}): ImageEmbedder => ({ model: SIGLIP2_BASE_MODEL, revision: 'abc1234', embed: async () => Float32Array.from(vec()), ...over });
  const png = () => sharp({ create: { width: 8, height: 8, channels: 3, background: '#808080' } }).png().toBuffer();
  const dbWith = (images: { id: string; url: string; product_id: string }[]) => {
    const inserts: unknown[][] = [];
    const db = { query: vi.fn(async (sql: string, values: unknown[] = []) => {
      if (sql.includes('FROM product_images')) return { rows: images, rowCount: images.length };
      inserts.push(values);
      return { rows: [], rowCount: 1 };
    }) } as unknown as MatchDb;
    return { db, inserts };
  };
  it('embeds every pending image, counts failures without stopping, and writes the model and revision of the embedder', async () => {
    const { db, inserts } = dbWith([{ id: 'a', url: `${PUBLIC}/a.jpg`, product_id: 'p' }, { id: 'b', url: `${PUBLIC}/b.jpg`, product_id: 'p' }, { id: 'c', url: `${PUBLIC}/c.jpg`, product_id: 'p' }]);
    const bytes = await png();
    const result = await backfill(db, embedder(), { limit: 10, assetPublicUrl: PUBLIC, fetchImage: async (url) => { if (url.endsWith('b.jpg')) throw new Error('404'); return bytes; } });
    expect(result).toEqual({ written: 2, failed: 1, skipped: 0 });
    expect(inserts.map((v) => v.slice(0, 3))).toEqual([['a', 'siglip2-base', 'abc1234'], ['c', 'siglip2-base', 'abc1234']]);
  });
  it('counts an embedder that throws as failed, and stops between images when aborted', async () => {
    const { db } = dbWith([{ id: 'a', url: `${PUBLIC}/a.jpg`, product_id: 'p' }, { id: 'b', url: `${PUBLIC}/b.jpg`, product_id: 'p' }]);
    const bytes = await png();
    expect(await backfill(db, embedder({ embed: async () => { throw new Error('onnx'); } }), { limit: 2, assetPublicUrl: PUBLIC, fetchImage: async () => bytes })).toEqual({ written: 0, failed: 2, skipped: 0 });
    const controller = new AbortController();
    controller.abort();
    expect(await backfill(db, embedder(), { limit: 2, assetPublicUrl: PUBLIC, fetchImage: async () => bytes, signal: controller.signal })).toEqual({ written: 0, failed: 0, skipped: 0 });
  });
  it('registers the ONNX SigLIP 2 embedder (P0 go) and it needs its model settings', async () => {
    expect(Object.keys(EMBEDDERS)).toEqual(['siglip2-onnx']);
    const saved = { m: process.env.ROOM_MATCH_EMBEDDER_MODEL, s: process.env.ROOM_MATCH_EMBEDDER_SHA256 };
    delete process.env.ROOM_MATCH_EMBEDDER_MODEL;
    delete process.env.ROOM_MATCH_EMBEDDER_SHA256;
    try { await expect(EMBEDDERS['siglip2-onnx']!()).rejects.toThrow(/ROOM_MATCH_EMBEDDER_MODEL/); } finally {
      if (saved.m !== undefined) process.env.ROOM_MATCH_EMBEDDER_MODEL = saved.m;
      if (saved.s !== undefined) process.env.ROOM_MATCH_EMBEDDER_SHA256 = saved.s;
    }
  });
});
