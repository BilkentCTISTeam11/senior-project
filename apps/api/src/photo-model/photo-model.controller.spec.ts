import { BadRequestException, type INestApplication, NotFoundException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
import { PhotoModelCreditsExhausted } from './charge';
import { getQueueToken } from '@nestjs/bullmq';
import { ASSET_QUEUE } from '@keyif/jobs';
import { ACCEPTS_PER_MINUTE, GLBS_PER_MINUTE, RENDERS_PER_MINUTE, ROUNDS_PER_MINUTE, STARTS_PER_MINUTE, VendorPhotoModelController } from './photo-model.controller';
import { PhotoModelAcceptService } from './photo-model-accept.service';
import { PhotoModelAcceptStore } from './accept-store';
import { AiClient } from '../ai/ai.client';
import { StepUpService } from '../auth/step-up/step-up.service';
import { VendorScanCreditsService } from '../billing/vendor-scan-credits.service';
import { FORMA_SPEC_RETRY_MS, PhotoModelPause, PhotoModelService } from './photo-model.service';
import { PhotoModelRoundStore, type CorrectionRow, type QuestionRow, type QueueRoundOutcome } from './round-store';
import { PhotoModelRunStore, type PhotoModelRunRow, type PhotoModelVersionRow } from './run-store';
import { photoModelBuildKey, photoModelGlbKey, photoModelRenderKey, PHOTO_MODEL_VIEWS } from './storage-keys';
import { realConsentCheck, type FixtureConsentRow } from '../capture-evidence/__fixtures__/consent-check';
import { DRAFT_ERA_SHA, objectCaptureTextSha } from '../../test/helpers/object-capture-texts';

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
  /** OC-17 part A1: the build's own answer to "is there a DETAILED runner" (false until part A2), restored before every test. */
  let runnerReady: () => boolean;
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
    enabled: true, allowed: [VENDOR] as string[], detailed: false, detailedAllowed: [] as string[], formaSpecPath: null as string | null, detailedPromptVersion: undefined as 'sc-3' | 'sc-4a' | 'sc-4b' | 'sc-4c' | undefined, caller: VENDOR, owner: VENDOR, kind: 'OBJECT', deleted: false, size: { width: 1.5, depth: 0.6, height: 2.1 },
    review: true, evidence: true, capture: 200_000_000n, vendorBudget: 20_000_000n, build: 160_000_000n, v2: true,
    set: { id: 'set-1', uploadedById: 'u', consentVersion: 2, slots: ['FRONT', 'DIAGONAL_LEFT', 'SIDE'], leased: false, frameCount: 4 } as Record<string, unknown> | null,
    callerConsent: true, uploaderConsent: true, realRows: null as Record<string, FixtureConsentRow[]> | null, enrol: { kind: 'INSERTED', id: RUN } as Record<string, unknown>, inFlightUntil: null as Date | null,
    run: null as PhotoModelRunRow | null, versions: [] as PhotoModelVersionRow[], inReview: false, cancelled: true, scan: [] as { id: string }[],
    aiKey: 'a-key', user: 'caller',
    // Part 9.
    questions: [] as QuestionRow[], corrections: [] as CorrectionRow[], queued: { kind: 'QUEUED', roundId: 'round-2' } as QueueRoundOutcome, sizeAnswered: true,
    frameCount: 4,
    // Part 10.
    lock: null as Record<string, unknown> | null, queueFails: false,
    // Review of part 10.
    consentInTx: null as string | null, newestAccept: null as { assetId: string; status: string; turnedDownBy?: 'TEAM' | 'CHECKS' | 'CONSENT_GONE' | null } | null, deleteFails: false,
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
    // Part 10: the accept's locked re-read and its writes.
    lockForAccept: vi.fn(async (input: { vendorId: string; productId: string; versionId: string }, _tx: unknown) => {
      order.push('lockForAccept');
      if (state.lock) return state.lock;
      const version = state.versions.find((candidate) => candidate.id === input.versionId);
      return state.run && version ? { kind: 'OK', run: state.run, version } : { kind: 'NO_RUN' };
    }),
    recordAccept: vi.fn(async (_input: Record<string, unknown>, _tx: unknown) => { order.push('recordAccept'); }),
  };
  const rounds = {
    questionsForVendor: vi.fn(async (_vendorId: string, _runId: string, status: string | null) => state.questions.filter((question) => status === null || question.status === status)),
    correctionsForVendor: vi.fn(async () => state.corrections),
    queueRound: vi.fn(async (_input: Record<string, unknown>) => state.queued),
  };
  const productUpdate = vi.fn(async (_query: unknown) => { order.push('product.update'); return {}; });
  const auditRecord = vi.fn(async (_entry: unknown, _tx: unknown) => ({ createdAt: at }));
  const getObject = vi.fn(async (key: string, _owner: { runId: string; n: number }) => (key.endsWith('.glb') ? { data: glb, contentType: 'model/gltf-binary' } : { data: png, contentType: 'image/png' }));
  // Part 10: the copy of an accepted version, its asset row and its process-asset job.
  const newKey = vi.fn((prefix: string, ext: string) => `${prefix}/stamp-0123456789ab.${ext}`);
  const put = vi.fn(async (key: string, _body: Buffer, _type: string, _cache: string) => { order.push(`put:${key}`); return 'url'; });
  const deleteObject = vi.fn(async (key: string) => { order.push(`delete:${key}`); if (state.deleteFails) throw new Error('storage down'); });
  const assetCreate = vi.fn(async (query: { data: Record<string, unknown> }) => { order.push('asset.create'); return { id: 'asset-new', ...query.data }; });
  const assetFail = vi.fn(async (_query: unknown) => ({ count: 1 }));
  const queueAdd = vi.fn(async (_name: string, _job: unknown, _options: unknown) => { order.push('queue.add'); if (state.queueFails) throw new Error('redis down'); });
  // Review of part 10 (M2, M4): the accept rows: the intended key before the copy, the asset and record in the transaction.
  const acceptStore = {
    beginCopy: vi.fn(async (_input: Record<string, unknown>) => { order.push('accept.begin'); return 'accept-1'; }),
    complete: vi.fn(async (_input: Record<string, unknown>, _tx: unknown) => { order.push('accept.complete'); }),
    markEnqueued: vi.fn(async (_assetId: string) => { order.push('accept.enqueued'); }),
    // Review of 82ad7418 (M-A, M-B): the row is claimed before the copy is deleted; abandoned after a failed enqueue only for a FAILED asset.
    abandonIfCopying: vi.fn(async (_id: string): Promise<'CLAIMED' | 'ABANDONED' | 'COMMITTED'> => { order.push('accept.claim'); return 'CLAIMED'; }),
    markCopyDeleted: vi.fn(async (_id: string) => { order.push('accept.copy-deleted'); }),
    abandonIfAssetFailed: vi.fn(async (_id: string) => { order.push('accept.abandon-failed'); return true; }),
    newestOfRun: vi.fn(async (_runId: string) => state.newestAccept),
  };
  const assertOwned = vi.fn(async (row: { vendorId: string } | null, vendorId: string) => { if (!row || row.vendorId !== vendorId) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' }); return row; });
  const consent = vi.fn(async (userId: string, purpose: 'SCAN_FRAMES' | 'PRODUCT_PHOTOS' = 'PRODUCT_PHOTOS') => {
    // OC-08d consent review: with `realRows` the REAL central check decides, over these rows (version, locale and sha256 matched).
    if (state.realRows) return realConsentCheck(state.realRows).assertObjectCaptureConsent(userId, purpose);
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
            $transaction: async (work: (tx: unknown) => unknown) => work({
              product: { update: productUpdate },
              // Part 10: the product lock of `lockObjectProduct`, and the asset row of `createAssetVersion`.
              $queryRaw: async (strings: TemplateStringsArray) => { order.push('lock:product'); expect(strings.join('?')).toMatch(/FROM products WHERE id = \? FOR UPDATE/); return [{ kind: 'OBJECT' }]; },
              asset3D: { aggregate: async () => ({ _max: { version: 2 } }), create: assetCreate },
              // Review of part 10 (minor 9): the consent locks taken in the accept's transaction.
              $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => { expect(strings.join('?')).toContain('pg_advisory_xact_lock'); order.push(`lock:${String(values[0])}`); return 1; },
            }),
            asset3D: { updateMany: assetFail },
          },
        },
        { provide: getQueueToken(ASSET_QUEUE), useValue: { add: queueAdd } },
        PhotoModelAcceptService,
        { provide: PhotoModelAcceptStore, useValue: acceptStore },
        { provide: VendorScanCreditsService, useValue: { balance: async () => ({ balance: 45, monthly: 0, granted: 45, nextExpiry: null }) } },
        // OC-36: every money ceiling has room; the refusal itself is checked on the service.
        { provide: AiClient, useValue: { captureCeilings: async () => ({}) } },
        { provide: StepUpService, useValue: { mode: 'off' } },
        { provide: TenantService, useValue: { assertOwned } },
        { provide: ProductPhotoSetService, useValue: { liveSetOfProduct: async () => state.set } },
        {
          provide: CaptureEvidenceService,
          useValue: {
            get enabled() { return state.evidence; }, assertObjectCaptureConsent: consent,
            // The same grants, read on the accept's transaction (minor 9); `state.consentInTx` withdraws one there only.
            objectCaptureConsentVersion: async (_tx: unknown, userId: string) => { order.push(`consent:${userId}`); if (state.consentInTx === userId) throw new BadRequestException({ code: 'OBJECT_CAPTURE_CONSENT_REQUIRED', message: 'x' }); return consent(userId, 'PRODUCT_PHOTOS'); },
          },
        },
        { provide: StorageService, useValue: { get reviewStorageConfigured() { return state.review; }, getPhotoModelObject: getObject, newKey, put, deleteStrict: deleteObject } },
        {
          provide: AppConfigService,
          useValue: {
            get photoModel() { return { enabled: state.enabled, maxRounds: 6, productBudgetMicroUsd: 6_000_000n, allowedVendorIds: state.allowed, detailedEnabled: state.detailed, detailedVendorIds: state.detailedAllowed, formaSpecPath: state.formaSpecPath, detailedPromptVersion: state.detailedPromptVersion }; },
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
    runnerReady = service.detailedRunnerReady;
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
    for (const mock of [...Object.values(runs), ...Object.values(rounds), getObject, assertOwned, consent, productUpdate, auditRecord, newKey, put, deleteObject, assetCreate, assetFail, queueAdd, ...Object.values(acceptStore)]) mock.mockReset();
    (pause as unknown as { starts: number; claims: number; detailedStarts: number }).starts = 0;
    (pause as unknown as { detailedStarts: number }).detailedStarts = 0; // every test starts unpaused
    service.detailedRunnerReady = runnerReady;
    (service as unknown as { formaSpecText: string | null }).formaSpecText = null;
    (service as unknown as { formaSpecFailedAt: number | null }).formaSpecFailedAt = null;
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
    // Part 10.
    ['POST accept', () => http().post(`${base}/versions/${VERSION}/accept`).send({})],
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
    expect(assertOwned).toHaveBeenCalledTimes(9);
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
    it('starts a run: the caller as starter, the vendor from the session, the live set, the caps; never the product\'s scan (plan rule 32(f)); answers the projection', async () => {
      // The product has a scan; the photo route does not look it up and never takes it as the run's measurement.
      state.scan = [{ id: 'scan-9' }];
      runs.enrol.mockImplementationOnce(async () => { state.run = runRow({ status: 'PENDING', step: 'PREPARE' }); return state.enrol; });
      const res = await http().post(base);
      expect(res.status).toBe(201);
      expect(runs.enrol).toHaveBeenCalledTimes(1);
      expect((runs.enrol.mock.calls[0] as unknown[])[0]).toEqual({
        productId, vendorId: VENDOR, evidenceId: 'set-1', startedById: 'caller', scanAssetId: null, promptVersion: 'pm-4', caps: { maxRounds: 6, productBudgetMicroUsd: 6_000_000n },
        // OC-17: DETAILED is off here, so the run is FAST, as every run before it. OC-21: no hint was given.
        engine: 'FAST', materialHint: null,
      });
      expect(res.body).toEqual({
        run: expect.objectContaining({ id: RUN, status: 'WORKING', step: 'PREPARING', engine: 'FAST', versions: [], questions: [], canCancel: true, rounds: [] }), engines: ['FAST'], roundsLeft: 4, canStart: false,
        credits: { balance: 45, start: { FAST: 10, DETAILED: 20 }, correction: 0 },
        limits: { roundsLeft: 4, allowance: 'AVAILABLE', reached: null, whenReached: [], canCorrect: false, layers: ['PARTS', 'SURFACE', 'FRAME'] },
      });
    });

    describe('OC-17: the start\'s body and the engine (spec §4)', () => {
      const started = () => (runs.enrol.mock.calls.at(-1) as unknown[])[0] as { engine: string; promptVersion: string };
      // The DETAILED routes are exercised as part A2 will open them: with a runner.
      const open = () => { service.detailedRunnerReady = () => true; Object.assign(state, { detailed: true, detailedAllowed: [VENDOR] }); };

      it('part A2: the forma reference is the deployment\'s file (PHOTO_MODEL_FORMA_SPEC_PATH); with it, the switch and the list, DETAILED is offered and is the default', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'oc17-forma-spec-'));
        try {
          const spec = join(dir, 'spec.txt');
          const good = `Forma-Pipe 0.4.6 reference (test text)\n${'box(w, d, h) | cyl(r, h) | add(a) | sub(b)\n'.repeat(8)}`;
          writeFileSync(spec, good);
          Object.assign(state, { detailed: true, detailedAllowed: [VENDOR], formaSpecPath: spec });
          expect(runnerReady()).toBe(true);
          expect(service.formaSpec()).toContain('Forma-Pipe 0.4.6 reference');
          expect((await http().get(base)).body.engines).toEqual(['DETAILED', 'FAST']);
          expect((await http().post(base)).status).toBe(201);
          expect((runs.enrol.mock.calls[0] as unknown[])[0]).toMatchObject({ engine: 'DETAILED', promptVersion: 'sc-4f' });
          // Read once: every call of every round carries the same bytes, whatever happens to the file afterwards.
          writeFileSync(spec, 'x'.repeat(300));
          expect(service.formaSpec()).toContain('Forma-Pipe 0.4.6 reference');
          // An empty, tiny, oversized or unreadable file is "no reference".
          const failedAt = service as unknown as { formaSpecFailedAt: number | null };
          for (const content of ['', 'too short', 'x'.repeat(64 * 1024 + 1)]) {
            (service as unknown as { formaSpecText: string | null }).formaSpecText = null;
            failedAt.formaSpecFailedAt = null;
            writeFileSync(spec, content);
            expect(service.formaSpec()).toBeNull();
            expect(runnerReady()).toBe(false);
          }
          (service as unknown as { formaSpecText: string | null }).formaSpecText = null;
          failedAt.formaSpecFailedAt = null;
          state.formaSpecPath = join(dir, 'missing.txt');
          expect(service.formaSpec()).toBeNull();
          // A failed read is remembered for a minute (every product view asks), then the file is read again.
          writeFileSync(spec, good);
          state.formaSpecPath = spec;
          expect(service.formaSpec()).toBeNull();
          failedAt.formaSpecFailedAt = Date.now() - FORMA_SPEC_RETRY_MS;
          expect(service.formaSpec()).toContain('Forma-Pipe 0.4.6 reference');
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      });

      it('part A2 (no forma reference in this deployment): nobody is offered DETAILED, whatever the switch and the vendor list say; a start is FAST and a named DETAILED is 409', async () => {
        expect(runnerReady()).toBe(false);
        Object.assign(state, { detailed: true, detailedAllowed: [VENDOR] });
        expect((await http().get(base)).body.engines).toEqual(['FAST']);
        const named = await http().post(base).send({ engine: 'DETAILED' });
        expect([named.status, named.body.code]).toEqual([409, 'PHOTO_MODEL_ENGINE_UNAVAILABLE']);
        expect(runs.enrol).not.toHaveBeenCalled();
        expect((await http().post(base)).status).toBe(201);
        expect((runs.enrol.mock.calls[0] as unknown[])[0]).toMatchObject({ engine: 'FAST', promptVersion: 'pm-4' });
      });

      it('without a run the caps are read with the reserve of the engine a start would get: 0.82 USD where DETAILED is the default, else 0.66', async () => {
        runs.productUsage.mockImplementation(async () => ({ roundsUsed: 0, spentMicroUsd: 5_200_000n }));
        expect((await http().get(base)).body).toMatchObject({ run: null, engines: ['FAST'], roundsLeft: 6, limits: { allowance: 'AVAILABLE', reached: null } });
        open();
        expect((await http().get(base)).body).toMatchObject({ run: null, engines: ['DETAILED', 'FAST'], roundsLeft: 0, limits: { allowance: 'USED_UP', reached: 'SPEND' } });
        pause.pauseDetailedStarts(60_000);
        expect((await http().get(base)).body).toMatchObject({ run: null, engines: ['FAST'], roundsLeft: 6, limits: { allowance: 'AVAILABLE' } });
      });

      beforeEach(() => {
        runs.enrol.mockImplementation((async (input: { engine?: 'FAST' | 'DETAILED' }) => { state.run = runRow({ status: 'PENDING', step: 'PREPARE', engine: input.engine }); return state.enrol; }) as never);
      });

      it('no body at all (the phone: no content type), an empty JSON body and {} all mean "no engine": FAST while DETAILED is not open', async () => {
        const none = await http().post(base);
        expect(none.request.getHeader('Content-Type')).toBeUndefined();
        const empty = await http().post(base).set('Content-Type', 'application/json').send('');
        const braces = await http().post(base).send({});
        for (const res of [none, empty, braces]) {
          expect(res.status).toBe(201);
          expect(res.body.engines).toEqual(['FAST']);
          expect(res.body.run.engine).toBe('FAST');
        }
        expect(runs.enrol).toHaveBeenCalledTimes(3);
        for (const call of runs.enrol.mock.calls) expect((call as unknown[])[0]).toMatchObject({ engine: 'FAST', promptVersion: 'pm-4' });
      });

      it('the same three starts are DETAILED (prompt sc-4f) for a vendor DETAILED is open for: the phone needs no change', async () => {
        open();
        for (const start of [() => http().post(base), () => http().post(base).set('Content-Type', 'application/json').send(''), () => http().post(base).send({})]) {
          const res = await start();
          expect(res.status).toBe(201);
          expect(started()).toMatchObject({ engine: 'DETAILED', promptVersion: 'sc-4f' });
          expect(res.body.engines).toEqual(['DETAILED', 'FAST']);
          expect(res.body.run).toMatchObject({ engine: 'DETAILED', status: 'WORKING', step: 'PREPARING' });
        }
      });

      it('OC-27 §4.2a: with PHOTO_MODEL_DETAILED_PROMPT_VERSION at sc-4a a DETAILED run enrols with sc-4a; FAST keeps pm-4', async () => {
        open();
        Object.assign(state, { detailedPromptVersion: 'sc-4a' });
        expect((await http().post(base).send({ engine: 'DETAILED' })).status).toBe(201);
        expect(started()).toMatchObject({ engine: 'DETAILED', promptVersion: 'sc-4a' });
        expect((await http().post(base).send({ engine: 'FAST' })).status).toBe(201);
        expect(started()).toMatchObject({ engine: 'FAST', promptVersion: 'pm-4' });
        Object.assign(state, { detailedPromptVersion: 'sc-4f' });
        expect((await http().post(base).send({ engine: 'DETAILED' })).status).toBe(201);
        expect(started()).toMatchObject({ engine: 'DETAILED', promptVersion: 'sc-4f' });
        // OC-27 step 2: sc-4b where the deployment selects it.
        Object.assign(state, { detailedPromptVersion: 'sc-4b' });
        expect((await http().post(base).send({ engine: 'DETAILED' })).status).toBe(201);
        expect(started()).toMatchObject({ engine: 'DETAILED', promptVersion: 'sc-4b' });
        // OC-27 §5.0c: sc-4c where the deployment selects it.
        Object.assign(state, { detailedPromptVersion: 'sc-4c' });
        expect((await http().post(base).send({ engine: 'DETAILED' })).status).toBe(201);
        expect(started()).toMatchObject({ engine: 'DETAILED', promptVersion: 'sc-4c' });
      });

      it('a named engine is taken: FAST always, DETAILED when it is open', async () => {
        open();
        expect((await http().post(base).send({ engine: 'FAST' })).status).toBe(201);
        expect(started()).toMatchObject({ engine: 'FAST', promptVersion: 'pm-4' });
        expect((await http().post(base).send({ engine: 'DETAILED' })).status).toBe(201);
        expect(started()).toMatchObject({ engine: 'DETAILED', promptVersion: 'sc-4f' });
        Object.assign(state, { detailed: false });
        expect((await http().post(base).send({ engine: 'FAST' })).status).toBe(201);
        expect(started().engine).toBe('FAST');
      });

      it('a named DETAILED that may not start is 409 PHOTO_MODEL_ENGINE_UNAVAILABLE: switched off, or not opened for this vendor; nothing is enrolled', async () => {
        service.detailedRunnerReady = () => true;
        for (const change of [{ detailed: false, detailedAllowed: [VENDOR] }, { detailed: true, detailedAllowed: [] }, { detailed: true, detailedAllowed: [OTHER_VENDOR] }]) {
          Object.assign(state, initial(), change);
          const res = await http().post(base).send({ engine: 'DETAILED' });
          expect([res.status, res.body.code]).toEqual([409, 'PHOTO_MODEL_ENGINE_UNAVAILABLE']);
          // The same vendor's start without an engine is FAST, and the GET offers FAST only.
          expect((await http().get(base)).body.engines).toEqual(['FAST']);
        }
        expect(runs.enrol).not.toHaveBeenCalled();
      });

      it('while DETAILED is paused (an unavailable sculpt sandbox): a named DETAILED is 503, a start without an engine is FAST, and FAST is not paused', async () => {
        open();
        pause.pauseDetailedStarts(60_000);
        expect((await http().get(base)).body.engines).toEqual(['FAST']);
        const named = await http().post(base).send({ engine: 'DETAILED' });
        expect([named.status, named.body.code]).toEqual([503, 'PHOTO_MODEL_PAUSED']);
        expect(runs.enrol).not.toHaveBeenCalled();
        expect((await http().post(base)).status).toBe(201);
        expect(started()).toMatchObject({ engine: 'FAST', promptVersion: 'pm-4' });
        expect((await http().post(base).send({ engine: 'FAST' })).status).toBe(201);
        // A pause of every start (Blender, configuration) pauses DETAILED too.
        (pause as unknown as { detailedStarts: number }).detailedStarts = 0;
        pause.pauseStarts(60_000);
        expect(pause.detailedStartsPausedUntil).toBe(pause.startsPausedUntil);
        expect((await http().post(base).send({ engine: 'DETAILED' })).body.code).toBe('PHOTO_MODEL_PAUSED');
      });

      it('anything else in the body is 400 PHOTO_MODEL_START_INVALID (details.field engine): an unknown key, an unknown engine, a body that is not an object', async () => {
        open();
        for (const body of [{ engine: 'DETAILED', fast: true }, { Engine: 'FAST' }, { engine: 'detailed' }, { engine: 'SCULPT' }, { engine: null }, { engine: ['FAST'] }, { scanAssetId: 'x' }, ['FAST'], [] as unknown[]]) {
          const res = await http().post(base).send(body as object);
          expect([JSON.stringify(body), res.status, res.body.code, res.body.details?.field]).toEqual([JSON.stringify(body), 400, 'PHOTO_MODEL_START_INVALID', 'engine']);
        }
        expect(runs.enrol).not.toHaveBeenCalled();
      });

      it('OC-21: an optional hint (one line, at most 200 characters) is stored with the run and shown back; anything else is 400 (details.field hint)', async () => {
        open();
        for (const hint of [42, 'x'.repeat(201), ['a']]) {
          const res = await http().post(base).send({ hint });
          expect([JSON.stringify(hint).slice(0, 20), res.status, res.body.code, res.body.details?.field]).toEqual([JSON.stringify(hint).slice(0, 20), 400, 'PHOTO_MODEL_START_INVALID', 'hint']);
        }
        expect(runs.enrol).not.toHaveBeenCalled();
        runs.enrol.mockImplementationOnce(async () => { state.run = runRow({ status: 'PENDING', step: 'PREPARE', materialHint: 'ayak şampanya altını #CDB696' }); return state.enrol; });
        const res = await http().post(base).send({ hint: '  ayak şampanya\naltını  #CDB696 ' });
        expect(res.status).toBe(201);
        expect(((runs.enrol.mock.calls.at(-1) as unknown[])[0] as { materialHint: unknown }).materialHint).toBe('ayak şampanya altını #CDB696');
        expect(res.body.run.hint).toBe('ayak şampanya altını #CDB696');
        // Blank is no hint.
        await http().post(base).send({ hint: '   ' });
        expect(((runs.enrol.mock.calls.at(-1) as unknown[])[0] as { materialHint: unknown }).materialHint).toBeNull();
      });

      it('the GET says which engines the vendor may start, the default first, and each run and version says its own', async () => {
        open();
        state.run = runRow({ engine: 'DETAILED' });
        state.versions = [versionRow({ engine: 'DETAILED' }), versionRow({ id: VERSION_2, n: 2, roundId: 'r2' })];
        const res = await http().get(base);
        expect(res.body.engines).toEqual(['DETAILED', 'FAST']);
        expect(res.body.run.engine).toBe('DETAILED');
        expect(res.body.run.versions.map((version: { n: number; engine: string }) => [version.n, version.engine])).toEqual([[2, 'FAST'], [1, 'DETAILED']]);
        // Never a model, a prompt or a script.
        expect(JSON.stringify(res.body)).not.toMatch(/claude|opus|sonnet|haiku|sc-\d|pm-4|script/i);
      });

      it('a DETAILED run\'s rounds stop 0.82 USD under the product cap, a FAST run\'s 0.66 as before', async () => {
        runs.productUsage.mockImplementation(async () => ({ roundsUsed: 0, spentMicroUsd: 5_200_000n }));
        state.run = runRow({ engine: 'DETAILED' });
        state.versions = [versionRow({ engine: 'DETAILED' })];
        expect((await http().get(base)).body).toMatchObject({ roundsLeft: 0, limits: { allowance: 'USED_UP', reached: 'SPEND', canCorrect: false } });
        state.run = runRow();
        state.versions = [versionRow()];
        expect((await http().get(base)).body).toMatchObject({ roundsLeft: 6, limits: { allowance: 'AVAILABLE', reached: null, canCorrect: true } });
      });

      it('part A5: a live DETAILED run\'s revisions hold back 1.60 USD (they start up to 4.40 USD spent); after an ended run the next round is a start (3.20 USD)', async () => {
        state.run = runRow({ engine: 'DETAILED' });
        state.versions = [versionRow({ engine: 'DETAILED' })];
        runs.productUsage.mockImplementation(async () => ({ roundsUsed: 0, spentMicroUsd: 4_400_000n }));
        expect((await http().get(base)).body).toMatchObject({ roundsLeft: 6, limits: { allowance: 'AVAILABLE', reached: null, canCorrect: true } });
        runs.productUsage.mockImplementation(async () => ({ roundsUsed: 0, spentMicroUsd: 4_400_001n }));
        expect((await http().get(base)).body).toMatchObject({ roundsLeft: 0, limits: { allowance: 'USED_UP', reached: 'SPEND' } });
        // The run ended: what the vendor can do next is a new start, held to the first round's reserve.
        state.run = runRow({ engine: 'DETAILED', status: 'CANCELLED' });
        runs.productUsage.mockImplementation(async () => ({ roundsUsed: 0, spentMicroUsd: 2_900_000n }));
        expect((await http().get(base)).body).toMatchObject({ roundsLeft: 0, limits: { allowance: 'USED_UP', reached: 'SPEND' } });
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

    it('OC-08d consent review (the real check): a caller or an uploader whose version-2 grant is of another wording is refused; nothing is enrolled', async () => {
      Object.assign(state, initial(), { realRows: { caller: [{ textVersion: 2, textSha256: DRAFT_ERA_SHA }], u: [{ textVersion: 2 }] } });
      expect(await http().post(base).then((res) => [res.status, res.body.code])).toEqual([400, 'OBJECT_CAPTURE_CONSENT_OUTDATED']);
      Object.assign(state, initial(), { realRows: { caller: [{ textVersion: 2 }], u: [{ textVersion: 2, locale: 'en', textSha256: objectCaptureTextSha(2, 'tr') }] } });
      expect(await http().post(base).then((res) => [res.status, res.body.code])).toEqual([409, 'PHOTO_SET_CONSENT_OUTDATED']);
      expect(runs.enrol).not.toHaveBeenCalled();
    });

    it('OC-28 §10 (the real check, latest 3): a set uploaded under a version-2 grant still starts; no PHOTO_SET_CONSENT_OUTDATED, no re-consent', async () => {
      // Caller and uploader both hold only version 2 (the real v2 hashes); the set records 2.
      Object.assign(state, initial(), { realRows: { caller: [{ textVersion: 2 }], u: [{ textVersion: 2 }] } });
      expect((state.set as { consentVersion: number }).consentVersion).toBe(2);
      expect((await http().post(base)).status).toBe(201);
      // A caller who granted version 3 starts on the same version-2 set.
      Object.assign(state, initial(), { realRows: { caller: [{ textVersion: 3 }], u: [{ textVersion: 2, locale: 'en' }] } });
      expect((await http().post(base)).status).toBe(201);
      expect(runs.enrol).toHaveBeenCalledTimes(2);
    });

    it('the caps refuse a start: the day\'s runs, the product\'s cap, a live run; and no start while a call of the previous run may be in flight', async () => {
      for (const [kind, code] of [['DAY_CAPPED', 'PHOTO_MODEL_DAY_LIMIT'], ['PRODUCT_CAPPED', 'PHOTO_MODEL_PRODUCT_LIMIT'], ['CONFLICT', 'PHOTO_MODEL_RUN_EXISTS'], ['NO_SET', 'PHOTO_SET_REQUIRED']]) {
        state.enrol = { kind };
        const res = await http().post(base);
        expect([res.status, res.body.code]).toEqual([409, code]);
      }
      // OC-36: the vendor's day (three failed rounds, or its daily ceiling) reads as the pause.
      state.enrol = { kind: 'DAY_PAUSED', reason: 'FAILURES' };
      const paused = await http().post(base);
      expect([paused.status, paused.body.code]).toEqual([503, 'PHOTO_MODEL_PAUSED']);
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
    it('review of 82ad7418 (m8): when the statement refuses (an accept slipped in after the unlocked check, or the model was approved), the answer says which', async () => {
      ready();
      state.cancelled = false;
      // Not in review at the first look, in review when asked again after the refusal.
      runs.hasAssetInReview.mockImplementationOnce(async () => false).mockImplementationOnce(async () => true);
      expect((await http().post(`${base}/cancel`)).body.code).toBe('PHOTO_MODEL_IN_REVIEW');
      // Nothing in review, the run still live: its model was approved and it is ending.
      expect((await http().post(`${base}/cancel`)).body.code).toBe('PHOTO_MODEL_RUN_ENDING');
    });
  });

  describe('GET', () => {
    it('`run: null` for a product without a run; the stores are asked with the session\'s vendor', async () => {
      const res = await http().get(base);
      expect(res.body).toEqual({ run: null, engines: ['FAST'], roundsLeft: 4, canStart: true, credits: { balance: 45, start: { FAST: 10, DETAILED: 20 }, correction: 0 }, limits: { roundsLeft: 4, allowance: 'AVAILABLE', reached: null, whenReached: [], canCorrect: false, layers: ['PARTS', 'SURFACE', 'FRAME'] } });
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

  describe('OC-17 (spec §4): the rounds of a DETAILED run', () => {
    const detailedRun = () => { state.run = runRow({ engine: 'DETAILED' }); state.versions = [versionRow({ engine: 'DETAILED' })]; };
    const sentence = { layer: 'PARTS', points: [{ text: 'Tabla kenarları daha yuvarlak olmalı.' }] };

    it('a revision is one sentence: layer PARTS, one point of text; it is queued as a CORRECTION round on the newest version', async () => {
      detailedRun();
      const res = await correct(sentence);
      expect(res.status).toBe(201);
      expect(rounds.queueRound.mock.calls[0]![0]).toMatchObject({
        createdById: 'caller', round: { origin: 'CORRECTION', layer: 'PARTS', baseVersionId: VERSION, points: [{ text: 'Tabla kenarları daha yuvarlak olmalı.', photo: null, render: null, counts: null }] },
      });
      expect((await correct({ ...sentence, baseVersionId: VERSION })).status).toBe(201);
    });

    it('anything more is 400 CORRECTION_DETAILED_TEXT_ONLY and queues nothing: another layer, two points, a mark on a photo or a render, counts', async () => {
      detailedRun();
      const point = sentence.points[0]!;
      const bodies: unknown[] = [
        { layer: 'SURFACE', points: [point] },
        { layer: 'FRAME', points: [point] },
        { layer: 'PARTS', points: [point, { text: 'Ayaklar daha ince.' }] },
        { layer: 'PARTS', points: [{ ...point, photo: { index: 0, rect } }] },
        { layer: 'PARTS', points: [{ ...point, render: { versionId: VERSION, view: 'front', rect } }] },
        { layer: 'PARTS', points: [{ ...point, counts: { LEGS: 4 } }] },
      ];
      for (const body of bodies) {
        const res = await correct(body);
        expect([JSON.stringify(body), res.status, res.body.code, res.body.details?.field]).toEqual([JSON.stringify(body), 400, 'CORRECTION_DETAILED_TEXT_ONLY', 'points']);
      }
      expect(rounds.queueRound).not.toHaveBeenCalled();
      // The same bodies are taken on a FAST run, as before (the first one is enough to show the gate is the engine).
      state.run = runRow();
      state.versions = [versionRow()];
      expect((await correct(bodies[0])).status).toBe(201);
      // A body that is not a correction at all keeps its own refusal on a DETAILED run.
      detailedRun();
      expect((await correct({ layer: 'PARTS', points: [] })).body.code).toBe('POINTS_COUNT');
    });

    it('answers are 409 PHOTO_MODEL_ENGINE_NO_ANSWERS: the DETAILED engine asks no questions', async () => {
      detailedRun();
      const res = await http().post(`${base}/answers`).send({ answers: [{ questionId: QUESTION, answer: { yes: true } }] });
      expect([res.status, res.body.code]).toEqual([409, 'PHOTO_MODEL_ENGINE_NO_ANSWERS']);
      expect(rounds.queueRound).not.toHaveBeenCalled();
    });

    it('while DETAILED is paused (an unavailable sculpt sandbox) a DETAILED run takes no round (503 PHOTO_MODEL_PAUSED); a FAST run still does', async () => {
      detailedRun();
      pause.pauseDetailedStarts(60_000);
      const res = await correct(sentence);
      expect([res.status, res.body.code]).toEqual([503, 'PHOTO_MODEL_PAUSED']);
      expect((await http().post(`${base}/answers`).send({ answers: [{ questionId: QUESTION, answer: { yes: true } }] })).body.code).toBe('PHOTO_MODEL_PAUSED');
      expect(rounds.queueRound).not.toHaveBeenCalled();
      state.run = runRow();
      state.versions = [versionRow()];
      expect((await correct(sentence)).status).toBe(201);
      // The pause over, the DETAILED run takes its sentence again.
      (pause as unknown as { detailedStarts: number }).detailedStarts = 0;
      detailedRun();
      expect((await correct(sentence)).status).toBe(201);
    });
  });

  describe('OC-17 B4 (spec §4): a start or a revision the vendor\'s credits cannot pay', () => {
    it('a start whose charge is refused is 403 VENDOR_SCAN_CREDITS_EXHAUSTED with main\'s sentence: thrown in the start\'s transaction, or as the store\'s outcome', async () => {
      runs.enrol.mockImplementationOnce(async () => { throw new PhotoModelCreditsExhausted(20); });
      const thrown = await http().post(base);
      expect([thrown.status, thrown.body.code, thrown.body.message, thrown.body.details?.needed]).toEqual([403, 'VENDOR_SCAN_CREDITS_EXHAUSTED', 'Your scan credits are used up for now.', 20]);
      state.enrol = { kind: 'CREDITS_EXHAUSTED', credits: 10 };
      const outcome = await http().post(base);
      expect([outcome.status, outcome.body.code, outcome.body.details?.needed]).toEqual([403, 'VENDOR_SCAN_CREDITS_EXHAUSTED', 10]);
    });

    it('a revision whose charge is refused is 403 VENDOR_SCAN_CREDITS_EXHAUSTED', async () => {
      state.run = runRow();
      state.versions = [versionRow()];
      state.queued = { kind: 'CREDITS_EXHAUSTED', credits: 5 };
      const res = await correct({ layer: 'PARTS', points: [{ text: 'Ayaklar daha ince.' }] });
      expect([res.status, res.body.code, res.body.details?.needed]).toEqual([403, 'VENDOR_SCAN_CREDITS_EXHAUSTED', 5]);
      expect(rounds.queueRound).toHaveBeenCalledTimes(1);
    });
  });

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
      expect(res.body).toMatchObject({ run: { id: RUN }, limits: { layers: ['PARTS', 'SURFACE', 'FRAME'] } });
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
        // After part 10: every refusal names its field, and a refusal of one point names the point (1-based).
        expect(res.body.details?.field, code).toBe(code === 'BASE_INVALID' ? 'baseVersionId' : 'points');
      }
      expect(rounds.queueRound).not.toHaveBeenCalled();
      clock += 61_000;
      const second = await correct({ layer: 'PARTS', points: [{ text: 'a' }, { text: 'b', counts: { WHEELS: 4 } }] });
      expect(second.body).toMatchObject({ code: 'COUNTS_INVALID', details: { field: 'points', point: 2 } });
      clock += 61_000;
      const offBase = await correct({ layer: 'PARTS', points: [{ text: 'a' }, { text: 'b' }, { text: 'c', render: { versionId: VERSION, view: 'front', rect } }] });
      expect(offBase.body).toMatchObject({ code: 'RENDER_MARK_INVALID', details: { field: 'points', point: 3 } });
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

    it('part 8: a FRAME correction is taken and queued like any other (the runner decides whether it runs as the frame layer or as PARTS)', async () => {
      two();
      const res = await correct({ layer: 'FRAME', points: [{ text: 'Üç çubuk küçük halkaya birleşir', counts: { LEGS: 3 } }] });
      expect(res.status).toBe(201);
      expect(rounds.queueRound).toHaveBeenCalledTimes(1);
      expect(rounds.queueRound.mock.calls[0]![0]).toMatchObject({
        round: { origin: 'CORRECTION', layer: 'FRAME', baseVersionId: VERSION_2, points: [{ text: 'Üç çubuk küçük halkaya birleşir', photo: null, render: null, counts: { LEGS: 3 } }] },
      });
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
      // OC-36: the vendor's day (failed rounds or its daily ceiling) reads as the pause.
      state.queued = { kind: 'DAY_PAUSED' };
      const paused = await correct({ layer: 'PARTS', points: [{ text: 'x' }] });
      expect([paused.status, paused.body.code]).toEqual([503, 'PHOTO_MODEL_PAUSED']);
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

    it('OC-08d consent review (the real check): a caller whose version-2 grant is of another wording queues nothing', async () => {
      two();
      state.realRows = { caller: [{ textVersion: 2, textSha256: DRAFT_ERA_SHA }], u: [{ textVersion: 2 }] };
      expect((await correct({ layer: 'PARTS', points: [{ text: 'x' }] })).body.code).toBe('OBJECT_CAPTURE_CONSENT_OUTDATED');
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
        // After part 10: the field survives beside the question's id (an explicit `details` used to drop it).
        expect(res.body.details?.field, code).toBe(code === 'BASE_INVALID' ? 'versionId' : 'answers');
        if (code === 'QUESTION_UNKNOWN' || code === 'ANSWER_INVALID') expect(res.body.details.questionId, code).toEqual(expect.any(String));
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
        // After part 10: a MODEL question's text comes with its answer; a failed round says why when something stored says it.
        expect.objectContaining({ id: 'r-answer', origin: 'ANSWER', state: 'FAILED', reason: null, answers: [{ questionId: QUESTION, code: 'MODEL_LEG_COUNT', kind: 'COUNT', answer: { count: 3 }, text: 'Kaç ayak var?' }] }),
      ]);
      expect(res.body.run.rounds[0].reason).toBeNull();
      expect(res.body.run.inReview).toBe(false);
      expect(res.body.limits).toEqual({ roundsLeft: 4, allowance: 'AVAILABLE', reached: null, whenReached: [], canCorrect: true, layers: ['PARTS', 'SURFACE', 'FRAME'] });
      const keys: string[] = [];
      const walk = (value: unknown): void => {
        if (Array.isArray(value)) value.forEach(walk);
        else if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) { keys.push(key); walk(inner); }
      };
      walk(res.body);
      // `DETAILED` is the engine's own name (OC-36: its price in credits), not a check's detail.
      for (const key of keys.filter((each) => each !== 'DETAILED')) for (const word of ['score', 'cost', 'usd', 'model', 'draft', 'prompt', 'report', 'key', 'detail', 'amount', 'price']) expect(key.toLowerCase(), key).not.toContain(word);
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
      expect((await http().get(base)).body.limits).toEqual({ roundsLeft: 0, allowance: 'AVAILABLE', reached: 'ROUNDS', whenReached: ['ACCEPT_EXISTING', 'ASK_TEAM'], canCorrect: false, layers: ['PARTS', 'SURFACE', 'FRAME'] });
      runs.productUsage.mockImplementationOnce(async () => ({ roundsUsed: 1, spentMicroUsd: 5_400_000n }));
      expect((await http().get(base)).body.limits).toMatchObject({ roundsLeft: 0, allowance: 'USED_UP', reached: 'SPEND', canCorrect: false });
    });
  });

  describe('part 10: POST accept', () => {
    const accept = (body: unknown = full, versionId = VERSION) => http().post(`${base}/versions/${versionId}/accept`).send(body as object);
    /** A FAIL that asks, a FLAG, an unchecked layer and the build's "not validated yet" row (OK for a rendered version). */
    const checks = [
      { code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', question: true, reshoot: false, detail: { pairs: [['seat', 'leg_1']] } },
      { code: 'PART_FLOATS', layer: 'structure', level: 'FAIL', question: true, reshoot: false },
      { code: 'COLOUR_DIFFERS', layer: 'materials', level: 'FLAG', question: false, reshoot: false },
      { code: 'DETAIL_UNCHECKED', layer: 'detail', level: 'NOT_CHECKED', question: false, reshoot: false },
      { code: 'GLB_VALIDATION', layer: 'file', level: 'NOT_CHECKED', question: false, reshoot: false },
    ];
    const full = { confirmations: { PARTS_INTERSECT: 'PRODUCT_IS_LIKE_THIS', PART_FLOATS: 'PRODUCT_IS_LIKE_THIS' }, comparedLayers: { detail: true } };
    const question = (over: Partial<QuestionRow>): QuestionRow => ({
      id: QUESTION, runId: RUN, versionId: VERSION, position: 0, source: 'CHECK', code: 'PART_FLOATS', params: {}, kind: 'YES_NO', options: [], photoIndex: null,
      text: null, status: 'ANSWERED', answer: { yes: true }, answeredAt: at, answeredById: 'caller', answerRoundId: 'r-a', createdAt: at, ...over,
    });
    const acceptable = () => { state.run = runRow(); state.versions = [versionRow({ checks })]; };
    const nothingWritten = () => {
      expect(put).not.toHaveBeenCalled();
      expect(assetCreate).not.toHaveBeenCalled();
      expect(runs.recordAccept).not.toHaveBeenCalled();
      expect(queueAdd).not.toHaveBeenCalled();
    };

    it('the version becomes a PENDING asset of tier TIER3_PHOTO_MODEL from a copy of its GLB, accepted and ACCEPTED in one transaction under the product lock; process-asset after the commit', async () => {
      acceptable();
      const res = await accept();
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.run.id).toBe(RUN);
      // The copy: the version's own key, bound to its run and number; stored where every raw upload of the product lives.
      expect(getObject).toHaveBeenCalledWith(photoModelGlbKey(RUN, 1, sha(glb)), { runId: RUN, n: 1 });
      expect(newKey).toHaveBeenCalledWith(`products/${productId}/raw`, 'glb');
      const rawKey = `products/${productId}/raw/stamp-0123456789ab.glb`;
      expect(put).toHaveBeenCalledWith(rawKey, glb, 'model/gltf-binary', 'private, max-age=0');
      // Review of part 10: the intended key is recorded before the copy (M4); the consent locks and grants are taken and read
      // in the transaction (minor 9); the accept row is completed with the asset (M2) and confirmed after the enqueue.
      expect(order).toEqual([
        'accept.begin', `put:${rawKey}`, 'lock:product', 'lock:consent:caller', 'lock:consent:u', 'consent:caller', 'consent:u', 'lockForAccept',
        'asset.create', 'recordAccept', 'accept.complete', 'queue.add', 'accept.enqueued',
      ]);
      expect(acceptStore.beginCopy).toHaveBeenCalledWith({ productId, runId: RUN, versionId: VERSION, rawKey, acceptedById: 'caller' });
      expect(acceptStore.complete).toHaveBeenCalledWith({ id: 'accept-1', assetId: 'asset-new', acceptance: expect.objectContaining({ assetId: 'asset-new', replacesAssetId: null, schemaVersion: 1 }) }, expect.anything());
      expect(runs.lockForAccept).toHaveBeenCalledWith({ vendorId: VENDOR, productId, versionId: VERSION }, expect.anything());
      expect(assetCreate).toHaveBeenCalledWith({ data: { productId, tier: 'TIER3_PHOTO_MODEL', sourceFormat: 'GLB', rawObjectKey: rawKey, status: 'PENDING', fileSize: glb.length, version: 3 } });
      const recorded = runs.recordAccept.mock.calls[0]![0] as { acceptance: Record<string, unknown> };
      expect(recorded).toMatchObject({ runId: RUN, versionId: VERSION, assetId: 'asset-new', acceptedById: 'caller' });
      expect(recorded.acceptance).toMatchObject({
        schemaVersion: 1, acceptedById: 'caller',
        fails: [{ code: 'PARTS_INTERSECT', by: 'CONFIRMED', statement: 'PRODUCT_IS_LIKE_THIS' }, { code: 'PART_FLOATS', by: 'CONFIRMED', statement: 'PRODUCT_IS_LIKE_THIS' }],
        comparedLayers: ['detail'],
      });
      expect(queueAdd).toHaveBeenCalledWith('process-asset', {
        type: 'process-asset', assetId: 'asset-new', productId, rawObjectKey: rawKey, sourceFormat: 'GLB', declared: { width: 1.5, depth: 0.6, height: 2.1 },
      }, expect.objectContaining({ jobId: 'asset-asset-new' }));
      // The caller's own consent and the set's uploader's, both asked.
      expect(consent).toHaveBeenCalledWith('caller', 'PRODUCT_PHOTOS');
      expect(consent).toHaveBeenCalledWith('u', 'PRODUCT_PHOTOS');
    });

    it('D5: a FAIL that is neither answered nor confirmed, and an unchecked layer that is not ticked, are a 409 that lists exactly what is missing; nothing is written', async () => {
      acceptable();
      let res = await accept({});
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'PHOTO_MODEL_ACCEPT_INCOMPLETE', details: { unconfirmed: ['PARTS_INTERSECT', 'PART_FLOATS'], unticked: ['detail'] } });
      res = await accept({ confirmations: { PARTS_INTERSECT: 'PRODUCT_IS_LIKE_THIS' }, comparedLayers: { detail: true } });
      expect(res.body).toMatchObject({ code: 'PHOTO_MODEL_ACCEPT_INCOMPLETE', details: { unconfirmed: ['PART_FLOATS'], unticked: [] } });
      res = await accept({ confirmations: full.confirmations });
      expect(res.body).toMatchObject({ code: 'PHOTO_MODEL_ACCEPT_INCOMPLETE', details: { unconfirmed: [], unticked: ['detail'] } });
      // The file row the build wrote as "not validated yet" reads OK for a rendered version: no tick is asked for it.
      expect(res.body.details.unticked).not.toContain('file');
      nothingWritten();
    });

    it('an answered question clears its FAIL; a yes/no answered "no" (the product is NOT like this) does not; an answer of another version does not', async () => {
      acceptable();
      state.questions = [question({})];
      let res = await accept({ confirmations: { PARTS_INTERSECT: 'PRODUCT_IS_LIKE_THIS' }, comparedLayers: { detail: true } });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const recorded = runs.recordAccept.mock.calls[0]![0] as { acceptance: { fails: unknown[] } };
      expect(recorded.acceptance.fails).toEqual([{ code: 'PARTS_INTERSECT', by: 'CONFIRMED', statement: 'PRODUCT_IS_LIKE_THIS' }, { code: 'PART_FLOATS', by: 'ANSWERED', questionId: QUESTION }]);
      for (const other of [question({ answer: { yes: false } }), question({ versionId: VERSION_2 }), question({ status: 'OPEN', answer: null })]) {
        state.questions = [other];
        res = await accept({ confirmations: { PARTS_INTERSECT: 'PRODUCT_IS_LIKE_THIS' }, comparedLayers: { detail: true } });
        expect(res.body).toMatchObject({ code: 'PHOTO_MODEL_ACCEPT_INCOMPLETE', details: { unconfirmed: ['PART_FLOATS'] } });
      }
    });

    it('the body is strict: other keys, other values, a code that is not a FAIL of this version, a layer that is not unchecked: 400 and nothing written', async () => {
      acceptable();
      for (const [body, code] of [
        [{ confirmations: full.confirmations, comparedLayers: { detail: true }, extra: 1 }, 'ACCEPT_BODY_INVALID'],
        [{ confirmations: { PARTS_INTERSECT: true }, comparedLayers: { detail: true } }, 'ACCEPT_BODY_INVALID'],
        [{ confirmations: ['PARTS_INTERSECT'], comparedLayers: { detail: true } }, 'ACCEPT_BODY_INVALID'],
        [{ confirmations: full.confirmations, comparedLayers: { detail: 'yes' } }, 'ACCEPT_BODY_INVALID'],
        [{ confirmations: { ...full.confirmations, COLOUR_DIFFERS: 'PRODUCT_IS_LIKE_THIS' }, comparedLayers: { detail: true } }, 'ACCEPT_CONFIRMATION_UNKNOWN'],
        [{ confirmations: full.confirmations, comparedLayers: { detail: true, structure: true } }, 'ACCEPT_LAYER_UNKNOWN'],
        [{ confirmations: full.confirmations, comparedLayers: { detail: true }, score: 1 }, 'ACCEPT_BODY_INVALID'],
      ] as const) {
        const res = await accept(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.code).toBe(code);
      }
      nothingWritten();
    });

    it('refused by the run and the version: no run, a run that works, an asset in review, a version of another run, one not READY, purged files; nothing written', async () => {
      const cases: [string, () => void, number, string][] = [
        ['no live run', () => { state.run = null; }, 409, 'PHOTO_MODEL_NO_RUN'],
        ['working', () => { acceptable(); state.run = runRow({ status: 'PENDING', step: 'PREPARE' }); }, 409, 'PHOTO_MODEL_WORKING'],
        ['in review', () => { acceptable(); state.inReview = true; }, 409, 'PHOTO_MODEL_IN_REVIEW'],
        ['another run', () => { acceptable(); state.versions = [versionRow({ id: VERSION_2, checks })]; }, 404, 'NOT_FOUND'],
        ['not READY', () => { acceptable(); state.versions = [versionRow({ checks, status: 'RENDERING' })]; }, 409, 'PHOTO_MODEL_VERSION_UNAVAILABLE'],
        ['files purged', () => { acceptable(); state.versions = [versionRow({ checks, filesPurged: true })]; }, 409, 'PHOTO_MODEL_VERSION_UNAVAILABLE'],
      ];
      for (const [name, arrange, status, code] of cases) {
        Object.assign(state, initial());
        arrange();
        const res = await accept();
        expect(res.status, name).toBe(status);
        expect(res.body.code, name).toBe(code);
      }
      nothingWritten();
      expect(getObject).not.toHaveBeenCalled();
    });

    it('refused by consent and the set: the caller\'s own grant (400), a set that is no longer the run\'s, an uploader without the grant; nothing written', async () => {
      acceptable();
      state.callerConsent = false;
      expect((await accept()).body.code).toBe('OBJECT_CAPTURE_CONSENT_OUTDATED');
      state.callerConsent = true;
      state.set = { ...state.set!, id: 'set-2' };
      expect((await accept()).body.code).toBe('PHOTO_MODEL_RUN_ENDING');
      state.set = null;
      expect((await accept()).body.code).toBe('PHOTO_MODEL_RUN_ENDING');
      state.set = initial().set;
      state.uploaderConsent = false;
      expect((await accept()).body.code).toBe('PHOTO_SET_CONSENT_OUTDATED');
      nothingWritten();
    });

    it('OC-08d consent review (the real check): a caller or an uploader whose version-2 grant is of another wording; nothing written', async () => {
      acceptable();
      state.realRows = { caller: [{ textVersion: 2, textSha256: DRAFT_ERA_SHA }], u: [{ textVersion: 2 }] };
      expect((await accept()).body.code).toBe('OBJECT_CAPTURE_CONSENT_OUTDATED');
      state.realRows = { caller: [{ textVersion: 2 }], u: [{ textVersion: 2, textSha256: DRAFT_ERA_SHA }] };
      expect((await accept()).body.code).toBe('PHOTO_SET_CONSENT_OUTDATED');
      nothingWritten();
    });

    it('the version\'s file: missing in storage 409, storage down 503; a file that is not a GLB is refused like an upload would be', async () => {
      acceptable();
      getObject.mockImplementationOnce(async () => { throw new ReviewObjectError('REVIEW_OBJECT_MISSING'); });
      expect((await accept()).body.code).toBe('PHOTO_MODEL_VERSION_UNAVAILABLE');
      getObject.mockImplementationOnce(async () => { throw new ReviewObjectError('REVIEW_STORAGE_UNAVAILABLE'); });
      const down = await accept();
      expect([down.status, down.body.code]).toEqual([503, 'PHOTO_MODEL_FILE_UNAVAILABLE']);
      getObject.mockImplementationOnce(async () => ({ data: png, contentType: 'image/png' }));
      expect((await accept()).body.code).toBe('PHOTO_MODEL_VERSION_UNAVAILABLE');
      nothingWritten();
    });

    it('asked again under the locks: a refusal there rolls back, deletes the copy and enqueues nothing', async () => {
      acceptable();
      for (const [kind, code] of [['IN_REVIEW', 'PHOTO_MODEL_IN_REVIEW'], ['WORKING', 'PHOTO_MODEL_WORKING'], ['RUN_ENDING', 'PHOTO_MODEL_RUN_ENDING'], ['VERSION_UNAVAILABLE', 'PHOTO_MODEL_VERSION_UNAVAILABLE']] as const) {
        order.length = 0;
        state.lock = { kind };
        const res = await accept();
        expect([res.status, res.body.code], kind).toEqual([409, code]);
        const rawKey = `products/${productId}/raw/stamp-0123456789ab.glb`;
        expect(order, kind).toEqual([
          'accept.begin', `put:${rawKey}`, 'lock:product', 'lock:consent:caller', 'lock:consent:u', 'consent:caller', 'consent:u', 'lockForAccept',
          // Review of 82ad7418 (M-A 2): the row is claimed first; the copy is deleted only because the claim took it.
          'accept.claim', `delete:${rawKey}`, 'accept.copy-deleted',
        ]);
      }
      expect(assetCreate).not.toHaveBeenCalled();
      expect(queueAdd).not.toHaveBeenCalled();
    });

    it('review minor 5: a failed delete of the copy does not mask the refusal; the row stays with its copy for the sweep', async () => {
      acceptable();
      state.lock = { kind: 'IN_REVIEW' };
      state.deleteFails = true;
      const res = await accept();
      expect([res.status, res.body.code]).toEqual([409, 'PHOTO_MODEL_IN_REVIEW']);
      expect(acceptStore.abandonIfCopying).toHaveBeenCalledWith('accept-1');
      expect(acceptStore.markCopyDeleted).not.toHaveBeenCalled();
    });

    it('review of 82ad7418 (M-A 2): when the row shows the accept committed although the call failed, the copy (now the asset\'s raw file) is NOT deleted; when the row cannot be read, nothing is deleted', async () => {
      acceptable();
      state.lock = { kind: 'IN_REVIEW' };
      acceptStore.abandonIfCopying.mockImplementationOnce(async () => 'COMMITTED');
      expect((await accept()).status).toBe(409);
      expect(deleteObject).not.toHaveBeenCalled();
      acceptStore.abandonIfCopying.mockImplementationOnce(async () => { throw new Error('db down'); });
      expect((await accept()).status).toBe(409);
      expect(deleteObject).not.toHaveBeenCalled();
      expect(acceptStore.markCopyDeleted).not.toHaveBeenCalled();
      // Taken by the orphan sweep meanwhile: the accept cannot have committed, so the copy is deleted (again; idempotent).
      acceptStore.abandonIfCopying.mockImplementationOnce(async () => 'ABANDONED');
      expect((await accept()).status).toBe(409);
      expect(deleteObject).toHaveBeenCalledTimes(1);
    });

    it('review minor 9: the caller\'s and the uploader\'s grants are read again in the transaction, under their consent locks; a withdrawal there refuses and writes nothing', async () => {
      acceptable();
      state.consentInTx = 'u';
      expect((await accept()).body).toMatchObject({ statusCode: 409, code: 'PHOTO_SET_CONSENT_OUTDATED' });
      state.consentInTx = 'caller';
      expect((await accept()).body).toMatchObject({ statusCode: 400, code: 'OBJECT_CAPTURE_CONSENT_REQUIRED' });
      expect(assetCreate).not.toHaveBeenCalled();
      expect(acceptStore.complete).not.toHaveBeenCalled();
    });

    it('a refused enqueue fails the asset as an upload does (503 QUEUE_UNAVAILABLE, "accept again"); the vendor then accepts again and it goes through', async () => {
      acceptable();
      state.queueFails = true;
      const res = await accept();
      expect([res.status, res.body.code]).toEqual([503, 'QUEUE_UNAVAILABLE']);
      // Review minor 7: an accept says "accept again", not "upload the file again".
      expect(res.body.message).toMatch(/accept the version again/);
      expect(res.body.message).not.toMatch(/upload/);
      expect(assetFail).toHaveBeenCalledWith({ where: { id: 'asset-new', status: 'PENDING' }, data: { status: 'FAILED', rejectionReason: expect.stringMatching(/yeniden onaylayın/) } });
      // Review of 82ad7418 (M-A 1): abandoned only through the statement that asks for a FAILED asset.
      expect(acceptStore.abandonIfAssetFailed).toHaveBeenCalledWith('accept-1');
      // The asset is FAILED: nothing of the run is on its way or in review (`hasAssetInReview` is false), so a second accept is taken.
      state.queueFails = false;
      const again = await accept();
      expect(again.status, JSON.stringify(again.body)).toBe(200);
      expect(runs.recordAccept).toHaveBeenCalledTimes(2);
      expect(acceptStore.markEnqueued).toHaveBeenCalledWith('asset-new');
    });

    it('review of 82ad7418 (M-A 1): the queue refused AND the asset could not be failed: still 503; the row is not abandoned (it stays for the sweep\'s re-send)', async () => {
      acceptable();
      state.queueFails = true;
      assetFail.mockImplementationOnce(async () => { throw new Error('db down'); });
      acceptStore.abandonIfAssetFailed.mockImplementationOnce(async () => false);
      const res = await accept();
      // The upload's rule throws the database error when its FAILED write fails; nothing is abandoned either way.
      expect(res.status).toBeGreaterThanOrEqual(500);
      expect(acceptStore.abandonIfAssetFailed).toHaveBeenCalledWith('accept-1');
      expect(acceptStore.markEnqueued).not.toHaveBeenCalled();
    });

    it('coordinator\'s item: a FAIL that is a fault of ours is recorded ACCEPTED_AS_IS whatever word the client sent; the 409 says per code whether it is one', async () => {
      const teamChecks = [
        { code: 'PATTERN_SEAM', layer: 'surface', level: 'FAIL', question: false, reshoot: false },
        { code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', question: false, reshoot: false },
        { code: 'DETAIL_UNCHECKED', layer: 'detail', level: 'NOT_CHECKED', question: false, reshoot: false },
      ];
      state.run = runRow();
      state.versions = [versionRow({ checks: teamChecks })];
      const missing = await accept({ comparedLayers: { detail: true } });
      expect(missing.body).toMatchObject({
        code: 'PHOTO_MODEL_ACCEPT_INCOMPLETE',
        details: { unconfirmed: ['PATTERN_SEAM', 'PARTS_INTERSECT'], unconfirmedChecks: [{ code: 'PATTERN_SEAM', team: true }, { code: 'PARTS_INTERSECT', team: false }] },
      });
      const res = await accept({ confirmations: { PATTERN_SEAM: 'PRODUCT_IS_LIKE_THIS', PARTS_INTERSECT: 'ACCEPTED_AS_IS' }, comparedLayers: { detail: true } });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const recorded = runs.recordAccept.mock.calls[0]![0] as { acceptance: { fails: unknown[] } };
      expect(recorded.acceptance.fails).toEqual([
        { code: 'PATTERN_SEAM', by: 'CONFIRMED', statement: 'ACCEPTED_AS_IS' }, { code: 'PARTS_INTERSECT', by: 'CONFIRMED', statement: 'PRODUCT_IS_LIKE_THIS' },
      ]);
    });

    it('review minors 2 and 4: an accepted model turned down or not processed reads READY with its reason; a model in review cannot be cancelled', async () => {
      acceptable();
      state.run = runRow({ status: 'ACCEPTED' });
      state.newestAccept = { assetId: 'asset-new', status: 'REJECTED' };
      expect((await http().get(base)).body.run).toMatchObject({ status: 'READY', reason: 'MODEL_TURNED_DOWN', inReview: false, canCancel: true });
      // Rule 23 (a): the store's cause becomes its own reason on the wire.
      for (const [turnedDownBy, reason] of [
        ['TEAM', 'MODEL_TURNED_DOWN_BY_TEAM'], ['CHECKS', 'MODEL_TURNED_DOWN_BY_CHECKS'], ['CONSENT_GONE', 'MODEL_TURNED_DOWN_CONSENT_GONE'], [null, 'MODEL_TURNED_DOWN'],
      ] as const) {
        state.newestAccept = { assetId: 'asset-new', status: 'REJECTED', turnedDownBy };
        expect((await http().get(base)).body.run, String(turnedDownBy)).toMatchObject({ status: 'READY', reason, inReview: false, canCancel: true });
      }
      state.newestAccept = { assetId: 'asset-new', status: 'FAILED' };
      expect((await http().get(base)).body.run).toMatchObject({ status: 'READY', reason: 'MODEL_NOT_PROCESSED' });
      state.newestAccept = { assetId: 'asset-new', status: 'ADMIN_REVIEW' };
      state.inReview = true;
      expect((await http().get(base)).body.run).toMatchObject({ status: 'ACCEPTED', reason: null, inReview: true, canCancel: false });
    });

    it('after f4e04259: `canStart` is false while the run is live, also while its model is on its way, in review or approved-and-ending; true once it ended', async () => {
      acceptable();
      state.run = runRow({ status: 'ACCEPTED' });
      for (const [status, inReview] of [['PENDING', true], ['ADMIN_REVIEW', true], ['VALIDATED', false], ['REJECTED', false]] as const) {
        state.newestAccept = { assetId: 'asset-new', status };
        state.inReview = inReview;
        const body = (await http().get(base)).body;
        expect(body.canStart, status).toBe(false);
        // The cancel offer agrees with the route: only a turned-down model's run may be cancelled.
        expect(body.run.canCancel, status).toBe(status === 'REJECTED');
      }
      state.inReview = false;
      state.run = runRow({ status: 'EXPIRED', failureCode: 'MODEL_APPROVED', finishedAt: at });
      expect((await http().get(base)).body).toMatchObject({ canStart: true, run: { status: 'EXPIRED', reason: 'MODEL_APPROVED' } });
    });

    it('per account: the eleventh accept of one account in a minute is 429; refused before anything is read', async () => {
      acceptable();
      state.inReview = true;
      for (let i = 0; i < ACCEPTS_PER_MINUTE; i++) expect((await accept()).status).toBe(409);
      const refused = await accept();
      expect(refused.status).toBe(429);
      expect(runs.liveRunForVendor).toHaveBeenCalledTimes(ACCEPTS_PER_MINUTE);
    });

    it('rule 12: after an accept the vendor\'s projection carries no acceptance record, no asset id, no check detail, no score', async () => {
      acceptable();
      state.run = runRow({ status: 'ACCEPTED' });
      state.versions = [versionRow({ checks, acceptedAt: at, acceptedById: 'caller', assetId: 'asset-new', acceptance: { schemaVersion: 1, fails: [] } })];
      const res = await http().get(base);
      expect(res.body.run.versions[0].accepted).toBe(true);
      const text = JSON.stringify(res.body);
      expect(text).not.toMatch(/asset-new|acceptance|acceptedById|schemaVersion|seat|leg_1|pairs|score/);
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
