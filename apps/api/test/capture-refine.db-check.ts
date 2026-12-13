/**
 * OC-11 slice 2a (the AI refinement layer) against a real PostgreSQL: the migration's CHECKs, the API's store
 * (`CaptureRefineStore`: claim under a lease, INSPECT stored with the verdict it decides, APPLY and FINALISE handed to the
 * worker, a child that left, lost worker jobs, the vendor's daily count, the admin's read), the worker's statements
 * (`apps/worker/src/refine-store.ts`: PREPARE under the child's repair lease, a job's guard by nonce, FINALISE with the child,
 * the sweep; `db.ts`: the repair sweep and claim leaving a child with a run alone), the judge's wait for an active run
 * (`CaptureJudgeStore.lineage`) and the score gate's waiting queue (`ReviewGateStore.waitingAssetIds`). Real SQL; no model
 * call, no storage, no Blender: candidates are hashes, nothing is read or written outside the database.
 *
 * Runs only against a disposable local database named in CAPTURE_REFINE_DB_CHECK_DATABASE (and equal to DATABASE_URL's),
 * migrated to head (20261213110900_capture_refine_worker_lease), never one of the shared development databases. The review
 * fixes add: the second migration's CHECKs and the catalog probe, a FINALISE ending ADMIN_DECIDED after an admin decision,
 * the lost-job rule from the job's start (lease) and the never-started bound, a failed enqueue retried without a try, four
 * FINALISE tries, the first call counted, the waits decided by the database in an Istanbul session, and the rollback's step 1:
 *   CAPTURE_REFINE_DB_CHECK_DATABASE=oc11_tmp_xxxx DATABASE_URL=postgresql://…@localhost:5432/oc11_tmp_xxxx \
 *     pnpm --filter @keyif/api test:capture-refine-db:reviewed
 * The worker's modules read their own environment at import (S3 settings are required there, never used here): the file sets
 * stand-in values before importing them. It creates its own users, plan, vendor, products, assets and runs and deletes them.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppConfigService } from '../src/config/app-config.service';
import { CaptureJudgeStore } from '../src/capture-ai/judge-store';
import { CaptureRefineStore, type ClaimedRefineRun } from '../src/capture-ai/refine-store';
import { ReviewGateStore } from '../src/capture-ai/review-gate-store';
import { PrismaService } from '../src/prisma/prisma.service';

const SHARED = ['keyif', 'keyif_mobile', 'keyif_mobile_e2e', 'keyif_editor', 'keyif_catalog', 'keyif_catalog_e2e', 'postgres', 'oc_test_1115'];
const run = randomUUID().slice(0, 8);
const application = `oc11-refine-db-check-${run}`;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
let observer: pg.Client;
let prisma: PrismaService;
let store: CaptureRefineStore;
let judges: CaptureJudgeStore;
let holds: ReviewGateStore;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let worker: { store: any; db: any };
const ids = { user: randomUUID(), plan: randomUUID(), vendor: randomUUID(), products: [] as string[] };
let categoryId: string;

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
/** The refine tables hold UTC wall time (TIMESTAMP(3) without a zone): every write here uses it, whatever the session's zone. */
const UTC_NOW = `(now() AT TIME ZONE 'UTC')`;
const q = async (text: string, values: unknown[] = []): Promise<Row[]> => (await observer.query(text, values)).rows;

/** A root scan in review with frames, and its refine child CONVERTING under a live repair lease (`token`). */
async function lineage(): Promise<{ productId: string; root: string; child: string; token: string }> {
  const productId = randomUUID();
  ids.products.push(productId);
  await q(`INSERT INTO products(id, vendor_id, category_id, name, slug, price, width, depth, height, kind, status, updated_at)
    VALUES ($1, $2, $3, 'Refine fixture', $4, 1, 0.5, 0.55, 0.85, 'OBJECT', 'DRAFT', now())`, [productId, ids.vendor, categoryId, `oc11-refine-${productId}`]);
  const root = randomUUID();
  await q(`INSERT INTO assets_3d(id, product_id, tier, source_format, status, version, glb_object_key, repair_metadata, created_at, updated_at)
    VALUES ($1, $2, 'TIER3_VENDOR_SCAN', 'USDZ', 'ADMIN_REVIEW', 1, $3, '{"before": {}}'::jsonb, now(), now())`, [root, productId, `assets/${root}.glb`]);
  await q(`INSERT INTO capture_evidence(id, vendor_id, product_id, asset_id, uploaded_by_id, frame_count, consent_version, created_at, expires_at)
    VALUES ($1, $2, $3, $4, $5, 2, 1, now(), now() + interval '30 days')`, [randomUUID(), ids.vendor, productId, root, ids.user]);
  const child = randomUUID();
  const token = randomUUID();
  await q(`INSERT INTO assets_3d(id, product_id, tier, source_format, status, version, repair_source_asset_id, repair_input_hash, repair_algorithm_version,
      repair_strategy, repair_metadata, updated_at)
    VALUES ($1, $2, 'TIER3_VENDOR_SCAN', 'GLB', 'CONVERTING', 2, $3, $4, 'refine-v1', 'none',
      jsonb_build_object('state', 'PROCESSING', 'token', $5::text, 'leaseExpiresAt', (now() + interval '5 minutes')::text, 'attempt', 1,
        'declared', '{"width":0.5,"depth":0.55,"height":0.85}'::jsonb), now())`, [child, productId, root, sha(`root-${root}`), token]);
  return { productId, root, child, token };
}
async function started(): Promise<{ productId: string; root: string; child: string; runId: string }> {
  const l = await lineage();
  const out = await worker.store.startRefineRun({ childId: l.child, token: l.token, rootId: l.root, rootSha256: sha(`root-${l.root}`), baseSha256: sha(`c0-${l.root}`),
    deadlineMinutes: 20, prepare: { result: { operations: [], closedSide: null }, renders: { schemaVersion: 1, entries: [] } } });
  expect(out).not.toBeNull();
  return { ...l, runId: out.runId };
}
const claimRun = async (runId: string): Promise<ClaimedRefineRun> => {
  // Other runs of earlier cases may be due too: take this one only (the others are pushed out of the way for the claim).
  await q(`UPDATE capture_refine_runs SET next_attempt_at = ${UTC_NOW} + interval '1 hour' WHERE id <> $1 AND status = 'API'`, [runId]);
  const claimed = await store.claim();
  expect(claimed?.id).toBe(runId);
  return claimed!;
};

beforeAll(async () => {
  const name = process.env.CAPTURE_REFINE_DB_CHECK_DATABASE ?? '';
  const url = new URL(process.env.DATABASE_URL ?? 'invalid:');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('STOP: a local PostgreSQL is required');
  if (!name || url.pathname !== `/${name}` || SHARED.includes(name) || !/^[a-z0-9_]+$/.test(name)) throw new Error('STOP: DATABASE_URL must name the disposable database given in CAPTURE_REFINE_DB_CHECK_DATABASE');
  Object.assign(process.env, { PGAPPNAME: application, PGOPTIONS: '-c lock_timeout=5000' });
  observer = new pg.Client({ connectionString: url.href, application_name: `${application}-observer` });
  await observer.connect();
  expect((await q('SELECT current_database() AS db'))[0]!.db).toBe(name);
  expect((await q(`SELECT to_regclass('public.capture_refine_runs') IS NOT NULL AS ok`))[0]!.ok).toBe(true);
  // The worker's modules: stand-in S3 settings (never used), the same database.
  Object.assign(process.env, { S3_ENDPOINT: 'http://127.0.0.1:9', S3_BUCKET: 'unused', S3_ACCESS_KEY_ID: 'unused', S3_SECRET_ACCESS_KEY: 'unused',
    ASSET_PUBLIC_URL: 'http://127.0.0.1:9/unused', BLENDER_MODE: 'off' });
  // Resolved from this file (a bare relative string resolves against the root under vitest); as promotion-locks does.
  const workerStore = resolve(__dirname, '../../worker/src/refine-store.ts');
  const workerDb = resolve(__dirname, '../../worker/src/db.ts');
  worker = { store: await import(workerStore), db: await import(workerDb) };

  categoryId = (await q(`SELECT c.id FROM categories c WHERE NOT EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = c.id)
    AND EXISTS (SELECT 1 FROM category_placement_rules r WHERE r.category_id = c.id) ORDER BY c.slug LIMIT 1`))[0]!.id;
  await q(`INSERT INTO users(id, email, password_hash, role, name, updated_at) VALUES ($1, $2, 'x', 'VENDOR_USER', 'Refine', now())`, [ids.user, `oc11-refine-${run}@test.local`]);
  await q(`INSERT INTO plan_definitions(id, audience, code, name) VALUES ($1, 'VENDOR', $2, 'Refine')`, [ids.plan, `oc11_refine_${run}`]);
  await q(`INSERT INTO vendor_profiles(id, user_id, company_name, slug, tax_id, plan_id, status, updated_at) VALUES ($1, $2, 'Refine', $3, '1', $4, 'APPROVED', now())`,
    [ids.vendor, ids.user, `oc11-refine-${run}`, ids.plan]);
  const config = { get: () => url.href, isProduction: true, isTest: true } as unknown as AppConfigService;
  prisma = new PrismaService(config);
  await prisma.$connect();
  store = new CaptureRefineStore(prisma);
  judges = new CaptureJudgeStore(prisma);
  holds = new ReviewGateStore(prisma);
});

afterAll(async () => {
  await prisma?.$disconnect().catch(() => undefined);
  await worker?.db.pool.end().catch(() => undefined);
  if (!observer) return;
  await q('BEGIN');
  await q('DELETE FROM capture_evidence WHERE vendor_id = $1 OR product_id = ANY($2::text[])', [ids.vendor, ids.products]);
  // Runs and steps go with their assets (ON DELETE CASCADE); children before roots.
  await q('DELETE FROM assets_3d WHERE product_id = ANY($1::text[]) AND repair_source_asset_id IS NOT NULL', [ids.products]);
  await q('DELETE FROM products WHERE id = ANY($1::text[])', [ids.products]);
  await q('DELETE FROM vendor_profiles WHERE id = $1', [ids.vendor]);
  await q('DELETE FROM plan_definitions WHERE id = $1', [ids.plan]);
  await q('DELETE FROM users WHERE id = $1', [ids.user]);
  await q('COMMIT');
  const left = (await q('SELECT count(*)::int AS n FROM capture_refine_runs r JOIN assets_3d a ON a.id = r.root_asset_id WHERE a.product_id = ANY($1::text[])', [ids.products]))[0]!.n;
  await observer.end();
  expect(left).toBe(0);
});

describe('the migration', () => {
  it('the CHECKs refuse a status, an end reason, a worker wait without its job, FINALISE without its end, a bad sha and a free operation id', async () => {
    const l = await lineage();
    const insert = (columns: Record<string, unknown>) => {
      const row = { id: randomUUID(), root_asset_id: l.root, child_asset_id: l.child, status: 'API', root_sha256: sha('r'), base_sha256: sha('b'), accepted_sha256: sha('b'),
        deadline_at: new Date(Date.now() + 600_000), ...columns };
      const keys = Object.keys(row);
      return q(`INSERT INTO capture_refine_runs(${keys.join(', ')}) VALUES (${keys.map((_k, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
    };
    await expect(insert({ status: 'RUNNING' })).rejects.toThrow(/capture_refine_runs_status_check/);
    await expect(insert({ end_reason: 'BORED' })).rejects.toThrow(/capture_refine_runs_end_reason_check/);
    await expect(insert({ status: 'WORKER' })).rejects.toThrow(/capture_refine_runs_worker_check/);
    await expect(insert({ status: 'WORKER', worker_kind: 'FINALISE', worker_nonce: randomUUID() })).rejects.toThrow(/capture_refine_runs_end_check/);
    await expect(insert({ status: 'DONE', finished_at: new Date() })).rejects.toThrow(/capture_refine_runs_end_check/);
    await expect(insert({ base_sha256: 'x' })).rejects.toThrow(/capture_refine_runs_sha_check/);
    await expect(insert({ call_failures: 3 })).rejects.toThrow(/capture_refine_runs_counts_check/);
    const runId = randomUUID();
    await insert({ id: runId });
    // One run per child.
    await expect(insert({})).rejects.toThrow(/capture_refine_runs_child_asset_id_key/);
    const step = (columns: Record<string, unknown>) => {
      const row = { id: randomUUID(), run_id: runId, n: 1, kind: 'INSPECT', ...columns };
      const keys = Object.keys(row);
      return q(`INSERT INTO capture_refine_steps(${keys.join(', ')}) VALUES (${keys.map((_k, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
    };
    await expect(step({ operation_id: 'judge-x' })).rejects.toThrow(/capture_refine_steps_operation_id_check/);
    await expect(step({ kind: 'APPLY', operation_id: 'refine-x' })).rejects.toThrow(/capture_refine_steps_operation_id_check/);
    await expect(step({ kind: 'FINALISE' })).rejects.toThrow(/capture_refine_steps_kind_check/);
    const id = randomUUID();
    await step({ id, operation_id: `refine-${id}` });
    await expect(step({ kind: 'APPLY', n: 1 })).rejects.toThrow(/capture_refine_steps_run_id_n_key/);
  });
});

describe('PREPARE (worker) and the repair sweep', () => {
  it('starts the run only under the child\'s live lease, once; the child leaves the repair sweep and claim', async () => {
    const l = await lineage();
    const args = { childId: l.child, rootId: l.root, rootSha256: sha('r'), baseSha256: sha('c0'), deadlineMinutes: 20, prepare: { result: {}, renders: {} } };
    expect(await worker.store.startRefineRun({ ...args, token: 'not-the-token' })).toBeNull();
    const out = await worker.store.startRefineRun({ ...args, token: l.token });
    expect(out).toMatchObject({ runId: expect.any(String) });
    expect(await worker.store.startRefineRun({ ...args, token: l.token })).toBeNull();
    const [childRow] = await q('SELECT status, repair_metadata FROM assets_3d WHERE id = $1', [l.child]);
    expect(childRow!.status).toBe('CONVERTING');
    expect(childRow!.repair_metadata).toMatchObject({ state: 'REFINING', refine: { state: 'RUNNING', runId: out.runId } });
    expect(childRow!.repair_metadata.token).toBeUndefined();
    expect(childRow!.repair_metadata.leaseExpiresAt).toBeUndefined();
    expect((await q('SELECT n, kind, verdict FROM capture_refine_steps WHERE run_id = $1', [out.runId]))).toEqual([{ n: 0, kind: 'PREPARE', verdict: 'ACCEPTED' }]);
    // Even when its status says FAILED, a child with a run is neither re-enqueued nor claimed again.
    await q(`UPDATE assets_3d SET status = 'FAILED' WHERE id = $1`, [l.child]);
    expect((await worker.db.pendingRepairJobs(100)).map((job: { assetId: string }) => job.assetId)).not.toContain(l.child);
    expect(await worker.db.claimRepair(l.child, 'refine-v1')).toBeNull();
    await q(`UPDATE assets_3d SET status = 'CONVERTING' WHERE id = $1`, [l.child]);
  });
});

describe('the API\'s turn and the worker\'s', () => {
  it('claim, INSPECT, APPLY by nonce, a late job changing nothing, the verdict with the next INSPECT, FINALISE with the child', async () => {
    const r = await started();
    const claimed = await claimRun(r.runId);
    expect(claimed).toMatchObject({ rootAssetId: r.root, childAssetId: r.child, step: 0, deadlinePassed: false, mode: null });
    expect(await store.claim()).toBeNull();
    expect(await store.setMode(claimed, 'ENFORCED')).toBe(true);
    const facts = await store.facts(claimed);
    expect(facts).toMatchObject({ childStatus: 'CONVERTING', rootStatus: 'ADMIN_REVIEW', vendorId: ids.vendor, vendorStatus: 'APPROVED', lineageApproved: false });
    const inspectId = randomUUID();
    const answer = { score: 60, productKind: 'OTHER', findings: [], previous: [] };
    expect(await store.recordInspect(claimed, { id: inspectId, n: 1, inSha256: claimed.baseSha256, answer: answer as never, model: 'claude-opus-5-5', costMicroUsd: 120_000n, spentMicroUsd: 120_000n, evidenceId: 'e', versions: { prompt: 'refine-inspect-v1', schema: 'refine-inspect-v1', plan: 'plan-v1' } }, null)).toBe(true);
    expect((await q(`SELECT result FROM capture_refine_steps WHERE id = $1`, [inspectId]))[0]!.result).toEqual({ evidenceId: 'e', prompt: 'refine-inspect-v1', schema: 'refine-inspect-v1', plan: 'plan-v1' });
    const plan = { version: 'plan-v1', tier: 'T1', ops: [{ id: 'o1', op: 'close_hole', findingId: 'f1', code: 'HOLE', part: 'BACK', action: 'CLOSE_OPENING', frames: [1], regions: [] }] };
    const nonce = randomUUID();
    expect(await store.startApply({ ...claimed, step: 1 }, 2, plan as never, nonce)).toBe(true);
    expect(await worker.store.refineWork(r.runId, randomUUID(), 'APPLY')).toBeNull();
    const work = await worker.store.refineWork(r.runId, nonce, 'APPLY');
    expect(work.steps.map((s: { kind: string }) => s.kind)).toEqual(['PREPARE', 'INSPECT', 'APPLY']);
    expect(await worker.store.recordApplyResult(r.runId, randomUUID(), 2, { outSha256: sha('c1'), result: {}, renders: {}, rejectCode: null })).toBe(false);
    expect(await worker.store.recordApplyResult(r.runId, nonce, 2, { outSha256: sha('c1'), result: { operations: [{ id: 'o1', status: 'APPLIED' }] }, renders: {}, rejectCode: null })).toBe(true);
    expect(await worker.store.recordApplyResult(r.runId, nonce, 2, { outSha256: sha('c2'), result: {}, renders: {}, rejectCode: null })).toBe(false);
    const again = await claimRun(r.runId);
    expect(again.spentMicroUsd).toBe(120_000n);
    const secondId = randomUUID();
    expect(await store.recordInspect(again, { id: secondId, n: 3, inSha256: sha('c1'), answer: answer as never, model: 'claude-opus-5-5', costMicroUsd: null, spentMicroUsd: 220_000n, evidenceId: 'e', versions: { prompt: 'refine-inspect-v1', schema: 'refine-inspect-v1', plan: 'plan-v1' } },
      { n: 2, accepted: true, code: null, outSha256: sha('c1') })).toBe(true);
    const [row] = await q('SELECT accepted_sha256, steps_applied, apply_steps, spent_micro_usd, step FROM capture_refine_runs WHERE id = $1', [r.runId]);
    expect(row).toMatchObject({ accepted_sha256: sha('c1'), steps_applied: 1, apply_steps: 1, spent_micro_usd: '220000', step: 3 });
    expect((await q(`SELECT verdict FROM capture_refine_steps WHERE run_id = $1 AND n = 2`, [r.runId]))[0]!.verdict).toBe('ACCEPTED');
    // A cost the ledger could not give is stored as unknown, never 0; the run's spend is what the runner set (its cap then).
    expect((await q(`SELECT cost_micro_usd FROM capture_refine_steps WHERE id = $1`, [secondId]))[0]!.cost_micro_usd).toBeNull();
    // A lost lease writes nothing.
    expect(await store.startFinalise({ ...again, leaseToken: 'other' }, 'NOTHING_TO_FIX', sha('c1'), randomUUID())).toBe(false);
    const finalNonce = randomUUID();
    expect(await store.startFinalise({ ...again, spentMicroUsd: 220_000n }, 'NOTHING_TO_FIX', sha('c1'), finalNonce)).toBe(true);
    expect(await worker.store.finishRefine(r.runId, randomUUID(), { status: 'ADMIN_REVIEW' }, {}, 'NOTHING_TO_FIX')).toBeNull();
    expect(await worker.store.finishRefine(r.runId, finalNonce, { status: 'ADMIN_REVIEW', rejectionReason: null, triangleCount: 10, fileSize: 100,
      bounds: { width: 0.5, depth: 0.55, height: 0.85 } }, { state: 'COMPLETED', refine: { state: 'REFINED' } }, 'NOTHING_TO_FIX')).toBe('FINISHED');
    const [child] = await q('SELECT status, triangle_count, repair_metadata FROM assets_3d WHERE id = $1', [r.child]);
    expect(child).toMatchObject({ status: 'ADMIN_REVIEW', triangle_count: 10 });
    expect(child!.repair_metadata).toMatchObject({ state: 'COMPLETED', refine: { state: 'REFINED' }, enqueuePending: false });
    expect((await q('SELECT status, end_reason, finished_at IS NOT NULL AS done FROM capture_refine_runs WHERE id = $1', [r.runId]))[0])
      .toEqual({ status: 'DONE', end_reason: 'NOTHING_TO_FIX', done: true });
    const admin = await store.forAsset(r.root);
    expect(admin).toMatchObject({ run: { id: r.runId }, child: { id: r.child, repairSourceAssetId: r.root } });
    expect(admin!.steps.map((s) => [s.n, s.kind, s.verdict])).toEqual([[0, 'PREPARE', 'ACCEPTED'], [1, 'INSPECT', 'NONE'], [2, 'APPLY', 'ACCEPTED'], [3, 'INSPECT', 'NONE']]);
  });

  it('a decided child is never overwritten by FINALISE; a child that left ends the run without a job', async () => {
    const r = await started();
    const claimed = await claimRun(r.runId);
    const nonce = randomUUID();
    expect(await store.startFinalise(claimed, 'AI_OFF', sha(`root-${r.root}`), nonce)).toBe(true);
    await q(`UPDATE assets_3d SET status = 'FAILED' WHERE id = $1`, [r.child]);
    expect(await worker.store.finishRefine(r.runId, nonce, { status: 'REJECTED', rejectionReason: 'x' }, { state: 'REJECTED' }, 'AI_OFF')).toBe('FINISHED');
    expect((await q('SELECT status FROM assets_3d WHERE id = $1', [r.child]))[0]!.status).toBe('FAILED');

    const s = await started();
    const other = await claimRun(s.runId);
    expect(await store.endWithoutChild(other, 'NOT_REVIEWABLE')).toBe(true);
    expect((await q('SELECT status, end_reason FROM capture_refine_runs WHERE id = $1', [s.runId]))[0]).toEqual({ status: 'DONE', end_reason: 'NOT_REVIEWABLE' });
  });

  it.each([
    ['the root rejected by an admin', async (l: { root: string; productId: string }) => {
      await q(`UPDATE assets_3d SET status = 'REJECTED', rejection_reason = 'Not the product.', reviewed_by_id = $2, reviewed_at = now() WHERE id = $1`, [l.root, ids.user]);
    }],
    ['a version of the lineage approved', async (l: { root: string; productId: string }) => {
      await q(`INSERT INTO assets_3d(id, product_id, tier, source_format, status, version, repair_source_asset_id, repair_algorithm_version, updated_at)
        VALUES ($1, $2, 'TIER3_VENDOR_SCAN', 'GLB', 'VALIDATED', 3, $3, 'heuristic-v2', now())`, [randomUUID(), l.productId, l.root]);
    }],
  ])('a FINALISE queued before an admin decision (%s) ends ADMIN_DECIDED; the child never reaches review', async (_name, decide) => {
    const r = await started();
    const claimed = await claimRun(r.runId);
    const nonce = randomUUID();
    expect(await store.startFinalise({ ...claimed, mode: 'ENFORCED' }, 'NOTHING_TO_FIX', sha(`c1-${r.root}`), nonce)).toBe(true);
    await decide(r);
    expect(await worker.store.finishRefine(r.runId, nonce, { status: 'ADMIN_REVIEW', rejectionReason: null, triangleCount: 10, fileSize: 100 },
      { state: 'COMPLETED', refine: { state: 'REFINED', runId: r.runId, mode: 'ENFORCED', stepsApplied: 1, ops: [{ op: 'close_hole' }] } }, 'NOTHING_TO_FIX')).toBe('ADMIN_DECIDED');
    const [child] = await q('SELECT status, is_current, rejection_reason, triangle_count, repair_metadata FROM assets_3d WHERE id = $1', [r.child]);
    expect(child).toMatchObject({ status: 'REJECTED', is_current: false, triangle_count: null });
    expect(JSON.parse(child!.rejection_reason).issues).toEqual([{ code: 'REFINE_ADMIN_DECIDED', params: {} }]);
    expect(child!.repair_metadata).toMatchObject({ state: 'REJECTED', rejectionCode: 'REFINE_ADMIN_DECIDED', enqueuePending: false,
      refine: { state: 'RAW', reason: 'ADMIN_DECIDED', runId: r.runId, stepsApplied: 0, ops: [] } });
    expect((await q('SELECT status, end_reason, worker_nonce FROM capture_refine_runs WHERE id = $1', [r.runId]))[0])
      .toEqual({ status: 'DONE', end_reason: 'ADMIN_DECIDED', worker_nonce: null });
  });

  it('release delays the next claim; renew needs a live lease; an unapplied step is rejected', async () => {
    const r = await started();
    const claimed = await claimRun(r.runId);
    expect(await store.release(claimed, 60_000, { callFailures: 1, spentMicroUsd: 5n })).toBe(true);
    expect(await store.claim()).toBeNull();
    expect(await store.renew(claimed)).toBe(false);
    await q(`UPDATE capture_refine_runs SET next_attempt_at = NULL WHERE id = $1`, [r.runId]);
    const again = await claimRun(r.runId);
    expect(again).toMatchObject({ callFailures: 1, spentMicroUsd: 5n });
    expect(await store.renew(again)).toBe(true);
    const nonce = randomUUID();
    expect(await store.startApply(again, 1, { version: 'plan-v1', tier: 'T1', ops: [] } as never, nonce)).toBe(true);
    expect(await worker.store.recordApplyResult(r.runId, nonce, 1, { outSha256: null, result: {}, renders: null, rejectCode: 'NOTHING_APPLIED' })).toBe(true);
    const third = await claimRun(r.runId);
    expect(third.workerFailureCode).toBe('NOTHING_APPLIED');
    expect(await store.rejectUnapplied(third, 1, 'NOTHING_APPLIED')).toBe(true);
    expect((await q(`SELECT verdict, reject_code FROM capture_refine_steps WHERE run_id = $1 AND n = 1`, [r.runId]))[0]).toEqual({ verdict: 'REJECTED', reject_code: 'NOTHING_APPLIED' });
  });
});

const runRow = async (runId: string): Promise<Row> => (await q(`SELECT status, worker_kind, worker_nonce, worker_tries, end_reason, worker_failure_code,
    worker_enqueued_at IS NOT NULL AS enqueued, worker_started_at IS NOT NULL AS started, worker_lease_until IS NOT NULL AS leased, final_sha256 = base_sha256 AS c0
  FROM capture_refine_runs WHERE id = $1`, [runId]))[0]!;
const ago = (runId: string, column: 'worker_enqueued_at' | 'updated_at', minutes: number) =>
  q(`UPDATE capture_refine_runs SET ${column} = ${UTC_NOW} - ($2::int * interval '1 minute') WHERE id = $1`, [runId, minutes]);

describe('migration 20261213110900 (worker lease, first call, FINALISE tries)', () => {
  it('a started job has a lease and is a worker wait; a FINALISE may have four tries, not five', async () => {
    const r = await started();
    const claimed = await claimRun(r.runId);
    await expect(q(`UPDATE capture_refine_runs SET worker_started_at = now() WHERE id = $1`, [r.runId])).rejects.toThrow(/capture_refine_runs_worker_lease_check/);
    await expect(q(`UPDATE capture_refine_runs SET worker_started_at = now(), worker_lease_until = now() WHERE id = $1`, [r.runId]))
      .rejects.toThrow(/capture_refine_runs_worker_lease_check/);
    const nonce = randomUUID();
    expect(await store.startFinalise(claimed, 'AI_OFF', sha(`root-${r.root}`), nonce)).toBe(true);
    await q(`UPDATE capture_refine_runs SET worker_tries = 4 WHERE id = $1`, [r.runId]);
    await expect(q(`UPDATE capture_refine_runs SET worker_tries = 5 WHERE id = $1`, [r.runId])).rejects.toThrow(/capture_refine_runs_counts_check/);
  });

  it('both builds see the tables through the catalog probe', async () => {
    const { refineTablesPresent } = await import('../src/capture-ai/refine-tables');
    expect(await refineTablesPresent(prisma)).toBe(true);
    expect(await worker.db.refineTablesPresent()).toBe(true);
  });
});

describe('lost jobs, the sweep, the daily count', () => {
  it('the lost-job clock runs from the job\'s start (its lease), never from its queue time; a lost APPLY is enqueued once more, then WORKER_LOST', async () => {
    const r = await started();
    const claimed = await claimRun(r.runId);
    const nonce = randomUUID();
    expect(await store.startApply(claimed, 1, { version: 'plan-v1', tier: 'T1', ops: [] } as never, nonce)).toBe(true);
    // Handed to the worker but not yet in the queue: no enqueue time until the enqueue succeeded.
    expect(await runRow(r.runId)).toMatchObject({ status: 'WORKER', enqueued: false, started: false });
    await store.markEnqueued(r.runId, nonce);
    expect(await runRow(r.runId)).toMatchObject({ enqueued: true });
    // Queued for three hours (a busy queue, a gate behind asset jobs): not lost.
    await ago(r.runId, 'worker_enqueued_at', 180);
    expect((await store.lostWorkerJobs(100)).map((j) => j.runId)).not.toContain(r.runId);
    // The worker starts it with a lease of its own task timeout (here 60 minutes) plus the margin: still not lost.
    expect(await worker.store.startRefineJob(r.runId, randomUUID(), 3_900_000)).toBe(false);
    expect(await worker.store.startRefineJob(r.runId, nonce, 3_900_000)).toBe(true);
    expect((await store.lostWorkerJobs(100)).map((j) => j.runId)).not.toContain(r.runId);
    expect((await worker.store.staleRefineRuns(100)).map((j: { runId: string }) => j.runId)).not.toContain(r.runId);
    // The lease ran out: lost, enqueued once more with a new nonce (its start and enqueue time cleared).
    await q(`UPDATE capture_refine_runs SET worker_lease_until = ${UTC_NOW} - interval '1 second' WHERE id = $1`, [r.runId]);
    const jobs = await store.lostWorkerJobs(100);
    const again = jobs.find((j) => j.runId === r.runId)!;
    expect(again).toMatchObject({ type: 'refine-apply', nonce: expect.not.stringMatching(nonce) });
    expect(await runRow(r.runId)).toMatchObject({ worker_tries: 2, enqueued: false, started: false, leased: false });
    await store.markEnqueued(r.runId, again.nonce);
    // A job that throws ends its lease at once.
    expect(await worker.store.startRefineJob(r.runId, again.nonce, 3_900_000)).toBe(true);
    await worker.store.expireRefineJob(r.runId, again.nonce);
    await store.lostWorkerJobs(100);
    expect(await runRow(r.runId)).toMatchObject({ status: 'API', worker_failure_code: 'WORKER_LOST', worker_nonce: null, started: false, leased: false });
  });

  it('a job that never started counts as lost only after the long bound (240 minutes)', async () => {
    const r = await started();
    const claimed = await claimRun(r.runId);
    const nonce = randomUUID();
    expect(await store.startApply(claimed, 1, { version: 'plan-v1', tier: 'T1', ops: [] } as never, nonce)).toBe(true);
    await store.markEnqueued(r.runId, nonce);
    await ago(r.runId, 'worker_enqueued_at', 239);
    expect((await store.lostWorkerJobs(100)).map((j) => j.runId)).not.toContain(r.runId);
    await ago(r.runId, 'worker_enqueued_at', 241);
    expect((await store.lostWorkerJobs(100)).map((j) => j.runId)).toContain(r.runId);
    expect(await runRow(r.runId)).toMatchObject({ worker_tries: 2 });
  });

  it('a failed enqueue is enqueued again with its nonce and costs no try (the API and the worker\'s sweep)', async () => {
    const r = await started();
    const claimed = await claimRun(r.runId);
    const nonce = randomUUID();
    expect(await store.startApply(claimed, 1, { version: 'plan-v1', tier: 'T1', ops: [] } as never, nonce)).toBe(true);
    // Within the grace the enqueue may still be in flight: nothing.
    expect((await store.lostWorkerJobs(100)).map((j) => j.runId)).not.toContain(r.runId);
    await ago(r.runId, 'updated_at', 3);
    expect(await store.lostWorkerJobs(100)).toContainEqual({ type: 'refine-apply', runId: r.runId, nonce });
    await ago(r.runId, 'updated_at', 3);
    expect(await worker.store.staleRefineRuns(100)).toContainEqual({ type: 'refine-apply', runId: r.runId, nonce });
    expect(await runRow(r.runId)).toMatchObject({ worker_tries: 1, worker_nonce: nonce, enqueued: false });
    await worker.store.markRefineEnqueued(r.runId, nonce);
    expect(await runRow(r.runId)).toMatchObject({ enqueued: true });
  });

  it('the API down past the deadline: the sweep finalises with c0; a lost FINALISE is retried up to four tries, then the child FAILED', async () => {
    const r = await started();
    await q(`UPDATE capture_refine_runs SET deadline_at = ${UTC_NOW} - interval '11 minutes' WHERE id = $1`, [r.runId]);
    const swept = await worker.store.staleRefineRuns(100);
    const first = swept.find((j: { runId: string }) => j.runId === r.runId);
    expect(first).toMatchObject({ type: 'refine-finalise' });
    expect(await runRow(r.runId)).toMatchObject({ status: 'WORKER', worker_kind: 'FINALISE', end_reason: 'API_TIMEOUT', c0: true, worker_tries: 1, enqueued: false });
    let nonce = first.nonce as string;
    for (let tries = 1; tries <= 4; tries++) {
      await worker.store.markRefineEnqueued(r.runId, nonce);
      expect(await worker.store.startRefineJob(r.runId, nonce, 60_000)).toBe(true);
      // Still within its lease: never replaced.
      expect((await worker.store.staleRefineRuns(100)).map((j: { runId: string }) => j.runId)).not.toContain(r.runId);
      await worker.store.expireRefineJob(r.runId, nonce);
      const next = (await worker.store.staleRefineRuns(100)).find((j: { runId: string }) => j.runId === r.runId);
      if (tries < 4) {
        expect(next).toMatchObject({ type: 'refine-finalise' });
        expect(await runRow(r.runId)).toMatchObject({ status: 'WORKER', worker_tries: tries + 1, started: false });
        nonce = next.nonce;
      } else expect(next).toBeUndefined();
    }
    expect(await runRow(r.runId)).toMatchObject({ status: 'DONE', end_reason: 'WORKER_FAILED', started: false, leased: false });
    const [child] = await q('SELECT status, rejection_reason, repair_metadata FROM assets_3d WHERE id = $1', [r.child]);
    expect(child!.status).toBe('FAILED');
    expect(JSON.parse(child!.rejection_reason).issues).toEqual([{ code: 'PROCESSING_FAILED', params: {} }]);
    expect(child!.repair_metadata).toMatchObject({ state: 'FAILED', refine: { state: 'RAW', reason: 'WORKER_FAILED' } });
  });

  it('counts the vendor\'s other runs that tried a call today: a stored INSPECT, or a first call that failed', async () => {
    const a = await started();
    const b = await started();
    const c = await started();
    const before = await store.vendorRunsToday(ids.vendor, b.runId);
    const id = randomUUID();
    await q(`INSERT INTO capture_refine_steps(id, run_id, n, kind, operation_id) VALUES ($1, $2, 1, 'INSPECT', $3)`, [id, a.runId, `refine-${id}`]);
    expect(await store.vendorRunsToday(ids.vendor, b.runId)).toBe(before + 1);
    expect(await store.vendorRunsToday(ids.vendor, a.runId)).toBe(before);
    // c's first call is about to be made (renew marks it), and fails: no INSPECT row, still counted; c itself knows it called.
    const claimed = await claimRun(c.runId);
    expect(claimed.calledBefore).toBe(false);
    expect(await store.renew(claimed)).toBe(true);
    expect(await store.vendorRunsToday(ids.vendor, b.runId)).toBe(before + 2);
    expect(await store.release(claimed, 1000, { callFailures: 1 })).toBe(true);
    await q(`UPDATE capture_refine_runs SET next_attempt_at = NULL WHERE id = $1`, [c.runId]);
    expect((await claimRun(c.runId)).calledBefore).toBe(true);
  });
});

describe('the judge and the gate wait for an active run (R7.4)', () => {
  it('lineage says "waiting" while the run is not DONE and its deadline + 10 minutes is ahead; the waiting queue holds the root', async () => {
    const r = await started();
    expect((await judges.lineage(r.root))!.refineWaiting).toBe(true);
    expect(await holds.waitingAssetIds(15, 1)).toContain(r.root);
    await q(`UPDATE capture_refine_runs SET deadline_at = ${UTC_NOW} - interval '11 minutes' WHERE id = $1`, [r.runId]);
    expect((await judges.lineage(r.root))!.refineWaiting).toBe(false);
    await q(`UPDATE capture_refine_runs SET deadline_at = ${UTC_NOW} + interval '5 minutes', status = 'DONE', end_reason = 'NOTHING_TO_FIX', finished_at = ${UTC_NOW} WHERE id = $1`, [r.runId]);
    expect((await judges.lineage(r.root))!.refineWaiting).toBe(false);
  });

  it('a session in Europe/Istanbul (UTC+3): the deadline, the judge\'s wait and the evidence wait are decided by the database, with no offset', async () => {
    // Its own client whose sessions run in Istanbul time, against rows written by the worker's and this file's sessions (their
    // own zone): every refine statement writes and compares UTC wall time, so all of them agree. A comparison in Node, or with
    // a bare now() against the zone-less columns, would be three hours off here.
    const url = new URL(process.env.DATABASE_URL!);
    url.searchParams.set('options', '-c TimeZone=Europe/Istanbul -c lock_timeout=5000');
    const istanbul = new PrismaService({ get: () => url.href, isProduction: true, isTest: true } as unknown as AppConfigService);
    await istanbul.$connect();
    try {
      const [setting] = await istanbul.$queryRaw<{ tz: string }[]>`SELECT current_setting('TimeZone') AS tz`;
      expect(setting?.tz).toBe('Europe/Istanbul');
      const iStore = new CaptureRefineStore(istanbul);
      const iJudges = new CaptureJudgeStore(istanbul);
      const r = await started();
      // As the worker wrote it (deadline 20 minutes ahead, created now): waiting, deadline not passed, evidence wait not over.
      expect((await iJudges.lineage(r.root))!.refineWaiting).toBe(true);
      // Every other API run is pushed an hour ahead by this file's session; the Istanbul session must not see them as due.
      await q(`UPDATE capture_refine_runs SET next_attempt_at = ${UTC_NOW} + interval '1 hour' WHERE id <> $1 AND status = 'API'`, [r.runId]);
      const fresh = await iStore.claim(8);
      expect(fresh).toMatchObject({ id: r.runId, deadlinePassed: false, evidenceWaitOver: false });
      expect(await iStore.release(fresh!, 1000)).toBe(true);
      // Written by the Istanbul session: created 9 minutes ago (evidence wait of 8 over), deadline 5 minutes ahead.
      await istanbul.$executeRaw`UPDATE capture_refine_runs SET created_at = (now() AT TIME ZONE 'UTC') - interval '9 minutes',
        deadline_at = (now() AT TIME ZONE 'UTC') + interval '5 minutes', next_attempt_at = NULL WHERE id = ${r.runId}`;
      const claimed = await iStore.claim(8);
      expect(claimed).toMatchObject({ id: r.runId, deadlinePassed: false, evidenceWaitOver: true });
      expect((await iJudges.lineage(r.root))!.refineWaiting).toBe(true);
      expect(await iStore.release(claimed!, 1000)).toBe(true);
      // Written by this file's session: created 7 minutes ago, deadline 11 minutes past (its wait over).
      await q(`UPDATE capture_refine_runs SET created_at = ${UTC_NOW} - interval '7 minutes', deadline_at = ${UTC_NOW} - interval '11 minutes',
        next_attempt_at = NULL WHERE id = $1`, [r.runId]);
      const again = await iStore.claim(8);
      expect(again).toMatchObject({ id: r.runId, deadlinePassed: true, evidenceWaitOver: false });
      expect((await iJudges.lineage(r.root))!.refineWaiting).toBe(false);
      expect(await iStore.release(again!, 1000)).toBe(true);
    } finally {
      await istanbul.$disconnect();
    }
  });
});

describe('the rollback of 20261213110800, step 1 (in a transaction that is rolled back)', () => {
  it('fails every unfinished refine child, with or without a run row, with a JSON code the apps render; nothing else', async () => {
    const withRun = await started();
    const waiting = await lineage();
    await q(`UPDATE assets_3d SET status = 'PENDING' WHERE id = $1`, [waiting.child]);
    const v2 = randomUUID();
    await q(`INSERT INTO assets_3d(id, product_id, tier, source_format, status, version, repair_source_asset_id, repair_algorithm_version, updated_at)
      VALUES ($1, $2, 'TIER3_VENDOR_SCAN', 'GLB', 'CONVERTING', 3, $3, 'heuristic-v2', now())`, [v2, waiting.productId, waiting.root]);
    const file = readFileSync(resolve(__dirname, '../prisma/rollbacks/20261213110800_capture_refine.sql'), 'utf8');
    const from = file.indexOf('UPDATE assets_3d a SET status = \'FAILED\'');
    const step1 = file.slice(from, file.indexOf(';', from) + 1);
    expect(step1).toContain("repair_algorithm_version = 'refine-v1'");
    expect(step1.endsWith("'VALIDATING');")).toBe(true);
    await q('BEGIN');
    try {
      await q(step1);
      const rows = await q(`SELECT id, status, rejection_reason, repair_metadata FROM assets_3d WHERE id = ANY($1::text[])`, [[withRun.child, waiting.child, v2, waiting.root]]);
      const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
      for (const id of [withRun.child, waiting.child]) {
        expect(byId[id]!.status).toBe('FAILED');
        expect(JSON.parse(byId[id]!.rejection_reason).issues).toEqual([{ code: 'PROCESSING_FAILED', params: {} }]);
        expect(byId[id]!.repair_metadata).toMatchObject({ state: 'FAILED', enqueuePending: false, refine: { state: 'RAW', reason: 'WORKER_FAILED' } });
      }
      expect(byId[v2]!.status).toBe('CONVERTING');
      expect(byId[waiting.root]!.status).toBe('ADMIN_REVIEW');
    } finally {
      await q('ROLLBACK');
    }
  });
});
