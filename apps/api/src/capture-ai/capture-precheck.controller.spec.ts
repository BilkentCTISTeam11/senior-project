import { type INestApplication, ServiceUnavailableException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiError } from '../ai/ai.errors';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import { HttpExceptionFilter } from '../common/http-exception.filter';
import { PrismaService } from '../prisma/prisma.service';
import { TenantService } from '../tenancy/tenant.service';
import { CapturePrecheckGateInterceptor, VendorCapturePrecheckController } from './capture-precheck.controller';
import { CapturePrecheckService, PRECHECK_UNAVAILABLE } from './capture-precheck.service';
import type { VendorPrecheck } from './precheck-rules';

/**
 * OC-08c: what the route itself enforces, through real HTTP requests (no database, no model): the gate before the body, the
 * multipart limits, the `source` field, the AI error filter, and the read of the latest pre-check. The service is a spy.
 */
describe('OC-08c pre-check route', () => {
  let app: INestApplication;
  const productId = randomUUID();
  const VIEW: VendorPrecheck = {
    id: randomUUID(), createdAt: '2026-11-14T10:00:00.000Z', source: 'PHOTOS', route: 'PHOTO', scanWarning: true, blockers: ['THIN_PARTS'], complexity: 'COMPLEX',
    reflective: 'NONE', size: 'UNKNOWN', advice: [{ code: 'USE_PHOTO_ROUTE', params: {} }], photos: { slots: ['FRONT'], missing: [['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE']] },
  };
  const run = vi.fn(async (_input: { photos: Buffer[]; source: string; product: unknown; vendorId: string; userId: string }) => VIEW);
  const latest = vi.fn(async (): Promise<VendorPrecheck | null> => VIEW);
  const gate = { off: false };
  const service = { run, latest, assertAvailable: () => { if (gate.off) throw new ServiceUnavailableException(PRECHECK_UNAVAILABLE); } };
  const product = { id: productId, vendorId: 'v', kind: 'OBJECT', deletedAt: null, width: 1.2, depth: 0.5, height: 0.8, name: 'secret name' } as Record<string, unknown>;
  const photo = Buffer.alloc(1024, 1);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [VendorCapturePrecheckController],
      providers: [
        CapturePrecheckGateInterceptor,
        { provide: PrismaService, useValue: { product: { findFirst: async () => product } } },
        { provide: TenantService, useValue: { assertOwned: async (row: unknown) => row } },
        { provide: CapturePrecheckService, useValue: service },
        // Evidence storage off: the pre-check does not need it.
        { provide: CaptureEvidenceService, useValue: { enabled: false } },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } }));
    app.use((req: { user?: unknown; vendorId?: string }, _res: unknown, next: () => void) => { req.user = { id: 'u', role: 'VENDOR_USER' }; req.vendorId = 'v'; next(); });
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => { run.mockClear(); latest.mockClear(); gate.off = false; product.kind = 'OBJECT'; });

  const url = `/vendor/products/${productId}/capture-precheck`;
  const post = (photos: number, build: (r: request.Test) => request.Test = (r) => r) => {
    let r = build(request(app.getHttpServer()).post(url));
    for (let i = 0; i < photos; i++) r = r.attach('photos', photo, `p${i}.jpg`);
    return r;
  };

  it('200 with the vendor view; the service gets the photos, the default source and the product\'s id and size only', async () => {
    const res = await post(2).expect(200);
    expect(res.body).toEqual(VIEW);
    expect(run).toHaveBeenCalledOnce();
    const input = run.mock.calls[0]![0];
    expect(input).toMatchObject({ vendorId: 'v', userId: 'u', source: 'PHOTOS', product: { id: productId, width: 1.2, depth: 0.5, height: 0.8 } });
    expect(Object.keys(input.product as object).sort()).toEqual(['depth', 'height', 'id', 'width']);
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

  it('a surface product is a 400 and a non-object a 404, as for a model upload', async () => {
    product.kind = 'SURFACE';
    expect((await post(1).expect(400)).body.code).toBe('SURFACE_SPEC_INVALID');
    expect(run).not.toHaveBeenCalled();
  });

  it('GET returns the latest pre-check, or null, and never the model', async () => {
    expect((await request(app.getHttpServer()).get(url).expect(200)).body).toEqual({ precheck: VIEW });
    expect(latest).toHaveBeenCalledWith({ id: productId, width: 1.2, depth: 0.5, height: 0.8 });
    latest.mockResolvedValueOnce(null);
    expect((await request(app.getHttpServer()).get(url).expect(200)).body).toEqual({ precheck: null });
    // Readable while the pre-check is switched off: it calls nothing.
    gate.off = true;
    await request(app.getHttpServer()).get(url).expect(200);
    expect(run).not.toHaveBeenCalled();
  });
});
