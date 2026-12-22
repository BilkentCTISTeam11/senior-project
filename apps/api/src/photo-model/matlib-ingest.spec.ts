import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { classifyAmbientCg, classifyPolyHaven, classifyStored } from '../../scripts/lib/matlib/classify';
import { assertAllowedUrl, licenceText, PacedFetcher, type FetchLike } from '../../scripts/lib/matlib/net';
import { autoTintMode, blackFineMarble, dctHash, hamming, zipPlan } from '../../scripts/lib/matlib/process';
import { STARTER_POOL } from '../../scripts/lib/matlib/starter-pool';
import { assertLibraryKey, assertTestBucket, assertTestDatabase } from '../../scripts/lib/matlib/test-stack-guard';
import { parseLibraryChoice } from './library-store';

describe('OC-30 step 1: the ingest\'s guards (A16)', () => {
  it('writes only to the test database and bucket, host, port and name pinned', () => {
    expect(() => assertTestDatabase('postgresql://u:p@127.0.0.1:5443/oc_test_oc27?schema=public')).not.toThrow();
    for (const url of ['postgresql://u:p@127.0.0.1:5443/oc_test_oc27?host=10.0.0.5', 'postgresql://u:p@127.0.0.1:5443/oc_test_oc27?port=5432', 'postgresql://u:p@127.0.0.1:5432/oc_test_oc27', 'postgresql://u:p@127.0.0.1:5443/keyif', 'postgresql://u:p@db:5443/oc_test_oc27', undefined]) expect(() => assertTestDatabase(url)).toThrow();
    expect(() => assertTestBucket('http://127.0.0.1:9000', 'oc27-seed')).not.toThrow();
    expect(() => assertTestBucket('http://127.0.0.1:9000', 'oc-test-assets')).toThrow();
    expect(() => assertTestBucket('https://r2.example:443', 'oc27-seed')).toThrow();
    expect(() => assertLibraryKey('matlib/v1/abc.jpg')).not.toThrow();
    expect(() => assertLibraryKey('products/x.jpg')).toThrow();
    expect(() => assertLibraryKey('matlib/../products/x.jpg')).toThrow();
  });

  it('https and the allowlisted hosts only, on every redirect hop; at most 3 redirects', async () => {
    expect(() => assertAllowedUrl('http://dl.polyhaven.org/x')).toThrow(/https/);
    expect(() => assertAllowedUrl('https://evil.example/x')).toThrow(/host/);
    const hops: string[] = [];
    const fake = (redirects: Record<string, string>): FetchLike => async (url) => {
      hops.push(url);
      const to = redirects[url];
      return { status: to ? 302 : 200, headers: { get: (n: string) => (n === 'location' ? to ?? null : n === 'content-length' ? '3' : null) }, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
    };
    const quiet = { paceMs: 0, sleep: async () => undefined };
    const ok = new PacedFetcher({ ...quiet, fetch: fake({ 'https://ambientcg.com/get?file=a.zip': 'https://acg-download.struffelproductions.com/file/a.zip' }) });
    expect((await ok.get('https://ambientcg.com/get?file=a.zip')).byteLength).toBe(3);
    const bad = new PacedFetcher({ ...quiet, fetch: fake({ 'https://ambientcg.com/get?file=b.zip': 'https://elsewhere.example/b.zip' }) });
    await expect(bad.get('https://ambientcg.com/get?file=b.zip')).rejects.toThrow(/host not allowed/);
    const loop: Record<string, string> = {};
    for (let i = 0; i < 5; i++) loop[`https://ambientcg.com/${i}`] = `https://ambientcg.com/${i + 1}`;
    await expect(new PacedFetcher({ ...quiet, fetch: fake(loop) }).get('https://ambientcg.com/0')).rejects.toThrow(/too many redirects/);
  });

  it('paces requests to one host', async () => {
    let clock = 0;
    const waits: number[] = [];
    const f = new PacedFetcher({ paceMs: 4000, now: () => clock, sleep: async (ms) => { waits.push(ms); clock += ms; }, fetch: async () => ({ status: 200, headers: { get: () => '1' }, arrayBuffer: async () => new Uint8Array([1]).buffer }) });
    await f.get('https://dl.polyhaven.org/a');
    clock += 1000;
    await f.get('https://dl.polyhaven.org/b');
    expect(waits).toEqual([3000]);
  });

  it('zip entries: only the asset\'s expected maps, no folders or "..", size capped', () => {
    const listing = [
      { name: 'Marble014_2K-JPG_Color.jpg', size: 10 }, { name: 'Marble014_2K-JPG_NormalDX.jpg', size: 10 }, { name: 'Marble014.png', size: 10 },
      { name: '../Marble014_2K-JPG_Roughness.jpg', size: 10 }, { name: 'sub/Marble014_2K-JPG_Roughness.jpg', size: 10 }, { name: 'Other001_2K-JPG_Color.jpg', size: 10 },
      { name: 'Marble014_2K-JPG_Roughness.jpg', size: 10 },
    ];
    expect(zipPlan(listing, 'Marble014')).toEqual(['Marble014_2K-JPG_Color.jpg', 'Marble014_2K-JPG_Roughness.jpg']);
    expect(() => zipPlan([{ name: 'x', size: 500 * 1024 * 1024 }], 'X')).toThrow(/too large/);
  });

  it('the licence hash is of the page\'s text (scripts and tags removed)', () => {
    expect(licenceText('<html><script>var t=1</script><p>All assets are <b>CC0</b>.</p>\n</html>')).toBe('All assets are CC0 .');
  });
});

describe('OC-30 step 1: classification, tint mode, dedup hash, starter pool', () => {
  it('maps categories to class and visibility; overlays are skipped, terrain hidden', () => {
    expect(classifyAmbientCg('Marble')).toMatchObject({ class: 'stone', family: 'marble', visible: true, scaleEstimated: true });
    expect(classifyAmbientCg('PavingStones')).toMatchObject({ visible: false, hiddenReason: 'terrain or exterior', skip: null });
    expect(classifyAmbientCg('Fingerprints').skip).not.toBeNull();
    expect(classifyPolyHaven(['wood', 'raw wood'], [1000, 1000])).toMatchObject({ class: 'wood', repeatMm: 1000, scaleEstimated: false });
    expect(classifyPolyHaven(['terrain', 'rock'], [2000, 2000]).visible).toBe(false);
    // OC-36: stored rows by the source's own category path.
    expect(classifyStored('POLYHAVEN', 'Concrete/Plaster & Stucco/Painted Plaster', 'Beige Wall 001')).toMatchObject({ class: 'concrete', family: 'painted plaster', visible: true });
    expect(classifyStored('POLYHAVEN', 'Asphalt & Bitumen/Asphalt/Worn Road Surface', 'Asphalt 07')).toMatchObject({ class: 'other', visible: false });
    expect(classifyStored('POLYHAVEN', 'Ceramic/Terracotta', 'Clay Roof Tiles 02')).toMatchObject({ class: 'ceramic', visible: false, hiddenReason: 'exterior by its name' });
    expect(classifyStored('AMBIENTCG', 'Wallpaper', 'Wallpaper 001')).toMatchObject({ family: 'wallpaper', visible: true });
    expect(classifyStored('AMBIENTCG', 'Paving Stones', 'x')).toBeNull();
  });
  it('tint mode: multi-colour fixed, veined stone two-point, else gain', () => {
    expect(autoTintMode({ hueSpreadDeg: 50 }, 'Fabric')).toBe('FIXED');
    expect(autoTintMode({ hueSpreadDeg: 5 }, 'Marble')).toBe('TWO_POINT');
    expect(autoTintMode({ hueSpreadDeg: 5 }, 'Wood')).toBe('GAIN');
  });
  it('the DCT hash is near for a resized copy and far for another image', async () => {
    const img = (f: (x: number, y: number) => number) => { const d = Buffer.alloc(128 * 128 * 3); for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) d.fill(f(x, y), (y * 128 + x) * 3, (y * 128 + x) * 3 + 3); return sharp(d, { raw: { width: 128, height: 128, channels: 3 } }).png().toBuffer(); };
    const a = await img((x, y) => (Math.sin(x / 9) * Math.cos(y / 13) * 100 + 128) | 0);
    const a2 = await sharp(a).resize(96, 96).png().toBuffer();
    const b = await img((x, y) => ((x * y) % 255));
    expect(hamming(await dctHash(a), await dctHash(a2))).toBeLessThanOrEqual(6);
    expect(hamming(await dctHash(a), await dctHash(b))).toBeGreaterThan(10);
  });
  it('the starter pool: 41 unique slugs, CC0 sources or ours, every row with a default colour; a parse of --library choices', () => {
    expect(STARTER_POOL).toHaveLength(41);
    expect(new Set(STARTER_POOL.map((e) => e.slug)).size).toBe(41);
    for (const e of STARTER_POOL) {
      expect(e.params.defaultLinear).toHaveLength(3);
      if (e.source === 'POLYHAVEN' || e.source === 'AMBIENTCG') expect(e.assetId).toBeTruthy();
      if (e.tintMode === 'TWO_POINT') expect(e.params.twoPoint).toBeDefined();
    }
    expect(parseLibraryChoice('oak=wood.oak.rustic')).toEqual({ material: 'oak', slug: 'wood.oak.rustic' });
    expect(parseLibraryChoice('top 2=stone.marble.black-veined@1.5:90')).toEqual({ material: 'top 2', slug: 'stone.marble.black-veined', scale: 1.5, rotationDeg: 90 });
    expect(parseLibraryChoice('oak')).toBeNull();
  });
});

describe('OC-34: the drawn black marble', () => {
  it('is the same tile every time, sparse, grey and without a seam', async () => {
    const png = await blackFineMarble();
    expect(png.equals(await blackFineMarble())).toBe(true);
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number): number => data[(y * info.width + x) * 3]!;
    let vein = 0, across = 0, inside = 0;
    for (let p = 0; p < info.width * info.height; p++) if (data[p * 3]! > 60) vein++;
    expect(vein / (info.width * info.height)).toBeGreaterThan(0.002);
    expect(vein / (info.width * info.height)).toBeLessThan(0.015);
    for (let i = 0; i < info.width; i++) { across = Math.max(across, Math.abs(at(0, i) - at(info.width - 1, i)), Math.abs(at(i, 0) - at(i, info.height - 1))); inside = Math.max(inside, Math.abs(at(500, i) - at(501, i)), Math.abs(at(i, 500) - at(i, 501))); }
    // The step over the tile's edge is no larger than a vein's own side.
    expect(across).toBeLessThanOrEqual(Math.max(inside, 150));
  });
});
