/**
 * OC-10a part 7 against a real PostgreSQL: the runner (`PhotoModelRunner`), the start and the vendor's reads
 * (`PhotoModelService`), the photo-set seam (`PhotoSetRunGuard`) and the purge sweep (`PhotoModelPurgeSweep`) on the REAL
 * stores, the real photo-set reader, the real evidence reader (its liveness and consent checks) and real rows. Faked: the
 * model client (a script; no call leaves the process), the evidence and review buckets (memory), the queue (a list). The
 * build and the checks run in their real threads in the first case, and in a stand-in elsewhere.
 *
 * Covered: a whole first round to READY and what its vendor then sees; an unparseable draft repaired; a draft that fails
 * twice; AI_BUSY twice then an answer; a budget wait and its resume; the set expiring mid-run and the purge that follows;
 * a withdrawn consent; cancel mid-step; a render deadline passing once and twice; a scan continuing unmeasured; a FAIL
 * check opening a question; the caps refusing a start (the product's spend from the ledger, the day's runs, a live run, a
 * previous run that may still be in a call); a retry refused at the cap; another vendor refused everywhere; a replaced set
 * cancelling its run; shutdown aborting a call. Part 7 review: the consent withdrawn, or the set ending, during the first
 * call (no repair is sent: M2); a due run ended in a committed step before a start that is then refused (minor 1).
 *
 * Part 9 (rounds after the first, on the real round store): a correction round end to end (the route's parse, the stored
 * points, REVISE with the base's renders, version 2 with its parent and its round rows, READY, the vendor's history) and a
 * second round that carries the first one's sentence; the cap refusing the seventh round; a round while one runs; a failed
 * ANSWER round returning to READY with its answers open again; added photos queued as a round in the append's
 * transaction (and rolled back with it when refused); the size answer changing the product's own size; the admin reset,
 * audited. The audit row it writes stays (the audit log is append-only); the database is disposable.
 *
 * Part 10 (accept and the admin's decisions, with the real admin approve and reject handlers): an accept making one
 * TIER3_PHOTO_MODEL asset, the version's accept fields and the run ACCEPTED, and a second accept refused while the asset is
 * on its way or in review; a rejection taking the run back to READY, a new round, and a version accepted again; an approval
 * expiring the set the model was built from, refusing rounds and accepts, and the sweep ending and purging the run; the
 * write-once accept trigger. Needs migration 20261116120000_asset_tier_photo_model.
 *
 * Review of 82ad7418 (needs 20261116130000_photo_model_accepts as edited in place, with its trigger): the accept rows under
 * a refused enqueue whose FAILED write fails too, a commit the caller did not see, a transaction that did not commit; the
 * orphan claim against a committed row, a held row and a later `complete`; two sweeps at once; the delete grace after an
 * asset row is deleted; the vendor's cancel statement; the run ended in the approve transaction; the retry's grant check
 * of an accepting user who did not upload the set; the stored accept statement.
 *
 * Runs only against a disposable local database named in PHOTO_MODEL_DB_CHECK_DATABASE (and equal to DATABASE_URL's),
 * migrated to head, never one of the shared development databases:
 *   PHOTO_MODEL_DB_CHECK_DATABASE=oc10a_tmp_xxxx DATABASE_URL=postgresql://…@localhost:5432/oc10a_tmp_xxxx \
 *     pnpm --filter @keyif/api test:photo-model-runner-db:reviewed
 * It needs `photo_model_runs` to hold no run the runner could claim (a fresh disposable database has none) and the
 * packages built (`pnpm --filter './packages/*' build`: the build thread is started from `@keyif/photo-model`'s dist). It
 * creates its own users, consents, plan, vendors, products, sets and ledger rows and deletes them afterwards.
 */
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { photoModelJobSchema } from '@keyif/jobs/photo-model';
import { AiError } from '../src/ai/ai.errors';
import { AuditService } from '../src/audit/audit.service';
import { CaptureEvidenceService } from '../src/capture-evidence/capture-evidence.service';
import { NO_PHOTO_SET_RUNS } from '../src/capture-evidence/photo-set-run.seam';
import { ProductPhotoSetService } from '../src/capture-evidence/product-photo-set.service';
import type { AppConfigService } from '../src/config/app-config.service';
import type { Prisma } from '../src/generated/prisma/client';
import {
  during, EXAMPLE_DRAFT, EXAMPLE_SIZE, fakeAi, fakeBuilder, fakeJobs, fakeStorage, HANG, runnerWith, testPhoto, testRender, testTable, type AiStep, type FakeStorage,
} from '../src/photo-model/__fixtures__/runner-fakes';
import { TABLE_DRAFT, TABLE_PHOTO_FRAME_ANSWER, TABLE_PHOTO_U_ANSWER, TABLE_SCAN_ROW, TABLE_SIZE } from '../src/photo-model/__fixtures__/frame-fixtures';
import { PHOTO_FRAME_SCHEMA } from '../src/photo-model/prompts';
import { ThreadedPhotoModelBuilder, type PhotoModelBuilder } from '../src/photo-model/photo-model-builder';
import { AdminAssetsController } from '../src/admin/admin-assets.controller';
import type { AuthUser } from '../src/auth/auth.types';
import { acceptRequirements } from '../src/photo-model/accept-rules';
import { ACCEPT_BOUNDS, PhotoModelAcceptStore } from '../src/photo-model/accept-store';
import { CONSENT_GONE_REJECTION, ENQUEUE_ABANDONED_REASON, NOT_A_SYSTEM_REJECTION, PhotoModelAcceptSweep, SYSTEM_AUDIT_ACTOR } from '../src/photo-model/accept.sweep';
import { AdminCostsController } from '../src/admin/admin-costs.controller';
import { PhotoModelAcceptService } from '../src/photo-model/photo-model-accept.service';
import { PhotoModelAdminReview } from '../src/photo-model/photo-model-admin-review';
import { PhotoModelPause, PhotoModelService } from '../src/photo-model/photo-model.service';
import { PhotoModelPurgeSweep } from '../src/photo-model/photo-model.sweep';
import { PhotoSetRunGuard } from '../src/photo-model/photo-set-run.guard';
import { PhotoModelRoundStore } from '../src/photo-model/round-store';
import { hasScoreKey } from '../src/photo-model/run-state';
import { PhotoModelRunStore } from '../src/photo-model/run-store';
import { NoCharge } from '../src/photo-model/charge';
import { PHOTO_MODEL_VIEWS, photoModelGlbKey, photoModelRenderKey } from '../src/photo-model/storage-keys';
import { PrismaService } from '../src/prisma/prisma.service';
import type { EvidenceStorage } from '../src/storage/evidence-storage.service';
import type { StorageService } from '../src/storage/storage.service';
import { DEFAULT_CONSENT_POLICY, type ConsentTexts, legalConsentTexts } from '../src/users/consent';
import { objectCaptureTextSha } from './helpers/object-capture-texts';

const SHARED = ['keyif', 'keyif_mobile', 'keyif_mobile_e2e', 'keyif_editor', 'keyif_catalog', 'keyif_catalog_e2e', 'postgres'];
const tag = randomUUID().slice(0, 8);
const application = `oc10a-7-db-check-${tag}`;
/** Marks this check's ledger rows (ai_calls.model), so they can be removed afterwards. */
const LEDGER_MODEL = `oc10a-7-check-${tag}`;
const SHA = 'cd'.repeat(32);

let observer: pg.Client;
let prisma: PrismaService;
let runs: PhotoModelRunStore;
let rounds: PhotoModelRoundStore;
let sets: ProductPhotoSetService;
let evidence: CaptureEvidenceService;
let categoryId: string;
let photos: Buffer[];
/** Part 9: a photo the sets do not hold until a test adds it (frame 3), and a real PNG for a version's renders. */
let extra: Buffer;
let renderPng: Buffer;
let audit: AuditService;
/** The vendors the route is open for (`PHOTO_MODEL_VENDOR_IDS`): every vendor of this check unless a test takes one out. */
const allowed: string[] = [];
const ids = { plan: randomUUID(), users: [] as string[], vendors: [] as string[], products: [] as string[], sets: [] as string[], runs: [] as string[] };
const config = {
  isProduction: true, isTest: true,
  // Part 8b: `PHOTO_MODEL_FRAME_FROM_PHOTOS`, off unless a case turns it on (reset before every case); the runner reads it
  // through `runnerWith`, the service at the start (the prompt version).
  photoModel: { enabled: true, maxRounds: 6, productBudgetMicroUsd: 6_000_000n, allowedVendorIds: allowed, frameFromPhotos: false },
  aiCapture: { monthlyBudgetMicroUsd: 200_000_000n, vendorMonthlyBudgetMicroUsd: 20_000_000n, buildMonthlyBudgetMicroUsd: 160_000_000n },
  // The gate asks for the provider's key (part 7 review, minor 6); the client here is a script and never uses it.
  ai: { key: 'db-check-unused' },
} as unknown as AppConfigService;
// OC-08d consent review: the shipped texts' own sha256, treated as released; a consent row counts only when it matches one, so
// the rows inserted below carry `objectCaptureTextSha(2, 'tr')`.
const texts: ConsentTexts = { sha256: legalConsentTexts.sha256, approved: () => true };
const GRANT_SHA = objectCaptureTextSha(2, 'tr');

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const q = async (text: string, values: unknown[] = []): Promise<Row[]> => (await observer.query(text, values)).rows;
const one = async (text: string, values: unknown[] = []): Promise<Row> => (await q(text, values))[0]!;
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');

interface Fixture { vendorId: string; userId: string; productId: string; evidenceId: string }

/** A vendor of its own (the day caps count per vendor), its owner with an OBJECT_CAPTURE grant of text version 2, on the list. */
async function vendor(): Promise<{ vendorId: string; userId: string }> {
  const userId = randomUUID();
  const vendorId = randomUUID();
  ids.users.push(userId);
  ids.vendors.push(vendorId);
  allowed.push(vendorId);
  await q(`INSERT INTO users(id, email, password_hash, role, name, updated_at) VALUES ($1, $2, 'x', 'VENDOR_USER', 'OC-10a 7', now())`, [userId, `oc10a7-${userId}@test.local`]);
  await q(`INSERT INTO user_consents(id, user_id, type, text_version, text_sha256, locale, client) VALUES ($1, $2, 'OBJECT_CAPTURE', 2, $3, 'tr', 'check')`, [randomUUID(), userId, GRANT_SHA]);
  await q(`INSERT INTO vendor_profiles(id, user_id, company_name, slug, tax_id, plan_id, status, updated_at) VALUES ($1, $2, 'OC-10a 7', $3, '1', $4, 'APPROVED', now())`,
    [vendorId, userId, `oc10a7-${vendorId}`, ids.plan]);
  return { vendorId, userId };
}
/** An OBJECT product of the example draft's size, and its live, complete photo set of three stored photos. */
async function fixture(owner?: { vendorId: string; userId: string }): Promise<Fixture> {
  const { vendorId, userId } = owner ?? await vendor();
  const productId = randomUUID();
  ids.products.push(productId);
  await q(`INSERT INTO products(id, vendor_id, category_id, name, slug, price, width, depth, height, kind, status, updated_at)
    VALUES ($1, $2, $3, 'OC-10a 7 gardırop', $4, 1, $5, $6, $7, 'OBJECT', 'DRAFT', now())`, [productId, vendorId, categoryId, `oc10a7-${productId}`, EXAMPLE_SIZE.width, EXAMPLE_SIZE.depth, EXAMPLE_SIZE.height]);
  return { vendorId, userId, productId, evidenceId: await photoSet(vendorId, productId, userId) };
}
async function photoSet(vendorId: string, productId: string, userId: string): Promise<string> {
  const id = randomUUID();
  ids.sets.push(id);
  const frames = photos.map((photo) => ({ width: 64, height: 64, bytes: photo.length, sha256: sha(photo) }));
  await q(`INSERT INTO capture_evidence(id, vendor_id, product_id, asset_id, uploaded_by_id, purpose, frame_count, frames, slots, consent_version, created_at, expires_at)
    VALUES ($1, $2, $3, NULL, $4, 'PRODUCT_PHOTOS', 3, $5::jsonb, '["FRONT","DIAGONAL_LEFT","SIDE"]'::jsonb, 2, date_trunc('milliseconds', LOCALTIMESTAMP), date_trunc('milliseconds', LOCALTIMESTAMP) + interval '30 days')`,
  [id, vendorId, productId, userId, JSON.stringify(frames)]);
  return id;
}
async function scan(productId: string): Promise<string> {
  const id = randomUUID();
  await q(`INSERT INTO assets_3d(id, product_id, tier, source_format, status, version, updated_at)
    VALUES ($1, $2, 'TIER3_VENDOR_SCAN', 'GLB', 'ADMIN_REVIEW', (SELECT coalesce(max(version), 0) + 1 FROM assets_3d WHERE product_id = $2), now())`, [id, productId]);
  return id;
}
const run = (id: string) => one(`SELECT *, resume_at > now() AS resumes_later, purge_due_at <= now() AS purge_due FROM photo_model_runs WHERE id = $1`, [id]);
const versionsOf = (runId: string) => q('SELECT * FROM photo_model_versions WHERE run_id = $1 ORDER BY n', [runId]);
const questionsOf = (runId: string) => q('SELECT source, code, kind, params, text, status FROM photo_model_questions WHERE run_id = $1 ORDER BY position', [runId]);
/** The time of a release or of a budget wait has come. */
const comeDue = (runId: string) => q(`UPDATE photo_model_runs SET next_attempt_at = CASE WHEN next_attempt_at IS NULL THEN NULL ELSE now() - interval '1 second' END,
  resume_at = CASE WHEN resume_at IS NULL THEN NULL ELSE now() - interval '1 second' END WHERE id = $1`, [runId]);
const passDeadline = (runId: string) => q(`UPDATE photo_model_runs SET worker_deadline_at = now() - interval '1 second' WHERE id = $1 AND status = 'WAITING_WORKER'`, [runId]);
const ledger = (runId: string, costMicroUsd: number) => q(
  `INSERT INTO ai_calls(id, operation_id, feature, model, outcome, duration_ms, pricing_version, cost_micro_usd) VALUES ($1, $2, 'capture-build', $3, 'ok', 1000, 'test', $4)`,
  [randomUUID(), `pm-${runId}`, LEDGER_MODEL, costMicroUsd]);
const rendersOf = (runId: string, n: number) => PHOTO_MODEL_VIEWS.map((view) => ({ view, key: photoModelRenderKey(runId, n, SHA, view), bytes: 400_000 }));
/** The render job's one write, as the worker makes it. */
const rendered = (version: Row, tries = 1) => runs.recordRenderResult({
  versionId: version.id, runId: version.run_id, n: version.n, tries, glbKey: photoModelGlbKey(version.run_id, version.n, SHA), renders: rendersOf(version.run_id, version.n), validation: { ok: true },
});

/** The real service, runner and sweep around this check's stores, with a scripted client and memory storage. */
function setup(options: { script?: AiStep[]; builder?: PhotoModelBuilder } = {}) {
  const ai = fakeAi(options.script ?? [EXAMPLE_DRAFT]);
  const jobs = fakeJobs();
  const storage: FakeStorage = fakeStorage();
  // A real PNG: a revise round (part 9) cuts and composes the base version's renders.
  const png = renderPng;
  const reads: string[] = [];
  Object.assign(storage.service, { getPhotoModelObject: async (key: string) => { reads.push(key); return { data: png, contentType: 'image/png' }; } });
  const builder = options.builder ?? fakeBuilder();
  const pause = new PhotoModelPause();
  const service = new PhotoModelService(config, prisma, runs, rounds, sets, evidence, storage.service, pause, DEFAULT_CONSENT_POLICY, texts, audit);
  const { runner } = runnerWith({ store: runs, ai, jobs, storage, builder, service, sets, evidence, pause, rounds, frameFromPhotos: () => config.photoModel.frameFromPhotos });
  const sweep = new PhotoModelPurgeSweep(runs, storage.service, config);
  const tick = async () => (await runner.runOnce()).outcomes;
  /** "Build my model", and the run's id. */
  const start = async (f: Fixture): Promise<string> => {
    const view = await service.start({ vendorId: f.vendorId, productId: f.productId, userId: f.userId });
    ids.runs.push(view.run!.id);
    return view.run!.id;
  };
  return { ai, jobs, storage, builder: builder as ReturnType<typeof fakeBuilder>, pause, service, runner, sweep, tick, start, reads };
}
/** Takes a started run through its first round to READY; returns the version's row. */
async function toReady(t: ReturnType<typeof setup>, runId: string): Promise<Row> {
  expect(await t.tick()).toEqual(['waiting-worker']);
  const [version] = await versionsOf(runId);
  expect(await rendered(version!)).toBe(true);
  expect(await t.tick()).toEqual(['ready']);
  return (await versionsOf(runId))[0]!;
}
/** The photo-set seam on the real stores, with the review bucket set and no pause. */
const guardOf = () => new PhotoSetRunGuard(runs, rounds, config, { reviewStorageConfigured: true } as unknown as StorageService, new PhotoModelPause());
const refusal = async (work: Promise<unknown>): Promise<{ status: number; code: string; details?: Row }> => {
  const outcome = await work.then((value) => ({ resolved: true as const, value }), (thrown: { getStatus?: () => number; getResponse?: () => Row }) => ({ resolved: false as const, thrown }));
  // Says what came instead, so a refusal that did not happen (or a non-HTTP error) is found at once.
  if (outcome.resolved) throw new Error(`expected an HTTP exception; the call succeeded with ${JSON.stringify(outcome.value)?.slice(0, 300)}`);
  const error = outcome.thrown;
  if (!error || !error.getStatus || !error.getResponse) throw new Error(`expected an HTTP exception; got ${String((error as unknown as Error)?.message ?? error).slice(0, 300)}`);
  return { status: error.getStatus(), code: error.getResponse().code as string, details: error.getResponse().details as Row | undefined };
};
/** Every key of a JSON value, at any depth. */
function keysOf(value: unknown, into: string[] = []): string[] {
  if (Array.isArray(value)) for (const entry of value) keysOf(entry, into);
  else if (value !== null && typeof value === 'object') for (const [key, inner] of Object.entries(value)) { into.push(key); keysOf(inner, into); }
  return into;
}

beforeAll(async () => {
  const name = process.env.PHOTO_MODEL_DB_CHECK_DATABASE ?? '';
  const url = new URL(process.env.DATABASE_URL ?? 'invalid:');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('STOP: a local PostgreSQL is required');
  if (!name || url.pathname !== `/${name}` || SHARED.includes(name) || !/^[a-z0-9_]+$/.test(name)) throw new Error('STOP: DATABASE_URL must name the disposable database given in PHOTO_MODEL_DB_CHECK_DATABASE');
  Object.assign(process.env, { PGAPPNAME: application, PGOPTIONS: '-c lock_timeout=5000' });
  observer = new pg.Client({ connectionString: url.href, application_name: `${application}-observer` });
  await observer.connect();
  expect((await one('SELECT current_database() AS db')).db).toBe(name);
  expect((await one(`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name IN ('photo_model_runs', 'photo_model_versions', 'photo_model_corrections', 'photo_model_questions')`)).n).toBe(4);
  // The claim takes the oldest due run of the whole table: a foreign one would make every case meaningless.
  expect((await one(`SELECT count(*)::int AS n FROM photo_model_runs WHERE status IN ('PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_BUDGET')`)).n).toBe(0);

  categoryId = (await one(`SELECT c.id FROM categories c WHERE NOT EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = c.id)
    AND EXISTS (SELECT 1 FROM category_placement_rules r WHERE r.category_id = c.id) ORDER BY c.slug LIMIT 1`)).id;
  await q(`INSERT INTO plan_definitions(id, audience, code, name) VALUES ($1, 'VENDOR', $2, 'OC-10a 7')`, [ids.plan, `oc10a7_${tag}`]);
  photos = [await testPhoto('#e9e4da'), await testPhoto('#b0a090'), await testPhoto('#404040')];
  extra = await testPhoto('#806040');
  renderPng = await testRender('#777777');

  prisma = new PrismaService({ get: () => url.href, isProduction: true, isTest: true } as unknown as AppConfigService);
  await prisma.$connect();
  runs = new PhotoModelRunStore(prisma, new NoCharge());
  rounds = new PhotoModelRoundStore(prisma, runs);
  audit = new AuditService(prisma);
  // The evidence bucket in memory: frame n of every set of this check is photo n (frame 3 the extra photo). The readers around it are the real ones.
  const bucket = { enabled: true, configured: true, getEvidence: async (_id: string, frame: number) => [...photos, extra][frame]! } as unknown as EvidenceStorage;
  evidence = new CaptureEvidenceService(prisma, bucket, null as unknown as AuditService, DEFAULT_CONSENT_POLICY, texts, config);
  sets = new ProductPhotoSetService(prisma, bucket, evidence, config, DEFAULT_CONSENT_POLICY, texts, NO_PHOTO_SET_RUNS);
});

/** Every test starts without a run of this check: the claim takes the oldest due run of the whole table. */
beforeEach(async () => {
  await q('DELETE FROM photo_model_runs WHERE id = ANY($1::text[]) OR product_id = ANY($2::text[])', [ids.runs, ids.products]);
  frameFromPhotos(false);
});
/** Part 8b: turns `PHOTO_MODEL_FRAME_FROM_PHOTOS` on or off for the service and the runner of this check. */
function frameFromPhotos(on: boolean): void {
  (config.photoModel as { frameFromPhotos: boolean }).frameFromPhotos = on;
}

afterAll(async () => {
  await prisma?.$disconnect().catch(() => undefined);
  if (!observer) return;
  await q('DELETE FROM ai_calls WHERE model = $1', [LEDGER_MODEL]);
  await q('DELETE FROM photo_model_runs WHERE id = ANY($1::text[]) OR vendor_id = ANY($2::text[]) OR product_id = ANY($3::text[])', [ids.runs, ids.vendors, ids.products]);
  await q('DELETE FROM capture_evidence WHERE id = ANY($1::text[]) OR product_id = ANY($2::text[])', [ids.sets, ids.products]);
  await q('DELETE FROM assets_3d WHERE product_id = ANY($1::text[])', [ids.products]);
  await q('DELETE FROM products WHERE id = ANY($1::text[])', [ids.products]);
  await q('DELETE FROM vendor_profiles WHERE id = ANY($1::text[])', [ids.vendors]);
  await q('DELETE FROM plan_definitions WHERE id = $1', [ids.plan]);
  await q('DELETE FROM users WHERE id = ANY($1::text[])', [ids.users]);
  const left = (await one(`SELECT (SELECT count(*)::int FROM photo_model_runs WHERE product_id = ANY($1::text[])) + (SELECT count(*)::int FROM products WHERE id = ANY($1::text[]))
    + (SELECT count(*)::int FROM ai_calls WHERE model = $2) AS n`, [ids.products, LEDGER_MODEL])).n;
  await observer.end();
  expect(left).toBe(0);
});

describe('OC-10a part 7: a whole first round on real rows', () => {
  it('start, PREPARE, DRAFT, BUILD (real threads), RENDER, READY; then what the vendor sees and may read', async () => {
    const f = await fixture();
    const t = setup({ builder: new ThreadedPhotoModelBuilder() });
    const runId = await t.start(f);
    expect(await run(runId)).toMatchObject({ status: 'PENDING', step: 'PREPARE', round_origin: 'FIRST', evidence_id: f.evidenceId, started_by_id: f.userId, scan_asset_id: null, operation_id: `pm-${runId}`, prompt_version: 'pm-4' });

    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(await run(runId)).toMatchObject({ status: 'WAITING_WORKER', step: 'RENDER', worker_tries: 1, work: null, round_tasks: ['draft'], lease_token: null });
    const [version] = await versionsOf(runId);
    expect(version).toMatchObject({ n: 1, origin: 'FIRST', status: 'RENDERING', frame_shas: photos.map(sha) });
    expect(version!.draft).toEqual(EXAMPLE_DRAFT);
    expect(version!.build_report).toMatchObject({ ok: true, photoPlan: { photos: [0, 1, 2], edge: 1280 } });
    expect((version!.checks as Row[]).map((row) => row.code)).toEqual(expect.arrayContaining(['SIZE_UNCHECKED', 'PARTS_INTERSECT', 'PART_FLOATS', 'DETAIL_UNCHECKED', 'GLB_VALIDATION']));
    expect(hasScoreKey(version)).toBe(false);
    // The API's one file and the one job: build.glb of version 1, a real GLB; a render job the worker's schema accepts.
    const glb = t.storage.builds.get(`${runId}/1`)!;
    expect(Buffer.from(glb.buffer, glb.byteOffset, 4).toString('latin1')).toBe('glTF');
    expect(t.jobs.jobs).toEqual([{ type: 'photo-model-render', versionId: version!.id, tries: 1 }]);
    expect(() => photoModelJobSchema.parse(t.jobs.jobs[0])).not.toThrow();
    expect(await questionsOf(runId)).toEqual([expect.objectContaining({ source: 'MODEL', code: 'UNCERTAIN', kind: 'TEXT', status: 'OPEN' })]);
    // The one call carried the run's operation id and the vendor.
    expect(t.ai.calls).toHaveLength(1);
    expect(t.ai.calls[0]).toMatchObject({ feature: 'capture-build', leaseScope: 'build', operationId: `pm-${runId}`, vendorId: f.vendorId });

    // While it renders the vendor sees a working run and no version.
    expect(await t.service.view(f.vendorId, f.productId)).toMatchObject({ run: { id: runId, status: 'WORKING', step: 'RENDERING', versions: [] }, canStart: false });
    expect(await t.tick()).toEqual([]);
    expect(await rendered(version!)).toBe(true);
    expect(await t.tick()).toEqual(['ready']);
    expect(await run(runId)).toMatchObject({ status: 'READY', step: 'READY', round_id: null, failure_code: null, rounds_used: 0 });

    const view = await t.service.view(f.vendorId, f.productId);
    expect(view).toMatchObject({ roundsLeft: 6, canStart: false, run: { status: 'READY', step: null, canCancel: true, filesPurged: false } });
    expect(view.run!.versions).toHaveLength(1);
    expect(view.run!.versions[0]!.renders.map((render) => render.view)).toEqual([...PHOTO_MODEL_VIEWS]);
    expect(view.run!.versions[0]!.checks.find((row) => row.code === 'GLB_VALIDATION')).toMatchObject({ level: 'OK' });
    expect(view.run!.questions).toEqual([expect.objectContaining({ source: 'MODEL', text: 'Is the right door hinged on the right side?' })]);
    // Rules 12, 19, 21: no forbidden key anywhere in what the vendor gets, no storage key, no hash.
    const json = JSON.parse(JSON.stringify(view));
    for (const key of keysOf(json)) for (const word of ['score', 'cost', 'model', 'draft', 'prompt', 'usd', 'report', 'key', 'detail']) expect(key.toLowerCase(), key).not.toContain(word);
    expect(JSON.stringify(json)).not.toMatch(/review\/photo-model|[0-9a-f]{64}/);

    // The files of the version: to its vendor through the key of its own row.
    await t.service.readFile({ vendorId: f.vendorId, productId: f.productId, versionId: version!.id, file: { render: 'front' } });
    await t.service.readFile({ vendorId: f.vendorId, productId: f.productId, versionId: version!.id, file: 'glb' });
    expect(t.reads).toEqual([photoModelRenderKey(runId, 1, SHA, 'front'), photoModelGlbKey(runId, 1, SHA)]);
  }, 120_000);

  it('plan rule 32(f): a product with a root scan in review gets a run with no scan; no scan job, PREPARE -> DRAFT, the vendor never reads of the scan', async () => {
    const f = await fixture();
    await scan(f.productId);
    const t = setup();
    let scanSeen: unknown = 'unset';
    t.builder.check = async (input) => { scanSeen = input.scan; return testTable(); };
    const runId = await t.start(f);
    expect(await run(runId)).toMatchObject({ status: 'PENDING', step: 'PREPARE', scan_asset_id: null });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(await run(runId)).toMatchObject({ status: 'WAITING_WORKER', step: 'RENDER', scan_asset_id: null, scan_measure: null, round_tasks: ['draft'] });
    expect(t.jobs.jobs.map((job) => job.type)).toEqual(['photo-model-render']);
    expect(t.ai.calls).toHaveLength(1);
    expect(scanSeen).toBeNull();
    const [version] = await versionsOf(runId);
    expect((version!.checks as Row[]).map((row) => row.code)).toContain('SIZE_UNCHECKED');
    expect((version!.checks as Row[]).map((row) => row.code)).not.toContain('SIZE_MISMATCH');
    const noScan = /scan|MEASURING|SIZE_MISMATCH/i;
    expect(JSON.stringify(await t.service.view(f.vendorId, f.productId))).not.toMatch(noScan);
    expect(await rendered(version!)).toBe(true);
    expect(await t.tick()).toEqual(['ready']);
    expect(JSON.stringify(await t.service.view(f.vendorId, f.productId))).not.toMatch(noScan);
  });

  it('plan rule 32(f): a run stored at SCAN_MEASURE (a legacy row) moves on to DRAFT at the next claim; its scan and measure are not read, no scan job is sent', async () => {
    const f = await fixture();
    const scanId = await scan(f.productId);
    const t = setup();
    let scanSeen: unknown = 'unset';
    t.builder.check = async (input) => { scanSeen = input.scan; return testTable(); };
    const runId = await t.start(f);
    // The row as the runner before the rule left it: waiting for the scan job, with a measure of a mismatched size written.
    await q(`UPDATE photo_model_runs SET status = 'WAITING_WORKER', step = 'SCAN_MEASURE', scan_asset_id = $2, worker_tries = 1,
      worker_deadline_at = now() + interval '10 minutes', worker_result_at = now(), scan_measure = $3::jsonb, work = $4::jsonb,
      lease_until = NULL, lease_token = NULL WHERE id = $1`,
    [runId, scanId, JSON.stringify(TABLE_SCAN_ROW), JSON.stringify({ photoPlan: { photos: [0, 1, 2], edge: 1280 } })]);
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(await run(runId)).toMatchObject({ status: 'WAITING_WORKER', step: 'RENDER', round_tasks: ['draft'] });
    expect(t.jobs.jobs.map((job) => job.type)).toEqual(['photo-model-render']);
    expect(scanSeen).toBeNull();
    expect(await questionsOf(runId)).not.toEqual(expect.arrayContaining([expect.objectContaining({ code: 'SIZE_MISMATCH' })]));
    // A late scan result is refused by its own guard.
    expect(await runs.recordScanResult({ runId, tries: 1, measure: TABLE_SCAN_ROW })).toBe(false);
  });
});

describe('OC-10a part 7: drafts and faults', () => {
  it('an unparseable draft is repaired once; the review\'s score is not stored', async () => {
    const f = await fixture();
    const t = setup({ script: ['no JSON at all', { score: 0, verdict: 'revise', issues: [], revised: EXAMPLE_DRAFT }] });
    const runId = await t.start(f);
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect((await run(runId)).round_tasks).toEqual(['draft', 'repair']);
    const [version] = await versionsOf(runId);
    expect(version!.draft).toEqual(EXAMPLE_DRAFT);
    expect(hasScoreKey(version)).toBe(false);
  });

  it('a draft that fails twice fails the first round: FAILED, no version, its files due at once', async () => {
    const f = await fixture();
    const t = setup({ script: [{ boxes: 'none' }, { revised: { still: 'wrong' } }] });
    const runId = await t.start(f);
    expect(await t.tick()).toEqual(['failed']);
    expect(await run(runId)).toMatchObject({ status: 'FAILED', failure_code: 'DRAFT_UNUSABLE', round_id: null, purge_due: true });
    expect(await versionsOf(runId)).toEqual([]);
    expect(t.ai.calls).toHaveLength(2);
    expect(await t.service.view(f.vendorId, f.productId)).toMatchObject({ run: { status: 'FAILED', reason: 'COULD_NOT_BUILD', canCancel: false }, canStart: true });
  });

  it('AI_BUSY twice, then an answer: the start is given back each time, no attempt is counted', async () => {
    const f = await fixture();
    const t = setup({ script: [new AiError('AI_BUSY'), new AiError('AI_BUSY'), EXAMPLE_DRAFT] });
    const runId = await t.start(f);
    for (let i = 0; i < 2; i++) {
      expect(await t.tick()).toEqual(['delayed']);
      expect(await run(runId)).toMatchObject({ status: 'PENDING', step: 'DRAFT', failure_code: 'AI_BUSY', attempts: 0, round_tasks: [] });
      // Not due yet: nothing is claimed.
      expect(await t.tick()).toEqual([]);
      await comeDue(runId);
    }
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect((await run(runId)).round_tasks).toEqual(['draft']);
    expect(t.ai.calls).toHaveLength(3);
  });

  it('a timeout is sent once more; with the product\'s ledger at its cap the retry is refused and the round fails', async () => {
    const f = await fixture();
    const t = setup({ script: [new AiError('AI_TIMEOUT'), EXAMPLE_DRAFT] });
    const runId = await t.start(f);
    expect(await t.tick()).toEqual(['delayed']);
    // `attempts` counts the claims of ONE step: this claim began at PREPARE and the advance to DRAFT set the count to 0, so
    // the counted release leaves 0. What bounds a task that keeps timing out is the row's `round_tasks`: two starts, no third.
    expect(await run(runId)).toMatchObject({ status: 'PENDING', failure_code: 'AI_TIMEOUT', round_tasks: ['draft'], attempts: 0 });
    await comeDue(runId);
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect((await run(runId)).round_tasks).toEqual(['draft', 'draft']);

    // A task that times out a second time ends the round: the row holds both starts, and a third is never sent.
    const twice = await fixture();
    const w = setup({ script: [new AiError('AI_TIMEOUT'), new AiError('AI_TIMEOUT')] });
    const twiceId = await w.start(twice);
    expect(await w.tick()).toEqual(['delayed']);
    await comeDue(twiceId);
    // The second claim is the first that begins at DRAFT.
    expect(await w.tick()).toEqual(['failed']);
    expect(await run(twiceId)).toMatchObject({ status: 'FAILED', failure_code: 'AI_TIMEOUT', round_id: null });
    expect(w.ai.calls).toHaveLength(2);

    const capped = await fixture();
    const c = setup({ script: [new AiError('AI_TIMEOUT')] });
    const cappedId = await c.start(capped);
    await c.tick();
    // The timed-out call was booked at its worst case, and more: the product is at 6 USD.
    await ledger(cappedId, 6_000_000);
    await comeDue(cappedId);
    expect(await c.tick()).toEqual(['failed']);
    expect(await run(cappedId)).toMatchObject({ status: 'FAILED', failure_code: 'PRODUCT_CAPPED' });
    expect(c.ai.calls).toHaveLength(1);
  });

  it('a budget wait and its resume: the vendor\'s own ceiling until the next UTC month, shown as a date and nothing else', async () => {
    const f = await fixture();
    const t = setup();
    const runId = await t.start(f);
    t.ai.ceilings.vendor = true;
    expect(await t.tick()).toEqual(['waiting-budget']);
    const waiting = await run(runId);
    expect(waiting).toMatchObject({ status: 'WAITING_BUDGET', step: 'DRAFT', failure_code: 'VENDOR_BUDGET', attempts: 0, round_tasks: [], resumes_later: true });
    expect((await one(`SELECT (resume_at = ((date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC')) AS next_month FROM photo_model_runs WHERE id = $1`, [runId])).next_month).toBe(true);
    expect(t.ai.calls).toHaveLength(0);
    const view = await t.service.view(f.vendorId, f.productId);
    expect(view.run).toMatchObject({ status: 'WAITING_BUDGET', step: 'DRAFTING', reason: null });
    expect(new Date(view.run!.resumeAt!).getTime()).toBeGreaterThan(Date.now());
    expect(await t.tick()).toEqual([]);

    // The month has turned and the budget is there: the run goes on from DRAFT.
    t.ai.ceilings.vendor = false;
    await comeDue(runId);
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(await run(runId)).toMatchObject({ step: 'RENDER', resume_at: null });
  });

  it('a FAIL check opens a closed question on the version; the vendor sees NEEDS_WORK, the row and the question, never a part name', async () => {
    const f = await fixture();
    const t = setup();
    t.builder.table = testTable('PARTS_INTERSECT');
    const runId = await t.start(f);
    await toReady(t, runId);
    expect(await questionsOf(runId)).toEqual([
      { source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', params: { count: 2 }, text: null, status: 'OPEN' },
      expect.objectContaining({ source: 'MODEL', code: 'UNCERTAIN', status: 'OPEN' }),
    ]);
    const view = await t.service.view(f.vendorId, f.productId);
    expect(view.run!.versions[0]).toMatchObject({ band: 'NEEDS_WORK' });
    expect(view.run!.versions[0]!.checks).toContainEqual({ code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', question: true, reshoot: false, action: 'ANSWER' });
    expect(view.run!.questions[0]).toMatchObject({ source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', text: null, params: { count: 2 } });
    expect(JSON.stringify(view)).not.toMatch(/seat|leg"/);
  });
});

describe('OC-10a part 7: worker deadlines at RENDER', () => {
  it('passing once sends the render again with try 2; a late result of try 1 writes nothing; the result of try 2 finishes the round', async () => {
    const f = await fixture();
    const t = setup();
    const runId = await t.start(f);
    expect(await t.tick()).toEqual(['waiting-worker']);
    const [version] = await versionsOf(runId);
    await passDeadline(runId);
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(await run(runId)).toMatchObject({ status: 'WAITING_WORKER', step: 'RENDER', worker_tries: 2 });
    expect(t.jobs.jobs.at(-1)).toEqual({ type: 'photo-model-render', versionId: version!.id, tries: 2 });
    expect(await rendered(version!, 1)).toBe(false);
    expect(await rendered(version!, 2)).toBe(true);
    expect(await t.tick()).toEqual(['ready']);
  });

  it('passing twice fails the first round as WORKER_TIMEOUT: run FAILED, version FAILED, two jobs in all', async () => {
    const f = await fixture();
    const t = setup();
    const runId = await t.start(f);
    await t.tick();
    await passDeadline(runId);
    await t.tick();
    await passDeadline(runId);
    expect(await t.tick()).toEqual(['failed']);
    expect(await run(runId)).toMatchObject({ status: 'FAILED', failure_code: 'WORKER_TIMEOUT' });
    expect((await versionsOf(runId))[0]).toMatchObject({ status: 'FAILED', failure_code: 'WORKER_TIMEOUT' });
    expect(t.jobs.jobs).toHaveLength(2);
    expect(await t.service.view(f.vendorId, f.productId)).toMatchObject({ run: { status: 'FAILED', reason: 'COULD_NOT_RENDER', versions: [] } });
  });
});

describe('OC-10a part 7: the set, the consent and a cancel', () => {
  it('the set expiring mid-run: the next claim cancels the run; after the grace the purge deletes its prefix and marks it purged', async () => {
    const f = await fixture();
    const t = setup();
    const runId = await t.start(f);
    expect(await t.tick()).toEqual(['waiting-worker']);
    const [version] = await versionsOf(runId);
    // The vendor withdraws the photos while the model renders (every way a set ends only moves expires_at).
    await q(`UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', LOCALTIMESTAMP)) WHERE id = $1`, [f.evidenceId]);
    await rendered(version!);
    expect(await t.tick()).toEqual(['cancelled']);
    expect(await run(runId)).toMatchObject({ status: 'CANCELLED', failure_code: 'EVIDENCE_GONE', purge_due: true, purged_at: null });
    // Nothing of an ended run is offered or read.
    const ended = await t.service.view(f.vendorId, f.productId);
    expect(ended.run).toMatchObject({ status: 'CANCELLED', reason: 'PHOTOS_GONE' });
    expect(ended.run!.versions.every((shown) => shown.renders.length === 0 && shown.glbPath === null)).toBe(true);
    expect((await refusal(t.service.readFile({ vendorId: f.vendorId, productId: f.productId, versionId: version!.id, file: 'glb' }))).status).toBe(404);

    // Inside the grace nothing is deleted (a render job may still be writing).
    expect(await t.sweep.runOnce()).toMatchObject({ claimed: 0, purged: 0 });
    expect(t.storage.deleted).toEqual([]);
    await q(`UPDATE photo_model_runs SET finished_at = now() - interval '31 minutes' WHERE id = $1`, [runId]);
    expect(await t.sweep.runOnce()).toMatchObject({ claimed: 1, purged: 1, failed: 0 });
    expect(t.storage.deleted).toEqual([runId]);
    expect((await run(runId)).purged_at).not.toBeNull();
    expect((await t.service.view(f.vendorId, f.productId)).run).toMatchObject({ filesPurged: true });
    // A second pass finds nothing.
    expect(await t.sweep.runOnce()).toMatchObject({ claimed: 0, purged: 0 });
  });

  it('the purge sweep ends a live run whose set expired without any claim; a failed deletion leaves the run unpurged', async () => {
    const f = await fixture();
    const t = setup();
    const runId = await t.start(f);
    await toReady(t, runId);
    await q(`UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', LOCALTIMESTAMP)) WHERE id = $1`, [f.evidenceId]);
    expect(await t.sweep.runOnce()).toMatchObject({ ended: 1, claimed: 0 });
    expect(await run(runId)).toMatchObject({ status: 'EXPIRED', failure_code: 'EVIDENCE_GONE' });
    await q(`UPDATE photo_model_runs SET finished_at = now() - interval '31 minutes' WHERE id = $1`, [runId]);
    t.storage.failDelete = true;
    expect(await t.sweep.runOnce()).toMatchObject({ claimed: 1, purged: 0, failed: 1 });
    expect((await run(runId)).purged_at).toBeNull();
  });

  it('the uploader withdrawing the consent: the next claim cancels the run before anything is read or spent', async () => {
    const f = await fixture();
    const t = setup();
    const runId = await t.start(f);
    await q(`UPDATE user_consents SET withdrawn_at = now() WHERE user_id = $1 AND type = 'OBJECT_CAPTURE'`, [f.userId]);
    expect(await t.tick()).toEqual(['cancelled']);
    expect(await run(runId)).toMatchObject({ status: 'CANCELLED', failure_code: 'CONSENT_WITHDRAWN' });
    expect(t.ai.calls).toHaveLength(0);
    // And no new run without it.
    await q('DELETE FROM photo_model_runs WHERE id = $1', [runId]);
    expect(await refusal(t.service.start({ vendorId: f.vendorId, productId: f.productId, userId: f.userId }))).toMatchObject({ status: 400 });
  });

  it('cancel mid-step: the vendor cancels during the draft call; the answer is discarded, nothing is built, stored or enqueued', async () => {
    const f = await fixture();
    const t = setup();
    const runId = await t.start(f);
    t.ai.script = [during(async () => { await t.service.cancel({ vendorId: f.vendorId, productId: f.productId }); }, EXAMPLE_DRAFT)];
    expect(await t.tick()).toEqual(['lost']);
    expect(await run(runId)).toMatchObject({ status: 'CANCELLED', failure_code: 'CANCELLED_BY_VENDOR', round_id: null, lease_token: null });
    expect(await versionsOf(runId)).toEqual([]);
    expect(t.builder.builds).toBe(0);
    expect(t.storage.builds.size).toBe(0);
    expect(t.jobs.jobs).toEqual([]);
  });

  it('replacing the photo set cancels the run that uses it, in the replacing transaction (the seam on real rows)', async () => {
    const f = await fixture();
    const t = setup();
    const runId = await t.start(f);
    await toReady(t, runId);
    const guard = guardOf();
    await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      await guard.mayReplace(tx, { productId: f.productId, evidenceId: f.evidenceId });
      await guard.beforeReplace(tx, { productId: f.productId, evidenceId: f.evidenceId, replacedById: randomUUID() });
    });
    expect(await run(runId)).toMatchObject({ status: 'CANCELLED', failure_code: 'SET_REPLACED', purge_due: true });
  });

  it('review M2: the consent withdrawn DURING the first call, whose answer cannot be read: the repair is not sent; the run is cancelled', async () => {
    const f = await fixture();
    const t = setup();
    const runId = await t.start(f);
    t.ai.script = [
      during(async () => { await q(`UPDATE user_consents SET withdrawn_at = now() WHERE user_id = $1 AND type = 'OBJECT_CAPTURE'`, [f.userId]); }, 'no JSON at all'),
      { revised: EXAMPLE_DRAFT },
    ];
    expect(await t.tick()).toEqual(['cancelled']);
    expect(await run(runId)).toMatchObject({ status: 'CANCELLED', failure_code: 'CONSENT_WITHDRAWN', round_id: null, lease_token: null, purge_due: true });
    expect(t.ai.calls).toHaveLength(1);
    expect(await versionsOf(runId)).toEqual([]);
    expect(t.builder.builds).toBe(0);
    expect(t.jobs.jobs).toEqual([]);
  });

  it('review M2: the set ending DURING the first call stops the repair the same way (EVIDENCE_GONE)', async () => {
    const f = await fixture();
    const t = setup();
    const runId = await t.start(f);
    t.ai.script = [
      during(async () => { await q(`UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', LOCALTIMESTAMP)) WHERE id = $1`, [f.evidenceId]); }, { boxes: 'none' }),
      { revised: EXAMPLE_DRAFT },
    ];
    expect(await t.tick()).toEqual(['cancelled']);
    expect(await run(runId)).toMatchObject({ status: 'CANCELLED', failure_code: 'EVIDENCE_GONE' });
    expect(t.ai.calls).toHaveLength(1);
    expect(t.storage.builds.size).toBe(0);
  });

  it('review minor 1: a due run is ended in a step that commits before the start; a start refused after it leaves the end, and its time, as they were', async () => {
    const f = await fixture();
    const t = setup();
    const first = await t.start(f);
    // The set ends without any claim or sweep: the run is live and due. The vendor uploads a new set and presses start.
    await q(`UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', LOCALTIMESTAMP)) WHERE id = $1`, [f.evidenceId]);
    await photoSet(f.vendorId, f.productId, f.userId);
    expect(await refusal(t.service.start({ vendorId: f.vendorId, productId: f.productId, userId: f.userId }))).toMatchObject({ status: 409, code: 'PHOTO_MODEL_PREVIOUS_RUN_ENDING' });
    const ended = await run(first);
    expect(ended).toMatchObject({ status: 'EXPIRED', failure_code: 'EVIDENCE_GONE' });
    expect(ended.finished_at).not.toBeNull();
    // A second start is refused against the same end: it is not ended afresh.
    expect(await refusal(t.service.start({ vendorId: f.vendorId, productId: f.productId, userId: f.userId }))).toMatchObject({ status: 409, code: 'PHOTO_MODEL_PREVIOUS_RUN_ENDING' });
    expect((await run(first)).finished_at).toEqual(ended.finished_at);
    expect((await one('SELECT count(*)::int AS n FROM photo_model_runs WHERE product_id = $1', [f.productId])).n).toBe(1);
  });

  it('part 9: photos are not added while the run works; an idle run takes them (the PHOTOS_ADDED round is queued later, with them); after the run ends they are added freely', async () => {
    const f = await fixture();
    const t = setup();
    const runId = await t.start(f);
    const guard = guardOf();
    const append = () => prisma.$transaction((tx: Prisma.TransactionClient) => guard.mayAppend(tx, { productId: f.productId, evidenceId: f.evidenceId, frameCount: 3, added: 1 }))
      .then(() => null, (thrown: { getStatus: () => number; getResponse: () => Row }) => ({ status: thrown.getStatus(), code: thrown.getResponse().code as string }));
    expect(await append()).toEqual({ status: 409, code: 'PHOTO_MODEL_WORKING' });
    await toReady(t, runId);
    expect(await append()).toBeNull();
    await t.service.cancel({ vendorId: f.vendorId, productId: f.productId });
    expect(await append()).toBeNull();
  });
});

describe('OC-10a part 7: who may start, and how often', () => {
  it('the caps refuse a start: the product\'s spend over all of its runs (read from the ledger), and a live run', async () => {
    const f = await fixture();
    const t = setup();
    const first = await t.start(f);
    expect(await refusal(t.service.start({ vendorId: f.vendorId, productId: f.productId, userId: f.userId }))).toMatchObject({ status: 409, code: 'PHOTO_MODEL_RUN_EXISTS' });
    // The first run fails (its runner ends it: no call can be in flight), having booked 5.35 USD: one cent over the threshold of 5.34.
    t.ai.script = [new AiError('AI_REFUSAL')];
    expect(await t.tick()).toEqual(['failed']);
    await ledger(first, 5_350_000);
    expect(await refusal(t.service.start({ vendorId: f.vendorId, productId: f.productId, userId: f.userId }))).toMatchObject({ status: 409, code: 'PHOTO_MODEL_PRODUCT_LIMIT' });
    expect((await t.service.view(f.vendorId, f.productId)).roundsLeft).toBe(0);
    // At exactly 5.34 a run may start.
    await q('DELETE FROM ai_calls WHERE operation_id = $1', [`pm-${first}`]);
    await ledger(first, 5_340_000);
    await t.start(f);
  });

  it('the day\'s caps: the fourth run of a product on one UTC day is refused', async () => {
    const f = await fixture();
    const t = setup();
    for (let i = 0; i < 3; i++) {
      await t.start(f);
      t.ai.script = [new AiError('AI_REFUSAL')];
      expect(await t.tick()).toEqual(['failed']);
    }
    expect(await refusal(t.service.start({ vendorId: f.vendorId, productId: f.productId, userId: f.userId }))).toMatchObject({ status: 409, code: 'PHOTO_MODEL_DAY_LIMIT' });
  });

  it('no next run while a call of the previous run may still be in flight: after a cancel the start waits for the build lease\'s lifetime', async () => {
    const f = await fixture();
    const t = setup();
    const first = await t.start(f);
    await t.service.cancel({ vendorId: f.vendorId, productId: f.productId });
    const refused = await refusal(t.service.start({ vendorId: f.vendorId, productId: f.productId, userId: f.userId }));
    expect(refused).toMatchObject({ status: 409, code: 'PHOTO_MODEL_PREVIOUS_RUN_ENDING' });
    expect(new Date(refused.details!.retryAt as string).getTime()).toBeGreaterThan(Date.now());
    // The refused start left no run behind.
    expect((await one('SELECT count(*)::int AS n FROM photo_model_runs WHERE product_id = $1', [f.productId])).n).toBe(1);
    await q(`UPDATE photo_model_runs SET finished_at = now() - interval '401 seconds' WHERE id = $1`, [first]);
    await t.start(f);
  });

  it('refuses without a complete live set, and for a vendor that is not on the list', async () => {
    const f = await fixture();
    const t = setup();
    await q(`UPDATE capture_evidence SET slots = '["FRONT","BACK","CLOSEUP"]'::jsonb WHERE id = $1`, [f.evidenceId]);
    expect(await refusal(t.service.start({ vendorId: f.vendorId, productId: f.productId, userId: f.userId }))).toMatchObject({ status: 409, code: 'PHOTO_SLOTS_MISSING' });
    await q(`UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', LOCALTIMESTAMP)) WHERE id = $1`, [f.evidenceId]);
    expect(await refusal(t.service.start({ vendorId: f.vendorId, productId: f.productId, userId: f.userId }))).toMatchObject({ status: 409, code: 'PHOTO_SET_REQUIRED' });
    allowed.splice(allowed.indexOf(f.vendorId), 1);
    for (const work of [t.service.start({ vendorId: f.vendorId, productId: f.productId, userId: f.userId }), t.service.view(f.vendorId, f.productId), t.service.cancel({ vendorId: f.vendorId, productId: f.productId })]) {
      expect(await refusal(work)).toMatchObject({ status: 403, code: 'PHOTO_MODEL_NOT_OPEN' });
    }
    expect((await one('SELECT count(*)::int AS n FROM photo_model_runs WHERE product_id = $1', [f.productId])).n).toBe(0);
  });

  it('another vendor is refused everywhere: it sees no run, reads no file, cancels nothing and cannot start on the product', async () => {
    const f = await fixture();
    const other = await vendor();
    const t = setup();
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    // The other vendor is approved and on the list; the product is not theirs.
    expect(await t.service.view(other.vendorId, f.productId)).toMatchObject({ run: null });
    for (const file of [{ render: 'front' as const }, 'glb' as const]) {
      expect((await refusal(t.service.readFile({ vendorId: other.vendorId, productId: f.productId, versionId: version.id, file }))).status).toBe(404);
    }
    expect(await refusal(t.service.cancel({ vendorId: other.vendorId, productId: f.productId }))).toMatchObject({ status: 409, code: 'PHOTO_MODEL_NO_RUN' });
    expect((await refusal(t.service.start({ vendorId: other.vendorId, productId: f.productId, userId: other.userId }))).status).toBe(404);
    expect(t.reads).toEqual([]);
    expect(await run(runId)).toMatchObject({ status: 'READY', vendor_id: f.vendorId });
    // A vendor taken off the list keeps its run, held: the runner does not go on with it.
    expect((await one('SELECT count(*)::int AS n FROM photo_model_runs WHERE vendor_id = $1', [other.vendorId])).n).toBe(0);
  });

  it('a vendor taken off the list mid-run: the run is held, the attempt not counted, nothing is sent', async () => {
    const f = await fixture();
    const t = setup();
    const runId = await t.start(f);
    allowed.splice(allowed.indexOf(f.vendorId), 1);
    expect(await t.tick()).toEqual(['delayed']);
    expect(await run(runId)).toMatchObject({ status: 'PENDING', step: 'PREPARE', failure_code: 'VENDOR_NOT_ALLOWED', attempts: 0 });
    expect(t.ai.calls).toHaveLength(0);
    allowed.push(f.vendorId);
    await comeDue(runId);
    expect(await t.tick()).toEqual(['waiting-worker']);
  });
});

describe('OC-10a part 7: shutdown', () => {
  it('aborts the call in flight: the client books it, the start stays on the row, the run is back in the queue', async () => {
    const f = await fixture();
    const t = setup({ script: [HANG] });
    const runId = await t.start(f);
    const running = t.runner.runOnce();
    await t.ai.hanging;
    expect(await run(runId)).toMatchObject({ status: 'RUNNING', step: 'DRAFT', round_tasks: ['draft'] });
    await t.runner.onModuleDestroy();
    expect((await running).outcomes).toEqual(['delayed']);
    expect(t.ai.calls[0]!.signal!.aborted).toBe(true);
    expect(await run(runId)).toMatchObject({ status: 'PENDING', step: 'DRAFT', failure_code: 'AI_ABORTED', round_tasks: ['draft'], lease_token: null, attempts: 0 });
    // The next process sends the draft once more (its second and last start).
    const next = setup();
    await comeDue(runId);
    expect(await next.tick()).toEqual(['waiting-worker']);
    expect((await run(runId)).round_tasks).toEqual(['draft', 'draft']);
  });
});

// ---------------------------------------------------------------------------------------------------------------- part 9

/** A revise answer: plan, the corrected blueprint, the model's questions. */
const revise = (revised: unknown = EXAMPLE_DRAFT) => ({ plan: [], revised, questions: [] });
const correctionsOf = (runId: string) => q('SELECT round_id, position, layer, text, photo, render, counts, created_by_id FROM photo_model_corrections WHERE run_id = $1 ORDER BY created_at, position', [runId]);
const callText = (t: ReturnType<typeof setup>, index: number): string => (t.ai.calls[index]!.messages[0]!.content.at(-1) as { text: string }).text;
const rect = { x: 0.1, y: 0.2, w: 0.5, h: 0.4 };

describe('OC-10a part 9: rounds after the first on real rows', () => {
  it('a correction round end to end: parsed and stored, REVISE with the base\'s renders, version 2 from version 1 with its round rows, READY; the second round carries the first one\'s sentence', async () => {
    const f = await fixture();
    const without = structuredClone(EXAMPLE_DRAFT) as { boxes: { id: string }[] };
    without.boxes = without.boxes.filter((box) => box.id !== 'plinth');
    const t = setup({ script: [EXAMPLE_DRAFT, revise(without), revise()] });
    const runId = await t.start(f);
    const first = await toReady(t, runId);

    const view = await t.service.queueCorrection({
      vendorId: f.vendorId, productId: f.productId, userId: f.userId,
      body: { layer: 'SURFACE', points: [{ text: ' Minder\u0000 havada duruyor ', photo: { index: 1, rect }, render: { versionId: first.id, view: 'front_left', rect }, counts: { CUSHIONS: 1 } }] },
    });
    expect(view.run).toMatchObject({ status: 'WORKING', step: 'PREPARING' });
    expect(view.limits).toMatchObject({ roundsLeft: 5, canCorrect: false });
    expect(await run(runId)).toMatchObject({ status: 'PENDING', step: 'PREPARE', round_origin: 'CORRECTION', round_layer: 'SURFACE', round_base_version_id: first.id, rounds_used: 1 });
    expect(await correctionsOf(runId)).toEqual([expect.objectContaining({ position: 0, layer: 'SURFACE', text: 'Minder havada duruyor', photo: { index: 1, rect }, counts: { CUSHIONS: 1 }, created_by_id: f.userId })]);

    expect(await t.tick()).toEqual(['waiting-worker']);
    expect((await run(runId)).round_tasks).toEqual(['revise']);
    // The base's six renders were read by the keys of its own row.
    expect(t.reads).toHaveLength(6);
    expect(t.ai.calls[1]).toMatchObject({ maxTokens: 32_000, operationId: `pm-${runId}` });
    expect(callText(t, 1)).toContain('1. Minder havada duruyor [marked: photo 1; model view front left; image "Correction 1"]');
    const [, second] = await versionsOf(runId);
    expect(second).toMatchObject({ n: 2, origin: 'CORRECTION', layer: 'SURFACE', parent_version_id: first.id, status: 'RENDERING' });
    const rows = second!.checks as Row[];
    // The SURFACE round dropped a part: a FAIL to confirm or correct, never put back.
    expect(rows.find((row) => row.code === 'PARTS_REMOVED')).toMatchObject({ level: 'FAIL', detail: { parts: ['plinth'] } });
    expect(rows.find((row) => row.code === 'CHANGED_OUTSIDE_LAYER')).toMatchObject({ level: 'FAIL' });
    expect(rows.find((row) => row.code === 'COUNTS_UNCHECKED')).toMatchObject({ level: 'NOT_CHECKED' });
    expect(hasScoreKey(second)).toBe(false);
    expect(await rendered(second!)).toBe(true);
    expect(await t.tick()).toEqual(['ready']);
    const after = await t.service.view(f.vendorId, f.productId);
    expect(after.run!.versions.map((version) => [version.n, version.parentVersionId])).toEqual([[2, first.id], [1, null]]);
    expect(after.run!.rounds).toEqual([expect.objectContaining({ origin: 'CORRECTION', layer: 'SURFACE', state: 'DONE', versionId: second!.id, versionN: 2, points: [expect.objectContaining({ text: 'Minder havada duruyor' })] })]);
    expect(after.run!.versions[0]!.checks.find((row) => row.code === 'PARTS_REMOVED')).toMatchObject({ level: 'FAIL', action: 'CORRECT' });
    for (const key of keysOf(JSON.parse(JSON.stringify(after)))) for (const word of ['score', 'cost', 'model', 'draft', 'prompt', 'usd', 'report', 'key', 'detail']) expect(key.toLowerCase(), key).not.toContain(word);

    // The second round, from version 2: the first round's sentence and count travel with it.
    await t.service.queueCorrection({ vendorId: f.vendorId, productId: f.productId, userId: f.userId, body: { layer: 'PARTS', points: [{ text: 'Bu bir L olmalı, üçgen değil' }] } });
    expect(await t.tick()).toEqual(['waiting-worker']);
    const text = callText(t, 2);
    expect(text).toContain('<earlier>\n1. Minder havada duruyor\n</earlier>');
    expect(text).toContain('<corrections>\n1. Bu bir L olmalı, üçgen değil\n</corrections>');
    expect(text).toContain('- exactly 1 cushions');
    expect((await versionsOf(runId))[2]).toMatchObject({ n: 3, parent_version_id: second!.id, layer: 'PARTS' });
    expect((await run(runId)).rounds_used).toBe(2);
  }, 120_000);

  it('a round while one runs is 409 PHOTO_MODEL_WORKING; the cap refuses the seventh round; the admin reset opens it again, audited', async () => {
    const f = await fixture();
    const t = setup({ script: [EXAMPLE_DRAFT] });
    const runId = await t.start(f);
    await toReady(t, runId);
    const correct = () => t.service.queueCorrection({ vendorId: f.vendorId, productId: f.productId, userId: f.userId, body: { layer: 'PARTS', points: [{ text: 'Raf daha alçak' }] } });
    await correct();
    expect(await refusal(correct())).toMatchObject({ status: 409, code: 'PHOTO_MODEL_WORKING' });
    expect((await run(runId)).rounds_used).toBe(1);

    // Six rounds used (set directly: five more paid rounds would only repeat the first): the seventh is refused, nothing queued.
    await q(`UPDATE photo_model_runs SET status = 'READY', step = 'READY', round_id = NULL, round_origin = NULL, round_layer = NULL, round_base_version_id = NULL, rounds_used = 6 WHERE id = $1`, [runId]);
    expect(await refusal(correct())).toMatchObject({ status: 409, code: 'PHOTO_MODEL_CAP_REACHED', details: { reason: 'ROUNDS', options: ['ACCEPT_EXISTING', 'ASK_TEAM'] } });
    expect(await run(runId)).toMatchObject({ status: 'READY', rounds_used: 6 });
    const capped = await t.service.view(f.vendorId, f.productId);
    expect(capped.limits).toEqual({ roundsLeft: 0, allowance: 'AVAILABLE', reached: 'ROUNDS', whenReached: ['ACCEPT_EXISTING', 'ASK_TEAM'], canCorrect: false, layers: ['PARTS', 'SURFACE', 'FRAME'] });

    // The spend cap, from the ledger: 5.35 USD booked is past the 5.34 a round may start at.
    await ledger(runId, 5_350_000);
    expect((await t.service.view(f.vendorId, f.productId)).limits).toMatchObject({ allowance: 'USED_UP', reached: 'SPEND' });

    const reset = await t.service.resetCaps({ productId: f.productId, adminId: f.userId });
    expect(reset).toEqual({ productId: f.productId, runs: 1, roundsLeft: 6 });
    expect(await run(runId)).toMatchObject({ rounds_used: 6, rounds_forgiven: 6 });
    expect((await one('SELECT action, target_type, target_id, metadata FROM admin_audit_logs WHERE target_id = $1 AND action = $2', [f.productId, 'photo_model.caps_reset'])))
      .toMatchObject({ target_type: 'Product', metadata: { runs: 1, roundsUsedBefore: 6, spentMicroUsdBefore: '5350000' } });
    expect((await t.service.view(f.vendorId, f.productId)).limits).toMatchObject({ roundsLeft: 6, reached: null, allowance: 'AVAILABLE', canCorrect: true });
    await correct();
    expect((await run(runId)).rounds_used).toBe(7);
  });

  it('a failed ANSWER round returns the run to READY with the round counted and the answers open again; the vendor is told why', async () => {
    const f = await fixture();
    const t = setup({ script: [EXAMPLE_DRAFT, new AiError('AI_REFUSAL')] });
    const runId = await t.start(f);
    await toReady(t, runId);
    const [question] = (await t.service.view(f.vendorId, f.productId)).run!.questions;
    expect(question).toMatchObject({ source: 'MODEL', kind: 'TEXT' });
    // A vendor's text answer may hold numbers such as "9/10": only model-written text is filtered for ratings (review of part 9).
    await t.service.answerQuestions({ vendorId: f.vendorId, productId: f.productId, userId: f.userId, body: { answers: [{ questionId: question!.id, answer: { text: ' Evet,\tsağda ' } }] } });
    expect(await questionsOf(runId)).toEqual([expect.objectContaining({ status: 'ANSWERED' })]);
    expect(await run(runId)).toMatchObject({ status: 'PENDING', round_origin: 'ANSWER', rounds_used: 1 });

    expect(await t.tick()).toEqual(['failed']);
    expect(await run(runId)).toMatchObject({ status: 'READY', step: 'READY', failure_code: 'AI_REFUSAL', round_id: null, rounds_used: 1 });
    expect(await one('SELECT status, answer, answer_round_id FROM photo_model_questions WHERE id = $1', [question!.id])).toEqual({ status: 'OPEN', answer: null, answer_round_id: null });
    const view = await t.service.view(f.vendorId, f.productId);
    expect(view.run).toMatchObject({ status: 'READY', reason: 'COULD_NOT_BUILD', questions: [expect.objectContaining({ id: question!.id })] });
    expect(view.roundsLeft).toBe(5);
    expect((await versionsOf(runId))).toHaveLength(1);
  });

  it('added photos: the PHOTOS_ADDED round is queued in the append\'s transaction on the newest version; refused while a round is queued, and the photos go back with it', async () => {
    const f = await fixture();
    const t = setup({ script: [EXAMPLE_DRAFT, revise()] });
    const runId = await t.start(f);
    const first = await toReady(t, runId);
    const guard = guardOf();
    const frame = JSON.stringify([{ width: 64, height: 64, bytes: extra.length, sha256: sha(extra) }]);
    // As the photo-set service does it: the question, then (in the last transaction) the frames and the round together.
    const appendFrame = async (between?: () => Promise<unknown>) => {
      await prisma.$transaction((tx: Prisma.TransactionClient) => guard.mayAppend(tx, { productId: f.productId, evidenceId: f.evidenceId, frameCount: 3, added: 1 }));
      await between?.();
      await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        await tx.$executeRawUnsafe(`UPDATE capture_evidence SET frames = frames || $1::jsonb, slots = slots || '["CLOSEUP"]'::jsonb, frame_count = frame_count + 1 WHERE id = $2`, frame, f.evidenceId);
        await guard.onAppended(tx, { productId: f.productId, evidenceId: f.evidenceId, frameCount: 4, added: 1, addedById: f.userId });
      });
    };

    // A correction queued between the question and the append: the round is refused and the frame is rolled back with it.
    const correction = () => t.service.queueCorrection({ vendorId: f.vendorId, productId: f.productId, userId: f.userId, body: { layer: 'PARTS', points: [{ text: 'x' }] } });
    expect(await refusal(appendFrame(correction))).toMatchObject({ status: 409, code: 'PHOTO_MODEL_WORKING' });
    expect((await one('SELECT frame_count, jsonb_array_length(frames) AS frames FROM capture_evidence WHERE id = $1', [f.evidenceId]))).toEqual({ frame_count: 3, frames: 3 });
    // And asked while that round is queued, the question itself says no.
    expect(await refusal(appendFrame())).toMatchObject({ status: 409, code: 'PHOTO_MODEL_WORKING' });
    await q(`UPDATE photo_model_runs SET status = 'READY', step = 'READY', round_id = NULL, round_origin = NULL, round_layer = NULL, round_base_version_id = NULL WHERE id = $1`, [runId]);

    const usedBefore = (await run(runId)).rounds_used as number;
    await appendFrame();
    expect((await one('SELECT frame_count FROM capture_evidence WHERE id = $1', [f.evidenceId])).frame_count).toBe(4);
    // Review of part 9 (minor 10): the added photos are a round, counted.
    expect((await run(runId)).rounds_used).toBe(usedBefore + 1);
    expect(await run(runId)).toMatchObject({ status: 'PENDING', step: 'PREPARE', round_origin: 'PHOTOS_ADDED', round_base_version_id: first.id });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(callText(t, 1)).toContain('Photos added since the current model was made: Photo 3.');
    expect((await versionsOf(runId))[1]).toMatchObject({ origin: 'PHOTOS_ADDED', parent_version_id: first.id, frame_shas: [...photos, extra].map(sha) });
  });

  it('review of part 9, B1: an author who is not the uploader withdraws between queue and call: their words are not sent again; a withdrawn own author ends the round unsent and it is given back', async () => {
    const f = await fixture();
    const designer = randomUUID();
    ids.users.push(designer);
    await q(`INSERT INTO users(id, email, password_hash, role, name, updated_at) VALUES ($1, $2, 'x', 'VENDOR_USER', 'OC-10a 9', now())`, [designer, `oc10a9-${designer}@test.local`]);
    await q(`INSERT INTO user_consents(id, user_id, type, text_version, text_sha256, locale, client) VALUES ($1, $2, 'OBJECT_CAPTURE', 2, $3, 'tr', 'check')`, [randomUUID(), designer, GRANT_SHA]);
    const t = setup({ script: [EXAMPLE_DRAFT, revise(), revise()] });
    const runId = await t.start(f);
    await toReady(t, runId);
    const correct = (userId: string, text: string) => t.service.queueCorrection({ vendorId: f.vendorId, productId: f.productId, userId, body: { layer: 'SURFACE', points: [{ text, counts: { DOORS: 3 } }] } });

    // Round 1 by the designer makes version 2.
    await correct(designer, 'Kapaklar kırmızı');
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(await rendered((await versionsOf(runId))[1]!)).toBe(true);
    expect(await t.tick()).toEqual(['ready']);

    // Round 2 by the uploader; the designer withdraws before it runs: the designer's sentence and count stay out.
    await correct(f.userId, 'Raf daha alçak');
    await q(`UPDATE user_consents SET withdrawn_at = now() WHERE user_id = $1 AND type = 'OBJECT_CAPTURE'`, [designer]);
    expect(await t.tick()).toEqual(['waiting-worker']);
    const text = callText(t, 2);
    expect(text).toContain('Raf daha alçak');
    expect(text).not.toContain('Kapaklar kırmızı');
    expect(await rendered((await versionsOf(runId))[2]!)).toBe(true);
    expect(await t.tick()).toEqual(['ready']);

    // Round 3 by the designer, who withdraws after queueing it: the round ends as CONSENT_WITHDRAWN, nothing is sent,
    // and (no paid call was started: minor 5) it is given back.
    // The designer grants the consent again (a new row, as a grant writes one), queues a round, and withdraws once more.
    await q(`INSERT INTO user_consents(id, user_id, type, text_version, text_sha256, locale, client) VALUES ($1, $2, 'OBJECT_CAPTURE', 2, $3, 'tr', 'check')`, [randomUUID(), designer, GRANT_SHA]);
    await correct(designer, 'Kapaklar yine kırmızı');
    const queued = await run(runId);
    await q(`UPDATE user_consents SET withdrawn_at = now() WHERE user_id = $1 AND type = 'OBJECT_CAPTURE'`, [designer]);
    expect(await t.tick()).toEqual(['failed']);
    expect(t.ai.calls).toHaveLength(3);
    expect(await run(runId)).toMatchObject({ status: 'READY', failure_code: 'CONSENT_WITHDRAWN', round_id: null, rounds_used: (queued.rounds_used as number) - 1 });
    expect((await t.service.view(f.vendorId, f.productId)).run).toMatchObject({ reason: 'CONSENT_WITHDRAWN' });
  });

  it('the size answer changes the product\'s own size in the transaction that answers the question; the run goes on at DRAFT', async () => {
    const f = await fixture();
    const t = setup();
    // The route answers only once the size check is calibrated (review of part 9, minor 1); switched on for this case.
    t.service.sizeQuestionCalibrated = () => true;
    const runId = await t.start(f);
    // The run is made to wait as the runner makes it when the size thresholds are calibrated (`waitForVendor`, part 7).
    const claimed = await runs.claim();
    expect(claimed?.id).toBe(runId);
    await q(`UPDATE photo_model_runs SET step = 'SCAN_MEASURE' WHERE id = $1`, [runId]);
    expect(await runs.waitForVendor({ ...claimed!, step: 'SCAN_MEASURE' }, { scanLongMm: 1800, scanShortMm: 700, scanHeightMm: 2050, declaredLongMm: 1500, declaredShortMm: 600, declaredHeightMm: 2100 })).toBe(true);
    expect((await t.service.view(f.vendorId, f.productId)).run).toMatchObject({ status: 'WAITING_ANSWER', questions: [expect.objectContaining({ code: 'SIZE_MISMATCH', params: expect.objectContaining({ scanLongMm: 1800 }) })] });
    await t.service.answerSize({ vendorId: f.vendorId, productId: f.productId, userId: f.userId, body: { choice: 'USE_SCAN' } });
    expect(await one('SELECT width, depth, height FROM products WHERE id = $1', [f.productId])).toEqual({ width: 1.8, depth: 0.7, height: 2.05 });
    expect(await run(runId)).toMatchObject({ status: 'PENDING', step: 'DRAFT' });
    expect(await refusal(t.service.answerSize({ vendorId: f.vendorId, productId: f.productId, userId: f.userId, body: { choice: 'KEEP_ENTERED' } }))).toMatchObject({ status: 409, code: 'PHOTO_MODEL_NOT_WAITING' });
  });
});

// ------------------------------------------------------------------------------------------------- part 10: accept

/** A binary glTF header and some bytes: what the accept copies (sniffed as GLB like an upload). */
const ACCEPTED_GLB = Buffer.concat([Buffer.from('glTF', 'latin1'), Buffer.alloc(60, 3)]);
const ADMIN_ID = randomUUID();
const asAdmin = { id: ADMIN_ID, role: 'ADMIN', adminRole: 'VENDOR_OPS' } as unknown as AuthUser;

/** The accept service and the admin's real approve and reject handlers, around this check's stores; the copy goes to memory. */
function acceptSetup(t: ReturnType<typeof setup>) {
  const raw = new Map<string, Buffer>();
  const deleted: string[] = [];
  Object.assign(t.storage.service, {
    getPhotoModelObject: async (key: string) => (key.endsWith('.glb') ? { data: ACCEPTED_GLB, contentType: 'model/gltf-binary' } : { data: renderPng, contentType: 'image/png' }),
    newKey: (prefix: string, ext: string) => `${prefix}/${Date.now().toString(36)}-${randomUUID().replace(/-/g, '').slice(0, 12)}.${ext}`,
    put: async (key: string, body: Buffer) => { raw.set(key, body); return 'url'; },
    delete: async (key: string) => { deleted.push(key); raw.delete(key); },
    deleteStrict: async (key: string) => { deleted.push(key); raw.delete(key); },
    // The processed files of a model (what process-asset would have written under products/<id>/assets/).
    listKeys: async (prefix: string) => [...raw.keys()].filter((key) => key.startsWith(prefix)),
    presignReviewGet: async () => 'signed', presignGet: async () => 'signed',
  });
  const queued: Row[] = [];
  const queue = { refuse: false, add: async (_name: string, job: Row) => { if (queue.refuse) throw new Error('queue down'); queued.push(job); } };
  const acceptStore = new PhotoModelAcceptStore(prisma);
  const accepts = new PhotoModelAcceptService(prisma, t.service, runs, rounds, sets, evidence, t.storage.service, queue as never, acceptStore);
  const review = new PhotoModelAdminReview(runs, rounds, t.storage.service, acceptStore, DEFAULT_CONSENT_POLICY);
  const admin = new AdminAssetsController(prisma, audit, t.storage.service, evidence, undefined, review);
  const sweep = new PhotoModelAcceptSweep(prisma, acceptStore, runs, t.storage.service, config, DEFAULT_CONSENT_POLICY, queue as never, audit);
  // The vendor's view with the accepts (minor 2): the service of `setup` was made without them.
  const service = new PhotoModelService(config, prisma, runs, rounds, sets, evidence, t.storage.service, t.pause, DEFAULT_CONSENT_POLICY, texts, audit, acceptStore);
  return { accepts, review, admin, raw, deleted, queued, queue, acceptStore, sweep, service };
}
/** What process-asset does for an accepted model that passes: the file is the product's size, it waits for review. */
const processed = (assetId: string) => q(`UPDATE assets_3d SET status = 'ADMIN_REVIEW', bounds_width = $2, bounds_depth = $3, bounds_height = $4, glb_object_key = 'full/x', updated_at = now() WHERE id = $1`,
  [assetId, EXAMPLE_SIZE.width, EXAMPLE_SIZE.depth, EXAMPLE_SIZE.height]);
/**
 * The confirmations and ticks the version's STORED check table asks for (read with the route's own rule, not assumed):
 * "the product is like this" for every FAIL code, a tick for every unchecked layer.
 */
const ticks = (version: Row) => {
  const need = acceptRequirements(version.checks, version.id, []);
  return {
    confirmations: Object.fromEntries(need.fails.map((code) => [code, 'PRODUCT_IS_LIKE_THIS'])),
    comparedLayers: Object.fromEntries(need.uncheckedLayers.map((layer) => [layer, true])),
  };
};

describe('OC-10a part 10: accept, and the admin\'s decisions, on real rows', () => {
  it('accept: one PENDING asset of tier TIER3_PHOTO_MODEL from a copy, the version\'s four accept fields, the run ACCEPTED, process-asset queued; a second accept is refused while the asset is on its way and in review', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);

    // What the stored table asks for: at least the detail layer, which nothing checks in this slice (D5).
    const need = acceptRequirements(version.checks, version.id, []);
    expect(need.uncheckedLayers).toContain('detail');
    expect(await refusal(a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: {} })))
      .toMatchObject({ status: 409, code: 'PHOTO_MODEL_ACCEPT_INCOMPLETE', details: { unconfirmed: need.fails, unticked: need.uncheckedLayers } });
    expect(a.raw.size).toBe(0);

    const view = await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    expect(view.run).toMatchObject({ status: 'ACCEPTED' });
    const [asset] = await q('SELECT * FROM assets_3d WHERE product_id = $1', [f.productId]);
    expect(asset).toMatchObject({ tier: 'TIER3_PHOTO_MODEL', source_format: 'GLB', status: 'PENDING', file_size: ACCEPTED_GLB.length, version: 1, is_current: false, repair_source_asset_id: null });
    expect(asset!.raw_object_key).toMatch(new RegExp(`^products/${f.productId}/raw/[0-9a-z]+-[0-9a-f]{12}\\.glb$`));
    expect(a.raw.get(asset!.raw_object_key)).toEqual(ACCEPTED_GLB);
    const accepted = (await versionsOf(runId))[0]!;
    expect(accepted).toMatchObject({ asset_id: asset!.id, accepted_by_id: f.userId, status: 'READY' });
    expect(accepted.accepted_at).not.toBeNull();
    expect(accepted.acceptance).toMatchObject({ schemaVersion: 1, acceptedById: f.userId, comparedLayers: need.uncheckedLayers });
    expect((accepted.acceptance.fails as Row[]).map((entry) => [entry.code, entry.by])).toEqual(need.fails.map((code) => [code, 'CONFIRMED']));
    expect(hasScoreKey(accepted.acceptance)).toBe(false);
    expect(await run(runId)).toMatchObject({ status: 'ACCEPTED', step: 'READY' });
    expect(a.queued).toEqual([{ type: 'process-asset', assetId: asset!.id, productId: f.productId, rawObjectKey: asset!.raw_object_key, sourceFormat: 'GLB', declared: EXAMPLE_SIZE }]);
    expect(await runs.runOfAcceptedAsset(asset!.id)).toMatchObject({ run: { id: runId }, versionId: version.id });

    // While process-asset works (PENDING) and while the asset waits for an admin: no second accept, no cancel, no round.
    for (const status of ['PENDING', 'VALIDATING', 'ADMIN_REVIEW']) {
      await q('UPDATE assets_3d SET status = $2 WHERE id = $1', [asset!.id, status]);
      expect(await refusal(a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) })), status)
        .toMatchObject({ status: 409, code: 'PHOTO_MODEL_IN_REVIEW' });
      expect(await refusal(t.service.cancel({ vendorId: f.vendorId, productId: f.productId })), status).toMatchObject({ status: 409, code: 'PHOTO_MODEL_IN_REVIEW' });
    }
    expect((await q('SELECT id FROM assets_3d WHERE product_id = $1', [f.productId]))).toHaveLength(1);
    // The vendor's projection says so before any form is sent (`run.inReview`, asked for after part 10).
    expect((await t.service.view(f.vendorId, f.productId)).run).toMatchObject({ status: 'ACCEPTED', inReview: true });
    // Under the locks too: the store's own gate says IN_REVIEW.
    const locked = await prisma.$transaction((tx: Prisma.TransactionClient) => runs.lockForAccept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id }, tx));
    expect(locked.kind).toBe('IN_REVIEW');
    // Another vendor reaches nothing.
    const other = await vendor();
    expect(await refusal(a.accepts.accept({ vendorId: other.vendorId, productId: f.productId, versionId: version.id, userId: other.userId, body: ticks(version) }))).toMatchObject({ status: 409, code: 'PHOTO_MODEL_NO_RUN' });
  });

  it('the admin rejects: the run is READY again, a new round is taken, and a version is accepted again (its accept fields cleared and written anew)', async () => {
    const f = await fixture();
    const t = setup({ script: [EXAMPLE_DRAFT, revise()] });
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const first = await toReady(t, runId);
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: first.id, userId: f.userId, body: ticks(first) });
    const [asset] = await q('SELECT id FROM assets_3d WHERE product_id = $1', [f.productId]);
    await processed(asset!.id);

    // The detail of the asset under review: where it came from, with the date its renders go.
    const detail = await a.admin.detail(asset!.id, asAdmin);
    expect(detail.photoModel).toMatchObject({ run: { id: runId, status: 'ACCEPTED', filesPurged: false }, acceptedVersion: { id: first.id, acceptedById: f.userId }, canViewFiles: true, aiNote: { state: 'NONE' } });
    expect(Date.parse(detail.photoModel!.run.filesDeleteAt!)).toBeGreaterThan(Date.now() + 25 * 86_400_000);
    expect(detail.photoModel!.acceptedVersion.checks.length).toBeGreaterThan(0);
    expect((await a.review.readFile(asset!.id, { render: 'front' })).contentType).toBe('image/png');

    await a.admin.reject(asset!.id, { reason: 'Ayaklar yanlış' }, asAdmin);
    expect(await one('SELECT status FROM assets_3d WHERE id = $1', [asset!.id])).toEqual({ status: 'REJECTED' });
    expect(await run(runId)).toMatchObject({ status: 'READY', step: 'READY' });
    // The rejected asset still shows where it came from (its version keeps the accept fields until accepted again).
    expect(await runs.runOfAcceptedAsset(asset!.id)).toMatchObject({ versionId: first.id });

    // A correction round is taken and runs to a version 2.
    await t.service.queueCorrection({ vendorId: f.vendorId, productId: f.productId, userId: f.userId, body: { layer: 'PARTS', points: [{ text: 'Ayaklar daha ince' }] } });
    expect(await run(runId)).toMatchObject({ status: 'PENDING', round_origin: 'CORRECTION' });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(await rendered((await versionsOf(runId))[1]!)).toBe(true);
    expect(await t.tick()).toEqual(['ready']);

    // The vendor goes back to version 1 and accepts it again: the fields are cleared and written in one transaction.
    const before = (await versionsOf(runId))[0]!;
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: first.id, userId: f.userId, body: ticks(first) });
    const assets = await q('SELECT id, status, version FROM assets_3d WHERE product_id = $1 ORDER BY version', [f.productId]);
    expect(assets.map((row) => [row.version, row.status])).toEqual([[1, 'REJECTED'], [2, 'PENDING']]);
    const after = (await versionsOf(runId))[0]!;
    expect(after.asset_id).toBe(assets[1]!.id);
    expect(after.accepted_at.getTime()).toBeGreaterThanOrEqual(before.accepted_at.getTime());
    // Review of part 10 (minor 1): the earlier asset keeps its own accept record and still reaches its run and version,
    // but the version names the new asset now: `linked` is false (it can be neither approved nor retried).
    expect(await runs.runOfAcceptedAsset(assets[0]!.id)).toMatchObject({ versionId: first.id, linked: false });
    expect(await runs.runOfAcceptedAsset(assets[1]!.id)).toMatchObject({ versionId: first.id, linked: true });
    expect(await run(runId)).toMatchObject({ status: 'ACCEPTED' });
  });

  it('the admin approves: the asset is current, exactly the set the model was built from expires and the run ends (MODEL_APPROVED) in that transaction, rounds, accepts and a cancel are refused, the purge deletes its files', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    const [asset] = await q('SELECT id FROM assets_3d WHERE product_id = $1', [f.productId]);
    await processed(asset!.id);
    expect(await prisma.$transaction((tx: Prisma.TransactionClient) => runs.photoSetOfAcceptedAsset(asset!.id, tx))).toBe(f.evidenceId);

    await a.admin.approve(asset!.id, asAdmin);
    expect(await one('SELECT status, is_current FROM assets_3d WHERE id = $1', [asset!.id])).toEqual({ status: 'VALIDATED', is_current: true });
    expect((await one('SELECT expires_at <= now() AS expired FROM capture_evidence WHERE id = $1', [f.evidenceId])).expired).toBe(true);
    // Review of 82ad7418 (P2): the run ends IN the approve transaction (review minor 3: MODEL_APPROVED, the vendor's word
    // too, not "the photos are gone"); there is no moment in which it reads ACCEPTED and idle to its vendor.
    expect(await run(runId)).toMatchObject({ status: 'EXPIRED', failure_code: 'MODEL_APPROVED', lease_token: null, round_id: null });
    expect((await run(runId)).finished_at).not.toBeNull();
    expect((await a.service.view(f.vendorId, f.productId)).run).toMatchObject({ status: 'EXPIRED', reason: 'MODEL_APPROVED', canCancel: false, inReview: false });
    expect((await a.service.view(f.vendorId, f.productId)).limits.canCorrect).toBe(false);
    // So a cancel cannot end it as CANCELLED_BY_VENDOR, and no round or accept is taken.
    expect(await refusal(a.service.cancel({ vendorId: f.vendorId, productId: f.productId }))).toMatchObject({ status: 409, code: 'PHOTO_MODEL_NO_RUN' });
    expect(await run(runId)).toMatchObject({ status: 'EXPIRED', failure_code: 'MODEL_APPROVED' });
    expect(await refusal(t.service.queueCorrection({ vendorId: f.vendorId, productId: f.productId, userId: f.userId, body: { layer: 'PARTS', points: [{ text: 'x' }] } })))
      .toMatchObject({ status: 409, code: 'PHOTO_MODEL_NO_RUN' });
    expect(await refusal(a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) })))
      .toMatchObject({ status: 409, code: 'PHOTO_MODEL_NO_RUN' });
    // Review of 82ad7418 (m1): the approval's audit entry names the set it expired, the accept that made the model and its run.
    const accept = await acceptRow(asset!.id);
    expect((await one(`SELECT metadata FROM admin_audit_logs WHERE action = 'asset.approve' AND target_id = $1`, [asset!.id])).metadata)
      .toMatchObject({ photoSetId: f.evidenceId, acceptId: accept.id, runId, runEnded: true });

    // The purge deletes its files after the grace; the admin detail says they are going and then gone.
    await t.sweep.runOnce();
    expect(await run(runId)).toMatchObject({ status: 'EXPIRED', failure_code: 'MODEL_APPROVED' });
    expect(Date.parse((await a.admin.detail(asset!.id, asAdmin)).photoModel!.run.filesDeleteAt!)).toBeLessThanOrEqual(Date.now());
    await q(`UPDATE photo_model_runs SET finished_at = now() - interval '2 hours' WHERE id = $1`, [runId]);
    await t.sweep.runOnce();
    expect((await run(runId)).purged_at).not.toBeNull();
    const gone = (await a.admin.detail(asset!.id, asAdmin)).photoModel!;
    expect(gone).toMatchObject({ run: { filesPurged: true }, acceptedVersion: { renders: [], glbPath: null } });
    await expect(a.review.readFile(asset!.id, 'glb')).rejects.toMatchObject({ status: 404 });
  });

  it('after part 10, the vendor\'s photo proxy reads one photo of the product\'s live set through the real readers; nothing once the set ends', async () => {
    const f = await fixture();
    const set = await sets.liveSetOfProduct(f.productId);
    expect(set?.id).toBe(f.evidenceId);
    expect((await evidence.readFrame(set!.id, 1)).data).toEqual(photos[1]);
    await expect(evidence.readFrame(set!.id, 3)).rejects.toMatchObject({ status: 404 });
    await q('UPDATE capture_evidence SET expires_at = LEAST(expires_at, now()) WHERE id = $1', [f.evidenceId]);
    expect(await sets.liveSetOfProduct(f.productId)).toBeNull();
    await expect(evidence.readFrame(f.evidenceId, 1)).rejects.toMatchObject({ status: 404 });
  });

  it('the write-once accept trigger: an accepted version\'s fields change only by being cleared all together', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    await expect(q(`UPDATE photo_model_versions SET acceptance = '{"schemaVersion":1,"fails":[]}'::jsonb WHERE id = $1`, [version.id])).rejects.toMatchObject({ constraint: 'photo_model_versions_accept_once' });
    await expect(q('UPDATE photo_model_versions SET accepted_at = now() WHERE id = $1', [version.id])).rejects.toMatchObject({ constraint: 'photo_model_versions_accept_once' });
    await expect(q('UPDATE photo_model_versions SET accepted_at = NULL, acceptance = NULL WHERE id = $1', [version.id])).rejects.toMatchObject({ constraint: 'photo_model_versions_accept_once' });
    await q('UPDATE photo_model_versions SET asset_id = NULL, accepted_at = NULL, accepted_by_id = NULL, acceptance = NULL WHERE id = $1', [version.id]);
    expect((await versionsOf(runId))[0]).toMatchObject({ asset_id: null, accepted_at: null, acceptance: null });
  });
});

// ------------------------------------------------------------------------------------------- part 10 review (M1 to M4)

const acceptRow = (assetId: string) => one('SELECT * FROM photo_model_accepts WHERE asset_id = $1', [assetId]);
/**
 * The asset's last change, moved back past the delete grace; and its accept row's, past the sweep's claim time (review of
 * 82ad7418, m7: a row changed or claimed within `deleteClaimSeconds` is not offered).
 */
const pastGrace = async (assetId: string) => {
  await q(`UPDATE assets_3d SET updated_at = now() - interval '2 hours' WHERE id = $1`, [assetId]);
  await q(`UPDATE photo_model_accepts SET updated_at = now() - interval '2 hours' WHERE asset_id = $1`, [assetId]);
};
/** An accept row's last change (or claim), moved back past the claim time and the grace. */
const rowPastGrace = (acceptId: string) => q(`UPDATE photo_model_accepts SET updated_at = now() - interval '2 hours' WHERE id = $1`, [acceptId]);
/** The admin's retry, with the hooks it has in the application (settings, ledger and config are not read by a retry). */
const costsWith = (review: PhotoModelAdminReview, queue: unknown) => new AdminCostsController(prisma, {} as never, audit, queue as never, {} as never, config, review);

describe('OC-10a part 10 review: accept rows, the accept sweep, the admin\'s gates, on real rows', () => {
  it('M2: the accept row (COPYING -> ENQUEUE_PENDING -> ENQUEUED); a job left unconfirmed is sent again by the sweep; after its re-sends the asset is FAILED and the vendor accepts again', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    const [asset] = await q('SELECT id, raw_object_key FROM assets_3d WHERE product_id = $1', [f.productId]);
    expect(await acceptRow(asset!.id)).toMatchObject({ state: 'ENQUEUED', raw_key: asset!.raw_object_key, run_id: runId, version_id: version.id, accepted_by_id: f.userId, files_deleted_at: null });
    expect((await acceptRow(asset!.id)).acceptance).toMatchObject({ assetId: asset!.id, replacesAssetId: null, schemaVersion: 1 });

    // A crash between the commit and the enqueue: the row says ENQUEUE_PENDING, the asset is PENDING, no job.
    await q(`UPDATE photo_model_accepts SET state = 'ENQUEUE_PENDING', enqueue_after = now() - interval '1 second' WHERE asset_id = $1`, [asset!.id]);
    a.queued.length = 0;
    expect(await a.sweep.runOnce()).toMatchObject({ resent: 1 });
    expect(a.queued).toEqual([expect.objectContaining({ type: 'process-asset', assetId: asset!.id, rawObjectKey: asset!.raw_object_key })]);
    expect(await acceptRow(asset!.id)).toMatchObject({ state: 'ENQUEUED' });

    // The queue stays down: the re-sends are counted, and after the last the asset is FAILED (the second bound).
    await q(`UPDATE photo_model_accepts SET state = 'ENQUEUE_PENDING', enqueue_after = now() - interval '1 second', enqueue_tries = 2 WHERE asset_id = $1`, [asset!.id]);
    a.queue.refuse = true;
    await a.sweep.runOnce();
    expect(await acceptRow(asset!.id)).toMatchObject({ enqueue_tries: 3 });
    await a.sweep.runOnce();
    expect(await one('SELECT status, rejection_reason FROM assets_3d WHERE id = $1', [asset!.id])).toEqual({ status: 'FAILED', rejection_reason: ENQUEUE_ABANDONED_REASON });
    expect(await acceptRow(asset!.id)).toMatchObject({ state: 'ABANDONED' });
    // Nothing of the run is on its way: the vendor accepts again.
    a.queue.refuse = false;
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    expect((await q('SELECT status FROM assets_3d WHERE product_id = $1 ORDER BY version', [f.productId])).map((row) => row.status)).toEqual(['FAILED', 'PENDING']);
  });

  it('M1 + minor 1: after a re-accept the earlier asset keeps its own record; it can be neither approved nor retried; approving the newer expires only its own set', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    const [first] = await q('SELECT id FROM assets_3d WHERE product_id = $1', [f.productId]);
    await q(`UPDATE assets_3d SET status = 'FAILED', updated_at = now() WHERE id = $1`, [first!.id]);
    // While a version names it and its run may take it, an admin may retry it (checked under the run lock).
    await prisma.$transaction((tx: Prisma.TransactionClient) => a.review.assertRetryable(tx, { id: first!.id, tier: 'TIER3_PHOTO_MODEL', productId: f.productId }));
    // The vendor accepts the version again: the version names the new asset; the earlier one is unlinked.
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    const [, second] = await q('SELECT id FROM assets_3d WHERE product_id = $1 ORDER BY version', [f.productId]);
    expect((await acceptRow(second!.id)).acceptance).toMatchObject({ replacesAssetId: first!.id });
    // Minor 1: the earlier asset's block still shows where it came from and ITS acceptance.
    const block = (await a.admin.detail(first!.id, asAdmin)).photoModel;
    expect(block).toMatchObject({ acceptedVersion: { id: version.id, linked: false, acceptance: expect.objectContaining({ assetId: first!.id }) } });

    // M1 (a): no retry of the unlinked asset (409, "accept again").
    const costs = costsWith(a.review, a.queue);
    expect(await refusal(costs.retry(first!.id, asAdmin))).toMatchObject({ status: 409, code: 'ASSET_NOT_RETRYABLE' });
    // M1 (c): no approval of an unlinked asset, whatever its status; the product's live set is untouched.
    await q(`UPDATE assets_3d SET status = 'ADMIN_REVIEW', bounds_width = $2, bounds_depth = $3, bounds_height = $4 WHERE id = $1`, [first!.id, EXAMPLE_SIZE.width, EXAMPLE_SIZE.depth, EXAMPLE_SIZE.height]);
    await processed(second!.id);
    expect(await refusal(a.admin.approve(first!.id, asAdmin))).toMatchObject({ status: 409, code: 'PHOTO_MODEL_NOT_LINKED' });
    expect((await one('SELECT expires_at > now() AS live FROM capture_evidence WHERE id = $1', [f.evidenceId])).live).toBe(true);
    // The newer, linked model is approved and expires exactly its own set.
    await q(`UPDATE assets_3d SET status = 'FAILED' WHERE id = $1`, [first!.id]);
    await a.admin.approve(second!.id, asAdmin);
    expect((await one('SELECT expires_at <= now() AS expired FROM capture_evidence WHERE id = $1', [f.evidenceId])).expired).toBe(true);
  });

  it('M3: a withdrawn consent stops the approval (409 PHOTO_MODEL_CONSENT_GONE) and the sweep turns the model down with the system reason; minor 2: the vendor reads it', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    const [asset] = await q('SELECT id FROM assets_3d WHERE product_id = $1', [f.productId]);
    await processed(asset!.id);
    // The uploader withdraws OBJECT_CAPTURE (the consent row, and the person's sets expire with it).
    await q(`UPDATE user_consents SET withdrawn_at = now() WHERE user_id = $1 AND type = 'OBJECT_CAPTURE'`, [f.userId]);
    expect(await refusal(a.admin.approve(asset!.id, asAdmin))).toMatchObject({ status: 409, code: 'PHOTO_MODEL_CONSENT_GONE' });
    expect(await one('SELECT status, is_current FROM assets_3d WHERE id = $1', [asset!.id])).toEqual({ status: 'ADMIN_REVIEW', is_current: false });
    expect(await a.sweep.runOnce()).toMatchObject({ rejected: 1 });
    expect(await one('SELECT status, rejection_reason FROM assets_3d WHERE id = $1', [asset!.id])).toEqual({ status: 'REJECTED', rejection_reason: CONSENT_GONE_REJECTION });
    // Review of 82ad7418 (m1): no person's review is claimed; the system's decision is in the audit log with its reason code.
    expect(await one('SELECT reviewed_at, reviewed_by_id FROM assets_3d WHERE id = $1', [asset!.id])).toEqual({ reviewed_at: null, reviewed_by_id: null });
    expect(await q(`SELECT actor_id, action, note, metadata FROM admin_audit_logs WHERE target_type = 'asset' AND target_id = $1`, [asset!.id])).toEqual([{
      actor_id: SYSTEM_AUDIT_ACTOR, action: 'asset.reject_auto', note: CONSENT_GONE_REJECTION,
      metadata: { productId: f.productId, reasonCode: 'PHOTO_MODEL_CONSENT_GONE', runId, by: 'system' },
    }]);
    // And it is not counted among the vendor's rejected models (the product detail's summary, the vendor insights).
    expect(await prisma.asset3D.count({ where: { id: asset!.id, status: 'REJECTED', ...NOT_A_SYSTEM_REJECTION } })).toBe(0);
    expect(await run(runId)).toMatchObject({ status: 'READY' });
    // Rule 23 (a): the vendor reads this cause, not the neutral MODEL_TURNED_DOWN.
    expect((await a.service.view(f.vendorId, f.productId)).run).toMatchObject({ status: 'READY', reason: 'MODEL_TURNED_DOWN_CONSENT_GONE', inReview: false, canCancel: true });

    // A withdrawn SET (consent kept) is the same.
    const g = await fixture();
    const u = setup();
    const b = acceptSetup(u);
    const runG = await u.start(g);
    const versionG = await toReady(u, runG);
    await b.accepts.accept({ vendorId: g.vendorId, productId: g.productId, versionId: versionG.id, userId: g.userId, body: ticks(versionG) });
    const [assetG] = await q('SELECT id FROM assets_3d WHERE product_id = $1', [g.productId]);
    await processed(assetG!.id);
    await evidence.withdrawByVendor(g.vendorId, g.evidenceId);
    expect(await refusal(b.admin.approve(assetG!.id, asAdmin))).toMatchObject({ status: 409, code: 'PHOTO_MODEL_CONSENT_GONE' });
    await b.sweep.runOnce();
    expect((await one('SELECT status FROM assets_3d WHERE id = $1', [assetG!.id])).status).toBe('REJECTED');
    expect((await b.service.view(g.vendorId, g.productId)).run).toMatchObject({ reason: 'MODEL_TURNED_DOWN_CONSENT_GONE' });
  });

  it('rule 23 (a): a turned-down model tells its cause from the asset row: the team, the automatic file checks, the photos or a consent gone; else the neutral reason', async () => {
    const turnedDown = async (turnDown: (assetId: string, ctx: { a: ReturnType<typeof acceptSetup>; f: Awaited<ReturnType<typeof fixture>> }) => Promise<unknown>) => {
      const f = await fixture();
      const t = setup();
      const a = acceptSetup(t);
      const runId = await t.start(f);
      const version = await toReady(t, runId);
      await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
      const [asset] = await q('SELECT id FROM assets_3d WHERE product_id = $1', [f.productId]);
      await turnDown(asset!.id, { a, f });
      expect((await one('SELECT status FROM assets_3d WHERE id = $1', [asset!.id])).status).toBe('REJECTED');
      const view = (await a.service.view(f.vendorId, f.productId)).run!;
      expect(view).toMatchObject({ status: 'READY', inReview: false, canCancel: true });
      // Neither the admin's note nor the worker's issue codes reach the vendor's view.
      expect(JSON.stringify(view)).not.toMatch(/Ayaklar|TOO_MANY_TRIANGLES|GLB_INVALID|rejection/i);
      return view.reason;
    };

    // The team: the admin's reject (reviewed_at, reviewed_by_id, an audit entry).
    expect(await turnedDown(async (id, { a }) => {
      await processed(id);
      await a.admin.reject(id, { reason: 'Ayaklar yanlış' }, asAdmin);
      expect(await one('SELECT reviewed_at IS NOT NULL AS reviewed, reviewed_by_id FROM assets_3d WHERE id = $1', [id])).toEqual({ reviewed: true, reviewed_by_id: asAdmin.id });
    })).toBe('MODEL_TURNED_DOWN_BY_TEAM');

    // The automatic file checks: what the worker's pipeline writes (`updateAsset` with `issueReason`), no review. The run is
    // not told (the row still says ACCEPTED); the projection reads it READY.
    const workerReason = JSON.stringify({ issues: [{ code: 'TOO_MANY_TRIANGLES', params: { triangles: 900000 } }], text: 'Too many triangles.' });
    expect(await turnedDown((id) => q(`UPDATE assets_3d SET status = 'REJECTED', rejection_reason = $2, updated_at = now() WHERE id = $1`, [id, workerReason]))).toBe('MODEL_TURNED_DOWN_BY_CHECKS');
    const conversionReason = JSON.stringify({ issues: [{ code: 'GLB_INVALID', params: {} }], text: 'The file is not a valid glTF binary.' });
    expect(await turnedDown((id) => q(`UPDATE assets_3d SET status = 'REJECTED', rejection_reason = $2, updated_at = now() WHERE id = $1`, [id, conversionReason]))).toBe('MODEL_TURNED_DOWN_BY_CHECKS');

    // The photos or a consent gone: the accept sweep's system rejection (no review, its own reason).
    expect(await turnedDown(async (id, { a, f }) => {
      await processed(id);
      await evidence.withdrawByVendor(f.vendorId, f.evidenceId);
      expect(await a.sweep.runOnce()).toMatchObject({ rejected: 1 });
    })).toBe('MODEL_TURNED_DOWN_CONSENT_GONE');

    // A row none of these wrote (no review, a reason that is neither the sweep's nor the worker's): the neutral reason.
    expect(await turnedDown((id) => q(`UPDATE assets_3d SET status = 'REJECTED', rejection_reason = 'x', updated_at = now() WHERE id = $1`, [id]))).toBe('MODEL_TURNED_DOWN');
  });

  it('M4: a rejected model\'s raw copy and processed files are deleted after the grace and it names them no more; an approved one keeps its files; an orphan copy is deleted', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    const [asset] = await q('SELECT id, raw_object_key FROM assets_3d WHERE product_id = $1', [f.productId]);
    await processed(asset!.id);
    const processedKeys = [`products/${f.productId}/assets/${asset!.id}.abcdef123456.glb`, `products/${f.productId}/assets/${asset!.id}.mobile.abcdef123456.glb`];
    for (const key of processedKeys) a.raw.set(key, ACCEPTED_GLB);
    a.raw.set(`products/${f.productId}/assets/other-asset.abcdef123456.glb`, ACCEPTED_GLB);
    await a.admin.reject(asset!.id, { reason: 'Ölçü yanlış' }, asAdmin);
    // Within the grace nothing is deleted (the worker may still write a derivative).
    expect(await a.sweep.runOnce()).toMatchObject({ deleted: 0 });
    await pastGrace(asset!.id);
    expect(await a.sweep.runOnce()).toMatchObject({ deleted: 1 });
    expect(a.raw.has(asset!.raw_object_key)).toBe(false);
    for (const key of processedKeys) expect(a.raw.has(key)).toBe(false);
    expect(a.raw.has(`products/${f.productId}/assets/other-asset.abcdef123456.glb`)).toBe(true);
    expect(await one('SELECT raw_object_key, glb_object_key, glb_url, mobile_glb_url, usdz_url FROM assets_3d WHERE id = $1', [asset!.id]))
      .toEqual({ raw_object_key: null, glb_object_key: null, glb_url: null, mobile_glb_url: null, usdz_url: null });
    expect((await acceptRow(asset!.id)).files_deleted_at).not.toBeNull();

    // An approved model keeps its files.
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    const [, kept] = await q('SELECT id, raw_object_key FROM assets_3d WHERE product_id = $1 ORDER BY version', [f.productId]);
    await processed(kept!.id);
    await a.admin.approve(kept!.id, asAdmin);
    await pastGrace(kept!.id);
    await a.sweep.runOnce();
    expect(a.raw.has(kept!.raw_object_key)).toBe(true);
    expect((await acceptRow(kept!.id)).files_deleted_at).toBeNull();

    // An orphan: the row recorded the key, the copy was written, the transaction never committed.
    const orphanKey = `products/${f.productId}/raw/orphan-0123456789ab.glb`;
    a.raw.set(orphanKey, ACCEPTED_GLB);
    const orphanId = await a.acceptStore.beginCopy({ productId: f.productId, runId, versionId: version.id, rawKey: orphanKey, acceptedById: f.userId });
    await q(`UPDATE photo_model_accepts SET created_at = now() - interval '1 hour' WHERE id = $1`, [orphanId]);
    expect(await a.sweep.runOnce()).toMatchObject({ orphans: 1 });
    expect(a.raw.has(orphanKey)).toBe(false);
    expect(await one('SELECT state, files_deleted_at IS NOT NULL AS gone FROM photo_model_accepts WHERE id = $1', [orphanId])).toEqual({ state: 'ABANDONED', gone: true });
  });
});

// --------------------------------------------------------------------------------------------- review of 82ad7418

/** `prisma` with some members replaced; every other member is the real client's (functions bound to it). */
function prismaWith(over: Record<string, unknown>): PrismaService {
  return new Proxy(prisma, {
    get: (target, key) => {
      if (typeof key === 'string' && key in over) return over[key];
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}
/** The accept service of `a`, on another client (the stores stay on the real one). */
const acceptsOn = (t: ReturnType<typeof setup>, a: ReturnType<typeof acceptSetup>, client: PrismaService) =>
  new PhotoModelAcceptService(client, t.service, runs, rounds, sets, evidence, t.storage.service, a.queue as never, a.acceptStore);
/** A second person with an OBJECT_CAPTURE grant of version 2 (a member of the vendor who accepts but did not upload the set). */
async function person(): Promise<string> {
  const userId = randomUUID();
  ids.users.push(userId);
  await q(`INSERT INTO users(id, email, password_hash, role, name, updated_at) VALUES ($1, $2, 'x', 'VENDOR_USER', 'OC-10a review', now())`, [userId, `oc10a-review-${userId}@test.local`]);
  await q(`INSERT INTO user_consents(id, user_id, type, text_version, text_sha256, locale, client) VALUES ($1, $2, 'OBJECT_CAPTURE', 2, $3, 'tr', 'check')`, [randomUUID(), userId, GRANT_SHA]);
  return userId;
}
/** A raw key of the product in the upload's scheme (the table's CHECK). */
const rawKeyOf = (productId: string) => `products/${productId}/raw/check${Date.now().toString(36)}-${randomUUID().replace(/-/g, '').slice(0, 12)}.glb`;

describe('review of 82ad7418: the accept rows under failures and races, the admin\'s gates, on real rows', () => {
  it('M-A (1): the queue refuses and the asset cannot be failed either: the row stays ENQUEUE_PENDING (not ABANDONED), the asset PENDING, and the sweep sends the job', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    const broken = acceptsOn(t, a, prismaWith({ asset3D: { updateMany: async () => { throw new Error('db down'); } } }));
    a.queue.refuse = true;
    await expect(broken.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) })).rejects.toThrow('db down');
    const [asset] = await q('SELECT id, status, raw_object_key FROM assets_3d WHERE product_id = $1', [f.productId]);
    expect(asset!.status).toBe('PENDING');
    expect(await acceptRow(asset!.id)).toMatchObject({ state: 'ENQUEUE_PENDING', files_deleted_at: null });
    // The copy is the asset's raw file: kept.
    expect(a.raw.has(asset!.raw_object_key)).toBe(true);
    // The queue is back; the sweep's re-send is due: the job is sent and confirmed.
    a.queue.refuse = false;
    await q(`UPDATE photo_model_accepts SET enqueue_after = now() - interval '1 second' WHERE asset_id = $1`, [asset!.id]);
    await a.sweep.runOnce();
    expect(a.queued).toContainEqual(expect.objectContaining({ type: 'process-asset', assetId: asset!.id }));
    expect(await acceptRow(asset!.id)).toMatchObject({ state: 'ENQUEUED' });
  });

  it('M-A (1): the queue refuses and the asset is failed (the upload\'s rule): the row is ABANDONED and the vendor accepts again', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    a.queue.refuse = true;
    expect(await refusal(a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) }))).toMatchObject({ status: 503, code: 'QUEUE_UNAVAILABLE' });
    const [asset] = await q('SELECT id, status FROM assets_3d WHERE product_id = $1', [f.productId]);
    expect(asset!.status).toBe('FAILED');
    expect(await acceptRow(asset!.id)).toMatchObject({ state: 'ABANDONED' });
  });

  it('M-A (2): the transaction committed but the call saw an error: the copy is NOT deleted, the row is not abandoned, and the sweep sends the job', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    const lost = acceptsOn(t, a, prismaWith({
      $transaction: async (...args: unknown[]) => {
        await (prisma.$transaction as (...inner: unknown[]) => Promise<unknown>)(...args);
        throw new Error('the connection dropped after the commit');
      },
    }));
    await expect(lost.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) })).rejects.toThrow('after the commit');
    const [asset] = await q('SELECT id, status, raw_object_key FROM assets_3d WHERE product_id = $1', [f.productId]);
    expect(asset!.status).toBe('PENDING');
    expect(a.raw.has(asset!.raw_object_key)).toBe(true);
    expect(a.deleted).not.toContain(asset!.raw_object_key);
    expect(await acceptRow(asset!.id)).toMatchObject({ state: 'ENQUEUE_PENDING', files_deleted_at: null });
    expect(a.queued).toEqual([]);
    await q(`UPDATE photo_model_accepts SET enqueue_after = now() - interval '1 second' WHERE asset_id = $1`, [asset!.id]);
    await a.sweep.runOnce();
    expect(a.queued).toContainEqual(expect.objectContaining({ type: 'process-asset', assetId: asset!.id }));
    expect(await acceptRow(asset!.id)).toMatchObject({ state: 'ENQUEUED' });
  });

  it('M-A (2), the other side: a transaction that did NOT commit has its row claimed (ABANDONED) and its copy deleted', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    const refused = acceptsOn(t, a, prismaWith({ $transaction: async () => { throw new Error('the connection dropped before the commit'); } }));
    await expect(refused.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) })).rejects.toThrow('before the commit');
    expect(await q('SELECT id FROM assets_3d WHERE product_id = $1', [f.productId])).toEqual([]);
    const [row] = await q('SELECT state, raw_key, asset_ref, files_deleted_at IS NOT NULL AS gone FROM photo_model_accepts WHERE product_id = $1', [f.productId]);
    expect(row).toMatchObject({ state: 'ABANDONED', asset_ref: null, gone: true });
    expect(a.raw.has(row!.raw_key)).toBe(false);
    expect(a.deleted).toContain(row!.raw_key);
  });

  it('M-B: an accept that committed after the orphan bound keeps its copy; a row an accept holds is skipped; a row the sweep claimed can no longer be completed', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    // A committed accept whose row is old (it sat more than 15 minutes between beginCopy and the commit).
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    const [asset] = await q('SELECT id, raw_object_key FROM assets_3d WHERE product_id = $1', [f.productId]);
    await q(`UPDATE photo_model_accepts SET created_at = now() - interval '1 hour' WHERE asset_id = $1`, [asset!.id]);
    await a.sweep.runOnce();
    expect(a.raw.has(asset!.raw_object_key)).toBe(true);
    expect(await acceptRow(asset!.id)).toMatchObject({ state: 'ENQUEUED', files_deleted_at: null });

    // An old COPYING row whose accept holds it right now (its transaction is completing it): skipped, its copy kept.
    const heldKey = rawKeyOf(f.productId);
    a.raw.set(heldKey, ACCEPTED_GLB);
    const heldId = await a.acceptStore.beginCopy({ productId: f.productId, runId, versionId: version.id, rawKey: heldKey, acceptedById: f.userId });
    await q(`UPDATE photo_model_accepts SET created_at = now() - interval '1 hour' WHERE id = $1`, [heldId]);
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL, application_name: `${application}-holder` });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM photo_model_accepts WHERE id = $1 FOR UPDATE', [heldId]);
      await a.sweep.runOnce();
      expect(a.raw.has(heldKey)).toBe(true);
      expect((await one('SELECT state FROM photo_model_accepts WHERE id = $1', [heldId])).state).toBe('COPYING');
      await holder.query('ROLLBACK');
    } finally {
      await holder.end();
    }

    // Released and still COPYING past the bound: an orphan. The sweep claims it, deletes the copy, and an accept that tries to
    // complete it afterwards is refused (its transaction rolls back).
    await a.sweep.runOnce();
    expect(a.raw.has(heldKey)).toBe(false);
    expect(await one('SELECT state, files_deleted_at IS NOT NULL AS gone FROM photo_model_accepts WHERE id = $1', [heldId])).toEqual({ state: 'ABANDONED', gone: true });
    await expect(prisma.$transaction((tx: Prisma.TransactionClient) => a.acceptStore.complete({ id: heldId, assetId: asset!.id, acceptance: {} }, tx))).rejects.toThrow(/not COPYING/);

    // A claimed orphan whose delete fails stays ABANDONED without its delete date and is taken again by the file sweep later.
    const failingKey = rawKeyOf(f.productId);
    a.raw.set(failingKey, ACCEPTED_GLB);
    const failingId = await a.acceptStore.beginCopy({ productId: f.productId, runId, versionId: version.id, rawKey: failingKey, acceptedById: f.userId });
    await q(`UPDATE photo_model_accepts SET created_at = now() - interval '1 hour' WHERE id = $1`, [failingId]);
    const deleteStrict = t.storage.service.deleteStrict;
    Object.assign(t.storage.service, { deleteStrict: async (key: string) => { if (key === failingKey) throw new Error('storage down'); return deleteStrict(key); } });
    await a.sweep.runOnce();
    expect(await one('SELECT state, files_deleted_at FROM photo_model_accepts WHERE id = $1', [failingId])).toEqual({ state: 'ABANDONED', files_deleted_at: null });
    Object.assign(t.storage.service, { deleteStrict });
    await rowPastGrace(failingId);
    await a.sweep.runOnce();
    expect(a.raw.has(failingKey)).toBe(false);
    expect((await one('SELECT files_deleted_at IS NOT NULL AS gone FROM photo_model_accepts WHERE id = $1', [failingId])).gone).toBe(true);
  });

  it('m7: two API instances sweeping at once delete a rejected model\'s files once', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    const [asset] = await q('SELECT id, raw_object_key FROM assets_3d WHERE product_id = $1', [f.productId]);
    await processed(asset!.id);
    await a.admin.reject(asset!.id, { reason: 'Ölçü yanlış' }, asAdmin);
    await pastGrace(asset!.id);
    const second = new PhotoModelAcceptSweep(prisma, new PhotoModelAcceptStore(prisma), runs, t.storage.service, config, DEFAULT_CONSENT_POLICY, a.queue as never, audit);
    await Promise.all([a.sweep.runOnce(), second.runOnce()]);
    expect(a.deleted.filter((key) => key === asset!.raw_object_key)).toHaveLength(1);
    expect((await acceptRow(asset!.id)).files_deleted_at).not.toBeNull();
  });

  it('m6: an asset row deleted outright: its files wait the grace from the DELETE (the trigger), not from the row\'s last change hours ago', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    const [asset] = await q('SELECT id, raw_object_key FROM assets_3d WHERE product_id = $1', [f.productId]);
    const accept = await acceptRow(asset!.id);
    // The row was last changed hours ago (the accept and its enqueue); the worker may still be in process-asset.
    await rowPastGrace(accept.id);
    await q('DELETE FROM assets_3d WHERE id = $1', [asset!.id]);
    const detached = await one('SELECT asset_id, asset_ref, updated_at > now() - interval \'1 minute\' AS stamped FROM photo_model_accepts WHERE id = $1', [accept.id]);
    expect(detached).toEqual({ asset_id: null, asset_ref: asset!.id, stamped: true });
    await a.sweep.runOnce();
    expect(a.raw.has(asset!.raw_object_key)).toBe(true);
    expect((await one('SELECT files_deleted_at FROM photo_model_accepts WHERE id = $1', [accept.id])).files_deleted_at).toBeNull();
    // After the grace since the delete: deleted.
    await rowPastGrace(accept.id);
    await a.sweep.runOnce();
    expect(a.raw.has(asset!.raw_object_key)).toBe(false);
    expect((await one('SELECT files_deleted_at IS NOT NULL AS gone FROM photo_model_accepts WHERE id = $1', [accept.id])).gone).toBe(true);
    // The trigger stamps only a detach: an ordinary update keeps the time its statement wrote.
    await q(`UPDATE photo_model_accepts SET updated_at = now() - interval '3 hours' WHERE id = $1`, [accept.id]);
    expect((await one('SELECT updated_at < now() - interval \'2 hours\' AS kept FROM photo_model_accepts WHERE id = $1', [accept.id])).kept).toBe(true);
  });

  it('m8: the vendor\'s cancel statement refuses a run whose accepted model is on its way, in review or approved, whatever the service read before', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    const [asset] = await q('SELECT id FROM assets_3d WHERE product_id = $1', [f.productId]);
    for (const status of ['PENDING', 'CONVERTING', 'VALIDATING', 'ADMIN_REVIEW', 'VALIDATED']) {
      await q('UPDATE assets_3d SET status = $2 WHERE id = $1', [asset!.id, status]);
      expect(await runs.cancelForVendor(f.vendorId, runId), status).toBe(false);
      expect((await run(runId)).status, status).toBe('ACCEPTED');
    }
    // The service then names the refusal.
    await q(`UPDATE assets_3d SET status = 'ADMIN_REVIEW' WHERE id = $1`, [asset!.id]);
    expect(await refusal(a.service.cancel({ vendorId: f.vendorId, productId: f.productId }))).toMatchObject({ status: 409, code: 'PHOTO_MODEL_IN_REVIEW' });
    // Turned down: the cancel goes through.
    await q(`UPDATE assets_3d SET status = 'REJECTED' WHERE id = $1`, [asset!.id]);
    expect(await runs.cancelForVendor(f.vendorId, runId)).toBe(true);
    expect(await run(runId)).toMatchObject({ status: 'CANCELLED', failure_code: 'CANCELLED_BY_VENDOR' });
  });

  it('P1, P2: while the model is in review the vendor is offered no correction; once approved the run has ended (MODEL_APPROVED) and offers nothing', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    expect((await a.service.view(f.vendorId, f.productId)).limits.canCorrect).toBe(true);
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    const [asset] = await q('SELECT id FROM assets_3d WHERE product_id = $1', [f.productId]);
    await processed(asset!.id);
    const inReview = await a.service.view(f.vendorId, f.productId);
    expect(inReview.run).toMatchObject({ inReview: true, canCancel: false });
    expect(inReview.limits.canCorrect).toBe(false);
    await a.admin.approve(asset!.id, asAdmin);
    const approved = await a.service.view(f.vendorId, f.productId);
    expect(approved.run).toMatchObject({ status: 'EXPIRED', reason: 'MODEL_APPROVED', canCancel: false });
    expect(approved.limits.canCorrect).toBe(false);
    expect(await runs.liveRunForVendor(f.vendorId, f.productId)).toBeNull();
  });

  it('m2: a retry is refused once the ACCEPTING user (not the uploader) withdrew; the set does not expire for that, the grant shows it', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    const accepter = await person();
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: accepter, body: ticks(version) });
    const [asset] = await q('SELECT id FROM assets_3d WHERE product_id = $1', [f.productId]);
    await q(`UPDATE assets_3d SET status = 'FAILED', updated_at = now() WHERE id = $1`, [asset!.id]);
    const retry = () => prisma.$transaction((tx: Prisma.TransactionClient) => a.review.assertRetryable(tx, { id: asset!.id, tier: 'TIER3_PHOTO_MODEL', productId: f.productId }));
    await retry();
    expect(await a.review.retryable(asset!.id)).toBe(true);
    await q(`UPDATE user_consents SET withdrawn_at = now() WHERE user_id = $1 AND type = 'OBJECT_CAPTURE'`, [accepter]);
    expect((await one('SELECT expires_at > now() AS live FROM capture_evidence WHERE id = $1', [f.evidenceId])).live).toBe(true);
    expect(await refusal(retry())).toMatchObject({ status: 409, code: 'ASSET_NOT_RETRYABLE' });
    expect(await a.review.retryable(asset!.id)).toBe(false);
    expect(await refusal(costsWith(a.review, a.queue).retry(asset!.id, asAdmin))).toMatchObject({ status: 409, code: 'ASSET_NOT_RETRYABLE' });
    expect((await one('SELECT status FROM assets_3d WHERE id = $1', [asset!.id])).status).toBe('FAILED');
  });

  it('coordinator\'s item: the stored acceptance and the admin block carry the server\'s statement per confirmed FAIL', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    const need = acceptRequirements(version.checks, version.id, []);
    // Whatever word is sent, each confirmed code is recorded with the statement its rows call for.
    const body = ticks(version);
    for (const code of Object.keys(body.confirmations)) body.confirmations[code] = 'ACCEPTED_AS_IS';
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body });
    const [asset] = await q('SELECT id FROM assets_3d WHERE product_id = $1', [f.productId]);
    const stored = ((await acceptRow(asset!.id)).acceptance.fails as Row[]).filter((entry) => entry.by === 'CONFIRMED');
    expect(stored.map((entry) => [entry.code, entry.statement])).toEqual(need.fails.map((code) => [code, need.team.includes(code) ? 'ACCEPTED_AS_IS' : 'PRODUCT_IS_LIKE_THIS']));
    await processed(asset!.id);
    const block = (await a.admin.detail(asset!.id, asAdmin)).photoModel!;
    expect(block.acceptedVersion.acceptedFails.map((entry) => [entry.code, entry.statement])).toEqual(stored.map((entry) => [entry.code, entry.statement]));
  });
});

describe('after f4e04259: an admin retry the accept sweep can recover, and `canStart` while a model is under way', () => {
  /** A FAILED photo model a version names, its run live: what an admin may retry. Its accept row is old (accepted long ago). */
  async function failedModel() {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    const [asset] = await q('SELECT id, raw_object_key FROM assets_3d WHERE product_id = $1', [f.productId]);
    await q(`UPDATE assets_3d SET status = 'FAILED', rejection_reason = 'işlenemedi', updated_at = now() WHERE id = $1`, [asset!.id]);
    await q(`UPDATE photo_model_accepts SET created_at = now() - interval '2 hours', enqueue_since = now() - interval '2 hours' WHERE asset_id = $1`, [asset!.id]);
    // The queue's options are recorded too (the job id).
    const sent: { job: Row; jobId: string }[] = [];
    Object.assign(a.queue, { add: async (_name: string, job: Row, options: { jobId: string }) => { if (a.queue.refuse) throw new Error('queue down'); sent.push({ job, jobId: options.jobId }); } });
    return { f, t, a, runId, asset: asset!, sent };
  }

  it('the queue refuses and the put-back to FAILED fails too: the model stays PENDING, its row waits for the RETRY\'s job, and the sweep sends that job (not failing it at once although the accept is old)', async () => {
    const { a, asset, sent } = await failedModel();
    let transactions = 0;
    const broken = prismaWith({
      $transaction: async (...args: unknown[]) => {
        // The retry's own transaction commits; the put-back's fails.
        if (transactions++ === 0) return (prisma.$transaction as (...inner: unknown[]) => Promise<unknown>)(...args);
        throw new Error('db down');
      },
    });
    a.queue.refuse = true;
    const costs = new AdminCostsController(broken, {} as never, audit, a.queue as never, {} as never, config, a.review);
    await expect(costs.retry(asset.id, asAdmin)).rejects.toThrow('db down');
    expect((await one('SELECT status FROM assets_3d WHERE id = $1', [asset.id])).status).toBe('PENDING');
    const row = await acceptRow(asset.id);
    expect(row).toMatchObject({ state: 'ENQUEUE_PENDING', enqueue_tries: 0 });
    expect(row.job_id).toMatch(new RegExp(`^asset-${asset.id}-retry-\\d+$`));
    // Compared in SQL: the column is TIMESTAMP without a zone, which the driver would read in the machine's zone.
    expect((await one(`SELECT enqueue_since > now() - interval '1 minute' AS fresh FROM photo_model_accepts WHERE asset_id = $1`, [asset.id])).fresh).toBe(true);

    // Before the re-send is due, a pass neither sends nor fails it: the bound counts from the retry, not from the old accept.
    a.queue.refuse = false;
    await a.sweep.runOnce();
    expect((await one('SELECT status FROM assets_3d WHERE id = $1', [asset.id])).status).toBe('PENDING');
    // (Filtered by asset: the sweep works on the whole table, and rows of other cases may be due too.)
    const ours = () => sent.filter((entry) => entry.job.assetId === asset.id);
    expect(ours()).toEqual([]);
    // Due: the retry's job is sent with the retry's id, and the row confirmed.
    await q(`UPDATE photo_model_accepts SET enqueue_after = now() - interval '1 second' WHERE asset_id = $1`, [asset.id]);
    await a.sweep.runOnce();
    expect(ours()).toEqual([{ job: expect.objectContaining({ type: 'process-asset', assetId: asset.id }), jobId: row.job_id }]);
    expect(await acceptRow(asset.id)).toMatchObject({ state: 'ENQUEUED' });
  });

  it('the queue stays down: after the re-sends the retried model is FAILED with the readable reason (nothing stays PENDING without a job)', async () => {
    const { a, asset } = await failedModel();
    let transactions = 0;
    const broken = prismaWith({
      $transaction: async (...args: unknown[]) => {
        if (transactions++ === 0) return (prisma.$transaction as (...inner: unknown[]) => Promise<unknown>)(...args);
        throw new Error('db down');
      },
    });
    a.queue.refuse = true;
    await expect(new AdminCostsController(broken, {} as never, audit, a.queue as never, {} as never, config, a.review).retry(asset.id, asAdmin)).rejects.toThrow('db down');
    await q(`UPDATE photo_model_accepts SET enqueue_after = now() - interval '1 second', enqueue_tries = ${ACCEPT_BOUNDS.maxResends} WHERE asset_id = $1`, [asset.id]);
    await a.sweep.runOnce();
    expect(await one('SELECT status, rejection_reason FROM assets_3d WHERE id = $1', [asset.id])).toEqual({ status: 'FAILED', rejection_reason: ENQUEUE_ABANDONED_REASON });
    expect(await acceptRow(asset.id)).toMatchObject({ state: 'ABANDONED' });
  });

  it('a retry whose job is queued confirms the row; one the worker has taken is confirmed by the sweep and never failed; a refused enqueue put back to FAILED ends the wait', async () => {
    const { a, asset, sent } = await failedModel();
    const costs = costsWith(a.review, a.queue);
    expect(await costs.retry(asset.id, asAdmin)).toEqual({ id: asset.id, status: 'PENDING' });
    const ours = sent.filter((entry) => entry.job.assetId === asset.id);
    expect(ours).toHaveLength(1);
    expect(ours[0]!.jobId).toMatch(new RegExp(`^asset-${asset.id}-retry-\\d+$`));
    expect(await acceptRow(asset.id)).toMatchObject({ state: 'ENQUEUED', job_id: ours[0]!.jobId });

    // The confirmation was lost; the worker took the job (CONVERTING) and the wait's bounds have passed: confirmed, not failed.
    await q(`UPDATE photo_model_accepts SET state = 'ENQUEUE_PENDING', enqueue_after = now() - interval '1 second', enqueue_since = now() - interval '2 hours' WHERE asset_id = $1`, [asset.id]);
    await q(`UPDATE assets_3d SET status = 'CONVERTING' WHERE id = $1`, [asset.id]);
    await a.sweep.runOnce();
    expect((await one('SELECT status FROM assets_3d WHERE id = $1', [asset.id])).status).toBe('CONVERTING');
    expect(await acceptRow(asset.id)).toMatchObject({ state: 'ENQUEUED' });

    // Failed again, retried with the queue down and the put-back working: FAILED again and the row's wait ended.
    await q(`UPDATE assets_3d SET status = 'FAILED', updated_at = now() WHERE id = $1`, [asset.id]);
    a.queue.refuse = true;
    expect(await refusal(costs.retry(asset.id, asAdmin))).toMatchObject({ status: 503, code: 'QUEUE_UNAVAILABLE' });
    expect((await one('SELECT status FROM assets_3d WHERE id = $1', [asset.id])).status).toBe('FAILED');
    expect(await acceptRow(asset.id)).toMatchObject({ state: 'ABANDONED' });
  });

  it('`canStart` is false while the accepted model is on its way or in review, and the start refuses under the product lock (no second run)', async () => {
    const f = await fixture();
    const t = setup();
    const a = acceptSetup(t);
    const runId = await t.start(f);
    const version = await toReady(t, runId);
    await a.accepts.accept({ vendorId: f.vendorId, productId: f.productId, versionId: version.id, userId: f.userId, body: ticks(version) });
    const [asset] = await q('SELECT id FROM assets_3d WHERE product_id = $1', [f.productId]);
    for (const status of ['PENDING', 'ADMIN_REVIEW']) {
      await q('UPDATE assets_3d SET status = $2 WHERE id = $1', [asset!.id, status]);
      const view = await a.service.view(f.vendorId, f.productId);
      expect(view.canStart, status).toBe(false);
      expect(view.run, status).toMatchObject({ inReview: true, canCancel: false });
      expect(await refusal(a.service.start({ vendorId: f.vendorId, productId: f.productId, userId: f.userId })), status).toMatchObject({ status: 409, code: 'PHOTO_MODEL_RUN_EXISTS' });
      expect((await q('SELECT id FROM photo_model_runs WHERE product_id = $1', [f.productId])).map((row) => row.id), status).toEqual([runId]);
    }
    // Approved: the run ended in the approve's transaction; nothing of it stands in the way (the start then needs new photos).
    await processed(asset!.id);
    await a.admin.approve(asset!.id, asAdmin);
    expect((await a.service.view(f.vendorId, f.productId)).canStart).toBe(true);
    expect(await refusal(a.service.start({ vendorId: f.vendorId, productId: f.productId, userId: f.userId }))).toMatchObject({ status: 409, code: 'PHOTO_SET_REQUIRED' });
  });
});

// ---------------------------------------------------------------------------------------------------------------- part 8

/** The table of part 4's measurement as the product: its declared size, and (when asked) a scan asset whose measure the worker writes. */
async function tableProduct(withScan: boolean): Promise<Fixture> {
  const f = await fixture();
  await q('UPDATE products SET width = $2, depth = $3, height = $4 WHERE id = $1', [f.productId, TABLE_SIZE.width, TABLE_SIZE.depth, TABLE_SIZE.height]);
  if (withScan) await scan(f.productId);
  return f;
}
/**
 * Part 8b: a started first round of the table with the frame measured against the photos (`PHOTO_MODEL_FRAME_FROM_PHOTOS`
 * on). No scan, no scan job: the run goes PREPARE -> DRAFT. The set's three photos are FRONT, DIAGONAL_LEFT and SIDE of aspect
 * 1, the cameras the hand-worked traced answers of `frame-fixtures.ts` were drawn for.
 */
async function traced(t: ReturnType<typeof setup>, f: Fixture): Promise<string> {
  frameFromPhotos(true);
  const runId = await t.start(f);
  expect(await run(runId)).toMatchObject({ scan_asset_id: null, prompt_version: 'pm-8' });
  return runId;
}

describe('OC-10a part 8b: the frame layer against the photos on real rows (PHOTO_MODEL_FRAME_FROM_PHOTOS on)', () => {
  it('a first round with a thin frame: DRAFT, BUILD, FRAME (real threads), the bars fitted from three photos in the version, its ends checked, READY; what the vendor sees', async () => {
    const f = await tableProduct(false);
    const t = setup({ script: [TABLE_DRAFT, TABLE_PHOTO_FRAME_ANSWER], builder: new ThreadedPhotoModelBuilder() });
    const runId = await traced(t, f);
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(await run(runId)).toMatchObject({ status: 'WAITING_WORKER', step: 'RENDER', round_tasks: ['draft', 'frame'], work: null, prompt_version: 'pm-8' });
    expect(t.ai.calls[1]).toMatchObject({ maxTokens: 32_000, timeoutMs: 365_000, schema: PHOTO_FRAME_SCHEMA, effort: 'medium', operationId: `pm-${runId}` });
    expect(t.jobs.jobs.map((job) => job.type)).toEqual(['photo-model-render']);
    const [version] = await versionsOf(runId);
    expect((version!.draft as { cylinders: { id: string }[] }).cylinders.map((c) => c.id)).toEqual(['front_leg', 'back_leg']);
    expect(version!.frame).toMatchObject({ schemaVersion: 1, applied: true, source: 'PHOTOS', fixed: false, removed: ['leg'], pieces: 4, feet: 0, feetAt: [], refused: [] });
    // Every bar was placed by all three photos, each within a few mm of the drawing.
    const fitted = (version!.frame as { photos: { bars: { bar: string; photos: number[]; maxErrorMm: number }[]; toleranceMm: number } }).photos;
    expect(fitted.toleranceMm).toBe(54);
    expect(fitted.bars.map((bar) => [bar.bar, bar.photos])).toEqual([['front_leg', [0, 1, 2]], ['back_leg', [0, 1, 2]]]);
    for (const bar of fitted.bars) expect(bar.maxErrorMm).toBeLessThan(5);
    const rows = version!.checks as Row[];
    // The real check thread: the ends of the bars as built; the frame layer: measured from the photos.
    expect(rows.find((row) => row.code === 'FRAME_END_LOOSE')).toMatchObject({ level: 'OK', detail: { ends: 4, count: 0 } });
    expect(rows.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK', detail: { outcome: 'MEASURED', source: 'PHOTOS' } });
    expect(rows.find((row) => row.code === 'COUNT_DIFFERS')).toMatchObject({ level: 'OK', detail: { count: 0, counted: [] } });
    expect(hasScoreKey(version)).toBe(false);
    expect(await questionsOf(runId)).toEqual(expect.arrayContaining([expect.objectContaining({ source: 'MODEL', code: 'MODEL_BAR_PRESENT', status: 'OPEN' })]));
    expect(await rendered(version!)).toBe(true);
    expect(await t.tick()).toEqual(['ready']);

    const view = await t.service.view(f.vendorId, f.productId);
    expect(view.limits.layers).toEqual(['PARTS', 'SURFACE', 'FRAME']);
    expect(view.run!.versions[0]!.checks.filter((row) => row.layer === 'frame').map((row) => [row.code, row.level])).toEqual(expect.arrayContaining([['FRAME_END_LOOSE', 'OK'], ['FRAME_UNMEASURED', 'OK']]));
    for (const key of keysOf(JSON.parse(JSON.stringify(view)))) for (const word of ['score', 'cost', 'model', 'draft', 'prompt', 'usd', 'report', 'key', 'detail']) expect(key.toLowerCase(), key).not.toContain(word);
    // The bars' names are the model's words: they stay in the database.
    expect(JSON.stringify(view)).not.toContain('front_leg');
  }, 120_000);

  it('second review, major 1: a U bar on each side (two bars on four floor contacts) on real threads: no fix call, COUNT_DIFFERS OK, the frame measured', async () => {
    const f = await tableProduct(false);
    const t = setup({ script: [TABLE_DRAFT, TABLE_PHOTO_U_ANSWER], builder: new ThreadedPhotoModelBuilder() });
    const runId = await traced(t, f);
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect((await run(runId)).round_tasks).toEqual(['draft', 'frame']);
    const [version] = await versionsOf(runId);
    expect(version!.frame).toMatchObject({ applied: true, source: 'PHOTOS', missedFeet: [], floorContacts: 4, refused: [] });
    const rows = version!.checks as Row[];
    expect(rows.find((row) => row.code === 'COUNT_DIFFERS')).toMatchObject({ level: 'OK' });
    expect(rows.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK' });
    expect(rows.find((row) => row.code === 'FRAME_END_LOOSE')).toMatchObject({ level: 'OK' });
  }, 120_000);

  it('a first round whose frame call is refused keeps its drafted frame, says why, and is not failed', async () => {
    const f = await tableProduct(false);
    const t = setup({ script: [TABLE_DRAFT, new AiError('AI_REFUSAL')] });
    const runId = await traced(t, f);
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(await run(runId)).toMatchObject({ step: 'RENDER', round_tasks: ['draft', 'frame'], failure_code: null });
    const [version] = await versionsOf(runId);
    expect((version!.draft as { cylinders: { id: string }[] }).cylinders.map((c) => c.id)).toEqual(['leg']);
    expect(version!.frame).toEqual({ schemaVersion: 1, applied: false, why: 'CALL_FAILED' });
  });

  it('a FRAME correction end to end: queued (no 409), PREPARE -> FRAME, the count sent back once, version 2 of layer FRAME with COUNT_DIFFERS; the vendor is asked to correct or confirm', async () => {
    const f = await tableProduct(false);
    const t = setup({ script: [TABLE_DRAFT, TABLE_PHOTO_FRAME_ANSWER, TABLE_PHOTO_FRAME_ANSWER, TABLE_PHOTO_FRAME_ANSWER] });
    const runId = await traced(t, f);
    expect(await t.tick()).toEqual(['waiting-worker']);
    const [first] = await versionsOf(runId);
    expect(await rendered(first!)).toBe(true);
    expect(await t.tick()).toEqual(['ready']);

    const queued = await t.service.queueCorrection({
      vendorId: f.vendorId, productId: f.productId, userId: f.userId,
      body: { layer: 'FRAME', points: [{ text: 'Üç ayak var', photo: { index: 1, rect }, render: { versionId: first!.id, view: 'front_left', rect }, counts: { LEGS: 3 } }] },
    });
    expect(queued.run).toMatchObject({ status: 'WORKING', step: 'PREPARING' });
    expect(await run(runId)).toMatchObject({ status: 'PENDING', step: 'PREPARE', round_origin: 'CORRECTION', round_layer: 'FRAME', rounds_used: 1 });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect((await run(runId)).round_tasks).toEqual(['frame', 'frameFix']);
    expect(callText(t, 2)).toContain('<corrections>\n1. Üç ayak var [marked: photo 1; model view front left; image "Correction 1"]\n</corrections>');
    expect(callText(t, 3)).toContain('the stated count of legs is exactly 3');
    expect(t.ai.calls.slice(1).every((call) => call.schema === PHOTO_FRAME_SCHEMA)).toBe(true);
    const [, second] = await versionsOf(runId);
    expect(second).toMatchObject({ n: 2, origin: 'CORRECTION', layer: 'FRAME', parent_version_id: first!.id, status: 'RENDERING' });
    expect(second!.frame).toMatchObject({ applied: true, source: 'PHOTOS', fixed: true });
    const rows = second!.checks as Row[];
    // Part 8b: the vendor's count only; no scan entry is ever made.
    expect(rows.find((row) => row.code === 'COUNT_DIFFERS')).toMatchObject({ level: 'FAIL', detail: { count: 1, counted: [{ key: 'LEGS', source: 'VENDOR', stated: 3, built: 4 }] } });
    expect((rows.find((row) => row.code === 'COUNT_DIFFERS')!.detail as { counted: unknown[] }).counted).toHaveLength(1);
    expect(rows.find((row) => row.code === 'PARTS_REMOVED')).toMatchObject({ level: 'OK' });
    expect(rows.find((row) => row.code === 'CHANGED_OUTSIDE_LAYER')).toMatchObject({ level: 'OK' });
    expect(await rendered(second!)).toBe(true);
    expect(await t.tick()).toEqual(['ready']);
    const view = await t.service.view(f.vendorId, f.productId);
    expect(view.run!.versions[0]!.checks.find((row) => row.code === 'COUNT_DIFFERS')).toMatchObject({ level: 'FAIL', action: 'CORRECT', sources: ['STATED'] });
    expect(view.run!.versions[0]!.ranAs).toBe('FRAME');
    expect(view.run!.rounds).toEqual([expect.objectContaining({ origin: 'CORRECTION', layer: 'FRAME', state: 'DONE', versionId: second!.id })]);
    expect(JSON.stringify(view)).not.toMatch(/scan/i);
  });

  it('review minor 3: a first round whose frame call meets the vendor\'s monthly ceiling ships the drafted frame flagged (BUDGET) and does not wait', async () => {
    const f = await tableProduct(false);
    const t = setup({ script: [during(() => { t.ai.ceilings.vendor = true; }, TABLE_DRAFT)] });
    const runId = await traced(t, f);
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect(await run(runId)).toMatchObject({ status: 'WAITING_WORKER', step: 'RENDER', round_tasks: ['draft'], resume_at: null });
    const [version] = await versionsOf(runId);
    expect(version!.frame).toEqual({ schemaVersion: 1, applied: false, why: 'BUDGET' });
    expect(await rendered(version!)).toBe(true);
    expect(await t.tick()).toEqual(['ready']);
    const view = await t.service.view(f.vendorId, f.productId);
    expect(view.run!.versions[0]!.checks.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', reason: 'BUDGET' });
  });

  it('review minor 2: a frame answer kept on the row (ANSWERED) is built by the next claim without a second call', async () => {
    const f = await tableProduct(false);
    const t = setup({ script: [TABLE_DRAFT, HANG] });
    const runId = await traced(t, f);
    // The frame call hangs; meanwhile nothing more. Put the row as a claim that died right after keeping the answer leaves it.
    const pending = t.tick();
    await t.ai.hanging;
    await t.runner.onModuleDestroy();
    await pending;
    await q(`UPDATE photo_model_runs SET status = 'PENDING', step = 'FRAME', lease_until = NULL, lease_token = NULL, next_attempt_at = NULL, round_tasks = '["draft","frame"]'::jsonb,
      work = jsonb_set(work, '{frame}', $2::jsonb) WHERE id = $1`, [runId, JSON.stringify({ stage: 'ANSWERED', task: 'frame', json: TABLE_PHOTO_FRAME_ANSWER, attempt: null })]);
    const next = setup({ script: [] });
    expect(await next.tick()).toEqual(['waiting-worker']);
    expect(next.ai.calls).toHaveLength(0);
    const [version] = await versionsOf(runId);
    expect(version!.frame).toMatchObject({ applied: true, source: 'PHOTOS', pieces: 4 });
  });

  it('a FRAME round whose frame call is refused: READY again with the code, the round counted, the base stands', async () => {
    const f = await tableProduct(false);
    const t = setup({ script: [TABLE_DRAFT, TABLE_PHOTO_FRAME_ANSWER, new AiError('AI_REFUSAL')] });
    const runId = await traced(t, f);
    expect(await t.tick()).toEqual(['waiting-worker']);
    const [first] = await versionsOf(runId);
    expect(await rendered(first!)).toBe(true);
    expect(await t.tick()).toEqual(['ready']);
    await t.service.queueCorrection({ vendorId: f.vendorId, productId: f.productId, userId: f.userId, body: { layer: 'FRAME', points: [{ text: 'x y' }] } });
    expect(await t.tick()).toEqual(['failed']);
    expect(await run(runId)).toMatchObject({ status: 'READY', failure_code: 'AI_REFUSAL', rounds_used: 1, round_id: null });
    expect(await versionsOf(runId)).toHaveLength(1);
  });
});

describe('OC-10a part 8 after plan rule 32(f)/35: FRAME corrections run as PARTS on real rows', () => {
  it('rule 32(f): a product WITH a root scan: no frame layer, no scan read; a FRAME correction runs as PARTS (the revise task), ranAs PARTS, the frame not measured', async () => {
    const f = await tableProduct(true);
    const moved = structuredClone(TABLE_DRAFT) as { cylinders: Record<string, unknown>[] };
    moved.cylinders[0]!.to = { x: 220, y: 720, z: 180 };
    const t = setup({ script: [TABLE_DRAFT, revise(moved)] });
    const runId = await t.start(f);
    expect((await run(runId)).scan_asset_id).toBeNull();
    const first = await toReady(t, runId);
    // READY clears the round (CLEAR_ROUND), so the first round's tasks are not on the row any more.
    expect((await run(runId)).round_tasks).toEqual([]);
    expect(first.frame).toEqual({ schemaVersion: 1, applied: false, why: 'NO_SCAN' });
    await t.service.queueCorrection({ vendorId: f.vendorId, productId: f.productId, userId: f.userId, body: { layer: 'FRAME', points: [{ text: 'Ayaklar daha içeride', counts: { LEGS: 4 } }] } });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect((await run(runId)).round_tasks).toEqual(['revise']);
    expect(t.ai.calls.every((call) => !('schema' in call) || call.schema === undefined)).toBe(true);
    expect(t.jobs.jobs.every((job) => job.type === 'photo-model-render')).toBe(true);
    const [, second] = await versionsOf(runId);
    expect(second).toMatchObject({ layer: 'FRAME', frame: { schemaVersion: 1, applied: false, why: 'NO_SCAN', ranAs: 'PARTS' } });
    const rows = second!.checks as Row[];
    expect(rows.find((row) => row.code === 'COUNTS_UNCHECKED')).toMatchObject({ detail: { keys: ['LEGS'] } });
    expect(rows.some((row) => row.code === 'COUNT_DIFFERS')).toBe(false);
    expect(await rendered(second!)).toBe(true);
    expect(await t.tick()).toEqual(['ready']);
    const view = await t.service.view(f.vendorId, f.productId);
    expect(view.run!.versions[0]).toMatchObject({ layer: 'FRAME', ranAs: 'PARTS' });
    expect(view.run!.versions[0]!.checks.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', reason: 'NOT_MEASURED' });
    expect(JSON.stringify(view)).not.toMatch(/scan/i);
  });

  it('a FRAME correction on a run without a scan runs as PARTS: the revise task, the version says the frame guarantee did not apply', async () => {
    const f = await tableProduct(false);
    const moved = structuredClone(TABLE_DRAFT) as { cylinders: Record<string, unknown>[] };
    moved.cylinders[0]!.to = { x: 220, y: 720, z: 180 };
    const t = setup({ script: [TABLE_DRAFT, revise(moved)] });
    const runId = await t.start(f);
    const first = await toReady(t, runId);
    // No scan: no frame layer; the version records why (review of part 8, minor 7).
    expect(first.frame).toEqual({ schemaVersion: 1, applied: false, why: 'NO_SCAN' });
    await t.service.queueCorrection({ vendorId: f.vendorId, productId: f.productId, userId: f.userId, body: { layer: 'FRAME', points: [{ text: 'Ayaklar daha içeride' }] } });
    expect(await t.tick()).toEqual(['waiting-worker']);
    expect((await run(runId)).round_tasks).toEqual(['revise']);
    expect(callText(t, 1)).toContain('These corrections are about the parts');
    const [, second] = await versionsOf(runId);
    expect(second).toMatchObject({ layer: 'FRAME', frame: { schemaVersion: 1, applied: false, why: 'NO_SCAN', ranAs: 'PARTS' } });
    expect((second!.checks as Row[]).find((row) => row.code === 'CHANGED_OUTSIDE_LAYER')).toMatchObject({ level: 'OK' });
    // Review of part 8: the vendor reads that it ran as PARTS, and why the frame is not measured, as closed values.
    expect(await rendered(second!)).toBe(true);
    expect(await t.tick()).toEqual(['ready']);
    const view = await t.service.view(f.vendorId, f.productId);
    expect(view.run!.versions[0]).toMatchObject({ layer: 'FRAME', ranAs: 'PARTS' });
    expect(view.run!.versions[1]).not.toHaveProperty('ranAs');
  });

  it('review M1: a FRAME correction run as PARTS whose revise answer leaves out a frame rail: PARTS_REMOVED FAIL with the rail, source PARTS', async () => {
    const f = await tableProduct(false);
    const rail = { id: 'rail', role: 'frame', section: 'round', from: { x: 60, y: 300, z: 60 }, to: { x: 60, y: 300, z: 930 }, radiusFrom: 10, radiusTo: 10, material: 'steel', mirror: 'x', repeat: { count: 1, step: { x: 0, y: 0, z: 0 } } };
    const railed = { ...structuredClone(TABLE_DRAFT), cylinders: [...(TABLE_DRAFT.cylinders as unknown[]), rail] };
    const t = setup({ script: [railed, revise(TABLE_DRAFT)] });
    const runId = await t.start(f);
    await toReady(t, runId);
    await t.service.queueCorrection({ vendorId: f.vendorId, productId: f.productId, userId: f.userId, body: { layer: 'FRAME', points: [{ text: 'Ayaklar daha içeride' }] } });
    expect(await t.tick()).toEqual(['waiting-worker']);
    const [, second] = await versionsOf(runId);
    expect((second!.checks as Row[]).find((row) => row.code === 'PARTS_REMOVED')).toMatchObject({ level: 'FAIL', detail: { parts: ['rail'] } });
    expect(await rendered(second!)).toBe(true);
    expect(await t.tick()).toEqual(['ready']);
    expect((await t.service.view(f.vendorId, f.productId)).run!.versions[0]!.checks.find((row) => row.code === 'PARTS_REMOVED')).toMatchObject({ level: 'FAIL', action: 'CORRECT', sources: ['PARTS'] });
  });
});
