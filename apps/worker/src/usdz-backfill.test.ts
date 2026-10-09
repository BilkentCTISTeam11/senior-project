import type * as conversion from './convert.js';
import { usdzObjectKey } from './convert.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const { query, getObject, putObject, convert } = vi.hoisted(() => ({ query: vi.fn(), getObject: vi.fn(), putObject: vi.fn(), convert: vi.fn() }));
vi.mock('./db.js', () => ({ pool: { query } }));
vi.mock('./config.js', () => ({ config: { BLENDER_MODE: 'local' } }));
vi.mock('./storage.js', () => ({ getObject, putObject }));
vi.mock('./convert.js', async (original) => ({ ...await original<typeof conversion>(), glbToUsdz: convert }));
import { config } from './config.js';
import { backfillUsdz, pendingUsdzSql } from './usdz-backfill.js';
const asset = { id: 'asset', product_id: 'product', glb_object_key: 'full.glb', mobile_glb_url: 'https://cdn/asset.mobile.glb' };
beforeEach(() => {
  vi.resetAllMocks();
  config.BLENDER_MODE = 'local';
  query.mockResolvedValueOnce({ rows: [asset] }).mockResolvedValue({ rowCount: 1 });
  getObject.mockResolvedValue(Buffer.from('glb'));
  convert.mockResolvedValue(Buffer.from('usdz'));
  putObject.mockResolvedValue('https://cdn/asset.usdz');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0; });
describe('USDZ backfill', () => {
  it('selects only missing validated derivatives and writes only usdz_url', async () => {
    await backfillUsdz();
    expect(query.mock.calls[0]![0]).toBe(pendingUsdzSql);
    expect(pendingUsdzSql).toContain("status = 'VALIDATED' AND usdz_url IS NULL AND glb_object_key IS NOT NULL");
    expect(getObject).toHaveBeenCalledExactlyOnceWith('full.glb');
    expect(convert).toHaveBeenCalledWith(Buffer.from('glb'));
    expect(putObject).toHaveBeenCalledWith(usdzObjectKey('asset', 'product', Buffer.from('usdz')), Buffer.from('usdz'), 'model/vnd.usdz+zip');
    expect(query.mock.calls[1]![0]).toMatch(/SET usdz_url = \$2\s+WHERE id = \$1 AND status = 'VALIDATED' AND usdz_url IS NULL/);
    expect(query.mock.calls[1]![0]).not.toMatch(/updated_at|SET status/);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('1 updated, 0 failed'));
  });
  it('does no reads or writes when Blender is disabled', async () => {
    config.BLENDER_MODE = 'off';
    await backfillUsdz();
    expect(query).not.toHaveBeenCalled(); expect(getObject).not.toHaveBeenCalled(); expect(putObject).not.toHaveBeenCalled();
  });
  it('is safe to re-run once nothing is pending', async () => {
    query.mockReset().mockResolvedValue({ rows: [] });
    await backfillUsdz();
    expect(putObject).not.toHaveBeenCalled(); expect(convert).not.toHaveBeenCalled();
  });
  it('requires explicit IDs before force can select or write anything', async () => {
    await expect(backfillUsdz({ force: true })).rejects.toThrow('--force requires explicit --asset-id values');
    expect(query).not.toHaveBeenCalled(); expect(putObject).not.toHaveBeenCalled();
  });
  it('aborts force before storage writes if any requested asset is ineligible', async () => {
    query.mockReset().mockResolvedValue({ rows: [] });
    await expect(backfillUsdz({ force: true, assetIds: ['asset'] })).rejects.toThrow('not all requested assets');
    expect(getObject).not.toHaveBeenCalled(); expect(putObject).not.toHaveBeenCalled();
  });
  it('force selects only the specified validated assets and replaces existing URLs', async () => {
    await backfillUsdz({ force: true, assetIds: ['asset'] });
    expect(query.mock.calls[0]![0]).toContain('id = ANY($1::text[])');
    expect(query.mock.calls[0]![1]).toEqual([['asset']]);
    expect(query.mock.calls[0]![0]).not.toContain('usdz_url IS NULL');
    expect(query.mock.calls[1]![0]).toContain("WHERE id = $1 AND status = 'VALIDATED'");
    expect(query.mock.calls[1]![0]).not.toContain('usdz_url IS NULL');
    expect(query.mock.calls[1]![0]).not.toMatch(/updated_at|SET status/);
    expect(getObject).toHaveBeenCalledExactlyOnceWith('full.glb');
  });
  it('reports conversion failure without any database or storage mutation', async () => {
    convert.mockRejectedValue(new Error('bad model'));
    await backfillUsdz();
    expect(query).toHaveBeenCalledTimes(1); expect(putObject).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('"result":"failed"'));
    expect(process.exitCode).toBe(1);
  });
  it('counts a concurrently completed or no longer validated asset as skipped', async () => {
    query.mockReset().mockResolvedValueOnce({ rows: [asset] }).mockResolvedValue({ rowCount: 0 });
    await backfillUsdz(); expect(console.log).toHaveBeenCalledWith(expect.stringContaining('0 updated, 0 failed, 1 skipped'));
  });
});
