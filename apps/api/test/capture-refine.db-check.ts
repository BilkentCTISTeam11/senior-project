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
 * migrated to head (20261116160000_capture_refine), never one of the shared development databases:
 *   CAPTURE_REFINE_DB_CHECK_DATABASE=oc11_tmp_xxxx DATABASE_URL=postgresql://…@localhost:5432/oc11_tmp_xxxx \
 *     pnpm --filter @keyif/api test:capture-refine-db:reviewed
 * The worker's modules read their own environment at import (S3 settings are required there, never used here): the file sets
 * stand-in values before importing them. It creates its own users, plan, vendor, products, assets and runs and deletes them.
 */
import { createHash, randomUUID } from 'node:crypto';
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
  await q(`UPDATE capture_refine_runs SET next_attempt_at = now() + interval '1 hour' WHERE id <> $1 AND status = 'API'`, [runId]);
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
    expect(await store.recordInspect(claimed, { id: inspectId, n: 1, inSha256: claimed.baseSha256, answer: answer as never, model: 'claude-opus-5-5', costMicroUsd: 120_000n, evidenceId: 'e', versions: { prompt: 'refine-inspect-v1', schema: 'refine-inspect-v1', plan: 'plan-v1' } }, null)).toBe(true);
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
    expect(await store.recordInspect(again, { id: secondId, n: 3, inSha256: sha('c1'), answer: answer as never, model: 'claude-opus-5-5', costMicroUsd: 100_000n, evidenceId: 'e', versions: { prompt: 'refine-inspect-v1', schema: 'refine-inspect-v1', plan: 'plan-v1' } },
      { n: 2, accepted: true, code: null, outSha256: sha('c1') })).toBe(true);
    const [row] = await q('SELECT accepted_sha256, steps_applied, apply_steps, spent_micro_usd, step FROM capture_refine_runs WHERE id = $1', [r.runId]);
    expect(row).toMatchObject({ accepted_sha256: sha('c1'), steps_applied: 1, apply_steps: 1, spent_micro_usd: '220000', step: 3 });
    expect((await q(`SELECT verdict FROM capture_refine_steps WHERE run_id = $1 AND n = 2`, [r.runId]))[0]!.verdict).toBe('ACCEPTED');
    // A lost lease writes nothing.
    expect(await store.startFinalise({ ...again, leaseToken: 'other' }, 'NOTHING_TO_FIX', sha('c1'), randomUUID())).toBe(false);
    const finalNonce = randomUUID();
    expect(await store.startFinalise({ ...again, spentMicroUsd: 220_000n }, 'NOTHING_TO_FIX', sha('c1'), finalNonce)).toBe(true);
    expect(await worker.store.finishRefine(r.runId, randomUUID(), { status: 'ADMIN_REVIEW' }, {}, 'NOTHING_TO_FIX')).toBe(false);
    expect(await worker.store.finishRefine(r.runId, finalNonce, { status: 'ADMIN_REVIEW', rejectionReason: null, triangleCount: 10, fileSize: 100,
      bounds: { width: 0.5, depth: 0.55, height: 0.85 } }, { state: 'COMPLETED', refine: { state: 'REFINED' } }, 'NOTHING_TO_FIX')).toBe(true);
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
    expect(await worker.store.finishRefine(r.runId, nonce, { status: 'REJECTED', rejectionReason: 'x' }, { state: 'REJECTED' }, 'AI_OFF')).toBe(true);
    expect((await q('SELECT status FROM assets_3d WHERE id = $1', [r.child]))[0]!.status).toBe('FAILED');

    const s = await started();
    const other = await claimRun(s.runId);
    expect(await store.endWithoutChild(other, 'NOT_REVIEWABLE')).toBe(true);
    expect((await q('SELECT status, end_reason FROM capture_refine_runs WHERE id = $1', [s.runId]))[0]).toEqual({ status: 'DONE', end_reason: 'NOT_REVIEWABLE' });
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

describe('lost jobs, the sweep, the daily count', () => {
  it('a lost APPLY is enqueued once more, then goes back to the API as WORKER_LOST; a FINALISE twice lost fails the child', async () => {
    const r = await started();
    const claimed = await claimRun(r.runId);
    expect(await store.startApply(claimed, 1, { version: 'plan-v1', tier: 'T1', ops: [] } as never, randomUUID())).toBe(true);
    // Not before 35 minutes of silence (a job may wait 15 at the queue gate and run 15).
    await q(`UPDATE capture_refine_runs SET worker_enqueued_at = now() - interval '30 minutes' WHERE id = $1`, [r.runId]);
    expect((await store.lostWorkerJobs(100)).map((j) => j.runId)).not.toContain(r.runId);
    await q(`UPDATE capture_refine_runs SET worker_enqueued_at = now() - interval '36 minutes' WHERE id = $1`, [r.runId]);
    const jobs = await store.lostWorkerJobs(100);
    expect(jobs).toContainEqual({ type: 'refine-apply', runId: r.runId, nonce: expect.any(String) });
    expect((await q('SELECT worker_tries FROM capture_refine_runs WHERE id = $1', [r.runId]))[0]!.worker_tries).toBe(2);
    await q(`UPDATE capture_refine_runs SET worker_enqueued_at = now() - interval '36 minutes' WHERE id = $1`, [r.runId]);
    await store.lostWorkerJobs(100);
    expect((await q('SELECT status, worker_failure_code FROM capture_refine_runs WHERE id = $1', [r.runId]))[0]).toEqual({ status: 'API', worker_failure_code: 'WORKER_LOST' });

    // The API is down past the deadline: the worker's sweep finalises with c0 (mode unknown), then fails the child after two tries.
    await q(`UPDATE capture_refine_runs SET deadline_at = now() - interval '11 minutes' WHERE id = $1`, [r.runId]);
    const swept = await worker.store.staleRefineRuns(100);
    expect(swept.map((j: { runId: string }) => j.runId)).toContain(r.runId);
    expect((await q('SELECT status, worker_kind, end_reason, final_sha256 = base_sha256 AS c0, worker_tries FROM capture_refine_runs WHERE id = $1', [r.runId]))[0])
      .toEqual({ status: 'WORKER', worker_kind: 'FINALISE', end_reason: 'API_TIMEOUT', c0: true, worker_tries: 1 });
    await q(`UPDATE capture_refine_runs SET worker_enqueued_at = now() - interval '30 minutes' WHERE id = $1`, [r.runId]);
    await worker.store.staleRefineRuns(100);
    expect((await q('SELECT worker_tries FROM capture_refine_runs WHERE id = $1', [r.runId]))[0]!.worker_tries).toBe(1);
    await q(`UPDATE capture_refine_runs SET worker_enqueued_at = now() - interval '36 minutes' WHERE id = $1`, [r.runId]);
    await worker.store.staleRefineRuns(100);
    expect((await q('SELECT worker_tries FROM capture_refine_runs WHERE id = $1', [r.runId]))[0]!.worker_tries).toBe(2);
    await q(`UPDATE capture_refine_runs SET worker_enqueued_at = now() - interval '36 minutes' WHERE id = $1`, [r.runId]);
    await worker.store.staleRefineRuns(100);
    expect((await q('SELECT status, end_reason FROM capture_refine_runs WHERE id = $1', [r.runId]))[0]).toEqual({ status: 'DONE', end_reason: 'WORKER_FAILED' });
    const [child] = await q('SELECT status, repair_metadata FROM assets_3d WHERE id = $1', [r.child]);
    expect(child!.status).toBe('FAILED');
    expect(child!.repair_metadata).toMatchObject({ state: 'FAILED', refine: { state: 'RAW', reason: 'WORKER_FAILED' } });
  });

  it('counts the vendor\'s other runs that made a call today', async () => {
    const a = await started();
    const b = await started();
    const before = await store.vendorRunsToday(ids.vendor, b.runId);
    const id = randomUUID();
    await q(`INSERT INTO capture_refine_steps(id, run_id, n, kind, operation_id) VALUES ($1, $2, 1, 'INSPECT', $3)`, [id, a.runId, `refine-${id}`]);
    expect(await store.vendorRunsToday(ids.vendor, b.runId)).toBe(before + 1);
    expect(await store.vendorRunsToday(ids.vendor, a.runId)).toBe(before);
  });
});

describe('the judge and the gate wait for an active run (R7.4)', () => {
  it('lineage carries the run\'s deadline + 10 minutes while it is not DONE; the waiting queue holds the root', async () => {
    const r = await started();
    const facts = await judges.lineage(r.root);
    const [{ expected }] = await q(`SELECT (deadline_at + interval '10 minutes') AT TIME ZONE 'UTC' AS expected FROM capture_refine_runs WHERE id = $1`, [r.runId]) as [{ expected: Date }];
    expect(facts!.refineWaitUntil?.getTime()).toBe(expected.getTime());
    expect(await holds.waitingAssetIds(15, 1)).toContain(r.root);
    await q(`UPDATE capture_refine_runs SET status = 'DONE', end_reason = 'NOTHING_TO_FIX', finished_at = now() WHERE id = $1`, [r.runId]);
    expect((await judges.lineage(r.root))!.refineWaitUntil).toBeNull();
  });
});
