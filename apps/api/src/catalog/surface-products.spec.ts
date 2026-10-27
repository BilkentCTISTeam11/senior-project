import { Logger, ValidationPipe } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';
import type { AuthUser } from '../auth/auth.types';
import type { AuditService } from '../audit/audit.service';
import type { PrismaService } from '../prisma/prisma.service';
import { TenantService } from '../tenancy/tenant.service';
import {
  AdminSurfaceProductQueryDto,
  CreateSurfaceProductDto,
  ReviewSurfaceProductDto,
  SurfaceProductQueryDto,
  UpdateSurfaceProductDto,
} from './dto/surface-product.dto';
import { SURFACE_LOCK_TIMEOUT, SURFACE_WRITE_TX, SurfaceProductsService } from './surface-products.service';
import { parseSurfaceRevision } from './surface-revision';

// The exact configuration of apps/api/src/main.ts and test/helpers/app.ts.
const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } });
const run = <T>(metatype: new () => T, value: unknown, type: 'body' | 'query' = 'body') => pipe.transform(value, { type, metatype });
const valid = { name: 'Boya', categoryId: '0192e3a0-7d3c-7e4a-8f4e-1d2c3b4a5f60', price: 12.5, currency: 'TRY', priceUnit: 'SQUARE_METRE', targets: ['WALL'] };

describe('surface DTOs under the real global pipe', () => {
  it('accepts a minimal create and trims strings', async () => {
    const dto = await run(CreateSurfaceProductDto, { ...valid, name: '  Boya  ', sku: ' A1 ', description: ' d ', brand: ' b ' });
    expect(dto).toMatchObject({ name: 'Boya', sku: 'A1', description: 'd', brand: 'b', price: 12.5, targets: ['WALL'] });
  });

  it.each([['name'], ['description'], ['brand'], ['sku']])('rejects a NUL character in %s (PostgreSQL would answer 500)', async (field) => {
    await expect(run(CreateSurfaceProductDto, { ...valid, [field]: 'ab\u0000cd' })).rejects.toMatchObject({ status: 400 });
    await expect(run(UpdateSurfaceProductDto, { [field]: 'ab\u0000cd' })).rejects.toMatchObject({ status: 400 });
  });

  it('rejects a NUL character in the review note', async () => {
    await expect(run(ReviewSurfaceProductDto, { expectedRevision: 1, note: 'a\u0000b' })).rejects.toMatchObject({ status: 400 });
  });

  it.each([
    ['null price (implicit conversion would make 0)', { price: null }],
    ['false price', { price: false }],
    ['empty-string price', { price: '' }],
    ['numeric-string price', { price: '12' }],
    ['array price', { price: [12] }],
    ['1e-7 price', { price: 1e-7 }],
    ['string targets (implicit conversion must not wrap it)', { targets: 'WALL' }],
    ['object targets', { targets: { 0: 'WALL' } }],
    ['null targets', { targets: null }],
    ['null currency', { currency: null }],
    ['lowercase currency', { currency: 'try' }],
    ['geometry', { width: null }],
    ['kind', { kind: 'OBJECT' }],
  ])('rejects %s', async (_label, patch) => {
    await expect(run(CreateSurfaceProductDto, { ...valid, ...patch })).rejects.toMatchObject({ status: 400 });
  });

  it('reads the original JSON type, not the implicitly converted one', async () => {
    const dto = await run(CreateSurfaceProductDto, { ...valid, price: 0 });
    expect(dto.price).toBe(0);
    await expect(run(CreateSurfaceProductDto, { ...valid, price: Number.NaN })).rejects.toMatchObject({ status: 400 });
  });

  it('update accepts partial properties but never null, and keeps currency/unit as acknowledgements', async () => {
    expect(await run(UpdateSurfaceProductDto, { sku: '' })).toMatchObject({ sku: '' });
    expect(await run(UpdateSurfaceProductDto, { currency: 'TRY', priceUnit: 'SQUARE_METRE' })).toMatchObject({ currency: 'TRY' });
    for (const bad of [{ name: null }, { price: null }, { targets: null }, { sku: null }, { currency: 'USD' }, { status: 'ACTIVE' }, { variants: [] }]) {
      await expect(run(UpdateSurfaceProductDto, bad)).rejects.toMatchObject({ status: 400 });
    }
  });

  it('review requires an exact integer revision and a bounded note', async () => {
    expect(await run(ReviewSurfaceProductDto, { expectedRevision: 3, note: ' ok ' })).toMatchObject({ expectedRevision: 3, note: 'ok' });
    for (const bad of [{}, { expectedRevision: '3' }, { expectedRevision: null }, { expectedRevision: 0 }, { expectedRevision: 2.5 }, { expectedRevision: 3, note: null }]) {
      await expect(run(ReviewSurfaceProductDto, bad)).rejects.toMatchObject({ status: 400 });
    }
  });

  it('queries convert only valid page numbers and bound the filters', async () => {
    expect(await run(SurfaceProductQueryDto, { page: '2', pageSize: '100' }, 'query')).toMatchObject({ page: 2, pageSize: 100 });
    for (const bad of [{ page: '0' }, { pageSize: '101' }, { pageSize: '' }, { page: 'x' }, { page: '1.5' }]) {
      await expect(run(SurfaceProductQueryDto, bad, 'query')).rejects.toMatchObject({ status: 400 });
    }
    expect(await run(AdminSurfaceProductQueryDto, { reviewState: 'pending', vendorId: valid.categoryId }, 'query')).toMatchObject({ reviewState: 'pending' });
    await expect(run(AdminSurfaceProductQueryDto, { reviewState: 'all,pending' }, 'query')).rejects.toMatchObject({ status: 400 });
    await expect(run(AdminSurfaceProductQueryDto, { vendorId: 'x' }, 'query')).rejects.toMatchObject({ status: 400 });
  });
});

describe('X-Surface-Revision header', () => {
  it.each([['1', 1], ['42', 42], ['2147483647', 2147483647]])('accepts %s', (header, value) => {
    expect(parseSurfaceRevision(header)).toBe(value);
  });
  it.each([undefined, '', '0', '-1', ' 1', '1 ', '+1', '01', '1.0', '1e3', '0x1', '"1"', '*', '1, 2', 'true', '2147483648', ['1', '2']])('rejects %j', (header) => {
    expect(() => parseSurfaceRevision(header as string)).toThrowError(expect.objectContaining({ response: expect.objectContaining({ code: 'SURFACE_REVISION_REQUIRED' }) }));
  });
});

// ───────────────────────── service: ordering and side effects with a recording client ─────────────────────────
const user = { id: 'vendor-user', role: 'VENDOR_USER' } as AuthUser;
const req = { method: 'PATCH', originalUrl: '/api/v1/vendor/surface-products/s1' } as Request;
const lockedRow = (over: Record<string, unknown> = {}) => ({
  id: 's1', vendor_id: 'vendor', kind: 'SURFACE', status: 'DRAFT', deleted_at: null, content_version: 4, moderated_version: null,
  name: 'Boya', description: '', price: 100, brand: null, sku: null, category_id: 'cat', ...over,
});
const snapshot = (over: Record<string, unknown> = {}) => ({
  id: 's1', slug: 's', name: 'Boya', description: '', vendor_id: 'vendor', category_id: 'cat', category_slug: 'boya', category_name: 'Boya',
  price: 100, brand: null, sku: null, targets: ['FLOOR'], created_at: new Date(0), updated_at: new Date(0), content_version: 4,
  moderated_version: null, moderated_at: null, moderated_by_id: null, vendor_status: 'APPROVED', category_eligible: true, ...over,
});

function setup(options: { locked?: ReturnType<typeof lockedRow> | null; own?: Record<string, unknown> | null; profile?: string[]; eligible?: boolean; snapshot?: Record<string, unknown>; lockError?: unknown } = {}) {
  const log: string[] = [];
  const locked = options.locked === undefined ? lockedRow() : options.locked;
  const text = (query: { sql?: string; strings?: readonly string[] }) => (query.sql ?? query.strings?.join('?') ?? '').replace(/\s+/g, ' ');
  const tx = {
    $executeRaw: vi.fn(async (query: { sql?: string; strings?: readonly string[] }) => { log.push(`exec:${text(query).slice(0, 40)}`); return 1; }),
    $queryRaw: vi.fn(async (query: { sql?: string; strings?: readonly string[] }) => {
      const sql = text(query);
      if (/FROM products WHERE id = .* FOR UPDATE/.test(sql)) { log.push('lock:products'); if (options.lockError) throw options.lockError; return locked ? [locked] : []; }
      if (/FROM product_surface_profiles WHERE product_id = .* FOR UPDATE/.test(sql)) { log.push('lock:profile'); return [{ targets: options.profile ?? ['FLOOR'] }]; }
      if (/^SELECT \( ?WITH RECURSIVE/.test(sql)) { log.push('category'); return [{ ok: options.eligible ?? true }]; }
      if (/FROM products p/.test(sql)) { log.push('read'); return [snapshot(options.snapshot)]; }
      throw new Error(`unexpected SQL ${sql.slice(0, 80)}`);
    }),
    product: {
      update: vi.fn(async () => { log.push('write:product'); return {}; }),
      create: vi.fn(async () => ({ id: 's1' })),
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(async () => null),
    },
    productSurfaceProfile: { update: vi.fn(async () => { log.push('write:profile'); return {}; }) },
  };
  const prisma = {
    ...tx,
    product: { ...tx.product, findFirst: vi.fn(async () => (options.own === undefined ? { id: 's1', vendorId: 'vendor', kind: 'SURFACE' } : options.own)) },
    tenantAccessLog: { create: vi.fn().mockResolvedValue({}) },
    $transaction: vi.fn(async (fn: (client: typeof tx) => unknown, _options?: unknown) => fn(tx)),
  };
  const audit = { record: vi.fn(async () => { log.push('audit'); }) };
  const service = new SurfaceProductsService(prisma as unknown as PrismaService, new TenantService(prisma as unknown as PrismaService), audit as unknown as AuditService);
  return { service, prisma, tx, audit, log };
}

beforeEach(() => { vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined); });
afterEach(() => { vi.restoreAllMocks(); });

describe('SurfaceProductsService ordering and guards', () => {
  it('locks the product first and the profile second, validates a new category without locking it, reads the final snapshot last', async () => {
    const { service, log } = setup({ profile: ['FLOOR'] });
    const result = await service.vendorUpdate('s1', 'vendor', 4, { name: 'Yeni', categoryId: 'other', targets: ['CEILING'] } as UpdateSurfaceProductDto, user, req);
    expect(result.revision).toBe(4);
    expect(log.filter((entry) => entry.startsWith('exec:'))).toEqual([`exec:SET LOCAL lock_timeout = '${SURFACE_LOCK_TIMEOUT}'`]);
    expect(log.filter((entry) => !entry.startsWith('exec:'))).toEqual(['lock:products', 'category', 'write:product', 'lock:profile', 'write:profile', 'read']);
  });

  it('a no-op canonical edit writes nothing and keeps the revision', async () => {
    const { service, log, tx } = setup({ profile: ['FLOOR', 'WALL'] });
    const result = await service.vendorUpdate('s1', 'vendor', 4, { name: 'Boya', price: 100, targets: ['WALL', 'FLOOR'], brand: '', sku: '', description: '' } as UpdateSurfaceProductDto, user, req);
    expect(result.revision).toBe(4);
    expect(tx.product.update).not.toHaveBeenCalled();
    expect(tx.productSurfaceProfile.update).not.toHaveBeenCalled();
    expect(log).toEqual([`exec:SET LOCAL lock_timeout = '${SURFACE_LOCK_TIMEOUT}'`, 'lock:products', 'lock:profile', 'read']);
  });

  it('an unchanged category is not revalidated; a stale token loses without any write', async () => {
    const { service, tx, log } = setup();
    await service.vendorUpdate('s1', 'vendor', 4, { categoryId: 'cat', description: 'x' } as UpdateSurfaceProductDto, user, req);
    expect(log).not.toContain('category');
    const stale = setup();
    await expect(stale.service.vendorUpdate('s1', 'vendor', 3, { description: 'x' } as UpdateSurfaceProductDto, user, req)).rejects.toMatchObject({ status: 409, response: { code: 'SURFACE_REVISION_CONFLICT' } });
    expect(stale.tx.product.update).not.toHaveBeenCalled();
    expect(stale.log).not.toContain('lock:profile');
    expect(tx.product.update).toHaveBeenCalledTimes(1);
  });

  it('rechecks tenant, kind and deletion under the lock (a row that changed after the preflight)', async () => {
    for (const locked of [lockedRow({ vendor_id: 'other' }), lockedRow({ kind: 'OBJECT' }), lockedRow({ deleted_at: new Date() }), null]) {
      const { service, tx, audit } = setup({ locked });
      await expect(service.vendorUpdate('s1', 'vendor', 4, { description: 'x' } as UpdateSurfaceProductDto, user, req)).rejects.toMatchObject({ status: 404 });
      expect(tx.product.update).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    }
  });

  it('refuses an empty edit after the tenant check and before any transaction', async () => {
    const { service, prisma } = setup();
    await expect(service.vendorUpdate('s1', 'vendor', 4, { currency: 'TRY', priceUnit: 'SQUARE_METRE' } as UpdateSurfaceProductDto, user, req)).rejects.toMatchObject({ response: { code: 'SURFACE_UPDATE_EMPTY' } });
    expect(prisma.product.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('audits a foreign vendor that sends an empty body (CR-09)', async () => {
    const { service, prisma } = setup({ own: { id: 's1', vendorId: 'other-vendor', kind: 'SURFACE' } });
    await expect(service.vendorUpdate('s1', 'vendor', 4, {} as UpdateSurfaceProductDto, user, req)).rejects.toMatchObject({ status: 404 });
    expect(prisma.tenantAccessLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ ownerVendorId: 'other-vendor', resourceId: 's1' }) });
  });

  it('a targets-only edit also moves updated_at (CR-04); a no-op does not', async () => {
    const changed = setup({ profile: ['FLOOR'] });
    await changed.service.vendorUpdate('s1', 'vendor', 4, { targets: ['WALL'] } as UpdateSurfaceProductDto, user, req);
    expect(changed.tx.productSurfaceProfile.update).toHaveBeenCalledTimes(1);
    expect(changed.tx.product.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { updatedAt: expect.any(Date) }, select: { id: true } });
    const noop = setup({ profile: ['FLOOR'] });
    await noop.service.vendorUpdate('s1', 'vendor', 4, { targets: ['FLOOR'] } as UpdateSurfaceProductDto, user, req);
    expect(noop.tx.product.update).not.toHaveBeenCalled();
  });

  it('the three locking transactions run with an explicit budget well above the lock timeout (CR-01)', async () => {
    expect(SURFACE_WRITE_TX).toEqual({ timeout: 15_000, maxWait: 5_000 });
    expect(Number.parseInt(SURFACE_LOCK_TIMEOUT, 10) * 1000).toBeLessThan(SURFACE_WRITE_TX.timeout / 2);
    const update = setup(); await update.service.vendorUpdate('s1', 'vendor', 4, { description: 'x' } as UpdateSurfaceProductDto, user, req);
    const remove = setup(); await remove.service.vendorRemove('s1', 'vendor', 4, user, req);
    const review = setup(); await review.service.adminReview('s1', { expectedRevision: 4 }, { id: 'admin' } as AuthUser);
    for (const { prisma } of [update, remove, review]) expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), SURFACE_WRITE_TX);
  });

  it.each([
    ['driver code on the error', Object.assign(new Error('x'), { code: '55P03' })],
    ['deadlock code', Object.assign(new Error('x'), { code: '40P01' })],
    ['Prisma P2010 with meta code', Object.assign(new Error('Raw query failed'), { code: 'P2010', meta: { code: '55P03', message: 'canceling statement due to lock timeout' } })],
    ['wrapped cause', Object.assign(new Error('wrapper'), { cause: { code: '55P03' } })],
    ['message text only', new Error('canceling statement due to lock timeout')],
  ])('maps %s to 409 SURFACE_BUSY without a write or audit', async (_label, lockError) => {
    for (const run of [
      (s: ReturnType<typeof setup>) => s.service.vendorUpdate('s1', 'vendor', 4, { description: 'x' } as UpdateSurfaceProductDto, user, req),
      (s: ReturnType<typeof setup>) => s.service.vendorRemove('s1', 'vendor', 4, user, req),
      (s: ReturnType<typeof setup>) => s.service.adminReview('s1', { expectedRevision: 4 }, { id: 'admin' } as AuthUser),
    ]) {
      const s = setup({ lockError });
      await expect(run(s)).rejects.toMatchObject({ status: 409, response: { code: 'SURFACE_BUSY' } });
      expect(s.tx.product.update).not.toHaveBeenCalled();
      expect(s.audit.record).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['wrapped originalCode', Object.assign(new Error('wrapper'), { cause: Object.assign(new Error('inner'), { originalCode: '40P01' }) })],
    ['Prisma message with the SQLSTATE', Object.assign(new Error('Raw query failed. Code: `55P03`. Message: x'), { code: 'P2010' })],
  ])('maps %s to SURFACE_BUSY', async (_label, lockError) => {
    const s = setup({ lockError });
    await expect(s.service.vendorRemove('s1', 'vendor', 4, user, req)).rejects.toMatchObject({ status: 409, response: { code: 'SURFACE_BUSY' } });
  });

  it('R4: hostile metadata cannot throw from the matcher: cyclic meta and BigInt keep the ORIGINAL error identity', async () => {
    const cyclic: Record<string, unknown> = { note: 'x' };
    cyclic.self = cyclic;
    const cyclicError = Object.assign(new Error('boom'), { code: 'P2010', meta: cyclic });
    const bigintError = Object.assign(new Error('boom2'), { code: 'P2010', meta: { size: 10n, nested: { deeper: 20n } } });
    const cyclicCause: Record<string, unknown> = { code: 'P2028' };
    cyclicCause.cause = cyclicCause;
    const causeError = Object.assign(new Error('boom3'), { cause: cyclicCause });
    for (const lockError of [cyclicError, bigintError, causeError]) {
      const s = setup({ lockError });
      await expect(s.service.vendorRemove('s1', 'vendor', 4, user, req)).rejects.toBe(lockError); // not a TypeError, not SURFACE_BUSY
    }
  });

  it('R4: a real lock code is still found next to hostile metadata and a code in free text is not enough', async () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const busy = Object.assign(new Error('x'), { code: 'P2010', meta: { code: '55P03', extra: cyclic, big: 1n } });
    await expect(setup({ lockError: busy }).service.vendorRemove('s1', 'vendor', 4, user, req)).rejects.toMatchObject({ status: 409, response: { code: 'SURFACE_BUSY' } });
    const unrelated = Object.assign(new Error('product 55P03 not found'), { code: 'P2025', meta: { cause: 'row 40P01' } });
    await expect(setup({ lockError: unrelated }).service.vendorRemove('s1', 'vendor', 4, user, req)).rejects.toBe(unrelated);
  });

  it('does not disguise unrelated database errors as SURFACE_BUSY', async () => {
    const s = setup({ lockError: Object.assign(new Error('boom'), { code: 'P2028' }) });
    await expect(s.service.vendorRemove('s1', 'vendor', 4, user, req)).rejects.toThrow('boom');
  });

  it('audits a foreign hit through the real TenantService and never opens a transaction', async () => {
    const { service, prisma } = setup({ own: { id: 's1', vendorId: 'other-vendor', kind: 'SURFACE' } });
    await expect(service.vendorRemove('s1', 'vendor', 4, user, req)).rejects.toMatchObject({ status: 404, response: { code: 'NOT_FOUND', message: 'Not found.' } });
    expect(prisma.tenantAccessLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ ownerVendorId: 'other-vendor', actorVendorId: 'vendor', resourceId: 's1' }) });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(vi.mocked(prisma.product.findFirst as (args: unknown) => Promise<unknown>).mock.calls[0]?.[0]).toMatchObject({ where: { id: 's1', deletedAt: null } });
  });

  it('hides an own OBJECT (or a missing row) as a plain 404 without a tenant record', async () => {
    for (const own of [{ id: 's1', vendorId: 'vendor', kind: 'OBJECT' }, null]) {
      const { service, prisma } = setup({ own });
      await expect(service.vendorDetail('s1', 'vendor', user, req)).rejects.toMatchObject({ status: 404 });
      expect(prisma.tenantAccessLog.create).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    }
  });

  it('removal soft-deletes under the product lock only', async () => {
    const { service, tx, log } = setup();
    await service.vendorRemove('s1', 'vendor', 4, user, req);
    expect(tx.product.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { status: 'DELETED', deletedAt: expect.any(Date) }, select: { id: true } });
    expect(log).toEqual([`exec:SET LOCAL lock_timeout = '${SURFACE_LOCK_TIMEOUT}'`, 'lock:products', 'write:product']);
  });

  it('review: stale loses before already-reviewed, and the decision and audit share the transaction', async () => {
    const stale = setup({ locked: lockedRow({ moderated_version: 4 }) });
    await expect(stale.service.adminReview('s1', { expectedRevision: 3 }, { id: 'admin' } as AuthUser)).rejects.toMatchObject({ response: { code: 'SURFACE_REVISION_CONFLICT' } });
    const done = setup({ locked: lockedRow({ moderated_version: 4 }) });
    await expect(done.service.adminReview('s1', { expectedRevision: 4 }, { id: 'admin' } as AuthUser)).rejects.toMatchObject({ response: { code: 'SURFACE_ALREADY_REVIEWED' } });
    for (const refused of [stale, done]) { expect(refused.audit.record).not.toHaveBeenCalled(); expect(refused.tx.$executeRaw).toHaveBeenCalledTimes(1); }
    const ok = setup({ snapshot: { moderated_version: 4, moderated_at: new Date(0), moderated_by_id: 'admin' } });
    const result = await ok.service.adminReview('s1', { expectedRevision: 4, note: 'ok' }, { id: 'admin' } as AuthUser);
    expect(result).toMatchObject({ reviewPending: false, metadataReviewed: true, moderatedVersion: 4 });
    expect(ok.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'admin', action: 'surface_product.metadata_review', targetType: 'surface_product', targetId: 's1', note: 'ok', metadata: { vendorId: 'vendor', revision: 4, scope: 'metadata_only' } }),
      ok.tx,
    );
    expect(ok.log.indexOf('audit')).toBeGreaterThan(ok.log.indexOf('lock:products'));
  });

  it('create validates the category in the same transaction, checks the SKU and writes null geometry with the profile', async () => {
    const { service, tx, prisma, log } = setup();
    await service.vendorCreate('vendor', { name: 'Boya', categoryId: 'cat', price: 10, currency: 'TRY', priceUnit: 'SQUARE_METRE', targets: ['CEILING', 'FLOOR'], sku: 'S-1' });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(log).toEqual(['category', 'read']); // category snapshot first, final projection last
    expect(tx.product.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ vendorId: 'vendor', sku: { equals: 'S-1', mode: 'insensitive' } }) }));
    expect(tx.product.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: 'SURFACE', status: 'DRAFT', currency: 'TRY', width: null, depth: null, height: null, anchorType: null, fixtureType: null,
        isBundle: false, stock: null, minStock: null, leadTimeDays: null, sku: 'S-1', brand: null, description: '',
        surfaceProfile: { create: { targets: ['FLOOR', 'CEILING'] } },
      }),
      select: { id: true },
    });
  });

  it('a rejected category stops create before any product write', async () => {
    const { service, tx } = setup({ eligible: false });
    await expect(service.vendorCreate('vendor', { name: 'Boya', categoryId: 'cat', price: 10, currency: 'TRY', priceUnit: 'SQUARE_METRE', targets: ['FLOOR'] }))
      .rejects.toMatchObject({ status: 400, response: { code: 'SURFACE_CATEGORY_INVALID' } });
    expect(tx.product.create).not.toHaveBeenCalled();
  });
});
