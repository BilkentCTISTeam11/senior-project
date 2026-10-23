import { randomUUID, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { config as loadEnv } from 'dotenv';
import { Client, type DatabaseError } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const migration = '20261023080000_product_kind_foundation';
const migrationRoot = resolve(__dirname, '../prisma/migrations');
const migrationSql = readFileSync(resolve(migrationRoot, migration, 'migration.sql'), 'utf8');
const expectedChecksum = createHash('sha256').update(migrationSql).digest('hex');
const preservedTables = ['products', 'categories', 'vendor_profiles', 'product_images', 'product_variants', 'assets_3d', 'bundle_members'] as const;
let db: Client;
let prisma: PrismaClient | undefined;
let connected = false;
let baseline: Record<string, string> | undefined;
let sample: { id: string; vendor_id: string; category_id: string };

async function fingerprints(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const table of preservedTables) {
    // Table names are a closed literal list. The new kind is checked separately for every row.
    const row = await db.query<{ fingerprint: string }>(
      `SELECT md5(COALESCE(jsonb_agg(${table === 'products' ? "to_jsonb(t) - 'kind'" : 'to_jsonb(t)'} ORDER BY id)::text, '[]')) AS fingerprint FROM "${table}" t`,
    );
    result[table] = row.rows[0]!.fingerprint;
  }
  return result;
}

async function verifyDeployedHistory() {
  const deployed = await db.query(`SELECT checksum, started_at, finished_at, rolled_back_at, applied_steps_count
    FROM _prisma_migrations WHERE migration_name = $1`, [migration]);
  expect(deployed.rows).toHaveLength(1);
  expect(deployed.rows[0].checksum).toBe(expectedChecksum);
  expect(deployed.rows[0].started_at).not.toBeNull();
  expect(deployed.rows[0].finished_at).not.toBeNull();
  expect(deployed.rows[0].rolled_back_at).toBeNull();
  expect(deployed.rows[0].applied_steps_count).toBe(1);
}

async function verifyMetadata() {
  const kinds = await db.query('SELECT DISTINCT kind::text AS kind FROM public.products');
  expect(kinds.rows).toEqual([{ kind: 'OBJECT' }]);
  const enumLabels = await db.query(`SELECT e.enumlabel FROM pg_enum e
    JOIN pg_type t ON t.oid = e.enumtypid JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typname = 'ProductKind' ORDER BY e.enumsortorder`);
  expect(enumLabels.rows.map(row => row.enumlabel)).toEqual(['OBJECT', 'SURFACE']);
  const column = await db.query(`SELECT is_nullable, column_default, udt_schema, udt_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'kind'`);
  expect(column.rows[0]).toEqual({ is_nullable: 'NO', column_default: `'OBJECT'::"ProductKind"`, udt_schema: 'public', udt_name: 'ProductKind' });
  const check = await db.query(`SELECT convalidated, contype, pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE conrelid = 'public.products'::regclass AND conname = 'products_kind_admission'`);
  expect(check.rows).toEqual([{ convalidated: true, contype: 'c', definition: `CHECK ((kind = 'OBJECT'::"ProductKind"))` }]);
  const trigger = await db.query(`SELECT t.tgenabled, t.tgtype, t.tgqual IS NULL AS unconditional,
    t.tgattr::text AS columns, a.attnum::text AS kind_column, p.proname, n.nspname AS function_schema,
    pg_get_function_result(p.oid) AS return_type, l.lanname, p.prosrc
    FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
    JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang
    JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attname = 'kind'
    WHERE t.tgrelid = 'public.products'::regclass AND t.tgname = 'products_kind_immutable_trg' AND NOT t.tgisinternal`);
  expect(trigger.rows).toHaveLength(1);
  const actual = trigger.rows[0]!;
  expect(actual).toMatchObject({ tgenabled: 'O', tgtype: 19, unconditional: true,
    columns: actual.kind_column, proname: 'products_kind_immutable', function_schema: 'public',
    return_type: 'trigger', lanname: 'plpgsql' });
  const expectedBody = migrationSql.match(/RETURNS trigger AS \$\$([\s\S]*?)\$\$ LANGUAGE plpgsql;/)?.[1];
  expect(expectedBody).toBeDefined();
  expect(actual.prosrc.trim()).toBe(expectedBody!.trim());
}

async function productRow() {
  return (await db.query('SELECT to_jsonb(p) AS value FROM products p WHERE id = $1', [sample.id])).rows[0]!.value;
}

async function rejected(sql: string, values: unknown[], code: string, constraint?: string) {
  await db.query('SAVEPOINT rejected_kind');
  let error: DatabaseError | undefined;
  try {
    await db.query(sql, values);
  } catch (caught) {
    error = caught as DatabaseError;
  } finally {
    // Recover the aborted statement before making any further assertion/query.
    await db.query('ROLLBACK TO SAVEPOINT rejected_kind');
    await db.query('RELEASE SAVEPOINT rejected_kind');
  }
  expect(error?.code).toBe(code);
  if (constraint) expect(error?.constraint).toBe(constraint);
}

// Do not copy a vendor SKU: the source may have a case-insensitive unique vendor/SKU key.
const insertClone = `INSERT INTO products
  SELECT (jsonb_populate_record(NULL::products,
    to_jsonb(p) || jsonb_build_object('id', $1::text, 'slug', $2::text, 'kind', $3::text, 'status', 'DRAFT', 'sku', NULL))).*
  FROM products p WHERE p.id = $4`;

describe('CV2-03a real PostgreSQL migration and closed kind admission', () => {
  beforeAll(async () => {
    if (process.env.CV2_PRODUCT_KIND_DB_REVIEWED !== '1') {
      throw new Error('Requires orchestrator review and CV2_PRODUCT_KIND_DB_REVIEWED=1');
    }
    loadEnv({ path: [resolve(__dirname, '../.env'), resolve(__dirname, '../../../.env')], quiet: true });
    let url: URL;
    try {
      url = new URL(process.env.DATABASE_URL ?? '');
    } catch {
      // Do not attach the native URL error: its input field may contain credentials.
      throw new Error('Invalid database connection configuration');
    }
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Local database host required');
    // Never inherit the dev DB pathname or an arbitrary schema search path from .env.
    url.pathname = '/keyif_catalog_e2e';
    url.search = '';
    const connectionString = url.href;
    db = new Client({ connectionString });
    await db.connect();
    connected = true;
    const identity = await db.query('SELECT current_database() AS name, current_schema() AS schema');
    expect(identity.rows[0]).toEqual({ name: 'keyif_catalog_e2e', schema: 'public' });
    console.info('Verified local database: keyif_catalog_e2e, schema: public');
    const history = await db.query<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>(
      'SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations',
    );
    expect(history.rows.filter(row => !row.finished_at && !row.rolled_back_at)).toEqual([]);
    const applied = new Set(history.rows.filter(row => row.finished_at && !row.rolled_back_at).map(row => row.migration_name));
    const pending = readdirSync(migrationRoot, { withFileTypes: true }).filter(entry => entry.isDirectory() && !applied.has(entry.name)).map(entry => entry.name).sort();
    const targetHistory = history.rows.filter(row => row.migration_name === migration);
    const firstDeploy = !applied.has(migration);
    expect(pending).toEqual(firstDeploy ? [migration] : []);
    if (firstDeploy) {
      expect(targetHistory).toEqual([]);
      const collisions = await db.query(`SELECT
        to_regtype('"ProductKind"')::text AS kind_type,
        (SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'kind') AS kind_column,
        to_regprocedure('products_kind_immutable()')::text AS kind_function`);
      expect(collisions.rows[0]).toEqual({ kind_type: null, kind_column: null, kind_function: null });
    }
    const existing = await db.query('SELECT id, vendor_id, category_id FROM products ORDER BY id LIMIT 1');
    expect(existing.rowCount).toBe(1);
    sample = existing.rows[0];
    baseline = await fingerprints();
    if (firstDeploy) {
      const evidencePrefix = `/tmp/cv2-03a-first-deploy-${randomUUID()}`;
      const evidence = { mode: 'first-deploy', database: 'keyif_catalog_e2e', schema: 'public', migration, expectedChecksum };
      // Exclusive, uniquely named files preserve the real first-deploy evidence across later runs.
      writeFileSync(`${evidencePrefix}.before.json`, JSON.stringify({ ...evidence, capturedAt: new Date().toISOString(), fingerprints: baseline }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      console.info(`FIRST DEPLOY: pre-deploy evidence ${evidencePrefix}.before.json`);
      // The only persistent DB write: exactly one pending additive migration. No reset or retry.
      try {
        execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
          cwd: resolve(__dirname, '..'),
          env: { ...process.env, DATABASE_URL: connectionString },
          stdio: 'pipe',
          timeout: 45_000,
        });
      } catch {
        // Do not include captured Prisma output/connection details in Vitest failure reports.
        throw new Error('Catalogue E2E migrate deploy failed; inspect migration state before any retry. Output suppressed.');
      }
      const after = await fingerprints();
      const preservationMatches = isDeepStrictEqual(after, baseline);
      writeFileSync(`${evidencePrefix}.after.json`, JSON.stringify({ ...evidence, capturedAt: new Date().toISOString(), fingerprints: after, preservationMatches }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      console.info(`FIRST DEPLOY: post-deploy evidence ${evidencePrefix}.after.json`);
      // This assertion runs before metadata checks, Prisma construction or any fixture tests.
      expect(after).toEqual(baseline);
      console.info('FIRST DEPLOY: before/after preservation verified before fixtures');
    } else {
      console.info('REPEAT RUN: migration already applied; deploy skipped. This is NOT first-deploy preservation evidence.');
    }
    await verifyDeployedHistory();
    await verifyMetadata();
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }), log: [] });
  });

  afterAll(async () => {
    try {
      if (connected && baseline) expect(await fingerprints()).toEqual(baseline);
    } finally {
      await prisma?.$disconnect();
      if (connected) await db.end();
    }
  });

  it('preserves the current-run product/related snapshot and verifies closed-kind metadata', async () => {
    expect(await fingerprints()).toEqual(baseline);
    await verifyMetadata();
  });

  it('applies the database default to a direct insert that omits kind', async () => {
    const id = randomUUID();
    await db.query('BEGIN');
    try {
      const result = await db.query(`INSERT INTO products
        (id, vendor_id, category_id, name, slug, price, width, depth, height, updated_at)
        SELECT $1, vendor_id, category_id, 'CV2-03a default fixture', $2, 12, 1.2, 0.4, 0.8, now()
        FROM products WHERE id = $3 RETURNING kind::text AS kind`, [id, `cv2-03a-${id}`, sample.id]);
      expect(result.rows).toEqual([{ kind: 'OBJECT' }]);
    } finally { await db.query('ROLLBACK'); }
    expect((await db.query('SELECT id FROM products WHERE id = $1', [id])).rowCount).toBe(0);
  });

  it('uses ordinary Prisma create without kind and rolls back its product and nested related fixture', async () => {
    const id = randomUUID();
    const variantId = randomUUID();
    const rollback = new Error('intentional fixture transaction rollback');
    await expect(prisma!.$transaction(async tx => {
      const product = await tx.product.create({ data: {
        id, vendorId: sample.vendor_id, categoryId: sample.category_id,
        name: 'CV2-03a rollback fixture', slug: `cv2-03a-${id}`, price: 12,
        width: 1.2, depth: 0.4, height: 0.8,
        variants: { create: { id: variantId, name: 'Fixture', type: 'COLOUR', value: '#ffffff' } },
      } });
      expect(product.width).toBe(1.2);
      const rows = await tx.$queryRaw<{ kind: string }[]>`SELECT kind::text AS kind FROM products WHERE id = ${id}`;
      expect(rows).toEqual([{ kind: 'OBJECT' }]);
      throw rollback;
    })).rejects.toBe(rollback);
    expect((await db.query('SELECT id FROM products WHERE id = $1', [id])).rowCount).toBe(0);
    expect((await db.query('SELECT id FROM product_variants WHERE id = $1', [variantId])).rowCount).toBe(0);
  });

  it('rejects SURFACE drafts, null and unknown enum inserts with real constraint SQLSTATEs', async () => {
    await db.query('BEGIN');
    try {
      for (const [kind, code, constraint] of [
        ['SURFACE', '23514', 'products_kind_admission'],
        [null, '23502', undefined],
        ['INVALID_KIND', '22P02', undefined],
      ] as const) {
        const id = randomUUID();
        await rejected(insertClone, [id, `cv2-03a-${id}`, kind, sample.id], code, constraint);
        expect((await db.query('SELECT id FROM products WHERE id = $1', [id])).rowCount).toBe(0);
      }
    } finally { await db.query('ROLLBACK'); }
  });

  it('rolls back product and related writes when a later statement violates admission', async () => {
    const id = randomUUID();
    const variantId = randomUUID();
    let error: DatabaseError | undefined;
    await db.query('BEGIN');
    try {
      await db.query(insertClone, [id, `cv2-03a-${id}`, 'OBJECT', sample.id]);
      await db.query(`INSERT INTO product_variants (id, product_id, name, type, value)
        VALUES ($1, $2, 'Rollback fixture', 'COLOUR', '#ffffff')`, [variantId, id]);
      const rejectedId = randomUUID();
      await db.query(insertClone, [rejectedId, `cv2-03a-${rejectedId}`, 'SURFACE', sample.id]);
    } catch (caught) {
      error = caught as DatabaseError;
    } finally { await db.query('ROLLBACK'); }
    expect(error?.code).toBe('23514');
    expect(error?.constraint).toBe('products_kind_admission');
    expect((await db.query('SELECT id FROM products WHERE id = $1', [id])).rowCount).toBe(0);
    expect((await db.query('SELECT id FROM product_variants WHERE id = $1', [variantId])).rowCount).toBe(0);
  });

  it('rejects a real kind change through the immutable trigger and preserves the entire row', async () => {
    await db.query('BEGIN');
    try {
      const before = await productRow();
      await rejected('UPDATE products SET kind = $1 WHERE id = $2', ['SURFACE', sample.id], '23514', 'products_kind_immutable');
      expect(await productRow()).toEqual(before);
    } finally { await db.query('ROLLBACK'); }
  });

  it('allows direct SQL same-kind no-op without timestamp, content, version or other field changes', async () => {
    await db.query('BEGIN');
    try {
      const before = await productRow();
      const result = await db.query(`UPDATE products SET kind = 'OBJECT' WHERE id = $1`, [sample.id]);
      expect(result.rowCount).toBe(1);
      expect(await productRow()).toEqual(before);
    } finally { await db.query('ROLLBACK'); }
  });
});
