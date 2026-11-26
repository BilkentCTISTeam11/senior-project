import { Global, type INestApplication, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SkeletonRunError, skeletonResultValue, type SkeletonRunner } from '@keyif/photo-model';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { realConsentCheck, type FixtureConsentRow } from '../capture-evidence/__fixtures__/consent-check';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { HttpExceptionFilter } from '../common/http-exception.filter';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { PerUserRateCounter } from '../rate-limit/per-user-throttle';
import { TenantGuard, VENDOR_SCOPED_KEY } from '../tenancy/tenant.guard';
import { CAPTURE_MAX_FILE_BYTES, SKELETON_PER_MINUTE, VendorProductCaptureController } from './product-capture.controller';
import { ProductCaptureModule } from './product-capture.module';
import { defaultSkeletonRunner, ProductCaptureService, SKELETON_RUNNER } from './product-capture.service';

/** The shared manifest v2 fixture: frames 0 (depth + confidence, 256 × 192) and 2 (depth only), frame 1 a close-up without depth. */
const MANIFEST = readFileSync(resolve(__dirname, '../../../../packages/photo-model/src/fit/__fixtures__/capture-manifest-v2.json'), 'utf8');
const W = 256, H = 192;
/** A flat wall 1 m in front of the camera: depth everywhere. The wall is taken for the product and fits no chair (§12.4). */
const depth = (w = W, h = H) => { const b = Buffer.alloc(w * h * 4); for (let i = 0; i < w * h; i++) b.writeFloatLE(1, i * 4); return b; };
const conf = (w = W, h = H) => Buffer.alloc(w * h, 2);
const SECRET = 'test-access-secret-at-least-32-characters-long';
const ROUTE = '/vendor/product-captures/skeleton';

describe('OC-12 S7a E5: POST vendor/product-captures/skeleton, through the real JWT, role and tenant guards', () => {
  let app: INestApplication;
  const state = { enabled: true, vendorStatus: 'APPROVED' as string, member: true };
  let clock = 0;
  const jwt = new JwtService();
  const findUser = vi.fn(async () => ({ deletedAt: null, status: 'ACTIVE', suspendedUntil: null }));
  const findMember = vi.fn(async () => (state.member ? { vendorId: 'v', role: 'MEMBER', vendor: { status: state.vendorStatus } } : null));
  // The real runner (a real thread from the built package) unless a test sets `fake`.
  const real = defaultSkeletonRunner();
  let fake: SkeletonRunner | null = null;
  const runner: SkeletonRunner = { get running() { return (fake ?? real).running; }, run: (m, f, o) => (fake ?? real).run(m, f, o) };
  const token = (role = 'VENDOR_USER', sub = 'u') => jwt.sign({ sub, email: 'v@example.test', role, typ: 'access' }, { secret: SECRET });
  // The REAL central OBJECT_CAPTURE check over in-memory grants: 'u' granted the shipped text v1; 'none' nothing;
  // 'old' a grant whose text hash does not match (an outdated wording); 'gone' a withdrawn grant.
  const consents: Record<string, FixtureConsentRow[]> = {
    u: [{ textVersion: 1 }], none: [], old: [{ textVersion: 1, textSha256: 'f'.repeat(64) }], gone: [{ textVersion: 1, withdrawnAt: new Date() }],
  };
  const consent = realConsentCheck(consents);
  const assertConsent = vi.fn(consent.assertObjectCaptureConsent);

  @Global()
  @Module({
    providers: [
      { provide: AppConfigService, useValue: { get productDepthCaptureApiEnabled() { return state.enabled; }, isProduction: false, jwt: { accessSecret: SECRET }, get: (key: string) => key === 'RATE_LIMIT_ENABLED' } },
      { provide: PrismaService, useValue: { user: { findUnique: findUser }, vendorMember: { findUnique: findMember } } },
      { provide: JwtService, useValue: jwt },
      { provide: PerUserRateCounter, useValue: new PerUserRateCounter(() => clock) },
      { provide: CaptureEvidenceService, useValue: { assertObjectCaptureConsent: assertConsent } },
    ],
    exports: [AppConfigService, PrismaService, JwtService, PerUserRateCounter, CaptureEvidenceService],
  })
  class TestInfra {}

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [TestInfra, ProductCaptureModule],
      providers: [{ provide: APP_GUARD, useClass: JwtAuthGuard }, { provide: APP_GUARD, useClass: RolesGuard }, { provide: APP_GUARD, useClass: TenantGuard }],
    }).overrideProvider(SKELETON_RUNNER).useValue(runner).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => { Object.assign(state, { enabled: true, vendorStatus: 'APPROVED', member: true }); fake = null; clock += 61_000; findUser.mockClear(); findMember.mockClear(); assertConsent.mockClear(); });

  const post = (manifest: string | null, files: [string, Buffer][] = [['000.depth', depth()], ['000.conf', conf()], ['002.depth', depth()]], auth: string | null = token()) => {
    let r = request(app.getHttpServer()).post(ROUTE);
    if (auth) r = r.set('Authorization', `Bearer ${auth}`);
    if (manifest !== null) r = r.field('manifest', manifest);
    for (const [name, bytes] of files) r = r.attach('files', bytes, name);
    return r;
  };

  it('is declared for vendor users of an approved vendor; the module provides no storage, database or AI service', () => {
    expect(Reflect.getMetadata(ROLES_KEY, VendorProductCaptureController)).toEqual(['VENDOR_USER']);
    expect(Reflect.getMetadata(VENDOR_SCOPED_KEY, VendorProductCaptureController)).toEqual({ access: 'approved' });
    const providers = Reflect.getMetadata('providers', ProductCaptureModule) as { provide?: unknown }[];
    expect(providers.map((p) => (typeof p === 'function' ? p : p.provide))).toEqual([ProductCaptureService, SKELETON_RUNNER]);
    expect(Reflect.getMetadata('imports', ProductCaptureModule) ?? []).toEqual([]);
  });

  it('200 from the real thread: the SkeletonResult contract (a flat wall: done, template does not match, no sizes sent)', async () => {
    const res = await post(MANIFEST);
    expect(res.status).toBe(200);
    expect(skeletonResultValue(res.body)).toEqual(res.body);
    expect(res.body).toMatchObject({ stage: 'done', templateMatch: false, fitted: null, declared: { width: 0.52, depth: 0.58, height: 0.82 }, declaredUnseen: ['back'] });
  }, 30_000);

  it('review 3: while the switch is off, 404 NOT_FOUND for every caller (no token, wrong role, any vendor) before any guard reads the database', async () => {
    state.enabled = false;
    // Small bodies: the answer comes before the body is read, and a large one would end in EPIPE on the client.
    for (const res of [await post(MANIFEST, [], null), await post(MANIFEST, [], token('END_USER')), await post(MANIFEST, [])]) {
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
    }
    expect(findUser).not.toHaveBeenCalled();
    expect(findMember).not.toHaveBeenCalled();
  });

  it('review 6: 401 AUTH_REQUIRED without a token, 401 TOKEN_INVALID with a bad one, before the body is read', async () => {
    const none = await post(MANIFEST, [], null);
    expect(none.status).toBe(401);
    expect(none.body.code).toBe('AUTH_REQUIRED');
    const bad = await post(MANIFEST, [], 'not-a-token');
    expect(bad.status).toBe(401);
    expect(bad.body.code).toBe('TOKEN_INVALID');
    expect(findMember).not.toHaveBeenCalled();
  });

  it('review 6: 403 for a non-vendor, a vendor not approved, a removed member', async () => {
    const endUser = await post(MANIFEST, [], token('END_USER'));
    expect(endUser.status).toBe(403);
    expect(endUser.body.code).toBe('ROLE_FORBIDDEN');
    state.vendorStatus = 'PENDING';
    const pending = await post(MANIFEST, []);
    expect(pending.status).toBe(403);
    expect(pending.body.code).toBe('VENDOR_NOT_APPROVED');
    state.member = false;
    const removed = await post(MANIFEST, []);
    expect(removed.status).toBe(403);
    expect(removed.body.code).toBe('VENDOR_MEMBERSHIP_ENDED');
  });

  it('OBJECT_CAPTURE consent: a granted current text passes (SCAN_FRAMES, the phone\'s standing), checked once per request', async () => {
    const res = await post(null, []);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('MANIFEST_INVALID');
    expect(assertConsent).toHaveBeenCalledTimes(1);
    expect(assertConsent).toHaveBeenCalledWith('u', 'SCAN_FRAMES');
  });

  it.each([
    ['no grant', 'none', 'OBJECT_CAPTURE_CONSENT_REQUIRED'],
    ['a withdrawn grant', 'gone', 'OBJECT_CAPTURE_CONSENT_REQUIRED'],
    ['a grant of an outdated wording', 'old', 'OBJECT_CAPTURE_CONSENT_OUTDATED'],
  ])('OBJECT_CAPTURE consent: 400 for %s, before the body is read and before any run', async (_name, sub, code) => {
    fake = { running: false, run: vi.fn(async () => { throw new Error('a run started without consent'); }) };
    const res = await post(MANIFEST, [], token('VENDOR_USER', sub));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(code);
    expect(fake.run).not.toHaveBeenCalled();
  });

  it('OBJECT_CAPTURE consent is not asked of a caller the guards refuse (no token, wrong role), nor while the switch is off', async () => {
    expect((await post(MANIFEST, [], null)).status).toBe(401);
    expect((await post(MANIFEST, [], token('END_USER'))).status).toBe(403);
    state.enabled = false;
    expect((await post(MANIFEST, [])).status).toBe(404);
    expect(assertConsent).not.toHaveBeenCalled();
  });

  it.each([
    ['no manifest field', null],
    ['a manifest that is not JSON', '{'],
    ['a manifest of the wrong schema version', MANIFEST.replace('"schemaVersion": 2', '"schemaVersion": 1')],
  ])('400 MANIFEST_INVALID: %s', async (_name, manifest) => {
    const res = await post(manifest);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('MANIFEST_INVALID');
  });

  it('400 CAPTURE_FILE_UNEXPECTED: a file the manifest does not name, a file sent twice, a file in another field', async () => {
    const other = await request(app.getHttpServer()).post(ROUTE).set('Authorization', `Bearer ${token()}`).field('manifest', MANIFEST).attach('photos', depth(), '000.depth');
    for (const res of [await post(MANIFEST, [['000.jpg', depth()]]), await post(MANIFEST, [['000.depth', depth()], ['000.depth', depth()]]), other]) {
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('CAPTURE_FILE_UNEXPECTED');
    }
  });

  it('400 DEPTH_INVALID: a depth or confidence file of the wrong length (from the thread, never a 500)', async () => {
    for (const files of [[['000.depth', Buffer.alloc(100)]], [['000.depth', depth()], ['000.conf', Buffer.alloc(7)]]] as [string, Buffer][][]) {
      const res = await post(MANIFEST, files);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('DEPTH_INVALID');
    }
  }, 30_000);

  it('review 1: 400 DEPTH_TOO_LARGE for a depth map over 256 × 192, even when its file is under 1 MB', async () => {
    const manifest = JSON.parse(MANIFEST) as { frames: { depth: { width: number; height: number } | null }[] };
    manifest.frames[0]!.depth = { ...manifest.frames[0]!.depth!, width: 300, height: 300 };
    const res = await post(JSON.stringify(manifest), [['000.depth', depth(300, 300)], ['000.conf', conf(300, 300)]]);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('DEPTH_TOO_LARGE');
  }, 30_000);

  it('review 1: 503 SKELETON_BUSY while another run is going; 503 SKELETON_TIMEOUT for a run over its limit', async () => {
    fake = { running: true, run: async () => { throw new SkeletonRunError('BUSY', 'busy'); } };
    const busy = await post(MANIFEST);
    expect(busy.status).toBe(503);
    expect(busy.body.code).toBe('SKELETON_BUSY');
    fake = { running: false, run: async () => { throw new SkeletonRunError('TIMEOUT', 'late'); } };
    const late = await post(MANIFEST);
    expect(late.status).toBe(503);
    expect(late.body.code).toBe('SKELETON_TIMEOUT');
  });

  it('review 1: the route waits for the thread; the event loop is not blocked (a second, unrelated request is answered meanwhile)', async () => {
    let release!: () => void;
    fake = { running: true, run: () => new Promise((done) => { release = () => done({ result: { stage: 'failed', failedAt: 'measured', fitted: null, declared: null, unseen: [], declaredUnseen: [], bottomVisible: false, declaredDisagrees: false, templateMatch: true }, glb: null }); }) };
    const slow = post(MANIFEST);
    const slowDone = slow.then((res) => res);
    // While the first waits for its run, an unauthenticated call is answered at once.
    await new Promise((r) => setTimeout(r, 50));
    expect((await post(MANIFEST, [], null)).status).toBe(401);
    release();
    expect((await slowDone).status).toBe(200);
  });

  it('preview: ?model=glb adds the model only when the run has one; without it there is no model key', async () => {
    const done = { stage: 'done' as const, fitted: { width: 0.8, depth: 0.4, height: 0.9 }, declared: null, unseen: [], declaredUnseen: [], bottomVisible: false, declaredDisagrees: false, templateMatch: true };
    const glb = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]);
    const run = vi.fn(async (_m: unknown, _f: unknown, o?: { withGlb?: boolean }) => ({ result: done, glb: o?.withGlb ? glb : null }));
    fake = { running: false, run: run as never };
    const withModel = await request(app.getHttpServer()).post(`${ROUTE}?model=glb`).set('Authorization', `Bearer ${token()}`).field('manifest', MANIFEST);
    expect(withModel.status).toBe(200);
    expect(withModel.body.model).toEqual({ format: 'glb', base64: Buffer.from(glb).toString('base64'), bytes: 8 });
    expect(skeletonResultValue(withModel.body)).toEqual(done);
    const plain = await post(MANIFEST, []);
    expect(plain.status).toBe(200);
    expect(plain.body).not.toHaveProperty('model');
    expect(run.mock.calls.map((c) => c[2])).toEqual([{ withGlb: true }, { withGlb: false }]);
  });

  it('preview from the real thread: the flat wall does not match, so ?model=glb carries no model (§12.4)', async () => {
    const res = await request(app.getHttpServer()).post(`${ROUTE}?model=glb`).set('Authorization', `Bearer ${token()}`).field('manifest', MANIFEST)
      .attach('files', depth(), '000.depth').attach('files', conf(), '000.conf').attach('files', depth(), '002.depth');
    expect(res.status).toBe(200);
    expect(res.body.templateMatch).toBe(false);
    expect(res.body).not.toHaveProperty('model');
  }, 30_000);

  it('413 PAYLOAD_TOO_LARGE for a file over 1 MB', async () => {
    const res = await post(MANIFEST, [['000.depth', Buffer.alloc(CAPTURE_MAX_FILE_BYTES + 1)]]);
    expect(res.status).toBe(413);
    expect(res.body.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('400 MULTIPART_LIMIT for a second text field; 400 MULTIPART_INVALID for a malformed body', async () => {
    const extra = await request(app.getHttpServer()).post(ROUTE).set('Authorization', `Bearer ${token()}`).field('manifest', MANIFEST).field('other', 'x');
    expect(extra.status).toBe(400);
    expect(extra.body.code).toBe('MULTIPART_LIMIT');
    const broken = await request(app.getHttpServer()).post(ROUTE).set('Authorization', `Bearer ${token()}`)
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
