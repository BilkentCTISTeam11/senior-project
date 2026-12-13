import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AppConfigService } from '../config/app-config.service';
import { VendorCapturePrecheckController } from '../capture-ai/capture-precheck.controller';
import { CapturePrecheckService } from '../capture-ai/capture-precheck.service';
import { PRECHECK_HISTORY_MAX } from '../capture-ai/precheck-rules';
import { CapturePrecheckStore } from '../capture-ai/precheck-store';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { HttpExceptionFilter } from '../common/http-exception.filter';
import { AdminRole, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ADMIN_AREA_KEY } from './admin-access';
import { AdminCapturePrechecksController } from './admin-capture-prechecks.controller';

/**
 * OC-09 A3, through real HTTP requests (no database, no model): the real `RolesGuard` over a fake membership table, and the
 * real pre-check service and store over a fake `capture_prechecks` table that applies the `where`, `orderBy` and `take` it
 * is asked for, so "rows of another product never appear" and "newest first, bounded" are tested on what is actually asked.
 */
const PRODUCT = '0192f3a4-5b6c-7d8e-9f01-000000000003';
const OTHER_PRODUCT = '0192f3a4-5b6c-7d8e-9f01-000000000013';
const SURFACE = '0192f3a4-5b6c-7d8e-9f01-000000000023';

type Row = Record<string, unknown> & { id: string; productId: string; createdAt: Date };

describe('OC-09 A3 admin pre-check history', () => {
  let app: INestApplication;
  const members: Record<string, { role: AdminRole; status: 'ACTIVE' }> = {
    moderator: { role: AdminRole.MODERATOR, status: 'ACTIVE' },
    analyst: { role: AdminRole.ANALYST, status: 'ACTIVE' },
    editor: { role: AdminRole.CONTENT_EDITOR, status: 'ACTIVE' },
  };
  const products: Record<string, unknown> = {
    [PRODUCT]: { id: PRODUCT, kind: 'OBJECT', width: 1.5, depth: 0.5, height: 1 },
    [OTHER_PRODUCT]: { id: OTHER_PRODUCT, kind: 'OBJECT', width: 1, depth: 1, height: 1 },
    [SURFACE]: { id: SURFACE, kind: 'SURFACE', width: null, depth: null, height: null },
  };
  let rows: Row[] = [];
  const row = (n: number, over: Partial<Row> = {}): Row => ({
    id: `row-${String(n).padStart(3, '0')}`, productId: PRODUCT, vendorId: 'vendor-secret', requestedById: 'user-secret', source: 'PHOTOS', route: 'SCAN',
    complexity: 'MEDIUM', reflective: 'PARTS', blockers: [], frontal: true, frontRatio: 1.5, conditions: ['MORE_LIGHT'], photoSlots: ['FRONT', 'SIDE'],
    promptVersion: 'precheck-v2', model: 'claude-opus-5-5', aiCallId: 'call-secret', operationId: 'precheck-secret',
    createdAt: new Date(Date.parse('2026-11-01T10:00:00.000Z') + n * 60_000), ...over,
  });
  const findMany = vi.fn(async (args: { where: { productId: string }; orderBy: unknown; take: number; select: Record<string, boolean> }) => {
    expect(args.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    return rows
      .filter((candidate) => candidate.productId === args.where.productId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
      .slice(0, args.take)
      .map((candidate) => Object.fromEntries(Object.keys(args.select).map((column) => [column, candidate[column]])));
  });
  const prisma = {
    user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (members[where.id] ? { role: Role.ADMIN, deletedAt: null, adminMember: members[where.id] } : null)) },
    product: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => products[where.id] ?? null) },
    capturePrecheck: { findMany },
  };

  beforeAll(async () => {
    const store = new CapturePrecheckStore(prisma as unknown as PrismaService);
    // The real service; the history path uses its store only (no model client, no evidence, no settings).
    const service = new CapturePrecheckService(store, {} as never, {} as never, {} as never, (async () => undefined) as never);
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminCapturePrechecksController],
      providers: [{ provide: APP_GUARD, useClass: RolesGuard }, { provide: PrismaService, useValue: prisma }, { provide: CapturePrecheckService, useValue: service },
        // P0 merge: main's RolesGuard reads the config for admins (sign-in code, phone areas).
        { provide: AppConfigService, useValue: { mfa: { admin: 'off' }, appAdmin: { areas: [] } } }],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } }));
    app.use((req: { user?: unknown; headers: Record<string, string | undefined> }, _res: unknown, next: () => void) => {
      req.user = { id: req.headers['x-test-user'] ?? 'moderator', role: req.headers['x-test-token-role'] ?? 'ADMIN' };
      next();
    });
    await app.init();
    // Its own port: supertest otherwise listens on an ephemeral one per request, which under load can share its
    // number with another test process on 127.0.0.1.
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => { rows = []; findMany.mockClear(); });

  const get = (product = PRODUCT, query = '', user = 'moderator', tokenRole = 'ADMIN') =>
    request(app.getHttpServer()).get(`/admin/products/${product}/capture-prechecks${query}`).set('x-test-user', user).set('x-test-token-role', tokenRole);

  describe('who may call', () => {
    it('route metadata: admins of the catalog area; the vendor pre-check routes stay vendor-only', () => {
      const reflector = new Reflector();
      const handler = AdminCapturePrechecksController.prototype.history;
      expect(reflector.getAllAndOverride(ROLES_KEY, [handler, AdminCapturePrechecksController])).toEqual([Role.ADMIN]);
      expect(reflector.getAllAndOverride(ADMIN_AREA_KEY, [handler, AdminCapturePrechecksController])).toEqual(['catalog']);
      expect(Reflect.getMetadata(ROLES_KEY, VendorCapturePrecheckController)).toEqual([Role.VENDOR_USER]);
    });

    it.each(['VENDOR_USER', 'END_USER'])('a %s token is refused (403 ROLE_FORBIDDEN) and nothing is read', async (tokenRole) => {
      rows = [row(1)];
      const res = await get(PRODUCT, '', 'someone', tokenRole).expect(403);
      expect(res.body).toMatchObject({ code: 'ROLE_FORBIDDEN' });
      expect(JSON.stringify(res.body)).not.toContain('claude');
      expect(findMany).not.toHaveBeenCalled();
    });

    it('an admin outside the catalog area is refused; the read-only role may read (it is a GET and shows no photo)', async () => {
      rows = [row(1)];
      expect((await get(PRODUCT, '', 'editor').expect(403)).body).toMatchObject({ code: 'ADMIN_AREA_FORBIDDEN' });
      expect((await get(PRODUCT, '', 'gone').expect(403)).body).toMatchObject({ code: 'ROLE_FORBIDDEN' });
      expect(findMany).not.toHaveBeenCalled();
      expect((await get(PRODUCT, '', 'analyst').expect(200)).body).toMatchObject({ prechecks: [{ id: 'row-001' }] });
    });
  });

  it('one pre-check: what the model read, what the vendor is told, the model and prompt; no ledger id, vendor or user', async () => {
    rows = [row(1, { blockers: ['THIN_PARTS'], route: 'EITHER' })];
    const res = await get().expect(200);
    expect(res.body).toEqual({
      productId: PRODUCT, declared: { width: 1.5, depth: 0.5, height: 1 }, limit: 20,
      prechecks: [{
        id: 'row-001', createdAt: '2026-11-01T10:01:00.000Z', source: 'PHOTOS', promptVersion: 'precheck-v2', model: 'claude-opus-5-5',
        read: { route: 'EITHER', complexity: 'MEDIUM', reflective: 'PARTS', blockers: ['THIN_PARTS'], frontal: true, frontRatio: 1.5, conditions: ['MORE_LIGHT'], photoSlots: ['FRONT', 'SIDE'] },
        // The proposal after the blocker rule (EITHER became PHOTO), and the size against the size declared now (1.5 / 1 = 1.5: OK).
        vendor: {
          id: 'row-001', createdAt: '2026-11-01T10:01:00.000Z', source: 'PHOTOS', route: 'PHOTO', scanWarning: true, blockers: ['THIN_PARTS'], size: 'OK',
          advice: [{ code: 'USE_PHOTO_ROUTE', params: {} }, { code: 'MORE_LIGHT', params: {} }],
          photos: { slots: ['FRONT', 'SIDE'], missingFromThese: [['DIAGONAL_LEFT', 'DIAGONAL_RIGHT']] },
        },
        declaredRatios: { widthOverHeight: 1.5, depthOverHeight: 0.5 },
      }],
    });
    expect(res.headers['cache-control']).toBe('private, no-store');
    for (const hidden of ['secret', 'aiCallId', 'operationId', 'vendorId', 'requestedById']) expect(JSON.stringify(res.body)).not.toContain(hidden);
    for (const hidden of ['aiCallId', 'operationId', 'vendorId', 'requestedById']) expect(findMany.mock.calls[0]![0].select).not.toHaveProperty(hidden);
  });

  it('newest first, 20 by default, bounded by `limit` (1 to 50)', async () => {
    rows = Array.from({ length: 60 }, (_, n) => row(n));
    const ids = async (query: string) => ((await get(PRODUCT, query).expect(200)).body as { limit: number; prechecks: { id: string }[] });
    const page = await ids('');
    expect(page.limit).toBe(20);
    expect(page.prechecks.map((item) => item.id)).toEqual(Array.from({ length: 20 }, (_, n) => `row-${String(59 - n).padStart(3, '0')}`));
    expect((await ids('?limit=3')).prechecks.map((item) => item.id)).toEqual(['row-059', 'row-058', 'row-057']);
    expect((await ids(`?limit=${PRECHECK_HISTORY_MAX}`)).prechecks).toHaveLength(50);
    for (const bad of ['?limit=51', '?limit=0', '?limit=-1', '?limit=abc', '?limit=2.5', '?offset=5']) await get(PRODUCT, bad).expect(400);
    for (const call of findMany.mock.calls) expect(call[0].take).toBeLessThanOrEqual(PRECHECK_HISTORY_MAX);
  });

  it('rows of another product never appear, and every read names the product in its `where`', async () => {
    rows = [row(1), row(2, { productId: OTHER_PRODUCT, model: 'other-product-model' }), row(3), row(4, { productId: OTHER_PRODUCT })];
    const mine = (await get().expect(200)).body as { prechecks: { id: string }[] };
    expect(mine.prechecks.map((item) => item.id)).toEqual(['row-003', 'row-001']);
    expect(JSON.stringify(mine)).not.toContain('other-product-model');
    const theirs = (await get(OTHER_PRODUCT).expect(200)).body as { productId: string; prechecks: { id: string }[] };
    expect(theirs.productId).toBe(OTHER_PRODUCT);
    expect(theirs.prechecks.map((item) => item.id)).toEqual(['row-004', 'row-002']);
    expect(findMany.mock.calls.map((call) => call[0].where)).toEqual([{ productId: PRODUCT }, { productId: OTHER_PRODUCT }]);
  });

  it('the size verdict follows the size declared now; a row that cannot be read back keeps its place with nulls', async () => {
    rows = [row(1, { frontRatio: 3 }), row(2, { route: 'TELEPORT' })];
    const body = (await get().expect(200)).body as { prechecks: { id: string; read: unknown; vendor: { size: string; advice: { code: string }[] } | null }[] };
    expect(body.prechecks[0]).toMatchObject({ id: 'row-002', read: null, vendor: null, model: 'claude-opus-5-5' });
    expect(body.prechecks[1]!.vendor).toMatchObject({ size: 'MISMATCH', advice: [{ code: 'CHECK_SIZE' }, { code: 'MORE_LIGHT' }] });
  });

  it('sends the stored source or null, never a default: an unknown source is not shown as PHOTOS', async () => {
    rows = [row(1, { source: 'SCAN_FRAMES' }), row(2, { source: 'PHOTOS' }), row(3, { source: 'VIDEO' }), row(4, { source: '' })];
    const body = (await get().expect(200)).body as { prechecks: { id: string; source: string | null; read: unknown }[] };
    expect(body.prechecks.map((item) => [item.id, item.source])).toEqual([['row-004', null], ['row-003', null], ['row-002', 'PHOTOS'], ['row-001', 'SCAN_FRAMES']]);
    // What the model read is still shown for a row whose source is unknown.
    expect(body.prechecks[1]!.read).toMatchObject({ route: 'SCAN' });
  });

  it('no pre-check: an empty list; an unknown or non-object product: 404; a bad id: 400', async () => {
    expect((await get().expect(200)).body).toMatchObject({ productId: PRODUCT, prechecks: [] });
    expect((await get('0192f3a4-5b6c-7d8e-9f01-0000000000ff').expect(404)).body).toMatchObject({ code: 'NOT_FOUND' });
    await get(SURFACE).expect(404);
    await get('not-a-uuid').expect(400);
  });
});

describe('OC-09 A2 / A3 wiring (read from module metadata and source: no application is started)', () => {
  it('the admin module mounts both controllers and can inject what they need', async () => {
    const { MODULE_METADATA } = await import('@nestjs/common/constants');
    const { CaptureAiModule } = await import('../capture-ai/capture-ai.module');
    const { CaptureJudgeService } = await import('../capture-ai/capture-judge.service');
    // The pre-check service and the judge (the required consent version) come from the capture-ai module's exports.
    expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, CaptureAiModule)).toEqual(expect.arrayContaining([CapturePrecheckService, CaptureJudgeService]));
    // AdminModule is read as text: importing it would load the queue and environment modules.
    const { readFileSync } = await import('node:fs');
    const admin = readFileSync(`${__dirname}/admin.module.ts`, 'utf8');
    expect(admin).toMatch(/imports: \[[^\]]*CaptureAiModule[^\]]*\]/);
    for (const controller of ['AdminAssetEvidenceController', 'AdminCapturePrechecksController']) expect(admin).toMatch(new RegExp(`controllers: \\[[\\s\\S]*\\n {4}${controller},\\n`));
  });
});

