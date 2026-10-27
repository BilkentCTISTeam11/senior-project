/** REVIEW GATED. Real handlers/worker and SQL only; no HTTP auth, storage, upload or conversion. */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service';
import { AuditService } from '../src/audit/audit.service';
import { TenantService } from '../src/tenancy/tenant.service';
import { VendorAssetsController } from '../src/assets/vendor-assets.controller';
import { AdminAssetsController } from '../src/admin/admin-assets.controller';
import { AdminModelRequestsController } from '../src/admin/admin-model-requests.controller';
import type { AppConfigService } from '../src/config/app-config.service';
import type { StorageService } from '../src/storage/storage.service';
import type { AuthUser } from '../src/auth/auth.types';
import type { Request } from 'express';
import type { Queue } from 'bullmq';
import type { AssetJob } from '@keyif/jobs';

interface WorkerDb {
  pool: pg.Pool;
  promoteAsset: (assetId: string, productId: string) => Promise<void>;
}
const runId = randomUUID();
const actorId = randomUUID(); // No user row/FK is needed by the audit actor or reviewed_by_id.
const admin = { id: actorId } as AuthUser;
const application = `cv2-c2-${runId}`;
const evidencePath = `/tmp/cv2-03b3c2-evidence-${runId}.json`;
const ids = { products: [] as string[], assets: [] as string[], requests: [] as string[] };
const preserved = ['products', 'categories', 'vendor_profiles', 'product_images', 'product_variants', 'assets_3d', 'bundle_members', 'model_requests', 'users', 'admin_audit_logs', 'tenant_access_logs'] as const;
let observer: pg.Client;
let gate: pg.Client;
let connected = false;
let gateConnected = false;
let setupAttempted = false;
const apiPools: PrismaService[] = [];
let worker: WorkerDb | undefined;
let vendorId: string;
let categoryId: string;
let baseline: Record<string, string> | undefined;
let beforeReferences: Record<string, string> | undefined;
const lockSettings: unknown[] = [];
const outcomes: unknown[] = [];
const storageEvents: { operation: string; key: string }[] = [];
const queueEvents: { name: string; assetId: string }[] = [];
const storage = {
  newKey: () => `cv2-03b3c2/${runId}/${randomUUID()}.glb`,
  put: async (key: string) => { storageEvents.push({ operation: 'put', key }); },
  delete: async (key: string) => { storageEvents.push({ operation: 'delete', key }); },
};
const queue = { add: async (name: string, job: AssetJob) => { queueEvents.push({ name, assetId: job.assetId }); } };
const file = { buffer: Buffer.from('glTF-c2-recording-stub'), size: 22, originalname: 'probe.glb' } as Express.Multer.File;
const req = { method: 'POST', originalUrl: '/reviewed-db-check' } as Request;
let approvals: AdminAssetsController;
let vendor: VendorAssetsController;
let delivery: AdminModelRequestsController;

async function fingerprints(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const table of preserved) {
    const exclude = table === 'products' ? ids.products : table === 'assets_3d' ? ids.assets : table === 'model_requests' ? ids.requests : [];
    // Identifiers are a closed literal list; no existing row contents leave PostgreSQL.
    const query = table === 'admin_audit_logs'
      ? `SELECT md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY id)::text, '[]')) AS value FROM "${table}" t WHERE NOT (actor_id = $1 AND target_id = ANY($2::text[]))`
      : `SELECT md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY id)::text, '[]')) AS value FROM "${table}" t WHERE NOT (id = ANY($1::text[]))`;
    result[table] = (await observer.query(query, table === 'admin_audit_logs' ? [actorId, [...ids.assets, ...ids.requests]] : [exclude])).rows[0].value;
  }
  return result;
}
async function referenceFingerprints() {
  return (await observer.query(`SELECT
    (SELECT md5(to_jsonb(v)::text) FROM vendor_profiles v WHERE id = $1) AS vendor,
    (SELECT md5(to_jsonb(c)::text) FROM categories c WHERE id = $2) AS category`, [vendorId, categoryId])).rows[0] as Record<string, string>;
}
async function flags(productId: string) {
  return (await observer.query('SELECT id, is_current FROM assets_3d WHERE product_id = $1 ORDER BY id', [productId])).rows;
}
async function current(productId: string, target: string) {
  expect((await flags(productId)).filter(row => row.is_current).map(row => row.id)).toEqual([target]);
}
async function product() {
  const id = randomUUID();
  expect((await observer.query('SELECT id FROM products WHERE id=$1', [id])).rowCount).toBe(0);
  ids.products.push(id);
  await observer.query(`INSERT INTO products(id,vendor_id,category_id,name,slug,price,width,depth,height,kind,status,updated_at)
    VALUES ($1,$2,$3,'CV2 c2 fixture',$4,1,1,1,1,'OBJECT','DRAFT',now())`, [id, vendorId, categoryId, `cv2-c2-${id}`]);
  return id;
}
async function asset(productId: string, status: 'ADMIN_REVIEW' | 'VALIDATED' | 'PENDING', isCurrent = false) {
  const id = randomUUID();
  expect((await observer.query('SELECT id FROM assets_3d WHERE id=$1', [id])).rowCount).toBe(0);
  ids.assets.push(id);
  await observer.query(`INSERT INTO assets_3d(id,product_id,tier,source_format,status,is_current,version,updated_at)
    VALUES ($1,$2,'TIER1_TEAM','GLB',$3,$4,1,now())`, [id, productId, status, isCurrent]);
  return id;
}
async function request(productId: string, deliveredAssetId: string | null = null) {
  const id = randomUUID();
  expect((await observer.query('SELECT id FROM model_requests WHERE id=$1', [id])).rowCount).toBe(0);
  ids.requests.push(id);
  await observer.query(`INSERT INTO model_requests(id,product_id,vendor_id,status,photos,delivered_asset_id,updated_at)
    VALUES ($1,$2,$3,'IN_PROGRESS','[]'::jsonb,$4,now())`, [id, productId, vendorId, deliveredAssetId]);
  return id;
}
async function trackDelivery(id: string) {
  const result = await delivery.deliver(id, file, admin);
  // Record response identity immediately; fixture product cascade is a backstop if a call rejects later.
  ids.assets.push(result.asset.id);
  return result;
}
type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };
const capture = async (operation: () => Promise<unknown>): Promise<Outcome> => {
  try { return { ok: true, value: await operation() }; }
  catch (error) { return { ok: false, error }; }
};
function success(outcome: Outcome) { expect(outcome.ok).toBe(true); }
function conflict(outcome: Outcome, code: string) {
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) expect(outcome.error).toMatchObject({ status: 409, response: { code } });
}
function summarize(outcome: Outcome) {
  if (outcome.ok) return { ok: true };
  const error = outcome.error as { code?: string; status?: number; response?: { code?: string } };
  return { ok: false, status: error.status, code: error.response?.code ?? error.code };
}
/** Start in FIFO order while each actual path waits on the same held product, not a generic SQL stand-in. */
async function overlap(label: string, productId: string, actors: (() => Promise<unknown>)[]): Promise<Outcome[]> {
  await gate.query('BEGIN');
  await gate.query('SELECT id FROM products WHERE id = $1 FOR UPDATE', [productId]);
  const gatePid = (await gate.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
  const started = Date.now();
  const pending: Promise<Outcome>[] = [];
  const waits: { pid: number; blockers: number[] }[][] = [];
  let failure: unknown;
  let heldMilliseconds: number;
  try {
    for (const actor of actors) {
      pending.push(capture(actor));
      // Observer is autocommit, so pg_stat_activity snapshots are fresh.
      let count = 0;
      do {
        // Later FIFO waiters may report a preceding waiter as their soft blocker. Follow
        // those edges to the gate instead of requiring every waiter to name it directly.
        const blocked = await observer.query<{ pid: number; blockers: number[] }>(`
          SELECT a.pid, pg_blocking_pids(a.pid) AS blockers FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.wait_event_type = 'Lock' AND EXISTS (
            WITH RECURSIVE chain(pid) AS (
              SELECT unnest(pg_blocking_pids(a.pid))
              UNION
              SELECT b.pid FROM chain c CROSS JOIN LATERAL unnest(pg_blocking_pids(c.pid)) b(pid)
            ) SELECT 1 FROM chain WHERE pid = $2::int
          )`, [application, gatePid]);
        count = blocked.rows.length;
        if (count === pending.length) waits.push(blocked.rows);
        if (count === pending.length) break;
        if (Date.now() - started >= 1400) throw new Error('Deterministic product gate exceeded 1400ms');
        await new Promise(resolve => setTimeout(resolve, 15));
      } while (count !== pending.length);
    }
  } catch (error) { failure = error; }
  finally { heldMilliseconds = Date.now() - started; await gate.query('ROLLBACK'); }
  const results = await Promise.all(pending);
  outcomes.push({ label, gatePid, waits, gateMilliseconds: heldMilliseconds, results: results.map(summarize) });
  if (failure) throw failure;
  if (heldMilliseconds > 1500) throw new Error('Product gate held longer than 1500ms');
  return results;
}

beforeAll(async () => {
  if (process.env.CV2_PROMOTION_DB_REVIEWED !== '1') throw new Error('STOP: requires orchestrator-reviewed CV2_PROMOTION_DB_REVIEWED=1');
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost', '127.0.0.1'].includes(url.hostname) || url.port !== '5432' || url.hash !== '' || url.pathname !== '/keyif_catalog_e2e') throw new Error('Only localhost keyif_catalog_e2e is allowed');
  for (const [key, value] of url.searchParams) if (key !== 'schema' || value !== 'public') throw new Error('Only schema=public is allowed');
  // Before PrismaPg constructors or worker pool creation. No AppModule/Redis/mail.
  Object.assign(process.env, {
    DATABASE_URL: url.href, PGOPTIONS: '-c lock_timeout=3000 -c search_path=public', PGAPPNAME: application,
    NODE_ENV: 'test', REDIS_URL: 'redis://localhost:6379/6', S3_ENDPOINT: 'http://localhost:9000',
    S3_BUCKET: 'keyif-catalog', ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog', BLENDER_MODE: 'off', LOG_LEVEL: 'error',
    S3_ACCESS_KEY_ID: 'unused-db-probe', S3_SECRET_ACCESS_KEY: 'unused-db-probe',
  });
  observer = new pg.Client({ connectionString: url.href, application_name: `${application}-observer` });
  await observer.connect(); connected = true;
  expect((await observer.query('SELECT current_database() AS db, current_schema() AS schema')).rows).toEqual([{ db: 'keyif_catalog_e2e', schema: 'public' }]);
  // CV2-03c replaced the closed OBJECT-only gate: the replacement constraints must be in force and validated.
  expect((await observer.query(`SELECT conname, convalidated FROM pg_constraint WHERE conrelid='public.products'::regclass
    AND conname IN ('products_kind_admission','products_kind_shape','products_surface_commercial','products_surface_publication_closed') ORDER BY conname`)).rows)
    .toEqual([{ conname: 'products_kind_shape', convalidated: true }, { conname: 'products_surface_commercial', convalidated: true }, { conname: 'products_surface_publication_closed', convalidated: true }]);
  expect((await observer.query('SELECT id FROM users WHERE id = $1', [actorId])).rowCount).toBe(0);
  expect((await observer.query('SELECT id FROM admin_audit_logs WHERE actor_id = $1', [actorId])).rowCount).toBe(0);
  const references = (await observer.query('SELECT vendor_id,category_id FROM products ORDER BY id LIMIT 1')).rows[0];
  if (!references) throw new Error('Needs one existing reference product; no seed/reset is performed');
  vendorId = references.vendor_id; categoryId = references.category_id;
  baseline = await fingerprints(); beforeReferences = await referenceFingerprints();
  const config = { get: () => url.href, isProduction: false } as unknown as AppConfigService;
  for (let i = 0; i < 3; i++) {
    const prisma = new PrismaService(config); apiPools.push(prisma); await prisma.$connect();
    const settings = await prisma.$transaction(async tx => {
      const identity = await tx.$queryRawUnsafe<{ db: string; schema: string }[]>('SELECT current_database() AS db, current_schema() AS schema');
      expect(identity).toEqual([{ db: 'keyif_catalog_e2e', schema: 'public' }]);
      return { identity,
        lock: await tx.$queryRawUnsafe<{ lock_timeout: string }[]>('SHOW lock_timeout'),
        deadlock: await tx.$queryRawUnsafe<{ deadlock_timeout: string }[]>('SHOW deadlock_timeout'),
        isolation: await tx.$queryRawUnsafe<{ transaction_isolation: string }[]>('SHOW transaction_isolation'),
      };
    });
    lockSettings.push({ pool: `api-${i}`, ...settings });
    expect(settings.lock[0]?.lock_timeout).toBe('3s');
    expect(settings.isolation[0]?.transaction_isolation).toBe('read committed');
    // Compare in SQL to support either s or ms display units.
    expect(await prisma.$queryRawUnsafe("SELECT current_setting('lock_timeout')::interval > current_setting('deadlock_timeout')::interval AS ok")).toEqual([{ ok: true }]);
  }
  const workerModule = resolve(__dirname, '../../worker/src/db.ts');
  worker = await import(workerModule) as WorkerDb;
  const workerSettings = await worker.pool.query('SELECT current_database() AS db, current_schema() AS schema, current_setting(\'lock_timeout\') AS lock_timeout, current_setting(\'deadlock_timeout\') AS deadlock_timeout, current_setting(\'lock_timeout\')::interval > current_setting(\'deadlock_timeout\')::interval AS bounded');
  lockSettings.push({ pool: 'worker', ...workerSettings.rows[0] });
  expect(workerSettings.rows[0]).toMatchObject({ db: 'keyif_catalog_e2e', schema: 'public', lock_timeout: '3s', bounded: true });
  gate = new pg.Client({ connectionString: url.href, application_name: `${application}-gate` });
  await gate.connect(); gateConnected = true;
  const storageStub = storage as unknown as StorageService;
  approvals = new AdminAssetsController(apiPools[0]!, new AuditService(apiPools[0]!), storageStub);
  vendor = new VendorAssetsController(apiPools[1]!, new TenantService(apiPools[1]!), storageStub, config, queue as unknown as Queue<AssetJob>, new AuditService(apiPools[1]!));
  delivery = new AdminModelRequestsController(apiPools[2]!, new AuditService(apiPools[2]!), storageStub, queue as unknown as Queue<AssetJob>);
  setupAttempted = true;
});

afterAll(async () => {
  const errors: string[] = [];
  try { if (gateConnected) await gate.query('ROLLBACK'); } catch { errors.push('gate rollback'); }
  try { await worker?.pool.end(); } catch { errors.push('worker close'); }
  for (const prisma of apiPools) { try { await prisma.$disconnect(); } catch { errors.push('Prisma close'); } }
  if (gateConnected) { try { await gate.end(); } catch { errors.push('gate close'); } }
  let after: Record<string, string> | undefined;
  let afterReferences: Record<string, string> | undefined;
  let remaining: unknown;
  try {
    if (connected && setupAttempted) {
      // Discover only cascade-owned delivery rows if a response was lost after commit.
      const owned = await observer.query('SELECT id FROM assets_3d WHERE product_id = ANY($1::text[])', [ids.products]);
      for (const row of owned.rows) if (!ids.assets.includes(row.id)) ids.assets.push(row.id);
      await observer.query('BEGIN');
      try {
        await observer.query("SET LOCAL keyif.audit_maintenance = 'on'");
        await observer.query('DELETE FROM admin_audit_logs WHERE actor_id=$1 AND target_id=ANY($2::text[])', [actorId, [...ids.assets, ...ids.requests]]);
        await observer.query('DELETE FROM model_requests WHERE id=ANY($1::text[]) AND product_id=ANY($2::text[])', [ids.requests, ids.products]);
        await observer.query('DELETE FROM assets_3d WHERE id=ANY($1::text[]) AND product_id=ANY($2::text[])', [ids.assets, ids.products]);
        await observer.query('DELETE FROM products WHERE id=ANY($1::text[]) AND slug=ANY($2::text[])', [ids.products, ids.products.map(id => `cv2-c2-${id}`)]);
        await observer.query('COMMIT');
      } catch (error) { await observer.query('ROLLBACK'); throw error; }
      remaining = (await observer.query(`SELECT
        (SELECT count(*)::int FROM products WHERE id=ANY($1::text[])) AS products,
        (SELECT count(*)::int FROM assets_3d WHERE id=ANY($2::text[])) AS assets,
        (SELECT count(*)::int FROM model_requests WHERE id=ANY($3::text[])) AS requests,
        (SELECT count(*)::int FROM admin_audit_logs WHERE actor_id=$4 AND target_id=ANY($5::text[])) AS audits`,
      [ids.products, ids.assets, ids.requests, actorId, [...ids.assets, ...ids.requests]])).rows[0];
      after = await fingerprints(); afterReferences = await referenceFingerprints();
      expect(remaining).toEqual({ products: 0, assets: 0, requests: 0, audits: 0 });
      expect(after).toEqual(baseline); expect(afterReferences).toEqual(beforeReferences);
      expect((await observer.query(`SELECT conname, convalidated FROM pg_constraint WHERE conrelid='public.products'::regclass AND conname IN ('products_kind_shape','products_surface_commercial','products_surface_publication_closed') ORDER BY conname`)).rows)
        .toEqual([{ conname: 'products_kind_shape', convalidated: true }, { conname: 'products_surface_commercial', convalidated: true }, { conname: 'products_surface_publication_closed', convalidated: true }]);
    }
  } catch (error) { errors.push(error instanceof Error ? error.message : 'cleanup failure'); }
  finally {
    if (connected) {
      await observer.end();
      writeFileSync(evidencePath, JSON.stringify({
        runId, database: 'keyif_catalog_e2e', schema: 'public', ids, actorId, references: { vendorId, categoryId }, lockSettings,
        outcomes, storageEvents, queueEvents, baseline, after, beforeReferences, afterReferences, remaining, errors,
        limits: 'No HTTP auth, real storage, conversion, Redis, mail or lifecycle/version certification.',
      }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      console.info(`Promotion check evidence: ${evidencePath}`);
    }
  }
  expect(errors).toEqual([]);
});

describe('reviewed real promotion/delivery lock protocol', () => {
  it('1: same-asset concurrent approval has one winner and the existing conflict', async () => {
    const p = await product(); const a = await asset(p, 'ADMIN_REVIEW');
    const results = await overlap('1 same target', p, [() => approvals.approve(a, admin), () => approvals.approve(a, admin)]);
    success(results[0]!); conflict(results[1]!, 'ASSET_NOT_IN_REVIEW'); await current(p, a);
  });
  it('2: approve → vendor → worker succeeds with only the last-started target current', async () => {
    const p = await product(); const a = await asset(p, 'ADMIN_REVIEW');
    const b = await asset(p, 'VALIDATED'); const c = await asset(p, 'PENDING');
    const results = await overlap('2 mixed promoters', p, [() => approvals.approve(a, admin), () => vendor.makeCurrent(vendorId, p, b, admin, req), () => worker!.promoteAsset(c, p)]);
    results.forEach(success); await current(p, c);
  });
  it('3: cross-product vendor asset and mismatched approval request reject without flag changes', async () => {
    const p = await product(); const q = await product();
    const a = await asset(p, 'ADMIN_REVIEW', false); const sibling = await asset(p, 'VALIDATED', true); const b = await asset(q, 'VALIDATED', true);
    const before = [await flags(p), await flags(q)];
    await expect(vendor.makeCurrent(vendorId, p, b, admin, req)).rejects.toMatchObject({ status: 400, response: { code: 'ASSET_NOT_VALIDATED' } });
    await current(p, sibling);
    const r = await request(q, a);
    await expect(approvals.approve(a, admin)).rejects.toMatchObject({ status: 404, response: { code: 'NOT_FOUND', message: 'Asset not found.' } });
    expect([await flags(p), await flags(q)]).toEqual(before);
    await current(p, sibling);
    expect((await observer.query('SELECT status FROM model_requests WHERE id=$1', [r])).rows[0].status).toBe('IN_PROGRESS');
    expect((await observer.query('SELECT status FROM assets_3d WHERE id=$1', [a])).rows[0].status).toBe('ADMIN_REVIEW');
    outcomes.push({ label: '3 tuple mismatch', vendor: '400 ASSET_NOT_VALIDATED', approve: '404 NOT_FOUND', flagsUnchanged: true, unsupported: 'unit-only: admission remains closed' });
  });
  it('4: approval completes only its same-product linked request', async () => {
    const p = await product(); const a = await asset(p, 'ADMIN_REVIEW'); const r = await request(p, a); const other = await request(p);
    await approvals.approve(a, admin); await current(p, a);
    const rows = (await observer.query('SELECT id,status FROM model_requests WHERE id=ANY($1::text[])', [[r, other]])).rows;
    expect(rows.find(row => row.id === r).status).toBe('DELIVERED'); expect(rows.find(row => row.id === other).status).toBe('IN_PROGRESS');
    outcomes.push({ label: '4 same-product request', delivered: r, untouched: other });
  });
  it.each(['approve-first', 'deliver-first'])('5: linked request overlap %s has only documented outcomes', async order => {
    const p = await product(); const a = await asset(p, 'ADMIN_REVIEW'); const r = await request(p, a);
    const approve = () => approvals.approve(a, admin); const deliver = () => trackDelivery(r);
    const storageStart = storageEvents.length; const queueStart = queueEvents.length;
    const result = await overlap(`5 ${order}`, p, order === 'approve-first' ? [approve, deliver] : [deliver, approve]);
    if (order === 'approve-first') { success(result[0]!); conflict(result[1]!, 'REQUEST_TRANSITION'); }
    else { conflict(result[0]!, 'DELIVERY_IN_PROGRESS'); success(result[1]!); }
    await current(p, a);
    expect((await observer.query('SELECT status FROM model_requests WHERE id=$1', [r])).rows[0].status).toBe('DELIVERED');
    const events = storageEvents.slice(storageStart);
    expect(events).toHaveLength(2);
    expect(events).toEqual([
      { operation: 'put', key: events[0]!.key },
      { operation: 'delete', key: events[0]!.key },
    ]);
    expect(queueEvents.slice(queueStart)).toEqual([]);
  });
  it('5b: delivery on second open request and approval both succeed', async () => {
    const p = await product(); const a = await asset(p, 'ADMIN_REVIEW'); const r1 = await request(p, a); const r2 = await request(p);
    const result = await overlap('5b second request', p, [() => approvals.approve(a, admin), () => trackDelivery(r2)]);
    result.forEach(success); await current(p, a);
    const rows = (await observer.query('SELECT id,status,delivered_asset_id FROM model_requests WHERE id=ANY($1::text[])', [[r1, r2]])).rows;
    expect(rows.find(row => row.id === r1).status).toBe('DELIVERED'); expect(rows.find(row => row.id === r2).status).toBe('IN_PROGRESS');
    expect(ids.assets).toContain(rows.find(row => row.id === r2).delivered_asset_id);
  });
  it('6: real-SQL delivery happy path preserves response, queue and request association', async () => {
    const p = await product(); const r = await request(p); const result = await trackDelivery(r);
    expect(result.request).toEqual({ id: r, status: 'IN_PROGRESS', deliveredAssetId: result.asset.id });
    expect(result.asset).toMatchObject({ productId: p, status: 'PENDING', tier: 'TIER1_TEAM' });
    expect(queueEvents.at(-1)?.assetId).toBe(result.asset.id);
    expect((await observer.query('SELECT delivered_asset_id FROM model_requests WHERE id=$1', [r])).rows[0].delivered_asset_id).toBe(result.asset.id);
    outcomes.push({ label: '6 delivery happy', request: r, asset: result.asset.id });
  });
});
