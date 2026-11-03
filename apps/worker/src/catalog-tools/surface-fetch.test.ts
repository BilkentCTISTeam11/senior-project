import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AMBIENT_ZIP_HOSTS,
  allowList,
  buildReceipt,
  extractZipSafe,
  fetchSource,
  fetchTerms,
  imageSize,
  parseZipSafe,
  pickAmbientDownload,
  pickPolyhavenFiles,
  MAX_IMAGE_PX,
  MAX_REDIRECTS,
  USER_AGENT,
  type FetchLike,
} from './surface-fetch.js';

// ---------- fixtures ----------
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
function png(w: number, h: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}
function jpg(w: number, h: number): Buffer {
  const app0 = [0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46];
  const sof = [
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    h >> 8,
    h & 0xff,
    w >> 8,
    w & 0xff,
    3,
    ...Array(9).fill(0),
  ];
  return Buffer.from([0xff, 0xd8, ...app0, ...sof, 0xff, 0xd9]);
}
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b: Uint8Array) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
interface ZipIn {
  name: string;
  data?: Buffer;
  deflate?: boolean;
  extAttr?: number;
  flags?: number;
}
/** Minimal ZIP writer for tests (stored/deflate, no zip64). */
function zip(entries: ZipIn[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const data = e.data ?? Buffer.alloc(0);
    const body = e.deflate ? deflateRawSync(data) : data;
    const name = Buffer.from(e.name, 'latin1');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(e.flags ?? 0, 6);
    lh.writeUInt16LE(e.deflate ? 8 : 0, 8);
    lh.writeUInt32LE(crc32(data), 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(0x031e, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(e.flags ?? 0, 8);
    ch.writeUInt16LE(e.deflate ? 8 : 0, 10);
    ch.writeUInt32LE(crc32(data), 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(e.extAttr ?? (0o100644 << 16) >>> 0, 38);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, name, body);
    centrals.push(ch, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const AMBIENT_ZIP = (id: string) =>
  zip([
    { name: `${id}_2K-PNG_Color.png`, data: png(2048, 2048), deflate: true },
    { name: `${id}_2K-PNG_NormalGL.png`, data: png(2048, 2048) },
    { name: `${id}_2K-PNG_NormalDX.png`, data: png(2048, 2048) },
    { name: `${id}_2K-PNG_Roughness.png`, data: png(2048, 2048), deflate: true },
    { name: `${id}_2K-PNG_Displacement.tif`, data: Buffer.from('tif') },
    { name: `${id}.usda`, data: Buffer.from('#usda 1.0') },
    { name: `${id}_2K-PNG.usdc`, data: Buffer.from('PXR-USDC') },
    { name: `${id}_2K-PNG.blend`, data: Buffer.from('BLENDER-v') },
    { name: `${id}_2K-PNG.tres`, data: Buffer.from('[gd_resource]') },
    { name: `${id}.mtlx`, data: Buffer.from('<materialx/>') },
    { name: `${id}_2K-PNG.html`, data: Buffer.from('<html></html>') },
    { name: 'license.txt', data: Buffer.from('CC0'), deflate: true },
  ]);
/** Authored after the ambientCG v2 `full_json` shape (downloadFolders.default.downloadFiletypeCategories.zip.downloads[]). */
const ambientMeta = (id: string, opts: { png?: boolean; dims?: boolean; host?: string } = {}) => ({
  foundAssets: [
    {
      assetId: id,
      dataType: 'Material',
      tags: ['wood', 'floor'],
      ...(opts.dims === false ? {} : { dimensionX: 200, dimensionY: 100, dimensionZ: 1 }),
      downloadFolders: {
        default: {
          downloadFiletypeCategories: {
            zip: {
              downloads: [
                {
                  attribute: '1K-JPG',
                  fullDownloadPath: `https://ambientcg.com/get?file=${id}_1K-JPG.zip`,
                },
                {
                  attribute: '2K-JPG',
                  fullDownloadPath: `https://ambientcg.com/get?file=${id}_2K-JPG.zip`,
                },
                ...(opts.png === false
                  ? []
                  : [
                      {
                        attribute: '2K-PNG',
                        downloadLink: `/get?file=${id}_2K-PNG.zip`,
                        fullDownloadPath: `https://${opts.host ?? 'ambientcg.com'}/get?file=${id}_2K-PNG.zip`,
                      },
                    ]),
              ],
            },
          },
        },
      },
    },
  ],
});
const phFiles = (id: string) => ({
  Diffuse: {
    '2k': {
      jpg: {
        url: `https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/${id}/${id}_diff_2k.jpg`,
      },
      png: {
        url: `https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/${id}/${id}_diff_2k.png`,
      },
    },
  },
  nor_dx: { '2k': { png: { url: `https://dl.polyhaven.org/x/${id}_nor_dx_2k.png` } } },
  nor_gl: {
    '2k': { jpg: { url: `https://dl.polyhaven.org/x/${id}_nor_gl_2k.jpg` } },
    '4k': { png: { url: 'https://dl.polyhaven.org/x/4k.png' } },
  },
  Rough: { '2k': { png: { url: `https://dl.polyhaven.org/x/${id}_rough_2k.png` } } },
  AO: { '2k': { png: { url: `https://dl.polyhaven.org/x/${id}_ao_2k.png` } } },
  Displacement: { '2k': { png: { url: `https://dl.polyhaven.org/x/${id}_disp_2k.png` } } },
});

const item = (
  key: string,
  source: 'ambientcg' | 'polyhaven',
  upstreamId: string,
  extra: Record<string, unknown> = {},
) => ({
  key,
  source,
  upstreamId,
  leaf: 'parke',
  review: { by: 'owner', verdict: 'accept', note: '' },
  ...extra,
});
const SELECTION = {
  schemaVersion: 1,
  wave: 'w1b',
  revision: 'test-1',
  note: 'fixture',
  items: [
    item('oak-plank', 'ambientcg', 'WoodFloor051', {
      variants: [
        { key: 'oak-plank-dark', kind: 'upstream', upstreamId: 'WoodFloor052' },
        { key: 'oak-plank-red', kind: 'recolour' },
      ],
    }),
    item('weathered', 'ambientcg', 'WoodFloor099', {
      review: { by: 'owner', verdict: 'reject', note: 'weathered' },
    }),
    item('deck', 'polyhaven', 'wood_floor_deck'),
    item('tile-a', 'ambientcg', 'Tiles101'),
  ],
};

// ---------- fake network + clock ----------
let t = 0;
const clock = { now: () => t, sleep: async (ms: number) => void (t += ms) };
type Served = Record<string, Buffer | object>;
function fakeFetch(
  served: Served,
  log: { url: string; at: number; ua: string | undefined }[],
): FetchLike {
  return async (url, init) => {
    log.push({ url, at: t, ua: init.headers['User-Agent'] });
    t += 50;
    const body = served[url];
    if (body === undefined) return new Response('nope', { status: 404 });
    return new Response(Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
}
const TERMS = {
  ambientcg: 'https://docs.ambientcg.com/license/',
  polyhaven: 'https://polyhaven.com/license',
};
let out: string;
beforeEach(async () => {
  t = 1_000_000;
  out = await mkdtemp(join(tmpdir(), 'surface-fetch-'));
  for (const [s, url] of Object.entries(TERMS))
    await writeFile(
      join(out, `terms-${s}.json`),
      JSON.stringify({ url, fetchedAt: 'x', sha256: sha(s), bytes: 1 }),
    );
});
afterEach(async () => rm(out, { recursive: true, force: true }));

const ambientServed = (): Served => {
  const s: Served = {};
  for (const id of ['WoodFloor051', 'WoodFloor052', 'Tiles101']) {
    s[
      `https://ambientcg.com/api/v2/full_json?id=${id}&include=downloadData,dimensionsData,tagData`
    ] = ambientMeta(id, {
      png: id !== 'Tiles101',
      dims: id !== 'Tiles101',
    });
    s[`https://ambientcg.com/get?file=${id}_2K-${id === 'Tiles101' ? 'JPG' : 'PNG'}.zip`] =
      AMBIENT_ZIP(id);
  }
  return s;
};

// ---------- tests ----------
describe('allowList', () => {
  it('keeps accepted items of the source plus upstream variants, in file order', () => {
    expect(allowList(SELECTION, 'ambientcg')).toEqual([
      { key: 'oak-plank', upstreamId: 'WoodFloor051' },
      { key: 'oak-plank-dark', upstreamId: 'WoodFloor052', variantOf: 'oak-plank' },
      { key: 'tile-a', upstreamId: 'Tiles101' },
    ]);
    expect(allowList(SELECTION, 'polyhaven')).toEqual([
      { key: 'deck', upstreamId: 'wood_floor_deck' },
    ]);
  });
  it('refuses bad ids, duplicates and unknown top-level keys', () => {
    expect(() =>
      allowList({ ...SELECTION, items: [item('a', 'ambientcg', 'Wood_Floor')] }, 'ambientcg'),
    ).toThrow();
    expect(() =>
      allowList({ ...SELECTION, items: [item('a', 'polyhaven', 'WoodFloor')] }, 'polyhaven'),
    ).toThrow();
    expect(() =>
      allowList(
        { ...SELECTION, items: [item('a', 'ambientcg', 'X1'), item('a', 'ambientcg', 'X2')] },
        'ambientcg',
      ),
    ).toThrow('allow_list_duplicate');
    expect(() => allowList({ ...SELECTION, extra: 1 }, 'ambientcg')).toThrow();
  });
});

describe('pickAmbientDownload', () => {
  it('prefers 2K-PNG, falls back to 2K-JPG and refuses foreign hosts', () => {
    expect(pickAmbientDownload(ambientMeta('A1'))).toEqual({
      attribute: '2K-PNG',
      url: 'https://ambientcg.com/get?file=A1_2K-PNG.zip',
    });
    expect(pickAmbientDownload(ambientMeta('A1', { png: false })).attribute).toBe('2K-JPG');
    expect(pickAmbientDownload(ambientMeta('A1', { host: 'cdn.ambientcg.com' })).url).toContain(
      'cdn.ambientcg.com',
    );
    expect(() => pickAmbientDownload(ambientMeta('A1', { host: 'evil.com' }))).toThrow(
      'ambientcg_download_host_refused',
    );
    expect(() =>
      pickAmbientDownload(ambientMeta('A1', { host: 'ambientcg.com.evil.com' })),
    ).toThrow('ambientcg_download_host_refused');
    expect(() => pickAmbientDownload({ foundAssets: [] })).toThrow('ambientcg_meta_no_asset');
  });
});

describe('pickPolyhavenFiles', () => {
  it('takes 2k Diffuse (png first), nor_gl (never nor_dx), Rough and AO', () => {
    const picks = pickPolyhavenFiles(phFiles('p'));
    expect(picks.map((p) => [p.map, p.ext])).toEqual([
      ['Diffuse', 'png'],
      ['nor_gl', 'jpg'],
      ['Rough', 'png'],
      ['AO', 'png'],
    ]);
    expect(picks.some((p) => p.url.includes('nor_dx'))).toBe(false);
    const { nor_gl: _, ...noGl } = phFiles('p');
    expect(() => pickPolyhavenFiles(noGl)).toThrow('polyhaven_map_missing:nor_gl');
    const bad = phFiles('p');
    bad.Rough['2k'].png.url = 'https://evil.org/r.png';
    expect(() => pickPolyhavenFiles(bad)).toThrow('polyhaven_download_host_refused');
  });
});

describe('imageSize', () => {
  it('reads PNG IHDR and JPEG SOF', () => {
    expect(imageSize(png(2048, 1024))).toEqual({ w: 2048, h: 1024 });
    expect(imageSize(jpg(640, 480))).toEqual({ w: 640, h: 480 });
    expect(imageSize(Buffer.from('hello world, not an image'))).toBeNull();
  });
});

describe('extractZipSafe', () => {
  const good = (name: string) => zip([{ name, data: png(1, 1) }]);
  it.each([
    ['../x.png', 'zip_traversal'],
    ['a/../../x.png', 'zip_traversal'],
    ['/etc/x.png', 'zip_absolute_path'],
    ['C:/x.png', 'zip_drive_letter'],
    ['a\\x.png', 'zip_backslash'],
    ['x.exe', 'zip_disallowed_extension'],
    ['x.sbsar', 'zip_sbsar'],
    ['Tiles_Atlas_Color.png', 'zip_atlas'],
  ])('refuses %s', (name, code) => expect(() => parseZipSafe(good(name))).toThrow(code));
  it('refuses symlinks, duplicates, encryption, bare directories and too many entries', () => {
    expect(() => parseZipSafe(zip([{ name: 'l.png', extAttr: (0o120777 << 16) >>> 0 }]))).toThrow(
      'zip_symlink',
    );
    expect(() => parseZipSafe(zip([{ name: 'a.png' }, { name: 'A.png' }]))).toThrow(
      'zip_duplicate_name',
    );
    expect(() => parseZipSafe(zip([{ name: 'a.png', flags: 1 }]))).toThrow('zip_encrypted');
    expect(() => parseZipSafe(zip([{ name: 'd/' }, { name: 'a.png' }]))).toThrow(
      'zip_directory_entry',
    );
    expect(() =>
      parseZipSafe(zip(Array.from({ length: 65 }, (_, i) => ({ name: `f${i}.png` })))),
    ).toThrow('zip_too_many_entries');
    expect(() => parseZipSafe(Buffer.from('not a zip at all, definitely not'))).toThrow(
      'zip_no_eocd',
    );
  });
  it('refuses a corrupted entry (crc) without writing anything', async () => {
    const z = zip([{ name: 'a.png', data: png(1, 1) }]);
    z[30 + 5 + 20] ^= 0xff; // flip a byte inside the stored data
    const dest = join(out, 'crc');
    await mkdir(dest);
    await expect(extractZipSafe(z, dest)).rejects.toThrow('zip_crc_mismatch');
    expect(await readdir(dest)).toEqual([]);
  });
  it('keeps images and licence text, skips the rest and never keeps NormalDX', async () => {
    const dest = join(out, 'good');
    await mkdir(dest);
    const res = await extractZipSafe(AMBIENT_ZIP('W1'), dest);
    expect(res.files.map((f) => f.name).sort()).toEqual([
      'W1_2K-PNG_Color.png',
      'W1_2K-PNG_NormalGL.png',
      'W1_2K-PNG_Roughness.png',
      'license.txt',
    ]);
    expect(res.skipped).toEqual([
      'W1.mtlx',
      'W1.usda',
      'W1_2K-PNG.blend',
      'W1_2K-PNG.html',
      'W1_2K-PNG.tres',
      'W1_2K-PNG.usdc',
      'W1_2K-PNG_Displacement.tif',
      'W1_2K-PNG_NormalDX.png',
    ]);
    expect((await readdir(dest)).sort()).toEqual(res.files.map((f) => f.name).sort());
    const color = res.files.find((f) => f.name.endsWith('Color.png'))!;
    expect(color).toEqual({
      name: 'W1_2K-PNG_Color.png',
      sha256: sha(png(2048, 2048)),
      bytes: 33,
      px: { w: 2048, h: 2048 },
    });
    expect(res.files.find((f) => f.name === 'license.txt')!.px).toBeNull();
    expect((await stat(join(dest, 'license.txt'))).mode & 0o777).toBe(0o600);
  });
});

describe('buildReceipt', () => {
  it('builds the §3.1 shape', () => {
    const r = buildReceipt({
      source: 'polyhaven',
      entry: { key: 'k', upstreamId: 'u_1', variantOf: 'p' },
      fetchedAt: '2026-11-03T00:00:00.000Z',
      zipSha256: null,
      files: [
        { name: 'b', sha256: 'x', bytes: 1, px: null },
        { name: 'a', sha256: 'y', bytes: 2, px: null },
      ],
      skipped: [],
      termsUrl: 'T',
      termsPageSha256: 'S',
      physicalSize: null,
      upstreamMetaSha256: 'M',
      authors: ['Rob'],
      integrity: { md5Unverified: ['a'] },
    });
    expect(r).toMatchObject({
      url: 'https://polyhaven.com/a/u_1',
      licence: 'CC0-1.0',
      variantOf: 'p',
      authors: ['Rob'],
      zipSha256: null,
    });
    expect((r.files as { name: string }[]).map((f) => f.name)).toEqual(['a', 'b']);
  });
});

describe('fetchSource (ambientCG)', () => {
  it('fetches every allow-listed id in order with ≥2 s between items and writes receipts', async () => {
    const log: { url: string; at: number; ua: string | undefined }[] = [];
    const served = ambientServed();
    const receipts = await fetchSource({
      selection: SELECTION,
      source: 'ambientcg',
      out,
      fetch: fakeFetch(served, log),
      ...clock,
    });
    expect(log.map((l) => l.url)).toEqual([
      'https://ambientcg.com/api/v2/full_json?id=WoodFloor051&include=downloadData,dimensionsData,tagData',
      'https://ambientcg.com/get?file=WoodFloor051_2K-PNG.zip',
      'https://ambientcg.com/api/v2/full_json?id=WoodFloor052&include=downloadData,dimensionsData,tagData',
      'https://ambientcg.com/get?file=WoodFloor052_2K-PNG.zip',
      'https://ambientcg.com/api/v2/full_json?id=Tiles101&include=downloadData,dimensionsData,tagData',
      'https://ambientcg.com/get?file=Tiles101_2K-JPG.zip',
    ]);
    expect(log.every((l) => l.ua === USER_AGENT)).toBe(true);
    // previous request ends 50 ms after it starts (fake fetch); the next item starts ≥ 2 s after that
    expect(log[2]!.at - (log[1]!.at + 50)).toBeGreaterThanOrEqual(2000);
    expect(log[4]!.at - (log[3]!.at + 50)).toBeGreaterThanOrEqual(2000);
    expect(log[1]!.at - log[0]!.at).toBeLessThan(2000);
    expect(receipts.map((r) => r.key)).toEqual(['oak-plank', 'oak-plank-dark', 'tile-a']);

    const dir = join(out, 'ambientcg', 'oak-plank');
    const text = await readFile(join(dir, 'receipt.json'), 'utf8');
    expect(text.endsWith('}\n')).toBe(true);
    const r = JSON.parse(text);
    const zipBytes = served['https://ambientcg.com/get?file=WoodFloor051_2K-PNG.zip'] as Buffer;
    const metaKey =
      'https://ambientcg.com/api/v2/full_json?id=WoodFloor051&include=downloadData,dimensionsData,tagData';
    expect(r).toMatchObject({
      source: 'ambientcg',
      upstreamId: 'WoodFloor051',
      key: 'oak-plank',
      url: 'https://ambientcg.com/view?id=WoodFloor051',
      zipSha256: sha(zipBytes),
      licence: 'CC0-1.0',
      termsUrl: TERMS.ambientcg,
      termsPageSha256: sha('ambientcg'),
      physicalSize: { x: 2, y: 1, unit: 'm', evidence: 'stated' },
      upstreamMeta: { file: 'upstream-meta.json', sha256: sha(JSON.stringify(served[metaKey])) },
    });
    expect(r.variantOf).toBeUndefined();
    expect(r.files.map((f: { name: string }) => f.name)).not.toContain(
      'WoodFloor051_2K-PNG_NormalDX.png',
    );
    expect(r.skipped).toContain('WoodFloor051_2K-PNG_NormalDX.png');
    expect(await readFile(join(dir, 'upstream-meta.json'), 'utf8')).toBe(
      JSON.stringify(served[metaKey]),
    );
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect(
      JSON.parse(await readFile(join(out, 'ambientcg', 'oak-plank-dark', 'receipt.json'), 'utf8'))
        .variantOf,
    ).toBe('oak-plank');
    expect(
      JSON.parse(await readFile(join(out, 'ambientcg', 'tile-a', 'receipt.json'), 'utf8'))
        .physicalSize,
    ).toBeNull();
  });

  it('refuses a non-allow-listed id, an existing non-empty dir, and missing terms', async () => {
    const log: { url: string; at: number; ua: string | undefined }[] = [];
    const f = fakeFetch(ambientServed(), log);
    await expect(
      fetchSource({
        selection: SELECTION,
        source: 'ambientcg',
        only: 'weathered',
        out,
        fetch: f,
        ...clock,
      }),
    ).rejects.toThrow('not_allow_listed');
    await expect(
      fetchSource({
        selection: SELECTION,
        source: 'ambientcg',
        only: 'deck',
        out,
        fetch: f,
        ...clock,
      }),
    ).rejects.toThrow('not_allow_listed');
    await mkdir(join(out, 'ambientcg', 'tile-a'), { recursive: true });
    await writeFile(join(out, 'ambientcg', 'tile-a', 'old.png'), 'x');
    await expect(
      fetchSource({ selection: SELECTION, source: 'ambientcg', out, fetch: f, ...clock }),
    ).rejects.toThrow('item_dir_not_empty:tile-a');
    await expect(
      fetchSource({
        selection: SELECTION,
        source: 'ambientcg',
        only: 'oak-plank',
        out,
        termsDir: join(out, 'none'),
        fetch: f,
        ...clock,
      }),
    ).rejects.toThrow('terms_page_missing');
    expect(log).toEqual([]);
  });

  it('refuses a zip with traversal before writing the item', async () => {
    const served = ambientServed();
    served['https://ambientcg.com/get?file=WoodFloor051_2K-PNG.zip'] = zip([
      { name: '../evil.png', data: png(1, 1) },
    ]);
    await expect(
      fetchSource({
        selection: SELECTION,
        source: 'ambientcg',
        only: 'oak-plank',
        out,
        fetch: fakeFetch(served, []),
        ...clock,
      }),
    ).rejects.toThrow('zip_traversal');
    await expect(stat(join(out, 'ambientcg', 'oak-plank'))).rejects.toThrow();
  });
});

describe('fetchSource (Poly Haven)', () => {
  const id = 'wood_floor_deck';
  const served = (): Served => {
    const s: Served = {
      [`https://api.polyhaven.com/info/${id}`]: {
        name: 'Deck',
        type: 1,
        authors: { 'Rob Tuytel': 'All' },
        dimensions: [3000, 2000],
      },
      [`https://api.polyhaven.com/files/${id}`]: phFiles(id),
    };
    for (const p of pickPolyhavenFiles(phFiles(id)))
      s[p.url] = p.ext === 'png' ? png(2048, 2048) : jpg(2048, 2048);
    return s;
  };
  it('needs --only and fetches exactly one item with ≥10 s between requests', async () => {
    const log: { url: string; at: number; ua: string | undefined }[] = [];
    const f = fakeFetch(served(), log);
    await expect(
      fetchSource({ selection: SELECTION, source: 'polyhaven', out, fetch: f, ...clock }),
    ).rejects.toThrow('polyhaven_only_required');
    await expect(
      fetchSource({
        selection: SELECTION,
        source: 'polyhaven',
        only: 'oak-plank',
        out,
        fetch: f,
        ...clock,
      }),
    ).rejects.toThrow('not_allow_listed');
    const [r] = await fetchSource({
      selection: SELECTION,
      source: 'polyhaven',
      only: 'deck',
      out,
      fetch: f,
      ...clock,
    });
    expect(log.map((l) => l.url)).toEqual([
      `https://api.polyhaven.com/info/${id}`,
      `https://api.polyhaven.com/files/${id}`,
      ...pickPolyhavenFiles(phFiles(id)).map((p) => p.url),
    ]);
    for (let i = 1; i < log.length; i++)
      expect(log[i]!.at - (log[i - 1]!.at + 50)).toBeGreaterThanOrEqual(10_000);
    expect(log.some((l) => l.url.includes('nor_dx'))).toBe(false);
    // L4: the files JSON gave no md5, so every map is recorded as unverified (surfaced by the prepare report).
    expect((r!.integrity as { md5Unverified: string[] }).md5Unverified).toEqual(
      (r!.files as { name: string }[])
        .map((f) => f.name)
        .filter((n) => /\.(png|jpe?g)$/.test(n))
        .sort(),
    );
    expect(r).toMatchObject({
      key: 'deck',
      url: `https://polyhaven.com/a/${id}`,
      zipSha256: null,
      authors: ['Rob Tuytel'],
      physicalSize: { x: 3, y: 2, unit: 'm', evidence: 'stated' },
      termsUrl: TERMS.polyhaven,
      skipped: [],
    });
    const files = (r!.files as { name: string; px: unknown }[]).map((x) => x.name);
    expect(files).toEqual([
      `${id}_ao_2k.png`,
      `${id}_diff_2k.png`,
      `${id}_nor_gl_2k.jpg`,
      `${id}_rough_2k.png`,
    ]);
    expect(
      (r!.files as { px: unknown }[]).every((x) => JSON.stringify(x.px) === '{"w":2048,"h":2048}'),
    ).toBe(true);
    // re-runs never overwrite
    await expect(
      fetchSource({
        selection: SELECTION,
        source: 'polyhaven',
        only: 'deck',
        out,
        fetch: f,
        ...clock,
      }),
    ).rejects.toThrow('item_dir_not_empty:deck');
  });
});

describe('fetchTerms', () => {
  it('records the terms page once and never overwrites it', async () => {
    const dir = join(out, 'terms');
    const log: { url: string; at: number; ua: string | undefined }[] = [];
    const f = fakeFetch({ [TERMS.polyhaven]: Buffer.from('<html>licence</html>') }, log);
    const rec = await fetchTerms({ source: 'polyhaven', out: dir, fetch: f, ...clock });
    expect(rec).toMatchObject({
      url: TERMS.polyhaven,
      sha256: sha('<html>licence</html>'),
      bytes: 20,
    });
    expect(JSON.parse(await readFile(join(dir, 'terms-polyhaven.json'), 'utf8'))).toEqual(rec);
    await expect(
      fetchTerms({ source: 'polyhaven', out: dir, fetch: f, ...clock }),
    ).rejects.toThrow();
  });
});

describe('security review L1-L4', () => {
  const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });
  const META =
    'https://ambientcg.com/api/v2/full_json?id=WoodFloor051&include=downloadData,dimensionsData,tagData';
  const one = { ...SELECTION, items: [SELECTION.items[3]!] };
  const TILE_META =
    'https://ambientcg.com/api/v2/full_json?id=Tiles101&include=downloadData,dimensionsData,tagData';

  it('L1: follows at most 3 manual redirects inside the allow-listed hosts; a Location elsewhere is refused before it is requested', async () => {
    expect(MAX_REDIRECTS).toBe(3);
    const served = ambientServed();
    const seen: string[] = [];
    const via =
      (hops: number, final: string): FetchLike =>
      async (url, init) => {
        seen.push(url);
        expect(init.redirect).toBe('manual');
        const m = /hop=(\d+)/.exec(url);
        const n = m ? Number(m[1]) : 0;
        if (url === TILE_META || m)
          return n < hops
            ? redirect(`https://ambientcg.com/r?hop=${n + 1}`)
            : new Response(JSON.stringify(served[TILE_META]));
        const body = served[url] ?? served[final];
        return body === undefined
          ? new Response('nope', { status: 404 })
          : new Response(Buffer.isBuffer(body) ? body : JSON.stringify(body));
      };
    const ok = await fetchSource({
      selection: one,
      source: 'ambientcg',
      out,
      fetch: via(3, TILE_META),
      ...clock,
    });
    expect(ok).toHaveLength(1);
    expect(seen.filter((u) => u.includes('hop='))).toHaveLength(3);
    await rm(join(out, 'ambientcg'), { recursive: true, force: true });
    await expect(
      fetchSource({ selection: one, source: 'ambientcg', out, fetch: via(4, TILE_META), ...clock }),
    ).rejects.toThrow('too_many_redirects');
    const asked: string[] = [];
    const offsite: FetchLike = async (url) => {
      asked.push(url);
      return redirect('https://evil.example/x.zip');
    };
    await expect(
      fetchSource({ selection: one, source: 'ambientcg', out, fetch: offsite, ...clock }),
    ).rejects.toThrow('redirect_host_refused');
    expect(asked.some((u) => u.includes('evil.example'))).toBe(false);
  });

  it("step 0: the zip (only) may follow ambientCG's 302 to its download CDN acg-download.struffelproductions.com", async () => {
    expect(AMBIENT_ZIP_HOSTS).toEqual(['.ambientcg.com', 'acg-download.struffelproductions.com']);
    const served = ambientServed();
    const zipUrl = 'https://ambientcg.com/get?file=Tiles101_2K-JPG.zip';
    const cdn =
      'https://acg-download.struffelproductions.com/file/ambientCG-Web/download/Tiles101_x/Tiles101_2K-JPG.zip';
    const seen: string[] = [];
    const viaCdn =
      (target: string, metaToo = false): FetchLike =>
      async (url) => {
        seen.push(url);
        if (url === zipUrl || (metaToo && url === TILE_META)) return redirect(target);
        const body = url === target ? served[zipUrl] : served[url];
        return body === undefined
          ? new Response('nope', { status: 404 })
          : new Response(Buffer.isBuffer(body) ? body : JSON.stringify(body));
      };
    const [receipt] = await fetchSource({
      selection: one,
      source: 'ambientcg',
      out,
      fetch: viaCdn(cdn),
      ...clock,
    });
    expect(receipt!.zipSha256).toBe(sha(served[zipUrl] as Buffer));
    expect(seen).toContain(cdn);
    await rm(join(out, 'ambientcg'), { recursive: true, force: true });
    // A look-alike host is refused before it is requested.
    const fake = 'https://acg-download.struffelproductions.com.evil.example/x.zip';
    seen.length = 0;
    await expect(
      fetchSource({ selection: one, source: 'ambientcg', out, fetch: viaCdn(fake), ...clock }),
    ).rejects.toThrow('redirect_host_refused');
    expect(seen).not.toContain(fake);
    // The metadata call never leaves ambientcg.com, CDN or not.
    await expect(
      fetchSource({
        selection: one,
        source: 'ambientcg',
        out,
        fetch: viaCdn(cdn, true),
        ...clock,
      }),
    ).rejects.toThrow('redirect_host_refused');
  });

  it('L2: the body is streamed and the read aborted past the cap, whatever content-length says', async () => {
    let pulled = 0;
    const huge: FetchLike = async () =>
      new Response(
        new ReadableStream({
          pull(c) {
            pulled++;
            c.enqueue(new Uint8Array(1024 * 1024));
            if (pulled > 200) c.close();
          },
        }),
      );
    await expect(
      fetchSource({ selection: one, source: 'ambientcg', out, fetch: huge, ...clock }),
    ).rejects.toThrow('download_too_large');
    // The JSON cap (8 MB) stops the stream early instead of reading all 200 MB.
    expect(pulled).toBeLessThan(20);
  });

  it(`L3: an image above ${MAX_IMAGE_PX} px (or with no readable header) refuses the item before anything is written`, async () => {
    const served = ambientServed();
    const zipUrl = 'https://ambientcg.com/get?file=Tiles101_2K-JPG.zip';
    served[zipUrl] = zip([{ name: 'Tiles101_2K-JPG_Color.png', data: png(MAX_IMAGE_PX + 1, 8) }]);
    await expect(
      fetchSource({
        selection: one,
        source: 'ambientcg',
        out,
        fetch: fakeFetch(served, []),
        ...clock,
      }),
    ).rejects.toThrow('image_too_large');
    expect(await readdir(join(out, 'ambientcg')).catch(() => [])).toEqual([]);
    served[zipUrl] = zip([{ name: 'Tiles101_2K-JPG_Color.png', data: Buffer.from('not a png') }]);
    await expect(
      fetchSource({
        selection: one,
        source: 'ambientcg',
        out,
        fetch: fakeFetch(served, []),
        ...clock,
      }),
    ).rejects.toThrow('image_header_unreadable');
  });

  it('L4: the receipt records whether the ambientCG metadata named the asset id we asked for', async () => {
    const [named] = await fetchSource({
      selection: one,
      source: 'ambientcg',
      out,
      fetch: fakeFetch(ambientServed(), []),
      ...clock,
    });
    expect(named!.integrity).toEqual({ assetIdChecked: true });
    await rm(join(out, 'ambientcg'), { recursive: true, force: true });
    const served = ambientServed();
    const meta = served[TILE_META] as { foundAssets: Record<string, unknown>[] };
    delete meta.foundAssets[0]!.assetId;
    const [unnamed] = await fetchSource({
      selection: one,
      source: 'ambientcg',
      out,
      fetch: fakeFetch(served, []),
      ...clock,
    });
    expect(unnamed!.integrity).toEqual({ assetIdChecked: false });
    void META;
  });
});
