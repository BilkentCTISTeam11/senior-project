/**
 * OC-10a part 2b against a real PostgreSQL: the four photo-model tables (migration 20261214160300_photo_model_runs) and
 * their stores. Real SQL through the real stores; no runner, no worker, no storage, no network, no Redis, no AppModule, no
 * model call. Covered: every CHECK and unique index, the delete rules, the claim under concurrency (row lease, SKIP
 * LOCKED), a whole round, the write-once trigger of versions, the worker's write-once guard and deadline, the one waiting
 * rule, corrections and answers, the caps over all runs of a product (spend read from ai_calls), the purge in its two
 * phases (cancel, evidence expiry, product and vendor deletion, the grace before files go), and the cases of the database
 * review (a lease lost inside recordVersion, starts given back, the bound on a round's calls, a failed ANSWER round,
 * vendor scoping, the accept fields).
 *
 * Runs only against a disposable local database named in PHOTO_MODEL_DB_CHECK_DATABASE (and equal to DATABASE_URL's),
 * migrated to head, never one of the shared development databases:
 *   PHOTO_MODEL_DB_CHECK_DATABASE=oc10a_tmp_xxxx DATABASE_URL=postgresql://…@localhost:5432/oc10a_tmp_xxxx \
 *     pnpm --filter @keyif/api test:photo-model-db:reviewed
 * It needs the table photo_model_runs to hold no run that the runner could claim (a fresh disposable database has none):
 * the claim takes the oldest due run of the whole table. It creates its own users, plan, vendors, products, sets and
 * ledger rows and deletes them afterwards.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfigService } from '../src/config/app-config.service';
import { Prisma } from '../src/generated/prisma/client';
import { NoCharge, PhotoModelCreditsExhausted, type PhotoModelCharge, type PhotoModelChargeRequest } from '../src/photo-model/charge';
import { parseCorrectionRound } from '../src/photo-model/correction';
import { PhotoModelRoundStore } from '../src/photo-model/round-store';
import { PhotoModelRunStore, type ClaimedRun, type NewVersion, type PhotoModelDb } from '../src/photo-model/run-store';
import { PHOTO_MODEL_VIEWS, photoModelGlbKey, photoModelRenderKey } from '../src/photo-model/storage-keys';
import { PrismaService } from '../src/prisma/prisma.service';

const SHARED = ['keyif', 'keyif_mobile', 'keyif_mobile_e2e', 'keyif_editor', 'keyif_catalog', 'keyif_catalog_e2e', 'postgres'];
const tag = randomUUID().slice(0, 8);
const application = `oc10a-2b-db-check-${tag}`;
/** Marks this check's ledger rows (ai_calls.model), so they can be removed afterwards. */
const LEDGER_MODEL = `oc10a-2b-check-${tag}`;
const SHA = 'ab'.repeat(32);
const FAR = '2099-01-01T00:00:00';
const PAST = '2000-01-01T00:00:00';
const caps = { maxRounds: 6, productBudgetMicroUsd: 6_000_000n };
/**
 * Ends a set now. Truncated to the millisecond: `expires_at` is TIMESTAMP(3), and a plain now() can round UP to a moment that
 * the next statement's now() has not reached yet, so the set would still read as live for a fraction of a millisecond.
 */
const EXPIRED_NOW = `LEAST(expires_at, date_trunc('milliseconds', now()))`;

let observer: pg.Client;
const pools: PrismaService[] = [];
const stores: { runs: PhotoModelRunStore; rounds: PhotoModelRoundStore }[] = [];
let runs: PhotoModelRunStore;
let rounds: PhotoModelRoundStore;
let categoryId: string;
const ids = { plan: randomUUID(), admin: randomUUID(), users: [] as string[], vendors: [] as string[], products: [] as string[], sets: [] as string[], runs: [] as string[] };

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const q = async (text: string, values: unknown[] = []): Promise<Row[]> => (await observer.query(text, values)).rows;
const one = async (text: string, values: unknown[] = []): Promise<Row> => (await q(text, values))[0]!;

/** A vendor of its own (the day caps count per vendor): its owner user and the profile. */
async function vendor(): Promise<{ vendorId: string; userId: string }> {
  const userId = randomUUID();
  const vendorId = randomUUID();
  ids.users.push(userId);
  ids.vendors.push(vendorId);
  await q(`INSERT INTO users(id, email, password_hash, role, name, updated_at) VALUES ($1, $2, 'x', 'VENDOR_USER', 'OC-10a 2b', now())`, [userId, `oc10a2b-${userId}@test.local`]);
  await q(`INSERT INTO vendor_profiles(id, user_id, company_name, slug, tax_id, plan_id, status, updated_at) VALUES ($1, $2, 'OC-10a 2b', $3, '1', $4, 'APPROVED', now())`,
    [vendorId, userId, `oc10a2b-${vendorId}`, ids.plan]);
  return { vendorId, userId };
}
async function product(vendorId: string): Promise<string> {
  const id = randomUUID();
  ids.products.push(id);
  await q(`INSERT INTO products(id, vendor_id, category_id, name, slug, price, width, depth, height, kind, status, updated_at)
    VALUES ($1, $2, $3, 'OC-10a 2b fixture', $4, 1, 1, 1, 1, 'OBJECT', 'DRAFT', now())`, [id, vendorId, categoryId, `oc10a2b-${id}`]);
  return id;
}
/** A live PRODUCT_PHOTOS set of the product, as part 2a stores it (three photos; no objects are needed here). */
async function photoSet(vendorId: string, productId: string, userId: string, purpose = 'PRODUCT_PHOTOS'): Promise<string> {
  const id = randomUUID();
  ids.sets.push(id);
  const product = purpose === 'PRODUCT_PHOTOS';
  const assetId = product ? null : await scan(productId);
  await q(`INSERT INTO capture_evidence(id, vendor_id, product_id, asset_id, uploaded_by_id, purpose, frame_count, slots, consent_version, created_at, expires_at)
    VALUES ($1, $2, $3, $4, $5, $6::"CaptureEvidencePurpose", 3, $7::jsonb, 2, date_trunc('milliseconds', LOCALTIMESTAMP), date_trunc('milliseconds', LOCALTIMESTAMP) + interval '30 days')`,
  [id, vendorId, productId, assetId, userId, purpose, product ? '["FRONT","DIAGONAL_LEFT","SIDE"]' : '[]']);
  return id;
}
async function scan(productId: string, status = 'ADMIN_REVIEW'): Promise<string> {
  const id = randomUUID();
  await q(`INSERT INTO assets_3d(id, product_id, tier, source_format, status, version, updated_at)
    VALUES ($1, $2, 'TIER3_VENDOR_SCAN', 'GLB', $3, (SELECT coalesce(max(version), 0) + 1 FROM assets_3d WHERE product_id = $2), now())`, [id, productId, status]);
  return id;
}
/** A vendor, a product and its live photo set. */
async function fixture(): Promise<{ vendorId: string; userId: string; productId: string; evidenceId: string }> {
  const owner = await vendor();
  const productId = await product(owner.vendorId);
  return { ...owner, productId, evidenceId: await photoSet(owner.vendorId, productId, owner.userId) };
}
const enrolInput = (f: { vendorId: string; userId: string; productId: string; evidenceId: string }, scanAssetId: string | null = null) =>
  ({ productId: f.productId, vendorId: f.vendorId, evidenceId: f.evidenceId, startedById: f.userId, scanAssetId, promptVersion: 'pm-test', caps });
/** Enrols through the store and returns the run's id. */
async function enrolled(f: Awaited<ReturnType<typeof fixture>>, scanAssetId: string | null = null): Promise<string> {
  const outcome = await runs.enrol(enrolInput(f, scanAssetId));
  if (outcome.kind !== 'INSERTED') throw new Error(`enrol: ${outcome.kind}`);
  ids.runs.push(outcome.id);
  return outcome.id;
}
const run = (id: string) => one(`SELECT *, lease_until > now() AS leased, purge_due_at <= now() AS purge_due, resume_at > now() AS resumes_later FROM photo_model_runs WHERE id = $1`, [id]);
const versionRow = (id: string) => one('SELECT * FROM photo_model_versions WHERE id = $1', [id]);
const count = async (table: string, where: string, values: unknown[]) => (await one(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, values)).n as number;

/** A raw insert of a run, valid unless `over` breaks it: for the constraint cases. Returns the id. */
async function insertRun(f: { vendorId: string; productId: string; evidenceId: string }, over: Row = {}): Promise<string> {
  const id = (over.id as string | undefined) ?? randomUUID();
  const row: Row = {
    id, product_id: f.productId, vendor_id: f.vendorId, evidence_id: f.evidenceId, status: 'PENDING', step: 'PREPARE', prompt_version: 'pm-test',
    operation_id: `pm-${id}`, round_id: randomUUID(), round_origin: 'FIRST', purge_due_at: FAR, ...over,
  };
  const columns = Object.keys(row);
  await q(`INSERT INTO photo_model_runs (${columns.join(', ')}) VALUES (${columns.map((_column, index) => `$${index + 1}`).join(', ')})`, columns.map((column) => row[column]));
  ids.runs.push(id);
  return id;
}
/** The columns of a run in READY (no round, no lease), for raw inserts and updates. */
const IDLE = { status: 'READY', step: 'READY', round_id: null, round_origin: null };
const ENDED = { ...IDLE, status: 'CANCELLED', failure_code: 'CANCELLED_BY_VENDOR', finished_at: PAST };
const setRun = (id: string, change: Row) => {
  const columns = Object.keys(change);
  return q(`UPDATE photo_model_runs SET ${columns.map((column, index) => `${column} = $${index + 2}`).join(', ')} WHERE id = $1`, [id, ...columns.map((column) => change[column])]);
};
async function insertVersion(runId: string, over: Row = {}): Promise<string> {
  const id = randomUUID();
  const row: Row = {
    id, run_id: runId, n: 1, round_id: randomUUID(), origin: 'FIRST', draft: '{}', build_report: '{}', checks: '[]', frame_shas: JSON.stringify([SHA, SHA, SHA]),
    status: 'RENDERING', ...over,
  };
  const columns = Object.keys(row);
  await q(`INSERT INTO photo_model_versions (${columns.join(', ')}) VALUES (${columns.map((_column, index) => `$${index + 1}`).join(', ')})`, columns.map((column) => row[column]));
  return id;
}
const setVersion = (id: string, change: Row) => {
  const columns = Object.keys(change);
  return q(`UPDATE photo_model_versions SET ${columns.map((column, index) => `${column} = $${index + 2}`).join(', ')} WHERE id = $1`, [id, ...columns.map((column) => change[column])]);
};
const newVersion = (over: Partial<NewVersion> = {}): NewVersion => ({
  draft: { boxes: [{ id: 'seat' }] }, frame: null, buildReport: { issues: [] }, checks: [{ code: 'DETAIL_UNCHECKED', layer: 'detail', status: 'UNCHECKED', params: {} }],
  frameShas: [SHA, SHA, SHA], renderDeadlineSeconds: 360, ...over,
});
const rendersOf = (runId: string, n: number) => PHOTO_MODEL_VIEWS.map((view) => ({ view, key: photoModelRenderKey(runId, n, SHA, view), bytes: 400_000 }));
/** The claim must return this run: the table holds no other due run (asserted in beforeAll and kept so by every test). */
async function claimOf(runId: string, store = runs): Promise<ClaimedRun> {
  const claimed = await store.claim();
  expect(claimed?.id).toBe(runId);
  return claimed!;
}
/** Takes a freshly enrolled run through its first round to READY with one rendered version; returns the version's id. */
async function firstVersion(runId: string, over: Partial<NewVersion> = {}): Promise<string> {
  const claimed = await claimOf(runId);
  expect(await runs.advance(claimed, 'DRAFT')).toBe(true);
  expect(await runs.noteCall({ ...claimed, step: 'DRAFT' }, 'FIRST', 'draft')).toEqual({ kind: 'NOTED', started: ['draft'] });
  expect(await runs.advance({ ...claimed, step: 'DRAFT' }, 'BUILD', { draft: { boxes: [] } })).toBe(true);
  const made = await runs.recordVersion({ ...claimed, step: 'BUILD' }, newVersion(over));
  expect(made).not.toBeNull();
  return renderAndFinish(runId, made!.id, made!.n);
}
async function renderAndFinish(runId: string, versionId: string, n: number, tries = 1): Promise<string> {
  expect(await runs.recordRenderResult({ versionId, runId, n, tries, glbKey: photoModelGlbKey(runId, n, SHA), renders: rendersOf(runId, n), validation: { ok: true } })).toBe(true);
  const back = await claimOf(runId);
  expect(back.worker).toMatchObject({ done: true, failureCode: null });
  expect(await runs.finishRound(back)).toBe(versionId);
  return versionId;
}
/** A parsed correction round of `count` PARTS points on a version, the first with a render mark and a stated count. */
const correction = (versionId: string, count = 2) => {
  const parsed = parseCorrectionRound({
    layer: 'PARTS',
    points: Array.from({ length: count }, (_unused, index) => ({
      text: `Arka ayak ${index} daha kısa`, photo: { index: 1, rect: { x: 0.1, y: 0.1, w: 0.3, h: 0.3 } },
      render: index === 0 ? { versionId, view: 'front_left', rect: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 } } : null, counts: index === 0 ? { LEGS: 3 } : null,
    })),
  }, { frameCount: 3 });
  if (!parsed.ok) throw new Error(parsed.code);
  return { origin: 'CORRECTION' as const, layer: parsed.layer, baseVersionId: versionId, points: parsed.points };
};
const ledger = (runId: string, costMicroUsd: number, outcome = 'ok') => q(
  `INSERT INTO ai_calls(id, operation_id, feature, model, outcome, duration_ms, pricing_version, cost_micro_usd) VALUES ($1, $2, 'capture-build', $3, $4, 1000, 'test', $5)`,
  [randomUUID(), `pm-${runId}`, LEDGER_MODEL, outcome, costMicroUsd]);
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
  // The claim takes the oldest due run of the whole table: a foreign one would make every claim case meaningless.
  expect((await one(`SELECT count(*)::int AS n FROM photo_model_runs WHERE status IN ('PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_BUDGET')`)).n).toBe(0);

  categoryId = (await one(`SELECT c.id FROM categories c WHERE NOT EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = c.id)
    AND EXISTS (SELECT 1 FROM category_placement_rules r WHERE r.category_id = c.id) ORDER BY c.slug LIMIT 1`)).id;
  await q(`INSERT INTO plan_definitions(id, audience, code, name) VALUES ($1, 'VENDOR', $2, 'OC-10a 2b')`, [ids.plan, `oc10a2b_${tag}`]);
  await q(`INSERT INTO users(id, email, password_hash, role, name, updated_at) VALUES ($1, $2, 'x', 'ADMIN', 'OC-10a 2b admin', now())`, [ids.admin, `oc10a2b-admin-${tag}@test.local`]);

  const config = { get: () => url.href, isProduction: true, isTest: true } as unknown as AppConfigService;
  for (let i = 0; i < 3; i++) {
    const prisma = new PrismaService(config);
    await prisma.$connect();
    pools.push(prisma);
    const runStore = new PhotoModelRunStore(prisma, new NoCharge());
    stores.push({ runs: runStore, rounds: new PhotoModelRoundStore(prisma, runStore) });
  }
  ({ runs, rounds } = stores[0]!);
});

/**
 * Every test starts without a run of this check: the claim and the purge's claim take the oldest due run of the whole
 * table, so a run an earlier test left behind would be taken instead of the test's own.
 */
beforeEach(async () => {
  await q('DELETE FROM photo_model_runs WHERE id = ANY($1::text[])', [ids.runs]);
});

afterAll(async () => {
  for (const prisma of pools) await prisma.$disconnect().catch(() => undefined);
  if (!observer) return;
  await observer.query('ROLLBACK').catch(() => undefined);
  await q('DELETE FROM ai_calls WHERE model = $1', [LEDGER_MODEL]);
  await q('DELETE FROM photo_model_runs WHERE id = ANY($1::text[]) OR vendor_id = ANY($2::text[]) OR product_id = ANY($3::text[])', [ids.runs, ids.vendors, ids.products]);
  await q('DELETE FROM capture_evidence WHERE id = ANY($1::text[])', [ids.sets]);
  await q('DELETE FROM products WHERE id = ANY($1::text[])', [ids.products]);
  await q('DELETE FROM vendor_profiles WHERE id = ANY($1::text[])', [ids.vendors]);
  await q('DELETE FROM plan_definitions WHERE id = $1', [ids.plan]);
  await q('DELETE FROM users WHERE id = ANY($1::text[])', [[...ids.users, ids.admin]]);
  const left = (await one(`SELECT (SELECT count(*)::int FROM photo_model_runs WHERE id = ANY($1::text[])) + (SELECT count(*)::int FROM products WHERE id = ANY($2::text[]))
    + (SELECT count(*)::int FROM ai_calls WHERE model = $3) AS n`, [ids.runs, ids.products, LEDGER_MODEL])).n;
  await observer.end();
  expect(left).toBe(0);
});

describe('OC-10a part 2b: constraints of photo_model_runs', () => {
  it('a run inserted as the store inserts it satisfies every CHECK; the id is a UUID and the operation id is pm-<id>', async () => {
    const f = await fixture();
    await expect(insertRun(f, { id: 'run-1', operation_id: 'pm-run-1' })).rejects.toMatchObject({ constraint: 'photo_model_runs_id_check' });
    const id = randomUUID();
    await expect(insertRun(f, { id, operation_id: `judge-${id}` })).rejects.toMatchObject({ constraint: 'photo_model_runs_operation_id_check' });
    await expect(insertRun(f, { id, operation_id: `pm-${randomUUID()}` })).rejects.toMatchObject({ constraint: 'photo_model_runs_operation_id_check' });
    await expect(insertRun(f)).resolves.toBeDefined();
  });

  it('statuses and steps are closed lists; the step READY belongs to the idle statuses', async () => {
    const f = await fixture();
    // Each case breaks one CHECK only (PostgreSQL reports the first violated one by name): an unknown status is not a working one, so it has no round.
    await expect(insertRun(f, { status: 'DONE', step: 'BUILD', round_id: null, round_origin: null })).rejects.toMatchObject({ constraint: 'photo_model_runs_status_check' });
    await expect(insertRun(f, { step: 'REVIEW' })).rejects.toMatchObject({ constraint: 'photo_model_runs_step_check' });
    await expect(insertRun(f, { step: 'READY' })).rejects.toMatchObject({ constraint: 'photo_model_runs_step_ready_check' });
    await expect(insertRun(f, { ...IDLE, step: 'BUILD' })).rejects.toMatchObject({ constraint: 'photo_model_runs_step_ready_check' });
    // An ended run keeps the step it ended at.
    await expect(insertRun(f, { ...ENDED, step: 'BUILD' })).resolves.toBeDefined();
    await expect(insertRun(f, IDLE)).resolves.toBeDefined();
  });

  it('the one waiting rule: a run waits for the vendor only at the size question', async () => {
    const f = await fixture();
    for (const step of ['PREPARE', 'SCAN_MEASURE', 'DRAFT', 'REVISE', 'BUILD', 'FIX', 'FRAME', 'RENDER']) {
      await expect(insertRun(f, { status: 'WAITING_VENDOR', step })).rejects.toMatchObject({ constraint: 'photo_model_runs_waiting_vendor_check' });
    }
    await expect(insertRun(f, { status: 'WAITING_VENDOR', step: 'SIZE_QUESTION' })).resolves.toBeDefined();
  });

  it('review B4: a run that waits for the worker has a deadline, a try of 1 or 2, and is at a worker step', async () => {
    const f = await fixture();
    const waiting = { status: 'WAITING_WORKER', step: 'RENDER', worker_deadline_at: FAR, worker_tries: 1 };
    await expect(insertRun(f, { ...waiting, worker_deadline_at: null })).rejects.toMatchObject({ constraint: 'photo_model_runs_waiting_worker_check' });
    await expect(insertRun(f, { ...waiting, worker_tries: 0 })).rejects.toMatchObject({ constraint: 'photo_model_runs_waiting_worker_check' });
    await expect(insertRun(f, { ...waiting, worker_tries: 3 })).rejects.toMatchObject({ constraint: 'photo_model_runs_waiting_worker_check' });
    await expect(insertRun(f, { ...waiting, step: 'BUILD' })).rejects.toMatchObject({ constraint: 'photo_model_runs_waiting_worker_check' });
    await expect(insertRun(f, { worker_tries: -1 })).rejects.toMatchObject({ constraint: 'photo_model_runs_waiting_worker_check' });
    const id = await insertRun(f, { ...waiting, step: 'SCAN_MEASURE', worker_tries: 2 });
    expect((await run(id)).status).toBe('WAITING_WORKER');
  });

  it('a budget wait has its date; the lease exists exactly while RUNNING; a step is claimed at most three times', async () => {
    const f = await fixture();
    await expect(insertRun(f, { status: 'WAITING_BUDGET' })).rejects.toMatchObject({ constraint: 'photo_model_runs_waiting_budget_check' });
    await expect(insertRun(f, { resume_at: FAR })).rejects.toMatchObject({ constraint: 'photo_model_runs_waiting_budget_check' });
    await expect(insertRun(f, { status: 'RUNNING' })).rejects.toMatchObject({ constraint: 'photo_model_runs_lease_check' });
    await expect(insertRun(f, { status: 'RUNNING', lease_token: 't' })).rejects.toMatchObject({ constraint: 'photo_model_runs_lease_check' });
    await expect(insertRun(f, { lease_token: 't', lease_until: FAR })).rejects.toMatchObject({ constraint: 'photo_model_runs_lease_check' });
    await expect(insertRun(f, { attempts: 4 })).rejects.toMatchObject({ constraint: 'photo_model_runs_attempts_check' });
    await expect(insertRun(f, { attempts: -1 })).rejects.toMatchObject({ constraint: 'photo_model_runs_attempts_check' });
    await expect(insertRun(f, { status: 'WAITING_BUDGET', resume_at: FAR })).resolves.toBeDefined();
  });

  it('review M8: a round exactly while the run is working, in one slot; a layer exactly for a correction; a base for every round but the first', async () => {
    const f = await fixture();
    // A round's base is a version that exists (foreign key); the cases below break the CHECK before that is looked at.
    const base = await insertVersion(await insertRun(await fixture(), IDLE));
    await expect(insertRun(f, { round_id: null, round_origin: null })).rejects.toMatchObject({ constraint: 'photo_model_runs_round_check' });
    await expect(insertRun(f, { ...IDLE, round_id: randomUUID(), round_origin: 'FIRST' })).rejects.toMatchObject({ constraint: 'photo_model_runs_round_check' });
    await expect(insertRun(f, { round_origin: null })).rejects.toMatchObject({ constraint: 'photo_model_runs_round_check' });
    await expect(insertRun(f, { round_origin: 'REVIEW' })).rejects.toMatchObject({ constraint: 'photo_model_runs_round_check' });
    await expect(insertRun(f, { round_origin: 'CORRECTION', round_base_version_id: base })).rejects.toMatchObject({ constraint: 'photo_model_runs_round_check' });
    await expect(insertRun(f, { round_origin: 'CORRECTION', round_layer: 'DETAIL', round_base_version_id: base })).rejects.toMatchObject({ constraint: 'photo_model_runs_round_check' });
    await expect(insertRun(f, { round_origin: 'ANSWER', round_layer: 'PARTS', round_base_version_id: base })).rejects.toMatchObject({ constraint: 'photo_model_runs_round_check' });
    await expect(insertRun(f, { round_origin: 'PHOTOS_ADDED' })).rejects.toMatchObject({ constraint: 'photo_model_runs_round_check' });
    await expect(insertRun(f, { round_base_version_id: base })).rejects.toMatchObject({ constraint: 'photo_model_runs_round_check' });
    await expect(insertRun(f, { round_tasks: JSON.stringify(Array.from({ length: 11 }, () => 'draft')) })).rejects.toMatchObject({ constraint: 'photo_model_runs_round_tasks_check' });
    await expect(insertRun(f, { round_tasks: '{"draft":1}' })).rejects.toMatchObject({ constraint: 'photo_model_runs_round_tasks_check' });
    await expect(insertRun(f, { work: '[1]' })).rejects.toMatchObject({ constraint: 'photo_model_runs_json_check' });
    await expect(insertRun(f, { scan_measure: '"x"' })).rejects.toMatchObject({ constraint: 'photo_model_runs_json_check' });
    await expect(insertRun(f, { round_origin: 'CORRECTION', round_layer: 'FRAME', round_base_version_id: base, round_tasks: '["frame","frameFix"]' })).resolves.toBeDefined();
  });

  it('an ended run has its end time and a code; only an ended run is purged; the forgiven rounds never exceed the used', async () => {
    const f = await fixture();
    await expect(insertRun(f, { ...ENDED, finished_at: null })).rejects.toMatchObject({ constraint: 'photo_model_runs_finished_check' });
    await expect(insertRun(f, { finished_at: PAST })).rejects.toMatchObject({ constraint: 'photo_model_runs_finished_check' });
    await expect(insertRun(f, { ...ENDED, failure_code: null })).rejects.toMatchObject({ constraint: 'photo_model_runs_failure_code_check' });
    await expect(insertRun(f, { failure_code: 'timed out' })).rejects.toMatchObject({ constraint: 'photo_model_runs_failure_code_check' });
    await expect(insertRun(f, { worker_failure_code: 'x' })).rejects.toMatchObject({ constraint: 'photo_model_runs_failure_code_check' });
    await expect(insertRun(f, { ...IDLE, purged_at: PAST })).rejects.toMatchObject({ constraint: 'photo_model_runs_purged_check' });
    await expect(insertRun(f, { ...IDLE, rounds_used: 1, rounds_forgiven: 2 })).rejects.toMatchObject({ constraint: 'photo_model_runs_rounds_check' });
    await expect(insertRun(f, { ...IDLE, spend_forgiven_micro_usd: -1 })).rejects.toMatchObject({ constraint: 'photo_model_runs_rounds_check' });
    await expect(insertRun(f, { ...ENDED, purged_at: PAST, rounds_used: 2, rounds_forgiven: 2 })).resolves.toBeDefined();
  });

  it('D10: one live run per product, in any live status; ended runs do not count; another product is free', async () => {
    const f = await fixture();
    const first = await insertRun(f, IDLE);
    for (const live of [{}, { status: 'WAITING_VENDOR', step: 'SIZE_QUESTION' }, { ...IDLE, status: 'ACCEPTED' }]) {
      await expect(insertRun(f, live)).rejects.toMatchObject({ constraint: 'photo_model_runs_live_product_key' });
    }
    await expect(insertRun(f, ENDED)).resolves.toBeDefined();
    await expect(insertRun(f, { ...ENDED, status: 'EXPIRED', failure_code: 'PURGE_DUE' })).resolves.toBeDefined();
    await setRun(first, ENDED);
    await expect(insertRun(f, IDLE)).resolves.toBeDefined();
    // A second product of the same vendor has its own live run.
    const other = await product(f.vendorId);
    await expect(insertRun({ ...f, productId: other, evidenceId: await photoSet(f.vendorId, other, f.userId) }, IDLE)).resolves.toBeDefined();
  });

  it('the delete rules are the ones the purge relies on', async () => {
    const rules = await q(`SELECT conname, confdeltype FROM pg_constraint WHERE contype = 'f' AND conrelid::regclass::text LIKE 'photo_model_%' ORDER BY conname`);
    // Review of part 10: no delete rule of the accept rows is CASCADE (see below).
    expect(rules.filter((rule) => String(rule.conname).startsWith('photo_model_accepts_') && rule.confdeltype !== 'n')).toEqual([]);
    const NULLED = 'n', CASCADE = 'c', NO_ACTION = 'a';
    expect(Object.fromEntries(rules.map((rule) => [rule.conname, rule.confdeltype]))).toEqual({
      photo_model_runs_product_id_fkey: NULLED, photo_model_runs_vendor_id_fkey: NULLED, photo_model_runs_evidence_id_fkey: NULLED,
      photo_model_runs_started_by_id_fkey: NULLED, photo_model_runs_scan_asset_id_fkey: NULLED,
      // A round names the version it starts from; a run and its versions go together, so the rule never fires alone.
      photo_model_runs_round_base_version_id_fkey: NO_ACTION,
      // OC-36: a vendor's failed rounds are counts of its day only; they go with the vendor.
      photo_model_round_failures_vendor_id_fkey: CASCADE,
      photo_model_notices_run_id_fkey: CASCADE,
      photo_model_notices_asked_by_id_fkey: NULLED,
      photo_model_versions_run_id_fkey: CASCADE, photo_model_versions_parent_version_id_fkey: NO_ACTION, photo_model_versions_asset_id_fkey: NULLED,
      photo_model_versions_accepted_by_id_fkey: NULLED,
      photo_model_corrections_run_id_fkey: CASCADE, photo_model_corrections_base_version_id_fkey: CASCADE, photo_model_corrections_created_by_id_fkey: NULLED,
      photo_model_questions_run_id_fkey: CASCADE, photo_model_questions_version_id_fkey: CASCADE, photo_model_questions_answered_by_id_fkey: NULLED,
      // Review of part 10: an accept row names photo-derived files (its raw copy, the asset's processed files) until the
      // accept sweep has deleted them, so nothing that is deleted may take the row with it:
      // the product (a hard delete): the raw key still holds the product's id, and the sweep deletes the files of such a row;
      photo_model_accepts_product_id_fkey: NULLED,
      // the run (deleted after its purge with its product gone): the row keeps the asset's record and its files' keys;
      photo_model_accepts_run_id_fkey: NULLED,
      // the version (goes with its run): as the run;
      photo_model_accepts_version_id_fkey: NULLED,
      // the asset: `asset_ref` keeps its id for `products/<id>/assets/<asset_ref>.*`, and the sweep deletes them;
      photo_model_accepts_asset_id_fkey: NULLED,
      // the accepting user (account deletion): the record keeps `acceptance`, which names the user's id only as text.
      photo_model_accepts_accepted_by_id_fkey: NULLED,
    });
  });

  it('plan rule 21: no column of the four tables is a score', async () => {
    const columns = await q(`SELECT table_name, column_name FROM information_schema.columns WHERE table_name LIKE 'photo_model_%'`);
    expect(columns.length).toBeGreaterThan(80);
    expect(columns.filter((column) => /score|rank|best|rating/.test(column.column_name))).toEqual([]);
  });
});

describe('OC-10a part 2b: enrolment', () => {
  it('a run is enrolled PENDING with its first round and the set\'s expiry as its purge date; a second one is a conflict', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const row = await run(id);
    expect(row).toMatchObject({
      status: 'PENDING', step: 'PREPARE', product_id: f.productId, vendor_id: f.vendorId, evidence_id: f.evidenceId, started_by_id: f.userId, round_origin: 'FIRST',
      round_layer: null, round_base_version_id: null, round_tasks: [], operation_id: `pm-${id}`, attempts: 0, rounds_used: 0, lease_token: null, purge_due: false,
    });
    expect((await one('SELECT (SELECT expires_at FROM capture_evidence WHERE id = $1) = (SELECT purge_due_at FROM photo_model_runs WHERE id = $2) AS same', [f.evidenceId, id])).same).toBe(true);
    expect(await runs.enrol(enrolInput(f))).toEqual({ kind: 'CONFLICT' });
    expect((await runs.liveRunOfProductUnscoped(f.productId))?.id).toBe(id);
    expect((await runs.latestRunForVendor(f.vendorId, f.productId))?.id).toBe(id);
    expect(await runs.latestRunForVendor(randomUUID(), f.productId)).toBeNull();
  });

  it('only the product\'s live PRODUCT_PHOTOS set starts a run: not a scan set, another product\'s set, another vendor, or an ended set', async () => {
    const f = await fixture();
    const scanSet = await photoSet(f.vendorId, f.productId, f.userId, 'SCAN_FRAMES');
    expect(await runs.enrol({ ...enrolInput(f), evidenceId: scanSet })).toEqual({ kind: 'NO_SET' });
    const other = await fixture();
    expect(await runs.enrol({ ...enrolInput(f), evidenceId: other.evidenceId })).toEqual({ kind: 'NO_SET' });
    expect(await runs.enrol({ ...enrolInput(f), vendorId: other.vendorId })).toEqual({ kind: 'NO_PRODUCT' });
    await q(`UPDATE capture_evidence SET expires_at = ${EXPIRED_NOW} WHERE id = $1`, [f.evidenceId]);
    expect(await runs.enrol(enrolInput(f))).toEqual({ kind: 'NO_SET' });
    expect(await count('photo_model_runs', 'product_id = $1', [f.productId])).toBe(0);
  });

  it('D11: three new runs per product and ten per vendor in a UTC day, whatever became of them', async () => {
    const f = await fixture();
    for (let i = 0; i < 3; i++) expect(await runs.cancelUnscoped({ runId: await enrolled(f) }, 'CANCELLED_BY_VENDOR')).toHaveLength(1);
    expect(await runs.enrol(enrolInput(f))).toEqual({ kind: 'DAY_CAPPED' });
    // Seven more runs of other products of the vendor reach ten; the eleventh is refused, another vendor is not.
    for (let i = 0; i < 7; i++) {
      const productId = await product(f.vendorId);
      await enrolled({ ...f, productId, evidenceId: await photoSet(f.vendorId, productId, f.userId) });
    }
    const eleventh = await product(f.vendorId);
    expect(await runs.enrol(enrolInput({ ...f, productId: eleventh, evidenceId: await photoSet(f.vendorId, eleventh, f.userId) }))).toEqual({ kind: 'DAY_CAPPED' });
    await enrolled(await fixture());
  });

  describe('OC-36: a vendor\'s day', () => {
    const daily = { ...caps, vendorDailyBudgetMicroUsd: 10_000_000n };
    const another = async (f: Awaited<ReturnType<typeof fixture>>) => { const productId = await product(f.vendorId); return { ...f, productId, evidenceId: await photoSet(f.vendorId, productId, f.userId) }; };
    const start = async (f: Awaited<ReturnType<typeof fixture>>, store = runs) => {
      const outcome = await store.enrol({ ...enrolInput(f), caps: daily, engine: 'DETAILED' });
      if (outcome.kind === 'INSERTED') ids.runs.push(outcome.id);
      return outcome;
    };
    /** Takes the vendor's runs out of the claim queue before the check goes on with another vendor. */
    const park = (owner: { vendorId: string }) => q('DELETE FROM photo_model_runs WHERE vendor_id = $1', [owner.vendorId]);
    const spend = (vendorId: string, operationId: string, usd: number, day = 'now()') => q(
      `INSERT INTO ai_calls(id, operation_id, feature, model, outcome, duration_ms, pricing_version, cost_micro_usd, vendor_id, created_at) VALUES ($1, $2, 'capture-build', $3, 'ok', 1, 'test', $4, $5, ${day})`,
      [randomUUID(), operationId, LEDGER_MODEL, usd * 1_000_000, vendorId]);

    it('three rounds that failed after a paid call pause new starts and corrections until the next UTC day; an unpaid failure is not counted', async () => {
      const f = await fixture();
      const idle = await fixture();
      const failOne = async (calls: number) => {
        const started = await start(await another(f));
        if (started.kind !== 'INSERTED') throw new Error(started.kind);
        const claimed = await claimOf(started.id);
        await setRun(started.id, { round_calls: calls });
        expect(await runs.failRound(claimed, 'AI_PROVIDER_REQUEST')).toBe(true);
      };
      await failOne(0);
      for (let i = 0; i < 3; i++) await failOne(1);
      expect(await count('photo_model_round_failures', 'vendor_id = $1', [f.vendorId])).toBe(3);
      expect(await start(await another(f))).toEqual({ kind: 'DAY_PAUSED', reason: 'FAILURES' });
      expect((await start(idle)).kind).toBe('INSERTED');
      await q(`UPDATE photo_model_round_failures SET created_at = created_at - interval '1 day' WHERE vendor_id = $1`, [f.vendorId]);
      expect((await start(await another(f))).kind).toBe('INSERTED');
    });

    it('the daily ceiling holds the reserves of rounds under way: three detailed starts at once fit under 10 USD, the fourth does not', async () => {
      const f = await fixture();
      const products = [f, await another(f), await another(f), await another(f)];
      const outcomes = await Promise.all(products.map((item, index) => start(item, stores[index % stores.length]!.runs)));
      expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['DAY_PAUSED', 'INSERTED', 'INSERTED', 'INSERTED']);
      // What a first round already cost comes off its reserve, and counts in the day.
      const [run1] = ids.runs.slice(-3);
      await spend(f.vendorId, `pm-${run1}`, 1.8);
      expect(await start(await another(f))).toEqual({ kind: 'DAY_PAUSED', reason: 'SPEND' });
    });

    it('the classifier\'s cost (another feature, the run\'s operation id) counts; a pre-check of a shoot does not', async () => {
      const f = await fixture();
      const book = (operationId: string) => q(
        `INSERT INTO ai_calls(id, operation_id, feature, model, outcome, duration_ms, pricing_version, cost_micro_usd, vendor_id) VALUES ($1, $2, 'capture-precheck', $3, 'ok', 1, 'test', 7000000, $4)`,
        [randomUUID(), operationId, LEDGER_MODEL, f.vendorId]);
      await book('precheck-1');
      expect((await start(f)).kind).toBe('INSERTED');
      await park(f);
      await book('pm-other-run');
      expect(await start(await another(f))).toEqual({ kind: 'DAY_PAUSED', reason: 'SPEND' });
    });

    it('yesterday\'s cost is not today\'s; 0 is no ceiling; a correction is asked too', async () => {
      const f = await fixture();
      await spend(f.vendorId, 'pm-x', 9, `now() - interval '1 day'`);
      expect((await start(f)).kind).toBe('INSERTED');
      await park(f);
      const g = await fixture();
      await spend(g.vendorId, 'pm-y', 9);
      expect(await start(g)).toEqual({ kind: 'DAY_PAUSED', reason: 'SPEND' });
      const open = await runs.enrol({ ...enrolInput(g), caps: { ...caps, vendorDailyBudgetMicroUsd: 0n } });
      if (open.kind !== 'INSERTED') throw new Error(open.kind);
      ids.runs.push(open.id);
      const v1 = await firstVersion(open.id);
      expect(await rounds.queueRound({ vendorId: g.vendorId, runId: open.id, createdById: g.userId, caps: { ...daily, vendorDailyBudgetMicroUsd: 9_100_000n }, round: correction(v1, 1) })).toEqual({ kind: 'DAY_PAUSED' });
      expect((await rounds.queueRound({ vendorId: g.vendorId, runId: open.id, createdById: g.userId, caps: { ...daily, vendorDailyBudgetMicroUsd: 20_000_000n }, round: correction(v1, 1) })).kind).toBe('QUEUED');
    });
  });

  it('two enrolments of one product at once: exactly one run', async () => {
    const f = await fixture();
    const outcomes = await Promise.all(stores.map((store) => store.runs.enrol(enrolInput(f))));
    for (const outcome of outcomes) if (outcome.kind === 'INSERTED') ids.runs.push(outcome.id);
    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['CONFLICT', 'CONFLICT', 'INSERTED']);
    expect(await count('photo_model_runs', 'product_id = $1', [f.productId])).toBe(1);
  });
});

describe('OC-10a part 2b: the claim', () => {
  it('twelve claims from three connections at once take six due runs once each, under a lease', async () => {
    const f = await fixture();
    const enrolledIds = [await enrolled(f)];
    for (let i = 0; i < 5; i++) {
      const productId = await product(f.vendorId);
      enrolledIds.push(await enrolled({ ...f, productId, evidenceId: await photoSet(f.vendorId, productId, f.userId) }));
    }
    // The claim takes the oldest due run of the WHOLE table: a claimable run another case or another check left behind would
    // be taken instead of these. Named here, so such a leftover reads as what it is and not as a wrong count.
    const foreign = await q(`SELECT id, status, product_id FROM photo_model_runs WHERE id <> ALL($1::text[]) AND attempts < 3 AND (
      (status = 'PENDING' AND (next_attempt_at IS NULL OR next_attempt_at <= now())) OR (status = 'RUNNING' AND lease_until < now())
      OR (status = 'WAITING_WORKER' AND (worker_result_at IS NOT NULL OR worker_deadline_at <= now())) OR (status = 'WAITING_BUDGET' AND resume_at <= now()))`, [enrolledIds]);
    expect(foreign, 'claimable runs this case did not make').toEqual([]);
    const claims = await Promise.all(Array.from({ length: 12 }, (_unused, index) => stores[index % 3]!.runs.claim()));
    const taken = claims.filter((claim): claim is ClaimedRun => claim !== null);
    const after = await q(`SELECT id, status, attempts, (lease_until > now()) AS leased, next_attempt_at, resume_at, created_at FROM photo_model_runs WHERE id = ANY($1::text[]) ORDER BY created_at, id`, [enrolledIds]);
    expect(taken.map((claim) => claim.id).sort(), `the six runs after the claims: ${JSON.stringify(after)}`).toEqual([...enrolledIds].sort());
    expect(new Set(taken.map((claim) => claim.leaseToken)).size).toBe(6);
    for (const claim of taken) {
      expect(await run(claim.id)).toMatchObject({ status: 'RUNNING', lease_token: claim.leaseToken, leased: true, attempts: 1 });
      expect(claim).toMatchObject({ step: 'PREPARE', attempts: 1, round: { origin: 'FIRST', layer: null, baseVersionId: null }, roundTasks: [], operationId: `pm-${claim.id}` });
    }
    // Nothing is left to take while the leases are live.
    expect(await runs.claim()).toBeNull();
  });

  it('SKIP LOCKED: a row another transaction holds is passed over without waiting', async () => {
    const f = await fixture();
    const older = await enrolled(f);
    await q(`UPDATE photo_model_runs SET created_at = created_at - interval '1 hour' WHERE id = $1`, [older]);
    const newer = await enrolled(await fixture());
    await observer.query('BEGIN');
    try {
      await observer.query('SELECT id FROM photo_model_runs WHERE id = $1 FOR UPDATE', [older]);
      expect((await runs.claim())?.id).toBe(newer);
      expect(await runs.claim()).toBeNull();
    } finally {
      await observer.query('ROLLBACK');
    }
    expect((await runs.claim())?.id).toBe(older);
  });

  it('the oldest due run first; a later attempt time, a waiting vendor and an idle run are not due', async () => {
    const first = await enrolled(await fixture());
    const second = await enrolled(await fixture());
    await q(`UPDATE photo_model_runs SET created_at = created_at - interval '1 hour' WHERE id = $1`, [first]);
    const held = await insertRun(await fixture(), { next_attempt_at: FAR });
    await insertRun(await fixture(), { status: 'WAITING_VENDOR', step: 'SIZE_QUESTION' });
    await insertRun(await fixture(), IDLE);
    await insertRun(await fixture(), { ...IDLE, status: 'ACCEPTED' });
    expect((await runs.claim())?.id).toBe(first);
    expect((await runs.claim())?.id).toBe(second);
    expect(await runs.claim()).toBeNull();
    await setRun(held, { next_attempt_at: PAST });
    expect((await runs.claim())?.id).toBe(held);
  });

  // OC-30 step 0 (S0.2.2): a vendor's DETAILED rounds past its share wait at PREPARE; other vendors, FAST runs and later steps are not held.
  it('admission per vendor: a DETAILED run at PREPARE waits while its vendor has that many in their agent steps', async () => {
    const owner = await vendor();
    const set = async () => { const productId = await product(owner.vendorId); return { ...owner, productId, evidenceId: await photoSet(owner.vendorId, productId, owner.userId) }; };
    const active = [
      await insertRun(await set(), { engine: 'DETAILED', step: 'AGENT', next_attempt_at: FAR }),
      await insertRun(await set(), { engine: 'DETAILED', step: 'AGENT_CHECK', next_attempt_at: FAR }),
    ];
    // A run waiting for the budget holds no lease: it is not counted.
    await insertRun(await set(), { engine: 'DETAILED', step: 'AGENT', status: 'WAITING_BUDGET', resume_at: FAR });
    const held = await insertRun(await set(), { engine: 'DETAILED', step: 'PREPARE' });
    const fast = await insertRun(await set(), { step: 'PREPARE' });
    const other = await insertRun(await fixture(), { engine: 'DETAILED', step: 'PREPARE' });
    await q(`UPDATE photo_model_runs SET created_at = created_at - interval '1 hour' WHERE id = $1`, [held]);
    const taken: string[] = [];
    for (let i = 0; i < 3; i++) { const row = await runs.claim([], { detailedRoundsPerVendor: 2 }); if (row) taken.push(row.id); }
    expect(taken.sort()).toEqual([fast, other].sort());
    // One of the vendor's rounds reaches FINISH: the held run is admitted.
    await setRun(active[0]!, { step: 'FINISH' });
    expect((await runs.claim([], { detailedRoundsPerVendor: 2 }))?.id).toBe(held);
  });

  it('admission per vendor is off without the option: the claim is the one it was', async () => {
    const owner = await vendor();
    const set = async () => { const productId = await product(owner.vendorId); return { ...owner, productId, evidenceId: await photoSet(owner.vendorId, productId, owner.userId) }; };
    for (let i = 0; i < 2; i++) await insertRun(await set(), { engine: 'DETAILED', step: 'AGENT', next_attempt_at: FAR });
    const held = await insertRun(await set(), { engine: 'DETAILED', step: 'PREPARE' });
    expect((await runs.claim())?.id).toBe(held);
  });

  it('a lapsed lease is claimed again (twice more), a lost lease writes nothing, and the fourth time the run is INTERRUPTED', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const first = await claimOf(id);
    expect(await runs.claim()).toBeNull();
    await setRun(id, { lease_until: PAST });
    const second = await claimOf(id, stores[1]!.runs);
    expect(second.attempts).toBe(2);
    expect(second.leaseToken).not.toBe(first.leaseToken);
    // The first runner comes back late: every write of it changes nothing.
    expect(await runs.renew(first)).toBe(false);
    expect(await runs.advance(first, 'DRAFT')).toBe(false);
    expect(await runs.noteCall(first, 'FIRST', 'draft')).toEqual({ kind: 'REFUSED' });
    expect(await runs.unnoteCall(first, 'draft')).toBeNull();
    expect(await runs.release(first, { afterMs: 1000, countAttempt: true, code: 'AI_TIMEOUT' })).toBe(false);
    expect(await runs.waitForBudget(first, 'VENDOR_BUDGET')).toBe(false);
    expect(await runs.failRound(first, 'INTERNAL')).toBe(false);
    expect(await run(id)).toMatchObject({ status: 'RUNNING', step: 'PREPARE', lease_token: second.leaseToken, round_tasks: [], failure_code: null });
    // The holder's own lease, once lapsed, guards its writes too.
    await setRun(id, { lease_until: PAST });
    expect(await stores[1]!.runs.advance(second, 'DRAFT')).toBe(false);
    expect((await claimOf(id)).attempts).toBe(3);
    await setRun(id, { lease_until: PAST });
    expect(await runs.claim()).toBeNull();
    expect(await runs.failInterrupted()).toBe(1);
    expect(await run(id)).toMatchObject({ status: 'FAILED', failure_code: 'INTERRUPTED', lease_token: null, round_id: null, purge_due: true });
    expect((await run(id)).finished_at).not.toBeNull();
    // The product is free for a new run.
    await q('UPDATE photo_model_runs SET created_at = created_at - interval \'2 days\' WHERE id = $1', [id]);
    await enrolled(f);
  });

  it('an advance starts the step\'s count again; a release keeps or gives back the attempt; a budget wait is not due before its date', async () => {
    const id = await enrolled(await fixture());
    const claimed = await claimOf(id);
    expect(await runs.advance(claimed, 'DRAFT', { photos: 3 })).toBe(true);
    expect(await run(id)).toMatchObject({ step: 'DRAFT', attempts: 0, work: { photos: 3 } });
    const atDraft = { ...claimed, step: 'DRAFT' as const };
    expect(await runs.release(atDraft, { afterMs: 60_000, countAttempt: false, code: 'AI_BUSY' })).toBe(true);
    expect(await run(id)).toMatchObject({ status: 'PENDING', attempts: 0, failure_code: 'AI_BUSY', lease_token: null });
    expect(await runs.claim()).toBeNull();
    await setRun(id, { next_attempt_at: PAST });
    const again = await claimOf(id);
    expect(again).toMatchObject({ step: 'DRAFT', attempts: 1, work: { photos: 3 } });
    expect(await runs.waitForBudget(again, 'VENDOR_BUDGET')).toBe(true);
    expect(await run(id)).toMatchObject({ status: 'WAITING_BUDGET', attempts: 0, failure_code: 'VENDOR_BUDGET', lease_token: null, resumes_later: true });
    expect((await one(`SELECT resume_at = ((date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC') AS next_month FROM photo_model_runs WHERE id = $1`, [id])).next_month).toBe(true);
    expect(await runs.claim()).toBeNull();
    await setRun(id, { resume_at: PAST });
    const resumed = await claimOf(id);
    expect(resumed).toMatchObject({ step: 'DRAFT', attempts: 1 });
    expect((await run(id)).resume_at).toBeNull();
    // A capture, build or app ceiling is looked at again in six hours, not next month.
    expect(await runs.waitForBudget(resumed, 'AI_BUDGET_EXCEEDED')).toBe(true);
    expect(await run(id)).toMatchObject({ status: 'WAITING_BUDGET', failure_code: 'AI_BUDGET_EXCEEDED', resumes_later: true });
    expect((await one(`SELECT resume_at BETWEEN now() + interval '5 hours 59 minutes' AND now() + interval '6 hours 1 minute' AS six_hours FROM photo_model_runs WHERE id = $1`, [id])).six_hours).toBe(true);
    expect(await runs.claim()).toBeNull();
  });
});

describe('OC-10a part 2b: a round, the worker and write-once versions', () => {
  it('a first round end to end: steps, the noted call, the version, the render written once, READY', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const claimed = await claimOf(id);
    expect(await runs.advance(claimed, 'DRAFT')).toBe(true);
    const atDraft = { ...claimed, step: 'DRAFT' as const };
    expect(await runs.noteCall(atDraft, 'FIRST', 'draft')).toEqual({ kind: 'NOTED', started: ['draft'] });
    expect(await runs.saveWork(atDraft, { draft: { boxes: [] } })).toBe(true);
    expect(await runs.advance(atDraft, 'BUILD')).toBe(true);
    const atBuild = { ...claimed, step: 'BUILD' as const };
    const questions = [{ source: 'CHECK', code: 'LEG_COUNT', kind: 'COUNT', params: { scanFeet: 3, modelLegs: 4 } }, { source: 'MODEL', code: 'UNCERTAIN', kind: 'TEXT', text: 'Arka görünmüyor' }];
    const made = await runs.recordVersion(atBuild, newVersion({ questions }));
    expect(made?.n).toBe(1);
    expect(await run(id)).toMatchObject({ status: 'WAITING_WORKER', step: 'RENDER', worker_tries: 1, worker_result_at: null, lease_token: null, work: null, round_tasks: ['draft'] });
    expect(await versionRow(made!.id)).toMatchObject({ run_id: id, n: 1, origin: 'FIRST', layer: null, parent_version_id: null, status: 'RENDERING', glb_key: null, renders: null, frame_shas: [SHA, SHA, SHA] });
    expect((await versionRow(made!.id)).round_id).toBe(claimed.round.id);
    // Not due while it waits; a second version of the same round cannot be made.
    expect(await runs.claim()).toBeNull();
    expect(await runs.recordVersion(atBuild, newVersion())).toBeNull();

    const result = { versionId: made!.id, runId: id, n: 1, glbKey: photoModelGlbKey(id, 1, SHA), renders: rendersOf(id, 1), validation: { ok: true } };
    // A delivery for a try the run is not at changes nothing.
    expect(await runs.recordRenderResult({ ...result, tries: 2 })).toBe(false);
    expect(await runs.recordRenderResult({ ...result, tries: 1 })).toBe(true);
    // A doubled delivery, as a result or as a failure, changes nothing.
    expect(await runs.recordRenderResult({ ...result, tries: 1 })).toBe(false);
    expect(await runs.recordRenderResult({ versionId: made!.id, runId: id, n: 1, tries: 1, failureCode: 'RENDER_FAILED' })).toBe(false);
    expect(await versionRow(made!.id)).toMatchObject({ status: 'READY', glb_key: result.glbKey, failure_code: null, validation: { ok: true } });
    expect((await versionRow(made!.id)).renders).toHaveLength(6);

    const back = await claimOf(id);
    expect(back).toMatchObject({ step: 'RENDER', worker: { tries: 1, done: true, failureCode: null } });
    expect(await runs.finishRound(back)).toBe(made!.id);
    expect(await run(id)).toMatchObject({ status: 'READY', step: 'READY', round_id: null, round_origin: null, round_tasks: [], worker_tries: 0, worker_deadline_at: null, lease_token: null, failure_code: null });
    expect(await runs.claim()).toBeNull();

    const listed = await runs.versionsOfRunUnscoped(id);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: made!.id, n: 1, status: 'READY', frameCount: 3 });
    for (const key of ['draft', 'frame', 'buildReport', 'work']) expect(listed[0]).not.toHaveProperty(key);
    expect(await runs.versionForRunner(id, made!.id)).toMatchObject({ draft: { boxes: [{ id: 'seat' }] }, frameShas: [SHA, SHA, SHA] });
    expect(await runs.versionForRunner(randomUUID(), made!.id)).toBeNull();
    const open = await rounds.questionsOfRunUnscoped(id, 'OPEN');
    expect(open.map((question) => [question.position, question.source, question.code, question.versionId])).toEqual([[0, 'CHECK', 'LEG_COUNT', made!.id], [1, 'MODEL', 'UNCERTAIN', made!.id]]);
  });

  it('review M8: what the API wrote on a version never changes, the result is written once, the accept fields stay writable', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const versionId = await firstVersion(id);
    for (const change of [
      { draft: '{"boxes":[]}' }, { frame: '{}' }, { build_report: '{"issues":[1]}' }, { checks: '[{"code":"X"}]' }, { frame_shas: JSON.stringify([SHA, SHA, SHA, SHA]) },
      { n: 2 }, { origin: 'ANSWER' }, { round_id: randomUUID() }, { created_at: PAST },
    ]) {
      await expect(setVersion(versionId, change)).rejects.toMatchObject({ constraint: 'photo_model_versions_write_once' });
    }
    for (const change of [{ glb_key: photoModelGlbKey(id, 1, 'cd'.repeat(32)) }, { renders: JSON.stringify(rendersOf(id, 1).reverse()) }, { validation: '{"ok":false}' }, { rendered_at: PAST }, { failure_code: 'RENDER_FAILED' }]) {
      await expect(setVersion(versionId, change)).rejects.toMatchObject({ constraint: 'photo_model_versions_result_once' });
    }
    await expect(setVersion(versionId, { status: 'RENDERING' })).rejects.toMatchObject({ constraint: 'photo_model_versions_result_once' });
    // Writing the same values again is not a change.
    await expect(q('UPDATE photo_model_versions SET draft = draft, status = status, glb_key = glb_key WHERE id = $1', [versionId])).resolves.toBeDefined();
    const before = await versionRow(versionId);

    // Accept (part 10): an asset, a time and what the vendor confirmed; the asset may go again (ON DELETE SET NULL).
    const asset = await scan(f.productId);
    await expect(setVersion(versionId, { asset_id: asset })).rejects.toMatchObject({ constraint: 'photo_model_versions_accept_check' });
    await expect(setVersion(versionId, { accepted_at: PAST })).rejects.toMatchObject({ constraint: 'photo_model_versions_accept_check' });
    await setVersion(versionId, { asset_id: asset, accepted_at: PAST, accepted_by_id: f.userId, acceptance: '{"confirmedFails":[],"comparedLayers":["detail"]}' });
    expect(await runs.hasAssetInReview(id)).toBe(true);
    expect((await runs.runOfAcceptedAsset(asset))?.versionId).toBe(versionId);
    expect((await runs.acceptedVersions(10)).map((row) => row.id)).toContain(versionId);
    const second = await insertVersion(id, { n: 2, origin: 'ANSWER', parent_version_id: versionId });
    await expect(setVersion(second, { asset_id: asset, accepted_at: PAST, acceptance: '{}' })).rejects.toMatchObject({ constraint: 'photo_model_versions_accept_check' });
    await q('DELETE FROM assets_3d WHERE id = $1', [asset]);
    const after = await versionRow(versionId);
    expect(after.asset_id).toBeNull();
    expect(await runs.hasAssetInReview(id)).toBe(false);
    expect(await runs.runOfAcceptedAsset(asset)).toBeNull();
    expect({ ...after, asset_id: null, accepted_at: null, accepted_by_id: null, acceptance: null }).toEqual({ ...before, asset_id: null, accepted_at: null, accepted_by_id: null, acceptance: null });
    // A RENDERING version takes its result once, then it is closed too.
    await setVersion(second, { status: 'FAILED', failure_code: 'RENDER_FAILED', rendered_at: PAST });
    await expect(setVersion(second, { failure_code: 'VALIDATION' })).rejects.toMatchObject({ constraint: 'photo_model_versions_result_once' });
  });

  it('the CHECKs and unique indexes of versions', async () => {
    const f = await fixture();
    const id = await insertRun(f, IDLE);
    const other = await insertRun(await fixture(), IDLE);
    await expect(insertVersion(id, { n: 0 })).rejects.toMatchObject({ constraint: 'photo_model_versions_n_check' });
    await expect(insertVersion(id, { origin: 'REVIEW' })).rejects.toMatchObject({ constraint: 'photo_model_versions_origin_check' });
    await expect(insertVersion(id, { layer: 'PARTS' })).rejects.toMatchObject({ constraint: 'photo_model_versions_origin_check' });
    await expect(insertVersion(id, { origin: 'CORRECTION' })).rejects.toMatchObject({ constraint: 'photo_model_versions_origin_check' });
    await expect(insertVersion(id, { status: 'BEST', rendered_at: PAST })).rejects.toMatchObject({ constraint: 'photo_model_versions_status_check' });
    await expect(insertVersion(id, { draft: '[]' })).rejects.toMatchObject({ constraint: 'photo_model_versions_json_check' });
    await expect(insertVersion(id, { checks: '{}' })).rejects.toMatchObject({ constraint: 'photo_model_versions_json_check' });
    await expect(insertVersion(id, { frame_shas: JSON.stringify([SHA, SHA]) })).rejects.toMatchObject({ constraint: 'photo_model_versions_frame_shas_check' });
    await expect(insertVersion(id, { frame_shas: JSON.stringify(Array.from({ length: 13 }, () => SHA)) })).rejects.toMatchObject({ constraint: 'photo_model_versions_frame_shas_check' });
    await expect(insertVersion(id, { status: 'READY' })).rejects.toMatchObject({ constraint: 'photo_model_versions_result_check' });
    await expect(insertVersion(id, { status: 'FAILED', rendered_at: PAST })).rejects.toMatchObject({ constraint: 'photo_model_versions_result_check' });
    await expect(insertVersion(id, { rendered_at: PAST })).rejects.toMatchObject({ constraint: 'photo_model_versions_result_check' });
    const ready = { status: 'READY', rendered_at: PAST, renders: JSON.stringify(rendersOf(id, 1)), glb_key: photoModelGlbKey(id, 1, SHA) };
    // The file must lie under the version's own run and number: the purge deletes by the run's prefix.
    await expect(insertVersion(id, { ...ready, glb_key: photoModelGlbKey(other, 1, SHA) })).rejects.toMatchObject({ constraint: 'photo_model_versions_glb_key_check' });
    await expect(insertVersion(id, { ...ready, glb_key: photoModelGlbKey(id, 2, SHA) })).rejects.toMatchObject({ constraint: 'photo_model_versions_glb_key_check' });
    await expect(insertVersion(id, { ...ready, glb_key: `review/photo-model/${id}/1/build.glb` })).rejects.toMatchObject({ constraint: 'photo_model_versions_glb_key_check' });
    await expect(insertVersion(id, { ...ready, glb_key: `evidence/${id}/00.jpg` })).rejects.toMatchObject({ constraint: 'photo_model_versions_glb_key_check' });
    await expect(insertVersion(id, { ...ready, renders: JSON.stringify(rendersOf(id, 1).slice(1)) })).rejects.toMatchObject({ constraint: 'photo_model_versions_renders_check' });
    const first = await insertVersion(id, ready);
    // One first model per run, one version per round, one n per run, one asset per version.
    await expect(insertVersion(id, { n: 2 })).rejects.toMatchObject({ constraint: 'photo_model_versions_first_key' });
    const round = randomUUID();
    await insertVersion(id, { n: 2, origin: 'CORRECTION', layer: 'PARTS', parent_version_id: first, round_id: round });
    await expect(insertVersion(id, { n: 3, origin: 'ANSWER', parent_version_id: first, round_id: round })).rejects.toMatchObject({ constraint: 'photo_model_versions_round_id_key' });
    await expect(insertVersion(id, { n: 2, origin: 'ANSWER', parent_version_id: first })).rejects.toMatchObject({ constraint: 'photo_model_versions_run_id_n_key' });
    await expect(insertVersion(id, { n: 3, origin: 'ANSWER' })).rejects.toMatchObject({ constraint: 'photo_model_versions_origin_check' });
    const asset = await scan(f.productId);
    const accept = { asset_id: asset, accepted_at: PAST, acceptance: '{}' };
    await setVersion(first, accept);
    const otherReady = await insertVersion(other, { ...ready, renders: JSON.stringify(rendersOf(other, 1)), glb_key: photoModelGlbKey(other, 1, SHA) });
    await expect(setVersion(otherReady, accept)).rejects.toMatchObject({ constraint: 'photo_model_versions_asset_id_key' });
  });

  it('review B4: the deadline, one more enqueue, a late result of the first try, and no third try', async () => {
    const id = await enrolled(await fixture());
    const claimed = await claimOf(id);
    await runs.advance(claimed, 'DRAFT');
    await runs.advance({ ...claimed, step: 'DRAFT' }, 'BUILD');
    const made = (await runs.recordVersion({ ...claimed, step: 'BUILD' }, newVersion()))!;
    expect(await runs.claim()).toBeNull();
    await setRun(id, { worker_deadline_at: PAST });
    const late = await claimOf(id);
    expect(late.worker).toEqual({ tries: 1, done: false, failureCode: null, deadlinePassed: true });
    expect(await runs.enqueueAgain(late, 360)).toMatchObject({ tries: 2, wait: expect.stringMatching(/^[0-9a-z]{1,16}$/) });
    expect(await run(id)).toMatchObject({ status: 'WAITING_WORKER', step: 'RENDER', worker_tries: 2, worker_result_at: null, lease_token: null, attempts: 0 });
    expect(await runs.claim()).toBeNull();
    const result = { versionId: made.id, runId: id, n: made.n, glbKey: photoModelGlbKey(id, made.n, SHA), renders: rendersOf(id, made.n), validation: {} };
    // The first job delivers after all: its try number no longer matches.
    expect(await runs.recordRenderResult({ ...result, tries: 1 })).toBe(false);
    expect((await versionRow(made.id)).status).toBe('RENDERING');
    // An unavailable Blender is reported on the run and leaves the version RENDERING.
    expect(await runs.recordRenderResult({ versionId: made.id, runId: id, n: made.n, tries: 2, failureCode: 'BLENDER_UNAVAILABLE' })).toBe(true);
    expect((await versionRow(made.id)).status).toBe('RENDERING');
    const failed = await claimOf(id);
    expect(failed.worker).toMatchObject({ tries: 2, done: true, failureCode: 'BLENDER_UNAVAILABLE' });
    // No third try; the round fails, and with no rendered version the run is FAILED and due for the purge.
    expect(await runs.enqueueAgain(failed, 360)).toBeNull();
    expect(await runs.finishRound(failed)).toBeNull();
    expect(await runs.failRound(failed, 'BLENDER_UNAVAILABLE')).toBe(true);
    expect(await run(id)).toMatchObject({ status: 'FAILED', failure_code: 'BLENDER_UNAVAILABLE', step: 'RENDER', round_id: null, worker_tries: 0, purge_due: true });
    expect(await versionRow(made.id)).toMatchObject({ status: 'FAILED', failure_code: 'BLENDER_UNAVAILABLE' });
    // Nothing reaches an ended run.
    expect(await runs.recordRenderResult({ ...result, tries: 2 })).toBe(false);
  });

  it('a render failure that is the model\'s ends the version in the worker\'s own write', async () => {
    const id = await enrolled(await fixture());
    const claimed = await claimOf(id);
    await runs.advance(claimed, 'DRAFT');
    await runs.advance({ ...claimed, step: 'DRAFT' }, 'BUILD');
    const made = (await runs.recordVersion({ ...claimed, step: 'BUILD' }, newVersion()))!;
    expect(await runs.recordRenderResult({ versionId: made.id, runId: id, n: made.n, tries: 1, failureCode: 'VALIDATION', validation: { errors: ['SCALE_MISMATCH'] } })).toBe(true);
    expect(await versionRow(made.id)).toMatchObject({ status: 'FAILED', failure_code: 'VALIDATION', validation: { errors: ['SCALE_MISMATCH'] }, glb_key: null });
    expect((await claimOf(id)).worker).toMatchObject({ done: true, failureCode: 'VALIDATION' });
  });

  it('the scan job: the measure is written once for its own try; the one waiting rule; the size answer puts the run back at DRAFT', async () => {
    const f = await fixture();
    const scanAsset = await scan(f.productId, 'REJECTED');
    const id = await enrolled(f, scanAsset);
    const claimed = await claimOf(id);
    expect(claimed.scanAssetId).toBe(scanAsset);
    expect(await runs.waitForWorker(claimed, 'SCAN_MEASURE', 300)).toMatch(/^[0-9a-z]{1,16}$/);
    expect(await run(id)).toMatchObject({ status: 'WAITING_WORKER', step: 'SCAN_MEASURE', worker_tries: 1, lease_token: null });
    expect(await runs.recordScanResult({ runId: id, tries: 2, measure: { height: 1.2 } })).toBe(false);
    expect(await runs.recordScanResult({ runId: id, tries: 1, measure: { height: 1.2, feet: 3 } })).toBe(true);
    expect(await runs.recordScanResult({ runId: id, tries: 1, failureCode: 'SCAN_UNREADABLE' })).toBe(false);
    const back = await claimOf(id);
    expect(back).toMatchObject({ step: 'SCAN_MEASURE', scanMeasure: { height: 1.2, feet: 3 }, worker: { done: true, failureCode: null } });

    expect(await runs.waitForVendor(back, { declared: { height: 0.8 }, scan: { height: 1.2 } })).toBe(true);
    expect(await run(id)).toMatchObject({ status: 'WAITING_VENDOR', step: 'SIZE_QUESTION', lease_token: null, worker_tries: 0 });
    const [question] = await rounds.questionsOfRunUnscoped(id, 'OPEN');
    expect(question).toMatchObject({ source: 'CHECK', code: 'SIZE_MISMATCH', kind: 'CHOICE', options: ['KEEP_ENTERED', 'USE_SCAN', 'NEW_SIZE'], versionId: null, params: { declared: { height: 0.8 }, scan: { height: 1.2 } } });
    // The run waits for a person: the runner never takes it, and no other step may wait for the vendor.
    expect(await runs.claim()).toBeNull();
    await expect(setRun(id, { step: 'BUILD' })).rejects.toMatchObject({ constraint: 'photo_model_runs_waiting_vendor_check' });
    await expect(q(`INSERT INTO photo_model_questions (id, run_id, source, code, kind, options) VALUES ($1, $2, 'CHECK', 'SIZE_MISMATCH', 'CHOICE', '["KEEP_ENTERED","USE_SCAN"]')`, [randomUUID(), id]))
      .rejects.toMatchObject({ constraint: 'photo_model_questions_size_key' });

    expect(await runs.answerSizeQuestion({ vendorId: f.vendorId, runId: id, answer: { choice: 'USE_SCAN' }, answeredById: f.userId })).toBe(true);
    expect(await runs.answerSizeQuestion({ vendorId: f.vendorId, runId: id, answer: { choice: 'KEEP_ENTERED' }, answeredById: f.userId })).toBe(false);
    expect(await run(id)).toMatchObject({ status: 'PENDING', step: 'DRAFT' });
    expect((await rounds.questionsOfRunUnscoped(id))[0]).toMatchObject({ status: 'ANSWERED', answer: { choice: 'USE_SCAN' } });
    expect(await claimOf(id)).toMatchObject({ step: 'DRAFT', scanMeasure: { height: 1.2, feet: 3 } });
    // The scan may go: the run only loses the reference.
    await q('DELETE FROM assets_3d WHERE id = $1', [scanAsset]);
    expect((await run(id)).scan_asset_id).toBeNull();
  });

  it('a failed scan job reports its code and the run can go on unmeasured', async () => {
    const id = await enrolled(await fixture());
    const claimed = await claimOf(id);
    await runs.waitForWorker(claimed, 'SCAN_MEASURE', 300);
    expect(await runs.recordScanResult({ runId: id, tries: 1, failureCode: 'BLENDER_UNAVAILABLE' })).toBe(true);
    const back = await claimOf(id);
    expect(back).toMatchObject({ step: 'SCAN_MEASURE', scanMeasure: null, worker: { done: true, failureCode: 'BLENDER_UNAVAILABLE' } });
    expect(await runs.advance(back, 'DRAFT')).toBe(true);
  });

  it('review of part 3c, M3: a job gives its try back; only its own step and try, only earlier, never a run that has an answer or has ended', async () => {
    const id = await enrolled(await fixture());
    const claimed = await claimOf(id);
    await runs.advance(claimed, 'DRAFT');
    await runs.advance({ ...claimed, step: 'DRAFT' }, 'BUILD');
    const made = (await runs.recordVersion({ ...claimed, step: 'BUILD' }, newVersion({ renderDeadlineSeconds: 1500 })))!;
    const job = { runId: id, step: 'RENDER' as const, tries: 1 };
    const deadline = async () => (await one('SELECT worker_deadline_at, worker_deadline_at <= now() AS passed FROM photo_model_runs WHERE id = $1', [id]));
    const before = await deadline();
    expect(before.passed).toBe(false);
    // Not this job's wait: another try, another step, another run. The deadline does not move and the run is not claimable.
    expect(await runs.expireWorkerDeadline({ ...job, tries: 2 })).toBe(false);
    expect(await runs.expireWorkerDeadline({ ...job, step: 'SCAN_MEASURE' })).toBe(false);
    expect(await runs.expireWorkerDeadline({ ...job, runId: randomUUID() })).toBe(false);
    expect((await deadline()).worker_deadline_at).toEqual(before.worker_deadline_at);
    expect(await runs.claim()).toBeNull();
    // Its own: the deadline is now, the runner's next claim finds it passed, and the one more try is sent at once.
    expect(await runs.expireWorkerDeadline(job)).toBe(true);
    expect(await run(id)).toMatchObject({ status: 'WAITING_WORKER', step: 'RENDER', worker_tries: 1, worker_result_at: null, worker_failure_code: null });
    const back = await claimOf(id);
    expect(back.worker).toEqual({ tries: 1, done: false, failureCode: null, deadlinePassed: true });
    expect(await runs.enqueueAgain(back, 1500)).toMatchObject({ tries: 2 });
    const second = await deadline();
    expect(second.passed).toBe(false);
    // The first job, still alive, cannot shorten the second try's deadline.
    expect(await runs.expireWorkerDeadline(job)).toBe(false);
    expect((await deadline()).worker_deadline_at).toEqual(second.worker_deadline_at);
    // A wait whose deadline has passed already is not moved LATER (to now) by a job that comes late.
    await setRun(id, { worker_deadline_at: PAST });
    expect(await runs.expireWorkerDeadline({ ...job, tries: 2 })).toBe(false);
    expect((await one(`SELECT worker_deadline_at < now() - interval '1 year' AS still_past FROM photo_model_runs WHERE id = $1`, [id])).still_past).toBe(true);
    await setRun(id, { worker_deadline_at: FAR });
    // A run with its answer keeps its deadline; so does a cancelled one.
    expect(await runs.recordRenderResult({ versionId: made.id, runId: id, n: made.n, tries: 2, failureCode: 'BLENDER_UNAVAILABLE' })).toBe(true);
    expect(await runs.expireWorkerDeadline({ ...job, tries: 2 })).toBe(false);
    // The run has its answer now, so the runner may claim it: it is claimed (and so leased) here, or the next claim would return it.
    await claimOf(id);

    const f = await fixture();
    const other = await enrolled(f);
    const waiting = await claimOf(other);
    const nonce = await runs.waitForWorker(waiting, 'SCAN_MEASURE', 600);
    expect(nonce).toMatch(/^[0-9a-z]{1,16}$/);
    expect(await runs.cancelForVendor(f.vendorId, other)).toBe(true);
    expect(await runs.expireWorkerDeadline({ runId: other, step: 'SCAN_MEASURE', tries: 1 })).toBe(false);
  });

  it('review of part 3c, minor 3: each wait at the scan step has its own nonce, made of its deadline, and so its own job id', async () => {
    const id = await enrolled(await fixture());
    const claimed = await claimOf(id);
    const first = await runs.waitForWorker(claimed, 'SCAN_MEASURE', 600);
    const stored = await one('SELECT (EXTRACT(EPOCH FROM worker_deadline_at) * 1000)::bigint AS ms FROM photo_model_runs WHERE id = $1', [id]);
    expect(first).toBe(BigInt(stored.ms).toString(36));
    // The job gives its try back; the second try has a later deadline, so another nonce.
    expect(await runs.expireWorkerDeadline({ runId: id, step: 'SCAN_MEASURE', tries: 1 })).toBe(true);
    const again = await runs.enqueueAgain(await claimOf(id), 600);
    expect(again).toMatchObject({ tries: 2 });
    expect(again!.wait).not.toBe(first);
    // The run comes back and waits at the same step once more, from try 1: a third nonce, where the try number repeats.
    expect(await runs.recordScanResult({ runId: id, tries: 2, failureCode: 'BLENDER_UNAVAILABLE' })).toBe(true);
    const back = await claimOf(id);
    const third = await runs.waitForWorker(back, 'SCAN_MEASURE', 601);
    expect(await run(id)).toMatchObject({ status: 'WAITING_WORKER', step: 'SCAN_MEASURE', worker_tries: 1 });
    expect(new Set([first, again!.wait, third]).size).toBe(3);
  });
});

describe('OC-10a part 2b: corrections, answers and the caps', () => {
  it('review M8: a correction is queued only from an idle run, fills its one slot, and makes the next version from its base', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    expect(await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: { origin: 'PHOTOS_ADDED', baseVersionId: randomUUID() } })).toEqual({ kind: 'NOT_IDLE', status: 'PENDING' });
    const v1 = await firstVersion(id);
    expect(await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: correction(randomUUID()) })).toEqual({ kind: 'BASE_INVALID' });
    const foreign = { ...correction(v1), points: correction(randomUUID()).points };
    expect(await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: foreign })).toEqual({ kind: 'MARK_INVALID' });
    expect(await count('photo_model_corrections', 'run_id = $1', [id])).toBe(0);

    const queued = await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: correction(v1) });
    expect(queued.kind).toBe('QUEUED');
    const roundId = queued.kind === 'QUEUED' ? queued.roundId : '';
    expect(await run(id)).toMatchObject({ status: 'PENDING', step: 'PREPARE', round_id: roundId, round_origin: 'CORRECTION', round_layer: 'PARTS', round_base_version_id: v1, rounds_used: 1, round_tasks: [] });
    // While the round is queued or worked on, a second one is refused.
    expect(await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: correction(v1) })).toEqual({ kind: 'NOT_IDLE', status: 'PENDING' });
    const points = await rounds.correctionsOfRound(id, roundId);
    expect(points.map((point) => [point.position, point.layer, point.text, point.baseVersionId])).toEqual([[0, 'PARTS', 'Arka ayak 0 daha kısa', v1], [1, 'PARTS', 'Arka ayak 1 daha kısa', v1]]);
    expect(points[0]).toMatchObject({ photo: { index: 1 }, render: { versionId: v1, view: 'front_left' }, counts: { LEGS: 3 } });
    expect(points[1]).toMatchObject({ render: null, counts: null });

    const claimed = await claimOf(id);
    expect(claimed).toMatchObject({ step: 'PREPARE', round: { id: roundId, origin: 'CORRECTION', layer: 'PARTS', baseVersionId: v1 } });
    await expect(runs.advance(claimed, 'DRAFT')).rejects.toMatchObject({ code: 'STEP_NOT_ALLOWED' });
    expect(await runs.advance(claimed, 'REVISE')).toBe(true);
    expect(await runs.advance({ ...claimed, step: 'REVISE' }, 'BUILD')).toBe(true);
    const made = (await runs.recordVersion({ ...claimed, step: 'BUILD' }, newVersion()))!;
    expect(await versionRow(made.id)).toMatchObject({ n: 2, origin: 'CORRECTION', layer: 'PARTS', parent_version_id: v1, round_id: roundId });
    await renderAndFinish(id, made.id, 2);
    // Ordered by n, newest first; the first version is unchanged and still there. Its open questions are closed.
    expect((await runs.versionsOfRunUnscoped(id)).map((row) => [row.n, row.status])).toEqual([[2, 'READY'], [1, 'READY']]);
    expect((await runs.versionsOfProductForVendor(f.vendorId, f.productId, 10)).map((row) => row.n)).toEqual([2, 1]);
    // Going back: the older version is as good a base as the newer.
    expect((await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: correction(v1, 1) })).kind).toBe('QUEUED');
    expect((await run(id)).rounds_used).toBe(2);
  });

  it('two correction rounds at once on one run: exactly one is queued', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const v1 = await firstVersion(id);
    const outcomes = await Promise.all(stores.map((store) => store.rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: correction(v1) })));
    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['NOT_IDLE', 'NOT_IDLE', 'QUEUED']);
    expect((await run(id)).rounds_used).toBe(1);
    expect(await count('photo_model_corrections', 'run_id = $1', [id])).toBe(2);
  });

  it('the CHECKs of corrections: one sentence of at most 300 characters without control characters, five points, three layers', async () => {
    const f = await fixture();
    const id = await insertRun(f, IDLE);
    const base = await insertVersion(id, { status: 'READY', rendered_at: PAST, renders: JSON.stringify(rendersOf(id, 1)), glb_key: photoModelGlbKey(id, 1, SHA) });
    const round = randomUUID();
    const insert = (over: Row = {}) => {
      const row: Row = { id: randomUUID(), run_id: id, round_id: round, base_version_id: base, position: 0, layer: 'SURFACE', text: 'Kumaş daha koyu', ...over };
      const columns = Object.keys(row);
      return q(`INSERT INTO photo_model_corrections (${columns.join(', ')}) VALUES (${columns.map((_column, index) => `$${index + 1}`).join(', ')})`, columns.map((column) => row[column]));
    };
    await expect(insert({ text: '' })).rejects.toMatchObject({ constraint: 'photo_model_corrections_text_check' });
    await expect(insert({ text: 'ş'.repeat(301) })).rejects.toMatchObject({ constraint: 'photo_model_corrections_text_check' });
    for (const control of ['\t', '\n', '\r', '\u001b', '\u007f', '\u0085']) {
      await expect(insert({ text: `Kumaş${control}koyu` })).rejects.toMatchObject({ constraint: 'photo_model_corrections_text_check' });
    }
    await expect(insert({ layer: 'DETAIL' })).rejects.toMatchObject({ constraint: 'photo_model_corrections_layer_check' });
    await expect(insert({ position: 5 })).rejects.toMatchObject({ constraint: 'photo_model_corrections_position_check' });
    await expect(insert({ photo: '[0]' })).rejects.toMatchObject({ constraint: 'photo_model_corrections_json_check' });
    await expect(insert({ counts: '3' })).rejects.toMatchObject({ constraint: 'photo_model_corrections_json_check' });
    await expect(insert({ text: 'ş'.repeat(300) })).resolves.toBeDefined();
    await expect(insert()).rejects.toMatchObject({ constraint: 'photo_model_corrections_round_id_position_key' });
    for (const position of [1, 2, 3, 4]) await insert({ position, text: 'Türkçe: çğıöşü ÇĞİÖŞÜ 🙂' });
    expect(await count('photo_model_corrections', 'round_id = $1', [round])).toBe(5);
  });

  it('the CHECKs of questions, and the answers of one sitting as one round', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const questions = [
      { source: 'CHECK', code: 'LEG_COUNT', kind: 'COUNT', params: { scanFeet: 3 } },
      { source: 'CHECK', code: 'BAR_END', kind: 'CHOICE', options: ['FLOOR', 'OTHER_BAR', 'SEAT_RING', 'NO_SUCH_BAR'], photoIndex: 2 },
      { source: 'MODEL', code: 'UNCERTAIN', kind: 'TEXT', text: 'Arka panel görünmüyor' },
    ];
    const v1 = await firstVersion(id, { questions });
    const open = await rounds.questionsOfRunUnscoped(id, 'OPEN');
    expect(open.map((question) => question.code)).toEqual(['LEG_COUNT', 'BAR_END', 'UNCERTAIN']);
    const insert = (over: Row = {}) => {
      const row: Row = { id: randomUUID(), run_id: id, version_id: v1, position: 4, source: 'CHECK', code: 'PART_FLOATS', kind: 'YES_NO', ...over };
      const columns = Object.keys(row);
      return q(`INSERT INTO photo_model_questions (${columns.join(', ')}) VALUES (${columns.map((_column, index) => `$${index + 1}`).join(', ')})`, columns.map((column) => row[column]));
    };
    await expect(insert({ position: 5 })).rejects.toMatchObject({ constraint: 'photo_model_questions_position_check' });
    await expect(insert({ position: 0 })).rejects.toMatchObject({ constraint: 'photo_model_questions_version_id_position_key' });
    await expect(insert({ source: 'JUDGE' })).rejects.toMatchObject({ constraint: 'photo_model_questions_source_check' });
    await expect(insert({ kind: 'RATING' })).rejects.toMatchObject({ constraint: 'photo_model_questions_kind_check' });
    await expect(insert({ status: 'SKIPPED' })).rejects.toMatchObject({ constraint: 'photo_model_questions_status_check' });
    await expect(insert({ code: 'part floats' })).rejects.toMatchObject({ constraint: 'photo_model_questions_code_check' });
    await expect(insert({ version_id: null })).rejects.toMatchObject({ constraint: 'photo_model_questions_version_check' });
    await expect(insert({ code: 'SIZE_MISMATCH' })).rejects.toMatchObject({ constraint: 'photo_model_questions_version_check' });
    await expect(insert({ params: '[]' })).rejects.toMatchObject({ constraint: 'photo_model_questions_json_check' });
    await expect(insert({ options: JSON.stringify(['1', '2', '3', '4', '5', '6', '7']) })).rejects.toMatchObject({ constraint: 'photo_model_questions_json_check' });
    await expect(insert({ photo_index: 12 })).rejects.toMatchObject({ constraint: 'photo_model_questions_photo_index_check' });
    await expect(insert({ text: 'serbest' })).rejects.toMatchObject({ constraint: 'photo_model_questions_text_check' });
    await expect(insert({ source: 'MODEL', code: 'UNCERTAIN', kind: 'TEXT' })).rejects.toMatchObject({ constraint: 'photo_model_questions_text_check' });
    await expect(insert({ source: 'MODEL', code: 'UNCERTAIN', kind: 'TEXT', text: 'x'.repeat(161) })).rejects.toMatchObject({ constraint: 'photo_model_questions_text_check' });
    await expect(insert({ status: 'ANSWERED' })).rejects.toMatchObject({ constraint: 'photo_model_questions_answer_check' });
    await expect(insert({ answer: '{"yes":true}', answered_at: PAST })).rejects.toMatchObject({ constraint: 'photo_model_questions_answer_check' });
    await expect(insert({ answer_round_id: randomUUID() })).rejects.toMatchObject({ constraint: 'photo_model_questions_answer_check' });

    const [legs, barEnd, uncertain] = open;
    const answer = (answers: { questionId: string; answer: unknown }[]) => rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: { origin: 'ANSWER', baseVersionId: v1, answers } });
    expect(await answer([{ questionId: legs!.id, answer: { count: 3 } }, { questionId: barEnd!.id, answer: { choice: 'CEILING' } }])).toEqual({ kind: 'ANSWERS_INVALID' });
    expect(await answer([{ questionId: randomUUID(), answer: { count: 3 } }])).toEqual({ kind: 'ANSWERS_INVALID' });
    expect((await rounds.questionsOfRunUnscoped(id, 'OPEN'))).toHaveLength(3);
    expect((await run(id)).status).toBe('READY');
    const queued = await answer([{ questionId: legs!.id, answer: { count: 3 } }, { questionId: barEnd!.id, answer: { choice: 'FLOOR' } }]);
    expect(queued.kind).toBe('QUEUED');
    const roundId = queued.kind === 'QUEUED' ? queued.roundId : '';
    expect(await run(id)).toMatchObject({ status: 'PENDING', round_origin: 'ANSWER', round_layer: null, round_base_version_id: v1, rounds_used: 1 });
    expect((await rounds.answersOfRound(id, roundId)).map((question) => [question.code, question.answer])).toEqual([['LEG_COUNT', { count: 3 }], ['BAR_END', { choice: 'FLOOR' }]]);
    expect((await rounds.questionsOfRunUnscoped(id, 'OPEN')).map((question) => question.id)).toEqual([uncertain!.id]);

    // The next version closes what was still open on the one before it.
    const claimed = await claimOf(id);
    await runs.advance(claimed, 'REVISE');
    await runs.advance({ ...claimed, step: 'REVISE' }, 'BUILD');
    const made = (await runs.recordVersion({ ...claimed, step: 'BUILD' }, newVersion({ questions: [questions[0]!] })))!;
    await renderAndFinish(id, made.id, 2);
    expect((await rounds.questionsOfRunUnscoped(id)).map((question) => [question.code, question.status, question.versionId === made.id])).toEqual([
      ['LEG_COUNT', 'ANSWERED', false], ['BAR_END', 'ANSWERED', false], ['UNCERTAIN', 'CLOSED', false], ['LEG_COUNT', 'OPEN', true],
    ]);
  });

  it('review B5: the caps bind a product over all of its runs, and the spend is the ledger\'s, failed calls included', async () => {
    const f = await fixture();
    const first = await enrolled(f);
    const v1 = await firstVersion(first);
    expect((await rounds.queueRound({ vendorId: f.vendorId, runId: first, createdById: f.userId, caps, round: correction(v1, 1) })).kind).toBe('QUEUED');
    await ledger(first, 310_000);
    await ledger(first, 1_040_000, 'timeout');
    await q(`INSERT INTO ai_calls(id, operation_id, feature, model, outcome, duration_ms, pricing_version) VALUES ($1, $2, 'capture-build', $3, 'provider_error', 5, 'test')`, [randomUUID(), `pm-${first}`, LEDGER_MODEL]);
    // The row without a cost is an answer that was not billed (a rate limit, an auth failure): it adds nothing to the product's spend.
    expect(await runs.productUsage(f.productId)).toEqual({ roundsUsed: 1, spentMicroUsd: 1_350_000n });
    expect(await runs.runSpend(first)).toBe(1_350_000n);
    // The run is cancelled (the set is replaced) and a second run of the same product starts: the count goes on.
    expect(await runs.cancelUnscoped({ evidenceId: f.evidenceId }, 'SET_REPLACED')).toEqual([first]);
    await q('UPDATE photo_model_runs SET created_at = created_at - interval \'2 days\' WHERE id = $1', [first]);
    const second = await enrolled(f);
    await ledger(second, 660_000);
    expect(await runs.productUsage(f.productId)).toEqual({ roundsUsed: 1, spentMicroUsd: 2_010_000n });
    const v2 = await firstVersion(second);
    // Another product's spend is its own.
    expect(await runs.productUsage((await fixture()).productId)).toEqual({ roundsUsed: 0, spentMicroUsd: 0n });

    // Rounds: with a cap of 2, one more round is allowed (1 used on the first run), then none.
    const two = { ...caps, maxRounds: 2 };
    expect((await rounds.queueRound({ vendorId: f.vendorId, runId: second, createdById: f.userId, caps: two, round: correction(v2, 1) })).kind).toBe('QUEUED');
    const claimed = await claimOf(second);
    await runs.advance(claimed, 'REVISE');
    await runs.advance({ ...claimed, step: 'REVISE' }, 'BUILD');
    const made = (await runs.recordVersion({ ...claimed, step: 'BUILD' }, newVersion()))!;
    await renderAndFinish(second, made.id, 2);
    expect(await rounds.queueRound({ vendorId: f.vendorId, runId: second, createdById: f.userId, caps: two, round: correction(v2, 1) })).toEqual({ kind: 'CAPPED', reason: 'ROUNDS' });
    expect((await run(second)).status).toBe('READY');

    // Spend: at 5.34 USD booked a round still starts; one micro dollar more and neither a round nor a new run does.
    await ledger(second, 5_340_000 - 2_010_000);
    expect((await rounds.queueRound({ vendorId: f.vendorId, runId: second, createdById: f.userId, caps, round: correction(v2, 1) })).kind).toBe('QUEUED');
    await runs.cancelUnscoped({ runId: second }, 'CANCELLED_BY_VENDOR');
    await ledger(second, 1, 'aborted');
    await q('UPDATE photo_model_runs SET created_at = created_at - interval \'2 days\' WHERE id = $1', [second]);
    expect(await runs.enrol(enrolInput(f))).toEqual({ kind: 'PRODUCT_CAPPED' });

    // An admin's reset: the product starts at zero; what is booked afterwards counts again; the ledger is untouched.
    expect(await runs.resetProductCaps(f.productId)).toBe(2);
    expect(await runs.productUsage(f.productId)).toEqual({ roundsUsed: 0, spentMicroUsd: 0n });
    expect(await runs.runSpend(first)).toBe(1_350_000n);
    await ledger(first, 200_000);
    expect(await runs.productUsage(f.productId)).toEqual({ roundsUsed: 0, spentMicroUsd: 200_000n });
    const third = await enrolled(f);
    expect((await run(third)).status).toBe('PENDING');
  });

  it('a failed later round leaves the run READY with its versions and the code; its round stays counted', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const v1 = await firstVersion(id);
    await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: correction(v1, 1) });
    const claimed = await claimOf(id);
    await runs.advance(claimed, 'REVISE');
    // The round's paid call was started: a round that fails before any start is given back (review of part 9, minor 5).
    expect(await runs.noteCall({ ...claimed, step: 'REVISE' }, 'REVISE', 'revise')).toMatchObject({ kind: 'NOTED' });
    await runs.advance({ ...claimed, step: 'REVISE' }, 'BUILD');
    const made = (await runs.recordVersion({ ...claimed, step: 'BUILD' }, newVersion()))!;
    await setRun(id, { worker_deadline_at: PAST });
    expect(await runs.enqueueAgain(await claimOf(id), 360)).toMatchObject({ tries: 2 });
    await setRun(id, { worker_deadline_at: PAST });
    expect(await runs.failRound(await claimOf(id), 'WORKER_TIMEOUT')).toBe(true);
    expect(await run(id)).toMatchObject({ status: 'READY', step: 'READY', failure_code: 'WORKER_TIMEOUT', round_id: null, rounds_used: 1, finished_at: null, purge_due: false });
    expect((await runs.versionsOfRunUnscoped(id)).map((row) => [row.n, row.status, row.failureCode])).toEqual([[2, 'FAILED', 'WORKER_TIMEOUT'], [1, 'READY', null]]);
    expect(made.n).toBe(2);
    // The vendor can correct again from the version that stands.
    expect((await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: correction(v1, 1) })).kind).toBe('QUEUED');
    expect((await run(id)).failure_code).toBeNull();
  });
});

describe('OC-10a part 2b: the purge in two phases and the delete rules (spec D8, review B1)', () => {
  /**
   * The second phase for the cases that are not about the grace. `claimPurge` takes no grace below a render job's deadline
   * (review of part 3c, minor 4), so the ended runs of this check are aged past the default grace first.
   */
  const aged = () => q(`UPDATE photo_model_runs SET finished_at = finished_at - interval '31 minutes'
    WHERE id = ANY($1::text[]) AND finished_at IS NOT NULL AND finished_at > now() - interval '31 minutes'`, [ids.runs]);
  const purgeNow = async () => { await aged(); return runs.claimPurge(50); };
  const endedAgo = (id: string, minutes: number) => q(`UPDATE photo_model_runs SET finished_at = now() - ($2::int * interval '1 minute') WHERE id = $1`, [id, minutes]);

  it('a live run with a live set is neither ended nor claimed; a cancelled run is claimed once after its grace and keeps its row and texts', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const v1 = await firstVersion(id);
    expect(await runs.endDueRuns(50)).toEqual([]);
    expect(await purgeNow()).toEqual([]);
    expect(await runs.cancelForVendor((await vendor()).vendorId, id)).toBe(false);
    expect(await runs.cancelForVendor(f.vendorId, id)).toBe(true);
    expect(await runs.cancelForVendor(f.vendorId, id)).toBe(false);
    expect(await run(id)).toMatchObject({ status: 'CANCELLED', failure_code: 'CANCELLED_BY_VENDOR', purge_due: true, purged_at: null });
    expect((await run(id)).finished_at).not.toBeNull();
    // Not yet: the grace of 30 minutes has not passed.
    expect(await runs.claimPurge(50)).toEqual([]);
    await aged();
    const claims = await Promise.all(stores.map((store) => store.runs.claimPurge(50)));
    expect(claims.flat()).toEqual([{ id }]);
    expect(await purgeNow()).toEqual([]);
    expect((await runs.versionsForVendor(f.vendorId, id))[0]).toMatchObject({ id: v1, filesPurged: false });
    expect(await runs.markPurged(id)).toBe('KEPT');
    expect(await runs.markPurged(id)).toBeNull();
    const row = await run(id);
    expect(row).toMatchObject({ status: 'CANCELLED', purge_lease_until: null });
    expect(row.purged_at).not.toBeNull();
    // The version's texts, checks and keys stay; the reads say that the keys point at nothing.
    expect(await versionRow(v1)).toMatchObject({ status: 'READY', checks: [{ code: 'DETAIL_UNCHECKED', layer: 'detail', status: 'UNCHECKED', params: {} }] });
    expect((await runs.versionsForVendor(f.vendorId, id))[0]).toMatchObject({ id: v1, filesPurged: true });
    expect((await runs.versionsOfProductForVendor(f.vendorId, f.productId, 10))[0]).toMatchObject({ id: v1, filesPurged: true });
    expect(await purgeNow()).toEqual([]);
    // A failed purge is retried after its lease.
    const g = await fixture();
    const other = await enrolled(g);
    await runs.cancelForVendor(g.vendorId, other);
    expect(await purgeNow()).toEqual([{ id: other }]);
    expect(await purgeNow()).toEqual([]);
    await setRun(other, { purge_lease_until: PAST });
    expect(await purgeNow()).toEqual([{ id: other }]);
    expect(await runs.markPurged(other)).toBe('KEPT');
  });

  it('review B1: a run cancelled while a render job is out is not claimable by the purge until the grace has passed, and the job is told to stop', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const claimed = await claimOf(id);
    await runs.advance(claimed, 'DRAFT');
    await runs.advance({ ...claimed, step: 'DRAFT' }, 'BUILD');
    const made = (await runs.recordVersion({ ...claimed, step: 'BUILD' }, newVersion()))!;
    const job = { runId: id, step: 'RENDER' as const, tries: 1 };
    expect(await runs.workerMayWrite(job)).toBe(true);
    expect(await runs.workerMayWrite({ ...job, tries: 2 })).toBe(false);
    expect(await runs.workerMayWrite({ ...job, step: 'SCAN_MEASURE' })).toBe(false);

    expect(await runs.cancelForVendor(f.vendorId, id)).toBe(true);
    // The worker, inside Blender right now, asks before it uploads and is told no; its row write changes nothing.
    expect(await runs.workerMayWrite(job)).toBe(false);
    expect(await runs.recordRenderResult({ versionId: made.id, runId: id, n: 1, tries: 1, glbKey: photoModelGlbKey(id, 1, SHA), renders: rendersOf(id, 1), validation: {} })).toBe(false);
    expect(await versionRow(made.id)).toMatchObject({ status: 'FAILED', failure_code: 'RUN_ENDED' });
    // Whatever it uploaded before it asked is still under the prefix: nothing is deleted until the grace is over.
    expect(await runs.claimPurge(50)).toEqual([]);
    expect(await runs.claimPurge(50, 1500)).toEqual([]);
    // Review of part 3c, minor 4: a grace below a render job's deadline (1500 s) is refused, since the job may upload until then.
    await expect(runs.claimPurge(50, 600)).rejects.toMatchObject({ code: 'INPUT_INVALID' });
    await expect(runs.claimPurge(50, 0)).rejects.toMatchObject({ code: 'INPUT_INVALID' });
    await endedAgo(id, 26);
    expect(await runs.claimPurge(50)).toEqual([]);
    // A caller's own grace, at the smallest value taken (25 minutes).
    expect(await runs.claimPurge(50, 1500)).toEqual([{ id }]);
    await setRun(id, { purge_lease_until: null });
    await endedAgo(id, 29);
    expect(await runs.claimPurge(50)).toEqual([]);
    await endedAgo(id, 31);
    expect(await runs.claimPurge(50)).toEqual([{ id }]);
    expect(await runs.markPurged(id)).toBe('KEPT');
  });

  it('review B1: a run cancelled while a runner is in the middle of a step: the runner writes nothing more, and the purge waits for the grace', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const claimed = await claimOf(id);
    await runs.advance(claimed, 'DRAFT');
    await runs.advance({ ...claimed, step: 'DRAFT' }, 'BUILD', { draft: { boxes: [] } });
    const atBuild = { ...claimed, step: 'BUILD' as const };
    expect(await runs.cancelUnscoped({ runId: id }, 'ADMIN')).toEqual([id]);
    // The runner asks before it writes build.glb (renew) and is told no; none of its row writes lands.
    expect(await runs.renew(atBuild)).toBe(false);
    expect(await runs.saveWork(atBuild, { draft: {} })).toBe(false);
    expect(await runs.advance(atBuild, 'FIX')).toBe(false);
    expect(await runs.recordVersion(atBuild, newVersion())).toBeNull();
    expect(await runs.failRound(atBuild, 'INTERNAL')).toBe(false);
    expect(await count('photo_model_versions', 'run_id = $1', [id])).toBe(0);
    expect(await run(id)).toMatchObject({ status: 'CANCELLED', failure_code: 'ADMIN', lease_token: null, work: null });
    expect(await runs.claimPurge(50)).toEqual([]);
    await endedAgo(id, 31);
    expect(await runs.claimPurge(50)).toEqual([{ id }]);
    expect(await runs.markPurged(id)).toBe('KEPT');
  });

  it('a set that ends (approval, withdrawal, a withdrawn consent, an admin, the 30 days) ends its run without anyone telling the run', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const v1 = await firstVersion(id, { questions: [{ source: 'CHECK', code: 'LEG_COUNT', kind: 'COUNT' }] });
    await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: { origin: 'PHOTOS_ADDED', baseVersionId: v1 } });
    const claimed = await claimOf(id);
    await runs.advance(claimed, 'REVISE');
    await runs.advance({ ...claimed, step: 'REVISE' }, 'BUILD');
    const rendering = (await runs.recordVersion({ ...claimed, step: 'BUILD' }, newVersion()))!;
    expect(await runs.endDueRuns(50)).toEqual([]);
    await q(`UPDATE capture_evidence SET expires_at = ${EXPIRED_NOW} WHERE id = $1`, [f.evidenceId]);
    expect(await runs.endDueRuns(50)).toEqual([{ id }]);
    expect(await runs.endDueRuns(50)).toEqual([]);
    // Ended before any file is deleted: EXPIRED with the reason, no round, nothing open, nothing the worker could write to.
    expect(await run(id)).toMatchObject({ status: 'EXPIRED', failure_code: 'EVIDENCE_GONE', round_id: null, worker_tries: 0, lease_token: null, purged_at: null, purge_lease_until: null });
    expect(await versionRow(rendering.id)).toMatchObject({ status: 'FAILED', failure_code: 'RUN_ENDED' });
    expect(await rounds.questionsOfRunUnscoped(id, 'OPEN')).toEqual([]);
    expect(await runs.workerMayWrite({ runId: id, step: 'RENDER', tries: 1 })).toBe(false);
    expect(await runs.recordRenderResult({ versionId: rendering.id, runId: id, n: 2, tries: 1, glbKey: photoModelGlbKey(id, 2, SHA), renders: rendersOf(id, 2), validation: {} })).toBe(false);
    // The files wait for the grace, then go.
    expect(await runs.claimPurge(50)).toEqual([]);
    expect(await purgeNow()).toEqual([{ id }]);
    expect(await runs.markPurged(id)).toBe('KEPT');
    // A purged run still counts against the product's caps.
    expect((await runs.productUsage(f.productId)).roundsUsed).toBe(1);
    // A purged set is the same to the run as an expired one.
    const g = await fixture();
    const purgedSet = await enrolled(g);
    await q(`UPDATE capture_evidence SET purged_at = now(), expires_at = ${EXPIRED_NOW} WHERE id = $1`, [g.evidenceId]);
    expect(await runs.endDueRuns(50)).toEqual([{ id: purgedSet }]);
    expect((await run(purgedSet)).failure_code).toBe('EVIDENCE_GONE');
  });

  it('the run\'s own date, a soft-deleted product and a deleted set end it, each with its reason; a runner that still held it changes nothing', async () => {
    const dated = await enrolled(await fixture());
    await setRun(dated, { purge_due_at: PAST });
    const soft = await fixture();
    const softRun = await enrolled(soft);
    await q('UPDATE products SET deleted_at = now() WHERE id = $1', [soft.productId]);
    const gone = await fixture();
    const setGone = await enrolled(gone);
    await q('DELETE FROM capture_evidence WHERE id = $1', [gone.evidenceId]);
    expect((await run(setGone)).evidence_id).toBeNull();
    const f = await fixture();
    const heldRun = await enrolled(f);
    await q(`UPDATE photo_model_runs SET created_at = created_at - interval '1 hour' WHERE id = $1`, [heldRun]);
    const held = await claimOf(heldRun);
    await q(`UPDATE capture_evidence SET expires_at = ${EXPIRED_NOW} WHERE id = $1`, [f.evidenceId]);

    const ended = (await runs.endDueRuns(50)).map((row) => row.id).sort();
    expect(ended).toEqual([dated, softRun, setGone, heldRun].sort());
    expect((await run(dated)).failure_code).toBe('PURGE_DUE');
    expect((await run(softRun)).failure_code).toBe('PRODUCT_GONE');
    expect((await run(setGone)).failure_code).toBe('EVIDENCE_GONE');
    expect(await run(heldRun)).toMatchObject({ status: 'EXPIRED', failure_code: 'EVIDENCE_GONE', lease_token: null });
    expect(await runs.renew(held)).toBe(false);
    expect(await runs.advance(held, 'DRAFT')).toBe(false);
    expect(await runs.claim()).toBeNull();
    expect((await purgeNow()).map((row) => row.id).sort()).toEqual(ended);
    for (const id of ended) expect(await runs.markPurged(id)).toBe('KEPT');
  });

  it('deleting the product leaves the run for the purge, which then deletes the row with its versions, corrections and questions', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const v1 = await firstVersion(id, { questions: [{ source: 'CHECK', code: 'LEG_COUNT', kind: 'COUNT' }] });
    await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: correction(v1) });
    await ledger(id, 310_000);
    await q('DELETE FROM products WHERE id = $1', [f.productId]);
    // The row outlives its product: only it says which prefix still holds photo pixels.
    expect(await run(id)).toMatchObject({ product_id: null, vendor_id: f.vendorId, status: 'PENDING' });
    expect(await count('photo_model_versions', 'run_id = $1', [id])).toBe(1);
    expect(await runs.endDueRuns(50)).toEqual([{ id }]);
    expect(await run(id)).toMatchObject({ status: 'EXPIRED', failure_code: 'PRODUCT_GONE' });
    expect(await runs.claim()).toBeNull();
    expect(await purgeNow()).toEqual([{ id }]);
    expect(await runs.markPurged(id)).toBe('DELETED');
    expect(await count('photo_model_runs', 'id = $1', [id])).toBe(0);
    expect(await count('photo_model_versions', 'run_id = $1', [id])).toBe(0);
    expect(await count('photo_model_corrections', 'run_id = $1', [id])).toBe(0);
    expect(await count('photo_model_questions', 'run_id = $1', [id])).toBe(0);
    // The ledger stands alone: the spend of a deleted run is still booked.
    expect(await runs.runSpend(id)).toBe(310_000n);
  });

  it('deleting the vendor (and with it the products) leaves the runs for the purge; deleting a user only nulls the references', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const v1 = await firstVersion(id);
    const member = randomUUID();
    ids.users.push(member);
    await q(`INSERT INTO users(id, email, password_hash, role, name, updated_at) VALUES ($1, $2, 'x', 'VENDOR_USER', 'OC-10a 2b member', now())`, [member, `oc10a2b-${member}@test.local`]);
    await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: member, caps, round: correction(v1, 1) });
    await q('DELETE FROM users WHERE id = $1', [member]);
    expect(await count('photo_model_corrections', 'run_id = $1 AND created_by_id IS NULL', [id])).toBe(1);

    await q('DELETE FROM capture_evidence WHERE id = $1', [f.evidenceId]);
    await q('DELETE FROM vendor_profiles WHERE id = $1', [f.vendorId]);
    expect(await count('products', 'id = $1', [f.productId])).toBe(0);
    expect(await run(id)).toMatchObject({ product_id: null, vendor_id: null, evidence_id: null, started_by_id: f.userId });
    await q('DELETE FROM users WHERE id = $1', [f.userId]);
    expect((await run(id)).started_by_id).toBeNull();
    expect(await runs.endDueRuns(50)).toEqual([{ id }]);
    expect(await run(id)).toMatchObject({ status: 'EXPIRED', failure_code: 'PRODUCT_GONE' });
    expect(await purgeNow()).toEqual([{ id }]);
    expect(await runs.markPurged(id)).toBe('DELETED');
    expect(await count('photo_model_versions', 'run_id = $1', [id])).toBe(0);
  });

  it('review minor 5: the texts of a purged run go once its product has been deleted for 30 days, not before, and never while files remain', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const v1 = await firstVersion(id);
    await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: correction(v1) });
    await q('UPDATE products SET deleted_at = now() WHERE id = $1', [f.productId]);
    await runs.endDueRuns(50);
    const before = await runs.deleteRunsOfDeletedProducts();
    await q(`UPDATE products SET deleted_at = now() - interval '31 days' WHERE id = $1`, [f.productId]);
    // Deleted long ago, but its files are not purged yet: the row is the only record of the prefix.
    expect(await runs.deleteRunsOfDeletedProducts()).toBe(0);
    expect(before).toBe(0);
    expect(await purgeNow()).toEqual([{ id }]);
    expect(await runs.markPurged(id)).toBe('KEPT');
    await q(`UPDATE products SET deleted_at = now() - interval '29 days' WHERE id = $1`, [f.productId]);
    expect(await runs.deleteRunsOfDeletedProducts()).toBe(0);
    expect(await count('photo_model_corrections', 'run_id = $1', [id])).toBe(2);
    await q(`UPDATE products SET deleted_at = now() - interval '31 days' WHERE id = $1`, [f.productId]);
    expect(await runs.deleteRunsOfDeletedProducts()).toBe(1);
    expect(await count('photo_model_runs', 'id = $1', [id])).toBe(0);
    expect(await count('photo_model_corrections', 'run_id = $1', [id])).toBe(0);
    expect(await count('photo_model_versions', 'run_id = $1', [id])).toBe(0);
  });

  it('the overdue figure counts runs whose files are a day past their deletion time', async () => {
    const before = await runs.purgeOverdueCount();
    const id = await insertRun(await fixture(), { ...ENDED, purge_due_at: PAST });
    expect(await runs.purgeOverdueCount()).toBe(before + 1);
    expect(await runs.claimPurge(50)).toEqual([{ id }]);
    expect(await runs.markPurged(id)).toBe('KEPT');
    expect(await runs.purgeOverdueCount()).toBe(before);
  });
});

describe('OC-10a part 2b: the database review (M2 to M6 and the minors)', () => {
  /** A run claimed and advanced to DRAFT in its first round. */
  async function atDraft(f: Awaited<ReturnType<typeof fixture>>): Promise<{ id: string; claimed: ClaimedRun }> {
    const id = await enrolled(f);
    const claimed = await claimOf(id);
    expect(await runs.advance(claimed, 'DRAFT')).toBe(true);
    return { id, claimed: { ...claimed, step: 'DRAFT' } };
  }

  it('review M2: a run that is cancelled while recordVersion waits for its row leaves no version behind', async () => {
    const f = await fixture();
    const { id, claimed } = await atDraft(f);
    expect(await runs.advance(claimed, 'BUILD')).toBe(true);
    await observer.query('BEGIN');
    let pending: Promise<{ id: string; n: number } | null>;
    try {
      await observer.query('SELECT id FROM photo_model_runs WHERE id = $1 FOR UPDATE', [id]);
      // recordVersion starts by locking the run under its lease: it waits here for the transaction that holds the row.
      pending = runs.recordVersion({ ...claimed, step: 'BUILD' }, newVersion());
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(await count('photo_model_versions', 'run_id = $1', [id])).toBe(0);
      await observer.query(`UPDATE photo_model_runs SET status = 'CANCELLED', failure_code = 'ADMIN', finished_at = now(), lease_until = NULL, lease_token = NULL,
        round_id = NULL, round_origin = NULL, work = NULL WHERE id = $1`, [id]);
      await observer.query('COMMIT');
    } catch (error) {
      await observer.query('ROLLBACK');
      throw error;
    }
    expect(await pending).toBeNull();
    expect(await count('photo_model_versions', 'run_id = $1', [id])).toBe(0);
    expect((await run(id)).status).toBe('CANCELLED');
    // The step is part of the guard: a claim object that still says DRAFT cannot make a version either.
    const g = await atDraft(await fixture());
    expect(await runs.advance(g.claimed, 'BUILD')).toBe(true);
    await setRun(g.id, { step: 'FIX' });
    expect(await runs.recordVersion({ ...g.claimed, step: 'BUILD' }, newVersion())).toBeNull();
    expect(await count('photo_model_versions', 'run_id = $1', [g.id])).toBe(0);
  });

  it('review M3: two BUSY answers and then a draft: a start that was never billed is given back and the draft can still be made', async () => {
    const { id, claimed } = await atDraft(await fixture());
    for (let busy = 0; busy < 2; busy++) {
      expect(await runs.noteCall(claimed, 'FIRST', 'draft')).toEqual({ kind: 'NOTED', started: ['draft'] });
      expect(await runs.unnoteCall(claimed, 'draft')).toEqual([]);
    }
    expect((await run(id)).round_tasks).toEqual([]);
    expect(await runs.noteCall(claimed, 'FIRST', 'draft')).toEqual({ kind: 'NOTED', started: ['draft'] });
    // Only the last entry is given back, and only when it is that task.
    expect(await runs.noteCall(claimed, 'FIRST', 'repair')).toEqual({ kind: 'NOTED', started: ['draft', 'repair'] });
    expect(await runs.unnoteCall(claimed, 'draft')).toBeNull();
    expect(await runs.unnoteCall(claimed, 'repair')).toEqual(['draft']);
    expect((await run(id)).round_tasks).toEqual(['draft']);
    // Through a release and a new claim the count is still the row's.
    expect(await runs.release(claimed, { afterMs: 1000, countAttempt: false, code: 'AI_BUSY' })).toBe(true);
    await setRun(id, { next_attempt_at: PAST });
    expect((await claimOf(id)).roundTasks).toEqual(['draft']);
  });

  it('review M4: the bound on a round\'s calls is enforced on the row: once per task, one retry, never a third, at most twice the kind\'s tasks', async () => {
    const f = await fixture();
    const { id, claimed } = await atDraft(f);
    const noted = (started: string[]) => ({ kind: 'NOTED', started });
    expect(await runs.noteCall(claimed, 'FIRST', 'draft')).toEqual(noted(['draft']));
    // A second first start is refused; a retry needs the caps and exactly one earlier start.
    expect(await runs.noteCall(claimed, 'FIRST', 'draft')).toEqual({ kind: 'REFUSED' });
    expect(await runs.noteCall(claimed, 'FIRST', 'repair', { retry: true, caps })).toEqual({ kind: 'REFUSED' });
    expect(await runs.noteCall(claimed, 'FIRST', 'draft', { retry: true, caps })).toEqual(noted(['draft', 'draft']));
    expect(await runs.noteCall(claimed, 'FIRST', 'draft', { retry: true, caps })).toEqual({ kind: 'REFUSED' });
    // The claim object still remembers an empty list; what comes back is the row's.
    expect(claimed.roundTasks).toEqual([]);
    expect(await runs.noteCall(claimed, 'FIRST', 'repair')).toEqual(noted(['draft', 'draft', 'repair']));
    // A task of another kind's list is refused.
    expect(await runs.noteCall(claimed, 'FIRST', 'revise')).toEqual({ kind: 'REFUSED' });
    // All five tasks twice make ten; the eleventh start of anything is refused, and the database refuses an eleventh entry too.
    for (const task of ['repair', 'fix', 'fix', 'frame', 'frame', 'frameFix', 'frameFix'] as const) {
      const outcome = await runs.noteCall(claimed, 'FIRST', task, { retry: (await run(id)).round_tasks.includes(task), caps });
      expect(outcome.kind).toBe('NOTED');
    }
    expect((await run(id)).round_tasks).toHaveLength(10);
    for (const task of ['draft', 'repair', 'fix', 'frame', 'frameFix'] as const) {
      expect(await runs.noteCall(claimed, 'FIRST', task)).toEqual({ kind: 'REFUSED' });
      expect(await runs.noteCall(claimed, 'FIRST', task, { retry: true, caps })).toEqual({ kind: 'REFUSED' });
    }
    await expect(q(`UPDATE photo_model_runs SET round_tasks = round_tasks || '"draft"'::jsonb WHERE id = $1`, [id])).rejects.toMatchObject({ constraint: 'photo_model_runs_round_tasks_check' });

    // Review of part 8 (minor 6): the kind is the row's own round's: a first round never takes FRAME's or REVISE's tasks.
    const first = await atDraft(await fixture());
    expect(await runs.noteCall(first.claimed, 'FRAME', 'frame')).toEqual({ kind: 'REFUSED' });
    expect(await runs.noteCall(first.claimed, 'REVISE', 'revise')).toEqual({ kind: 'REFUSED' });
    expect((await run(first.id)).round_tasks).toEqual([]);

    // Per kind, on real rounds: a frame round holds at most 2 x 2 starts, a revise round 2 x 3.
    const atRound = async (layer: 'FRAME' | 'PARTS', to: 'FRAME' | 'REVISE') => {
      const g = await fixture();
      const id2 = await enrolled(g);
      const v1 = await firstVersion(id2);
      const parsed = parseCorrectionRound({ layer, points: [{ text: 'Arka ayak daha kısa' }] }, { frameCount: 3 });
      if (!parsed.ok) throw new Error(parsed.code);
      expect(await rounds.queueRound({ vendorId: g.vendorId, runId: id2, createdById: g.userId, caps, round: { origin: 'CORRECTION', layer, baseVersionId: v1, points: parsed.points } })).toMatchObject({ kind: 'QUEUED' });
      const claimed2 = await claimOf(id2);
      expect(await runs.advance(claimed2, to)).toBe(true);
      return { id: id2, claimed: { ...claimed2, step: to } };
    };
    const frame = await atRound('FRAME', 'FRAME');
    for (const [task, retry] of [['frame', false], ['frame', true], ['frameFix', false], ['frameFix', true]] as const) {
      expect((await runs.noteCall(frame.claimed, 'FRAME', task, { retry, caps })).kind).toBe('NOTED');
    }
    expect(await runs.noteCall(frame.claimed, 'FRAME', 'frame', { retry: true, caps })).toEqual({ kind: 'REFUSED' });
    expect(await runs.noteCall(frame.claimed, 'FRAME', 'draft')).toEqual({ kind: 'REFUSED' });
    // A FRAME round at FRAME is not FIRST nor REVISE, whatever the caller says.
    expect(await runs.noteCall(frame.claimed, 'FIRST', 'draft')).toEqual({ kind: 'REFUSED' });
    expect((await run(frame.id)).round_tasks).toEqual(['frame', 'frame', 'frameFix', 'frameFix']);
    const revise = await atRound('PARTS', 'REVISE');
    expect(await runs.noteCall(revise.claimed, 'FRAME', 'frame')).toEqual({ kind: 'REFUSED' });
    for (const task of ['revise', 'repair', 'fix'] as const) {
      expect((await runs.noteCall(revise.claimed, 'REVISE', task)).kind).toBe('NOTED');
      expect((await runs.noteCall(revise.claimed, 'REVISE', task, { retry: true, caps })).kind).toBe('NOTED');
    }
    expect(await runs.noteCall(revise.claimed, 'REVISE', 'frame')).toEqual({ kind: 'REFUSED' });
    expect((await run(revise.id)).round_tasks).toHaveLength(6);
    // A FRAME correction run as PARTS is a REVISE round at REVISE.
    const asParts = await atRound('FRAME', 'REVISE');
    expect(await runs.noteCall(asParts.claimed, 'FRAME', 'frame')).toEqual({ kind: 'REFUSED' });
    expect(await runs.noteCall(asParts.claimed, 'REVISE', 'revise')).toMatchObject({ kind: 'NOTED' });
  });

  it('review M4: no retry starts once the product\'s booked spend has reached its cap', async () => {
    const f = await fixture();
    const { id, claimed } = await atDraft(f);
    expect((await runs.noteCall(claimed, 'FIRST', 'draft')).kind).toBe('NOTED');
    await ledger(id, 5_999_999, 'timeout');
    expect((await runs.noteCall(claimed, 'FIRST', 'draft', { retry: true, caps })).kind).toBe('NOTED');
    expect((await runs.noteCall(claimed, 'FIRST', 'repair')).kind).toBe('NOTED');
    await ledger(id, 1, 'timeout');
    expect(await runs.noteCall(claimed, 'FIRST', 'repair', { retry: true, caps })).toEqual({ kind: 'PRODUCT_CAPPED' });
    expect((await run(id)).round_tasks).toEqual(['draft', 'draft', 'repair']);
    // A different task of the round is still a first start: the round may finish what it began.
    expect((await runs.noteCall(claimed, 'FIRST', 'fix')).kind).toBe('NOTED');
  });

  it('review M5: an ANSWER round that fails gives the vendor\'s answers back and closes the failed version\'s questions', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const v1 = await firstVersion(id, {
      questions: [{ source: 'CHECK', code: 'LEG_COUNT', kind: 'COUNT' }, { source: 'MODEL', code: 'UNCERTAIN', kind: 'TEXT', text: 'Arka panel belli degil' }],
    });
    const [legs] = await rounds.questionsOfRunUnscoped(id, 'OPEN');
    const answer = () => rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: { origin: 'ANSWER', baseVersionId: v1, answers: [{ questionId: legs!.id, answer: { count: 3 } }] } });
    const queued = await answer();
    expect(queued.kind).toBe('QUEUED');
    const roundId = queued.kind === 'QUEUED' ? queued.roundId : '';
    const claimed = await claimOf(id);
    expect((await rounds.answersOfRound(id, roundId)).map((row) => [row.code, row.answer])).toEqual([['LEG_COUNT', { count: 3 }]]);
    await runs.advance(claimed, 'REVISE');
    // The round's paid call was started: a round that fails before any start is given back (review of part 9, minor 5).
    expect(await runs.noteCall({ ...claimed, step: 'REVISE' }, 'REVISE', 'revise')).toMatchObject({ kind: 'NOTED' });
    await runs.advance({ ...claimed, step: 'REVISE' }, 'BUILD');
    const made = (await runs.recordVersion({ ...claimed, step: 'BUILD' }, newVersion({ questions: [{ source: 'CHECK', code: 'PART_FLOATS', kind: 'YES_NO' }] })))!;
    expect(await runs.recordRenderResult({ versionId: made.id, runId: id, n: 2, tries: 1, failureCode: 'RENDER_FAILED' })).toBe(true);
    expect(await runs.failRound(await claimOf(id), 'RENDER_FAILED')).toBe(true);
    expect(await run(id)).toMatchObject({ status: 'READY', step: 'READY', failure_code: 'RENDER_FAILED', rounds_used: 1 });
    const after = await rounds.questionsOfRunUnscoped(id);
    expect(after.map((row) => [row.code, row.status, row.answer, row.answerRoundId, row.versionId === v1])).toEqual([
      // The answer the failed round took is open again; nothing of it is left on the question.
      ['LEG_COUNT', 'OPEN', null, null, true],
      // What was open on the version that stands stays open.
      ['UNCERTAIN', 'OPEN', null, null, true],
      // The failed version's own question is closed: nobody is asked about a model that was never shown.
      ['PART_FLOATS', 'CLOSED', null, null, false],
    ]);
    expect((await one('SELECT answered_at, answered_by_id FROM photo_model_questions WHERE id = $1', [legs!.id]))).toEqual({ answered_at: null, answered_by_id: null });
    expect(await rounds.answersOfRound(id, roundId)).toEqual([]);
    // The vendor can send the answer again.
    expect((await answer()).kind).toBe('QUEUED');
    expect((await run(id)).rounds_used).toBe(2);
  });

  it('review M5: a round whose version was rendered but that died before finishRound is finished, not failed', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const v1 = await firstVersion(id, { questions: [{ source: 'CHECK', code: 'LEG_COUNT', kind: 'COUNT' }, { source: 'CHECK', code: 'PART_FLOATS', kind: 'YES_NO' }] });
    const [legs] = await rounds.questionsOfRunUnscoped(id, 'OPEN');
    await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: { origin: 'ANSWER', baseVersionId: v1, answers: [{ questionId: legs!.id, answer: { count: 4 } }] } });
    const claimed = await claimOf(id);
    await runs.advance(claimed, 'REVISE');
    await runs.advance({ ...claimed, step: 'REVISE' }, 'BUILD');
    const made = (await runs.recordVersion({ ...claimed, step: 'BUILD' }, newVersion()))!;
    expect(await runs.recordRenderResult({ versionId: made.id, runId: id, n: 2, tries: 1, glbKey: photoModelGlbKey(id, 2, SHA), renders: rendersOf(id, 2), validation: {} })).toBe(true);
    // The process dies after each claim; the third lapsed claim leaves the run to failInterrupted.
    await claimOf(id);
    await setRun(id, { attempts: 3, lease_until: PAST });
    expect(await runs.failInterrupted()).toBe(1);
    expect(await run(id)).toMatchObject({ status: 'READY', step: 'READY', failure_code: null, round_id: null, finished_at: null });
    expect((await runs.versionsOfRunUnscoped(id)).map((row) => [row.n, row.status])).toEqual([[2, 'READY'], [1, 'READY']]);
    // As finishRound leaves it: the answer stays with its round, what was open on the earlier version is closed.
    expect((await rounds.questionsOfRunUnscoped(id)).map((row) => [row.code, row.status, row.answer])).toEqual([['LEG_COUNT', 'ANSWERED', { count: 4 }], ['PART_FLOATS', 'CLOSED', null]]);
  });

  it('review M6: what a vendor reads or does is scoped to the vendor; another vendor\'s id finds nothing', async () => {
    const f = await fixture();
    const stranger = (await vendor()).vendorId;
    const id = await enrolled(f);
    const v1 = await firstVersion(id, { questions: [{ source: 'CHECK', code: 'LEG_COUNT', kind: 'COUNT' }] });
    const round = correction(v1);
    expect(await rounds.queueRound({ vendorId: stranger, runId: id, createdById: f.userId, caps, round })).toEqual({ kind: 'NOT_IDLE', status: null });
    expect((await run(id)).status).toBe('READY');
    expect((await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round })).kind).toBe('QUEUED');

    expect((await runs.liveRunForVendor(f.vendorId, f.productId))?.id).toBe(id);
    expect(await runs.liveRunForVendor(stranger, f.productId)).toBeNull();
    expect(await runs.latestRunForVendor(stranger, f.productId)).toBeNull();
    expect((await runs.versionsForVendor(f.vendorId, id)).map((row) => row.id)).toEqual([v1]);
    expect(await runs.versionsForVendor(stranger, id)).toEqual([]);
    expect(await runs.versionsOfProductForVendor(stranger, f.productId, 10)).toEqual([]);
    expect(await rounds.correctionsForVendor(f.vendorId, id)).toHaveLength(2);
    expect(await rounds.correctionsForVendor(stranger, id)).toEqual([]);
    expect(await rounds.questionsForVendor(f.vendorId, id, 'OPEN')).toHaveLength(1);
    expect(await rounds.questionsForVendor(stranger, id)).toEqual([]);
    expect(await runs.cancelForVendor(stranger, id)).toBe(false);
    expect((await run(id)).status).toBe('PENDING');
    expect(await runs.cancelForVendor(f.vendorId, id)).toBe(true);

    // The size answer of another vendor does not move the run.
    const g = await fixture();
    const sized = await enrolled(g);
    const claimed = await claimOf(sized);
    await runs.waitForWorker(claimed, 'SCAN_MEASURE', 300);
    await runs.recordScanResult({ runId: sized, tries: 1, measure: { height: 2 } });
    await runs.waitForVendor(await claimOf(sized), { declared: { height: 1 }, scan: { height: 2 } });
    expect(await runs.answerSizeQuestion({ vendorId: stranger, runId: sized, answer: { choice: 'USE_SCAN' }, answeredById: f.userId })).toBe(false);
    expect((await run(sized)).status).toBe('WAITING_VENDOR');
    expect(await runs.answerSizeQuestion({ vendorId: g.vendorId, runId: sized, answer: { choice: 'USE_SCAN' }, answeredById: g.userId })).toBe(true);
  });

  it('review minor 1: a step is left only from the step the run was claimed at, and what a worker job left on the row is cleared', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const claimed = await claimOf(id);
    expect(await runs.waitForWorker(claimed, 'SCAN_MEASURE', 300)).not.toBeNull();
    expect(await runs.recordScanResult({ runId: id, tries: 1, failureCode: 'SCAN_UNREADABLE' })).toBe(true);
    const back = await claimOf(id);
    // A claim object that still says PREPARE is the same lease but not the row's step: nothing moves.
    expect(await runs.advance({ ...back, step: 'PREPARE' }, 'DRAFT')).toBe(false);
    expect(await runs.waitForWorker({ ...back, step: 'PREPARE' }, 'SCAN_MEASURE', 300)).toBeNull();
    expect(await runs.advance(back, 'DRAFT')).toBe(true);
    expect(await run(id)).toMatchObject({ step: 'DRAFT', worker_tries: 0, worker_deadline_at: null, worker_result_at: null, worker_failure_code: null });
    const atSize = await enrolled(await fixture());
    const second = await claimOf(atSize);
    await expect(runs.waitForVendor(second, {})).rejects.toMatchObject({ code: 'STEP_NOT_ALLOWED' });
    await runs.waitForWorker(second, 'SCAN_MEASURE', 300);
    await runs.recordScanResult({ runId: atSize, tries: 1, measure: { height: 2 } });
    const measured = await claimOf(atSize);
    await setRun(atSize, { step: 'DRAFT' });
    expect(await runs.waitForVendor(measured, { scan: { height: 2 } })).toBe(false);
    expect(await count('photo_model_questions', 'run_id = $1', [atSize])).toBe(0);
  });

  it('review minor 2: a run whose set has ended takes no round, and a new enrolment ends it first instead of being refused by it', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const v1 = await firstVersion(id);
    await q(`UPDATE capture_evidence SET expires_at = ${EXPIRED_NOW} WHERE id = $1`, [f.evidenceId]);
    expect(await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: correction(v1) })).toEqual({ kind: 'RUN_ENDING' });
    expect(await run(id)).toMatchObject({ status: 'READY', rounds_used: 0 });
    expect(await count('photo_model_corrections', 'run_id = $1', [id])).toBe(0);
    // The vendor uploads a new set and presses the button before any sweep has run.
    const newSet = await photoSet(f.vendorId, f.productId, f.userId);
    const second = await enrolled({ ...f, evidenceId: newSet });
    expect(await run(id)).toMatchObject({ status: 'EXPIRED', failure_code: 'EVIDENCE_GONE' });
    expect(await run(second)).toMatchObject({ status: 'PENDING', evidence_id: newSet });
    // A live run whose set is live is still a conflict.
    expect(await runs.enrol(enrolInput({ ...f, evidenceId: newSet }))).toEqual({ kind: 'CONFLICT' });
  });

  it('review minors 7 and 8: the scan must be the product\'s; the product must be the vendor\'s and not deleted; the product lock is taken first', async () => {
    const f = await fixture();
    const other = await fixture();
    const foreignScan = await scan(other.productId);
    expect(await runs.enrol(enrolInput(f, foreignScan))).toEqual({ kind: 'SCAN_INVALID' });
    expect(await runs.enrol(enrolInput(f, randomUUID()))).toEqual({ kind: 'SCAN_INVALID' });
    expect(await count('photo_model_runs', 'product_id = $1', [f.productId])).toBe(0);
    // The enrolment waits for a transaction that holds the product's row (the product lock), and goes on when it is released.
    const ownScan = await scan(f.productId);
    await observer.query('BEGIN');
    let pending: ReturnType<PhotoModelRunStore['enrol']>;
    let settled = false;
    try {
      await observer.query('SELECT id FROM products WHERE id = $1 FOR UPDATE', [f.productId]);
      pending = runs.enrol(enrolInput(f, ownScan)).finally(() => { settled = true; });
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(settled).toBe(false);
    } finally {
      await observer.query('ROLLBACK');
    }
    const outcome = await pending;
    expect(outcome.kind).toBe('INSERTED');
    if (outcome.kind === 'INSERTED') ids.runs.push(outcome.id);
    const deleted = await fixture();
    await q('UPDATE products SET deleted_at = now() WHERE id = $1', [deleted.productId]);
    expect(await runs.enrol(enrolInput(deleted))).toEqual({ kind: 'NO_PRODUCT' });
  });

  it('review minor 13: a round\'s base is a version that exists, a version\'s parent is a version of its own run, and a question holds no control character', async () => {
    const f = await fixture();
    const id = await insertRun(f, IDLE);
    const ready = (runId: string) => ({ status: 'READY', rendered_at: PAST, renders: JSON.stringify(rendersOf(runId, 1)), glb_key: photoModelGlbKey(runId, 1, SHA) });
    const v1 = await insertVersion(id, ready(id));
    const other = await insertRun(await fixture(), IDLE);
    const foreign = await insertVersion(other, ready(other));
    const round = { status: 'PENDING', step: 'PREPARE', round_id: randomUUID(), round_origin: 'ANSWER' };
    await expect(setRun(id, { ...round, round_base_version_id: randomUUID() })).rejects.toMatchObject({ constraint: 'photo_model_runs_round_base_version_id_fkey' });
    await expect(setRun(id, { ...round, round_base_version_id: v1 })).resolves.toBeDefined();
    await setRun(id, { ...IDLE, round_base_version_id: null });
    await expect(insertVersion(id, { n: 2, origin: 'ANSWER', parent_version_id: foreign })).rejects.toMatchObject({ constraint: 'photo_model_versions_parent_same_run' });
    await expect(insertVersion(id, { n: 2, origin: 'ANSWER', parent_version_id: v1 })).resolves.toBeDefined();

    const NL = String.fromCharCode(10);
    const DEL = String.fromCharCode(127);
    const insert = (over: Row) => {
      const row: Row = { id: randomUUID(), run_id: id, version_id: v1, position: 0, source: 'MODEL', code: 'HANDLE_KIND', kind: 'CHOICE', text: 'Kulp nasil?', options: '["Cubuk","Dugme"]', ...over };
      const columns = Object.keys(row);
      return q(`INSERT INTO photo_model_questions (${columns.join(', ')}) VALUES (${columns.map((_column, index) => `$${index + 1}`).join(', ')})`, columns.map((column) => row[column]));
    };
    for (const text of [`Kulp${NL}nasil?`, `Kulp${String.fromCharCode(9)}nasil?`, `Kulp${DEL}nasil?`, `Kulp${String.fromCharCode(133)}nasil?`]) {
      await expect(insert({ text })).rejects.toMatchObject({ constraint: 'photo_model_questions_control_check' });
    }
    for (const options of [[`Cubuk${NL}`, 'Dugme'], [`Cu${String.fromCharCode(27)}buk`, 'Dugme'], [`Cubuk${DEL}`, 'Dugme'], ['Cubuk', `Dug${String.fromCharCode(1)}me`]]) {
      await expect(insert({ options: JSON.stringify(options) })).rejects.toMatchObject({ constraint: 'photo_model_questions_control_check' });
    }
    // Quotes, backslashes (also before a letter that would read as an escape) and other scripts are ordinary text.
    const BACKSLASH = String.fromCharCode(92);
    const fine = [`"Cubuk" ${BACKSLASH}n ${BACKSLASH}u0041 ${BACKSLASH}${BACKSLASH}t`, `Dugme ${BACKSLASH}"`, 'Düğme çıkıntılı'];
    await expect(insert({ options: JSON.stringify(fine) })).resolves.toBeDefined();
    expect((await one('SELECT options FROM photo_model_questions WHERE run_id = $1 AND position = 0', [id])).options).toEqual(fine);
  });

  it('review minor 14: an accept is written once; a version is accepted again only after its accept fields were cleared together', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const versionId = await firstVersion(id);
    const asset = await scan(f.productId);
    const second = await scan(f.productId);
    await setVersion(versionId, { asset_id: asset, accepted_at: PAST, accepted_by_id: f.userId, acceptance: '{"confirmedFails":["PART_FLOATS"]}' });
    for (const change of [
      { acceptance: '{"confirmedFails":[]}' }, { accepted_at: FAR }, { asset_id: second }, { accepted_by_id: ids.admin },
      { acceptance: null }, { accepted_at: null }, { asset_id: second, accepted_at: FAR, acceptance: '{}' },
    ]) {
      await expect(setVersion(versionId, change)).rejects.toMatchObject({ constraint: 'photo_model_versions_accept_once' });
    }
    // The asset and the user may go on their own (their ON DELETE SET NULL); the accept itself stays.
    await setVersion(versionId, { asset_id: null });
    await setVersion(versionId, { accepted_by_id: null });
    expect(await versionRow(versionId)).toMatchObject({ asset_id: null, accepted_by_id: null, acceptance: { confirmedFails: ['PART_FLOATS'] } });
    await expect(setVersion(versionId, { asset_id: second })).rejects.toMatchObject({ constraint: 'photo_model_versions_accept_once' });
    // Cleared together, the version can be accepted again (a failed or rejected asset).
    await setVersion(versionId, { asset_id: null, accepted_at: null, accepted_by_id: null, acceptance: null });
    await setVersion(versionId, { asset_id: second, accepted_at: PAST, accepted_by_id: f.userId, acceptance: '{"confirmedFails":[]}' });
    expect(await versionRow(versionId)).toMatchObject({ asset_id: second, acceptance: { confirmedFails: [] } });
  });
});

describe('second review of part 8 (minor 10): the round kind of noteCall, read from the row, for every round and step', () => {
  it('only the kind the row\'s round and step make is noted: FIRST for a first round, FRAME for a FRAME correction at FRAME, REVISE for every other', async () => {
    const rounds: { origin: string; layer: string | null }[] = [
      { origin: 'FIRST', layer: null }, { origin: 'CORRECTION', layer: 'FRAME' }, { origin: 'CORRECTION', layer: 'PARTS' }, { origin: 'CORRECTION', layer: 'SURFACE' },
      { origin: 'ANSWER', layer: null }, { origin: 'PHOTOS_ADDED', layer: null },
    ];
    const steps = ['PREPARE', 'DRAFT', 'REVISE', 'BUILD', 'FIX', 'FRAME'];
    const taskOf = { FIRST: 'draft', FRAME: 'frame', REVISE: 'revise' } as const;
    for (const round of rounds) {
      for (const step of steps) {
        const f = await fixture();
        const id = await insertRun(f);
        const base = await insertVersion(id);
        await setRun(id, {
          step, round_origin: round.origin, round_layer: round.layer, round_base_version_id: round.origin === 'FIRST' ? null : base,
        });
        const expected = round.origin === 'FIRST' ? 'FIRST' : round.layer === 'FRAME' && step === 'FRAME' ? 'FRAME' : 'REVISE';
        const claimed = await claimOf(id);
        for (const kind of ['FIRST', 'FRAME', 'REVISE'] as const) {
          const noted = await runs.noteCall(claimed, kind, taskOf[kind]);
          expect(noted.kind, `${round.origin}/${round.layer}/${step} as ${kind}`).toBe(kind === expected ? 'NOTED' : 'REFUSED');
        }
        expect((await run(id)).round_tasks, `${round.origin}/${round.layer}/${step}`).toEqual([taskOf[expected]]);
        await setRun(id, { ...ENDED, lease_token: null, lease_until: null, round_layer: null, round_base_version_id: null, round_tasks: '[]', work: null });
      }
    }
  });
});

describe('OC-10a part 8: the frame layer\'s steps and rows on the real store', () => {
  /** What the runner keeps of a frame on a version (`FrameRecord`), small. */
  const record = { schemaVersion: 1, applied: true, fixed: false, removed: ['leg'], parts: ['front_leg'], pieces: 2, legs: ['front_leg', 'front_leg (mirror)'], polylines: [] };

  it('a first round: BUILD -> FRAME, the frame answer kept on the row, frame and frameFix noted, the version written from FRAME with its frame record; a score key is refused', async () => {
    const id = await enrolled(await fixture());
    const claimed = await claimOf(id);
    expect(await runs.advance(claimed, 'DRAFT')).toBe(true);
    expect(await runs.advance({ ...claimed, step: 'DRAFT' }, 'BUILD', { draft: { boxes: [] } })).toBe(true);
    const atBuild = { ...claimed, step: 'BUILD' as const };
    expect(await runs.advance(atBuild, 'FRAME', { photoPlan: { photos: [0, 1, 2], edge: 1280 }, draft: { boxes: [] } })).toBe(true);
    const atFrame = { ...claimed, step: 'FRAME' as const };
    expect(await runs.saveWork(atFrame, { photoPlan: { photos: [0, 1, 2], edge: 1280 }, draft: { boxes: [] }, frame: { stage: 'ATTEMPT', json: { bars: [] } } })).toBe(true);
    expect((await run(id)).work).toMatchObject({ frame: { stage: 'ATTEMPT', json: { bars: [] } } });
    // Review of part 8 (minor 1): a kept paid answer starts the step's claims again.
    await setRun(id, { attempts: 2 });
    expect(await runs.saveWork(atFrame, { photoPlan: { photos: [0, 1, 2], edge: 1280 }, draft: { boxes: [] }, frame: { stage: 'ANSWERED', task: 'frame', json: { bars: [] }, attempt: null } }, { freshAttempts: true })).toBe(true);
    expect(await run(id)).toMatchObject({ attempts: 0, work: { frame: { stage: 'ANSWERED' } } });
    expect(await runs.saveWork(atFrame, { photoPlan: { photos: [0, 1, 2], edge: 1280 }, draft: { boxes: [] }, frame: { stage: 'ATTEMPT', json: { bars: [] } } })).toBe(true);
    expect(await runs.noteCall(atFrame, 'FIRST', 'frame')).toEqual({ kind: 'NOTED', started: ['frame'] });
    expect(await runs.noteCall(atFrame, 'FIRST', 'frameFix')).toEqual({ kind: 'NOTED', started: ['frame', 'frameFix'] });
    // A frame answer is a model's: a score key in it is refused like one in a draft (plan rule 21).
    await expect(runs.saveWork(atFrame, { frame: { stage: 'FINAL', json: { bars: [], score: 80 }, fixed: true } })).rejects.toMatchObject({ code: 'SCORE_KEY' });
    await expect(runs.recordVersion(atFrame, newVersion({ frame: { ...record, score: 1 } }))).rejects.toMatchObject({ code: 'SCORE_KEY' });
    const made = await runs.recordVersion(atFrame, newVersion({ frame: record }));
    expect(made).toMatchObject({ n: 1 });
    expect(await versionRow(made!.id)).toMatchObject({ frame: record, origin: 'FIRST', layer: null });
    expect(await run(id)).toMatchObject({ status: 'WAITING_WORKER', step: 'RENDER', work: null, round_tasks: ['frame', 'frameFix'] });
  });

  it('a FRAME correction: queued with its stated count, PREPARE -> FRAME (only for FRAME), its tasks frame and frameFix only, version 2 of layer FRAME from FRAME', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const v1 = await firstVersion(id, { frame: record });
    const parsed = parseCorrectionRound({ layer: 'FRAME', points: [{ text: 'Üç ayak var', counts: { LEGS: 3 } }] }, { frameCount: 3 });
    if (!parsed.ok) throw new Error(parsed.code);
    expect(await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: { origin: 'CORRECTION', layer: 'FRAME', baseVersionId: v1, points: parsed.points } })).toMatchObject({ kind: 'QUEUED' });
    expect(await run(id)).toMatchObject({ status: 'PENDING', step: 'PREPARE', round_layer: 'FRAME', rounds_used: 1 });
    const claimed = await claimOf(id);
    expect(claimed.round).toMatchObject({ origin: 'CORRECTION', layer: 'FRAME', baseVersionId: v1 });
    expect((await runs.versionForRunner(id, v1))!.frame).toEqual(record);
    expect(await runs.advance(claimed, 'FRAME', { photoPlan: { photos: [0, 1, 2], edge: 1280 } })).toBe(true);
    const atFrame = { ...claimed, step: 'FRAME' as const };
    expect(await runs.noteCall(atFrame, 'FRAME', 'frame')).toEqual({ kind: 'NOTED', started: ['frame'] });
    expect(await runs.noteCall(atFrame, 'FRAME', 'revise')).toEqual({ kind: 'REFUSED' });
    const made = await runs.recordVersion(atFrame, newVersion({ frame: { ...record, pieces: 4 } }));
    expect(await versionRow(made!.id)).toMatchObject({ n: 2, origin: 'CORRECTION', layer: 'FRAME', parent_version_id: v1, frame: { pieces: 4 } });
    expect(await renderAndFinish(id, made!.id, 2)).toBe(made!.id);
    expect(await run(id)).toMatchObject({ status: 'READY', round_id: null, round_layer: null, rounds_used: 1 });
  });

  it('PREPARE -> FRAME is refused for a PARTS round; a FRAME correction run as PARTS goes PREPARE -> REVISE -> BUILD with the revise tasks', async () => {
    const f = await fixture();
    const id = await enrolled(f);
    const v1 = await firstVersion(id);
    expect(await rounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: correction(v1, 1) })).toMatchObject({ kind: 'QUEUED' });
    const parts = await claimOf(id);
    await expect(runs.advance(parts, 'FRAME')).rejects.toMatchObject({ code: 'STEP_NOT_ALLOWED' });
    expect(await runs.failRound(parts, 'INTERNAL')).toBe(true);

    // Another product's run: its FRAME correction runs as PARTS.
    const g = await fixture();
    const other = await enrolled(g);
    const w1 = await firstVersion(other);
    const parsed = parseCorrectionRound({ layer: 'FRAME', points: [{ text: 'Ayaklar daha içeride' }] }, { frameCount: 3 });
    if (!parsed.ok) throw new Error(parsed.code);
    expect(await rounds.queueRound({ vendorId: g.vendorId, runId: other, createdById: g.userId, caps, round: { origin: 'CORRECTION', layer: 'FRAME', baseVersionId: w1, points: parsed.points } })).toMatchObject({ kind: 'QUEUED' });
    const claimed = await claimOf(other);
    expect(await runs.advance(claimed, 'REVISE', { photoPlan: { photos: [0, 1, 2], edge: 1280 }, frameSkip: 'NO_SCAN' })).toBe(true);
    expect(await runs.noteCall({ ...claimed, step: 'REVISE' }, 'REVISE', 'revise')).toEqual({ kind: 'NOTED', started: ['revise'] });
    expect(await runs.advance({ ...claimed, step: 'REVISE' }, 'BUILD', { draft: { boxes: [] }, frameSkip: 'NO_SCAN' })).toBe(true);
    const made = await runs.recordVersion({ ...claimed, step: 'BUILD' }, newVersion({ frame: { schemaVersion: 1, applied: false, why: 'NO_SCAN', ranAs: 'PARTS' } }));
    expect(await versionRow(made!.id)).toMatchObject({ layer: 'FRAME', frame: { applied: false, why: 'NO_SCAN', ranAs: 'PARTS' } });
  });
});

/**
 * OC-17 part B4 (spec §4): the credits port on the real stores. `TableCharge` keeps its charges in a table of this
 * disposable database and writes them in the transaction it is given, so what a rollback undoes is visible: a refused start
 * or revision leaves neither a run nor a charge; a refund commits with the statement that ended the round.
 */
describe('OC-17 B4: charges and refunds in the queueing and ending transactions', () => {
  const TABLE = `oc17_b4_charges_${tag}`;
  class TableCharge implements PhotoModelCharge {
    constructor(readonly allowance: Map<string, number>) {}
    async charge(vendorId: string, request: PhotoModelChargeRequest, db: PhotoModelDb): Promise<'OK' | 'EXHAUSTED'> {
      const [held] = await db.$queryRaw<{ id: string }[]>`SELECT key AS id FROM ${Prisma.raw(TABLE)} WHERE vendor_id = ${vendorId} AND key = ${request.operationKey}`;
      if (held) return 'OK';
      const [spent] = await db.$queryRaw<{ n: number }[]>`SELECT coalesce(sum(credits), 0)::int AS n FROM ${Prisma.raw(TABLE)} WHERE vendor_id = ${vendorId} AND NOT refunded`;
      if ((this.allowance.get(vendorId) ?? 0) - Number(spent?.n ?? 0) < request.credits) return 'EXHAUSTED';
      await db.$executeRaw`INSERT INTO ${Prisma.raw(TABLE)} (vendor_id, key, kind, credits) VALUES (${vendorId}, ${request.operationKey}, ${request.kind}, ${request.credits}::int)`;
      return 'OK';
    }
    async refund(vendorId: string, operationKey: string, db: PhotoModelDb): Promise<void> {
      await db.$executeRaw`UPDATE ${Prisma.raw(TABLE)} SET refunded = true WHERE vendor_id = ${vendorId} AND key = ${operationKey}`;
    }
  }
  const allowance = new Map<string, number>();
  let charged: PhotoModelRunStore;
  let chargedRounds: PhotoModelRoundStore;
  const charges = (vendorId: string) => q(`SELECT key, kind, credits, refunded FROM ${TABLE} WHERE vendor_id = $1 ORDER BY created_at, key`, [vendorId]);
  const enrolCharged = async (f: Awaited<ReturnType<typeof fixture>>, engine: 'FAST' | 'DETAILED' = 'FAST') => {
    const outcome = await charged.enrol({ ...enrolInput(f), engine });
    if (outcome.kind === 'INSERTED') ids.runs.push(outcome.id);
    return outcome;
  };

  beforeAll(async () => {
    await q(`CREATE TABLE ${TABLE} (vendor_id text NOT NULL, key text NOT NULL, kind text NOT NULL, credits int NOT NULL, refunded boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY (vendor_id, key))`);
    const charge = new TableCharge(allowance);
    charged = new PhotoModelRunStore(pools[0]!, charge);
    chargedRounds = new PhotoModelRoundStore(pools[0]!, charged);
  });
  afterAll(async () => { await q(`DROP TABLE IF EXISTS ${TABLE}`); });

  it('a start is charged with its run (FAST 10 under pm-<runId>-<roundId>); one the credits cannot pay leaves neither a run nor a charge', async () => {
    const f = await fixture();
    allowance.set(f.vendorId, 15);
    // DETAILED costs 20: refused in the store's own transaction ...
    expect(await enrolCharged(f, 'DETAILED')).toEqual({ kind: 'CREDITS_EXHAUSTED', credits: 20 });
    // ... and in a caller's (the start route's), which is rolled back by the throw.
    await expect(pools[0]!.$transaction((tx) => charged.enrol({ ...enrolInput(f), engine: 'DETAILED' }, tx))).rejects.toBeInstanceOf(PhotoModelCreditsExhausted);
    expect(await count('photo_model_runs', 'product_id = $1', [f.productId])).toBe(0);
    expect(await charges(f.vendorId)).toEqual([]);
    const started = await enrolCharged(f, 'FAST');
    expect(started.kind).toBe('INSERTED');
    const row = await run((started as { id: string }).id);
    expect(await charges(f.vendorId)).toEqual([{ key: `pm-${row.id}-${row.round_id}`, kind: 'photo_model_fast', credits: 10, refunded: false }]);
    // Working the round (claims, a resume after a lapsed lease) never charges again: only queueing does.
    const claimed = await claimOf(row.id, charged);
    await setRun(row.id, { lease_until: PAST });
    await claimOf(row.id, charged);
    expect(claimed.round.id).toBe(row.round_id);
    expect((await charges(f.vendorId)).length).toBe(1);
  });

  it('a failed first round is refunded with the failure, once; a later failRound on the lost lease gives nothing back again', async () => {
    const f = await fixture();
    allowance.set(f.vendorId, 100);
    const id = ((await enrolCharged(f, 'DETAILED')) as { id: string }).id;
    const claimed = await claimOf(id, charged);
    expect(await charged.failRound(claimed, 'INTERNAL')).toBe(true);
    expect(await run(id)).toMatchObject({ status: 'FAILED', round_id: null });
    expect(await charges(f.vendorId)).toEqual([{ key: `pm-${id}-${claimed.round.id}`, kind: 'photo_model_detailed', credits: 20, refunded: true }]);
    expect(await charged.failRound(claimed, 'INTERNAL')).toBe(false);
  });

  it('revisions: the first is free and stays free while revisions end without a version; a later one costs 5; one the credits cannot pay writes nothing', async () => {
    const f = await fixture();
    allowance.set(f.vendorId, 10);
    const id = ((await enrolCharged(f)) as { id: string }).id;
    const v1 = await firstVersion(id);
    // The first revision is free; it fails, so it made no version ...
    const free = await chargedRounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: correction(v1, 1) });
    expect(free.kind).toBe('QUEUED');
    expect(await charged.failRound(await claimOf(id, charged), 'INTERNAL')).toBe(true);
    // ... so the next one is still the free one. It makes version 2.
    expect((await chargedRounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: correction(v1, 1) })).kind).toBe('QUEUED');
    const claimed = await claimOf(id, charged);
    await charged.advance(claimed, 'REVISE');
    await charged.advance({ ...claimed, step: 'REVISE' }, 'BUILD');
    const made = (await charged.recordVersion({ ...claimed, step: 'BUILD' }, newVersion()))!;
    await renderAndFinish(id, made.id, made.n);
    expect((await charges(f.vendorId)).map((row) => row.credits)).toEqual([10]);
    // The allowance is used up by the start (10 of 10): the paid revision is refused and nothing is written.
    const before = await run(id);
    expect(await chargedRounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: correction(v1, 1) })).toEqual({ kind: 'CREDITS_EXHAUSTED', credits: 5 });
    expect(await run(id)).toMatchObject({ status: 'READY', round_id: null, rounds_used: before.rounds_used });
    expect(await count('photo_model_corrections', 'run_id = $1', [id])).toBe(2);
    allowance.set(f.vendorId, 15);
    const paid = await chargedRounds.queueRound({ vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: correction(v1, 1) });
    expect(paid.kind).toBe('QUEUED');
    expect((await charges(f.vendorId)).at(-1)).toEqual({ key: `pm-${id}-${(paid as { roundId: string }).roundId}`, kind: 'photo_model_revision', credits: 5, refunded: false });
    // A cancel while the paid revision is queued gives its 5 back; the start's 10 stays (its round made version 1).
    expect(await charged.cancelForVendor(f.vendorId, id)).toBe(true);
    expect((await charges(f.vendorId)).map((row) => [row.credits, row.refunded])).toEqual([[10, false], [5, true]]);
  });

  it('a run interrupted mid-round (its third claim used) is refunded by failInterrupted; the approve\'s end refunds a round in progress', async () => {
    const f = await fixture();
    allowance.set(f.vendorId, 100);
    const id = ((await enrolCharged(f)) as { id: string }).id;
    await setRun(id, { attempts: 3 });
    expect(await charged.failInterrupted()).toBeGreaterThanOrEqual(1);
    expect(await run(id)).toMatchObject({ status: 'FAILED', failure_code: 'INTERRUPTED' });
    expect((await charges(f.vendorId)).map((row) => [row.kind, row.refunded])).toEqual([['photo_model_fast', true]]);
    expect(await charged.failInterrupted()).toBe(0);

    const g = await fixture();
    allowance.set(g.vendorId, 100);
    const approved = ((await enrolCharged(g, 'DETAILED')) as { id: string }).id;
    expect(await pools[0]!.$transaction((tx) => charged.endAfterApproval(approved, tx))).toBe(true);
    expect(await run(approved)).toMatchObject({ status: 'EXPIRED', failure_code: 'MODEL_APPROVED', round_id: null });
    expect((await charges(g.vendorId)).map((row) => [row.kind, row.refunded])).toEqual([['photo_model_detailed', true]]);
  });

  it('owner 2026-12-14: the vendor\'s own cancel gives back only a round that started no paid call; a system cancel still does', async () => {
    const f = await fixture();
    allowance.set(f.vendorId, 100);
    const fast = ((await enrolCharged(f)) as { id: string }).id;
    await setRun(fast, { round_tasks: JSON.stringify(['draft']) });
    expect(await charged.cancelForVendor(f.vendorId, fast)).toBe(true);
    expect((await charges(f.vendorId)).map((row) => [row.kind, row.refunded])).toEqual([['photo_model_fast', false]]);

    const g = await fixture();
    allowance.set(g.vendorId, 100);
    const detailed = ((await enrolCharged(g, 'DETAILED')) as { id: string }).id;
    await setRun(detailed, { round_calls: 1 });
    expect(await charged.cancelForVendor(g.vendorId, detailed)).toBe(true);
    expect((await charges(g.vendorId)).map((row) => [row.kind, row.refunded])).toEqual([['photo_model_detailed', false]]);

    const h = await fixture();
    allowance.set(h.vendorId, 100);
    const system = ((await enrolCharged(h, 'DETAILED')) as { id: string }).id;
    await setRun(system, { round_calls: 2 });
    expect(await charged.cancelUnscoped({ runId: system }, 'CANCELLED_BY_ADMIN')).toEqual([system]);
    expect((await charges(h.vendorId)).map((row) => [row.kind, row.refunded])).toEqual([['photo_model_detailed', true]]);

    // OC-36: a round our own money ceiling holds is given back whenever the vendor cancels it.
    const w = await fixture();
    allowance.set(w.vendorId, 100);
    const held = ((await enrolCharged(w, 'DETAILED')) as { id: string }).id;
    await setRun(held, { round_calls: 3, status: 'WAITING_BUDGET', resume_at: FAR });
    expect(await charged.cancelForVendor(w.vendorId, held)).toBe(true);
    expect((await charges(w.vendorId)).map((row) => row.refunded)).toEqual([true]);
  });

  it('OC-36: other photos, a deleted product, a withdrawn set or consent give back only a round that started no paid call; a set that ran out gives it back', async () => {
    const refundOf = async (calls: number, end: (id: string, f: Awaited<ReturnType<typeof fixture>>) => Promise<unknown>) => {
      const f = await fixture();
      allowance.set(f.vendorId, 100);
      const id = ((await enrolCharged(f, 'DETAILED')) as { id: string }).id;
      await setRun(id, { round_calls: calls });
      await end(id, f);
      expect((await run(id)).round_id).toBeNull();
      return (await charges(f.vendorId))[0]!.refunded;
    };
    for (const reason of ['SET_REPLACED', 'PRODUCT_GONE', 'CONSENT_WITHDRAWN', 'EVIDENCE_GONE']) {
      const end = async (id: string, f: { evidenceId: string }) => {
        if (reason === 'EVIDENCE_GONE') await q(`UPDATE capture_evidence SET expires_at = ${EXPIRED_NOW} WHERE id = $1`, [f.evidenceId]);
        await charged.cancelUnscoped({ runId: id }, reason);
      };
      expect([reason, await refundOf(0, end), await refundOf(2, end)]).toEqual([reason, true, false]);
    }
    // The sweep's end follows the same rule.
    const swept = (created: string) => async (_id: string, f: { evidenceId: string }) => {
      await q(`UPDATE capture_evidence SET created_at = ${created}, expires_at = ${EXPIRED_NOW} WHERE id = $1`, [f.evidenceId]);
      await charged.endDueRuns(50);
    };
    expect([await refundOf(0, swept("now() - interval '1 day'")), await refundOf(2, swept("now() - interval '1 day'")), await refundOf(2, swept("now() - interval '30 days'"))]).toEqual([true, false, true]);
  });

  it('a FAST ANSWER round that is the run\'s first revision is free, even with no credits left (owner 2026-12-14: later ones cost 5)', async () => {
    const f = await fixture();
    allowance.set(f.vendorId, 10);
    const id = ((await enrolCharged(f)) as { id: string }).id;
    const v1 = await firstVersion(id, { questions: [{ source: 'CHECK', code: 'LEG_COUNT', kind: 'COUNT' }] });
    const [legs] = await rounds.questionsOfRunUnscoped(id, 'OPEN');
    const queued = await chargedRounds.queueRound({
      vendorId: f.vendorId, runId: id, createdById: f.userId, caps, round: { origin: 'ANSWER', baseVersionId: v1, answers: [{ questionId: legs!.id, answer: { count: 3 } }] },
    });
    expect(queued.kind).toBe('QUEUED');
    expect((await charges(f.vendorId)).map((row) => row.kind)).toEqual(['photo_model_fast']);
  });

  it('a run that expires mid-round has that round refunded; an idle run that expires or is cancelled gives nothing back', async () => {
    const f = await fixture();
    allowance.set(f.vendorId, 100);
    const id = ((await enrolCharged(f)) as { id: string }).id;
    await q(`UPDATE capture_evidence SET expires_at = ${EXPIRED_NOW} WHERE id = $1`, [f.evidenceId]);
    expect(await charged.endDueRuns(50)).toEqual([{ id }]);
    expect((await charges(f.vendorId)).map((row) => [row.kind, row.refunded])).toEqual([['photo_model_fast', true]]);

    const g = await fixture();
    allowance.set(g.vendorId, 100);
    const idle = ((await enrolCharged(g)) as { id: string }).id;
    await firstVersion(idle);
    expect(await charged.cancelForVendor(g.vendorId, idle)).toBe(true);
    expect((await charges(g.vendorId)).map((row) => [row.credits, row.refunded])).toEqual([[10, false]]);
  });
});
