/**
 * OC-10a part 3c against a real PostgreSQL: the worker's own statements for the two photo-model jobs
 * (`src/photo-model-jobs.ts`), run through plain `pg` with the worker's real parameter binding, against the tables of
 * migration 20261115120000_photo_model_runs. The unit tests compare these statements with the API's as text; this
 * check is what shows that PostgreSQL accepts them as the worker binds them (one parameter used twice, null
 * parameters) and that their guards hold on real rows. No storage, no Blender, no Redis, no network, no model call.
 *
 * Covered:
 *  1. RECORD_RENDER_RESULT_SQL: a written result, the three kinds of failure, and every refused variant.
 *  2. SCAN_TARGET_SQL and RENDER_TARGET_SQL against the real columns; `deadline_ms` before and after the deadline.
 *  3. A scan asset of another product is not the run's scan (`asset_id` null).
 *  4. RECORD_SCAN_RESULT_SQL and WORKER_MAY_WRITE_SQL for the right try, the wrong try and a cancelled run.
 *  5. Both handlers once, end to end on real rows (storage and Blender are fakes).
 *  6. EXPIRE_WORKER_DEADLINE_SQL (a job gives its try back): its own run, step and try only, only ever earlier; and the
 *     handlers that use it (a build or a raw file that is not there, Blender's plumbing on try 1).
 *
 * Runs only against a disposable local database named in PHOTO_MODEL_WORKER_DB_CHECK_DATABASE (and equal to
 * DATABASE_URL's), migrated to head, never one of the shared development databases. Without the variable it stops
 * before it connects:
 *   PHOTO_MODEL_WORKER_DB_CHECK_DATABASE=oc10a_tmp_xxxx DATABASE_URL=postgresql://…@localhost:5432/oc10a_tmp_xxxx \
 *     pnpm --filter @keyif/worker test:photo-model-jobs-db:reviewed
 * It creates its own plan, user, vendor, products, scan assets, runs and versions and deletes them afterwards. It needs
 * one leaf category with a placement rule to exist (as the API's check does).
 */
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The jobs module imports the converters, which import the worker's configuration; nothing of it is used here.
vi.mock('../src/config.js', () => ({ config: { BLENDER_MODE: 'off', WORKER_TMP_DIR: '/nonexistent-never-used', ASSET_MAX_TRIANGLES: 50_000, ASSET_MAX_TEXTURE_PX: 2048 } }));
import { PHOTO_MODEL_VIEWS, photoModelBuildKey, photoModelGlbKey, photoModelRenderKey, type PhotoModelView } from '@keyif/jobs/photo-model';
import { buildParametricBox } from '../src/glb.js';
import {
  EXPIRE_WORKER_DEADLINE_SQL, handlePhotoModelJob, RECORD_RENDER_RESULT_SQL, RECORD_SCAN_RESULT_SQL, RENDER_TARGET_SQL, SCAN_TARGET_SQL, WORKER_MAY_WRITE_SQL,
  type PhotoModelJobDeps,
} from '../src/photo-model-jobs.js';
import { BlenderInfrastructureError } from '../src/convert.js';
import { measureRawScan } from '../src/photo-model-scan.js';

const SHARED = ['keyif', 'keyif_mobile', 'keyif_mobile_e2e', 'keyif_editor', 'keyif_catalog', 'keyif_catalog_e2e', 'postgres'];
const tag = randomUUID().slice(0, 8);
const SHA = 'ab'.repeat(32);
const FAR = '2099-01-01T00:00:00';
const size = { width: 0.5, depth: 0.6, height: 0.9 };
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

let db: pg.Client;
let categoryId: string;
const ids = { plan: randomUUID(), user: randomUUID(), vendor: randomUUID(), products: [] as string[], assets: [] as string[], runs: [] as string[] };

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const q = async (text: string, values: unknown[] = []): Promise<Row[]> => (await db.query(text, values)).rows;
const one = async (text: string, values: unknown[] = []): Promise<Row> => (await q(text, values))[0]!;

async function product(): Promise<string> {
  const id = randomUUID();
  ids.products.push(id);
  await q(`INSERT INTO products(id, vendor_id, category_id, name, slug, price, width, depth, height, kind, status, updated_at)
    VALUES ($1, $2, $3, 'OC-10a 3c fixture', $4, 1, $5, $6, $7, 'OBJECT', 'DRAFT', now())`, [id, ids.vendor, categoryId, `oc10a3c-${id}`, size.width, size.depth, size.height]);
  return id;
}
/** A root vendor scan of the product with a raw upload's key (no object is stored). */
async function scan(productId: string): Promise<string> {
  const id = randomUUID();
  ids.assets.push(id);
  await q(`INSERT INTO assets_3d(id, product_id, tier, source_format, raw_object_key, status, version, updated_at)
    VALUES ($1, $2, 'TIER3_VENDOR_SCAN', 'GLB', $3, 'REJECTED', (SELECT coalesce(max(version), 0) + 1 FROM assets_3d WHERE product_id = $2), now())`,
  [id, productId, rawKeyOf(productId, id)]);
  return id;
}
/** A raw upload's key in the shape the API's upload routes make (`storage.newKey`): the only shape a scan job reads. */
const rawKeyOf = (productId: string, assetId: string): string => `products/${productId}/raw/mh2k7x1a-${assetId.replaceAll('-', '').slice(0, 12)}.glb`;
const WAIT = (1_794_000_000_000n).toString(36);
/** A run of a fresh product that waits for the worker at `step`, as `waitForWorker` / `recordVersion` leave it. */
async function waitingRun(step: 'SCAN_MEASURE' | 'RENDER', over: { tries?: number; deadlineSeconds?: number; scanAssetId?: string | null; productId?: string } = {}): Promise<{ id: string; productId: string; roundId: string }> {
  const id = randomUUID();
  const roundId = randomUUID();
  const productId = over.productId ?? await product();
  ids.runs.push(id);
  await q(`INSERT INTO photo_model_runs (id, product_id, vendor_id, scan_asset_id, status, step, prompt_version, operation_id, round_id, round_origin,
      worker_tries, worker_deadline_at, purge_due_at)
    VALUES ($1, $2, $3, $4, 'WAITING_WORKER', $5, 'pm-test', $6, $7, 'FIRST', $8, now() + ($9::int * interval '1 second'), $10)`,
  [id, productId, ids.vendor, over.scanAssetId ?? null, step, `pm-${id}`, roundId, over.tries ?? 1, over.deadlineSeconds ?? 600, FAR]);
  return { id, productId, roundId };
}
/** The version a render job is for: RENDERING, of the run's current round unless `roundId` says otherwise. */
async function version(run: { id: string; roundId: string }, over: { roundId?: string; n?: number } = {}): Promise<string> {
  const id = randomUUID();
  await q(`INSERT INTO photo_model_versions (id, run_id, n, round_id, origin, draft, build_report, checks, frame_shas, status)
    VALUES ($1, $2, $3, $4, 'FIRST', '{}', '{}', '[]', $5::jsonb, 'RENDERING')`, [id, run.id, over.n ?? 1, over.roundId ?? run.roundId, JSON.stringify([SHA, SHA, SHA])]);
  return id;
}
/** What `cancelForVendor` does to the run's row (the round goes, the end time comes). */
const cancel = (runId: string) => q(`UPDATE photo_model_runs SET status = 'CANCELLED', failure_code = 'CANCELLED_BY_VENDOR', finished_at = now(),
  round_id = NULL, round_origin = NULL, round_tasks = '[]'::jsonb WHERE id = $1`, [runId]);
const runRow = (id: string) => one('SELECT * FROM photo_model_runs WHERE id = $1', [id]);
const versionRow = (id: string) => one('SELECT * FROM photo_model_versions WHERE id = $1', [id]);

const rendersOf = (runId: string, n: number) => PHOTO_MODEL_VIEWS.map((view) => ({ view, key: photoModelRenderKey(runId, n, SHA, view), bytes: 400_000 }));
/** The render write exactly as `photo-model-jobs.ts` binds it: ten values, $2 and $6 each used twice in the statement. */
type RenderWrite = { versionId: string; runId: string; n?: number; tries?: number }
  & ({ glbKey: string; renders: unknown; validation: unknown } | { failureCode: string; ends: boolean; validation?: unknown });
async function renderWrite(input: RenderWrite): Promise<{ written: number; ended: number }> {
  const failed = 'failureCode' in input;
  const status = failed ? (input.ends ? 'FAILED' : 'RENDERING') : 'READY';
  const failure = failed ? input.failureCode : null;
  const values = [failure, input.versionId, input.runId, input.n ?? 1, input.tries ?? 1, status, status === 'FAILED' ? failure : null,
    failed ? null : input.glbKey, failed ? null : JSON.stringify(input.renders), input.validation === undefined ? null : JSON.stringify(input.validation)];
  const result = await db.query(RECORD_RENDER_RESULT_SQL, values);
  expect(result.rows).toHaveLength(1);
  // The handler reads `written` as a number: the statement casts both counts to int.
  expect(typeof result.rows[0].written).toBe('number');
  return result.rows[0] as { written: number; ended: number };
}
const goodResult = (runId: string, n = 1) => ({ glbKey: photoModelGlbKey(runId, n, SHA), renders: rendersOf(runId, n), validation: { schemaVersion: 1, issues: [] } });

beforeAll(async () => {
  const name = process.env.PHOTO_MODEL_WORKER_DB_CHECK_DATABASE ?? '';
  const url = new URL(process.env.DATABASE_URL ?? 'invalid:');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('STOP: a local PostgreSQL is required');
  if (!name || url.pathname !== `/${name}` || SHARED.includes(name) || !/^[a-z0-9_]+$/.test(name)) {
    throw new Error('STOP: DATABASE_URL must name the disposable database given in PHOTO_MODEL_WORKER_DB_CHECK_DATABASE');
  }
  db = new pg.Client({ connectionString: url.href, application_name: `oc10a-3c-db-check-${tag}`, options: '-c lock_timeout=5000' });
  await db.connect();
  expect((await one('SELECT current_database() AS db')).db).toBe(name);
  expect((await one(`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name IN ('photo_model_runs', 'photo_model_versions')`)).n).toBe(2);
  categoryId = (await one(`SELECT c.id FROM categories c WHERE NOT EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = c.id)
    AND EXISTS (SELECT 1 FROM category_placement_rules r WHERE r.category_id = c.id) ORDER BY c.slug LIMIT 1`)).id;
  await q(`INSERT INTO plan_definitions(id, audience, code, name) VALUES ($1, 'VENDOR', $2, 'OC-10a 3c')`, [ids.plan, `oc10a3c_${tag}`]);
  await q(`INSERT INTO users(id, email, password_hash, role, name, updated_at) VALUES ($1, $2, 'x', 'VENDOR_USER', 'OC-10a 3c', now())`, [ids.user, `oc10a3c-${ids.user}@test.local`]);
  await q(`INSERT INTO vendor_profiles(id, user_id, company_name, slug, tax_id, plan_id, status, updated_at) VALUES ($1, $2, 'OC-10a 3c', $3, '1', $4, 'APPROVED', now())`,
    [ids.vendor, ids.user, `oc10a3c-${ids.vendor}`, ids.plan]);
});

afterAll(async () => {
  if (!db) return;
  await db.query('ROLLBACK').catch(() => undefined);
  // Versions go with their run (CASCADE).
  await q('DELETE FROM photo_model_runs WHERE id = ANY($1::text[]) OR vendor_id = $2 OR product_id = ANY($3::text[])', [ids.runs, ids.vendor, ids.products]);
  await q('DELETE FROM assets_3d WHERE id = ANY($1::text[]) OR product_id = ANY($2::text[])', [ids.assets, ids.products]);
  await q('DELETE FROM products WHERE id = ANY($1::text[])', [ids.products]);
  await q('DELETE FROM vendor_profiles WHERE id = $1', [ids.vendor]);
  await q('DELETE FROM plan_definitions WHERE id = $1', [ids.plan]);
  await q('DELETE FROM users WHERE id = $1', [ids.user]);
  const left = (await one(`SELECT (SELECT count(*)::int FROM photo_model_runs WHERE id = ANY($1::text[])) + (SELECT count(*)::int FROM products WHERE id = ANY($2::text[]))
    + (SELECT count(*)::int FROM assets_3d WHERE id = ANY($3::text[])) + (SELECT count(*)::int FROM users WHERE id = $4) AS n`, [ids.runs, ids.products, ids.assets, ids.user])).n;
  await db.end();
  expect(left).toBe(0);
});

describe('1. RECORD_RENDER_RESULT_SQL with the worker\'s binding', () => {
  it('a result: the version becomes READY with its files, the run gets its result time, once', async () => {
    const run = await waitingRun('RENDER');
    const versionId = await version(run);
    const result = goodResult(run.id);
    expect(await renderWrite({ versionId, runId: run.id, ...result })).toEqual({ written: 1, ended: 1 });
    const stored = await versionRow(versionId);
    expect(stored).toMatchObject({ status: 'READY', failure_code: null, glb_key: result.glbKey, renders: result.renders, validation: result.validation });
    expect(stored.rendered_at).not.toBeNull();
    const row = await runRow(run.id);
    expect(row).toMatchObject({ status: 'WAITING_WORKER', step: 'RENDER', worker_failure_code: null });
    expect(row.worker_result_at).not.toBeNull();
    // A doubled delivery: nothing changes, not even the result time.
    expect(await renderWrite({ versionId, runId: run.id, glbKey: photoModelGlbKey(run.id, 1, 'cd'.repeat(32)), renders: rendersOf(run.id, 1), validation: { other: true } })).toEqual({ written: 0, ended: 0 });
    expect(await versionRow(versionId)).toMatchObject({ glb_key: result.glbKey, validation: result.validation });
    expect((await runRow(run.id)).worker_result_at).toEqual(row.worker_result_at);
  });

  it('a failure that is the model\'s ends the version (FAILED), with and without a validation report', async () => {
    const run = await waitingRun('RENDER');
    const versionId = await version(run);
    const validation = { schemaVersion: 1, issues: [{ code: 'SCALE_MISMATCH', params: {} }] };
    expect(await renderWrite({ versionId, runId: run.id, failureCode: 'VALIDATION', ends: true, validation })).toEqual({ written: 1, ended: 1 });
    const stored = await versionRow(versionId);
    expect(stored).toMatchObject({ status: 'FAILED', failure_code: 'VALIDATION', glb_key: null, renders: null, validation });
    expect(stored.rendered_at).not.toBeNull();
    expect(await runRow(run.id)).toMatchObject({ worker_failure_code: 'VALIDATION' });

    // Every value but the ids, the try and the code is null here.
    const other = await waitingRun('RENDER');
    const otherVersion = await version(other);
    expect(await renderWrite({ versionId: otherVersion, runId: other.id, failureCode: 'RENDER_FAILED', ends: true })).toEqual({ written: 1, ended: 1 });
    expect(await versionRow(otherVersion)).toMatchObject({ status: 'FAILED', failure_code: 'RENDER_FAILED', validation: null });
  });

  it('a failure that is not the model\'s is written on the run only: the version stays RENDERING ($6 = RENDERING)', async () => {
    const run = await waitingRun('RENDER', { tries: 2 });
    const versionId = await version(run);
    expect(await renderWrite({ versionId, runId: run.id, tries: 2, failureCode: 'BLENDER_UNAVAILABLE', ends: false })).toEqual({ written: 1, ended: 0 });
    expect(await versionRow(versionId)).toMatchObject({ status: 'RENDERING', failure_code: null, glb_key: null, rendered_at: null });
    const row = await runRow(run.id);
    expect(row).toMatchObject({ worker_failure_code: 'BLENDER_UNAVAILABLE', worker_tries: 2 });
    expect(row.worker_result_at).not.toBeNull();
    // The run has its answer: a second write of any kind is refused.
    expect(await renderWrite({ versionId, runId: run.id, tries: 2, ...goodResult(run.id) })).toEqual({ written: 0, ended: 0 });
    expect((await versionRow(versionId)).status).toBe('RENDERING');
  });

  it.each([
    ['another try', async (run: { id: string }, versionId: string) => ({ versionId, runId: run.id, tries: 2 })],
    ['a run that was sent again (the row is at try 2, the job is try 1)', async (run: { id: string }, versionId: string) => {
      await q('UPDATE photo_model_runs SET worker_tries = 2 WHERE id = $1', [run.id]);
      return { versionId, runId: run.id, tries: 1 };
    }],
    ['a cancelled run', async (run: { id: string }, versionId: string) => { await cancel(run.id); return { versionId, runId: run.id }; }],
    ['a run that is being worked on again (RUNNING)', async (run: { id: string }, versionId: string) => {
      await q(`UPDATE photo_model_runs SET status = 'RUNNING', lease_token = 'token', lease_until = now() + interval '5 minutes' WHERE id = $1`, [run.id]);
      return { versionId, runId: run.id };
    }],
    ['a run at the scan step', async (run: { id: string }, versionId: string) => {
      await q(`UPDATE photo_model_runs SET step = 'SCAN_MEASURE' WHERE id = $1`, [run.id]);
      return { versionId, runId: run.id };
    }],
    ['a run that already has a result', async (run: { id: string }, versionId: string) => {
      await q('UPDATE photo_model_runs SET worker_result_at = now() WHERE id = $1', [run.id]);
      return { versionId, runId: run.id };
    }],
    ['a version that is no longer RENDERING', async (run: { id: string }, versionId: string) => {
      await q(`UPDATE photo_model_versions SET status = 'FAILED', failure_code = 'RUN_ENDED', rendered_at = now() WHERE id = $1`, [versionId]);
      return { versionId, runId: run.id };
    }],
    ['a version of another round', async (run: { id: string }, versionId: string) => {
      await q('UPDATE photo_model_runs SET round_id = $2 WHERE id = $1', [run.id, randomUUID()]);
      return { versionId, runId: run.id };
    }],
    ['another run\'s id', async (_run: { id: string }, versionId: string) => ({ versionId, runId: (await waitingRun('RENDER')).id })],
    ['another version number', async (run: { id: string }, versionId: string) => ({ versionId, runId: run.id, n: 2 })],
    ['a version that does not exist', async (run: { id: string }) => ({ versionId: randomUUID(), runId: run.id })],
  ])('refused for %s: no row changes', async (_name, arrange) => {
    const run = await waitingRun('RENDER');
    const versionId = await version(run);
    const target = await arrange(run, versionId);
    const before = { run: await runRow(run.id), version: await versionRow(versionId) };
    const n = 'n' in target && typeof target.n === 'number' ? target.n : 1;
    expect(await renderWrite({ ...target, glbKey: photoModelGlbKey(target.runId, n, SHA), renders: rendersOf(target.runId, n), validation: {} })).toEqual({ written: 0, ended: 0 });
    expect(await renderWrite({ ...target, failureCode: 'VALIDATION', ends: true, validation: {} })).toEqual({ written: 0, ended: 0 });
    expect(await renderWrite({ ...target, failureCode: 'BLENDER_UNAVAILABLE', ends: false })).toEqual({ written: 0, ended: 0 });
    expect(await runRow(run.id)).toEqual(before.run);
    expect(await versionRow(versionId)).toEqual(before.version);
  });

  it('a key outside the version\'s own prefix is refused by the database, and the run\'s half of the statement goes with it', async () => {
    const run = await waitingRun('RENDER');
    const versionId = await version(run);
    await expect(renderWrite({ versionId, runId: run.id, glbKey: photoModelGlbKey(run.id, 2, SHA), renders: rendersOf(run.id, 1), validation: {} }))
      .rejects.toMatchObject({ constraint: 'photo_model_versions_glb_key_check' });
    expect(await runRow(run.id)).toMatchObject({ worker_result_at: null, worker_failure_code: null });
    expect((await versionRow(versionId)).status).toBe('RENDERING');
    // The same job can still write its real result.
    expect(await renderWrite({ versionId, runId: run.id, ...goodResult(run.id) })).toEqual({ written: 1, ended: 1 });
  });
});

describe('2. the two reads against the real columns', () => {
  it('SCAN_TARGET_SQL: the waiting run, the product\'s size, the run\'s own scan, and the time left', async () => {
    const productId = await product();
    const assetId = await scan(productId);
    const run = await waitingRun('SCAN_MEASURE', { productId, scanAssetId: assetId, deadlineSeconds: 600 });
    const rows = await q(SCAN_TARGET_SQL, [run.id]);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row).toMatchObject({ product_id: productId, product_deleted: false });
    expect(Object.keys(row).sort()).toEqual(['asset_id', 'deadline_ms', 'depth', 'done', 'height', 'kind', 'product_deleted', 'product_id', 'raw_object_key', 'repair_source_asset_id', 'run_id', 'slice_heights',
      'source_format', 'status', 'step', 'tier', 'width', 'worker_tries'].sort());
    expect(row).toMatchObject({ run_id: run.id, status: 'WAITING_WORKER', step: 'SCAN_MEASURE', worker_tries: 1, done: false, slice_heights: null, kind: 'OBJECT',
      asset_id: assetId, tier: 'TIER3_VENDOR_SCAN', source_format: 'GLB', raw_object_key: rawKeyOf(productId, assetId), repair_source_asset_id: null });
    expect([Number(row.width), Number(row.depth), Number(row.height)]).toEqual([size.width, size.depth, size.height]);
    // A number of milliseconds by the database's clock: just under ten minutes.
    expect(typeof row.deadline_ms).toBe('number');
    expect(row.deadline_ms).toBeGreaterThan(590_000);
    expect(row.deadline_ms).toBeLessThanOrEqual(600_001); // the stored deadline is rounded to the millisecond

    // After the deadline it is negative; a result on the row is seen; the runner's slice heights come back as a list.
    await q(`UPDATE photo_model_runs SET worker_deadline_at = now() - interval '90 seconds', work = '{"scanSliceHeights":[0.1,0.25]}'::jsonb WHERE id = $1`, [run.id]);
    const late = (await q(SCAN_TARGET_SQL, [run.id]))[0]!;
    expect(late.deadline_ms).toBeLessThan(-89_000);
    expect(late.deadline_ms).toBeGreaterThan(-100_000);
    expect(late.slice_heights).toEqual([0.1, 0.25]);
    await q('UPDATE photo_model_runs SET worker_result_at = now() WHERE id = $1', [run.id]);
    expect((await q(SCAN_TARGET_SQL, [run.id]))[0]!.done).toBe(true);
    expect(await q(SCAN_TARGET_SQL, [randomUUID()])).toEqual([]);
  });

  it('SCAN_TARGET_SQL: a run without a scan, and a run whose product is gone', async () => {
    const run = await waitingRun('SCAN_MEASURE');
    expect((await q(SCAN_TARGET_SQL, [run.id]))[0]).toMatchObject({ asset_id: null, tier: null, raw_object_key: null, kind: 'OBJECT' });
    await q('UPDATE photo_model_runs SET product_id = NULL WHERE id = $1', [run.id]);
    expect((await q(SCAN_TARGET_SQL, [run.id]))[0]).toMatchObject({ run_id: run.id, kind: null, width: null, depth: null, height: null, asset_id: null });
  });

  it('RENDER_TARGET_SQL: the version, its run, the round it belongs to, and the time left', async () => {
    const run = await waitingRun('RENDER', { deadlineSeconds: 1500 });
    const versionId = await version(run);
    const rows = await q(RENDER_TARGET_SQL, [versionId]);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(Object.keys(row).sort()).toEqual(['current_round', 'deadline_ms', 'depth', 'done', 'height', 'kind', 'n', 'run_id', 'status', 'step', 'version_id', 'version_status',
      'width', 'worker_tries'].sort());
    expect(row).toMatchObject({ version_id: versionId, run_id: run.id, n: 1, version_status: 'RENDERING', current_round: true, status: 'WAITING_WORKER', step: 'RENDER',
      worker_tries: 1, done: false, kind: 'OBJECT' });
    expect([Number(row.width), Number(row.depth), Number(row.height)]).toEqual([size.width, size.depth, size.height]);
    expect(row.deadline_ms).toBeGreaterThan(1_490_000);
    expect(row.deadline_ms).toBeLessThanOrEqual(1_500_001);

    await q(`UPDATE photo_model_runs SET worker_deadline_at = now() - interval '1 second' WHERE id = $1`, [run.id]);
    expect((await q(RENDER_TARGET_SQL, [versionId]))[0]!.deadline_ms).toBeLessThan(0);
    // Another round on the run: the version is not the one it waits for. No round at all (an ended run): null.
    await q('UPDATE photo_model_runs SET round_id = $2 WHERE id = $1', [run.id, randomUUID()]);
    expect((await q(RENDER_TARGET_SQL, [versionId]))[0]!.current_round).toBe(false);
    await cancel(run.id);
    expect((await q(RENDER_TARGET_SQL, [versionId]))[0]).toMatchObject({ status: 'CANCELLED', current_round: null });
    expect(await q(RENDER_TARGET_SQL, [randomUUID()])).toEqual([]);
  });
});

describe('3. the scan must be the run\'s own product\'s', () => {
  it('a scan asset of another product gives asset_id null, and the job leaves the run unmeasured without reading a file', async () => {
    const mine = await product();
    const theirs = await product();
    const foreign = await scan(theirs);
    const run = await waitingRun('SCAN_MEASURE', { productId: mine, scanAssetId: foreign });
    expect((await runRow(run.id)).scan_asset_id).toBe(foreign);
    expect((await q(SCAN_TARGET_SQL, [run.id]))[0]).toMatchObject({ run_id: run.id, kind: 'OBJECT', asset_id: null, tier: null, source_format: null, raw_object_key: null });

    const { deps, reads } = fakes();
    expect(await handlePhotoModelJob({ type: 'photo-model-scan', runId: run.id, wait: WAIT, tries: 1 }, log, deps)).toMatchObject({ status: 'WRITTEN', failureCode: 'SCAN_UNREADABLE', reason: 'SCAN_ASSET_UNUSABLE' });
    expect(reads).toEqual([]);
    expect(await runRow(run.id)).toMatchObject({ scan_measure: null, worker_failure_code: 'SCAN_UNREADABLE' });
  });
});

describe('4. RECORD_SCAN_RESULT_SQL and WORKER_MAY_WRITE_SQL', () => {
  const measure = JSON.stringify({ schemaVersion: 1, measure: { size: { verdict: 'MATCH' } } });
  const mayWrite = async (runId: string, step: string, tries: number) => (await q(WORKER_MAY_WRITE_SQL, [runId, step, tries])).length;
  const scanWrite = async (runId: string, tries: number, result: { measure: string } | { failure: string }) =>
    (await db.query(RECORD_SCAN_RESULT_SQL, ['measure' in result ? result.measure : null, 'failure' in result ? result.failure : null, runId, tries])).rowCount;

  it('the right try writes the measure once; the wrong try and a second delivery write nothing', async () => {
    const run = await waitingRun('SCAN_MEASURE');
    expect(await mayWrite(run.id, 'SCAN_MEASURE', 1)).toBe(1);
    expect(await mayWrite(run.id, 'SCAN_MEASURE', 2)).toBe(0);
    expect(await mayWrite(run.id, 'RENDER', 1)).toBe(0);
    expect(await mayWrite(randomUUID(), 'SCAN_MEASURE', 1)).toBe(0);

    expect(await scanWrite(run.id, 2, { measure })).toBe(0);
    expect(await runRow(run.id)).toMatchObject({ scan_measure: null, worker_result_at: null });
    expect(await scanWrite(run.id, 1, { measure })).toBe(1);
    const row = await runRow(run.id);
    expect(row).toMatchObject({ scan_measure: JSON.parse(measure), worker_failure_code: null, status: 'WAITING_WORKER' });
    expect(row.worker_result_at).not.toBeNull();
    // It has its answer: nobody may write or upload for it any more.
    expect(await mayWrite(run.id, 'SCAN_MEASURE', 1)).toBe(0);
    expect(await scanWrite(run.id, 1, { failure: 'SCAN_UNREADABLE' })).toBe(0);
    expect(await runRow(run.id)).toMatchObject({ scan_measure: JSON.parse(measure), worker_failure_code: null });
  });

  it('a failure code is written with a null measure, under the same guard', async () => {
    const run = await waitingRun('SCAN_MEASURE', { tries: 2 });
    expect(await scanWrite(run.id, 1, { failure: 'BLENDER_UNAVAILABLE' })).toBe(0);
    expect(await scanWrite(run.id, 2, { failure: 'BLENDER_UNAVAILABLE' })).toBe(1);
    expect(await runRow(run.id)).toMatchObject({ scan_measure: null, worker_failure_code: 'BLENDER_UNAVAILABLE' });
  });

  it('a cancelled run, a run at the render step and a run sent again take nothing', async () => {
    const cancelled = await waitingRun('SCAN_MEASURE');
    await cancel(cancelled.id);
    expect(await mayWrite(cancelled.id, 'SCAN_MEASURE', 1)).toBe(0);
    expect(await scanWrite(cancelled.id, 1, { measure })).toBe(0);
    expect(await runRow(cancelled.id)).toMatchObject({ status: 'CANCELLED', scan_measure: null, worker_result_at: null });

    const rendering = await waitingRun('RENDER');
    expect(await mayWrite(rendering.id, 'RENDER', 1)).toBe(1);
    expect(await scanWrite(rendering.id, 1, { measure })).toBe(0);

    const again = await waitingRun('SCAN_MEASURE');
    await q('UPDATE photo_model_runs SET worker_tries = 2 WHERE id = $1', [again.id]);
    expect(await mayWrite(again.id, 'SCAN_MEASURE', 1)).toBe(0);
    expect(await scanWrite(again.id, 1, { measure })).toBe(0);
    expect(await mayWrite(again.id, 'SCAN_MEASURE', 2)).toBe(1);
    expect(await scanWrite(again.id, 2, { measure })).toBe(1);
  });

  it('the database refuses a measure that is not an object and a code that is not one', async () => {
    const run = await waitingRun('SCAN_MEASURE');
    await expect(scanWrite(run.id, 1, { measure: '[1,2]' })).rejects.toMatchObject({ constraint: 'photo_model_runs_json_check' });
    await expect(scanWrite(run.id, 1, { failure: 'not a code' })).rejects.toMatchObject({ constraint: 'photo_model_runs_failure_code_check' });
    expect(await runRow(run.id)).toMatchObject({ scan_measure: null, worker_result_at: null });
  });
});

const log = { info: () => undefined, warn: () => undefined };
const png = (view: string) => Buffer.from(`png of ${view}`);
/** The jobs' surroundings: the real database client, and fakes for the two buckets and for Blender. */
function fakes(objects: { raw?: Record<string, Buffer>; review?: Record<string, Buffer> } = {}) {
  const review = new Map(Object.entries(objects.review ?? {}));
  const raw = new Map(Object.entries(objects.raw ?? {}));
  const reads: string[] = [];
  const puts: string[] = [];
  const deps: PhotoModelJobDeps = {
    db: { query: (text, values) => db.query(text, values) },
    getScanRaw: async (key) => { reads.push(`asset:${key}`); return raw.get(key) ?? 'MISSING'; },
    getBuild: async (key) => { reads.push(`review:${key}`); return review.get(key) ?? 'MISSING'; },
    putObject: async (key, body) => { puts.push(key); review.set(key, body); },
    measure: measureRawScan,
    render: async () => Object.fromEntries(PHOTO_MODEL_VIEWS.map((view) => [view, png(view)])) as Record<PhotoModelView, Buffer>,
    budget: { maxTriangles: 50_000, maxFileBytes: 5 * 1024 * 1024, maxTexturePx: 2048 },
  };
  return { deps, reads, puts, review };
}

describe('5. the two jobs on real rows', () => {
  it('photo-model-render: reads its target, asks before each upload, writes the version, and a second delivery is stale', async () => {
    const run = await waitingRun('RENDER', { deadlineSeconds: 1500 });
    const versionId = await version(run);
    const buildKey = photoModelBuildKey(run.id, 1);
    const { deps, reads, puts, review } = fakes({ review: { [buildKey]: await buildParametricBox(size) } });
    const job = { type: 'photo-model-render', versionId, tries: 1 };
    expect(await handlePhotoModelJob(job, log, deps)).toMatchObject({ status: 'WRITTEN' });
    expect(reads).toEqual([`review:${buildKey}`]);
    expect(puts).toHaveLength(7);
    const stored = await versionRow(versionId);
    expect(stored.status).toBe('READY');
    expect(stored.glb_key).toBe(photoModelGlbKey(run.id, 1, sha(review.get(stored.glb_key)!)));
    expect(stored.renders).toEqual(PHOTO_MODEL_VIEWS.map((view) => ({ view, key: photoModelRenderKey(run.id, 1, sha(png(view)), view), bytes: png(view).length })));
    expect(stored.validation).toMatchObject({ schemaVersion: 1, issues: [] });
    expect((await runRow(run.id)).worker_result_at).not.toBeNull();
    expect(await handlePhotoModelJob(job, log, deps)).toMatchObject({ status: 'STALE' });
    expect(puts).toHaveLength(7);
  });

  it('photo-model-render: cancelled while Blender works, it uploads nothing and writes nothing', async () => {
    const run = await waitingRun('RENDER');
    const versionId = await version(run);
    const { deps, puts } = fakes({ review: { [photoModelBuildKey(run.id, 1)]: await buildParametricBox(size) } });
    const render = deps.render;
    deps.render = async (...args) => { await cancel(run.id); return render(...args); };
    expect(await handlePhotoModelJob({ type: 'photo-model-render', versionId, tries: 1 }, log, deps)).toMatchObject({ status: 'STALE', reason: 'RUN_NOT_WAITING_BEFORE_UPLOAD' });
    expect(puts).toEqual([]);
    expect(await versionRow(versionId)).toMatchObject({ status: 'RENDERING', glb_key: null });
  });

  it('photo-model-render: a build of the wrong size ends the version as VALIDATION', async () => {
    const run = await waitingRun('RENDER');
    const versionId = await version(run);
    const { deps, puts } = fakes({ review: { [photoModelBuildKey(run.id, 1)]: await buildParametricBox({ ...size, height: 2.4 }) } });
    expect(await handlePhotoModelJob({ type: 'photo-model-render', versionId, tries: 1 }, log, deps)).toMatchObject({ status: 'WRITTEN', failureCode: 'VALIDATION' });
    expect(puts).toEqual([]);
    expect(await versionRow(versionId)).toMatchObject({ status: 'FAILED', failure_code: 'VALIDATION', glb_key: null });
    expect((await runRow(run.id)).worker_failure_code).toBe('VALIDATION');
  });

  it('photo-model-scan: measures the run\'s scan and writes the measure; a job past its deadline does nothing', async () => {
    const productId = await product();
    const assetId = await scan(productId);
    const rawKey = rawKeyOf(productId, assetId);
    const run = await waitingRun('SCAN_MEASURE', { productId, scanAssetId: assetId });
    const { deps, reads, puts } = fakes({ raw: { [rawKey]: await buildParametricBox(size) } });
    expect(await handlePhotoModelJob({ type: 'photo-model-scan', runId: run.id, wait: WAIT, tries: 1 }, log, deps)).toMatchObject({ status: 'WRITTEN' });
    expect(reads).toEqual([`asset:${rawKey}`]);
    expect(puts).toEqual([]);
    const row = await runRow(run.id);
    expect(row.scan_measure).toMatchObject({ schemaVersion: 1, scanAssetId: assetId, sourceFormat: 'GLB', measure: { size: { verdict: 'MATCH' } } });
    expect(row.worker_failure_code).toBeNull();

    const late = await waitingRun('SCAN_MEASURE', { productId: await product(), deadlineSeconds: 600 });
    await q(`UPDATE photo_model_runs SET worker_deadline_at = now() - interval '1 second' WHERE id = $1`, [late.id]);
    expect(await handlePhotoModelJob({ type: 'photo-model-scan', runId: late.id, wait: WAIT, tries: 1 }, log, deps)).toMatchObject({ status: 'NO_RESULT', reason: 'DEADLINE_PASSED' });
    expect(await runRow(late.id)).toMatchObject({ scan_measure: null, worker_result_at: null });
  });

  it('photo-model-scan: a deleted product\'s run is not measured and nothing of it is read', async () => {
    const productId = await product();
    const assetId = await scan(productId);
    const run = await waitingRun('SCAN_MEASURE', { productId, scanAssetId: assetId });
    await q('UPDATE products SET deleted_at = now() WHERE id = $1', [productId]);
    expect((await q(SCAN_TARGET_SQL, [run.id]))[0]).toMatchObject({ product_id: productId, product_deleted: true });
    const { deps, reads } = fakes({ raw: { [rawKeyOf(productId, assetId)]: await buildParametricBox(size) } });
    expect(await handlePhotoModelJob({ type: 'photo-model-scan', runId: run.id, wait: WAIT, tries: 1 }, log, deps)).toMatchObject({ status: 'WRITTEN', failureCode: 'SCAN_UNREADABLE', reason: 'PRODUCT_DELETED' });
    expect(reads).toEqual([]);
  });
});

describe('6. EXPIRE_WORKER_DEADLINE_SQL: a job gives its try back (review M3)', () => {
  const expire = async (runId: string, step: string, tries: number) => (await db.query(EXPIRE_WORKER_DEADLINE_SQL, [runId, step, tries])).rowCount;
  const deadline = (runId: string) => one(`SELECT worker_deadline_at, worker_deadline_at <= now() AS passed,
    (EXTRACT(EPOCH FROM (worker_deadline_at - now())) * 1000)::float8 AS left_ms FROM photo_model_runs WHERE id = $1`, [runId]);

  it('the right run, step and try: the deadline is now, so the runner\'s claim finds it passed; nothing else on the row changes', async () => {
    const run = await waitingRun('RENDER', { deadlineSeconds: 1500 });
    const before = await runRow(run.id);
    expect((await deadline(run.id)).passed).toBe(false);
    expect(await expire(run.id, 'RENDER', 1)).toBe(1);
    const moved = await deadline(run.id);
    // Truncated to the millisecond: never ahead of the clock, so the very next statement sees it as passed.
    expect(moved.passed).toBe(true);
    expect(moved.left_ms).toBeLessThanOrEqual(0);
    expect(moved.left_ms).toBeGreaterThan(-5_000);
    const after = await runRow(run.id);
    expect({ ...after, worker_deadline_at: null }).toEqual({ ...before, worker_deadline_at: null });
    expect(after).toMatchObject({ status: 'WAITING_WORKER', step: 'RENDER', worker_tries: 1, worker_result_at: null, worker_failure_code: null });
    // Given back once: a second call finds a deadline that is not in the future and moves nothing.
    expect(await expire(run.id, 'RENDER', 1)).toBe(0);
    expect((await deadline(run.id)).worker_deadline_at).toEqual(moved.worker_deadline_at);
  });

  it.each([
    ['another try', async (run: { id: string }) => [run.id, 'RENDER', 2] as const],
    ['another step', async (run: { id: string }) => [run.id, 'SCAN_MEASURE', 1] as const],
    ['another run', async () => [randomUUID(), 'RENDER', 1] as const],
    ['a run that was sent again (the row is at try 2, the job is try 1)', async (run: { id: string }) => {
      await q('UPDATE photo_model_runs SET worker_tries = 2 WHERE id = $1', [run.id]);
      return [run.id, 'RENDER', 1] as const;
    }],
    ['a run that has its result', async (run: { id: string }) => {
      await q('UPDATE photo_model_runs SET worker_result_at = now() WHERE id = $1', [run.id]);
      return [run.id, 'RENDER', 1] as const;
    }],
    ['a cancelled run', async (run: { id: string }) => { await cancel(run.id); return [run.id, 'RENDER', 1] as const; }],
    ['a run that is being worked on again (RUNNING)', async (run: { id: string }) => {
      await q(`UPDATE photo_model_runs SET status = 'RUNNING', lease_token = 'token', lease_until = now() + interval '5 minutes' WHERE id = $1`, [run.id]);
      return [run.id, 'RENDER', 1] as const;
    }],
  ])('refused for %s: the deadline does not move', async (_name, arrange) => {
    const run = await waitingRun('RENDER', { deadlineSeconds: 1500 });
    const [runId, step, tries] = await arrange(run);
    const before = await runRow(run.id);
    expect(await expire(runId, step, tries)).toBe(0);
    expect(await runRow(run.id)).toEqual(before);
    expect((await deadline(run.id)).left_ms).toBeGreaterThan(1_400_000);
  });

  it('a deadline that has passed already is never moved later', async () => {
    const run = await waitingRun('SCAN_MEASURE');
    await q(`UPDATE photo_model_runs SET worker_deadline_at = now() - interval '10 minutes' WHERE id = $1`, [run.id]);
    expect(await expire(run.id, 'SCAN_MEASURE', 1)).toBe(0);
    expect((await deadline(run.id)).left_ms).toBeLessThan(-590_000);
  });

  it('photo-model-render: a build that is not there is not the model\'s fault; the try is given back and the version stays RENDERING', async () => {
    const run = await waitingRun('RENDER', { deadlineSeconds: 1500 });
    const versionId = await version(run);
    const { deps, reads, puts } = fakes();
    expect(await handlePhotoModelJob({ type: 'photo-model-render', versionId, tries: 1 }, log, deps)).toMatchObject({ status: 'NO_RESULT', reason: 'BUILD_MISSING' });
    expect(reads).toEqual([`review:${photoModelBuildKey(run.id, 1)}`]);
    expect(puts).toEqual([]);
    expect(await versionRow(versionId)).toMatchObject({ status: 'RENDERING', failure_code: null, validation: null });
    expect(await runRow(run.id)).toMatchObject({ status: 'WAITING_WORKER', worker_tries: 1, worker_result_at: null, worker_failure_code: null });
    expect((await deadline(run.id)).passed).toBe(true);
  });

  it('photo-model-render: Blender\'s plumbing gives try 1 back and is written as BLENDER_UNAVAILABLE on try 2', async () => {
    const run = await waitingRun('RENDER', { deadlineSeconds: 1500 });
    const versionId = await version(run);
    const { deps } = fakes({ review: { [photoModelBuildKey(run.id, 1)]: await buildParametricBox(size) } });
    deps.render = async () => { throw new BlenderInfrastructureError('runner socket closed'); };
    expect(await handlePhotoModelJob({ type: 'photo-model-render', versionId, tries: 1 }, log, deps)).toMatchObject({ status: 'NO_RESULT', reason: 'BLENDER_PLUMBING' });
    expect((await deadline(run.id)).passed).toBe(true);
    expect((await runRow(run.id)).worker_failure_code).toBeNull();
    // What `enqueueAgain` does: the next try, with a new deadline.
    await q(`UPDATE photo_model_runs SET worker_tries = 2, worker_deadline_at = now() + interval '1500 seconds' WHERE id = $1`, [run.id]);
    expect(await handlePhotoModelJob({ type: 'photo-model-render', versionId, tries: 2 }, log, deps)).toMatchObject({ status: 'WRITTEN', failureCode: 'BLENDER_UNAVAILABLE' });
    expect(await runRow(run.id)).toMatchObject({ worker_failure_code: 'BLENDER_UNAVAILABLE', worker_tries: 2 });
    expect((await versionRow(versionId)).status).toBe('RENDERING');
    // The run has its answer: its deadline is its own again and is not moved.
    expect((await deadline(run.id)).passed).toBe(false);
  });

  it('photo-model-scan: a raw file that is not there gives the try back and writes no verdict on the scan', async () => {
    const productId = await product();
    const assetId = await scan(productId);
    const run = await waitingRun('SCAN_MEASURE', { productId, scanAssetId: assetId });
    const { deps, reads } = fakes();
    expect(await handlePhotoModelJob({ type: 'photo-model-scan', runId: run.id, wait: WAIT, tries: 1 }, log, deps)).toMatchObject({ status: 'NO_RESULT', reason: 'SCAN_FILE_MISSING' });
    expect(reads).toEqual([`asset:${rawKeyOf(productId, assetId)}`]);
    expect(await runRow(run.id)).toMatchObject({ scan_measure: null, worker_failure_code: null, worker_result_at: null });
    expect((await deadline(run.id)).passed).toBe(true);
  });
});
