import { ValidationPipe } from '@nestjs/common';
import type { Request } from 'express';
import type { Queue } from 'bullmq';
import type { AssetJob } from '@keyif/jobs';
import { describe, expect, it, vi } from 'vitest';
import { AdminAssetsController } from '../admin/admin-assets.controller';
import type { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';
import type { AppConfigService } from '../config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import { TenantService } from '../tenancy/tenant.service';
import { ApproveAssetDto, AssetRecessDto } from './recess-metadata.dto';
import { VendorAssetsController } from './vendor-assets.controller';

const pipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
  transformOptions: { enableImplicitConversion: true },
});
const REVISION = '2026-10-27T10:00:00.000Z';
const parse = (body: unknown) => pipe.transform(body, { type: 'body', metatype: AssetRecessDto }) as Promise<AssetRecessDto>;

describe('asset recess PATCH body through the real global pipe', () => {
  it.each([
    [{ recessDepth: null }, null],
    [{ recessDepth: 0 }, 0],
    [{ recessDepth: 0.2 }, 0.2],
    [{ recessDepth: 1.5 }, 1.5],
    [{ recessDepth: 0.005 }, 0.005],
  ])('accepts %j and keeps the JSON value', async (body, depth) => {
    const dto = await parse({ ...body, expectedUpdatedAt: REVISION });
    expect(dto.recessDepth).toBe(depth);
    expect(dto.recessShape).toBeUndefined();
  });
  it('keeps shape omission absent and accepts RECTANGLE or null', async () => {
    expect((await parse({ recessDepth: 0.2, expectedUpdatedAt: REVISION, recessShape: 'RECTANGLE' })).recessShape).toBe('RECTANGLE');
    expect((await parse({ recessDepth: null, expectedUpdatedAt: REVISION, recessShape: null })).recessShape).toBeNull();
  });
  it.each([
    ['omitted depth', {}],
    ['string number', { recessDepth: '0.2' }],
    ['string zero', { recessDepth: '0' }],
    ['boolean', { recessDepth: true }],
    ['array', { recessDepth: [0.2] }],
    ['object', { recessDepth: {} }],
    ['negative', { recessDepth: -0.01 }],
    ['below the 0.005 minimum', { recessDepth: 0.0049999 }],
    ['tiny positive', { recessDepth: 1e-9 }],
    ['denormal positive', { recessDepth: 1e-300 }],
    ['over 1.5', { recessDepth: 1.5000001 }],
    ['Infinity (JSON 1e999)', { recessDepth: Number.POSITIVE_INFINITY }],
    ['-Infinity', { recessDepth: Number.NEGATIVE_INFINITY }],
    ['NaN', { recessDepth: Number.NaN }],
    ['bad shape', { recessDepth: 0.2, recessShape: 'OVAL' }],
    ['lowercase shape', { recessDepth: 0.2, recessShape: 'rectangle' }],
    ['numeric shape', { recessDepth: 0.2, recessShape: 1 }],
    ['unknown origin attestation key', { recessDepth: 0.2, recessOriginVerified: true }],
    ['unknown evidence key', { recessDepth: 0.2, originEvidence: 'x' }],
    ['rule key on the asset endpoint', { recessDepth: 0.2, defaultRecessDepth: 0.2 }],
    ['capability key on the asset endpoint', { recessDepth: 0.2, acceptsRecessed: true }],
  ])('rejects %s', async (_name, extra) => {
    await expect(parse({ expectedUpdatedAt: REVISION, ...extra })).rejects.toThrow();
  });
  it.each([undefined, null, 5, '', 'yesterday', '2026-13-40', {}])('rejects expectedUpdatedAt %j', async (expectedUpdatedAt) => {
    await expect(parse({ recessDepth: 0.2, expectedUpdatedAt })).rejects.toThrow();
  });
});

describe('approve body (F-01)', () => {
  const approve = (body: unknown) => pipe.transform(body, { type: 'body', metatype: ApproveAssetDto }) as Promise<ApproveAssetDto>;
  it('accepts an empty body and an ISO revision, rejects anything else', async () => {
    expect((await approve({})).expectedUpdatedAt).toBeUndefined();
    expect((await approve({ expectedUpdatedAt: REVISION })).expectedUpdatedAt).toBe(REVISION);
    for (const body of [{ expectedUpdatedAt: 5 }, { expectedUpdatedAt: 'now' }, { expectedUpdatedAt: null }, { recessDepth: 0.2 }])
      await expect(approve(body)).rejects.toThrow();
  });
  it('treats a missing body (no content-type) as an empty body, like the existing admin UI call', async () => {
    expect((await approve(undefined)).expectedUpdatedAt).toBeUndefined();
  });
});

// ───────────────────────── in-memory database for the transactional paths ─────────────────────────

type Row = Record<string, unknown>;
const user = { id: 'u' } as AuthUser;
const req = { method: 'PATCH', originalUrl: '/test' } as unknown as Request;
const stamp = (n: number) => new Date(Date.UTC(2026, 9, 27, 10, 0, n));

const asset = (extra: Row = {}): Row => ({
  id: 'a',
  productId: 'p',
  version: 3,
  tier: 'TIER3_VENDOR_SCAN',
  status: 'ADMIN_REVIEW',
  isCurrent: false,
  rejectionReason: null,
  boundsWidth: 0.6,
  boundsDepth: 0.5,
  boundsHeight: 0.3,
  recessDepth: null,
  recessShape: null,
  updatedAt: new Date(REVISION),
  ...extra,
});

function fixture(rows: Row[] = [asset()]) {
  const products: Row[] = [
    { id: 'p', vendorId: 'v', kind: 'OBJECT', name: 'Sink', deletedAt: null },
    { id: 'q', vendorId: 'other', kind: 'OBJECT', name: 'Foreign', deletedAt: null },
    { id: 's', vendorId: 'v', kind: 'SURFACE', name: 'Finish', deletedAt: null },
  ];
  const assets = rows;
  const audits: Row[] = [];
  const tenantLogs: Row[] = [];
  const ops: string[] = [];
  const matches = (row: Row, where: Row = {}) =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'product') return Object.entries(v as Row).every(([pk, pv]) => products.find((p) => p.id === row.productId)?.[pk] === pv);
      if (v && typeof v === 'object' && 'not' in (v as Row)) return row[k] !== (v as Row).not;
      return row[k] === v;
    });
  const pick = (row: Row, select?: Row): Row => (select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : { ...row });
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?').replace(/\s+/g, ' ');
      if (sql.includes('FROM products')) {
        ops.push('lock:product');
        return products.filter((p) => p.id === values[0]).map((p) => ({ kind: p.kind }));
      }
      if (sql.includes('FROM assets_3d') && sql.includes('updated_at')) {
        ops.push('lock:asset');
        return assets
          .filter((a) => a.id === values[0] && a.productId === values[1])
          .map((a) => ({ id: a.id, status: a.status, updated_at: a.updatedAt, recess_depth: a.recessDepth, recess_shape: a.recessShape, bounds_height: a.boundsHeight }));
      }
      ops.push('lock:validated-asset'); // make-current's own lock
      return assets.filter((a) => a.id === values[0] && a.productId === values[1] && a.status === 'VALIDATED').map((a) => ({ id: a.id }));
    }),
    asset3D: {
      findUnique: vi.fn(async (q: { where: Row; select?: Row }) => {
        const r = assets.find((a) => matches(a, q.where));
        return r ? pick(r, q.select) : null;
      }),
      findUniqueOrThrow: vi.fn(async (q: { where: Row; include?: { product?: unknown } }) => {
        const r = assets.find((a) => matches(a, q.where));
        if (!r) throw Error('missing fixture');
        return q.include?.product ? { ...r, product: products.find((p) => p.id === r.productId) } : { ...r };
      }),
      update: vi.fn(async (q: { where: Row; data: Row; select?: Row }) => {
        ops.push('asset.update');
        const r = assets.find((a) => matches(a, q.where))!;
        Object.assign(r, q.data, { updatedAt: stamp(30) });
        return pick(r, q.select);
      }),
      updateMany: vi.fn(async (q: { where: Row; data: Row }) => {
        const hit = assets.filter((a) => matches(a, q.where));
        hit.forEach((a) => Object.assign(a, q.data));
        ops.push(`asset.updateMany:${hit.length}`);
        return { count: hit.length };
      }),
      count: vi.fn(async (q: { where: Row }) => assets.filter((a) => matches(a, q.where)).length),
    },
    product: { findUniqueOrThrow: vi.fn(async (q: { where: Row; select?: Row }) => pick(products.find((p) => matches(p, q.where))!, q.select)) },
    modelRequest: { findUnique: vi.fn(async () => null), updateMany: vi.fn(async () => ({ count: 0 })) },
  };
  const prisma = {
    ...tx,
    product: {
      ...tx.product,
      findFirst: vi.fn(async (q: { where: Row }) => products.find((p) => matches(p, q.where)) ?? null),
    },
    tenantAccessLog: { create: vi.fn(async (q: { data: Row }) => { tenantLogs.push(q.data); }) },
    $transaction: vi.fn(async <T>(fn: (t: typeof tx) => Promise<T>) => {
      const snapshot = structuredClone({ assets, audits });
      try { return await fn(tx); }
      catch (error) {
        assets.splice(0, assets.length, ...snapshot.assets);
        audits.splice(0, audits.length, ...snapshot.audits);
        throw error;
      }
    }),
  };
  const db = prisma as unknown as PrismaService;
  const audit = { record: vi.fn(async (entry: Row, _db?: unknown) => { audits.push(entry); }) };
  const storage = {} as StorageService;
  return {
    assets, audits, tenantLogs, ops, tx, prisma, audit,
    vendor: new VendorAssetsController(db, new TenantService(db), storage, {} as AppConfigService, {} as Queue<AssetJob>, audit as unknown as AuditService),
    admin: new AdminAssetsController(db, audit as unknown as AuditService, storage),
  };
}
const body = (extra: Partial<AssetRecessDto> & { recessDepth: number | null }): AssetRecessDto => ({ expectedUpdatedAt: REVISION, ...extra });
async function rejects(promise: Promise<unknown>, status: number, code: string) {
  await expect(promise).rejects.toMatchObject({ status, response: { code } });
}

describe('vendor PATCH /vendor/products/:productId/assets/:assetId/placement', () => {
  it('sets depth and shape on an ADMIN_REVIEW version and returns identity, revision and raw fields', async () => {
    const f = fixture();
    const result = await f.vendor.setPlacement('v', 'p', 'a', body({ recessDepth: 0.2, recessShape: 'RECTANGLE' }), user, req);
    expect(result).toEqual({ id: 'a', version: 3, updatedAt: stamp(30).toISOString(), recessDepth: 0.2, recessShape: 'RECTANGLE' });
    expect(f.assets[0]).toMatchObject({ recessDepth: 0.2, recessShape: 'RECTANGLE', status: 'ADMIN_REVIEW', isCurrent: false });
  });

  it('omitted shape preserves the stored one; null depth resets inheritance; 0 is explicitly ordinary', async () => {
    const f = fixture([asset({ recessDepth: 0.2, recessShape: 'RECTANGLE' })]);
    await f.vendor.setPlacement('v', 'p', 'a', body({ recessDepth: 0.25 }), user, req);
    expect(f.assets[0]).toMatchObject({ recessDepth: 0.25, recessShape: 'RECTANGLE' });
    f.assets[0]!.updatedAt = new Date(REVISION);
    await f.vendor.setPlacement('v', 'p', 'a', body({ recessDepth: 0 }), user, req);
    expect(f.assets[0]).toMatchObject({ recessDepth: 0, recessShape: 'RECTANGLE' });
    f.assets[0]!.updatedAt = new Date(REVISION);
    await f.vendor.setPlacement('v', 'p', 'a', body({ recessDepth: null, recessShape: null }), user, req);
    expect(f.assets[0]).toMatchObject({ recessDepth: null, recessShape: null });
  });

  it.each(['PENDING', 'CONVERTING', 'VALIDATING', 'VALIDATED', 'FAILED', 'REJECTED'])('refuses a %s version atomically with 409', async (status) => {
    const f = fixture([asset({ status })]);
    await rejects(f.vendor.setPlacement('v', 'p', 'a', body({ recessDepth: 0.2, recessShape: 'RECTANGLE' }), user, req), 409, 'ASSET_NOT_EDITABLE');
    expect(f.tx.asset3D.update).not.toHaveBeenCalled();
    expect(f.assets[0]).toMatchObject({ recessDepth: null, recessShape: null });
  });

  it('rejects a stale expectedUpdatedAt with 409 before any write', async () => {
    const f = fixture();
    await rejects(f.vendor.setPlacement('v', 'p', 'a', body({ recessDepth: 0.2, recessShape: 'RECTANGLE', expectedUpdatedAt: '2026-10-27T09:59:59.999Z' }), user, req), 409, 'ASSET_REVISION_STALE');
    expect(f.tx.asset3D.update).not.toHaveBeenCalled();
  });

  it.each([
    ['no shape', { recessDepth: 0.2 }, {}, 'recess-shape'],
    ['null shape', { recessDepth: 0.2, recessShape: null as null }, { recessShape: 'RECTANGLE' }, 'recess-shape'],
    ['depth equal to height', { recessDepth: 0.3, recessShape: 'RECTANGLE' as const }, {}, 'recess-depth'],
    ['depth above height', { recessDepth: 0.4, recessShape: 'RECTANGLE' as const }, {}, 'recess-depth'],
    ['no measured bounds', { recessDepth: 0.2, recessShape: 'RECTANGLE' as const }, { boundsHeight: null }, 'recess-depth'],
  ])('refuses a positive depth with %s (400 RECESS_INVALID)', async (_name, edit, stored, reason) => {
    const f = fixture([asset(stored)]);
    await expect(f.vendor.setPlacement('v', 'p', 'a', body(edit), user, req)).rejects.toMatchObject({ status: 400, response: { code: 'RECESS_INVALID', details: { reason } } });
    expect(f.tx.asset3D.update).not.toHaveBeenCalled();
  });

  it('records a vendor asset.recess_update audit with before/after in the same transaction; a refusal records nothing', async () => {
    const f = fixture([asset({ recessDepth: 0.1, recessShape: 'RECTANGLE' })]);
    await f.vendor.setPlacement('v', 'p', 'a', body({ recessDepth: 0.2 }), user, req);
    expect(f.audit.record).toHaveBeenCalledTimes(1);
    expect(f.audit.record.mock.calls[0]![0]).toMatchObject({
      actorId: 'u', action: 'asset.recess_update', targetType: 'asset', targetId: 'a', targetLabel: 'Sink · v3',
      metadata: { productId: 'p', status: 'ADMIN_REVIEW', by: 'vendor', before: { recessDepth: 0.1, recessShape: 'RECTANGLE' }, after: { recessDepth: 0.2, recessShape: 'RECTANGLE' } },
    });
    expect(f.audit.record.mock.calls[0]![1]).toBe(f.tx);
    await rejects(f.vendor.setPlacement('v', 'p', 'a', body({ recessDepth: 0.2, expectedUpdatedAt: REVISION }), user, req), 409, 'ASSET_REVISION_STALE');
    await expect(f.vendor.setPlacement('v', 'p', 'a', body({ recessDepth: 0.9, expectedUpdatedAt: stamp(30).toISOString() }), user, req)).rejects.toMatchObject({ status: 400 });
    expect(f.audits).toHaveLength(1);
  });

  it('rolls the edit back when its audit cannot be written', async () => {
    const f = fixture();
    f.audit.record.mockRejectedValueOnce(new Error('audit down'));
    await expect(f.vendor.setPlacement('v', 'p', 'a', body({ recessDepth: 0.2, recessShape: 'RECTANGLE' }), user, req)).rejects.toThrow('audit down');
    expect(f.assets[0]).toMatchObject({ recessDepth: null, recessShape: null });
  });

  it('locks the product before the asset, and writes only after both locks', async () => {
    const f = fixture();
    await f.vendor.setPlacement('v', 'p', 'a', body({ recessDepth: 0.2, recessShape: 'RECTANGLE' }), user, req);
    expect(f.ops).toEqual(['lock:product', 'lock:asset', 'asset.update']);
  });

  it('answers 404 (and logs) for a foreign tenant product and for another product asset, 400 for a SURFACE root', async () => {
    const f = fixture();
    await rejects(f.vendor.setPlacement('v', 'q', 'a', body({ recessDepth: 0 }), user, req), 404, 'NOT_FOUND');
    expect(f.tenantLogs).toHaveLength(1);
    await rejects(f.vendor.setPlacement('v', 'p', 'zzz', body({ recessDepth: 0 }), user, req), 404, 'NOT_FOUND');
    f.assets.push(asset({ id: 'b', productId: 's' }));
    // A write on a SURFACE root is a 400 (assets_3d_object_parent), never a 500.
    await rejects(f.vendor.setPlacement('v', 's', 'b', body({ recessDepth: 0 }), user, req), 400, 'SURFACE_SPEC_INVALID');
    f.assets.push(asset({ id: 'c', productId: 'q' }));
    await rejects(f.vendor.setPlacement('v', 'p', 'c', body({ recessDepth: 0 }), user, req), 404, 'NOT_FOUND'); // asset of a different product
    expect(f.tx.asset3D.update).not.toHaveBeenCalled();
  });
});

describe('admin PATCH /admin/assets/:id/placement', () => {
  it.each(['ADMIN_REVIEW', 'VALIDATED'])('edits a %s version and records a transactional before/after audit', async (status) => {
    const f = fixture([asset({ status, recessDepth: 0.1, recessShape: 'RECTANGLE' })]);
    const result = await f.admin.setPlacement('a', body({ recessDepth: 0.2 }), user);
    expect(result).toMatchObject({ id: 'a', recessDepth: 0.2, recessShape: 'RECTANGLE' });
    expect(f.audit.record).toHaveBeenCalledTimes(1);
    expect(f.audit.record.mock.calls[0]![0]).toMatchObject({
      actorId: 'u', action: 'asset.recess_update', targetType: 'asset', targetId: 'a', targetLabel: 'Sink · v3',
      metadata: { productId: 'p', status, before: { recessDepth: 0.1, recessShape: 'RECTANGLE' }, after: { recessDepth: 0.2, recessShape: 'RECTANGLE' } },
    });
    expect(f.audit.record.mock.calls[0]![1]).toBe(f.tx); // same transaction
  });

  it.each(['PENDING', 'CONVERTING', 'VALIDATING', 'FAILED', 'REJECTED'])('refuses %s with 409 and writes nothing', async (status) => {
    const f = fixture([asset({ status })]);
    await rejects(f.admin.setPlacement('a', body({ recessDepth: 0 }), user), 409, 'ASSET_NOT_EDITABLE');
    expect(f.tx.asset3D.update).not.toHaveBeenCalled();
    expect(f.audits).toEqual([]);
  });

  it('checks range/shape/bounds for a positive VALIDATED result and rolls the audit back with it', async () => {
    const f = fixture([asset({ status: 'VALIDATED', recessShape: 'RECTANGLE' })]);
    await expect(f.admin.setPlacement('a', body({ recessDepth: 0.31 }), user)).rejects.toMatchObject({ status: 400, response: { code: 'RECESS_INVALID' } });
    await expect(f.admin.setPlacement('a', body({ recessDepth: 0.2, recessShape: null }), user)).rejects.toMatchObject({ status: 400, response: { details: { reason: 'recess-shape' } } });
    expect(f.audits).toEqual([]);
    expect(f.assets[0]).toMatchObject({ recessDepth: null, recessShape: 'RECTANGLE' });
  });

  it('refuses a stale revision, an unknown asset and a non-OBJECT root', async () => {
    const f = fixture([asset({ status: 'VALIDATED' }), asset({ id: 'b', productId: 's' })]);
    await rejects(f.admin.setPlacement('a', body({ recessDepth: 0, expectedUpdatedAt: '2026-01-01T00:00:00.000Z' }), user), 409, 'ASSET_REVISION_STALE');
    await rejects(f.admin.setPlacement('nope', body({ recessDepth: 0 }), user), 404, 'NOT_FOUND');
    await rejects(f.admin.setPlacement('b', body({ recessDepth: 0 }), user), 404, 'NOT_FOUND');
    expect(f.audits).toEqual([]);
  });
});

describe('approve and make-current revalidate stored recess metadata before promotion', () => {
  const stored = (extra: Row) => asset({ recessDepth: 0.2, recessShape: 'RECTANGLE', ...extra });

  it('approve promotes a valid positive depth', async () => {
    const f = fixture([stored({})]);
    const row = await f.admin.approve('a', user);
    expect(row).toMatchObject({ id: 'a', status: 'VALIDATED', isCurrent: true, recessDepth: 0.2 });
  });

  it.each([
    ['shape missing', { recessShape: null }, 'recess-shape'],
    ['depth no longer below the measured height', { boundsHeight: 0.2 }, 'recess-depth'],
    ['bounds gone', { boundsHeight: null }, 'recess-depth'],
    ['depth out of range', { recessDepth: 2 }, 'recess-depth'],
  ])('approve refuses %s and rolls the claim back', async (_name, extra, reason) => {
    const f = fixture([stored(extra)]);
    await expect(f.admin.approve('a', user)).rejects.toMatchObject({ status: 400, response: { code: 'RECESS_INVALID', details: { reason } } });
    expect(f.assets[0]).toMatchObject({ status: 'ADMIN_REVIEW', isCurrent: false });
    expect(f.audits).toEqual([]);
  });

  it('approve records the metadata that goes live in the asset.approve audit (F-02)', async () => {
    const f = fixture([stored({})]);
    await f.admin.approve('a', user);
    expect(f.audits[0]).toMatchObject({ action: 'asset.approve', metadata: { productId: 'p', recessDepth: 0.2, recessShape: 'RECTANGLE' } });
  });

  it('approve with the reviewed revision succeeds; a stale revision (vendor edited meanwhile) is 409 before any claim', async () => {
    const fresh = fixture([stored({})]);
    expect((await fresh.admin.approve('a', user, { expectedUpdatedAt: REVISION })).status).toBe('VALIDATED');

    const raced = fixture([asset({ recessShape: 'RECTANGLE' })]);
    await raced.vendor.setPlacement('v', 'p', 'a', body({ recessDepth: 0.25 }), user, req); // bumps updatedAt after the admin loaded REVISION
    await rejects(raced.admin.approve('a', user, { expectedUpdatedAt: REVISION }), 409, 'ASSET_REVISION_STALE');
    expect(raced.assets[0]).toMatchObject({ status: 'ADMIN_REVIEW', isCurrent: false, recessDepth: 0.25 });
    expect(raced.audits.map((a) => a.action)).toEqual(['asset.recess_update']);
    // Reloaded, the admin approves what is now on screen.
    const current = (raced.assets[0]!.updatedAt as Date).toISOString();
    expect((await raced.admin.approve('a', user, { expectedUpdatedAt: current })).recessDepth).toBe(0.25);
  });

  it('approve without a revision keeps the unconditional behaviour, and a not-in-review row keeps its 409 code', async () => {
    const f = fixture([stored({})]);
    expect((await f.admin.approve('a', user, {})).status).toBe('VALIDATED');
    await rejects(f.admin.approve('a', user, { expectedUpdatedAt: '2020-01-01T00:00:00.000Z' }), 409, 'ASSET_NOT_IN_REVIEW');
  });

  it('approve never blocks inherit (null) or explicitly ordinary (0) metadata', async () => {
    for (const recessDepth of [null, 0]) {
      const f = fixture([asset({ recessDepth, recessShape: null })]);
      expect((await f.admin.approve('a', user)).status).toBe('VALIDATED');
    }
  });

  it('make-current refuses a version whose positive metadata no longer fits, and promotes a valid one', async () => {
    const bad = fixture([stored({ status: 'VALIDATED', recessShape: null })]);
    await expect(bad.vendor.makeCurrent('v', 'p', 'a', user, req)).rejects.toMatchObject({ status: 400, response: { code: 'RECESS_INVALID', details: { reason: 'recess-shape' } } });
    expect(bad.assets[0]).toMatchObject({ isCurrent: false });
    expect(bad.ops.some((op) => op.startsWith('asset.updateMany'))).toBe(false);
    const good = fixture([stored({ status: 'VALIDATED' })]);
    expect(await good.vendor.makeCurrent('v', 'p', 'a', user, req)).toMatchObject({ id: 'a', isCurrent: true });
  });

  it('race orders: edit-then-approve revalidates the new metadata; approve-then-edit makes the vendor edit a 409', async () => {
    const editFirst = fixture([asset({ recessShape: 'RECTANGLE' })]);
    await editFirst.vendor.setPlacement('v', 'p', 'a', body({ recessDepth: 0.2 }), user, req);
    editFirst.assets[0]!.boundsHeight = 0.1; // the measurement says otherwise at approval time
    await rejects(editFirst.admin.approve('a', user), 400, 'RECESS_INVALID');
    expect(editFirst.assets[0]).toMatchObject({ status: 'ADMIN_REVIEW' });

    const approveFirst = fixture([asset({ recessShape: 'RECTANGLE', recessDepth: 0.1 })]);
    await approveFirst.admin.approve('a', user);
    await rejects(approveFirst.vendor.setPlacement('v', 'p', 'a', body({ recessDepth: 0.25, expectedUpdatedAt: REVISION }), user, req), 409, 'ASSET_NOT_EDITABLE');
    expect(approveFirst.assets[0]).toMatchObject({ recessDepth: 0.1, status: 'VALIDATED' });
    // The admin may still edit it, with an audit, after approval.
    const fresh = approveFirst.assets[0]!.updatedAt as Date;
    await approveFirst.admin.setPlacement('a', body({ recessDepth: 0.25, expectedUpdatedAt: fresh.toISOString() }), user);
    expect(approveFirst.assets[0]).toMatchObject({ recessDepth: 0.25 });
    expect(approveFirst.audits.map((a) => a.action)).toEqual(['asset.approve', 'asset.recess_update']);
  });
});
