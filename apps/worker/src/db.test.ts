import { beforeEach, describe, expect, it, vi } from 'vitest';

const { query, clientQuery, release, connect } = vi.hoisted(() => ({
  query: vi.fn(), clientQuery: vi.fn(), release: vi.fn(), connect: vi.fn(),
}));
vi.mock('./config.js', () => ({ config: { DATABASE_URL: 'unused-unit-test' } }));
vi.mock('pg', () => ({ default: { Pool: class {
  query = query;
  connect = connect;
} } }));
import { assertObjectAssetTarget, AssetDrapeMetadataError, AssetTargetError, promoteAsset, updateAsset } from './db.js';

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

  it.each([[true], [false]])('CV2-24 4c: a promotion that would replace drape metadata with none (lost=%s)', async (lost) => {
    clientQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT kind')) return { rows: [{ kind: 'OBJECT' }] };
      if (sql.includes('SELECT a.product_id')) return { rows: [{ product_id: 'product', kind: 'OBJECT' }] };
      if (sql.includes('drape_version IS NOT NULL')) return { rows: [{ lost }] };
      return { rows: [], rowCount: 1 };
    });
    if (lost) {
      await expect(promoteAsset('asset', 'product')).rejects.toBeInstanceOf(AssetDrapeMetadataError);
      expect(clientQuery.mock.calls.some(([sql]) => String(sql).startsWith('UPDATE'))).toBe(false);
      expect(clientQuery).toHaveBeenLastCalledWith('ROLLBACK');
    } else {
      await expect(promoteAsset('asset', 'product')).resolves.toBeUndefined();
      expect(clientQuery).toHaveBeenLastCalledWith('COMMIT');
    }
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
    // OC-07 07e: no capture facts is null (unknown), never anything else.
    expect(target.captureFacts).toBeNull();
    expect(String(query.mock.calls[0]![0])).toContain('a.capture_facts');
    const facts = { schemaVersion: 1, userCompletedScanPass: false, shotsTaken: 23, scanPasses: 1, completedScanPasses: 0 };
    query.mockResolvedValue({ rows: [{ id: 'asset', product_id: 'product', kind: 'OBJECT', tier: 'TIER3_VENDOR_SCAN', status: 'PENDING',
      repair_source_asset_id: null, capture_facts: facts, width: 1, depth: 2, height: 3 }] });
    expect((await getScanTarget('asset', 'product')).captureFacts).toEqual(facts);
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
    // The refine tables are absent (this build before its migration): the select names neither them nor `refine-v1`.
    query.mockResolvedValueOnce({ rowCount: 1, rows: [] }).mockResolvedValueOnce({ rows: [{ ok: false }] }).mockResolvedValueOnce({ rows: [
      { id: 'child', product_id: 'product', repair_source_asset_id: 'source', repair_input_hash: 'a'.repeat(64) },
    ] });
    expect(await pendingRepairJobs(1000)).toEqual([{ type: 'repair-asset', assetId: 'child', productId: 'product',
      sourceAssetId: 'source', inputHash: 'a'.repeat(64), algorithmVersion: 'heuristic-v1' }]);
    expect(query.mock.calls[0]![1]).toEqual([100]);
    expect(query.mock.calls[0]![0]).toContain('EXHAUSTED');
    expect(query.mock.calls[0]![0]).toContain('FOR UPDATE SKIP LOCKED');
    expect(query.mock.calls[1]![0]).toContain("to_regclass('capture_refine_runs')");
    expect(query.mock.calls[2]![0]).toContain('SKIPPED_BLENDER_UNAVAILABLE');
    expect(query.mock.calls[2]![0]).not.toContain('ADMIN_REVIEW');
    expect(query.mock.calls[2]![0]).not.toContain('capture_refine_runs');
    expect(query.mock.calls[2]![0]).not.toContain('refine-v1');
  });

  it('reconciles a refine child only until its run exists, once the refine tables are there', async () => {
    const { pendingRepairJobs } = await import('./db.js');
    query.mockResolvedValueOnce({ rowCount: 0, rows: [] }).mockResolvedValueOnce({ rows: [{ ok: true }] }).mockResolvedValueOnce({ rows: [] });
    await pendingRepairJobs(5);
    expect(query.mock.calls[2]![0]).toContain("'refine-v1'");
    expect(query.mock.calls[2]![0]).toContain('NOT EXISTS (SELECT 1 FROM capture_refine_runs r WHERE r.child_asset_id = assets_3d.id)');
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

/** OC-07: stored repair versions. v1 statements keep today's exact text; v2 gets its own literal from a closed map. */
describe('repair versions (OC-07)', () => {
  const flat = (sql: unknown) => String(sql).replace(/\s+/g, ' ').trim();
  const hash = 'a'.repeat(64);
  const v2Analysis = (strategy = 'cap_back') => ({ selector: 'heuristic-v2', inputHash: hash, strategy: { strategy } });
  const childInput = (change: Record<string, unknown> = {}) => ({ sourceAssetId: 'source', productId: 'product', inputHash: hash,
    normalizedInputKey: 'normalized', analysis: v2Analysis(), declared: { width: 1, depth: 1, height: 1 },
    algorithmVersion: 'heuristic-v2' as const, ...change });
  function source(row: Record<string, unknown> = {}, existing: unknown[] = []) {
    clientQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT kind')) return { rows: [{ kind: 'OBJECT' }] };
      if (sql.startsWith('SELECT *')) return { rows: [{ id: 'source', tier: 'TIER3_VENDOR_SCAN', status: 'ADMIN_REVIEW',
        repair_source_asset_id: null, glb_object_key: 'normalized', raw_object_key: 'raw', recess_depth: null, recess_shape: null,
        repair_metadata: {}, ...row }] };
      if (sql.includes('SELECT id, status')) return { rows: existing };
      return { rows: [], rowCount: 1 };
    });
  }
  const inserted = () => clientQuery.mock.calls.find(([sql]) => String(sql).startsWith('INSERT'));
  const lookup = () => clientQuery.mock.calls.find(([sql]) => String(sql).includes('SELECT id, status'));

  it('creates a v2 child with the v2 version and strategy, parameters as v1', async () => {
    const { createRepairChild } = await import('./db.js');
    source();
    await createRepairChild(childInput());
    const [sql, values] = inserted()!;
    expect(flat(sql)).toContain("'PENDING', false, $4, $5, 'heuristic-v2', $6, $7::jsonb");
    expect(values[5]).toBe('cap_back');
    expect(values).toHaveLength(9);
    expect(flat(lookup()![0])).toMatch(/AND repair_algorithm_version = 'heuristic-v2'$/);
    expect(clientQuery).toHaveBeenLastCalledWith('COMMIT');
  });

  it('OC-11: a v2 child may remove a fused floor; a v1 child may not', async () => {
    const { createRepairChild } = await import('./db.js');
    source();
    await createRepairChild(childInput({ analysis: v2Analysis('remove_floor') }));
    expect(inserted()![1][5]).toBe('remove_floor');
    clientQuery.mockReset();
    source();
    await expect(createRepairChild(childInput({ algorithmVersion: undefined, analysis: { strategy: 'remove_floor' } }))).rejects.toBeInstanceOf(AssetTargetError);
  });

  it('keeps the v1 statements byte for byte when no version is given', async () => {
    const { createRepairChild } = await import('./db.js');
    source();
    await createRepairChild(childInput({ algorithmVersion: undefined, analysis: { strategy: 'cap_base' } }));
    expect(lookup()![0]).toBe(`SELECT id, status, repair_metadata FROM assets_3d
      WHERE repair_source_asset_id = $1 AND repair_input_hash = $2 AND repair_algorithm_version = 'heuristic-v1'`);
    expect(inserted()![0]).toBe(`INSERT INTO assets_3d
      (id, product_id, tier, source_format, raw_object_key, version, status, is_current,
       repair_source_asset_id, repair_input_hash, repair_algorithm_version, repair_strategy, repair_metadata,
       recess_depth, recess_shape, created_at, updated_at)
      SELECT $1, $2, 'TIER3_VENDOR_SCAN', 'GLB', $3,
        COALESCE(MAX(version), 0) + 1, 'PENDING', false, $4, $5, 'heuristic-v1', $6, $7::jsonb, $8, $9, now(), now()
      FROM assets_3d WHERE product_id = $2`);
  });

  it.each([
    ['a v1 strategy for v2', { analysis: v2Analysis('mirror_x') }],
    ['a v2 strategy for v1', { algorithmVersion: 'heuristic-v1', analysis: { strategy: { strategy: 'cap_back' } } }],
    ['a v1 analysis for v2', { analysis: { selector: 'heuristic-v1', strategy: { strategy: 'cap_base' } } }],
    ['a v2 analysis for v1', { algorithmVersion: undefined, analysis: v2Analysis('cap_base') }],
    ['an unknown version', { algorithmVersion: 'heuristic-v3' }],
  ])('refuses %s without an insert', async (_name, change) => {
    const { createRepairChild } = await import('./db.js');
    source();
    await expect(createRepairChild(childInput(change as never))).rejects.toBeInstanceOf(AssetTargetError);
    expect(inserted()).toBeUndefined();
    expect(clientQuery).toHaveBeenLastCalledWith('ROLLBACK');
  });

  it('OC-07 07e: a child carries its root\'s closed-side record, and nothing when the root has none', async () => {
    const { createRepairChild } = await import('./db.js');
    const closedSide = { schemaVersion: 1, code: 'CLOSED_SIDE_SUSPECTED', basis: ['PHONE_NO_SCAN_PASS'], side: null, phone: 'NO_SCAN_PASS', file: null };
    source({ repair_metadata: { state: 'ANALYSED', closedSide } });
    const child = await createRepairChild(childInput());
    expect(child.repairMetadata.closedSide).toEqual(closedSide);
    expect(JSON.parse(inserted()![1][6] as string).closedSide).toEqual(closedSide);
    clientQuery.mockClear();
    for (const repair_metadata of [{ state: 'ANALYSED' }, { closedSide: null }, { closedSide: 'x' }, null]) {
      source({ repair_metadata });
      const plain = await createRepairChild(childInput());
      expect(plain.repairMetadata).not.toHaveProperty('closedSide');
    }
  });

  it.each(['heuristic-v1', 'heuristic-v2'] as const)('finds an existing %s child by its own version', async version => {
    const { createRepairChild } = await import('./db.js');
    source({}, [{ id: `existing-${version}`, status: 'PENDING', repair_metadata: { attempt: 0 } }]);
    const child = await createRepairChild(childInput({ algorithmVersion: version }));
    expect(child).toEqual({ id: `existing-${version}`, status: 'PENDING', repairMetadata: { attempt: 0 } });
    expect(flat(lookup()![0])).toMatch(new RegExp(`repair_algorithm_version = '${version}'$`));
    expect(inserted()).toBeUndefined();
  });

  it.each([
    ['v2 with partialScan', { repair_metadata: { partialScan: { faces: ['back'] } } }, {}, true],
    ['v2 without partialScan', { repair_metadata: { state: 'ANALYSED' } }, {}, false],
    ['v2 with a null partialScan', { repair_metadata: { partialScan: null } }, {}, false],
    ['v2 with no metadata', { repair_metadata: null }, {}, false],
    ['v1 with partialScan', { repair_metadata: { partialScan: { faces: ['back'] } } }, { algorithmVersion: undefined, analysis: { strategy: 'cap_base' } }, false],
  ])('a REJECTED root: %s', async (_name, row, change, accepted) => {
    const { createRepairChild } = await import('./db.js');
    source({ status: 'REJECTED', ...row });
    const created = createRepairChild(childInput(change));
    if (accepted) await expect(created).resolves.toMatchObject({ status: 'PENDING' });
    else await expect(created).rejects.toBeInstanceOf(AssetTargetError);
    expect(Boolean(inserted())).toBe(accepted);
  });

  describe('partial-scan child (D1) in one transaction', () => {
    const partial = { normalizedInputKey: 'normalized', metadata: { schemaVersion: 1, state: 'ANALYSED', analysis: v2Analysis(), before: null, partialScan: { faces: ['back'] } } };
    /** The source is re-read after the update, as the database would return it. */
    function rejected(row: Record<string, unknown> = {}, insertFails = false) {
      let updated = false;
      clientQuery.mockImplementation(async (sql: string) => {
        if (sql.startsWith('SELECT kind')) return { rows: [{ kind: 'OBJECT' }] };
        if (sql.startsWith('SELECT *')) return { rows: [{ id: 'source', tier: 'TIER3_VENDOR_SCAN', status: 'REJECTED', repair_source_asset_id: null,
          glb_object_key: updated ? 'normalized' : null, raw_object_key: 'raw', repair_metadata: updated ? partial.metadata : {}, ...row }] };
        if (sql.startsWith('UPDATE assets_3d SET glb_object_key')) { updated = true; return { rows: [], rowCount: 1 }; }
        if (sql.includes('SELECT id, status')) return { rows: [] };
        if (sql.startsWith('INSERT') && insertFails) throw new Error('insert failed');
        return { rows: [], rowCount: 1 };
      });
    }
    it('locks, keeps the model key without a URL, records partialScan, inserts the v2 child, commits', async () => {
      const { createPartialScanChild } = await import('./db.js');
      rejected();
      expect(await createPartialScanChild(childInput(), partial)).toMatchObject({ status: 'PENDING' });
      const statements = clientQuery.mock.calls.map(([sql]) => flat(sql));
      expect(statements[0]).toBe('BEGIN');
      expect(statements[1]).toMatch(/^SELECT kind FROM products .* FOR UPDATE$/);
      expect(statements[2]).toMatch(/^SELECT \* FROM assets_3d .* FOR UPDATE$/);
      expect(statements[3]).toBe("UPDATE assets_3d SET glb_object_key = $2, glb_url = NULL, repair_metadata = COALESCE(repair_metadata, '{}'::jsonb) || $3::jsonb, updated_at = now() WHERE id = $1 AND status = 'REJECTED' AND repair_source_asset_id IS NULL AND reviewed_at IS NULL");
      expect(clientQuery.mock.calls[3]![1]).toEqual(['source', 'normalized', JSON.stringify(partial.metadata)]);
      expect(statements[4]).toMatch(/^SELECT \* FROM assets_3d .* FOR UPDATE$/);
      expect(statements.findIndex(sql => sql.startsWith('INSERT'))).toBeGreaterThan(4);
      expect(flat(inserted()![0])).toContain("'heuristic-v2'");
      expect(statements.at(-1)).toBe('COMMIT');
      // The status is never touched here: the rejection was written before, exactly as today.
      expect(statements.some(sql => /SET status/.test(sql))).toBe(false);
    });
    it('rolls the whole of it back when the insert fails', async () => {
      const { createPartialScanChild } = await import('./db.js');
      rejected({}, true);
      await expect(createPartialScanChild(childInput(), partial)).rejects.toThrow('insert failed');
      expect(clientQuery).toHaveBeenLastCalledWith('ROLLBACK');
      expect(clientQuery).not.toHaveBeenCalledWith('COMMIT');
    });
    it.each([
      ['a source not rejected', { status: 'ADMIN_REVIEW' }],
      ['a repair child as source', { repair_source_asset_id: 'grandparent' }],
      ['another tier', { tier: 'TIER1_TEAM' }],
      ['a rejection an admin made', { reviewed_at: new Date('2026-11-13T10:00:00Z') }],
    ])('refuses %s before any write', async (_name, row) => {
      const { createPartialScanChild } = await import('./db.js');
      rejected(row);
      await expect(createPartialScanChild(childInput(), partial)).rejects.toBeInstanceOf(AssetTargetError);
      expect(clientQuery.mock.calls.some(([sql]) => /^(UPDATE|INSERT)/.test(String(sql)))).toBe(false);
      expect(clientQuery).toHaveBeenLastCalledWith('ROLLBACK');
    });
    it.each([
      ['a v1 child', { algorithmVersion: 'heuristic-v1' }, partial],
      ['metadata without partialScan', {}, { ...partial, metadata: { state: 'ANALYSED' } }],
      ['another model key', {}, { ...partial, normalizedInputKey: 'other' }],
    ])('refuses %s without opening a transaction', async (_name, change, given) => {
      const { createPartialScanChild } = await import('./db.js');
      await expect(createPartialScanChild(childInput(change as never), given)).rejects.toBeInstanceOf(AssetTargetError);
      expect(connect).not.toHaveBeenCalled();
    });
  });

  describe('repair target version', () => {
    const job = (algorithmVersion: string) => ({ type: 'repair-asset' as const, assetId: 'child', productId: 'product',
      sourceAssetId: 'source', inputHash: hash, algorithmVersion: algorithmVersion as 'heuristic-v2' });
    function setup(rowVersion: string, analysis: Record<string, unknown>) {
      query.mockResolvedValueOnce({ rows: [{ id: 'child', product_id: 'product', kind: 'OBJECT',
        tier: 'TIER3_VENDOR_SCAN', status: 'PENDING', repair_source_asset_id: 'source', width: 8, depth: 8, height: 8,
        repair_metadata: { normalizedInputKey: 'normalized', analysis, strategy: analysis.strategy, declared: { width: 1, depth: 2, height: 3 } } }] });
      query.mockResolvedValueOnce({ rows: [{ repair_input_hash: hash, repair_algorithm_version: rowVersion,
        repair_strategy: (analysis.strategy as { strategy: string }).strategy, source_id: 'source', product_id: 'product', tier: 'TIER3_VENDOR_SCAN',
        repair_source_asset_id: null, glb_object_key: 'normalized' }] });
    }
    it('accepts a v2 job for a v2 row', async () => {
      const { getRepairTarget } = await import('./db.js');
      setup('heuristic-v2', v2Analysis());
      expect((await getRepairTarget(job('heuristic-v2'))).analysis).toEqual(v2Analysis());
    });
    it.each([
      ['v2 job, v1 row', 'heuristic-v2', 'heuristic-v1', v2Analysis()],
      ['v1 job, v2 row', 'heuristic-v1', 'heuristic-v2', v2Analysis()],
      ['v2 job and row, v1 analysis', 'heuristic-v2', 'heuristic-v2', { selector: 'heuristic-v1', inputHash: hash, strategy: { strategy: 'cap_base' } }],
      ['v1 job and row, v2 analysis', 'heuristic-v1', 'heuristic-v1', v2Analysis('cap_base')],
      ['unknown version', 'heuristic-v3', 'heuristic-v3', v2Analysis()],
    ])('refuses %s', async (_name, jobVersion, rowVersion, analysis) => {
      const { getRepairTarget } = await import('./db.js');
      setup(rowVersion, analysis);
      await expect(getRepairTarget(job(jobVersion))).rejects.toBeInstanceOf(AssetTargetError);
    });
  });

  it('claims a v2 child only as v2, with the same parameters as v1', async () => {
    const { claimRepair } = await import('./db.js');
    query.mockResolvedValue({ rowCount: 1, rows: [{ id: 'child' }] });
    const token = await claimRepair('child', 'heuristic-v2');
    expect(flat(query.mock.calls[0]![0])).toContain("AND repair_algorithm_version = 'heuristic-v2' AND COALESCE");
    expect(query.mock.calls[0]![1]).toEqual(['child', token]);
    await claimRepair('child', 'heuristic-v1');
    expect(flat(query.mock.calls[1]![0])).toContain("AND repair_algorithm_version = 'heuristic-v1' AND COALESCE");
    await expect(claimRepair('child', 'heuristic-v3' as never)).rejects.toBeInstanceOf(AssetTargetError);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('reconciles every version and returns each row\'s own version (OC-11: a refine child only until its run exists)', async () => {
    const { pendingRepairJobs } = await import('./db.js');
    query.mockResolvedValueOnce({ rowCount: 0, rows: [] }).mockResolvedValueOnce({ rows: [
      { id: 'one', product_id: 'product', repair_source_asset_id: 'source', repair_input_hash: hash, repair_algorithm_version: 'heuristic-v1' },
      { id: 'two', product_id: 'product', repair_source_asset_id: 'source', repair_input_hash: hash, repair_algorithm_version: 'heuristic-v2' },
      { id: 'three', product_id: 'product', repair_source_asset_id: 'source', repair_input_hash: hash, repair_algorithm_version: 'refine-v1' },
    ] });
    expect((await pendingRepairJobs(5)).map(job => [job.assetId, job.algorithmVersion])).toEqual([['one', 'heuristic-v1'], ['two', 'heuristic-v2'], ['three', 'refine-v1']]);
    const select = flat(query.mock.calls[1]![0]);
    expect(select).toContain("repair_algorithm_version IN ('heuristic-v1', 'heuristic-v2', 'refine-v1')");
    expect(select).toContain("(repair_algorithm_version <> 'refine-v1' OR NOT EXISTS (SELECT 1 FROM capture_refine_runs r WHERE r.child_asset_id = assets_3d.id))");
    expect(select).toMatch(/^SELECT id, product_id, repair_source_asset_id, repair_input_hash, repair_algorithm_version FROM/);
  });

  it('OC-11: a refine child is claimed only before its run exists; v1 and v2 claims keep their text', async () => {
    const { claimRepair } = await import('./db.js');
    query.mockResolvedValue({ rowCount: 1, rows: [{ id: 'child' }] });
    await claimRepair('child', 'refine-v1');
    expect(flat(query.mock.calls.at(-1)![0])).toContain("AND repair_algorithm_version = 'refine-v1' AND COALESCE((repair_metadata->>'attempt')::int, 0) < 2 AND NOT EXISTS (SELECT 1 FROM capture_refine_runs r WHERE r.child_asset_id = assets_3d.id)");
    await claimRepair('child', 'heuristic-v2');
    expect(flat(query.mock.calls.at(-1)![0])).not.toContain('capture_refine_runs');
  });
});

describe('OC-25 (F3): capture evidence beside a root scan', () => {
  it('asks for a complete, live photo set of the asset and answers the EXISTS', async () => {
    const { hasCaptureEvidence } = await import('./db.js');
    query.mockResolvedValue({ rows: [{ ok: true }] });
    expect(await hasCaptureEvidence('asset')).toBe(true);
    const sql = String(query.mock.calls[0]![0]);
    for (const part of ['FROM capture_evidence', 'asset_id = $1', 'purged_at IS NULL', 'expires_at > now()', 'jsonb_array_length(frames) = frame_count']) expect(sql).toContain(part);
    expect(query.mock.calls[0]![1]).toEqual(['asset']);
    query.mockResolvedValue({ rows: [{ ok: false }] });
    expect(await hasCaptureEvidence('asset')).toBe(false);
  });
});
