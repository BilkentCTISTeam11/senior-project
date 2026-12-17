import type { AssetJob } from '@keyif/jobs';
import type { Queue } from 'bullmq';
import type { Request } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';
import type { AppConfigService } from '../config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import type { TenantService } from '../tenancy/tenant.service';
import { UPLOAD_ENQUEUE_REFUSAL } from './asset-intake';
import { listingOf, SIZE_CHECK_LEGACY_LONGEST_MS, sizeCheckRunning, sizeOnlyRejection, sizeRecheckBlock } from './size-recheck';
import { RECHECK_ENQUEUE_REFUSAL, RECHECK_ENQUEUE_REFUSAL_OWN, RECHECK_REFUSAL_SENTENCE_READ, VendorAssetsController } from './vendor-assets.controller';

/** OC-00 rule 28 (b): re-checking a scan turned down for its size alone against the corrected listed size. */
const RAW = 'products/p/raw/m0abc-0123456789ab.usdz';
const sizeOnly = (listing = '1.00 × 1.00 × 1.80') => JSON.stringify({ issues: [{ code: 'SCALE_MISMATCH', params: { model: '0.50 × 0.50 × 0.90', listing, units: 0 } }], text: 'x' });
const FACTS = { schemaVersion: 1, userCompletedScanPass: false, shotsTaken: 84, scanPasses: 1, completedScanPasses: 0 };

interface Asset {
  id: string; productId: string; version: number; tier: string; sourceFormat: string; status: string; reviewedAt: Date | null; repairSourceAssetId: string | null;
  rawObjectKey: string | null; rejectionReason: string | null; repairMetadata: unknown; captureFacts: unknown; fileSize: number | null; isCurrent: boolean;
  updatedAt?: Date | null;
}
/** The worker's RUNNING mark (review M3), ended at the latest at `until` (by default 20 minutes from now). */
const runningMark = (until = new Date(Date.now() + 20 * 60_000)) => ({ sizeCheck: 'RUNNING', sizeCheckAt: new Date().toISOString(), sizeCheckUntil: until.toISOString() });
const rootScan = (over: Partial<Asset> = {}): Asset => ({
  id: 'root', productId: 'p', version: 1, tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'USDZ', status: 'REJECTED', reviewedAt: null, repairSourceAssetId: null,
  rawObjectKey: RAW, rejectionReason: sizeOnly(), repairMetadata: { sizeCheck: 'NO_REPAIR' }, captureFacts: FACTS, fileSize: 2_000_000, isCurrent: false, ...over,
});
/** The listed size now: corrected from 1.00 × 1.00 × 1.80 to the chair's. */
const CORRECTED = { width: 0.5, depth: 0.5, height: 0.9 };

describe('sizeRecheckBlock: the one rule', () => {
  it('allows a root scan the worker turned down for its size alone, once the listed size differs from the one it was checked against', () => {
    expect(sizeRecheckBlock(rootScan(), CORRECTED, [])).toBeNull();
  });
  it.each([
    ['an admin\'s rejection (final)', { reviewedAt: new Date() }],
    ['a rejection with another issue too', { rejectionReason: JSON.stringify({ issues: [{ code: 'SCALE_MISMATCH', params: { listing: '1.00 × 1.00 × 1.80' } }, { code: 'TRIANGLES_OVER_BUDGET' }] }) }],
    ['another issue alone', { rejectionReason: JSON.stringify({ issues: [{ code: 'TRIANGLES_OVER_BUDGET' }] }) }],
    ['an admin\'s free text', { rejectionReason: 'Size is off' }],
    ['a version in review', { status: 'ADMIN_REVIEW' }],
    ['a failed version', { status: 'FAILED' }],
    ['a repair child', { repairSourceAssetId: 'parent' }],
    ['a photo model', { tier: 'TIER3_PHOTO_MODEL' }],
    ['a placeholder', { tier: 'TIER2_PARAMETRIC', sourceFormat: 'GENERATED' }],
  ] as [string, Partial<Asset>][])('NOT_A_SIZE_REJECTION for %s', (_case, over) => {
    expect(sizeRecheckBlock(rootScan(over), CORRECTED, [])).toBe('NOT_A_SIZE_REJECTION');
  });
  it('CHECK_RUNNING while the size check for partial scans may still make a child', () => {
    expect(sizeRecheckBlock(rootScan({ repairMetadata: runningMark() }), CORRECTED, [])).toBe('CHECK_RUNNING');
  });
  it('review M3: a RUNNING mark past its own time no longer blocks (a crash or a failed end write left it)', () => {
    const now = new Date('2026-11-16T12:00:00Z');
    expect(sizeRecheckBlock(rootScan({ repairMetadata: runningMark(new Date('2026-11-16T12:00:01Z')) }), CORRECTED, [], now)).toBe('CHECK_RUNNING');
    expect(sizeRecheckBlock(rootScan({ repairMetadata: runningMark(new Date('2026-11-16T11:59:59Z')) }), CORRECTED, [], now)).toBeNull();
    // A mark without its time (a worker before M3): from the row's last update, with the worker's default longest check.
    expect(sizeRecheckBlock(rootScan({ repairMetadata: { sizeCheck: 'RUNNING' }, updatedAt: new Date(now.getTime() - SIZE_CHECK_LEGACY_LONGEST_MS + 1000) }), CORRECTED, [], now)).toBe('CHECK_RUNNING');
    expect(sizeRecheckBlock(rootScan({ repairMetadata: { sizeCheck: 'RUNNING' }, updatedAt: new Date(now.getTime() - SIZE_CHECK_LEGACY_LONGEST_MS) }), CORRECTED, [], now)).toBeNull();
    expect(sizeCheckRunning({ repairMetadata: { sizeCheck: 'RUNNING' } }, now)).toBe(false);
  });
  it('review M4: CHILD_DECIDED once a repair child of this root was approved or rejected by an admin; BUSY while one is on its way or in review', () => {
    const child = (status: string, reviewedAt: Date | null = null, version = 2) => [{ id: 'child', version, status, rawObjectKey: RAW, repairSourceAssetId: 'root', reviewedAt }];
    expect(sizeRecheckBlock(rootScan(), CORRECTED, child('VALIDATED', new Date()))).toBe('CHILD_DECIDED');
    expect(sizeRecheckBlock(rootScan(), CORRECTED, child('REJECTED', new Date()))).toBe('CHILD_DECIDED');
    // Whatever its version number: a child is this scan's, not a newer upload.
    expect(sizeRecheckBlock(rootScan({ version: 3 }), CORRECTED, child('VALIDATED', new Date(), 2))).toBe('CHILD_DECIDED');
    for (const status of ['PENDING', 'CONVERTING', 'VALIDATING', 'ADMIN_REVIEW']) expect(sizeRecheckBlock(rootScan({ version: 3 }), CORRECTED, child(status, null, 2))).toBe('BUSY');
    // A child the worker turned down or that failed decided nothing; a child of another root is not this one's.
    expect(sizeRecheckBlock(rootScan(), CORRECTED, child('REJECTED'))).toBeNull();
    expect(sizeRecheckBlock(rootScan(), CORRECTED, child('FAILED'))).toBeNull();
    expect(sizeRecheckBlock(rootScan(), CORRECTED, [{ id: 'c', version: 0, status: 'VALIDATED', rawObjectKey: 'x', repairSourceAssetId: 'another', reviewedAt: new Date() }])).toBeNull();
  });
  it('FILE_GONE without a stored raw file', () => {
    expect(sizeRecheckBlock(rootScan({ rawObjectKey: null }), CORRECTED, [])).toBe('FILE_GONE');
  });
  it('SIZE_UNCHANGED while the listing is still the one the rejection names, or the rejection names none', () => {
    expect(sizeRecheckBlock(rootScan(), { width: 1, depth: 1, height: 1.8 }, [])).toBe('SIZE_UNCHANGED');
    // A change below the worker's two decimals is not a change of what it checks against.
    expect(sizeRecheckBlock(rootScan(), { width: 1.001, depth: 1, height: 1.8 }, [])).toBe('SIZE_UNCHANGED');
    expect(sizeRecheckBlock(rootScan({ rejectionReason: JSON.stringify({ issues: [{ code: 'SCALE_MISMATCH', params: {} }] }) }), CORRECTED, [])).toBe('SIZE_UNCHANGED');
  });
  it('BUSY while a newer version of the product is on its way or in review; an older or finished one does not count', () => {
    const versions = (status: string, version: number) => [{ id: 'root', version: 1, status: 'REJECTED' }, { id: 'other', version, status }];
    for (const status of ['PENDING', 'CONVERTING', 'VALIDATING', 'ADMIN_REVIEW']) expect(sizeRecheckBlock(rootScan(), CORRECTED, versions(status, 2))).toBe('BUSY');
    for (const status of ['VALIDATED', 'REJECTED', 'FAILED']) expect(sizeRecheckBlock(rootScan(), CORRECTED, versions(status, 2))).toBeNull();
    expect(sizeRecheckBlock(rootScan({ version: 3 }), CORRECTED, versions('ADMIN_REVIEW', 2))).toBeNull();
  });
  it('SUPERSEDED once a newer root from the same raw file was checked (rejected again or approved); a failed one (refused enqueue) does not count', () => {
    const recheck = (status: string) => [{ id: 'root', version: 1, status: 'REJECTED', rawObjectKey: RAW, repairSourceAssetId: null }, { id: 'v2', version: 2, status, rawObjectKey: RAW, repairSourceAssetId: null }];
    expect(sizeRecheckBlock(rootScan(), CORRECTED, recheck('REJECTED'))).toBe('SUPERSEDED');
    expect(sizeRecheckBlock(rootScan(), CORRECTED, recheck('VALIDATED'))).toBe('SUPERSEDED');
    expect(sizeRecheckBlock(rootScan(), CORRECTED, recheck('FAILED'))).toBeNull();
    // Another file, or a repair child sharing the key, is not a check of this scan.
    expect(sizeRecheckBlock(rootScan(), CORRECTED, [{ id: 'v2', version: 2, status: 'REJECTED', rawObjectKey: 'products/p/raw/x-0123456789ff.glb', repairSourceAssetId: null }])).toBeNull();
    expect(sizeRecheckBlock(rootScan(), CORRECTED, [{ id: 'c', version: 2, status: 'REJECTED', rawObjectKey: RAW, repairSourceAssetId: 'root' }])).toBeNull();
  });
  it('reads the listing the worker wrote (`glb.ts` fmt: metres, two decimals)', () => {
    expect(listingOf({ width: 1, depth: 0.5, height: 1.805 })).toBe('1.00 × 0.50 × 1.80');
    expect(sizeOnlyRejection(sizeOnly('0.60 × 0.55 × 0.95'))).toEqual({ listing: '0.60 × 0.55 × 0.95' });
  });
});

/**
 * The statements the action may send, normalised, each with exactly its own conditions and lock clauses (review: a harness
 * that applied a filter itself would pass with the guard removed from the SQL). Any other text fails the test.
 */
const SQL = {
  lockProduct: 'SELECT kind FROM products WHERE id = ? FOR UPDATE',
  standing: 'SELECT v.status::text AS status, EXISTS (SELECT 1 FROM vendor_members m WHERE m.vendor_id = v.id AND m.user_id = ?) AS member FROM vendor_profiles v WHERE v.id = ?',
  lockAsset: 'SELECT id FROM assets_3d WHERE id = ? AND product_id = ? FOR UPDATE',
  move: "UPDATE capture_evidence SET asset_id = ? WHERE asset_id IN (?) AND product_id = ? AND purpose = 'SCAN_FRAMES' AND purged_at IS NULL AND expires_at > now()",
  keepNewest: "UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', now())) WHERE asset_id = ? AND purpose = 'SCAN_FRAMES' AND purged_at IS NULL AND expires_at > now() "
    + "AND id <> (SELECT n.id FROM capture_evidence n WHERE n.asset_id = ? AND n.purpose = 'SCAN_FRAMES' AND n.purged_at IS NULL AND n.expires_at > now() ORDER BY n.created_at DESC, n.id DESC LIMIT 1)",
} as const;
const sqlOf = (strings: TemplateStringsArray) => strings.join('?').replace(/\s+/g, ' ').trim();

interface EvSet { id: string; assetId: string; productId: string; purpose: string; live: boolean; purged: boolean; createdAt: number }
/** An in-memory product with its versions and scan-frame sets, and the calls the action makes. */
function harness(options: { assets?: Asset[]; size?: typeof CORRECTED; exists?: boolean; queueFails?: boolean; standing?: { status: string; member: boolean } } = {}) {
  const assets: Asset[] = options.assets ?? [rootScan()];
  const evidence: EvSet[] = [
    { id: 'set-root', assetId: 'root', productId: 'p', purpose: 'SCAN_FRAMES', live: true, purged: false, createdAt: 2 },
    { id: 'set-old', assetId: 'root', productId: 'p', purpose: 'SCAN_FRAMES', live: false, purged: false, createdAt: 1 },
    { id: 'set-purged', assetId: 'root', productId: 'p', purpose: 'SCAN_FRAMES', live: true, purged: true, createdAt: 1 },
    // Neither another root's set nor a set of another product (an id that cannot be this product's) moves.
    { id: 'set-other', assetId: 'other-root', productId: 'p', purpose: 'SCAN_FRAMES', live: true, purged: false, createdAt: 3 },
    { id: 'set-foreign', assetId: 'root', productId: 'another-product', purpose: 'SCAN_FRAMES', live: true, purged: false, createdAt: 3 },
  ];
  const size = { ...(options.size ?? CORRECTED) };
  // The size is read live, so that a test can correct it between calls.
  const product = { id: 'p', kind: 'OBJECT', vendorId: 'v', name: 'Chair', get width() { return size.width; }, get depth() { return size.depth; }, get height() { return size.height; } };
  const standing = { status: 'APPROVED', member: true, ...options.standing };
  const calls: string[] = [];
  let n = 0;
  const liveScanSet = (set: EvSet) => set.purpose === 'SCAN_FRAMES' && !set.purged && set.live;
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = sqlOf(strings);
      if (sql === SQL.lockProduct) { calls.push('lock product'); return values[0] === 'p' ? [{ kind: 'OBJECT' }] : []; }
      if (sql === SQL.standing) {
        calls.push('standing');
        expect(values).toEqual(['u', 'v']);
        return [standing];
      }
      if (sql === SQL.lockAsset) {
        calls.push('lock asset');
        return assets.filter((asset) => asset.id === values[0] && asset.productId === values[1]).map(({ id }) => ({ id }));
      }
      throw new Error(`unexpected query: ${sql}`);
    }),
    $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = sqlOf(strings);
      if (sql === SQL.move) {
        calls.push('move evidence');
        const [target, roots, productId] = values as [string, { values: string[] }, string];
        const hit = evidence.filter((set) => liveScanSet(set) && roots.values.includes(set.assetId) && set.productId === productId);
        hit.forEach((set) => { set.assetId = target; });
        return hit.length;
      }
      if (sql === SQL.keepNewest) {
        calls.push('keep newest');
        const [target, again] = values as [string, string];
        expect(again).toBe(target);
        const held = evidence.filter((set) => liveScanSet(set) && set.assetId === target).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
        held.slice(1).forEach((set) => { set.live = false; });
        return Math.max(0, held.length - 1);
      }
      throw new Error(`unexpected statement: ${sql}`);
    }),
    product: { findUniqueOrThrow: vi.fn(async () => ({ ...size })) },
    asset3D: {
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => ({ ...assets.find((asset) => asset.id === where.id)! })),
      findMany: vi.fn(async () => assets.map((asset) => ({ ...asset }))),
      aggregate: vi.fn(async () => ({ _max: { version: Math.max(...assets.map((asset) => asset.version)) } })),
      create: vi.fn(async ({ data }: { data: Partial<Asset> }) => {
        calls.push('create');
        const created = { reviewedAt: null, repairSourceAssetId: null, rejectionReason: null, repairMetadata: null, captureFacts: null, fileSize: null, isCurrent: false, ...data, id: `new-${++n}` } as Asset;
        assets.push(created);
        return created;
      }),
    },
  };
  const prisma = {
    product: { findFirst: vi.fn(async () => product) },
    asset3D: {
      count: vi.fn(async () => 0),
      findFirst: vi.fn(async ({ where }: { where: { id?: string; repairSourceAssetId?: string } }) => (where.id ? assets.find((asset) => asset.id === where.id) ?? null : null)),
      findMany: vi.fn(async () => assets.map((asset) => ({ ...asset }))),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; status: string }; data: Partial<Asset> }) => {
        const hit = assets.filter((asset) => asset.id === where.id && asset.status === where.status);
        hit.forEach((asset) => Object.assign(asset, data));
        return { count: hit.length };
      }),
    },
    $transaction: vi.fn(async (run: (client: typeof tx) => Promise<unknown>) => { calls.push('begin'); const result = await run(tx); calls.push('commit'); return result; }),
  };
  const storage = { exists: vi.fn(async () => options.exists ?? true), presignReviewGet: vi.fn() };
  const queue = { add: vi.fn(async () => { if (options.queueFails) throw new Error('redis down'); calls.push('enqueue'); }) };
  const audit = { record: vi.fn(async (_entry: unknown, client?: unknown) => { calls.push(client === tx ? 'audit (tx)' : 'audit (outside)'); }) };
  const tenant = { assertOwned: vi.fn(async () => product) };
  const controller = new VendorAssetsController(prisma as unknown as PrismaService, tenant as unknown as TenantService, storage as unknown as StorageService,
    { assetBudget: {} } as unknown as AppConfigService, queue as unknown as Queue<AssetJob>, audit as unknown as AuditService);
  const status = vi.fn();
  const req = { method: 'POST', originalUrl: '/', res: { status } } as unknown as Request;
  const recheck = (assetId = 'root') => controller.sizeRecheck('v', 'p', assetId, { id: 'u' } as AuthUser, req);
  return { controller, recheck, assets, evidence, calls, queue, audit, storage, status, size, req, tx };
}

describe('POST vendor/products/:productId/assets/:assetId/size-recheck', () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => { h = harness(); });

  it('makes the next version from the same stored file, with the capture facts, moves the live scan frames to it, audits, and runs the normal pipeline at the current size', async () => {
    const result = await h.recheck();
    expect(result).toMatchObject({ id: 'new-1', version: 2, status: 'PENDING', created: true, tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'USDZ', rawObjectKey: RAW, captureFacts: FACTS });
    // Not the upload's file size: the phone finds its own upload by it.
    expect(h.assets.find((asset) => asset.id === 'new-1')!.fileSize).toBeNull();
    expect(h.calls).toEqual(['begin', 'lock product', 'standing', 'lock asset', 'create', 'move evidence', 'keep newest', 'audit (tx)', 'commit', 'enqueue']);
    // The live set goes with the scan; an expired one, a purged one, another scan's and another product's stay where they are.
    expect(h.evidence.map((set) => [set.id, set.assetId])).toEqual([['set-root', 'new-1'], ['set-old', 'root'], ['set-purged', 'root'], ['set-other', 'other-root'], ['set-foreign', 'root']]);
    expect(h.evidence.find((set) => set.id === 'set-root')!.live).toBe(true);
    expect(h.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'asset.size_recheck', targetId: 'new-1', actorId: 'u',
      metadata: expect.objectContaining({ fromAssetId: 'root', listing: '1.00 × 1.00 × 1.80', size: '0.50 × 0.50 × 0.90', evidenceSetsMoved: 1, evidenceSetsExpired: 0 }) }), h.tx);
    expect(h.queue.add).toHaveBeenCalledWith('process-asset', { type: 'process-asset', assetId: 'new-1', productId: 'p', rawObjectKey: RAW, sourceFormat: 'USDZ', declared: CORRECTED }, expect.objectContaining({ jobId: 'asset-new-1' }));
    expect(h.status).not.toHaveBeenCalled(); // 202 from the route's own code
    // The old version is left as it was.
    expect(h.assets.find((asset) => asset.id === 'root')).toMatchObject({ status: 'REJECTED', rawObjectKey: RAW });
  });

  it('is idempotent against a double click: the repeat answers the version still on its way, writes nothing and queues nothing', async () => {
    await h.recheck();
    h.calls.length = 0;
    const repeat = await h.recheck();
    expect(repeat).toMatchObject({ id: 'new-1', created: false });
    expect(h.calls).toEqual(['begin', 'lock product', 'standing', 'lock asset', 'commit']);
    expect(h.status).not.toHaveBeenCalled(); // 202 as well; `created` tells the two apart
    expect(h.assets).toHaveLength(2);
    expect(h.audit.record).toHaveBeenCalledTimes(1);
    expect(h.queue.add).toHaveBeenCalledTimes(1);
  });

  it('after the made version is done (rejected again), a further re-check needs a size that differs from the old rejection, and takes the frames from it', async () => {
    await h.recheck();
    Object.assign(h.assets.find((asset) => asset.id === 'new-1')!, { status: 'REJECTED', rejectionReason: sizeOnly('0.50 × 0.50 × 0.90') });
    // The re-checked version names the corrected size; correcting it once more allows its own re-check.
    Object.assign(h.size, { width: 0.55 });
    // The old version is superseded by that check: it offers nothing and its re-check is refused.
    const list = await h.controller.list('v', 'p', { id: 'u' } as AuthUser, { method: 'GET', originalUrl: '/' } as Request);
    expect(list.assets.map((asset) => [asset.id, asset.sizeRecheck])).toEqual([['root', false], ['new-1', true]]);
    await expect(h.recheck('root')).rejects.toMatchObject({ status: 409, response: { code: 'ASSET_RECHECK_NOT_ALLOWED', details: { reason: 'SUPERSEDED' } } });
    const again = await h.recheck('new-1');
    expect(again).toMatchObject({ id: 'new-2', version: 3, created: true });
    expect(h.evidence.find((set) => set.id === 'set-root')!.assetId).toBe('new-2');
  });

  it.each([
    ['an admin\'s rejection', { reviewedAt: new Date() }, 'ASSET_RECHECK_NOT_ALLOWED', 'NOT_A_SIZE_REJECTION'],
    ['another issue as well', { rejectionReason: JSON.stringify({ issues: [{ code: 'SCALE_MISMATCH', params: { listing: '1.00 × 1.00 × 1.80' } }, { code: 'FILE_OVER_BUDGET' }] }) }, 'ASSET_RECHECK_NOT_ALLOWED', 'NOT_A_SIZE_REJECTION'],
    ['the size check still running', { repairMetadata: runningMark() }, 'ASSET_RECHECK_NOT_ALLOWED', 'CHECK_RUNNING'],
    ['no raw file', { rawObjectKey: null }, 'ASSET_RECHECK_FILE_GONE', undefined],
  ] as [string, Partial<Asset>, string, string | undefined][])('409 for %s; nothing is written or queued', async (_case, over, code, reason) => {
    h = harness({ assets: [rootScan(over)] });
    await expect(h.recheck()).rejects.toMatchObject({ status: 409, response: { code, ...(reason ? { details: { reason } } : {}) } });
    expect(h.calls).not.toContain('create');
    expect(h.calls).not.toContain('move evidence');
    expect(h.queue.add).not.toHaveBeenCalled();
    expect(h.audit.record).not.toHaveBeenCalled();
  });

  it('409 SIZE_UNCHANGED while the listing is the one the scan was checked against', async () => {
    h = harness({ size: { width: 1, depth: 1, height: 1.8 } });
    await expect(h.recheck()).rejects.toMatchObject({ status: 409, response: { code: 'ASSET_RECHECK_NOT_ALLOWED', details: { reason: 'SIZE_UNCHANGED' } } });
    expect(h.calls).not.toContain('create');
  });

  it('409 ASSET_RECHECK_BUSY while a newer version (another upload) is on its way or in review', async () => {
    h = harness({ assets: [rootScan(), rootScan({ id: 'upload-2', version: 2, status: 'ADMIN_REVIEW', rawObjectKey: 'products/p/raw/m0abd-0123456789ac.glb', rejectionReason: null })] });
    await expect(h.recheck()).rejects.toMatchObject({ status: 409, response: { code: 'ASSET_RECHECK_BUSY' } });
    expect(h.calls).not.toContain('create');
  });

  it('409 ASSET_RECHECK_FILE_GONE when the stored object is gone, before any transaction', async () => {
    h = harness({ exists: false });
    await expect(h.recheck()).rejects.toMatchObject({ status: 409, response: { code: 'ASSET_RECHECK_FILE_GONE' } });
    expect(h.calls).toEqual([]);
    expect(h.storage.exists).toHaveBeenCalledWith(RAW);
  });

  it('404 for a version of another product', async () => {
    await expect(h.recheck('missing')).rejects.toMatchObject({ status: 404 });
  });

  it('a refused enqueue fails the new version, answers 503 and is audited after the re-check (review m3); the old version can start it again', async () => {
    h = harness({ queueFails: true });
    await expect(h.recheck()).rejects.toMatchObject({ status: 503, response: { code: 'QUEUE_UNAVAILABLE', message: RECHECK_ENQUEUE_REFUSAL.message } });
    expect(h.assets.find((asset) => asset.id === 'new-1')).toMatchObject({ status: 'FAILED', rejectionReason: RECHECK_ENQUEUE_REFUSAL.reason });
    expect(sizeRecheckBlock(h.assets[0]!, CORRECTED, h.assets)).toBeNull();
    expect(h.audit.record.mock.calls.map(([entry]) => (entry as { action: string }).action)).toEqual(['asset.size_recheck', 'asset.size_recheck_failed']);
    expect(h.audit.record).toHaveBeenLastCalledWith(expect.objectContaining({ targetId: 'new-1', metadata: expect.objectContaining({ fromAssetId: 'root', reason: 'QUEUE_UNAVAILABLE' }) }));
    expect(h.calls.slice(-1)).toEqual(['audit (outside)']);
  });

  it('OC-00 rule 31: the owner has read the re-check\'s own refusal sentence, so the failed version carries it, not the upload\'s', async () => {
    // released by the owner 2026-11-16 (plan rule 31)
    expect(RECHECK_REFUSAL_SENTENCE_READ).toBe(true);
    expect(RECHECK_ENQUEUE_REFUSAL).toEqual(RECHECK_ENQUEUE_REFUSAL_OWN);
    expect(RECHECK_ENQUEUE_REFUSAL.reason).toBe('Kuyruğa eklenemedi; yeniden kontrolü biraz sonra tekrar başlatın.');
    expect(RECHECK_ENQUEUE_REFUSAL.reason).not.toBe(UPLOAD_ENQUEUE_REFUSAL.reason);
    h = harness({ queueFails: true });
    await expect(h.recheck()).rejects.toMatchObject({ status: 503, response: { code: 'QUEUE_UNAVAILABLE', message: 'The 3D queue is unavailable; start the re-check again later.' } });
    expect(h.assets.find((asset) => asset.id === 'new-1')).toMatchObject({ status: 'FAILED', rejectionReason: 'Kuyruğa eklenemedi; yeniden kontrolü biraz sonra tekrar başlatın.' });
  });

  it('review M1: two re-checks after a refused enqueue leave one live set on the scan, the newest', async () => {
    h = harness({ queueFails: true });
    // 1. The first re-check moves the scan's set to v2, whose job the queue refuses (FAILED).
    await expect(h.recheck()).rejects.toMatchObject({ status: 503 });
    expect(h.evidence.find((set) => set.id === 'set-root')!.assetId).toBe('new-1');
    // 2. The phone's late frames land on v1: the upload passes a FAILED version over (`newestScanRoot`).
    h.evidence.push({ id: 'set-late', assetId: 'root', productId: 'p', purpose: 'SCAN_FRAMES', live: true, purged: false, createdAt: 9 });
    // 3. The vendor starts it again from v1 (a FAILED version does not supersede): both sets move, only the newest stays live.
    h.queue.add.mockImplementation(async () => { h.calls.push('enqueue'); });
    await expect(h.recheck()).resolves.toMatchObject({ id: 'new-2', version: 3, created: true });
    const onV3 = h.evidence.filter((set) => set.assetId === 'new-2');
    expect(onV3.map((set) => [set.id, set.live])).toEqual([['set-root', false], ['set-late', true]]);
    expect(h.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'asset.size_recheck', targetId: 'new-2',
      metadata: expect.objectContaining({ evidenceSetsMoved: 2, evidenceSetsExpired: 1 }) }), h.tx);
  });

  it('review M4: 409 CHILD_DECIDED once a repair child of the scan was approved or rejected by an admin; BUSY while one is in review', async () => {
    const child = (over: Partial<Asset>) => rootScan({ id: 'child', version: 2, repairSourceAssetId: 'root', status: 'ADMIN_REVIEW', rejectionReason: null, ...over });
    h = harness({ assets: [rootScan(), child({ status: 'VALIDATED', reviewedAt: new Date() })] });
    await expect(h.recheck()).rejects.toMatchObject({ status: 409, response: { code: 'ASSET_RECHECK_NOT_ALLOWED', details: { reason: 'CHILD_DECIDED' } } });
    h = harness({ assets: [rootScan(), child({ status: 'REJECTED', reviewedAt: new Date() })] });
    await expect(h.recheck()).rejects.toMatchObject({ status: 409, response: { code: 'ASSET_RECHECK_NOT_ALLOWED', details: { reason: 'CHILD_DECIDED' } } });
    expect((await h.controller.one('v', 'p', 'root', { id: 'u' } as AuthUser, { method: 'GET', originalUrl: '/' } as Request)).sizeRecheck).toBe(false);
    h = harness({ assets: [rootScan(), child({})] });
    await expect(h.recheck()).rejects.toMatchObject({ status: 409, response: { code: 'ASSET_RECHECK_BUSY' } });
    expect(h.calls).not.toContain('create');
  });

  it.each([
    ['removed from the team', { status: 'APPROVED', member: false }, 'VENDOR_MEMBERSHIP_ENDED'],
    ['of a vendor suspended since the guard ran', { status: 'SUSPENDED', member: true }, 'VENDOR_NOT_APPROVED'],
  ])('review m1: 403 for a caller %s, read again under the product lock; nothing is written or queued', async (_case, standing, code) => {
    h = harness({ standing });
    await expect(h.recheck()).rejects.toMatchObject({ status: 403, response: { code } });
    expect(h.calls).toEqual(['begin', 'lock product', 'standing']);
    expect(h.queue.add).not.toHaveBeenCalled();
    expect(h.audit.record).not.toHaveBeenCalled();
  });

  it('review M3: a RUNNING mark left past its own time does not block the re-check', async () => {
    h = harness({ assets: [rootScan({ repairMetadata: runningMark(new Date(Date.now() - 1000)) })] });
    await expect(h.recheck()).resolves.toMatchObject({ created: true });
  });

  it('the asset routes say whether a version can be re-checked (`sizeRecheck`)', async () => {
    h = harness({ assets: [rootScan(), rootScan({ id: 'admin', version: 2, reviewedAt: new Date(), rawObjectKey: 'products/p/raw/m0abd-0123456789ac.glb' })] });
    const list = await h.controller.list('v', 'p', { id: 'u' } as AuthUser, { method: 'GET', originalUrl: '/' } as Request);
    expect(list.assets.map((asset) => [asset.id, asset.sizeRecheck])).toEqual([['root', true], ['admin', false]]);
    const one = await h.controller.one('v', 'p', 'root', { id: 'u' } as AuthUser, { method: 'GET', originalUrl: '/' } as Request);
    expect(one.sizeRecheck).toBe(true);
    const busy = harness({ assets: [rootScan(), rootScan({ id: 'upload-2', version: 2, status: 'PENDING', rejectionReason: null })] });
    expect((await busy.controller.one('v', 'p', 'root', { id: 'u' } as AuthUser, { method: 'GET', originalUrl: '/' } as Request)).sizeRecheck).toBe(false);
  });
});
