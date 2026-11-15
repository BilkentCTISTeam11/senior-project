import { BadRequestException, type INestApplication, NotFoundException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { ADMIN_AREA_KEY, adminMay } from '../admin/admin-access';
import { AuditService } from '../audit/audit.service';
import { AdminRole } from '../generated/prisma/client';
import { AdminPhotoModelController } from './admin-photo-model.controller';
import { GLBS_PER_MINUTE, RENDERS_PER_MINUTE, ROUNDS_PER_MINUTE, STARTS_PER_MINUTE, VendorPhotoModelController } from './photo-model.controller';
import { PhotoModelPause, PhotoModelService } from './photo-model.service';
import { PhotoModelRoundStore, type CorrectionRow, type QuestionRow, type QueueRoundOutcome } from './round-store';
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
  let service: PhotoModelService;
  let uncalibrated: () => boolean;
  const VENDOR = '0192f3a4-5b6c-7d8e-9f01-23456789abcd';
  const OTHER_VENDOR = '0192f3a4-5b6c-7d8e-9f01-23456789abce';
  const productId = randomUUID();
  const RUN = '11111111-2222-4333-8444-555555555555';
  const VERSION = '22222222-2222-4333-8444-555555555555';
  const VERSION_2 = '33333333-2222-4333-8444-555555555555';
  const QUESTION = '44444444-2222-4333-8444-555555555555';
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);
  const glb = Buffer.concat([Buffer.from('glTF', 'latin1'), Buffer.alloc(40, 1)]);
  const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
  const at = new Date('2026-11-15T10:00:00Z');

  const initial = () => ({
    enabled: true, allowed: [VENDOR] as string[], caller: VENDOR, owner: VENDOR, kind: 'OBJECT', deleted: false, size: { width: 1.5, depth: 0.6, height: 2.1 },
    review: true, evidence: true, capture: 200_000_000n, vendorBudget: 20_000_000n, build: 160_000_000n, v2: true,
    set: { id: 'set-1', uploadedById: 'u', consentVersion: 2, slots: ['FRONT', 'DIAGONAL_LEFT', 'SIDE'], leased: false, frameCount: 4 } as Record<string, unknown> | null,
    callerConsent: true, uploaderConsent: true, enrol: { kind: 'INSERTED', id: RUN } as Record<string, unknown>, inFlightUntil: null as Date | null,
    run: null as PhotoModelRunRow | null, versions: [] as PhotoModelVersionRow[], inReview: false, cancelled: true, scan: [] as { id: string }[],
    aiKey: 'a-key', user: 'caller',
    // Part 9.
    questions: [] as QuestionRow[], corrections: [] as CorrectionRow[], queued: { kind: 'QUEUED', roundId: 'round-2' } as QueueRoundOutcome, sizeAnswered: true,
    frameCount: 4,
  });
  /** The per-account counter's clock: moved an hour on before every test, so each starts with empty windows. */
  let clock = 0;
  const order: string[] = [];
  const state = initial();
  const runRow = (over: Partial<PhotoModelRunRow> = {}): PhotoModelRunRow => ({
    id: RUN, productId, vendorId: VENDOR, evidenceId: 'set-1', scanAssetId: null, status: 'READY', step: 'READY', failureCode: null, roundOrigin: null, roundLayer: null, roundId: null,
    // Due in 25 days from the moment of the test, not on a fixed date: a fixed date passes, and the run then reads as ended.
    roundsUsed: 0, resumeAt: null, purgeDueAt: new Date(Date.now() + 25 * 86_400_000), purgedAt: null, createdAt: at, finishedAt: null, ...over,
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
    answerSizeQuestion: vi.fn(async (_input: unknown, _tx: unknown) => { order.push('answerSizeQuestion'); return state.sizeAnswered; }),
    resetProductCaps: vi.fn(async () => 2),
  };
  const rounds = {
    questionsForVendor: vi.fn(async (_vendorId: string, _runId: string, status: string | null) => state.questions.filter((question) => status === null || question.status === status)),
    correctionsForVendor: vi.fn(async () => state.corrections),
    queueRound: vi.fn(async (_input: Record<string, unknown>) => state.queued),
  };
  const productUpdate = vi.fn(async (_query: unknown) => { order.push('product.update'); return {}; });
  const auditRecord = vi.fn(async (_entry: unknown, _tx: unknown) => ({ createdAt: at }));
  const getObject = vi.fn(async (key: string, _owner: { runId: string; n: number }) => (key.endsWith('.glb') ? { data: glb, contentType: 'model/gltf-binary' } : { data: png, contentType: 'image/png' }));
  const assertOwned = vi.fn(async (row: { vendorId: string } | null, vendorId: string) => { if (!row || row.vendorId !== vendorId) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' }); return row; });
  const consent = vi.fn(async (userId: string) => {
    if (!(userId === 'caller' ? state.callerConsent : state.uploaderConsent)) throw new BadRequestException({ code: 'OBJECT_CAPTURE_CONSENT_OUTDATED', message: 'x' });
    return 2;
  });
  const productRow = () => (state.deleted ? null : { id: productId, vendorId: state.owner, kind: state.kind, deletedAt: null, name: 'Koltuk', ...state.size, category: { name: 'Koltuk' }, vendor: { status: 'APPROVED' } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [VendorPhotoModelController, AdminPhotoModelController],
      providers: [
        PhotoModelService,
        PhotoModelPause,
        { provide: PhotoModelRunStore, useValue: runs },
        { provide: PhotoModelRoundStore, useValue: rounds },
        { provide: AuditService, useValue: { record: auditRecord } },
        {
          provide: PrismaService,
          useValue: {
            product: {
              findFirst: async (q: { where: { deletedAt: null } }) => { expect(q.where.deletedAt).toBeNull(); return productRow(); },
              findUnique: async () => (state.deleted ? null : { id: productId, name: 'Koltuk' }),
              update: productUpdate,
            },
            $queryRaw: async () => state.scan,
            $transaction: async (work: (tx: unknown) => unknown) => work({ product: { update: productUpdate } }),
          },
        },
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
    service = moduleRef.get(PhotoModelService);
    uncalibrated = service.sizeQuestionCalibrated;
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.use((req: { user?: unknown; vendorId?: string }, _res: unknown, next: () => void) => { req.user = { id: state.user, role: 'VENDOR_USER' }; req.vendorId = state.caller; next(); });
    // Review of part 9 (flaky under parallel load): bound to 127.0.0.1 once, here. Left to supertest, every request listens
    // on port 0 of `::` and then connects to 127.0.0.1:<port>; on macOS another test process can hold 127.0.0.1 on the same
    // port number, and the request reaches ITS app (a 404 without a code: "Cannot POST").
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => {
    clock += 3_600_000;
    order.length = 0;
    Object.assign(state, initial());
    // Review of part 9 (flaky under load): `mockReset` (not `mockClear`) also drops a `mockImplementationOnce` a test left
    // unconsumed (a test that failed or stopped early), which would otherwise answer a call of the NEXT test. Each mock goes
    // back to the implementation it was made with.
    for (const mock of [...Object.values(runs), ...Object.values(rounds), getObject, assertOwned, consent, productUpdate, auditRecord]) mock.mockReset();
    (pause as unknown as { starts: number; claims: number }).starts = 0;
  });

  const base = `/vendor/products/${productId}/photo-model`;
  const http = () => request(app.getHttpServer());
  const routes = (): [string, () => request.Test][] => [
    ['GET', () => http().get(base)], ['POST', () => http().post(base)], ['POST cancel', () => http().post(`${base}/cancel`)],
    ['GET render', () => http().get(`${base}/versions/${VERSION}/renders/front`)], ['GET glb', () => http().get(`${base}/versions/${VERSION}/glb`)],
    // Part 9: every route that queues a round, with a body that would otherwise be taken.
    ['POST corrections', () => http().post(`${base}/corrections`).send({ layer: 'PARTS', points: [{ text: 'Ayaklar daha ince' }] })],
    ['POST answers', () => http().post(`${base}/answers`).send({ answers: [{ questionId: QUESTION, answer: { yes: true } }] })],
    ['POST size-answer', () => http().post(`${base}/size-answer`).send({ choice: 'KEEP_ENTERED' })],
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
    expect(assertOwned).toHaveBeenCalledTimes(8);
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
        productId, vendorId: VENDOR, evidenceId: 'set-1', startedById: 'caller', scanAssetId: 'scan-9', promptVersion: 'pm-3', caps: { maxRounds: 6, productBudgetMicroUsd: 6_000_000n },
      });
      expect(res.body).toEqual({
        run: expect.objectContaining({ id: RUN, status: 'WORKING', step: 'PREPARING', versions: [], questions: [], canCancel: true, rounds: [] }), roundsLeft: 4, canStart: false,
        limits: { roundsLeft: 4, allowance: 'AVAILABLE', reached: null, whenReached: [], canCorrect: false, layers: ['PARTS', 'SURFACE'] },
      });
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
      expect(res.body).toEqual({ run: null, roundsLeft: 4, canStart: true, limits: { roundsLeft: 4, allowance: 'AVAILABLE', reached: null, whenReached: [], canCorrect: false, layers: ['PARTS', 'SURFACE'] } });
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

  // ------------------------------------------------------------------------------------------------------------ part 9

  const rect = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
  const correct = (body: unknown) => http().post(`${base}/corrections`).send(body as object);
  const two = () => { state.run = runRow(); state.versions = [versionRow(), versionRow({ id: VERSION_2, n: 2, roundId: 'r2', parentVersionId: VERSION, origin: 'CORRECTION', layer: 'PARTS' })]; };

  describe('part 9: POST corrections', () => {
    it('queues ONE round of the parsed points on the newest version, by the caller, with the caps; the store\'s own checks follow; answers the projection', async () => {
      two();
      const res = await correct({
        layer: 'PARTS', points: [
          { text: '  Üç çubuk\u0000 küçük halkaya birleşir ', photo: { index: 3, rect }, render: { versionId: VERSION_2, view: 'front_left', rect }, counts: { BARS_AT_MARK: 3 } },
          { text: 'Bu bir L olmalı, üçgen değil' },
        ],
      });
      expect(res.status).toBe(201);
      expect(rounds.queueRound).toHaveBeenCalledTimes(1);
      expect(rounds.queueRound.mock.calls[0]![0]).toEqual({
        vendorId: VENDOR, runId: RUN, createdById: 'caller', caps: { maxRounds: 6, productBudgetMicroUsd: 6_000_000n },
        round: {
          origin: 'CORRECTION', layer: 'PARTS', baseVersionId: VERSION_2, points: [
            { text: 'Üç çubuk küçük halkaya birleşir', photo: { index: 3, rect }, render: { versionId: VERSION_2, view: 'front_left', rect }, counts: { BARS_AT_MARK: 3 } },
            { text: 'Bu bir L olmalı, üçgen değil', photo: null, render: null, counts: null },
          ],
        },
      });
      expect(consent).toHaveBeenCalledWith('caller', 'PRODUCT_PHOTOS');
      expect(res.body).toMatchObject({ run: { id: RUN }, limits: { layers: ['PARTS', 'SURFACE'] } });
      // Going back: any rendered version may be the base.
      await correct({ layer: 'SURFACE', baseVersionId: VERSION, points: [{ text: 'Renk daha koyu' }] });
      expect((rounds.queueRound.mock.calls[1]![0] as { round: { baseVersionId: string } }).round.baseVersionId).toBe(VERSION);
    });

    it('refuses what does not parse, with the code and nothing queued: six points, two layers, an unknown photo, a rectangle outside 0..1, a long, empty or rating sentence', async () => {
      two();
      const cases: [unknown, string][] = [
        [{ layer: 'PARTS', points: Array.from({ length: 6 }, () => ({ text: 'x' })) }, 'POINTS_COUNT'],
        [{ layer: 'PARTS', points: [] }, 'POINTS_COUNT'],
        [{ layer: 'PARTS', points: [{ text: 'a', layer: 'PARTS' }, { text: 'b', layer: 'SURFACE' }] }, 'LAYERS_MIXED'],
        [{ layer: 'DETAIL', points: [{ text: 'a' }] }, 'LAYER_INVALID'],
        [{ layer: 'PARTS', points: [{ text: 'a', photo: { index: 4, rect } }] }, 'PHOTO_MARK_INVALID'],
        [{ layer: 'PARTS', points: [{ text: 'a', photo: { index: 1, rect: { ...rect, x: -0.1 } } }] }, 'PHOTO_MARK_INVALID'],
        [{ layer: 'PARTS', points: [{ text: 'a', photo: { index: 1, rect: { x: 0.8, y: 0, w: 0.5, h: 0.5 } } }] }, 'PHOTO_MARK_INVALID'],
        [{ layer: 'PARTS', points: [{ text: 'a', render: { versionId: VERSION_2, view: 'front', rect: { ...rect, h: 1.2 } } }] }, 'RENDER_MARK_INVALID'],
        [{ layer: 'PARTS', points: [{ text: 'a', render: { versionId: VERSION_2, view: 'back', rect } }] }, 'RENDER_MARK_INVALID'],
        // A render mark must be on the base version's own views.
        [{ layer: 'PARTS', points: [{ text: 'a', render: { versionId: VERSION, view: 'front', rect } }] }, 'RENDER_MARK_INVALID'],
        [{ layer: 'PARTS', points: [{ text: 'ş'.repeat(301) }] }, 'TEXT_INVALID'],
        [{ layer: 'PARTS', points: [{ text: '\u0000\u0007' }] }, 'TEXT_INVALID'],
        [{ layer: 'PARTS', points: [{ text: 'a', counts: { WHEELS: 4 } }] }, 'COUNTS_INVALID'],
        [{ layer: 'PARTS', points: [{ text: 'a' }], score: 9 }, 'ROUND_INVALID'],
        // Review of part 9 (minor 7): a rectangle has exactly x, y, w, h.
        [{ layer: 'PARTS', points: [{ text: 'a', render: { versionId: VERSION_2, view: 'front', rect: { ...rect, depthMm: 40 } } }] }, 'RENDER_MARK_INVALID'],
        [{ layer: 'PARTS', baseVersionId: '55555555-2222-4333-8444-555555555555', points: [{ text: 'a' }] }, 'BASE_INVALID'],
      ];
      for (const [body, code] of cases) {
        clock += 61_000;
        const res = await correct(body);
        expect([res.status, res.body.code], code).toEqual([400, code]);
      }
      expect(rounds.queueRound).not.toHaveBeenCalled();
    });

    it('review of part 9, decision 1: a sentence with an amount that reads like a rating is queued as written', async () => {
      two();
      expect((await correct({ layer: 'PARTS', points: [{ text: '%20 daha geniş, rafın 1/2 si' }] })).status).toBe(201);
      expect((rounds.queueRound.mock.calls[0]![0] as { round: { points: { text: string }[] } }).round.points[0]!.text).toBe('%20 daha geniş, rafın 1/2 si');
    });

    it('review of part 9, M5: while an accepted model of the run waits for an admin, corrections and answers are 409 PHOTO_MODEL_IN_REVIEW; the store says so too', async () => {
      two();
      state.inReview = true;
      expect((await correct({ layer: 'PARTS', points: [{ text: 'x' }] })).body.code).toBe('PHOTO_MODEL_IN_REVIEW');
      expect((await http().post(`${base}/answers`).send({ answers: [{ questionId: QUESTION, answer: { yes: true } }] })).body.code).toBe('PHOTO_MODEL_IN_REVIEW');
      expect(rounds.queueRound).not.toHaveBeenCalled();
      state.inReview = false;
      state.queued = { kind: 'IN_REVIEW' };
      const res = await correct({ layer: 'PARTS', points: [{ text: 'x' }] });
      expect([res.status, res.body.code]).toEqual([409, 'PHOTO_MODEL_IN_REVIEW']);
    });

    it('FRAME is part 8\'s: 409 PHOTO_MODEL_FRAME_LAYER_UNAVAILABLE, nothing stored', async () => {
      two();
      const res = await correct({ layer: 'FRAME', points: [{ text: 'Üç çubuk küçük halkaya birleşir' }] });
      expect([res.status, res.body.code]).toEqual([409, 'PHOTO_MODEL_FRAME_LAYER_UNAVAILABLE']);
      expect(rounds.queueRound).not.toHaveBeenCalled();
    });

    it('the store\'s refusals: a round while one works 409, at the cap 409 with the reason and the options, a run ending 409; no run 409', async () => {
      two();
      const cases: [QueueRoundOutcome, string, Record<string, unknown>?][] = [
        [{ kind: 'NOT_IDLE', status: 'RUNNING' }, 'PHOTO_MODEL_WORKING'],
        [{ kind: 'NOT_IDLE', status: 'PENDING' }, 'PHOTO_MODEL_WORKING'],
        [{ kind: 'CAPPED', reason: 'ROUNDS' }, 'PHOTO_MODEL_CAP_REACHED', { reason: 'ROUNDS', options: ['ACCEPT_EXISTING', 'ASK_TEAM'] }],
        [{ kind: 'CAPPED', reason: 'SPEND' }, 'PHOTO_MODEL_CAP_REACHED', { reason: 'SPEND', options: ['ACCEPT_EXISTING', 'ASK_TEAM'] }],
        [{ kind: 'RUN_ENDING' }, 'PHOTO_MODEL_RUN_ENDING'],
        [{ kind: 'NOT_IDLE', status: 'CANCELLED' }, 'PHOTO_MODEL_NO_RUN'],
      ];
      for (const [queued, code, details] of cases) {
        state.queued = queued;
        const res = await correct({ layer: 'PARTS', points: [{ text: 'x' }] });
        expect([res.status, res.body.code], code).toEqual([409, code]);
        if (details) expect(res.body.details).toEqual(details);
      }
      state.run = null;
      expect((await correct({ layer: 'PARTS', points: [{ text: 'x' }] })).body.code).toBe('PHOTO_MODEL_NO_RUN');
    });

    it('the gate of a start, the pause and the caller\'s consent: nothing is queued', async () => {
      two();
      Object.assign(state, { build: 0n });
      expect((await correct({ layer: 'PARTS', points: [{ text: 'x' }] })).body.code).toBe('PHOTO_MODEL_UNAVAILABLE');
      Object.assign(state, { build: 160_000_000n, v2: false });
      expect((await correct({ layer: 'PARTS', points: [{ text: 'x' }] })).body.code).toBe('PHOTO_MODEL_CONSENT_TEXT_UNRELEASED');
      Object.assign(state, { v2: true, callerConsent: false });
      expect((await correct({ layer: 'PARTS', points: [{ text: 'x' }] })).body.code).toBe('OBJECT_CAPTURE_CONSENT_OUTDATED');
      state.callerConsent = true;
      pause.pauseStarts(60_000);
      expect((await correct({ layer: 'PARTS', points: [{ text: 'x' }] })).body.code).toBe('PHOTO_MODEL_PAUSED');
      expect(rounds.queueRound).not.toHaveBeenCalled();
    });

    it('a set that is no longer the run\'s: 409 PHOTO_MODEL_RUN_ENDING', async () => {
      two();
      state.set = { ...initial().set, id: 'set-2' };
      expect((await correct({ layer: 'PARTS', points: [{ text: 'x' }] })).body.code).toBe('PHOTO_MODEL_RUN_ENDING');
    });

    it('the eleventh round route call of one account in a minute is 429', async () => {
      two();
      for (let i = 0; i < ROUNDS_PER_MINUTE; i++) expect((await correct({ layer: 'PARTS', points: [{ text: 'x' }] })).status).toBe(201);
      expect((await correct({ layer: 'PARTS', points: [{ text: 'x' }] })).status).toBe(429);
    });
  });

  describe('part 9: POST answers', () => {
    const question = (over: Partial<QuestionRow> = {}): QuestionRow => ({
      id: QUESTION, runId: RUN, versionId: VERSION_2, position: 0, source: 'MODEL', code: 'MODEL_LEG_COUNT', params: {}, kind: 'COUNT', options: [], photoIndex: null,
      text: 'Kaç ayak var?', status: 'OPEN', answer: null, answeredAt: null, answeredById: null, answerRoundId: null, createdAt: at, ...over,
    });
    const answer = (body: unknown) => http().post(`${base}/answers`).send(body as object);

    it('the answers of one sitting to open questions of the newest version are one round', async () => {
      two();
      const choice = '55555555-1111-4333-8444-555555555555';
      state.questions = [question(), question({ id: choice, kind: 'CHOICE', code: 'MODEL_MATERIAL', options: ['Ahşap', 'Metal'] })];
      const res = await answer({ answers: [{ questionId: QUESTION, answer: { count: 3 } }, { questionId: choice, answer: { choice: 'Metal' } }] });
      expect(res.status).toBe(201);
      expect(rounds.queueRound.mock.calls[0]![0]).toMatchObject({
        createdById: 'caller', round: { origin: 'ANSWER', baseVersionId: VERSION_2, answers: [{ questionId: QUESTION, answer: { count: 3 } }, { questionId: choice, answer: { choice: 'Metal' } }] },
      });
    });

    it('validates each answer against its question; a question of an older version, an unknown one, a wrong kind, a rating text are refused', async () => {
      two();
      state.questions = [question(), question({ id: VERSION, versionId: VERSION, code: 'MODEL_OTHER' }), question({ id: '66666666-1111-4333-8444-555555555555', kind: 'TEXT', code: 'UNCERTAIN' })];
      const cases: [unknown, string][] = [
        [{ answers: [] }, 'ANSWERS_INVALID'],
        [{ answers: [{ questionId: VERSION, answer: { count: 1 } }] }, 'QUESTION_UNKNOWN'],
        [{ answers: [{ questionId: '77777777-1111-4333-8444-555555555555', answer: { count: 1 } }] }, 'QUESTION_UNKNOWN'],
        [{ answers: [{ questionId: QUESTION, answer: { count: 1 } }, { questionId: QUESTION, answer: { count: 2 } }] }, 'QUESTION_UNKNOWN'],
        [{ answers: [{ questionId: QUESTION, answer: { yes: true } }] }, 'ANSWER_INVALID'],
        [{ answers: [{ questionId: QUESTION, answer: { count: 100 } }] }, 'ANSWER_INVALID'],
        [{ answers: [{ questionId: '66666666-1111-4333-8444-555555555555', answer: { text: 'x'.repeat(301) } }] }, 'ANSWER_INVALID'],
        [{ answers: [{ questionId: QUESTION, answer: { count: 1 }, note: 'x' }] }, 'ANSWERS_INVALID'],
        [{ answers: [{ questionId: QUESTION, answer: { count: 1, text: 'x' } }] }, 'ANSWER_INVALID'],
        [{ versionId: VERSION, answers: [{ questionId: QUESTION, answer: { count: 1 } }] }, 'BASE_INVALID'],
      ];
      for (const [body, code] of cases) {
        const res = await answer(body);
        expect([res.status, res.body.code], code).toEqual([400, code]);
      }
      expect(rounds.queueRound).not.toHaveBeenCalled();
    });
  });

  describe('part 9: POST size-answer', () => {
    const sizeQuestion = (): QuestionRow => ({
      id: QUESTION, runId: RUN, versionId: null, position: 0, source: 'CHECK', code: 'SIZE_MISMATCH', kind: 'CHOICE', options: ['KEEP_ENTERED', 'USE_SCAN', 'NEW_SIZE'],
      params: { scanLongMm: 1800, scanShortMm: 700, scanHeightMm: 2050, declaredLongMm: 1500, declaredShortMm: 600, declaredHeightMm: 2100 },
      photoIndex: null, text: null, status: 'OPEN', answer: null, answeredAt: null, answeredById: null, answerRoundId: null, createdAt: at,
    });
    const answerSize = (body: unknown) => http().post(`${base}/size-answer`).send(body as object);
    // The size can be asked only once its check is calibrated; these cases switch that on for themselves and off again.
    const calibrated = () => { service.sizeQuestionCalibrated = () => true; };
    afterEach(() => { service.sizeQuestionCalibrated = uncalibrated; });

    it('review of part 9, minor 1: while the size check is not calibrated the route answers 409 PHOTO_MODEL_NOT_WAITING before anything is read', async () => {
      state.run = runRow({ status: 'WAITING_VENDOR', step: 'SIZE_QUESTION' });
      state.questions = [sizeQuestion()];
      const res = await answerSize({ choice: 'USE_SCAN' });
      expect([res.status, res.body.code]).toEqual([409, 'PHOTO_MODEL_NOT_WAITING']);
      expect(productUpdate).not.toHaveBeenCalled();
      expect(runs.answerSizeQuestion).not.toHaveBeenCalled();
      expect(consent).not.toHaveBeenCalled();
    });

    it('USE_SCAN updates the product\'s own size (long side to the larger declared side) before the question is answered, in one transaction', async () => {
      calibrated();
      state.run = runRow({ status: 'WAITING_VENDOR', step: 'SIZE_QUESTION' });
      state.questions = [sizeQuestion()];
      const res = await answerSize({ choice: 'USE_SCAN' });
      expect(res.status).toBe(200);
      expect(productUpdate).toHaveBeenCalledWith({ where: { id: productId }, data: { width: 1.8, depth: 0.7, height: 2.05 } });
      expect(order.slice(-2)).toEqual(['product.update', 'answerSizeQuestion']);
      expect(runs.answerSizeQuestion.mock.calls[0]![0]).toEqual({ vendorId: VENDOR, runId: RUN, answer: { choice: 'USE_SCAN' }, answeredById: 'caller' });
    });

    it('NEW_SIZE takes the given size within 0.01..20 m; KEEP_ENTERED changes nothing; a run that is not waiting is 409', async () => {
      calibrated();
      state.run = runRow({ status: 'WAITING_VENDOR', step: 'SIZE_QUESTION' });
      state.questions = [sizeQuestion()];
      expect((await answerSize({ choice: 'NEW_SIZE', size: { width: 1.6, depth: 0.62, height: 2.1 } })).status).toBe(200);
      expect(productUpdate).toHaveBeenLastCalledWith({ where: { id: productId }, data: { width: 1.6, depth: 0.62, height: 2.1 } });
      for (const size of [undefined, { width: 0, depth: 1, height: 1 }, { width: 21, depth: 1, height: 1 }, { width: 1, depth: 1 }]) {
        const res = await answerSize({ choice: 'NEW_SIZE', size });
        expect([res.status, res.body.code, JSON.stringify(res.body)]).toEqual([400, 'SIZE_INVALID', expect.any(String)]);
      }
      expect((await answerSize({ choice: 'MAYBE' })).body.code).toBe('SIZE_ANSWER_INVALID');
      productUpdate.mockClear();
      expect((await answerSize({ choice: 'KEEP_ENTERED' })).status).toBe(200);
      expect(productUpdate).not.toHaveBeenCalled();
      // The store found the run no longer waiting: the size change is rolled back with the transaction.
      state.sizeAnswered = false;
      expect((await answerSize({ choice: 'KEEP_ENTERED' })).body.code).toBe('PHOTO_MODEL_NOT_WAITING');
      state.run = runRow();
      expect((await answerSize({ choice: 'KEEP_ENTERED' })).body.code).toBe('PHOTO_MODEL_NOT_WAITING');
    });
  });

  describe('part 9: GET, the rounds and the caps (rule 12)', () => {
    it('lists the rounds as the vendor wrote them and which version each made; the caps in words; no cost, model, draft, prompt or score anywhere', async () => {
      two();
      state.corrections = [{
        id: 'c1', runId: RUN, roundId: 'r2', baseVersionId: VERSION, position: 0, layer: 'PARTS', text: 'Minder havada duruyor',
        photo: { index: 1, rect }, render: null, counts: { CUSHIONS: 1 }, createdById: 'caller', createdAt: at,
      }];
      state.questions = [{
        id: QUESTION, runId: RUN, versionId: VERSION, position: 0, source: 'MODEL', code: 'MODEL_LEG_COUNT', params: { part: 'leg_1' }, kind: 'COUNT', options: [], photoIndex: null,
        text: 'Kaç ayak var?', status: 'ANSWERED', answer: { count: 3 }, answeredAt: at, answeredById: 'caller', answerRoundId: 'r-answer', createdAt: at,
      }];
      const res = await http().get(base);
      expect(res.status).toBe(200);
      expect(res.body.run.versions.map((version: { n: number; parentVersionId: string | null }) => [version.n, version.parentVersionId])).toEqual([[2, VERSION], [1, null]]);
      expect(res.body.run.rounds).toEqual([
        expect.objectContaining({ id: 'r2', origin: 'CORRECTION', layer: 'PARTS', state: 'DONE', versionId: VERSION_2, versionN: 2, points: [{ text: 'Minder havada duruyor', photo: { index: 1, rect }, render: null, counts: { CUSHIONS: 1 } }] }),
        expect.objectContaining({ id: 'r-answer', origin: 'ANSWER', state: 'FAILED', answers: [{ questionId: QUESTION, code: 'MODEL_LEG_COUNT', kind: 'COUNT', answer: { count: 3 } }] }),
      ]);
      expect(res.body.limits).toEqual({ roundsLeft: 4, allowance: 'AVAILABLE', reached: null, whenReached: [], canCorrect: true, layers: ['PARTS', 'SURFACE'] });
      const keys: string[] = [];
      const walk = (value: unknown): void => {
        if (Array.isArray(value)) value.forEach(walk);
        else if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) { keys.push(key); walk(inner); }
      };
      walk(res.body);
      for (const key of keys) for (const word of ['score', 'cost', 'usd', 'model', 'draft', 'prompt', 'report', 'key', 'detail', 'amount', 'price']) expect(key.toLowerCase(), key).not.toContain(word);
      expect(JSON.stringify(res.body)).not.toMatch(/leg_1|review\/photo-model|[0-9a-f]{64}|claude|opus/i);
    });

    it('review of part 9, minor 8: no correction is offered when no rendered version still has its files', async () => {
      two();
      state.versions = state.versions.map((version) => ({ ...version, filesPurged: true }));
      expect((await http().get(base)).body.limits).toMatchObject({ canCorrect: false, reached: null });
    });

    it('at the cap: the reason and what the vendor can do; no correction offered', async () => {
      two();
      runs.productUsage.mockImplementationOnce(async () => ({ roundsUsed: 6, spentMicroUsd: 1_000_000n }));
      expect((await http().get(base)).body.limits).toEqual({ roundsLeft: 0, allowance: 'AVAILABLE', reached: 'ROUNDS', whenReached: ['ACCEPT_EXISTING', 'ASK_TEAM'], canCorrect: false, layers: ['PARTS', 'SURFACE'] });
      runs.productUsage.mockImplementationOnce(async () => ({ roundsUsed: 1, spentMicroUsd: 5_400_000n }));
      expect((await http().get(base)).body.limits).toMatchObject({ roundsLeft: 0, allowance: 'USED_UP', reached: 'SPEND', canCorrect: false });
    });
  });

  describe('part 9: the admin\'s cap reset', () => {
    it('admins of the catalog area, a POST (a read-only role is refused by the roles guard); reset and audit in one transaction', async () => {
      expect(Reflect.getMetadata(ROLES_KEY, AdminPhotoModelController)).toEqual(['ADMIN']);
      expect(Reflect.getMetadata(ADMIN_AREA_KEY, AdminPhotoModelController)).toEqual(['catalog']);
      expect(adminMay(AdminRole.ANALYST, ['catalog'], 'POST')).toBe(false);
      expect(adminMay(AdminRole.CONTENT_EDITOR, ['catalog'], 'POST')).toBe(false);
      for (const role of [AdminRole.MODERATOR, AdminRole.VENDOR_OPS, AdminRole.SUPER_ADMIN]) expect(adminMay(role, ['catalog'], 'POST')).toBe(true);
      const res = await http().post(`/admin/products/${productId}/photo-model/reset-caps`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ productId, runs: 2, roundsLeft: 4 });
      expect(runs.resetProductCaps).toHaveBeenCalledWith(productId, expect.anything());
      expect(auditRecord).toHaveBeenCalledWith(
        { actorId: 'caller', action: 'photo_model.caps_reset', targetType: 'Product', targetId: productId, targetLabel: 'Koltuk', metadata: { runs: 2, roundsUsedBefore: 2, spentMicroUsdBefore: '1000000' } },
        expect.anything(),
      );
      state.deleted = true;
      expect((await http().post(`/admin/products/${productId}/photo-model/reset-caps`)).status).toBe(404);
    });
  });
});
