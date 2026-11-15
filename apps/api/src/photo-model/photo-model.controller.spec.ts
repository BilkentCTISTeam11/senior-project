import { BadRequestException, type INestApplication, NotFoundException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import { ProductPhotoSetService } from '../capture-evidence/product-photo-set.service';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { HttpExceptionFilter } from '../common/http-exception.filter';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { PerUserRateCounter } from '../rate-limit/per-user-throttle';
import { ReviewObjectError, StorageService } from '../storage/storage.service';
import { VENDOR_SCOPED_KEY } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import { CONSENT_POLICY, CONSENT_TEXTS, DEFAULT_CONSENT_POLICY } from '../users/consent';
import { GLBS_PER_MINUTE, RENDERS_PER_MINUTE, STARTS_PER_MINUTE, VendorPhotoModelController } from './photo-model.controller';
import { PhotoModelPause, PhotoModelService } from './photo-model.service';
import { PhotoModelRoundStore } from './round-store';
import { PhotoModelRunStore, type PhotoModelRunRow, type PhotoModelVersionRow } from './run-store';
import { photoModelBuildKey, photoModelGlbKey, photoModelRenderKey, PHOTO_MODEL_VIEWS } from './storage-keys';

/**
 * OC-10a part 7: the vendor's photo-model routes through real HTTP requests, with the real service behind them and fakes
 * under it (no database, no storage, no queue). Each lock is tested by taking it away: the switch, the vendor list, the
 * product's owner, the run's owner, the consent, the caps.
 */
describe('OC-10a photo-model routes', () => {
  let app: INestApplication;
  let pause: PhotoModelPause;
  const VENDOR = '0192f3a4-5b6c-7d8e-9f01-23456789abcd';
  const OTHER_VENDOR = '0192f3a4-5b6c-7d8e-9f01-23456789abce';
  const productId = randomUUID();
  const RUN = '11111111-2222-4333-8444-555555555555';
  const VERSION = '22222222-2222-4333-8444-555555555555';
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);
  const glb = Buffer.concat([Buffer.from('glTF', 'latin1'), Buffer.alloc(40, 1)]);
  const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
  const at = new Date('2026-11-15T10:00:00Z');

  const initial = () => ({
    enabled: true, allowed: [VENDOR] as string[], caller: VENDOR, owner: VENDOR, kind: 'OBJECT', deleted: false, size: { width: 1.5, depth: 0.6, height: 2.1 },
    review: true, evidence: true, capture: 200_000_000n, vendorBudget: 20_000_000n, build: 160_000_000n, v2: true,
    set: { id: 'set-1', uploadedById: 'u', consentVersion: 2, slots: ['FRONT', 'DIAGONAL_LEFT', 'SIDE'], leased: false } as Record<string, unknown> | null,
    callerConsent: true, uploaderConsent: true, enrol: { kind: 'INSERTED', id: RUN } as Record<string, unknown>, inFlightUntil: null as Date | null,
    run: null as PhotoModelRunRow | null, versions: [] as PhotoModelVersionRow[], inReview: false, cancelled: true, scan: [] as { id: string }[],
    aiKey: 'a-key', user: 'caller',
  });
  /** The per-account counter's clock: moved an hour on before every test, so each starts with empty windows. */
  let clock = 0;
  const order: string[] = [];
  const state = initial();
  const runRow = (over: Partial<PhotoModelRunRow> = {}): PhotoModelRunRow => ({
    id: RUN, productId, vendorId: VENDOR, evidenceId: 'set-1', scanAssetId: null, status: 'READY', step: 'READY', failureCode: null, roundOrigin: null, roundLayer: null,
    roundsUsed: 0, resumeAt: null, purgeDueAt: new Date('2026-12-10T00:00:00Z'), purgedAt: null, createdAt: at, finishedAt: null, ...over,
  });
  const versionRow = (over: Partial<PhotoModelVersionRow> = {}): PhotoModelVersionRow => ({
    id: VERSION, runId: RUN, n: 1, roundId: 'r', parentVersionId: null, origin: 'FIRST', layer: null, status: 'READY', failureCode: null, checks: [], frameCount: 3,
    glbKey: photoModelGlbKey(RUN, 1, sha(glb)), renders: PHOTO_MODEL_VIEWS.map((view) => ({ view, key: photoModelRenderKey(RUN, 1, sha(png), view), bytes: png.length })),
    assetId: null, acceptedAt: null, acceptance: null, createdAt: at, renderedAt: at, filesPurged: false, ...over,
  });

  const runs = {
    endDueRunsOfProduct: vi.fn(async (_productId: string) => { order.push('endDueRunsOfProduct'); return []; }),
    enrol: vi.fn(async () => { order.push('enrol'); return state.enrol; }),
    callMayBeInFlightUntil: vi.fn(async () => state.inFlightUntil),
    liveRunForVendor: vi.fn(async (vendorId: string, product: string) => (vendorId === VENDOR && product === productId && state.run && !['FAILED', 'CANCELLED', 'EXPIRED'].includes(state.run.status) ? state.run : null)),
    latestRunForVendor: vi.fn(async (vendorId: string) => (vendorId === VENDOR ? state.run : null)),
    versionsForVendor: vi.fn(async (vendorId: string, runId: string) => (vendorId === VENDOR && runId === RUN ? state.versions : [])),
    productUsage: vi.fn(async () => ({ roundsUsed: 2, spentMicroUsd: 1_000_000n })),
    hasAssetInReview: vi.fn(async () => state.inReview),
    cancelForVendor: vi.fn(async () => state.cancelled),
  };
  const rounds = { questionsForVendor: vi.fn(async () => []) };
  const getObject = vi.fn(async (key: string, _owner: { runId: string; n: number }) => (key.endsWith('.glb') ? { data: glb, contentType: 'model/gltf-binary' } : { data: png, contentType: 'image/png' }));
  const assertOwned = vi.fn(async (row: { vendorId: string } | null, vendorId: string) => { if (!row || row.vendorId !== vendorId) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' }); return row; });
  const consent = vi.fn(async (userId: string) => {
    if (!(userId === 'caller' ? state.callerConsent : state.uploaderConsent)) throw new BadRequestException({ code: 'OBJECT_CAPTURE_CONSENT_OUTDATED', message: 'x' });
    return 2;
  });
  const productRow = () => (state.deleted ? null : { id: productId, vendorId: state.owner, kind: state.kind, deletedAt: null, name: 'Koltuk', ...state.size, category: { name: 'Koltuk' }, vendor: { status: 'APPROVED' } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [VendorPhotoModelController],
      providers: [
        PhotoModelService,
        PhotoModelPause,
        { provide: PhotoModelRunStore, useValue: runs },
        { provide: PhotoModelRoundStore, useValue: rounds },
        { provide: PrismaService, useValue: { product: { findFirst: async (q: { where: { deletedAt: null } }) => { expect(q.where.deletedAt).toBeNull(); return productRow(); } }, $queryRaw: async () => state.scan, $transaction: async (work: (tx: unknown) => unknown) => work({}) } },
        { provide: TenantService, useValue: { assertOwned } },
        { provide: ProductPhotoSetService, useValue: { liveSetOfProduct: async () => state.set } },
        { provide: CaptureEvidenceService, useValue: { get enabled() { return state.evidence; }, assertObjectCaptureConsent: consent } },
        { provide: StorageService, useValue: { get reviewStorageConfigured() { return state.review; }, getPhotoModelObject: getObject } },
        {
          provide: AppConfigService,
          useValue: {
            get photoModel() { return { enabled: state.enabled, maxRounds: 6, productBudgetMicroUsd: 6_000_000n, allowedVendorIds: state.allowed }; },
            get aiCapture() { return { monthlyBudgetMicroUsd: state.capture, vendorMonthlyBudgetMicroUsd: state.vendorBudget, buildMonthlyBudgetMicroUsd: state.build }; },
            get ai() { return { key: state.aiKey }; },
            isProduction: true,
          },
        },
        { provide: PerUserRateCounter, useValue: new PerUserRateCounter(() => clock) },
        { provide: CONSENT_POLICY, useValue: { required: DEFAULT_CONSENT_POLICY.required, latest: { ...DEFAULT_CONSENT_POLICY.latest, OBJECT_CAPTURE: 2 } } },
        { provide: CONSENT_TEXTS, useValue: { sha256: () => 'a'.repeat(64), approved: () => state.v2 } },
      ],
    }).compile();
    pause = moduleRef.get(PhotoModelPause);
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.use((req: { user?: unknown; vendorId?: string }, _res: unknown, next: () => void) => { req.user = { id: state.user, role: 'VENDOR_USER' }; req.vendorId = state.caller; next(); });
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => {
    clock += 3_600_000;
    order.length = 0;
    Object.assign(state, initial());
    for (const mock of [...Object.values(runs), rounds.questionsForVendor, getObject, assertOwned, consent]) mock.mockClear();
    (pause as unknown as { starts: number; claims: number }).starts = 0;
  });

  const base = `/vendor/products/${productId}/photo-model`;
  const http = () => request(app.getHttpServer());
  const routes = (): [string, () => request.Test][] => [
    ['GET', () => http().get(base)], ['POST', () => http().post(base)], ['POST cancel', () => http().post(`${base}/cancel`)],
    ['GET render', () => http().get(`${base}/versions/${VERSION}/renders/front`)], ['GET glb', () => http().get(`${base}/versions/${VERSION}/glb`)],
  ];
  const ready = () => { state.run = runRow(); state.versions = [versionRow()]; };

  it('authorised as the photo-set routes: vendor users of an approved vendor', () => {
    expect(Reflect.getMetadata(ROLES_KEY, VendorPhotoModelController)).toEqual(['VENDOR_USER']);
    expect(Reflect.getMetadata(VENDOR_SCOPED_KEY, VendorPhotoModelController)).toEqual({ access: 'approved' });
  });

  it('PHOTO_MODEL_ENABLED=false: every route answers 503 before the product is read', async () => {
    state.enabled = false;
    ready();
    for (const [name, call] of routes()) {
      const res = await call();
      expect(res.status, name).toBe(503);
      expect(res.body.code, name).toBe('PHOTO_MODEL_UNAVAILABLE');
    }
    expect(assertOwned).not.toHaveBeenCalled();
    expect(runs.enrol).not.toHaveBeenCalled();
  });

  it('a vendor that is not on the list: every route answers 403, whoever owns the product; an empty list opens it for nobody', async () => {
    for (const allowed of [[], [OTHER_VENDOR]]) {
      state.allowed = allowed;
      ready();
      for (const [name, call] of routes()) {
        const res = await call();
        expect(res.status, name).toBe(403);
        expect(res.body.code, name).toBe('PHOTO_MODEL_NOT_OPEN');
      }
    }
    expect(assertOwned).not.toHaveBeenCalled();
    expect(runs.enrol).not.toHaveBeenCalled();
    expect(getObject).not.toHaveBeenCalled();
  });

  it('another vendor\'s product: every route answers 404 through the tenant check; a deleted product too; a SURFACE product 400', async () => {
    state.owner = OTHER_VENDOR;
    ready();
    for (const [name, call] of routes()) expect((await call()).status, name).toBe(404);
    expect(assertOwned).toHaveBeenCalledTimes(5);
    expect(assertOwned.mock.calls.every((call) => call[1] === VENDOR)).toBe(true);
    state.owner = VENDOR;
    state.deleted = true;
    for (const [name, call] of routes()) expect((await call()).status, name).toBe(404);
    state.deleted = false;
    state.kind = 'SURFACE';
    for (const [name, call] of routes()) expect((await call()).status, name).toBe(400);
    expect(runs.enrol).not.toHaveBeenCalled();
    expect(getObject).not.toHaveBeenCalled();
  });

  describe('POST (build my model)', () => {
    it('starts a run: the caller as starter, the vendor from the session, the live set, the newest scan, the caps; answers the projection', async () => {
      state.scan = [{ id: 'scan-9' }];
      runs.enrol.mockImplementationOnce(async () => { state.run = runRow({ status: 'PENDING', step: 'PREPARE' }); return state.enrol; });
      const res = await http().post(base);
      expect(res.status).toBe(201);
      expect(runs.enrol).toHaveBeenCalledTimes(1);
      expect((runs.enrol.mock.calls[0] as unknown[])[0]).toEqual({
        productId, vendorId: VENDOR, evidenceId: 'set-1', startedById: 'caller', scanAssetId: 'scan-9', promptVersion: 'pm-1', caps: { maxRounds: 6, productBudgetMicroUsd: 6_000_000n },
      });
      expect(res.body).toEqual({ run: expect.objectContaining({ id: RUN, status: 'WORKING', step: 'PREPARING', versions: [], questions: [], canCancel: true }), roundsLeft: 4, canStart: false });
    });

    it('the whole gate: a ceiling at 0 or a missing bucket answers 503 without a reason; the unreleased consent text has its own code', async () => {
      for (const change of [{ build: 0n }, { capture: 0n }, { vendorBudget: 0n }, { review: false }, { evidence: false }]) {
        Object.assign(state, initial(), change);
        const res = await http().post(base);
        expect(res.status).toBe(503);
        expect(res.body).toMatchObject({ code: 'PHOTO_MODEL_UNAVAILABLE' });
        expect(res.body.details).toBeUndefined();
      }
      Object.assign(state, initial(), { v2: false });
      expect((await http().post(base)).body.code).toBe('PHOTO_MODEL_CONSENT_TEXT_UNRELEASED');
      expect(runs.enrol).not.toHaveBeenCalled();
      // Reading still works while a ceiling is 0: the rows wait, and the vendor sees them.
      Object.assign(state, initial(), { build: 0n });
      expect((await http().get(base)).status).toBe(200);
    });

    it('refuses without a declared size, a live complete photo set, or the consents; nothing is enrolled', async () => {
      const cases: [Record<string, unknown>, number, string][] = [
        [{ size: { width: 1, depth: 0, height: 1 } }, 409, 'PRODUCT_SIZE_REQUIRED'],
        [{ set: null }, 409, 'PHOTO_SET_REQUIRED'],
        [{ set: { ...initial().set, leased: true } }, 409, 'PHOTO_SET_BUSY'],
        [{ set: { ...initial().set, slots: ['FRONT', 'BACK', 'CLOSEUP'] } }, 409, 'PHOTO_SLOTS_MISSING'],
        [{ callerConsent: false }, 400, 'OBJECT_CAPTURE_CONSENT_OUTDATED'],
        [{ uploaderConsent: false }, 409, 'PHOTO_SET_CONSENT_OUTDATED'],
        [{ set: { ...initial().set, consentVersion: 1 } }, 409, 'PHOTO_SET_CONSENT_OUTDATED'],
        [{ set: { ...initial().set, uploadedById: null } }, 409, 'PHOTO_SET_CONSENT_OUTDATED'],
      ];
      for (const [change, status, code] of cases) {
        Object.assign(state, initial(), change);
        const res = await http().post(base);
        expect([res.status, res.body.code]).toEqual([status, code]);
      }
      expect(runs.enrol).not.toHaveBeenCalled();
      expect(consent).toHaveBeenCalledWith('caller', 'PRODUCT_PHOTOS');
      Object.assign(state, initial(), { set: { ...initial().set, slots: ['FRONT', 'SIDE'] } });
      expect((await http().post(base)).body.details).toEqual({ missing: [['DIAGONAL_LEFT', 'DIAGONAL_RIGHT']] });
    });

    it('the caps refuse a start: the day\'s runs, the product\'s cap, a live run; and no start while a call of the previous run may be in flight', async () => {
      for (const [kind, code] of [['DAY_CAPPED', 'PHOTO_MODEL_DAY_LIMIT'], ['PRODUCT_CAPPED', 'PHOTO_MODEL_PRODUCT_LIMIT'], ['CONFLICT', 'PHOTO_MODEL_RUN_EXISTS'], ['NO_SET', 'PHOTO_SET_REQUIRED']]) {
        state.enrol = { kind };
        const res = await http().post(base);
        expect([res.status, res.body.code]).toEqual([409, code]);
      }
      state.enrol = { kind: 'NO_PRODUCT' };
      expect((await http().post(base)).status).toBe(404);
      state.enrol = { kind: 'INSERTED', id: RUN };
      state.inFlightUntil = new Date('2026-11-15T10:06:40Z');
      const res = await http().post(base);
      expect(res.body).toMatchObject({ code: 'PHOTO_MODEL_PREVIOUS_RUN_ENDING', details: { retryAt: '2026-11-15T10:06:40.000Z' } });
      expect(runs.callMayBeInFlightUntil).toHaveBeenLastCalledWith(productId, 400, expect.anything());
    });

    it('is refused while starts are paused (Blender or the provider\'s configuration)', async () => {
      pause.pauseStarts(60_000);
      const res = await http().post(base);
      expect([res.status, res.body.code]).toEqual([503, 'PHOTO_MODEL_PAUSED']);
      expect(runs.enrol).not.toHaveBeenCalled();
    });

    it('review minor 6: without the provider\'s key the start answers 503 PHOTO_MODEL_UNAVAILABLE and uses no slot of the day; reading still works', async () => {
      for (const aiKey of ['', '   ']) {
        state.aiKey = aiKey;
        const res = await http().post(base);
        expect([res.status, res.body.code]).toEqual([503, 'PHOTO_MODEL_UNAVAILABLE']);
      }
      expect(runs.enrol).not.toHaveBeenCalled();
      expect(runs.endDueRunsOfProduct).not.toHaveBeenCalled();
      expect((await http().get(base)).status).toBe(200);
    });

    it('review minor 1: a due run of the product is ended in a step of its own, before the enrolment transaction; a refused start still leaves it ended', async () => {
      await http().post(base);
      expect(order).toEqual(['endDueRunsOfProduct', 'enrol']);
      expect(runs.endDueRunsOfProduct).toHaveBeenCalledWith(productId);
      // Refused inside the transaction (a call of the previous run may be in flight): the end was made before and outside it.
      order.length = 0;
      state.inFlightUntil = new Date('2026-11-15T10:06:40Z');
      expect((await http().post(base)).body.code).toBe('PHOTO_MODEL_PREVIOUS_RUN_ENDING');
      expect(order).toEqual(['endDueRunsOfProduct', 'enrol']);
    });
  });

  describe('review minor 7: a budget per signed-in account, beside the per-address one', () => {
    it('start and cancel: the eleventh call of one account in a minute is 429, with Retry-After; another account is not affected; the next minute is free again', async () => {
      for (const path of [base, `${base}/cancel`]) {
        for (let i = 0; i < STARTS_PER_MINUTE; i++) expect((await http().post(path)).status, `${path} ${i}`).not.toBe(429);
        const refused = await http().post(path);
        expect(refused.status).toBe(429);
        expect(refused.headers['retry-after']).toBe('60');
        expect(refused.headers['x-ratelimit-limit-account']).toBe(String(STARTS_PER_MINUTE));
      }
      const starts = runs.enrol.mock.calls.length;
      expect(starts).toBe(STARTS_PER_MINUTE);
      state.user = 'colleague';
      expect((await http().post(base)).status).toBe(201);
      state.user = 'caller';
      clock += 60_000;
      expect((await http().post(base)).status).toBe(201);
    });

    it('the file routes: renders and model files each have their own budget per account; a refused read reads nothing', async () => {
      ready();
      for (let i = 0; i < RENDERS_PER_MINUTE; i++) await http().get(`${base}/versions/${VERSION}/renders/front`);
      const reads = getObject.mock.calls.length;
      expect(reads).toBe(RENDERS_PER_MINUTE);
      const refused = await http().get(`${base}/versions/${VERSION}/renders/front`);
      expect(refused.status).toBe(429);
      expect(refused.headers['cache-control']).toBe('private, no-store');
      expect(getObject.mock.calls.length).toBe(reads);
      // The model file's budget is its own.
      for (let i = 0; i < GLBS_PER_MINUTE; i++) expect((await http().get(`${base}/versions/${VERSION}/glb`)).status).toBe(200);
      expect((await http().get(`${base}/versions/${VERSION}/glb`)).status).toBe(429);
      // Reading the run is not budgeted per account (it is polled).
      expect((await http().get(base)).status).toBe(200);
    });
  });

  describe('POST cancel', () => {
    it('cancels the vendor\'s live run through the vendor-scoped store method', async () => {
      ready();
      const res = await http().post(`${base}/cancel`);
      expect(res.status).toBe(200);
      expect(runs.cancelForVendor).toHaveBeenCalledWith(VENDOR, RUN);
    });
    it('409 without a live run, and while an asset of the run is in review', async () => {
      expect((await http().post(`${base}/cancel`)).body.code).toBe('PHOTO_MODEL_NO_RUN');
      ready();
      state.inReview = true;
      expect((await http().post(`${base}/cancel`)).body.code).toBe('PHOTO_MODEL_IN_REVIEW');
      expect(runs.cancelForVendor).not.toHaveBeenCalled();
    });
  });

  describe('GET', () => {
    it('`run: null` for a product without a run; the stores are asked with the session\'s vendor', async () => {
      const res = await http().get(base);
      expect(res.body).toEqual({ run: null, roundsLeft: 4, canStart: true });
      expect(runs.liveRunForVendor).toHaveBeenCalledWith(VENDOR, productId);
      expect(runs.latestRunForVendor).toHaveBeenCalledWith(VENDOR, productId);
    });
    it('a ready run with its version and links; no storage key in the body', async () => {
      ready();
      const res = await http().get(base);
      expect(res.body.run.versions).toHaveLength(1);
      expect(res.body.run.versions[0].glbPath).toBe(`/api/v1${base}/versions/${VERSION}/glb`);
      expect(JSON.stringify(res.body)).not.toMatch(/review\/photo-model|[0-9a-f]{64}/);
      expect(runs.versionsForVendor).toHaveBeenCalledWith(VENDOR, RUN);
      expect(rounds.questionsForVendor).toHaveBeenCalledWith(VENDOR, RUN, 'OPEN');
    });
  });

  describe('a version\'s files', () => {
    it('answers a render and the GLB as private bodies: no-store, same-origin, no ETag; the storage read is bound to the run and version', async () => {
      ready();
      const image = await http().get(`${base}/versions/${VERSION}/renders/front_left`).buffer(true).parse((res, done) => { const parts: Buffer[] = []; res.on('data', (part: Buffer) => parts.push(part)); res.on('end', () => done(null, Buffer.concat(parts))); });
      expect(image.status).toBe(200);
      expect(image.headers).toMatchObject({ 'content-type': 'image/png', 'cache-control': 'private, no-store', 'cross-origin-resource-policy': 'same-origin', 'x-content-type-options': 'nosniff' });
      expect(image.headers.etag).toBeUndefined();
      expect((image.body as Buffer).equals(png)).toBe(true);
      expect(getObject).toHaveBeenLastCalledWith(photoModelRenderKey(RUN, 1, sha(png), 'front_left'), { runId: RUN, n: 1 });

      const model = await http().get(`${base}/versions/${VERSION}/glb`);
      expect(model.status).toBe(200);
      expect(model.headers).toMatchObject({ 'content-type': 'model/gltf-binary', 'cache-control': 'private, no-store', 'cross-origin-resource-policy': 'same-origin' });
      expect(model.headers.etag).toBeUndefined();
      expect(getObject).toHaveBeenLastCalledWith(photoModelGlbKey(RUN, 1, sha(glb)), { runId: RUN, n: 1 });
    });

    it('404, and no storage read: an unknown view, a version of no live run of this vendor, one that is not rendered, purged files, a key that is not the version\'s', async () => {
      const files = [`${base}/versions/${VERSION}/renders/front`, `${base}/versions/${VERSION}/glb`];
      ready();
      expect((await http().get(`${base}/versions/${VERSION}/renders/bottom`)).status).toBe(404);
      expect((await http().get(`${base}/versions/${randomUUID()}/glb`)).status).toBe(404);
      expect((await http().get(`${base}/versions/not-a-uuid/glb`)).status).toBe(400);
      const changes: (() => void)[] = [
        () => { state.run = null; },
        () => { state.run = runRow({ status: 'CANCELLED', finishedAt: at }); },
        () => { state.versions = [versionRow({ status: 'RENDERING', glbKey: null, renders: null })]; },
        () => { state.versions = [versionRow({ filesPurged: true })]; },
        () => { state.versions = [versionRow({ glbKey: photoModelBuildKey(RUN, 1), renders: [] })]; },
        () => { state.versions = [versionRow({ glbKey: photoModelGlbKey('99999999-2222-4333-8444-555555555555', 1, sha(glb)), renders: PHOTO_MODEL_VIEWS.map((view) => ({ view, key: photoModelRenderKey(RUN, 2, sha(png), view), bytes: 1 })) })]; },
      ];
      for (const change of changes) {
        ready();
        change();
        for (const file of files) {
          const res = await http().get(file);
          expect(res.status).toBe(404);
          expect(res.headers['cache-control']).toBe('private, no-store');
        }
      }
      expect(getObject).not.toHaveBeenCalled();
    });

    it('a run that ends while the file is read gives no byte; a storage fault is 503 and names nothing', async () => {
      ready();
      getObject.mockImplementationOnce(async () => { state.run = runRow({ status: 'CANCELLED' }); return { data: png, contentType: 'image/png' }; });
      expect((await http().get(`${base}/versions/${VERSION}/renders/front`)).status).toBe(404);
      ready();
      getObject.mockImplementationOnce(async () => { throw new ReviewObjectError('REVIEW_OBJECT_TIMEOUT'); });
      const res = await http().get(`${base}/versions/${VERSION}/glb`);
      expect([res.status, res.body.code]).toEqual([503, 'PHOTO_MODEL_FILE_UNAVAILABLE']);
      ready();
      getObject.mockImplementationOnce(async () => { throw new ReviewObjectError('REVIEW_OBJECT_MISMATCH'); });
      expect((await http().get(`${base}/versions/${VERSION}/glb`)).status).toBe(404);
    });

    it('review minor 12: an object storage says is not there answers 404 on a live run, not 503', async () => {
      for (const file of ['renders/front', 'glb']) {
        ready();
        getObject.mockImplementationOnce(async () => { throw new ReviewObjectError('REVIEW_OBJECT_MISSING'); });
        const res = await http().get(`${base}/versions/${VERSION}/${file}`);
        expect([res.status, res.body.code]).toEqual([404, 'NOT_FOUND']);
        expect(res.headers['cache-control']).toBe('private, no-store');
      }
    });
  });
});
