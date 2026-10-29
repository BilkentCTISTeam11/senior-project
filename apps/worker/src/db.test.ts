import { beforeEach, describe, expect, it, vi } from 'vitest';

const { query, clientQuery, release, connect } = vi.hoisted(() => ({
  query: vi.fn(), clientQuery: vi.fn(), release: vi.fn(), connect: vi.fn(),
}));
vi.mock('./config.js', () => ({ config: { DATABASE_URL: 'unused-unit-test' } }));
vi.mock('pg', () => ({ default: { Pool: class {
  query = query;
  connect = connect;
} } }));
import { assertObjectAssetTarget, AssetTargetError, promoteAsset, updateAsset } from './db.js';

beforeEach(() => {
  vi.resetAllMocks();
  connect.mockResolvedValue({ query: clientQuery, release });
});

describe('authoritative asset target', () => {
  it('accepts the stored OBJECT parent without introducing status eligibility rules', async () => {
    query.mockResolvedValue({ rows: [{ product_id: 'product', kind: 'OBJECT' }] });
    await expect(assertObjectAssetTarget('asset', 'product')).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0]?.[1]).toEqual(['asset']);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each([
    ['missing asset/product', []],
    ['mismatched parent', [{ product_id: 'other', kind: 'OBJECT' }]],
    // Defensive unit fixture only: persisted SURFACE remains forbidden by the actual DB gate.
    ['unsupported kind', [{ product_id: 'product', kind: 'SURFACE' }]],
  ])('rejects %s without writes', async (_reason, rows) => {
    query.mockResolvedValue({ rows });
    await expect(assertObjectAssetTarget('asset', 'product')).rejects.toMatchObject({
      name: 'AssetTargetError', code: 'ASSET_TARGET_INVALID',
    });
    expect(query).toHaveBeenCalledOnce();
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('transactional promotion', () => {
  function setup(productRows: unknown[], assetRows: unknown[], targetCount = 1) {
    clientQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT kind')) return { rows: productRows };
      if (sql.includes('SELECT a.product_id')) return { rows: assetRows };
      return { rows: [], rowCount: sql.includes('is_current = true') ? targetCount : 1 };
    });
  }

  it.each([
    ['missing product', [], []],
    ['unsupported product kind', [{ kind: 'SURFACE' }], []],
    ['missing asset', [{ kind: 'OBJECT' }], []],
    ['mismatched stored parent', [{ kind: 'OBJECT' }], [{ product_id: 'other', kind: 'OBJECT' }]],
    ['unsupported re-read kind', [{ kind: 'OBJECT' }], [{ product_id: 'product', kind: 'SURFACE' }]],
  ])('rolls back %s before changing flags', async (_reason, products, assets) => {
    setup(products, assets);
    await expect(promoteAsset('asset', 'product')).rejects.toBeInstanceOf(AssetTargetError);
    expect(clientQuery.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(false);
    expect(clientQuery).toHaveBeenLastCalledWith('ROLLBACK');
    expect(release).toHaveBeenCalledOnce();
  });

  it('locks product before asset and constrains the final promotion to the verified tuple', async () => {
    setup([{ kind: 'OBJECT' }], [{ product_id: 'product', kind: 'OBJECT' }]);
    await promoteAsset('asset', 'product');
    const statements = clientQuery.mock.calls.map(([sql]) => sql as string);
    const productLock = statements.findIndex(sql => sql.startsWith('SELECT kind') && sql.includes('FOR UPDATE'));
    const assetLock = statements.findIndex(sql => sql.includes('FOR UPDATE OF a'));
    const firstWrite = statements.findIndex(sql => sql.startsWith('UPDATE'));
    expect(productLock).toBeGreaterThan(0);
    expect(assetLock).toBeGreaterThan(productLock);
    expect(firstWrite).toBeGreaterThan(assetLock);
    expect(clientQuery).toHaveBeenCalledWith(
      'UPDATE assets_3d SET is_current = true WHERE id = $1 AND product_id = $2', ['asset', 'product'],
    );
    expect(clientQuery).toHaveBeenLastCalledWith('COMMIT');
    expect(release).toHaveBeenCalledOnce();
  });

  it('rolls back instead of committing when the constrained target update affects zero rows', async () => {
    setup([{ kind: 'OBJECT' }], [{ product_id: 'product', kind: 'OBJECT' }], 0);
    await expect(promoteAsset('asset', 'product')).rejects.toBeInstanceOf(AssetTargetError);
    expect(clientQuery).toHaveBeenLastCalledWith('ROLLBACK');
    expect(clientQuery).not.toHaveBeenCalledWith('COMMIT');
    expect(release).toHaveBeenCalledOnce();
  });
});

describe('asset update SQL', () => {
  it('clears mobile and stale USDZ URLs in the same source status update', async () => {
    query.mockResolvedValue({ rows: [] });
    await updateAsset('asset', { status: 'ADMIN_REVIEW', mobileGlbUrl: null, usdzUrl: null });
    expect(query).toHaveBeenCalledWith(
      'UPDATE assets_3d SET status = $2, updated_at = now(), mobile_glb_url = $3, usdz_url = $4 WHERE id = $1',
      ['asset', 'ADMIN_REVIEW', null, null],
    );
  });
});
