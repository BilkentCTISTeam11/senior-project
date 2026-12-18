import { type INestApplication, ServiceUnavailableException, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiError } from '../ai/ai.errors';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { HttpExceptionFilter } from '../common/http-exception.filter';
import { AppConfigService } from '../config/app-config.service';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PerUserRateCounter } from '../rate-limit/per-user-throttle';
import { VENDOR_SCOPED_KEY } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import { CapturePrecheckGateInterceptor, VendorCapturePrecheckController } from './capture-precheck.controller';
import { CapturePrecheckService, PRECHECK_UNAVAILABLE, type PrecheckRequest } from './capture-precheck.service';
import type { VendorPrecheck } from './precheck-rules';

/**
 * OC-08c: what the route itself enforces, through real HTTP requests (no database, no model): ownership through the real
 * `TenantService`, the gate before the body, the multipart limits, the `source` field, the per-user budget, the AI error
 * filter, the abort on a closed connection, and the read of the latest pre-check. The pre-check service is a spy. The
 * global guards (JWT, roles, vendor scope) are not part of this module; what they read is asserted as route metadata.
 */
describe('OC-08c pre-check route', () => {
  let app: INestApplication;
  const productId = randomUUID();
  const VIEW: VendorPrecheck = {
    id: randomUUID(), createdAt: '2026-11-14T10:00:00.000Z', source: 'PHOTOS', route: 'PHOTO', scanWarning: true, blockers: ['THIN_PARTS'],
    size: 'UNKNOWN', advice: [{ code: 'USE_PHOTO_ROUTE', params: {} }], photos: { slots: ['FRONT'], missingFromThese: [['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE']] },
  };
  const run = vi.fn(async (_input: PrecheckRequest) => VIEW);
  const latest = vi.fn(async (): Promise<VendorPrecheck | null> => VIEW);
  const gate = { off: false };
  const service = { run, latest, assertAvailable: () => { if (gate.off) throw new ServiceUnavailableException(PRECHECK_UNAVAILABLE); } };
  // What the database holds: the product of vendor `v`. `findFirst` filters on `deletedAt: null` as the controller asks.
  const stored: Record<string, unknown> = {};
  const findFirst = vi.fn(async ({ where }: { where: { id: string; deletedAt: null } }) =>
    (stored.id === where.id && (where.deletedAt !== null || stored.deletedAt === null) ? { ...stored } : null));
  const accessLog = vi.fn(async (_args: { data: Record<string, unknown> }) => ({}));
  const rate = { enabled: true };
  // OC-19: the phone scan switch (on, except in its own test).
  const scanConfig = { isProduction: false, get: () => rate.enabled, objectCaptureScanEnabled: true };
  const photo = Buffer.alloc(1024, 1);

  beforeAll(async () => {
    const prisma = { product: { findFirst }, tenantAccessLog: { create: accessLog } };
    const moduleRef = await Test.createTestingModule({
      controllers: [VendorCapturePrecheckController],
      providers: [
        CapturePrecheckGateInterceptor,
        // The real ownership check, over a fake database.
        TenantService,
        { provide: PrismaService, useValue: prisma },
        { provide: CapturePrecheckService, useValue: service },
        // Evidence storage off: the pre-check does not need it.
        { provide: CaptureEvidenceService, useValue: { enabled: false } },
        // What @ThrottlePerUser's guard needs (global modules in the app).
        { provide: PerUserRateCounter, useValue: new PerUserRateCounter() },
        { provide: AppConfigService, useValue: scanConfig },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } }));
    // Stands in for the JWT and vendor-scope guards: who calls, and for which vendor.
    app.use((req: { user?: unknown; vendorId?: string; headers: Record<string, string | undefined> }, _res: unknown, next: () => void) => {
      req.user = { id: req.headers['x-test-user'] ?? 'u', role: 'VENDOR_USER' };
      req.vendorId = req.headers['x-test-vendor'] ?? 'v';
      next();
    });
    await app.init();
    // Its own port: supertest otherwise listens on an ephemeral one per request, which under load can share its
    // number with another test process on 127.0.0.1.
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => {
    run.mockClear(); latest.mockClear(); findFirst.mockClear(); accessLog.mockClear();
    gate.off = false;
    scanConfig.objectCaptureScanEnabled = true;
    // The per-user budget is switched off except in its own tests, so the others do not use it up.
    rate.enabled = false;
    Object.assign(stored, { id: productId, vendorId: 'v', kind: 'OBJECT', deletedAt: null, width: 1.2, depth: 0.5, height: 0.8, name: 'secret name' });
  });

  const url = `/vendor/products/${productId}/capture-precheck`;
  const post = (photos: number, build: (r: request.Test) => request.Test = (r) => r) => {
    let r = build(request(app.getHttpServer()).post(url));
    for (let i = 0; i < photos; i++) r = r.attach('photos', photo, `p${i}.jpg`);
    return r;
  };
  const get = (build: (r: request.Test) => request.Test = (r) => r) => build(request(app.getHttpServer()).get(url));

  describe('route metadata (read by the global guards)', () => {
    const reflector = new Reflector();
    const handlers = [VendorCapturePrecheckController.prototype.check, VendorCapturePrecheckController.prototype.latest];

    it('both handlers: vendor users only, of an approved vendor', () => {
      for (const handler of handlers) {
        expect(reflector.getAllAndOverride(ROLES_KEY, [handler, VendorCapturePrecheckController])).toEqual([Role.VENDOR_USER]);
        expect(reflector.getAllAndOverride(VENDOR_SCOPED_KEY, [handler, VendorCapturePrecheckController])).toEqual({ access: 'approved' });
      }
    });

    it('the POST has 10 a minute per address and 10 a minute per user; the GET (no model call) has the default budget', () => {
      const [check, read] = handlers;
      expect(Reflect.getMetadata('THROTTLER:LIMITdefault', check!)).toBe(10);
      expect(Reflect.getMetadata('THROTTLER:TTLdefault', check!)).toBe(60_000);
      expect(Reflect.getMetadata('keyif:per-user-throttle', check!)).toEqual({ limit: 10, ttl: 60_000 });
      expect(Reflect.getMetadata('THROTTLER:LIMITdefault', read!)).toBeUndefined();
      expect(Reflect.getMetadata('keyif:per-user-throttle', read!)).toBeUndefined();
    });
  });

  describe('ownership (the real TenantService)', () => {
    it('another vendor\'s product is 404 for POST and GET, is logged as a cross-tenant attempt, and reaches no service', async () => {
      for (const send of [() => post(1, (r) => r.set('x-test-vendor', 'other')), () => get((r) => r.set('x-test-vendor', 'other'))]) {
        const res = await send().expect(404);
        expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
        expect(JSON.stringify(res.body)).not.toContain('secret name');
      }
      expect(accessLog).toHaveBeenCalledTimes(2);
      expect(accessLog.mock.calls[0]![0].data).toMatchObject({ actorVendorId: 'other', ownerVendorId: 'v', resourceType: 'Product', resourceId: productId });
      expect(run).not.toHaveBeenCalled();
      expect(latest).not.toHaveBeenCalled();
    });

    it('a product that does not exist, or is deleted, is 404 and is looked up with deletedAt: null', async () => {
      stored.deletedAt = new Date();
      await post(1).expect(404);
      await get().expect(404);
      expect(findFirst).toHaveBeenCalledWith({ where: { id: productId, deletedAt: null } });
      stored.id = randomUUID();
      stored.deletedAt = null;
      await post(1).expect(404);
      await get().expect(404);
      expect(accessLog).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
      expect(latest).not.toHaveBeenCalled();
    });

    it('a product without a kind is never treated as an object: 404; a surface is 400, as for a model upload', async () => {
      for (const kind of [null, undefined, 'FAMILY']) {
        stored.kind = kind;
        expect((await post(1).expect(404)).body.code).toBe('NOT_FOUND');
        await get().expect(404);
      }
      stored.kind = 'SURFACE';
      expect((await post(1).expect(400)).body.code).toBe('SURFACE_SPEC_INVALID');
      expect((await get().expect(400)).body.code).toBe('SURFACE_SPEC_INVALID');
      expect(run).not.toHaveBeenCalled();
      expect(latest).not.toHaveBeenCalled();
    });

    it('the owner gets through, for the vendor and the user of the request', async () => {
      await post(1, (r) => r.set('x-test-user', 'user-7')).expect(200);
      expect(run.mock.calls[0]![0]).toMatchObject({ vendorId: 'v', userId: 'user-7' });
      expect(accessLog).not.toHaveBeenCalled();
    });
  });

  it('200 with the vendor view; the service gets the photos, the default source and the product\'s id and size only', async () => {
    const res = await post(2).expect(200);
    expect(res.body).toEqual(VIEW);
    expect(run).toHaveBeenCalledOnce();
    const input = run.mock.calls[0]![0];
    expect(input).toMatchObject({ vendorId: 'v', userId: 'u', source: 'PHOTOS', product: { id: productId, width: 1.2, depth: 0.5, height: 0.8 } });
    expect(Object.keys(input.product).sort()).toEqual(['depth', 'height', 'id', 'width']);
    expect(input.photos).toHaveLength(2);
    expect(input.photos[0]!.equals(photo)).toBe(true);
  });

  it('takes source=SCAN_FRAMES and refuses any other source or field', async () => {
    await post(1, (r) => r.field('source', 'SCAN_FRAMES')).expect(200);
    expect(run.mock.calls[0]![0].source).toBe('SCAN_FRAMES');
    await post(1, (r) => r.field('source', 'VIDEO')).expect(400);
    await post(1, (r) => r.field('assetId', randomUUID())).expect(400);
    expect(run).toHaveBeenCalledOnce();
  });

  it('OC-19: 403 OBJECT_CAPTURE_SCAN_OFF while the phone scan is off, before the body or the product is read', async () => {
    scanConfig.objectCaptureScanEnabled = false;
    const res = await post(5).expect(403);
    expect(res.body).toMatchObject({ code: 'OBJECT_CAPTURE_SCAN_OFF' });
    expect(findFirst).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('503 CAPTURE_PRECHECK_UNAVAILABLE while off, before the body is read (even a body that would be refused)', async () => {
    gate.off = true;
    const res = await post(5).expect(503);
    expect(res.body).toMatchObject({ code: 'CAPTURE_PRECHECK_UNAVAILABLE' });
    expect(run).not.toHaveBeenCalled();
  });

  it('400 FRAMES_COUNT for a third photo or another file field; 413 for a photo over 2 MB', async () => {
    expect((await post(3).expect(400)).body).toMatchObject({ code: 'FRAMES_COUNT', message: 'Attach 1–2 photos in the "photos" field.' });
    expect((await post(0, (r) => r.attach('frames', photo, 'x.jpg')).expect(400)).body.code).toBe('FRAMES_COUNT');
    expect((await post(0, (r) => r.attach('photos', Buffer.alloc(2 * 1024 * 1024 + 1, 1), 'big.jpg')).expect(413)).body.code).toBe('PAYLOAD_TOO_LARGE');
    expect(run).not.toHaveBeenCalled();
  });

  it('works while evidence storage is off: the pre-check stores no photo', async () => {
    await post(1).expect(200);
  });

  describe('10 a minute per signed-in user', () => {
    it('the eleventh check of one user in a minute is 429 with Retry-After; another user behind the same address still gets through', async () => {
      rate.enabled = true;
      for (let i = 0; i < 10; i++) await post(1, (r) => r.set('x-test-user', 'busy-user')).expect(200);
      const refused = await post(1, (r) => r.set('x-test-user', 'busy-user')).expect(429);
      expect(Number(refused.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      expect(refused.headers['x-ratelimit-limit-account']).toBe('10');
      expect(run).toHaveBeenCalledTimes(10);
      await post(1, (r) => r.set('x-test-user', 'other-user')).expect(200);
      // Reading the latest answer calls no model and is not counted against it.
      await get((r) => r.set('x-test-user', 'busy-user')).expect(200);
    });
  });

  describe('a client that goes away', () => {
    it('the model call gets a signal that is aborted when the connection closes before the answer', async () => {
      let seen: AbortSignal | undefined;
      const aborted = new Promise<void>((resolve) => {
        run.mockImplementationOnce((input) => new Promise<VendorPrecheck>((answer) => {
          seen = input.signal;
          input.signal!.addEventListener('abort', () => { resolve(); answer(VIEW); });
        }));
      });
      const pending = post(1);
      pending.end(() => undefined);
      await vi.waitFor(() => expect(seen).toBeDefined(), { timeout: 5000 });
      expect(seen!.aborted).toBe(false);
      pending.abort();
      await aborted;
      expect(seen!.aborted).toBe(true);
    });

    it('a request that is answered leaves its signal alone', async () => {
      await post(1).expect(200);
      const signal = run.mock.calls[0]![0].signal!;
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(signal.aborted).toBe(false);
    });
  });

  it('AI failures are written by the AI error filter: fixed bodies, Retry-After, no internal code or provider text', async () => {
    run.mockRejectedValueOnce(new AiError('AI_BUSY'));
    const busy = await post(1).expect(429);
    expect(busy.body).toMatchObject({ statusCode: 429, code: 'AI_BUSY' });
    expect(busy.headers['retry-after']).toBe('10');
    run.mockRejectedValueOnce(new AiError('AI_BUDGET_EXCEEDED'));
    expect((await post(1).expect(503)).body.code).toBe('AI_BUDGET_EXCEEDED');
    run.mockRejectedValueOnce(new AiError('AI_PROVIDER_AUTH'));
    const auth = await post(1).expect(503);
    expect(auth.body.code).toBe('AI_UNAVAILABLE');
    expect(JSON.stringify(auth.body)).not.toContain('AI_PROVIDER_AUTH');
    run.mockRejectedValueOnce(new AiError('AI_TIMEOUT'));
    await post(1).expect(504);
  });

  it('GET returns the latest pre-check, or null, and never the model', async () => {
    expect((await get().expect(200)).body).toEqual({ precheck: VIEW });
    expect(latest).toHaveBeenCalledWith({ id: productId, width: 1.2, depth: 0.5, height: 0.8 });
    latest.mockResolvedValueOnce(null);
    expect((await get().expect(200)).body).toEqual({ precheck: null });
    // Readable while the pre-check is switched off: it calls nothing.
    gate.off = true;
    await get().expect(200);
    expect(run).not.toHaveBeenCalled();
  });
});
