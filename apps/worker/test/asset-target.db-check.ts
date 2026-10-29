import { randomUUID, createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type * as WorkerDb from '../src/db.js';

const runId = randomUUID();
const productIds = [randomUUID(), randomUUID()];
const assetIds = [randomUUID(), randomUUID(), randomUUID()];
const productA = productIds[0]!;
const productB = productIds[1]!;
const assetA1 = assetIds[0]!;
const assetA2 = assetIds[1]!;
const assetB = assetIds[2]!;
const workerApplication = `cv2-03b1-${runId}`;
const evidencePath = `/tmp/cv2-03b1-db-evidence-${runId}.json`;
const preservedTables = ['products', 'categories', 'vendor_profiles', 'product_images', 'product_variants', 'assets_3d', 'bundle_members'] as const;
let db: pg.Client | undefined;
let worker: typeof WorkerDb | undefined;
let baseline: Record<string, string> | undefined;
let setupAttempted = false;
let connected = false;

async function fingerprints(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const table of preservedTables) {
    const ids = table === 'products' ? productIds : table === 'assets_3d' ? assetIds : [];
    // Closed identifiers, excluding only this run's prechecked UUIDs. No existing row payloads logged.
    const rows = await db!.query<{ fingerprint: string }>(`SELECT
      md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY id)::text, '[]')) AS fingerprint
      FROM "${table}" t WHERE NOT (id = ANY($1::text[]))`, [ids]);
    result[table] = rows.rows[0]!.fingerprint;
  }
  return result;
}

async function fixtureSnapshot() {
  const result: Record<string, string> = {};
  for (const table of ['products', 'assets_3d'] as const) {
    const ids = table === 'products' ? productIds : assetIds;
    const rows = await db!.query(`SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY id)::text) AS fingerprint
      FROM "${table}" t WHERE id = ANY($1::text[])`, [ids]);
    result[table] = rows.rows[0]!.fingerprint;
  }
  return result;
}

async function flags(productId: string) {
  return (await db!.query<{ id: string; is_current: boolean }>(
    'SELECT id, is_current FROM assets_3d WHERE product_id = $1 ORDER BY id', [productId],
  )).rows;
}

async function cleanupFixtures() {
  if (!connected || !setupAttempted) return;
  await db!.query('BEGIN');
  try {
    await db!.query('DELETE FROM assets_3d WHERE id = ANY($1::text[]) AND product_id = ANY($2::text[])', [assetIds, productIds]);
    await db!.query('DELETE FROM products WHERE id = ANY($1::text[]) AND slug = ANY($2::text[])', [productIds, productIds.map(id => `cv2-03b1-${id}`)]);
    await db!.query('COMMIT');
  } catch (error) { await db!.query('ROLLBACK'); throw error; }
  const productsGone = (await db!.query('SELECT id FROM products WHERE id = ANY($1::text[])', [productIds])).rowCount === 0;
  const assetsGone = (await db!.query('SELECT id FROM assets_3d WHERE id = ANY($1::text[])', [assetIds])).rowCount === 0;
  const after = await fingerprints();
  writeFileSync(evidencePath, JSON.stringify({
    database: 'keyif_catalog_e2e', schema: 'public', runId,
    before: baseline, after, fixtureProductsRemoved: productsGone, fixtureAssetsRemoved: assetsGone,
  }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  expect(productsGone).toBe(true);
  expect(assetsGone).toBe(true);
  expect(after).toEqual(baseline);
  console.info(`Fixture cleanup and existing-data evidence: ${evidencePath}`);
}

describe('CV2-03b1 real OBJECT target/promotion safety', () => {
  beforeAll(async () => {
    if (process.env.CV2_WORKER_DB_REVIEWED !== '1') throw new Error('Requires orchestrator-reviewed CV2_WORKER_DB_REVIEWED=1');
    loadEnv({ path: [fileURLToPath(new URL('../.env', import.meta.url)), fileURLToPath(new URL('../../../.env', import.meta.url))], quiet: true });
    let url: URL;
    try { url = new URL(process.env.DATABASE_URL ?? ''); }
    catch { throw new Error('Invalid database connection configuration'); }
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Local database host required');
    url.pathname = '/keyif_catalog_e2e';
    url.search = '';
    // Force isolation before dynamically importing worker db/config. No storage/queue code is imported.
    Object.assign(process.env, {
      DATABASE_URL: url.href, NODE_ENV: 'test', PGAPPNAME: workerApplication,
      REDIS_URL: 'redis://localhost:6379/6', S3_ENDPOINT: 'http://localhost:9000',
      S3_BUCKET: 'keyif-catalog', ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog', BLENDER_MODE: 'off',
    });
    process.env.S3_ACCESS_KEY_ID ??= 'unused-db-check';
    process.env.S3_SECRET_ACCESS_KEY ??= 'unused-db-check';
    db = new pg.Client({ connectionString: url.href, application_name: `${workerApplication}-probe` });
    await db.connect();
    connected = true;
    expect((await db.query('SELECT current_database() AS name, current_schema() AS schema')).rows)
      .toEqual([{ name: 'keyif_catalog_e2e', schema: 'public' }]);
    // CV2-03r: the integrity constraints of the incremental surface migration (dims, commercial shape, no SURFACE bundle).
    const gate = await db.query(`SELECT conname, convalidated FROM pg_constraint WHERE conrelid = 'public.products'::regclass
      AND conname IN ('products_dims_positive_finite','products_surface_commercial','products_surface_not_bundle') ORDER BY conname`);
    expect(gate.rows).toEqual([{ conname: 'products_dims_positive_finite', convalidated: true }, { conname: 'products_surface_commercial', convalidated: true }, { conname: 'products_surface_not_bundle', convalidated: true }]);
    const column = await db.query(`SELECT is_nullable, column_default, udt_schema, udt_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'kind'`);
    expect(column.rows).toEqual([{ is_nullable: 'NO', column_default: `'OBJECT'::"ProductKind"`, udt_schema: 'public', udt_name: 'ProductKind' }]);
    const migration = '20261027213000_surface_integrity_on_specs';
    const sql = readFileSync(new URL(`../../api/prisma/migrations/${migration}/migration.sql`, import.meta.url), 'utf8');
    const history = await db.query('SELECT checksum, finished_at, rolled_back_at FROM _prisma_migrations WHERE migration_name = $1', [migration]);
    expect(history.rows).toHaveLength(1);
    expect(history.rows[0].checksum).toBe(createHash('sha256').update(sql).digest('hex'));
    expect(history.rows[0].finished_at).not.toBeNull();
    expect(history.rows[0].rolled_back_at).toBeNull();
    const references = await db.query('SELECT vendor_id, category_id FROM products ORDER BY id LIMIT 1');
    expect(references.rowCount).toBe(1);
    expect((await db.query('SELECT id FROM products WHERE id = ANY($1::text[])', [productIds])).rowCount).toBe(0);
    expect((await db.query('SELECT id FROM assets_3d WHERE id = ANY($1::text[])', [assetIds])).rowCount).toBe(0);
    baseline = await fingerprints();
    worker = await import('../src/db.js');
    // Committed setup is required because promoteAsset uses independent pool transactions.
    setupAttempted = true;
    await db.query('BEGIN');
    try {
      for (const [index, id] of productIds.entries()) {
        await db.query(`INSERT INTO products
          (id, vendor_id, category_id, name, slug, price, width, depth, height, kind, status, updated_at)
          VALUES ($1, $2, $3, 'CV2-03b1 fixture', $4, 12, 1, 0.5, 0.5, 'OBJECT', $5, now())`,
        [id, references.rows[0].vendor_id, references.rows[0].category_id, `cv2-03b1-${id}`, index === 0 ? 'DRAFT' : 'INACTIVE']);
      }
      for (const [index, id] of assetIds.entries()) {
        await db.query(`INSERT INTO assets_3d
          (id, product_id, tier, source_format, status, is_current, created_at, updated_at)
          VALUES ($1, $2, 'TIER2_PARAMETRIC', 'GENERATED', $3, $4, now(), now())`,
        [id, index === 2 ? productB : productA, index === 1 ? 'PENDING' : 'VALIDATED', index !== 1]);
      }
      await db.query('COMMIT');
    } catch (error) { await db.query('ROLLBACK'); throw error; }
  });

  afterAll(async () => {
    try {
      // Drain/close helper connections before exact fixture cleanup, including failed setup/tests.
      await worker?.pool.end();
    } finally {
      try {
        await cleanupFixtures();
      } finally { if (connected) await db!.end(); }
    }
  });

  it('accepts stored OBJECT tuples, including an inactive parent without a new status policy', async () => {
    const before = await fixtureSnapshot();
    await expect(worker!.assertObjectAssetTarget(assetA1, productA)).resolves.toBeUndefined();
    await expect(worker!.assertObjectAssetTarget(assetB, productB)).resolves.toBeUndefined();
    expect(await fixtureSnapshot()).toEqual(before);
  });

  it('rejects real A/B mismatch and missing targets with unchanged fixture rows/flags', async () => {
    const before = await fixtureSnapshot();
    for (const [asset, product] of [
      [assetA1, productB], [assetB, productA], [randomUUID(), productA], [assetA1, randomUUID()],
    ]) {
      for (const operation of [worker!.assertObjectAssetTarget, worker!.promoteAsset]) {
        await expect(operation(asset!, product!)).rejects.toMatchObject({ code: 'ASSET_TARGET_INVALID' });
        expect(await fixtureSnapshot()).toEqual(before);
      }
    }
  });

  it('promotes only the verified fixture parent without altering other product flags or statuses', async () => {
    const otherBefore = await flags(productB);
    const statusesBefore = (await db!.query('SELECT id, status FROM assets_3d WHERE id = ANY($1::text[]) ORDER BY id', [assetIds])).rows;
    // Existing promotion has no extra status eligibility filter: a pending fixture is allowed.
    await worker!.promoteAsset(assetA2, productA);
    expect(await flags(productA)).toEqual(
      [assetA1, assetA2].sort().map(id => ({ id, is_current: id === assetA2 })),
    );
    expect(await flags(productB)).toEqual(otherBefore);
    expect((await db!.query('SELECT id, status FROM assets_3d WHERE id = ANY($1::text[]) ORDER BY id', [assetIds])).rows).toEqual(statusesBefore);
  });

  it('serializes two worker promotions on independent connections without an asset-first deadlock', async () => {
    const otherBefore = await flags(productB);
    await db!.query('BEGIN');
    await db!.query('SELECT id FROM products WHERE id = $1 FOR UPDATE', [productA]);
    // Hold the product row so both real worker connections must reach its lock concurrently.
    const pending = Promise.allSettled([
      worker!.promoteAsset(assetA1, productA), worker!.promoteAsset(assetA2, productA),
    ]);
    let outcomes: Awaited<typeof pending>;
    try {
      await expect.poll(async () => {
        // pg_stat_activity snapshots can otherwise stay cached inside the blocking transaction.
        await db!.query('SELECT pg_stat_clear_snapshot()');
        return (await db!.query(`SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE application_name = $1 AND wait_event_type = 'Lock'`, [workerApplication])).rows[0].count;
      }, { timeout: 5000, interval: 25 }).toBe(2);
    } finally {
      await db!.query('ROLLBACK');
      outcomes = await pending;
    }
    expect(outcomes.map(outcome => outcome.status)).toEqual(['fulfilled', 'fulfilled']);
    const current = (await flags(productA)).filter(row => row.is_current);
    expect(current).toHaveLength(1);
    expect([assetA1, assetA2]).toContain(current[0]!.id);
    expect(await flags(productB)).toEqual(otherBefore);
  });
});
