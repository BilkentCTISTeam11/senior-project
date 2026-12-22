import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { libraryPackSchema, packRowDiff, sha256Hex, type LibraryPack } from '../photo-model/library-pack';
import { loadObjects, parseLoadArgs, planRows, readPack, type ObjectStore } from './library-load';

const jpeg = (text: string): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(text)]);
const bytesA = jpeg('colour map'), bytesT = jpeg('thumb');
const keyOf = (bytes: Buffer): string => `matlib/v1/${sha256Hex(bytes)}.jpg`;
const packWith = (over: Record<string, unknown> = {}): LibraryPack => ({
  format: 1, exportedAt: '2026-12-22T00:00:00.000Z', libraryVersions: ['v1'],
  rows: [{
    slug: 'wood.oak', revision: 1, libraryVersion: 'v1', source: 'POLYHAVEN', sourceAssetId: 'oak', sourceUrl: 'https://polyhaven.com/a/oak', licenceId: 'CC0-1.0', licenceUrl: 'https://polyhaven.com/license', licencePageSha256: 'a'.repeat(64), licenceFetchedAt: '2026-12-21T00:00:00.000Z',
    author: 'someone', changes: 'resized', fileShas: { 'oak.jpg': 'b'.repeat(64) }, derivedFrom: null, class: 'wood', family: 'oak', nameTr: 'Meşe', nameEn: 'Oak', tags: [], colourLab: [], contrast: null, anisotropy: null, grainAngleDeg: null, features: { b: 1, a: 2 },
    repeatWidthMm: 1000, repeatHeightMm: 1000, scaleEstimated: false, tintMode: 'GAIN', params: {}, maps: { colour: { key: keyOf(bytesA), sha256: sha256Hex(bytesA), px: 1, bytes: bytesA.length, mime: 'image/jpeg' } }, masterKeys: {}, thumbKey: keyOf(bytesT), sphereKey: null,
    level: 'REVIEWED', visible: true, hiddenReason: null, aiPickable: true, duplicateOf: null, variationGroup: null, reviewedAt: '2026-12-21T00:00:00.000Z', ...over,
  }],
  objects: [bytesA, bytesT].map((bytes) => ({ key: keyOf(bytes), sha256: sha256Hex(bytes), bytes: bytes.length, mime: 'image/jpeg' })),
} as LibraryPack);

const memory = (start: Record<string, Buffer> = {}, etag = true) => {
  const objects = new Map(Object.entries(start));
  const store: ObjectStore = {
    head: async (key) => { const b = objects.get(key); return b ? { bytes: b.length, etag: etag ? createHash('md5').update(b).digest('hex') : 'multipart-2', mime: 'image/jpeg' } : null; },
    get: async (key) => objects.get(key)!,
    putNew: async (key, bytes) => { if (objects.has(key)) return false; objects.set(key, Buffer.from(bytes)); return true; },
  };
  return { objects, store };
};

describe('OC-36: the library loader', () => {
  let dir: string;
  const write = (pack: LibraryPack): string => { const text = JSON.stringify(pack); writeFileSync(join(dir, 'pack.json'), text); return sha256Hex(Buffer.from(text)); };
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'library-')); mkdirSync(join(dir, 'objects')); for (const b of [bytesA, bytesT]) writeFileSync(join(dir, 'objects', keyOf(b).split('/')[2]!), b); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const quiet = { perSecond: 200, out: () => undefined, sleep: async () => undefined };

  it('needs the pack\'s sha256, the database and the bucket by name', () => {
    const full = ['d', '--pack-sha256', 'a'.repeat(64), '--expect-database', 'keyif', '--expect-bucket', 'b'];
    expect(parseLoadArgs(full)).toMatchObject({ dir: 'd', yes: false, updateReview: false });
    for (let i = 1; i < full.length; i += 2) expect(() => parseLoadArgs([...full.slice(0, i), ...full.slice(i + 2)])).toThrow();
    expect(() => parseLoadArgs([...full, '--delete'])).toThrow(/unknown/);
  });

  it('reads a pack only with its own sha256 and every file as listed', async () => {
    const sha = write(packWith());
    await expect(readPack(dir, sha)).resolves.toMatchObject({ format: 1 });
    await expect(readPack(dir, 'f'.repeat(64))).rejects.toThrow(/sha256/);
    writeFileSync(join(dir, 'objects', keyOf(bytesA).split('/')[2]!), jpeg('colour mup'));
    await expect(readPack(dir, sha)).rejects.toThrow(/do not match/);
  });

  it('refuses a row without its licence record, a pickable row nobody reviewed, a key outside the library', () => {
    expect(libraryPackSchema.safeParse(packWith()).success).toBe(true);
    for (const bad of [{ licencePageSha256: null }, { licenceId: 'OWN' }, { fileShas: {} }, { level: 'INGESTED' }, { reviewedAt: null }, { visible: false }, { thumbKey: `products/${'a'.repeat(64)}.jpg` }, { reviewedById: 'x' }, { licenceUrl: 'javascript:alert(1)' }, { sourceUrl: 'http://x' }]) expect(libraryPackSchema.safeParse(packWith(bad)).success, JSON.stringify(bad)).toBe(false);
  });

  it('stores what is missing, once; a second run writes nothing; other bytes under a key stop it', async () => {
    const pack = packWith(), { objects, store } = memory();
    expect(await loadObjects(store, dir, pack, { ...quiet, write: false })).toMatchObject({ missing: 2, written: 0 });
    expect(objects.size).toBe(0);
    expect(await loadObjects(store, dir, pack, { ...quiet, write: true })).toMatchObject({ written: 2 });
    expect(await loadObjects(store, dir, pack, { ...quiet, write: true })).toMatchObject({ stored: 2, written: 0 });
    // Without an MD5 ETag the bytes are read.
    expect(await loadObjects(memory(Object.fromEntries(objects), false).store, dir, pack, { ...quiet, write: true })).toMatchObject({ stored: 2 });
    const typed: ObjectStore = { ...store, head: async (key) => ({ ...(await store.head(key))!, mime: 'text/html' }) };
    await expect(loadObjects(typed, dir, pack, { ...quiet, write: true })).rejects.toThrow(/stored as text/);
    const other = memory({ [keyOf(bytesA)]: jpeg('colour mup') });
    await expect(loadObjects(other.store, dir, pack, { ...quiet, write: true })).rejects.toThrow(/other bytes/);
    expect(other.objects.get(keyOf(bytesA))).toEqual(jpeg('colour mup'));
  });

  it('tries again after a server error, not after a refusal of the storage', async () => {
    const { store } = memory();
    let calls = 0;
    const failing = (status: number, times: number): ObjectStore => ({ ...store, head: async (key) => { if (calls++ < times) throw Object.assign(new Error('x'), { $metadata: { httpStatusCode: status } }); return store.head(key); } });
    await expect(loadObjects(failing(503, 2), dir, packWith(), { ...quiet, write: true })).resolves.toMatchObject({ written: 2 });
    calls = 0;
    await expect(loadObjects(failing(403, 99), dir, packWith(), { ...quiet, write: true })).rejects.toThrow();
    expect(calls).toBeLessThanOrEqual(2);
  });

  it('a row that is there and differs stops the run; the review fields may change when asked', async () => {
    const pack = packWith();
    const { duplicateOf: _d, ...row } = pack.rows[0]!;
    // jsonb gives the keys in another order.
    const stored = { ...row, id: '1', features: { a: 2, b: 1 }, licenceFetchedAt: new Date(row.licenceFetchedAt!), reviewedAt: new Date(row.reviewedAt!), duplicateOfId: null };
    const db = (over: object) => ({ libraryMaterial: { findMany: async ({ select }: { select?: object }) => (select ? [] : [{ ...stored, ...over }]) } }) as never;
    await expect(planRows(db({}), pack, false)).resolves.toMatchObject({ same: 1, create: [], update: [] });
    await expect(planRows(db({ aiPickable: false }), pack, false)).rejects.toThrow(/aiPickable/);
    await expect(planRows(db({ aiPickable: false }), pack, true)).resolves.toMatchObject({ update: [{ fields: ['aiPickable'] }] });
    await expect(planRows(db({ repeatWidthMm: 5 }), pack, true)).rejects.toThrow(/repeatWidthMm/);
    expect(packRowDiff(pack.rows[0]!, packWith({ family: 'x' }).rows[0]!)).toEqual(['family']);
  });
});
