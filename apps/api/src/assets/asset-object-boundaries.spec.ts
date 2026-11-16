import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';
import type { Queue } from 'bullmq';
import type { AssetJob } from '@keyif/jobs';
import { VendorAssetsController } from './vendor-assets.controller';
import { VendorModelRequestsController } from '../vendor/vendor-model-requests.controller';
import { AdminAssetsController } from '../admin/admin-assets.controller';
import { AdminModelRequestsController } from '../admin/admin-model-requests.controller';
import { AdminCostsController } from '../admin/admin-costs.controller';
import { PrismaService } from '../prisma/prisma.service';
import { TenantService } from '../tenancy/tenant.service';
import { StorageService } from '../storage/storage.service';
import { AppConfigService } from '../config/app-config.service';
import { SettingsService } from '../settings/settings.service';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';

// Deliberately synthetic rows: the closed DB gate is never relaxed by these tests.
// Late unsupported-kind changes below are defensive adapter scenarios: the 03a trigger makes stored kind immutable.
type Row = Record<string, unknown>;
type Query = { where?: Row; select?: Row; include?: Row; data?: Row; take?: number; skip?: number };
const object = (id = 'p'): Row => ({ id, vendorId: 'v', kind: 'OBJECT', name: id, slug: id, width: 1, depth: 2, height: 3, anchorType: 'FLOOR', status: 'DRAFT', deletedAt: null, images: [] });
const model = (id = 'a', productId = 'p'): Row => ({ id, productId, status: 'ADMIN_REVIEW', version: 1, tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'GLB', rawObjectKey: 'accepted/raw', glbObjectKey: 'accepted/glb', isCurrent: false, drapeVersion: null, rejectionReason: 'old reason', boundsWidth: 1, boundsDepth: 2, boundsHeight: 3, repairSourceAssetId: null });
const requestRow = (id = 'r', productId = 'p'): Row => ({ id, productId, vendorId: 'v', status: 'SUBMITTED', deliveredAssetId: null });
const user = { id: 'u' } as AuthUser;
const req = { method: 'POST', originalUrl: '/test', res: { status: vi.fn() } } as unknown as Request;
const file = { buffer: Buffer.from('glTFfixture'), originalname: 'test.glb', mimetype: 'model/gltf-binary', size: 11 } as Express.Multer.File;

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, expected]) => {
    const value = row[key];
    if (expected && typeof expected === 'object' && !(expected instanceof Date)) {
      const condition = expected as Row;
      if ('in' in condition) return (condition.in as unknown[]).includes(value);
      if ('not' in condition) return value !== condition.not;
      if ('gte' in condition || 'lt' in condition) return true; // These tests do not model calendar accounting.
      return !!value && matches(value as Row, condition);
    }
    return value === expected;
  });
}
function project(row: Row, query: Query): Row {
  if (!query.select && !query.include) { const { product: _product, ...scalar } = row; return scalar; }
  const result: Row = query.select ? {} : { ...row };
  for (const [key, selection] of Object.entries(query.select ?? query.include ?? {})) {
    if (selection === true) result[key] = row[key];
    else if (row[key] && selection) result[key] = Array.isArray(row[key])
      ? (row[key] as Row[]).map(item => project(item, selection as Query))
      : project(row[key] as Row, selection as Query);
  }
  return result;
}
function fixture() {
  const products = [object()]; const assets = [model()]; const requests = [requestRow()];
  const audits: Row[] = []; const tenantLogs: Row[] = [];
  const effects: string[] = [];
  const operations: string[] = [];
  let onProductLock: (() => void) | undefined;
  let beforeClaim: (() => void) | undefined;
  let locked: Row | undefined;
  const attach = (row: Row): Row => ({ ...row, product: products.find(p => p.id === row.productId) });
  function repository(rows: Row[], resource: string) {
    const read = (q: Query) => rows.map(attach).filter(r => matches(r, q.where));
    return {
      findUnique: vi.fn(async (q: Query) => { const row = read(q)[0]!; return row ? project(row, q) : null; }),
      findFirst: vi.fn(async (q: Query) => { const row = read(q)[0]!; return row ? project(row, q) : null; }),
      findUniqueOrThrow: vi.fn(async (q: Query) => { const row = read(q)[0]!; if (!row) throw Error('missing fixture'); return project(row, q); }),
      findMany: vi.fn(async (q: Query) => read(q).slice(q.skip ?? 0, q.take === undefined ? undefined : (q.skip ?? 0) + q.take).map(r => project(r, q))),
      count: vi.fn(async (q: Query) => read(q).length),
      updateMany: vi.fn(async (q: Query) => {
        operations.push(`${resource}.write`);
        const hook = beforeClaim; beforeClaim = undefined; hook?.();
        const selected = rows.filter(r => matches(attach(r), q.where));
        if (selected.length) effects.push(`${resource}.update`);
        selected.forEach(r => Object.assign(r, q.data)); return { count: selected.length };
      }),
      update: vi.fn(async (q: Query) => { const row = rows.find(r => matches(attach(r), q.where)); if (!row) throw Error('missing fixture'); effects.push(`${resource}.update`); Object.assign(row, q.data); return project(attach(row), q); }),
      create: vi.fn(async (q: Query) => { operations.push(`${resource}.create`); effects.push(`${resource}.create`); const row = { id: `new-${resource}`, ...q.data }; rows.push(row); return project(attach(row), q); }),
      groupBy: vi.fn(async () => []), aggregate: vi.fn(async (q: Query) => ({ _avg: { processingMs: null }, _max: { version: Math.max(0, ...read(q).map(row => Number(row.version ?? 0))) } })),
    };
  }
  const asset3D = repository(assets, 'asset'); const modelRequest = repository(requests, 'request');
  const prisma = {
    asset3D, modelRequest, product: repository(products, 'product'),
    productImage: { findFirst: vi.fn(async () => { effects.push('photo'); return null; }) },
    vendorProfile: { findUniqueOrThrow: vi.fn(async () => { effects.push('quota'); return { plan: { modelQuota: 10 } }; }) },
    tenantAccessLog: { create: vi.fn(async (q: Query) => { tenantLogs.push(q.data!); }) },
    interactionEvent: { count: vi.fn(async () => 3) }, vendorAiUsage: { count: vi.fn(async () => 2) },
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes('FROM products')) {
        operations.push('lock:product'); onProductLock?.();
        return products.filter(p => p.id === values[0]).map(p => ({ kind: p.kind }));
      }
      if (sql.includes('current_has_drape')) {
        // CV2-24 4c: the drape guard of a promotion (assertDrapePreserved); no drape metadata anywhere in these fixtures.
        operations.push('drape.guard');
        return [{ current_has_drape: false, target_has_drape: false }];
      }
      if (sql.includes('FROM assets_3d')) {
        operations.push('lock:asset');
        return assets.filter(a => a.id === values[0] && a.productId === values[1] && a.status === 'VALIDATED').map(a => ({ id: a.id }));
      }
      operations.push('lock:request');
      return [locked ?? { status: requests[0]!.status, product_id: requests[0]!.productId, delivered_asset_id: requests[0]!.deliveredAssetId }];
    }),
  };
  const transaction = async <T>(fn: ((tx: typeof prisma) => Promise<T>) | Promise<unknown>[]): Promise<T> => {
      const snapshot = structuredClone({ products, assets, requests, audits });
      try { return (typeof fn === 'function' ? await fn(prisma) : await Promise.all(fn)) as T; }
      catch (err) {
        for (const [rows, old] of [[products, snapshot.products], [assets, snapshot.assets], [requests, snapshot.requests], [audits, snapshot.audits]] as const) rows.splice(0, rows.length, ...old);
        throw err;
      }
    };
  const storage = { newKey: vi.fn((_prefix: string, _format: string) => 'new/staged-key'), put: vi.fn(async (_key: string, _buffer: Buffer, _type: string, _cache?: string) => { effects.push('put'); return 'url'; }), delete: vi.fn(async (_key: string) => undefined), presignGet: vi.fn(async (_key: string) => 'signed') };
  const queue = { add: vi.fn(async (_name: string, _job: AssetJob, _options: unknown) => { effects.push('queue'); }) };
  const audit = { record: vi.fn(async (entry: Row) => { audits.push(entry); }) };
  const settings = { all: vi.fn(async () => ({})) };
  const db = { ...prisma, $transaction: transaction } as unknown as PrismaService;
  const tenant = new TenantService(db);
  return {
    products, assets, requests, audits, effects, operations, tenantLogs, prisma, storage, queue, audit,
    onProductLock: (fn: () => void) => { onProductLock = fn; },
    race: (fn: () => void) => { beforeClaim = fn; }, lock: (row: Row) => { locked = row; },
    vendor: new VendorAssetsController(db, tenant, storage as unknown as StorageService, { assetBudget: { bytes: 10 } } as unknown as AppConfigService, queue as unknown as Queue<AssetJob>, audit as unknown as AuditService),
    vendorRequests: new VendorModelRequestsController(db, storage as unknown as StorageService, tenant),
    admin: new AdminAssetsController(db, audit as unknown as AuditService, storage as unknown as StorageService),
    adminRequests: new AdminModelRequestsController(db, audit as unknown as AuditService, storage as unknown as StorageService, queue as unknown as Queue<AssetJob>),
    costs: new AdminCostsController(db, settings as unknown as SettingsService, audit as unknown as AuditService, queue as unknown as Queue<AssetJob>, { monthlySpendMicroUsd: async () => 0n } as never, { ai: { monthlyBudgetMicroUsd: 0n } } as never),
  };
}
async function error(promise: Promise<unknown>, status: number, code: string, message?: string) {
  try { await promise; throw Error('Expected rejection'); }
  catch (err) {
    if (status === 404) expect(message).toBeDefined();
    expect(err).toMatchObject({ status, response: { code, ...(message ? { message } : {}) } });
  }
}
function assertDeliveryLock(f: ReturnType<typeof fixture>) {
  expect(f.prisma.$queryRaw).toHaveBeenCalledTimes(2);
  const calls = f.prisma.$queryRaw.mock.calls.map(call => call[0].join('?').replace(/\s+/g, ' ').trim());
  expect(calls[0]).toMatch(/^SELECT kind FROM products WHERE id = \? FOR UPDATE$/i);
  expect(calls[1]).toMatch(/^SELECT status, product_id, delivered_asset_id FROM model_requests WHERE id = \? FOR UPDATE$/i);
}
const pristine = (f: ReturnType<typeof fixture>) => {
  expect(f.effects).toEqual([]); expect(f.audits).toEqual([]);
  expect(f.storage.newKey).not.toHaveBeenCalled(); expect(f.storage.put).not.toHaveBeenCalled(); expect(f.storage.presignGet).not.toHaveBeenCalled(); expect(f.queue.add).not.toHaveBeenCalled();
};

describe('asset OBJECT boundaries: vendor paths and ordering', () => {
  it.each(['SURFACE', undefined])('rejects owned %s roots across all vendor asset handlers before effects', async kind => {
    // CV2-03r parity: a read of a non-OBJECT root stays a 404; a write on a SURFACE is a 400 (assets_3d_object_parent
    // would refuse it in the database), never a 500. A root without a known kind is a 404 for every handler.
    const get = { method: 'GET', originalUrl: '/test' } as unknown as Request;
    for (const [invoke, write] of [
      [(f: ReturnType<typeof fixture>) => f.vendor.list('v', 'p', user, get), false],
      [(f: ReturnType<typeof fixture>) => f.vendor.one('v', 'p', 'a', user, get), false],
      [(f: ReturnType<typeof fixture>) => f.vendor.makeCurrent('v', 'p', 'a', user, req), true],
      [(f: ReturnType<typeof fixture>) => f.vendor.upload('v', 'p', file, user, req), true],
      [(f: ReturnType<typeof fixture>) => f.vendor.parametric('v', 'p', {}, user, req), true],
    ] as const) {
      const f = fixture(); f.products[0]!.kind = kind;
      if (write && kind === 'SURFACE') await error(invoke(f), 400, 'SURFACE_SPEC_INVALID');
      else await error(invoke(f), 404, 'NOT_FOUND', 'Not found.');
      pristine(f);
    }
  });
  it('retains foreign-tenant audit before kind rejection for products and requests', async () => {
    for (const source of ['product', 'request']) {
      const f = fixture(); f.products[0]!.kind = 'SURFACE';
      await error(source === 'product' ? f.vendor.list('foreign', 'p', user, req) : f.vendorRequests.one('foreign', 'r', user, req), 404, 'NOT_FOUND', 'Not found.');
      expect(f.tenantLogs).toHaveLength(1); pristine(f);
    }
  });
  it('checks owned request identity before photo validation, open/quota reads or storage', async () => {
    const f = fixture(); f.products[0]!.kind = 'SURFACE';
    await error(f.vendorRequests.create('v', { productId: 'p' }, undefined, user, req), 400, 'PRODUCT_KIND_UNSUPPORTED');
    expect(f.prisma.modelRequest.count).not.toHaveBeenCalled(); pristine(f);
    await error(f.vendorRequests.one('v', 'r', user, req), 404, 'NOT_FOUND', 'Not found.');
    expect(f.tenantLogs).toEqual([]); pristine(f);
  });
  it('filters request list at source but leaves consumed quota all-commercial and one summary minimal', async () => {
    const f = fixture(); f.products.push({ ...object('surface'), kind: 'SURFACE' }); f.requests.unshift(requestRow('unsupported', 'surface'));
    const result = await f.vendorRequests.list('v'); expect(result.items.map(r => r.id)).toEqual(['r']); expect(result.quota.used).toBe(2);
    const one = await f.vendorRequests.one('v', 'r', user, req); expect(one.product).toEqual({ id: 'p', name: 'p', slug: 'p' });
    expect(f.prisma.modelRequest.count.mock.calls[0]![0]!.where).not.toHaveProperty('product');
  });
  it('keeps identity-only metadata and nested error contracts for malformed DRAFT OBJECTs', async () => {
    const f = fixture(); f.products[0]!.width = null;
    expect((await f.vendor.list('v', 'p', user, req)).assets).toHaveLength(1);
    await error(f.vendor.one('v', 'p', 'missing', user, req), 400, 'NOT_FOUND');
    await error(f.vendor.makeCurrent('v', 'p', 'a', user, req), 400, 'ASSET_NOT_VALIDATED');
    expect((await f.vendorRequests.one('v', 'r', user, req)).id).toBe('r');
    f.requests.length = 0;
    await error(f.vendorRequests.create('v', { productId: 'p' }, undefined, user, req), 400, 'PHOTOS_COUNT');
  });
  it('retains ordinary validated make-current and parametric job responses for non-ACTIVE OBJECTs', async () => {
    const f = fixture(); f.assets[0]!.status = 'VALIDATED';
    expect(await f.vendor.makeCurrent('v', 'p', 'a', user, req)).toMatchObject({ id: 'a', isCurrent: true });
    const generated = await f.vendor.parametric('v', 'p', { usePhoto: false }, user, req);
    expect(generated).toMatchObject({ sourceFormat: 'GENERATED', status: 'PENDING', version: 2 });
    expect(f.prisma.productImage.findFirst).not.toHaveBeenCalled();
    expect(f.queue.add.mock.calls[0]![1]).toMatchObject({ type: 'generate-parametric', anchorType: 'FLOOR', declared: { width: 1, depth: 2, height: 3 } });
  });
  it('preserves ordinary upload format, budget, declared dimensions and enqueue compensation', async () => {
    const f = fixture(); f.products[0]!.anchorType = null; f.products[0]!.width = 0;
    await error(f.vendor.upload('v', 'p', { ...file, originalname: 'x.unknown', buffer: Buffer.from('unknown') }, user, req), 400, 'ASSET_FORMAT');
    f.queue.add.mockRejectedValueOnce(Error('offline'));
    await error(f.vendor.upload('v', 'p', file, user, req), 503, 'QUEUE_UNAVAILABLE');
    expect(f.assets.find(a => a.id === 'new-asset')).toMatchObject({ status: 'FAILED', version: 2 });
    expect(f.queue.add.mock.calls[0]![1]!).toMatchObject({ declared: { width: 0, depth: 2, height: 3 } });
    expect((await f.vendor.list('v', 'p', user, req)).budget).toEqual({ bytes: 10 });
  });
});

describe('asset OBJECT boundaries: admin claims and enrichments', () => {
  it.each(['approve', 'reject'] as const)('%s claims and fallback distinguish unsupported 404 from supported conflict 409', async action => {
    for (const kind of ['SURFACE', undefined, 'OBJECT']) {
      const f = fixture(); f.products[0]!.kind = kind; f.assets[0]!.status = 'VALIDATED';
      await error(action === 'approve' ? f.admin.approve('a', user) : f.admin.reject('a', { reason: 'bad model' }, user), kind === 'OBJECT' ? 409 : 404, kind === 'OBJECT' ? 'ASSET_NOT_IN_REVIEW' : 'NOT_FOUND', kind === 'OBJECT' ? undefined : 'Asset not found.'); pristine(f);
    }
    const f = fixture(); f.race(() => { f.products[0]!.kind = 'SURFACE'; });
    await error(action === 'approve' ? f.admin.approve('a', user) : f.admin.reject('a', { reason: 'bad model' }, user), 404, 'NOT_FOUND', 'Asset not found.'); expect(f.audits).toEqual([]);
  });
  it('rolls approval back on unrelated linked request, and completes only same-parent IN_PROGRESS request', async () => {
    const f = fixture(); f.requests[0]! = { ...requestRow(), deliveredAssetId: 'a', productId: 'other', status: 'IN_PROGRESS' };
    f.assets.push({ ...model('current'), status: 'VALIDATED', isCurrent: true });
    await error(f.admin.approve('a', user), 404, 'NOT_FOUND', 'Asset not found.'); expect(f.assets[0]!.status).toBe('ADMIN_REVIEW'); expect(f.assets.find(a => a.id === 'current')?.isCurrent).toBe(true); expect(f.audits).toEqual([]);
    f.requests[0]!.productId = 'p'; f.products[0]!.width = null;
    const result = await f.admin.approve('a', user); expect(result.status).toBe('VALIDATED'); expect(result).not.toHaveProperty('product');
    expect(f.requests[0]!.status).toBe('DELIVERED'); expect(f.audits).toHaveLength(1);
    await error(f.admin.approve('a', user), 409, 'ASSET_NOT_IN_REVIEW');
  });
  it.each(['SURFACE', 'missing-kind', 'width', 'anchorType'])('detail rejects %s before history, request lookup or presign', async invalid => {
    const f = fixture(); if (invalid === 'SURFACE') f.products[0]!.kind = invalid; else if (invalid === 'missing-kind') delete f.products[0]!.kind; else f.products[0]![invalid] = null;
    await error(f.admin.detail('a'), 404, 'NOT_FOUND', 'Asset not found.'); pristine(f);
    expect(f.prisma.asset3D.findMany).not.toHaveBeenCalled(); expect(f.prisma.modelRequest.findUnique).not.toHaveBeenCalled();
  });
  it('detail omits unrelated request and strips internal kind/productId while retaining preview/comparison', async () => {
    const f = fixture(); f.requests[0]! = { ...requestRow(), deliveredAssetId: 'a', productId: 'other' };
    const detail = await f.admin.detail('a'); expect(detail.modelRequest).toBeNull(); expect(detail.product).not.toHaveProperty('kind'); expect(detail.previewUrl).toBe('signed'); expect(detail.comparison).not.toBeNull(); expect(detail).not.toHaveProperty('rawObjectKey');
    f.requests[0]!.productId = 'p'; expect((await f.admin.detail('a')).modelRequest).toEqual({ id: 'r', status: 'SUBMITTED' });
  });
  it('filters admin asset/request lists before pagination/count and does not enrich cross-parent delivered assets', async () => {
    const f = fixture(); f.products.push({ ...object('s'), kind: 'SURFACE' }); f.assets.unshift(model('unsupported', 's')); f.requests.unshift(requestRow('unsupported', 's'));
    f.requests[1]!.deliveredAssetId = 'unsupported';
    const assetList = await f.admin.list({ limit: 1 }); expect(assetList.total).toBe(1); expect(assetList.items.map(a => a.id)).toEqual(['a']);
    const requestList = await f.adminRequests.list({ limit: 1 }); expect(requestList.total).toBe(1); expect(requestList.items[0]!.deliveredAsset).toBeNull();
    f.requests[1]!.deliveredAssetId = 'a';
    const valid = await f.adminRequests.list({ limit: 1 }); expect(valid.items[0]!.deliveredAsset).toEqual({ id: 'a', status: 'ADMIN_REVIEW', version: 1, rejectionReason: 'old reason' });
  });
  it('blocks eligible unsupported status decisions atomically, including a late association change', async () => {
    for (const late of [false, true]) {
      const f = fixture();
      if (late) f.race(() => { f.products[0]!.kind = 'SURFACE'; }); else f.products[0]!.kind = 'SURFACE';
      await error(f.adminRequests.update('r', { status: 'IN_PROGRESS' }, user), 404, 'NOT_FOUND', 'Request not found.');
      expect(f.requests[0]!.status).toBe('SUBMITTED'); expect(f.audits).toEqual([]);
    }
    const f = fixture(); f.requests.length = 0;
    await error(f.adminRequests.update('missing', { status: 'IN_PROGRESS' }, user), 404, 'NOT_FOUND', 'Request not found.');
  });
  it('reject is identity-only and approval does not complete an ordinary SUBMITTED linked request', async () => {
    const f = fixture(); f.products[0]!.width = null;
    expect(await f.admin.reject('a', { reason: 'model rejected' }, user)).toMatchObject({ status: 'REJECTED', isCurrent: false });
    expect(f.audits[0]!.action).toBe('asset.reject');
    const g = fixture(); g.requests[0]!.deliveredAssetId = 'a';
    await g.admin.approve('a', user); expect(g.requests[0]!.status).toBe('SUBMITTED');
  });
  it('status claims scope OBJECT including fallback and preserve ordinary transition errors', async () => {
    for (const kind of ['SURFACE', undefined, 'OBJECT']) {
      const f = fixture(); f.products[0]!.kind = kind; f.requests[0]!.status = 'DELIVERED';
      await error(f.adminRequests.update('r', { status: 'IN_PROGRESS' }, user), kind === 'OBJECT' ? 409 : 404, kind === 'OBJECT' ? 'REQUEST_TRANSITION' : 'NOT_FOUND', kind === 'OBJECT' ? undefined : 'Request not found.'); pristine(f);
    }
    const f = fixture(); f.products[0]!.width = null;
    expect(await f.adminRequests.update('r', { status: 'IN_PROGRESS' }, user)).toMatchObject({ status: 'IN_PROGRESS' }); expect(f.audits).toHaveLength(1);
    await error(f.adminRequests.update('r', { status: 'IN_PROGRESS' }, user), 409, 'REQUEST_TRANSITION');
  });
});

describe('asset OBJECT boundaries: retry and delivery staging', () => {
  it('failed actionable selector filters before take20 while commercial counts remain all-kind', async () => {
    const f = fixture(); f.products.push({ ...object('s'), kind: 'SURFACE' });
    f.assets[0]!.status = 'FAILED'; for (let i = 0; i < 21; i++) f.assets.unshift({ ...model(`s${i}`, 's'), status: 'FAILED' });
    const result = await f.costs.overview({}); expect(result.failed.map(a => a.id)).toEqual(['a']); expect(result.failed[0]!.retryable).toBe(true); expect(result.queue.failedThisMonth).toBe(22);
  });
  it.each(['SURFACE', 'missing-kind', 'width', 'generated-anchor'])('retry rejects %s before retryability/claim/audit/queue', async invalid => {
    const f = fixture(); f.assets[0]!.rawObjectKey = null;
    if (invalid === 'SURFACE') f.products[0]!.kind = invalid;
    else if (invalid === 'missing-kind') delete f.products[0]!.kind;
    else if (invalid === 'width') f.products[0]!.width = null;
    else { f.assets[0]!.sourceFormat = 'GENERATED'; f.products[0]!.anchorType = null; }
    await error(f.costs.retry('a', user), 404, 'NOT_FOUND', '3D job not found.'); pristine(f);
  });
  it.each(['moved', 'unsupported', 'state'])('retry claim and fallback handle a late %s tuple/state', async mode => {
    const f = fixture(); f.assets[0]!.status = 'FAILED';
    f.race(() => { if (mode === 'moved') f.assets[0]!.productId = 'other'; else if (mode === 'unsupported') f.products[0]!.kind = 'SURFACE'; else f.assets[0]!.status = 'PENDING'; });
    await error(f.costs.retry('a', user), mode === 'state' ? 409 : 404, mode === 'state' ? 'ASSET_NOT_FAILED' : 'NOT_FOUND', mode === 'state' ? undefined : '3D job not found.'); expect(f.audits).toEqual([]); expect(f.queue.add).not.toHaveBeenCalled();
  });
  it('retry preserves non-GENERATED dimensions-only jobs and scoped queue-failure compensation', async () => {
    const f = fixture(); f.assets[0]!.status = 'FAILED'; f.products[0]!.anchorType = null;
    f.queue.add.mockRejectedValueOnce(Error('offline'));
    await error(f.costs.retry('a', user), 503, 'QUEUE_UNAVAILABLE'); expect(f.assets[0]!).toMatchObject({ status: 'FAILED', rejectionReason: 'old reason' }); expect(f.audits.map(a => a.action)).toEqual(['asset.retry', 'asset.retry_failed']);
    expect(f.queue.add.mock.calls[0]![1]!).toMatchObject({ type: 'process-asset', productId: 'p', declared: { width: 1, depth: 2, height: 3 } });
    f.queue.add.mockImplementationOnce(async () => { f.assets[0]!.productId = 'other'; throw Error('offline'); });
    await error(f.costs.retry('a', user), 503, 'QUEUE_UNAVAILABLE'); expect(f.assets[0]!).toMatchObject({ productId: 'other', status: 'PENDING' });
  });
  it('GENERATED retry retains photo/anchor job shape and missing-source OBJECT retains conflict', async () => {
    const f = fixture(); f.assets[0]!.status = 'FAILED'; f.assets[0]!.rawObjectKey = null;
    await error(f.costs.retry('a', user), 409, 'ASSET_NOT_RETRYABLE');
    f.assets[0]!.sourceFormat = 'GENERATED'; f.products[0]!.images = [{ url: 'photo' }];
    expect(await f.costs.retry('a', user)).toEqual({ id: 'a', status: 'PENDING' }); expect(f.queue.add.mock.calls[0]![1]!).toMatchObject({ type: 'generate-parametric', anchorType: 'FLOOR', photoUrl: 'photo' });
  });
  it('retains initial delivery file/format and missing-request errors', async () => {
    const f = fixture();
    await error(f.adminRequests.deliver('r', undefined, user), 400, 'FILE_REQUIRED');
    await error(f.adminRequests.deliver('r', { ...file, buffer: Buffer.from('invalid') }, user), 400, 'ASSET_FORMAT');
    await error(f.adminRequests.deliver('missing', file, user), 404, 'NOT_FOUND', 'Request not found.'); pristine(f);
  });
  it.each(['SURFACE', 'missing-kind', 'width', 'previous-parent'])('delivery initial %s rejection has no storage or decision effects', async invalid => {
    const f = fixture();
    if (invalid === 'SURFACE') f.products[0]!.kind = invalid;
    else if (invalid === 'missing-kind') delete f.products[0]!.kind;
    else if (invalid === 'width') f.products[0]!.width = null;
    else { f.requests[0]!.deliveredAssetId = 'a'; f.assets[0]!.productId = 'other'; }
    await error(f.adminRequests.deliver('r', file, user), 404, 'NOT_FOUND', 'Request not found.'); pristine(f);
  });
  it.each(['status', 'parent', 'previous-parent', 'previous-open'])('late delivery %s rolls back and deletes only new staged key', async mode => {
    const f = fixture();
    const requestBefore = { status: f.requests[0]!.status, deliveredAssetId: f.requests[0]!.deliveredAssetId };
    f.lock({ status: mode === 'status' ? 'REJECTED' : 'IN_PROGRESS', product_id: mode === 'parent' ? 'other' : 'p', delivered_asset_id: mode.startsWith('previous') ? 'a' : null });
    if (mode === 'previous-parent') f.assets[0]!.productId = 'other';
    await error(f.adminRequests.deliver('r', file, user), mode === 'parent' || mode === 'previous-parent' ? 404 : 409, mode === 'parent' || mode === 'previous-parent' ? 'NOT_FOUND' : mode === 'status' ? 'REQUEST_TRANSITION' : 'DELIVERY_IN_PROGRESS', mode === 'parent' || mode === 'previous-parent' ? 'Request not found.' : undefined);
    assertDeliveryLock(f);
    expect(f.requests[0]).toMatchObject(requestBefore);
    expect(f.storage.put).toHaveBeenCalledTimes(1); expect(f.storage.delete.mock.calls).toEqual([['new/staged-key']]); expect(f.audits).toEqual([]); expect(f.assets).toHaveLength(1); expect(f.queue.add).not.toHaveBeenCalled();
  });
  it('records the honest limit of failed staged-key cleanup (existing error contract is retained)', async () => {
    const f = fixture(); f.lock({ status: 'REJECTED', product_id: 'p', delivered_asset_id: null });
    const cleanupError = Error('delete failed'); f.storage.delete.mockRejectedValueOnce(cleanupError);
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      await error(f.adminRequests.deliver('r', file, user), 409, 'REQUEST_TRANSITION');
      assertDeliveryLock(f);
      expect(f.storage.delete.mock.calls).toEqual([['new/staged-key']]); expect(f.audits).toEqual([]);
      expect(f.requests[0]).toMatchObject({ status: 'SUBMITTED', deliveredAssetId: null });
      expect(logged).toHaveBeenCalledExactlyOnceWith({ err: cleanupError, key: 'new/staged-key' }, 'failed to delete staged delivery object');
    } finally { logged.mockRestore(); }
    // The rejection is preserved but physical cleanup is not proven when the storage adapter fails.
  });
  it('keeps ordinary delivery response, missing previous asset, dimensions-only validation and enqueue compensation', async () => {
    const f = fixture(); f.products[0]!.anchorType = null; f.requests[0]!.deliveredAssetId = 'missing';
    const result = await f.adminRequests.deliver('r', file, user); assertDeliveryLock(f); expect(result).toMatchObject({ request: { id: 'r', status: 'IN_PROGRESS', deliveredAssetId: 'new-asset' }, asset: { productId: 'p', version: 2 } });
    expect(f.storage.delete).not.toHaveBeenCalled(); expect(f.audits[0]!.action).toBe('model_request.deliver');
    const g = fixture(); g.queue.add.mockRejectedValueOnce(Error('offline'));
    await error(g.adminRequests.deliver('r', file, user), 503, 'QUEUE_UNAVAILABLE'); expect(g.assets.find(a => a.id === 'new-asset')?.status).toBe('FAILED'); expect(g.audits.map(a => a.action)).toEqual(['model_request.deliver', 'model_request.deliver_failed']); expect(g.storage.delete).not.toHaveBeenCalled();
  });
});


describe('c2 product-first promotion order', () => {
  it('vendor locks product then rechecks VALIDATED target before sibling/target writes; camelCase response unchanged', async () => {
    const f = fixture(); f.assets[0]!.status = 'VALIDATED';
    const result = await f.vendor.makeCurrent('v', 'p', 'a', user, req);
    expect(f.operations).toEqual(['lock:product', 'lock:asset', 'drape.guard', 'asset.write', 'asset.write']);
    expect(result).toEqual({ ...f.assets[0], isCurrent: true });
    expect(result).not.toHaveProperty('product_id');
  });
  it('vendor checks eligibility after acquiring the product lock, with unchanged error shape and no writes', async () => {
    const f = fixture(); f.assets[0]!.status = 'VALIDATED';
    f.onProductLock(() => { f.assets[0]!.status = 'REJECTED'; });
    await error(f.vendor.makeCurrent('v', 'p', 'a', user, req), 400, 'ASSET_NOT_VALIDATED', 'Only a validated version can be made current.');
    expect(f.operations).toEqual(['lock:product', 'lock:asset']); expect(f.effects).toEqual([]);
  });
  it('vendor tuple mismatch leaves flags unchanged', async () => {
    const f = fixture(); f.assets[0]!.status = 'VALIDATED'; f.assets[0]!.productId = 'other';
    await error(f.vendor.makeCurrent('v', 'p', 'a', user, req), 400, 'ASSET_NOT_VALIDATED');
    expect(f.effects).toEqual([]);
  });
  it.each(['SURFACE', undefined])('locked unsupported %s product prevents writes after vendor preflight', async kind => {
    const f = fixture(); f.onProductLock(() => { f.products[0]!.kind = kind; });
    await error(f.vendor.makeCurrent('v', 'p', 'a', user, req), 404, 'NOT_FOUND', 'Not found.');
    expect(f.operations).toEqual(['lock:product']); expect(f.effects).toEqual([]);
  });
  it('approve locks the product before claim and parent-scoped promotion writes', async () => {
    const f = fixture();
    const result = await f.admin.approve('a', user);
    expect(f.operations).toEqual(['lock:product', 'asset.write', 'drape.guard', 'asset.write', 'asset.write', 'request.write']);
    const claim = f.prisma.asset3D.updateMany.mock.calls[0]![0];
    expect(claim.where).toMatchObject({ id: 'a', productId: 'p', product: { kind: 'OBJECT' }, status: 'ADMIN_REVIEW' });
    expect(result).toMatchObject({ id: 'a', productId: 'p', isCurrent: true, status: 'VALIDATED' });
    expect(result).not.toHaveProperty('product');
  });
  it('approve claim and fallback keep captured parent scope if the asset tuple moves', async () => {
    const f = fixture(); f.products.push(object('other'));
    const flags = f.assets.map(a => ({ id: a.id, isCurrent: a.isCurrent }));
    f.race(() => { f.assets[0]!.productId = 'other'; });
    await error(f.admin.approve('a', user), 404, 'NOT_FOUND', 'Asset not found.');
    expect(f.prisma.asset3D.count).toHaveBeenCalledWith({ where: { id: 'a', productId: 'p', product: { kind: 'OBJECT' } } });
    expect(f.assets.map(a => ({ id: a.id, isCurrent: a.isCurrent }))).toEqual(flags);
    expect(f.audits).toEqual([]);
  });
  it('approve rejects a product that becomes unsupported before the lock without writes', async () => {
    const f = fixture(); f.onProductLock(() => { f.products[0]!.kind = 'SURFACE'; });
    await error(f.admin.approve('a', user), 404, 'NOT_FOUND', 'Asset not found.');
    expect(f.operations).toEqual(['lock:product']); expect(f.effects).toEqual([]);
  });
  it('deliver product lock precedes request lock/create; staging stays outside transaction', async () => {
    const f = fixture(); const result = await f.adminRequests.deliver('r', file, user);
    expect(f.operations).toEqual(['lock:product', 'lock:request', 'asset.create']);
    expect(f.effects).toEqual(['put', 'asset.create', 'request.update', 'queue']);
    expect(result.request).toEqual({ id: 'r', status: 'IN_PROGRESS', deliveredAssetId: 'new-asset' });
  });
  it('deliver late unsupported product cleans only the new staging key and preserves not-found', async () => {
    const f = fixture(); f.onProductLock(() => { f.products[0]!.kind = 'SURFACE'; });
    await error(f.adminRequests.deliver('r', file, user), 404, 'NOT_FOUND', 'Request not found.');
    expect(f.operations).toEqual(['lock:product']); expect(f.effects).toEqual(['put']);
    expect(f.storage.delete).toHaveBeenCalledExactlyOnceWith('new/staged-key'); expect(f.queue.add).not.toHaveBeenCalled();
  });
});
