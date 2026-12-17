import { BadRequestException, type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpExceptionFilter } from '../common/http-exception.filter';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { TenantService } from '../tenancy/tenant.service';
import { VendorCaptureEvidenceController } from './capture-evidence.controller';
import { CaptureEvidenceService } from './capture-evidence.service';
import { EVIDENCE_MAX_FRAME_BYTES, EvidenceFramesInterceptor } from './evidence-frames.interceptor';

/**
 * What only the multipart interceptor enforces, through a real HTTP request (no database, no storage): the service is a spy
 * that must never be reached for a refused body. The same cases run against the whole app in test/capture-evidence.e2e.ts.
 */
describe('OC-05 evidence multipart limits', () => {
  let app: INestApplication;
  const upload = vi.fn(async (input: { frames: Buffer[] }) => ({ id: randomUUID(), frames: input.frames.length, expiresAt: new Date().toISOString() }));
  const service = { upload, enabled: true };
  const config = { objectCaptureScanEnabled: true };
  const productId = randomUUID();
  const assetId = randomUUID();
  const frame = Buffer.alloc(1024, 1);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [VendorCaptureEvidenceController],
      providers: [
        { provide: PrismaService, useValue: { product: { findFirst: async () => ({ id: productId, vendorId: 'v', kind: 'OBJECT', deletedAt: null }) } } },
        { provide: TenantService, useValue: { assertOwned: async (row: unknown) => row } },
        { provide: CaptureEvidenceService, useValue: service },
        { provide: AppConfigService, useValue: config },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } }));
    app.use((req: { user?: unknown; vendorId?: string }, _res: unknown, next: () => void) => { req.user = { id: 'u', role: 'VENDOR_USER' }; req.vendorId = 'v'; next(); });
    // Bound to 127.0.0.1 once (see photo-model.controller.spec.ts): supertest's own port-0 listen on `::` can share a port
    // number with another test process on 127.0.0.1.
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => { upload.mockClear(); service.enabled = true; config.objectCaptureScanEnabled = true; });

  const post = (frames: number, build: (r: request.Test) => request.Test = r => r) => {
    let r = request(app.getHttpServer()).post(`/vendor/products/${productId}/capture-evidence`).field('assetId', assetId);
    r = build(r);
    for (let i = 0; i < frames; i++) r = r.attach('frames', frame, `f${i}.jpg`);
    return r;
  };

  it('OC-19: 403 OBJECT_CAPTURE_SCAN_OFF while the phone scan is off, before the body is read; the service is never reached', async () => {
    config.objectCaptureScanEnabled = false;
    const res = await post(1).expect(403);
    expect(res.body).toMatchObject({ code: 'OBJECT_CAPTURE_SCAN_OFF' });
    expect(upload).not.toHaveBeenCalled();
  });

  it('passes 1 and 12 frames to the service', async () => {
    expect((await post(1).expect(201)).body).toMatchObject({ frames: 1 });
    expect((await post(12).expect(201)).body).toMatchObject({ frames: 12 });
    expect(upload.mock.calls[1]![0]).toMatchObject({ assetId, userId: 'u' });
    expect(upload.mock.calls[1]![0]).not.toHaveProperty('consentVersion');
  });

  it('OC-08 part 4: the former consentVersion field is an unknown field (400 VALIDATION_FAILED), the handler is never reached', async () => {
    const res = await post(1, r => r.field('consentVersion', '1')).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(upload).not.toHaveBeenCalled();
  });

  it('0 frames reaches the handler, which answers FRAMES_COUNT through the service', async () => {
    upload.mockRejectedValueOnce(new BadRequestException({ code: 'FRAMES_COUNT', message: 'x' }));
    expect((await post(0).expect(400)).body.code).toBe('FRAMES_COUNT');
    expect(upload.mock.calls[0]![0].frames).toEqual([]);
  });

  it('13 frames: 400 FRAMES_COUNT before the handler', async () => {
    expect((await post(13).expect(400)).body).toMatchObject({ statusCode: 400, code: 'FRAMES_COUNT' });
    expect(upload).not.toHaveBeenCalled();
  });

  it('a file in another field: 400 FRAMES_COUNT', async () => {
    expect((await post(1, r => r.attach('file', frame, 'x.glb')).expect(400)).body.code).toBe('FRAMES_COUNT');
    expect(upload).not.toHaveBeenCalled();
  });

  it('evidence writes off: 503 through HTTP, the handler never reached', async () => {
    service.enabled = false;
    const res = await post(1).expect(503);
    expect(res.body.code).toBe('EVIDENCE_STORAGE_UNAVAILABLE');
    expect(upload).not.toHaveBeenCalled();
  });

  it('evidence writes off: the interceptor refuses without touching the request body', async () => {
    const body = new PassThrough();
    const read = vi.spyOn(body, 'read');
    const on = vi.spyOn(body, 'on');
    const pipe = vi.spyOn(body, 'pipe');
    const context = { switchToHttp: () => ({ getRequest: () => Object.assign(body, { headers: { 'content-type': 'multipart/form-data; boundary=x' } }), getResponse: () => ({}) }) };
    const next = { handle: vi.fn() };
    const interceptor = new EvidenceFramesInterceptor({ enabled: false } as CaptureEvidenceService);
    await expect(interceptor.intercept(context as never, next)).rejects.toMatchObject({ status: 503, response: { code: 'EVIDENCE_STORAGE_UNAVAILABLE' } });
    expect(read).not.toHaveBeenCalled();
    expect(on).not.toHaveBeenCalled();
    expect(pipe).not.toHaveBeenCalled();
    expect(next.handle).not.toHaveBeenCalled();
  });

  it('a 3 MB frame (over the 2 MB limit): 413 PAYLOAD_TOO_LARGE', async () => {
    expect(EVIDENCE_MAX_FRAME_BYTES).toBe(2 * 1024 * 1024);
    const res = await request(app.getHttpServer()).post(`/vendor/products/${productId}/capture-evidence`).field('assetId', assetId).attach('frames', Buffer.alloc(3 * 1024 * 1024, 7), 'big.jpg').expect(413);
    expect(res.body.code).toBe('PAYLOAD_TOO_LARGE');
    expect(upload).not.toHaveBeenCalled();
  });

  it('a 5 MB frame: 413 PAYLOAD_TOO_LARGE before the handler', async () => {
    const big = Buffer.alloc(5 * 1024 * 1024, 7);
    expect(big.length).toBeGreaterThan(EVIDENCE_MAX_FRAME_BYTES);
    const res = await request(app.getHttpServer()).post(`/vendor/products/${productId}/capture-evidence`).field('assetId', assetId).attach('frames', big, 'big.jpg').expect(413);
    expect(res.body).toMatchObject({ statusCode: 413, code: 'PAYLOAD_TOO_LARGE' });
    expect(upload).not.toHaveBeenCalled();
  });

  it('too many parts or fields: 400 MULTIPART_LIMIT before the handler', async () => {
    const many = await post(1, r => { for (let i = 0; i < 20; i++) r = r.field(`x${i}`, 'y'); return r; }).expect(400);
    expect(many.body.code).toBe('MULTIPART_LIMIT');
    const long = await post(1, r => r.field('note', 'z'.repeat(1000))).expect(400);
    expect(long.body.code).toBe('MULTIPART_LIMIT');
    expect(upload).not.toHaveBeenCalled();
  });

  it('a non-multipart body: the DTO refuses it (no assetId)', async () => {
    const res = await request(app.getHttpServer()).post(`/vendor/products/${productId}/capture-evidence`).send({}).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(upload).not.toHaveBeenCalled();
  });
});
