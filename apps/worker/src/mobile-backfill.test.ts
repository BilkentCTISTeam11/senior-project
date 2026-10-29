import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mobileGlbObjectKey } from './convert.js';
const { query, end, getObject, putObject, readGlb, build } = vi.hoisted(() => ({ query: vi.fn(), end: vi.fn(), getObject: vi.fn(), putObject: vi.fn(), readGlb: vi.fn(), build: vi.fn() }));
vi.mock('./db.js', () => ({ pool: { query, end } }));
vi.mock('./config.js', () => ({ config: { MOBILE_MAX_TRIANGLES: 25_000, MOBILE_MAX_TEXTURE_PX: 1024 } }));
vi.mock('./storage.js', () => ({ getObject, putObject }));
vi.mock('./glb.js', () => ({ readGlb, buildMobileDerivative: build }));
import { backfillMobile, planMobileBackfill } from './mobile-backfill.js';
const importIoCounts = [query.mock.calls.length, getObject.mock.calls.length, putObject.mock.calls.length, end.mock.calls.length];
const asset = { id: 'asset', product_id: 'product', status: 'VALIDATED', glb_object_key: 'full.glb', updated_at: '2026-10-10 12:34:56.123456+00' };
const report = { addedDefaultScene: true, addedNormals: 2, skippedNormalPrimitives: 0, trianglesBefore: 12, trianglesAfter: 12, maxTexturePxBefore: 0, maxTexturePxAfter: 0, bytesBefore: 100, bytesAfter: 6 };
beforeEach(() => {
  vi.resetAllMocks();
  query.mockResolvedValueOnce({ rows: [asset] }).mockResolvedValue({ rowCount: 1 });
  getObject.mockResolvedValue(Buffer.from('original'));
  readGlb.mockResolvedValue({ source: true });
  build.mockResolvedValue({ buffer: Buffer.from('mobile'), report });
  putObject.mockResolvedValue('https://cdn/mobile');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0; });

describe('pure mobile backfill planning', () => {
  it('imports without selecting assets, writing storage or closing the pool', () => {
    expect(importIoCounts).toEqual([0, 0, 0, 0]);
    expect(query).not.toHaveBeenCalled(); expect(getObject).not.toHaveBeenCalled(); expect(putObject).not.toHaveBeenCalled(); expect(end).not.toHaveBeenCalled();
  });
  it('defaults to missing VALIDATED derivatives and guards a concurrent completion', () => {
    const plan = planMobileBackfill();
    expect(plan).toMatchObject({ mode: 'missing', planOnly: false, assetIds: [], selectParams: [] });
    expect(plan.selectSql).toContain('updated_at::text AS updated_at');
    expect(plan.selectSql).toContain("a.status = 'VALIDATED' AND a.mobile_glb_url IS NULL AND a.glb_object_key IS NOT NULL");
    expect(plan.selectSql).toContain("p.kind = 'OBJECT'");
    expect(plan.updateSql).toContain('WHERE id = $1 AND status = $3 AND glb_object_key = $4 AND updated_at = $5 AND mobile_glb_url IS NULL');
  });
  it('uses parameterized, deduplicated force ids, with both processed source statuses', () => {
    const plan = planMobileBackfill(['--force', '--asset-id=one', '--asset-id=two', '--asset-id=one']);
    expect(plan).toMatchObject({ mode: 'force', planOnly: false, assetIds: ['one', 'two'], selectParams: [['one', 'two']] });
    expect(plan.selectSql).toContain("status IN ('VALIDATED', 'ADMIN_REVIEW')");
    expect(plan.selectSql).toContain('id = ANY($1::text[])');
    expect(plan.selectSql).not.toContain('mobile_glb_url IS NULL');
    expect(plan.updateSql).not.toContain('mobile_glb_url IS NULL');
  });
  it('requires confirmation only to execute --all, which includes ADMIN_REVIEW', () => {
    const plan = planMobileBackfill(['--all']);
    expect(plan).toMatchObject({ mode: 'all', planOnly: true });
    expect(plan.selectSql).toContain("status IN ('VALIDATED', 'ADMIN_REVIEW')");
    expect(plan.selectSql).toContain('glb_object_key IS NOT NULL');
    expect(plan.selectSql).not.toContain('mobile_glb_url IS NULL');
    expect(planMobileBackfill(['--all', '--confirm']).planOnly).toBe(false);
  });
  it.each([
    [['--force'], 'requires explicit'],
    [['--asset-id=one'], 'requires --force'],
    [['--force', '--asset-id='], 'nonempty'],
    [['--confirm'], 'requires --all'],
    [['--all', '--force', '--asset-id=one'], 'cannot be combined'],
    [['--all', '--asset-id=one'], 'cannot be combined'],
    [['--all-validated'], 'Unknown'],
    [['--unknown'], 'Unknown'],
  ])('rejects invalid flags %j before any database access', async (args, message) => {
    expect(() => planMobileBackfill(args)).toThrow(message);
    await expect(backfillMobile(args)).rejects.toThrow(message);
    expect(query).not.toHaveBeenCalled(); expect(putObject).not.toHaveBeenCalled();
  });
  it('shares the SHA256-12 key format with the pipeline', () => {
    expect(mobileGlbObjectKey('asset', 'product', Buffer.from('abc'))).toBe('products/product/assets/asset.mobile.ba7816bf8f01.glb');
    expect(mobileGlbObjectKey('asset', 'product', Buffer.from('changed'))).not.toBe(mobileGlbObjectKey('asset', 'product', Buffer.from('abc')));
  });
});

describe('mobile backfill orchestration — all I/O mocked', () => {
  it('plans --all without storage reads, derivative work or database mutations', async () => {
    await backfillMobile(['--all']);
    expect(query).toHaveBeenCalledExactlyOnceWith(planMobileBackfill(['--all']).selectSql, []);
    expect(getObject).not.toHaveBeenCalled(); expect(build).not.toHaveBeenCalled(); expect(putObject).not.toHaveBeenCalled();
    expect(JSON.parse(vi.mocked(console.log).mock.calls[0]![0])).toMatchObject({ type: 'plan', mode: 'all', planOnly: true, count: 1, assetIds: ['asset'] });
    expect(JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0])).toMatchObject({ type: 'summary', planOnly: true, planned: 1, updated: 0 });
  });
  it.each(['VALIDATED', 'ADMIN_REVIEW'])('prints a plan, then uploads hashed content and updates only the %s snapshot', async (status) => {
    query.mockReset().mockResolvedValueOnce({ rows: [{ ...asset, status }] }).mockResolvedValue({ rowCount: 1 });
    getObject.mockImplementation(async () => {
      expect(JSON.parse(vi.mocked(console.log).mock.calls[0]![0])).toMatchObject({ type: 'plan', count: 1, assetIds: ['asset'], planOnly: false });
      return Buffer.from('original');
    });
    await backfillMobile(['--all', '--confirm']);
    expect(build).toHaveBeenCalledWith({ source: true }, { maxTriangles: 25_000, maxTexturePx: 1024 }, 8);
    const key = mobileGlbObjectKey('asset', 'product', Buffer.from('mobile'));
    expect(putObject).toHaveBeenCalledExactlyOnceWith(key, Buffer.from('mobile'), 'model/gltf-binary');
    expect(query).toHaveBeenNthCalledWith(2, planMobileBackfill(['--all', '--confirm']).updateSql, ['asset', 'https://cdn/mobile', status, 'full.glb', asset.updated_at]);
    expect(query.mock.calls[1]![0]).not.toMatch(/SET status|usdz_url|\bglb_url =|glb_object_key = \$2/);
    expect(JSON.parse(vi.mocked(console.log).mock.calls[1]![0])).toMatchObject({ type: 'asset', assetId: 'asset', key, addedDefaultScene: true, addedNormals: 2, skippedNormalPrimitives: 0, bytes: 6, result: 'updated' });
    expect(JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0])).toMatchObject({ type: 'summary', updated: 1, failed: 0, skipped: 0 });
  });
  it('aborts an incomplete force selection before downloading or writing any asset', async () => {
    query.mockReset().mockResolvedValue({ rows: [asset] });
    await expect(backfillMobile(['--force', '--asset-id=asset', '--asset-id=missing'])).rejects.toThrow('not all requested assets');
    expect(getObject).not.toHaveBeenCalled(); expect(putObject).not.toHaveBeenCalled();
  });
  it('does not regenerate anything when the default missing set is empty', async () => {
    query.mockReset().mockResolvedValue({ rows: [] });
    await backfillMobile();
    expect(build).not.toHaveBeenCalled(); expect(putObject).not.toHaveBeenCalled(); expect(query).toHaveBeenCalledTimes(1);
  });
  it('skips a same-key, same-status reprocess when its full-precision timestamp changed during the run', async () => {
    let updatedAt = asset.updated_at;
    query.mockReset().mockResolvedValueOnce({ rows: [asset] }).mockImplementation(async (sql, values) => ({
      rowCount: sql.includes('AND updated_at = $5') && values[4] !== updatedAt ? 0 : 1,
    }));
    putObject.mockImplementation(async () => {
      updatedAt = '2026-10-10 12:34:56.123457+00';
      return 'https://cdn/mobile';
    });
    await backfillMobile(['--force', '--asset-id=asset']);
    expect(query.mock.calls[1]![0]).toContain('id = $1 AND status = $3 AND glb_object_key = $4 AND updated_at = $5');
    expect(query.mock.calls[1]![1]).toEqual(['asset', 'https://cdn/mobile', 'VALIDATED', 'full.glb', asset.updated_at]);
    expect(JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0])).toMatchObject({ updated: 0, skipped: 1, failed: 0 });
  });
  it.each(['read', 'build', 'upload', 'update'])('reports %s failure, continues with later assets, and sets exit code 1', async (stage) => {
    query.mockReset().mockResolvedValueOnce({ rows: [asset, { ...asset, id: 'next' }] }).mockResolvedValue({ rowCount: 1 });
    const error = new Error('fixture failure');
    if (stage === 'read') getObject.mockRejectedValueOnce(error);
    if (stage === 'build') build.mockRejectedValueOnce(error);
    if (stage === 'upload') putObject.mockRejectedValueOnce(error);
    if (stage === 'update') query.mockRejectedValueOnce(error);
    await backfillMobile(['--all', '--confirm']);
    expect(JSON.parse(vi.mocked(console.error).mock.calls[0]![0])).toMatchObject({ type: 'asset', assetId: 'asset', result: 'failed', error: 'fixture failure' });
    expect(JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0])).toMatchObject({ updated: 1, failed: 1 });
    expect(process.exitCode).toBe(1);
  });
});
