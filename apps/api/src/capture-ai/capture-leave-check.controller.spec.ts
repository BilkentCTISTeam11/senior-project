import { type INestApplication, ServiceUnavailableException, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiError } from '../ai/ai.errors';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { HttpExceptionFilter } from '../common/http-exception.filter';
import { AppConfigService } from '../config/app-config.service';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PerUserRateCounter } from '../rate-limit/per-user-throttle';
import { VENDOR_SCOPED_KEY } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import { CaptureLeaveCheckGateInterceptor, LEAVE_CHECK_PER_MINUTE, VendorCaptureLeaveCheckController } from './capture-leave-check.controller';
import { CaptureLeaveCheckService, LEAVE_CHECK_UNAVAILABLE, type LeaveCheckRequest } from './capture-leave-check.service';
import type { VendorLeaveCheck } from './leave-check-rules';

/**
 * OC-08d: what the route itself enforces, through real HTTP requests (no database, no model): ownership through the real
 * `TenantService`, the gate first, the body's validation, the per-user budget, the AI error filter and the abort on a closed
 * connection. The service is a spy; the global guards are asserted as route metadata.
 */
describe('OC-08d leave-check route', () => {
  let app: INestApplication;
  const productId = randomUUID();
  const assetId = randomUUID();
  const VIEW: VendorLeaveCheck = {
    evidenceId: randomUUID(), checkedAt: '2026-11-15T10:00:00.000Z', frames: 10, readable: true,
    advice: [{ code: 'RESHOOT_SIDE_PASS', params: { part: 'BACK' } }, { code: 'TAKE_CLOSEUP', params: { part: 'HANDLE' } }],
  };
  const run = vi.fn(async (_input: LeaveCheckRequest) => VIEW);
  const gate = { off: false };
  const service = { run, assertAvailable: () => { if (gate.off) throw new ServiceUnavailableException(LEAVE_CHECK_UNAVAILABLE); } };
  const stored: Record<string, unknown> = {};
  const findFirst = vi.fn(async ({ where }: { where: { id: string; deletedAt: null } }) =>
    (stored.id === where.id && (where.deletedAt !== null || stored.deletedAt === null) ? { ...stored } : null));
  const accessLog = vi.fn(async (_args: { data: Record<string, unknown> }) => ({}));
  const rate = { enabled: true };
  // OC-19: the phone scan switch (on, except in its own test).
  const scanConfig = { isProduction: false, get: () => rate.enabled, objectCaptureScanEnabled: true };

  beforeAll(async () => {
    const prisma = { product: { findFirst }, tenantAccessLog: { create: accessLog } };
    const moduleRef = await Test.createTestingModule({
      controllers: [VendorCaptureLeaveCheckController],
      providers: [
        CaptureLeaveCheckGateInterceptor,
        TenantService,
        { provide: PrismaService, useValue: prisma },
        { provide: CaptureLeaveCheckService, useValue: service },
        { provide: PerUserRateCounter, useValue: new PerUserRateCounter() },
        { provide: AppConfigService, useValue: scanConfig },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } }));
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
    run.mockClear(); findFirst.mockClear(); accessLog.mockClear();
    gate.off = false;
    scanConfig.objectCaptureScanEnabled = true;
    rate.enabled = false;
    Object.assign(stored, { id: productId, vendorId: 'v', kind: 'OBJECT', deletedAt: null, width: 1.2, depth: 0.5, height: 0.8, name: 'secret name' });
  });

  const url = `/vendor/products/${productId}/capture-leave-check`;
  const post = (body: unknown = { assetId }, build: (r: request.Test) => request.Test = (r) => r) => build(request(app.getHttpServer()).post(url)).send(body as object);

  it('route metadata: vendor users of an approved vendor; 5 a minute per address and per user', () => {
    const reflector = new Reflector();
    const handler = VendorCaptureLeaveCheckController.prototype.check;
    expect(reflector.getAllAndOverride(ROLES_KEY, [handler, VendorCaptureLeaveCheckController])).toEqual([Role.VENDOR_USER]);
    expect(reflector.getAllAndOverride(VENDOR_SCOPED_KEY, [handler, VendorCaptureLeaveCheckController])).toEqual({ access: 'approved' });
    expect(LEAVE_CHECK_PER_MINUTE).toBe(5);
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(5);
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler)).toBe(60_000);
    expect(Reflect.getMetadata('keyif:per-user-throttle', handler)).toEqual({ limit: 5, ttl: 60_000 });
  });

  it('200 with the vendor view; the service gets the vendor, the user, the product id and the asset id only', async () => {
    const res = await post(undefined, (r) => r.set('x-test-user', 'user-7')).expect(200);
    expect(res.body).toEqual(VIEW);
    const input = run.mock.calls[0]![0];
    expect(input).toMatchObject({ vendorId: 'v', userId: 'user-7', productId, assetId });
    expect(Object.keys(input).sort()).toEqual(['assetId', 'productId', 'signal', 'userId', 'vendorId']);
  });

  it('OC-19: 403 OBJECT_CAPTURE_SCAN_OFF while the phone scan is off, before the body or the product is read', async () => {
    scanConfig.objectCaptureScanEnabled = false;
    expect((await post({ assetId: 'nope', extra: 1 }).expect(403)).body).toMatchObject({ code: 'OBJECT_CAPTURE_SCAN_OFF' });
    expect(findFirst).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('503 CAPTURE_LEAVE_CHECK_UNAVAILABLE while off, before the body is validated or the product is read', async () => {
    gate.off = true;
    expect((await post({ assetId: 'nope', extra: 1 }).expect(503)).body).toMatchObject({ code: 'CAPTURE_LEAVE_CHECK_UNAVAILABLE' });
    expect(findFirst).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('400 for a missing or malformed assetId, or another field', async () => {
    await post({}).expect(400);
    await post({ assetId: 'not-a-uuid' }).expect(400);
    await post({ assetId, frames: [] }).expect(400);
    expect(run).not.toHaveBeenCalled();
  });

  it('another vendor\'s product is 404, logged as a cross-tenant attempt; a deleted one 404; a surface 400; a non-object 404', async () => {
    const other = await post(undefined, (r) => r.set('x-test-vendor', 'other')).expect(404);
    expect(JSON.stringify(other.body)).not.toContain('secret name');
    expect(accessLog).toHaveBeenCalledOnce();
    stored.deletedAt = new Date();
    await post().expect(404);
    stored.deletedAt = null;
    stored.kind = 'SURFACE';
    expect((await post().expect(400)).body.code).toBe('SURFACE_SPEC_INVALID');
    stored.kind = null;
    await post().expect(404);
    expect(run).not.toHaveBeenCalled();
  });

  it('the sixth check of one user in a minute is 429; another user still gets through', async () => {
    rate.enabled = true;
    for (let i = 0; i < 5; i++) await post(undefined, (r) => r.set('x-test-user', 'busy-user')).expect(200);
    const refused = await post(undefined, (r) => r.set('x-test-user', 'busy-user')).expect(429);
    expect(refused.headers['x-ratelimit-limit-account']).toBe('5');
    expect(run).toHaveBeenCalledTimes(5);
    await post(undefined, (r) => r.set('x-test-user', 'other-user')).expect(200);
  });

  it('AI failures are written by the AI error filter with their fixed bodies', async () => {
    run.mockRejectedValueOnce(new AiError('AI_BUSY'));
    expect((await post().expect(429)).body).toMatchObject({ code: 'AI_BUSY' });
    run.mockRejectedValueOnce(new AiError('AI_BUDGET_EXCEEDED'));
    expect((await post().expect(503)).body.code).toBe('AI_BUDGET_EXCEEDED');
    run.mockRejectedValueOnce(new AiError('AI_PROVIDER_AUTH'));
    const auth = await post().expect(503);
    expect(auth.body.code).toBe('AI_UNAVAILABLE');
    expect(JSON.stringify(auth.body)).not.toContain('AI_PROVIDER_AUTH');
    run.mockRejectedValueOnce(new AiError('AI_TIMEOUT'));
    await post().expect(504);
  });

  it('the model call gets a signal that is aborted when the connection closes before the answer', async () => {
    let seen: AbortSignal | undefined;
    const aborted = new Promise<void>((resolve) => {
      run.mockImplementationOnce((input) => new Promise<VendorLeaveCheck>((answer) => {
        seen = input.signal;
        input.signal!.addEventListener('abort', () => { resolve(); answer(VIEW); });
      }));
    });
    const pending = post();
    pending.end(() => undefined);
    await vi.waitFor(() => expect(seen).toBeDefined(), { timeout: 5000 });
    expect(seen!.aborted).toBe(false);
    pending.abort();
    await aborted;
    expect(seen!.aborted).toBe(true);
  });
});
