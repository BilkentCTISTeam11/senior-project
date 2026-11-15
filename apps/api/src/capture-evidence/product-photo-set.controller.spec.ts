import { type INestApplication, NotFoundException, ValidationPipe } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpExceptionFilter } from '../common/http-exception.filter';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { EvidenceStorage } from '../storage/evidence-storage.service';
import { VENDOR_SCOPED_KEY } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import { CONSENT_POLICY, CONSENT_TEXTS, DEFAULT_CONSENT_POLICY, legalConsentTexts } from '../users/consent';
import { VendorCaptureEvidenceController } from './capture-evidence.controller';
import { CaptureEvidenceService } from './capture-evidence.service';
import { NO_PHOTO_SET_RUNS, PHOTO_SET_RUN_SEAM } from './photo-set-run.seam';
import { PhotoSetWriteGateInterceptor, VendorProductPhotoSetController } from './product-photo-set.controller';
import { ProductPhotoSetService } from './product-photo-set.service';

/**
 * The photo-set routes through a real HTTP request, with the real service behind the real gate and multipart interceptors (no
 * database, no storage): what is refused before the body is read, and what reaches the service.
 */
describe('OC-10a photo-set routes', () => {
  let app: INestApplication;
  const productId = randomUUID();
  const photo = Buffer.alloc(1024, 1);
  const state = { enabled: true, production: false, v2: 'released' as 'none' | 'draft' | 'released', storage: true, kind: 'OBJECT' as string, owner: 'v', deleted: false, allowed: ['v'] as string[] };
  const queryRaw = vi.fn(async () => { throw new Error('the database was read'); });
  const findConsents = vi.fn(async () => { throw new Error('consents were read'); });
  const assertOwned = vi.fn(async (row: { vendorId: string } | null, vendorId: string) => { if (!row || row.vendorId !== vendorId) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' }); return row; });
  let sets: ProductPhotoSetService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [VendorProductPhotoSetController],
      providers: [
        ProductPhotoSetService,
        { provide: PrismaService, useValue: { $queryRaw: queryRaw, userConsent: { findMany: findConsents }, product: { findFirst: async (q: { where: { deletedAt: null } }) => { expect(q.where.deletedAt).toBeNull(); return state.deleted ? null : { id: productId, vendorId: state.owner, kind: state.kind, deletedAt: null }; } } } },
        { provide: TenantService, useValue: { assertOwned } },
        { provide: EvidenceStorage, useValue: { get enabled() { return state.storage; } } },
        { provide: CaptureEvidenceService, useValue: { get enabled() { return state.storage; }, assertObjectCaptureConsent: vi.fn() } },
        { provide: AppConfigService, useValue: { get photoModel() { return { enabled: state.enabled, allowedVendorIds: state.allowed }; }, get isProduction() { return state.production; } } },
        // `none`: the shipped policy. Otherwise as after part 2c: the latest OBJECT_CAPTURE text is version 2.
        { provide: CONSENT_POLICY, useValue: { required: DEFAULT_CONSENT_POLICY.required, get latest() { return state.v2 === 'none' ? DEFAULT_CONSENT_POLICY.latest : { ...DEFAULT_CONSENT_POLICY.latest, OBJECT_CAPTURE: 2 }; } } },
        {
          provide: CONSENT_TEXTS,
          useValue: {
            // `none` is what packages/legal ships today.
            sha256: (type: 'OBJECT_CAPTURE', version: number, locale: string) => (state.v2 === 'none' ? legalConsentTexts.sha256(type, version, locale) : version <= 2 ? 'a'.repeat(64) : undefined),
            approved: (type: 'OBJECT_CAPTURE', version: number, locale: string) => (state.v2 === 'none' ? legalConsentTexts.approved!(type, version, locale) : state.v2 === 'released'),
          },
        },
        { provide: PHOTO_SET_RUN_SEAM, useValue: NO_PHOTO_SET_RUNS },
      ],
    }).compile();
    sets = moduleRef.get(ProductPhotoSetService);
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } }));
    app.use((req: { user?: unknown; vendorId?: string }, _res: unknown, next: () => void) => { req.user = { id: 'u', role: 'VENDOR_USER' }; req.vendorId = 'v'; next(); });
    // Bound to 127.0.0.1 once (see photo-model.controller.spec.ts): supertest's own port-0 listen on `::` can share a port
    // number with another test process on 127.0.0.1.
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => { vi.restoreAllMocks(); queryRaw.mockClear(); findConsents.mockClear(); assertOwned.mockClear(); Object.assign(state, { enabled: true, production: false, v2: 'released', storage: true, kind: 'OBJECT', owner: 'v', deleted: false, allowed: ['v'] }); });

  const base = `/vendor/products/${productId}/photo-set`;
  const post = (path: string, photos: number, fields: Record<string, string> = { slots: 'FRONT,DIAGONAL_LEFT,SIDE' }) => {
    let r = request(app.getHttpServer()).post(path);
    for (const [name, value] of Object.entries(fields)) r = r.field(name, value);
    for (let i = 0; i < photos; i++) r = r.attach('photos', photo, `p${i}.jpg`);
    return r;
  };

  it('authorised as the evidence upload: vendor users of an approved vendor', () => {
    for (const controller of [VendorProductPhotoSetController, VendorCaptureEvidenceController]) {
      expect(Reflect.getMetadata(ROLES_KEY, controller)).toEqual(['VENDOR_USER']);
      expect(Reflect.getMetadata(VENDOR_SCOPED_KEY, controller)).toEqual({ access: 'approved' });
    }
    expect(Reflect.getMetadata(GUARDS_METADATA, VendorProductPhotoSetController)).toEqual(Reflect.getMetadata(GUARDS_METADATA, VendorCaptureEvidenceController));
  });

  it('PHOTO_MODEL_ENABLED=false: the three routes answer 503 PHOTO_MODEL_UNAVAILABLE; no product, consent or database read', async () => {
    state.enabled = false;
    const create = vi.spyOn(sets, 'create');
    const append = vi.spyOn(sets, 'append');
    for (const res of [await post(base, 3), await post(`${base}/photos`, 1, { slots: 'CLOSEUP' }), await request(app.getHttpServer()).get(base)]) {
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('PHOTO_MODEL_UNAVAILABLE');
    }
    expect(create).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    expect(assertOwned).not.toHaveBeenCalled();
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('the gate refuses without touching the request body (switch off; consent text unreleased)', async () => {
    for (const [change, code] of [[{ enabled: false }, 'PHOTO_MODEL_UNAVAILABLE'], [{ v2: 'none', production: true }, 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED']] as const) {
      Object.assign(state, { enabled: true, production: false, v2: 'released' }, change);
      const body = Object.assign(new PassThrough(), { vendorId: 'v' });
      const spies = [vi.spyOn(body, 'read'), vi.spyOn(body, 'on'), vi.spyOn(body, 'pipe')];
      const next = { handle: vi.fn() };
      expect(() => new PhotoSetWriteGateInterceptor(sets).intercept({ switchToHttp: () => ({ getRequest: () => body }) } as never, next)).toThrow(expect.objectContaining({ status: 503, response: expect.objectContaining({ code }) }));
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
      expect(next.handle).not.toHaveBeenCalled();
    }
  });

  it('review M1: a vendor that is not on PHOTO_MODEL_VENDOR_IDS gets 403 PHOTO_MODEL_NOT_OPEN on all three routes, before the body, the product or the consent is read; an empty list opens them for nobody', async () => {
    for (const allowed of [[], ['another-vendor']]) {
      state.allowed = allowed;
      const create = vi.spyOn(sets, 'create');
      const append = vi.spyOn(sets, 'append');
      for (const res of [await post(base, 3), await post(`${base}/photos`, 1, { slots: 'CLOSEUP' }), await request(app.getHttpServer()).get(base)]) {
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('PHOTO_MODEL_NOT_OPEN');
      }
      expect(create).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
    }
    expect(assertOwned).not.toHaveBeenCalled();
    expect(queryRaw).not.toHaveBeenCalled();
    expect(findConsents).not.toHaveBeenCalled();
    // The gate itself: the vendor of the request, before the body; a request without a vendor is refused the same way; the
    // switch comes first, the consent text after.
    state.allowed = ['another-vendor'];
    for (const vendorId of ['v', undefined]) {
      const body = Object.assign(new PassThrough(), { vendorId });
      const read = vi.spyOn(body, 'read');
      const next = { handle: vi.fn() };
      expect(() => new PhotoSetWriteGateInterceptor(sets).intercept({ switchToHttp: () => ({ getRequest: () => body }) } as never, next)).toThrow(expect.objectContaining({ status: 403 }));
      expect(read).not.toHaveBeenCalled();
      expect(next.handle).not.toHaveBeenCalled();
    }
    Object.assign(state, { v2: 'none', production: true });
    expect((await post(base, 3)).body.code).toBe('PHOTO_MODEL_NOT_OPEN');
    state.enabled = false;
    expect((await post(base, 3)).body.code).toBe('PHOTO_MODEL_UNAVAILABLE');
    // The service refuses too, whoever calls it.
    Object.assign(state, { enabled: true, v2: 'released', production: false });
    await expect(sets.create({ vendorId: 'v', productId, userId: 'u', photos: [], slots: 'FRONT', replace: false })).rejects.toMatchObject({ status: 403 });
    await expect(sets.append({ vendorId: 'v', productId, userId: 'u', photos: [], slots: 'FRONT' })).rejects.toMatchObject({ status: 403 });
  });

  it('the gate runs before the multipart interceptor on both uploads', () => {
    for (const handler of [VendorProductPhotoSetController.prototype.create, VendorProductPhotoSetController.prototype.append]) {
      const interceptors = Reflect.getMetadata('__interceptors__', handler) as unknown[];
      expect(interceptors).toHaveLength(2);
      expect(interceptors[0]).toBe(PhotoSetWriteGateInterceptor);
    }
  });

  it('dark without a released version 2: with the shipped texts both uploads answer 503 in production, switch on, storage on', async () => {
    Object.assign(state, { v2: 'none', production: true });
    for (const res of [await post(base, 3), await post(`${base}/photos`, 1, { slots: 'CLOSEUP' })]) {
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('PHOTO_MODEL_CONSENT_TEXT_UNRELEASED');
    }
    // A draft version 2 (part 2c, before the lawyer's release) changes nothing in production.
    state.v2 = 'draft';
    expect((await post(base, 3).expect(503)).body.code).toBe('PHOTO_MODEL_CONSENT_TEXT_UNRELEASED');
    expect(assertOwned).not.toHaveBeenCalled();
    expect(queryRaw).not.toHaveBeenCalled();
    expect(findConsents).not.toHaveBeenCalled();
  });

  it('evidence storage off: 503 EVIDENCE_STORAGE_UNAVAILABLE from the multipart interceptor', async () => {
    state.storage = false;
    expect((await post(base, 3).expect(503)).body.code).toBe('EVIDENCE_STORAGE_UNAVAILABLE');
    expect(assertOwned).not.toHaveBeenCalled();
  });

  it('passes photos, the slots field and replace to the service; 13 photos, a 3 MB photo, a file in another field and an unknown field never reach it', async () => {
    const view = { id: randomUUID(), createdAt: 'x', expiresAt: 'y', photos: [], frontIndex: null, missing: [], maxPhotos: 12 };
    const create = vi.spyOn(sets, 'create').mockResolvedValue(view);
    const append = vi.spyOn(sets, 'append').mockResolvedValue(view);
    expect((await post(base, 12, { slots: 'FRONT', replace: 'true' }).expect(201)).body).toEqual(view);
    expect(create.mock.calls[0]![0]).toMatchObject({ vendorId: 'v', productId, userId: 'u', slots: 'FRONT', replace: true });
    expect(create.mock.calls[0]![0].photos).toHaveLength(12);
    await post(base, 3).expect(201);
    expect(create.mock.calls[1]![0]).toMatchObject({ replace: false });
    await post(`${base}/photos`, 2, { slots: 'CLOSEUP,BACK' }).expect(201);
    expect(append.mock.calls[0]![0]).toMatchObject({ vendorId: 'v', productId, userId: 'u', slots: 'CLOSEUP,BACK' });
    expect(append.mock.calls[0]![0]).not.toHaveProperty('replace');
    create.mockClear();

    expect((await post(base, 13).expect(400)).body.code).toBe('FRAMES_COUNT');
    expect((await request(app.getHttpServer()).post(base).field('slots', 'FRONT').attach('photos', Buffer.alloc(3 * 1024 * 1024, 7), 'big.jpg').expect(413)).body.code).toBe('PAYLOAD_TOO_LARGE');
    expect((await request(app.getHttpServer()).post(base).field('slots', 'FRONT').attach('frames', photo, 'x.jpg').expect(400)).body.code).toBe('FRAMES_COUNT');
    expect((await post(base, 3, { slots: 'FRONT,DIAGONAL_LEFT,SIDE', assetId: randomUUID() }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    expect((await post(base, 3, { slots: 'FRONT,DIAGONAL_LEFT,SIDE', replace: 'yes' }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    expect((await post(`${base}/photos`, 1, { slots: 'CLOSEUP', replace: 'true' }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    expect(create).not.toHaveBeenCalled();
  });

  it('a missing slots field answers PHOTO_SLOTS_INVALID from the service, not a generic validation error', async () => {
    expect((await post(base, 3, {}).expect(400)).body.code).toBe('PHOTO_SLOTS_INVALID');
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('product ownership: another vendor\'s product is 404 on all three routes, a SURFACE product 400; the service is not reached', async () => {
    const create = vi.spyOn(sets, 'create');
    const view = vi.spyOn(sets, 'view');
    state.owner = 'someone-else';
    for (const res of [await post(base, 3), await post(`${base}/photos`, 1, { slots: 'CLOSEUP' }), await request(app.getHttpServer()).get(base)]) expect(res.status).toBe(404);
    expect(assertOwned).toHaveBeenCalledTimes(3);
    Object.assign(state, { owner: 'v', kind: 'SURFACE' });
    expect((await post(base, 3).expect(400)).body.code).toBe('SURFACE_SPEC_INVALID');
    // Neither OBJECT nor SURFACE (a kind added later): 404, as the evidence upload answers.
    state.kind = 'SERVICE';
    for (const res of [await post(base, 3), await post(`${base}/photos`, 1, { slots: 'CLOSEUP' }), await request(app.getHttpServer()).get(base)]) {
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
    }
    // A deleted product is not found by the lookup (deletedAt: null) and is 404 as well.
    Object.assign(state, { kind: 'OBJECT', deleted: true });
    for (const res of [await post(base, 3), await post(`${base}/photos`, 1, { slots: 'CLOSEUP' }), await request(app.getHttpServer()).get(base)]) expect(res.status).toBe(404);
    expect(create).not.toHaveBeenCalled();
    expect(view).not.toHaveBeenCalled();
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('GET returns { photoSet } (null when the product has none)', async () => {
    vi.spyOn(sets, 'view').mockResolvedValueOnce(null);
    expect((await request(app.getHttpServer()).get(base).expect(200)).body).toEqual({ photoSet: null });
  });
});
