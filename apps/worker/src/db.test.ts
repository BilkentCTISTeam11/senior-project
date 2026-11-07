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

describe('scan repair persistence', () => {
  it('reads authoritative eligibility and dimensions', async () => {
    const { getScanTarget } = await import('./db.js');
    query.mockResolvedValue({ rows: [{ id: 'asset', product_id: 'product', kind: 'OBJECT',
      tier: 'TIER1_TEAM', status: 'ADMIN_REVIEW', repair_source_asset_id: null,
      width: 1, depth: 2, height: 3 }] });
    const target = await getScanTarget('asset', 'product');
    expect(target.tier).toBe('TIER1_TEAM');
    expect(target.declared).toEqual({ width: 1, depth: 2, height: 3 });
  });

  it('claims atomically with bounded attempts and an expiring lease', async () => {
    const { claimRepair } = await import('./db.js');
    query.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'child' }] }).mockResolvedValueOnce({ rowCount: 0, rows: [] });
    expect(await claimRepair('child')).toMatch(/^[0-9a-f-]{36}$/);
    expect(await claimRepair('child')).toBeNull();
    const sql = query.mock.calls[0]![0] as string;
    expect(sql).toContain("interval '300 seconds'");
    expect(sql).toContain("< 2");
    expect(sql).toContain("status IN ('PENDING', 'FAILED')");
    expect(sql).toContain("leaseExpiresAt')::timestamptz <= now()");
    expect(sql).not.toContain('VALIDATED');
    expect(connect).not.toHaveBeenCalled();
  });

  it('fences heartbeat and final writes against stale tokens and expired leases', async () => {
    const { heartbeatRepair, finishRepair } = await import('./db.js');
    query.mockResolvedValue({ rowCount: 0, rows: [] });
    expect(await heartbeatRepair('child', 'stale')).toBe(false);
    expect(await finishRepair('child', 'stale', { status: 'ADMIN_REVIEW', glbObjectKey: 'child-key',
      bounds: { width: 1, depth: 2, height: 3 }, heightMap: null }, { after: {} })).toBe(false);
    for (const [sql, values] of query.mock.calls) {
      expect(sql).toContain("status = 'CONVERTING'");
      expect(sql).toContain("repair_metadata->>'token' = $2");
      expect(sql).toContain("leaseExpiresAt')::timestamptz > now()");
      expect(values.slice(0, 2)).toEqual(['child', 'stale']);
    }
    expect(query.mock.calls[1]![0]).toContain('is_current = false');
    await expect(finishRepair('child', 'token', { status: 'VALIDATED' }, {})).rejects.toBeInstanceOf(AssetTargetError);
  });

  it('never mutates parent/terminal rows when Blender is unavailable', async () => {
    const { markRepairUnavailable } = await import('./db.js');
    query.mockResolvedValue({ rowCount: 1, rows: [] });
    await markRepairUnavailable('child');
    expect(query.mock.calls[0]![0]).toContain("SKIPPED_BLENDER_UNAVAILABLE");
    expect(query.mock.calls[0]![0]).toContain("status IN ('PENDING', 'FAILED')");
    expect(query.mock.calls[0]![0]).toContain('repair_source_asset_id IS NOT NULL');
  });

  it('limits reconciliation and records exhausted expired attempts', async () => {
    const { pendingRepairJobs } = await import('./db.js');
    query.mockResolvedValueOnce({ rowCount: 1, rows: [] }).mockResolvedValueOnce({ rows: [
      { id: 'child', product_id: 'product', repair_source_asset_id: 'source', repair_input_hash: 'a'.repeat(64) },
    ] });
    expect(await pendingRepairJobs(1000)).toEqual([{ type: 'repair-asset', assetId: 'child', productId: 'product',
      sourceAssetId: 'source', inputHash: 'a'.repeat(64), algorithmVersion: 'heuristic-v1' }]);
    expect(query.mock.calls[0]![1]).toEqual([100]);
    expect(query.mock.calls[0]![0]).toContain('EXHAUSTED');
    expect(query.mock.calls[0]![0]).toContain('FOR UPDATE SKIP LOCKED');
    expect(query.mock.calls[1]![0]).toContain('SKIPPED_BLENDER_UNAVAILABLE');
    expect(query.mock.calls[1]![0]).not.toContain('ADMIN_REVIEW');
  });

  it('locks product then source, reuses child and leaves the source untouched', async () => {
    const { createRepairChild } = await import('./db.js');
    clientQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT kind')) return { rows: [{ kind: 'OBJECT' }] };
      if (sql.startsWith('SELECT *')) return { rows: [{ id: 'source', tier: 'TIER3_VENDOR_SCAN', status: 'ADMIN_REVIEW',
        repair_source_asset_id: null, glb_object_key: 'normalized' }] };
      if (sql.includes('SELECT id, status')) return { rows: [{ id: 'existing-child', status: 'VALIDATED', repair_metadata: {} }] };
      return { rows: [] };
    });
    const input = { sourceAssetId: 'source', productId: 'product', inputHash: 'a'.repeat(64),
      normalizedInputKey: 'normalized', analysis: { strategy: 'cap_base' }, declared: { width: 1, depth: 1, height: 1 } };
    expect((await createRepairChild(input)).id).toBe('existing-child');
    const statements = clientQuery.mock.calls.map(([sql]) => sql as string);
    expect(statements[1]).toContain('products');
    expect(statements[1]).toContain('FOR UPDATE');
    expect(statements[2]).toContain('assets_3d');
    expect(statements[2]).toContain('FOR UPDATE');
    expect(statements.some(sql => sql.includes('INSERT') || sql.includes('UPDATE assets_3d'))).toBe(false);
    expect(clientQuery).toHaveBeenLastCalledWith('COMMIT');
  });

  it('allocates max version under product lock and copies raw/recess provenance', async () => {
    const { createRepairChild } = await import('./db.js');
    clientQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT kind')) return { rows: [{ kind: 'OBJECT' }] };
      if (sql.startsWith('SELECT *')) return { rows: [{ tier: 'TIER3_VENDOR_SCAN', status: 'ADMIN_REVIEW',
        repair_source_asset_id: null, glb_object_key: 'normalized', raw_object_key: 'raw-original', recess_depth: 0.1, recess_shape: 'RECTANGLE' }] };
      return { rows: [] };
    });
    await createRepairChild({ sourceAssetId: 'source', productId: 'product', inputHash: 'a'.repeat(64),
      normalizedInputKey: 'normalized', analysis: { strategy: 'cap_base' }, declared: { width: 1, depth: 1, height: 1 } });
    const [sql, values] = clientQuery.mock.calls.find(([sql]) => sql.startsWith('INSERT'))!;
    expect(sql).toContain('MAX(version)');
    expect(sql).toContain("'PENDING', false");
    expect(values[2]).toBe('raw-original');
    expect(values.slice(-2)).toEqual([0.1, 'RECTANGLE']);
    expect(JSON.parse(values[6])).toMatchObject({ enqueuePending: true, attempt: 0, normalizedInputKey: 'normalized' });
  });

  it.each([
    { tier: 'TIER1_TEAM', repair_source_asset_id: null },
    { tier: 'TIER3_VENDOR_SCAN', repair_source_asset_id: 'grandparent' },
  ])('rejects ineligible parent without any insert', async (source) => {
    const { createRepairChild } = await import('./db.js');
    clientQuery.mockImplementation(async (sql: string) => ({ rows: sql.startsWith('SELECT kind') ? [{ kind: 'OBJECT' }] :
      sql.startsWith('SELECT *') ? [{ ...source, status: 'ADMIN_REVIEW', glb_object_key: 'normalized' }] : [] }));
    await expect(createRepairChild({ sourceAssetId: 'source', productId: 'product', inputHash: 'a'.repeat(64),
      normalizedInputKey: 'normalized', analysis: { strategy: 'cap_base' }, declared: { width: 1, depth: 1, height: 1 } })).rejects.toBeInstanceOf(AssetTargetError);
    expect(clientQuery.mock.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(false);
    expect(clientQuery).toHaveBeenLastCalledWith('ROLLBACK');
  });
});

describe('repair target immutable provenance', () => {
  const inputHash = 'a'.repeat(64);
  const job = { type: 'repair-asset' as const, assetId: 'child', productId: 'product',
    sourceAssetId: 'source', inputHash, algorithmVersion: 'heuristic-v1' as const };
  function setup(change: Record<string, unknown> = {}, metadataChange: Record<string, unknown> = {}) {
    query.mockResolvedValueOnce({ rows: [{ id: 'child', product_id: 'product', kind: 'OBJECT',
      tier: 'TIER3_VENDOR_SCAN', status: 'PENDING', repair_source_asset_id: 'source',
      width: 8, depth: 8, height: 8, repair_metadata: { normalizedInputKey: 'normalized',
        analysis: { inputHash, strategy: { strategy: 'cap_base' } }, strategy: { strategy: 'cap_base' },
        declared: { width: 1, depth: 2, height: 3 }, ...metadataChange } }] });
    query.mockResolvedValueOnce({ rows: [{ repair_input_hash: inputHash, repair_algorithm_version: 'heuristic-v1',
      repair_strategy: 'cap_base', source_id: 'source', product_id: 'product', tier: 'TIER3_VENDOR_SCAN',
      repair_source_asset_id: null, glb_object_key: 'normalized', ...change }] });
  }
  it('uses frozen declaration instead of mutable product dimensions', async () => {
    const { getRepairTarget } = await import('./db.js');
    setup();
    expect((await getRepairTarget(job)).declared).toEqual({ width: 1, depth: 2, height: 3 });
  });
  it.each([
    { product_id: 'other' }, { source_id: 'other' }, { tier: 'TIER1_TEAM' },
    { repair_source_asset_id: 'grandparent' }, { repair_input_hash: 'b'.repeat(64) },
    { glb_object_key: 'changed-source' }, { repair_strategy: 'fill_holes' },
  ])('refuses changed parent/tier/hash/key/strategy %j', async change => {
    const { getRepairTarget } = await import('./db.js');
    setup(change);
    await expect(getRepairTarget(job)).rejects.toBeInstanceOf(AssetTargetError);
    expect(query.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(false);
  });
  it('rejects analysis/strategy drift', async () => {
    const { getRepairTarget } = await import('./db.js');
    setup({}, { analysis: { inputHash, strategy: { strategy: 'mirror_z' } } });
    await expect(getRepairTarget(job)).rejects.toBeInstanceOf(AssetTargetError);
  });
});

/** Exact fencing clauses: these statements are the only guard against stale workers, so their text is pinned. */
describe('repair fencing SQL text', () => {
  const flat = (sql: unknown) => String(sql).replace(/\s+/g, ' ').trim();

  it('final write requires id + CONVERTING + matching token + live lease in the same WHERE, and wipes token/lease', async () => {
    const { finishRepair } = await import('./db.js');
    query.mockResolvedValue({ rowCount: 1, rows: [] });
    await finishRepair('child', 'tok', { status: 'ADMIN_REVIEW', glbObjectKey: 'k' }, { state: 'COMPLETED' });
    const sql = flat(query.mock.calls[0]![0]);
    expect(sql).toMatch(/^UPDATE assets_3d SET status = \$3, repair_metadata = \(repair_metadata - 'token' - 'leaseExpiresAt'\) \|\| \$4::jsonb, updated_at = now\(\), is_current = false/);
    expect(sql).toMatch(/WHERE id = \$1 AND status = 'CONVERTING' AND repair_metadata->>'token' = \$2 AND \(repair_metadata->>'leaseExpiresAt'\)::timestamptz > now\(\)$/);
    expect(query.mock.calls[0]![1].slice(0, 3)).toEqual(['child', 'tok', 'ADMIN_REVIEW']);
  });

  it('final write never touches a non-repair row or promotes: no repair_source clause is dropped, is_current is forced false', async () => {
    const { finishRepair } = await import('./db.js');
    query.mockResolvedValue({ rowCount: 1, rows: [] });
    await finishRepair('child', 'tok', { status: 'REJECTED', rejectionReason: 'r' }, { state: 'SKIPPED_NO_SAFE_REPAIR', rejectionCode: 'NO_SAFE_REPAIR' });
    const sql = flat(query.mock.calls[0]![0]);
    expect(sql).toContain('is_current = false');
    expect(sql).not.toMatch(/is_current = true/);
    expect(sql).not.toMatch(/promote|VALIDATED/);
    // A terminal no-op is not queued for a retry; an infrastructure failure is.
    expect(JSON.parse(query.mock.calls[0]![1][3] as string)).toEqual({ state: 'SKIPPED_NO_SAFE_REPAIR', rejectionCode: 'NO_SAFE_REPAIR', enqueuePending: false });
    await finishRepair('child', 'tok', { status: 'FAILED' }, { state: 'FAILED' });
    expect(JSON.parse(query.mock.calls[1]![1][3] as string)).toEqual({ state: 'FAILED', enqueuePending: true });
  });

  it('heartbeat extends only the lease and only for the token holder of a CONVERTING, unexpired claim', async () => {
    const { heartbeatRepair } = await import('./db.js');
    query.mockResolvedValue({ rowCount: 1, rows: [] });
    await heartbeatRepair('child', 'tok');
    const sql = flat(query.mock.calls[0]![0]);
    expect(sql).toContain("SET repair_metadata = repair_metadata || jsonb_build_object('leaseExpiresAt', now() + interval '300 seconds'), updated_at = now()");
    expect(sql).toMatch(/WHERE id = \$1 AND status = 'CONVERTING' AND repair_metadata->>'token' = \$2 AND \(repair_metadata->>'leaseExpiresAt'\)::timestamptz > now\(\)$/);
    expect(sql).not.toMatch(/SET status/);
    expect(query.mock.calls[0]![1]).toEqual(['child', 'tok']);
  });

  it('claim is one conditional UPDATE on repair rows: bounded attempts, PENDING/FAILED or an expired lease only', async () => {
    const { claimRepair } = await import('./db.js');
    query.mockResolvedValue({ rowCount: 1, rows: [{ id: 'child' }] });
    const token = await claimRepair('child');
    const sql = flat(query.mock.calls[0]![0]);
    expect(sql).toMatch(/^UPDATE assets_3d SET status = 'CONVERTING'/);
    expect(sql).toContain("'token', $2::text");
    expect(sql).toContain("'attempt', COALESCE((repair_metadata->>'attempt')::int, 0) + 1");
    expect(sql).toMatch(/WHERE id = \$1 AND repair_source_asset_id IS NOT NULL AND repair_algorithm_version = 'heuristic-v1' AND COALESCE\(\(repair_metadata->>'attempt'\)::int, 0\) < 2 AND \(status IN \('PENDING', 'FAILED'\) OR \(status = 'CONVERTING' AND \(repair_metadata->>'leaseExpiresAt'\)::timestamptz <= now\(\)\)\) RETURNING id$/);
    expect(query.mock.calls[0]![1]).toEqual(['child', token]);
  });

  it('the sweeper only re-queues unfinished children below the attempt cap and never terminal rows', async () => {
    const { pendingRepairJobs } = await import('./db.js');
    query.mockResolvedValue({ rowCount: 0, rows: [] });
    await pendingRepairJobs(5);
    const select = flat(query.mock.calls[1]![0]);
    expect(select).toContain('repair_source_asset_id IS NOT NULL');
    expect(select).toContain("COALESCE((repair_metadata->>'attempt')::int, 0) < 2");
    expect(select).toContain("COALESCE(repair_metadata->>'state', '') <> 'SKIPPED_BLENDER_UNAVAILABLE'");
    expect(select).toMatch(/\(\(status = 'PENDING' AND repair_metadata->>'enqueuePending' = 'true'\) OR status = 'FAILED' OR \(status = 'CONVERTING' AND \(repair_metadata->>'leaseExpiresAt'\)::timestamptz <= now\(\)\)\)/);
    // A rejected "no safe repair" child has status REJECTED, which none of those branches select.
    expect(select).not.toMatch(/'REJECTED'|'ADMIN_REVIEW'|'VALIDATED'/);
  });

  it('only root rows receive unfenced analysis metadata', async () => {
    const { saveRepairMetadata } = await import('./db.js');
    query.mockResolvedValue({ rowCount: 1, rows: [] });
    await saveRepairMetadata('root', { state: 'ANALYSED' });
    expect(flat(query.mock.calls[0]![0])).toMatch(/WHERE id = \$1 AND repair_source_asset_id IS NULL$/);
  });
});
