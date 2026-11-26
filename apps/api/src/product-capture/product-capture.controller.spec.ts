import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { skeletonResultValue } from '@keyif/photo-model';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { HttpExceptionFilter } from '../common/http-exception.filter';
import { AppConfigService } from '../config/app-config.service';
import { PerUserRateCounter } from '../rate-limit/per-user-throttle';
import { VENDOR_SCOPED_KEY } from '../tenancy/tenant.guard';
import {
  CAPTURE_MAX_FILE_BYTES, ProductCaptureGateInterceptor, SKELETON_PER_MINUTE, VendorProductCaptureController,
} from './product-capture.controller';
import { ProductCaptureService } from './product-capture.service';
import { ProductCaptureModule } from './product-capture.module';

/** The shared manifest v2 fixture: frames 0 (depth + confidence, 256 × 192) and 2 (depth only), frame 1 a close-up without depth. */
const MANIFEST = readFileSync(resolve(__dirname, '../../../../packages/photo-model/src/fit/__fixtures__/capture-manifest-v2.json'), 'utf8');
const W = 256, H = 192;
/** A flat wall 1 m in front of the camera: depth everywhere. The wall is taken for the product and fits no chair (§12.4). */
const depth = () => { const b = Buffer.alloc(W * H * 4); for (let i = 0; i < W * H; i++) b.writeFloatLE(1, i * 4); return b; };
const conf = () => Buffer.alloc(W * H, 2);

describe('OC-12 S7a E5: POST vendor/product-captures/skeleton', () => {
  let app: INestApplication;
  const state = { enabled: true };
  let clock = 0;
  let captures: ProductCaptureService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [VendorProductCaptureController],
      providers: [
        ProductCaptureService,
        {
          provide: AppConfigService,
          useValue: { get productDepthCaptureApiEnabled() { return state.enabled; }, isProduction: false, get: (key: string) => key === 'RATE_LIMIT_ENABLED' },
        },
        { provide: PerUserRateCounter, useValue: new PerUserRateCounter(() => clock) },
      ],
    }).compile();
    captures = moduleRef.get(ProductCaptureService);
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new HttpExceptionFilter());
    app.use((req: { user?: unknown; vendorId?: string }, _res: unknown, next: () => void) => { req.user = { id: 'u', role: 'VENDOR_USER' }; req.vendorId = 'v'; next(); });
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => { state.enabled = true; clock += 61_000; vi.restoreAllMocks(); });

  const post = (manifest: string | null, files: [string, Buffer][] = [['000.depth', depth()], ['000.conf', conf()], ['002.depth', depth()]], field = 'files') => {
    let r = request(app.getHttpServer()).post('/vendor/product-captures/skeleton');
    if (manifest !== null) r = r.field('manifest', manifest);
    for (const [name, bytes] of files) r = r.attach(field, bytes, name);
    return r;
  };

  it('is authorised for vendor users of an approved vendor', () => {
    expect(Reflect.getMetadata(ROLES_KEY, VendorProductCaptureController)).toEqual(['VENDOR_USER']);
    expect(Reflect.getMetadata(VENDOR_SCOPED_KEY, VendorProductCaptureController)).toEqual({ access: 'approved' });
  });

  it('the module provides no storage, database or AI service', () => {
    const providers = (Reflect.getMetadata('providers', ProductCaptureModule) as unknown[]) ?? [];
    const imports = (Reflect.getMetadata('imports', ProductCaptureModule) as unknown[]) ?? [];
    expect(providers).toEqual([ProductCaptureService]);
    expect(imports).toEqual([]);
  });

  it('200: a valid capture answers the SkeletonResult contract (a flat wall: done, template does not match, no sizes sent)', async () => {
    const res = await post(MANIFEST);
    expect(res.status).toBe(200);
    expect(skeletonResultValue(res.body)).toEqual(res.body);
    expect(res.body).toMatchObject({ stage: 'done', templateMatch: false, fitted: null, declared: { width: 0.52, depth: 0.58, height: 0.82 }, declaredUnseen: ['back'] });
  });

  it('404 NOT_FOUND while the switch is off, and the gate does not touch the body', async () => {
    state.enabled = false;
    const spy = vi.spyOn(captures, 'skeleton');
    // A small body: the route answers before reading it and closes, so a large one would end in EPIPE on the client.
    const res = await post(MANIFEST, []);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
    expect(spy).not.toHaveBeenCalled();
    const body = new PassThrough();
    const spies = [vi.spyOn(body, 'read'), vi.spyOn(body, 'on'), vi.spyOn(body, 'pipe')];
    const next = { handle: vi.fn() };
    expect(() => new ProductCaptureGateInterceptor(captures).intercept({ switchToHttp: () => ({ getRequest: () => body }) } as never, next))
      .toThrow(expect.objectContaining({ status: 404 }));
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    expect(next.handle).not.toHaveBeenCalled();
  });

  it.each([
    ['no manifest field', null, 'MANIFEST_INVALID'],
    ['a manifest that is not JSON', '{', 'MANIFEST_INVALID'],
    ['a manifest of the wrong schema version', MANIFEST.replace('"schemaVersion": 2', '"schemaVersion": 1'), 'MANIFEST_INVALID'],
  ])('400 %s', async (_name, manifest, code) => {
    const res = await post(manifest);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(code);
  });

  it('400 CAPTURE_FILE_UNEXPECTED: a file the manifest does not name, a file sent twice, a file in another field', async () => {
    for (const res of [
      await post(MANIFEST, [['000.jpg', depth()]]),
      await post(MANIFEST, [['000.depth', depth()], ['000.depth', depth()]]),
      await post(MANIFEST, [['000.depth', depth()]], 'photos'),
    ]) {
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('CAPTURE_FILE_UNEXPECTED');
    }
  });

  it('400 DEPTH_INVALID: a depth or confidence file of the wrong length (never a 500)', async () => {
    for (const files of [[['000.depth', Buffer.alloc(100)]], [['000.depth', depth()], ['000.conf', Buffer.alloc(7)]]] as [string, Buffer][][]) {
      const res = await post(MANIFEST, files);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('DEPTH_INVALID');
    }
  });

  it('413 PAYLOAD_TOO_LARGE for a file over 1 MB', async () => {
    const res = await post(MANIFEST, [['000.depth', Buffer.alloc(CAPTURE_MAX_FILE_BYTES + 1)]]);
    expect(res.status).toBe(413);
    expect(res.body.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('400 MULTIPART_LIMIT for a second text field; 400 MULTIPART_INVALID for a malformed body', async () => {
    const extra = await request(app.getHttpServer()).post('/vendor/product-captures/skeleton').field('manifest', MANIFEST).field('other', 'x');
    expect(extra.status).toBe(400);
    expect(extra.body.code).toBe('MULTIPART_LIMIT');
    const broken = await request(app.getHttpServer()).post('/vendor/product-captures/skeleton')
      .set('Content-Type', 'multipart/form-data; boundary=xyz').send('--xyz\r\nContent-Disposition: form-data; name="manifest"\r\n\r\n{');
    expect(broken.status).toBe(400);
    expect(broken.body.code).toBe('MULTIPART_INVALID');
  });

  it(`429 above ${SKELETON_PER_MINUTE} a minute per account`, async () => {
    // Small bodies (a 429 is answered before the body is read).
    for (let i = 0; i < SKELETON_PER_MINUTE; i++) expect((await post(null, [])).status).toBe(400);
    expect((await post(null, [])).status).toBe(429);
  });
});
