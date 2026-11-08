/**
 * REVIEW GATED (CV2-05v-6a). Real PostgreSQL only: keyif_catalog_e2e, or the fresh scratch database that the reviewed runner
 * (test/run-catalog-family-provenance.cjs) created for this run (CV2_05V6A_SCRATCH_DB). No AppModule, Redis, storage client or
 * HTTP server. Run only through `pnpm --filter @keyif/api test:catalog-family-provenance:reviewed`.
 *
 * It never runs DDL, never migrates, seeds or resets. All fixtures (a vendor with user, products, assets, a batch, source
 * products, models, families) carry this run's ids and are removed afterwards; the fingerprints of the preserved tables must
 * be unchanged by the whole run. The migration's backfill, the single-CHECK assertion and the operator reset need DDL and are
 * proved by the runner on the scratch database.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  HISTORY_SQL,
  migrationHistoryProblems,
  readMigrationDirectories,
} from './migration-history.cjs';

const runId = randomUUID();
const application = `cv2-05v6a-${runId}`;
const migrationRoot = resolve(__dirname, '../prisma/migrations');
const MIGRATION = '20261030090000_catalog_family_provenance';
const migrationSql = readFileSync(resolve(migrationRoot, MIGRATION, 'migration.sql'), 'utf8');
const evidencePath = `${process.env.CV2_05V6A_RUN_DIR ?? '/tmp'}/db-check-evidence-${process.env.CV2_05V6A_TARGET ?? 'unknown'}-${runId}.json`;
const evidence: Record<string, unknown> = { runId };
const target = process.env.CV2_05V6A_TARGET === 'scratch' ? 'scratch' : 'e2e';
const scratchDb = process.env.CV2_05V6A_SCRATCH_DB ?? '';
const created = {
  products: [] as string[],
  families: [] as string[],
  vendors: [] as string[],
  users: [] as string[],
  batches: [] as string[],
  sourceProducts: [] as string[],
  models: [] as string[],
  sourceFamilies: [] as string[],
};

let observer: pg.Client;
let work: pg.Client;
let connected = false;
let vendor: string;
let categoryId: string;
let planId: string;
let baseline: Record<string, string> | undefined;
type Row = Record<string, unknown>;

const NEW_COLUMN = 'product_id';
const hex32 = () => randomUUID().replaceAll('-', '');
const sha = (c: string) => c.repeat(64);

async function fingerprints(): Promise<Record<string, string>> {
  // [table, key column, fixture ids of this run to exclude]: closed literal list; only hashes leave PostgreSQL.
  const spec: [string, string, string[]][] = [
    ['products', 'id', created.products],
    ['categories', 'id', []],
    ['vendor_profiles', 'id', created.vendors],
    ['users', 'id', created.users],
    ['product_images', 'product_id', created.products],
    ['assets_3d', 'product_id', created.products],
    ['product_families', 'id', created.families],
    ['product_family_members', 'product_id', created.products],
    ['catalog_import_batches', 'id', created.batches],
    ['catalog_source_products', 'id', created.sourceProducts],
    ['catalog_source_models', 'id', created.models],
    ['catalog_source_images', 'source_model_id', created.models],
    ['catalog_source_families', 'id', created.sourceFamilies],
  ];
  const result: Record<string, string> = {};
  for (const [table, key, exclude] of spec) {
    result[table] = (
      await observer.query(
        `SELECT md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text), '[]'::jsonb)::text) AS value FROM "${table}" t WHERE NOT ("${key}" = ANY($1::text[]))`,
        [exclude],
      )
    ).rows[0].value;
  }
  return result;
}
function insertSql(table: string, row: Row) {
  const entries = Object.entries(row).filter(([, v]) => v !== undefined);
  return {
    sql: `INSERT INTO ${table} (${entries.map(([k]) => k).join(', ')}) VALUES (${entries.map((_, i) => `$${i + 1}`).join(', ')})`,
    values: entries.map(([, v]) => v),
  };
}
function track(table: string, row: Row) {
  const id = row.id as string;
  if (table === 'products') created.products.push(id);
  if (table === 'product_families') created.families.push(id);
  if (table === 'catalog_import_batches') created.batches.push(id);
  if (table === 'catalog_source_products') created.sourceProducts.push(id);
  if (table === 'catalog_source_models') created.models.push(id);
  if (table === 'catalog_source_families') created.sourceFamilies.push(id);
}
async function put(client: pg.Client, table: string, row: Row) {
  track(table, row);
  const { sql, values } = insertSql(table, row);
  return client.query(sql, values);
}
async function tx<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  await work.query('BEGIN');
  try {
    return await fn(work);
  } finally {
    await work.query('ROLLBACK');
  }
}
async function rejected(
  client: pg.Client,
  sql: string,
  values: unknown[],
  code: string,
  constraint?: string,
) {
  await client.query('SAVEPOINT rejected');
  let error: pg.DatabaseError | undefined;
  try {
    await client.query(sql, values);
  } catch (caught) {
    error = caught as pg.DatabaseError;
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT rejected');
    await client.query('RELEASE SAVEPOINT rejected');
  }
  expect({
    code: error?.code,
    ...(constraint ? { constraint: error?.constraint ?? '' } : {}),
  }).toEqual({ code, ...(constraint ? { constraint } : {}) });
}
async function rejectedInsert(
  client: pg.Client,
  table: string,
  row: Row,
  code: string,
  constraint?: string,
) {
  track(table, row);
  const { sql, values } = insertSql(table, row);
  await rejected(client, sql, values, code, constraint);
}
const one = async (sql: string, values: unknown[] = []) =>
  (await observer.query(sql, values)).rows[0];
const count = async (sql: string, values: unknown[] = []) => Number((await one(sql, values)).n);

// ---- fixture builders (all inside the caller's transaction unless a persistent fixture is wanted) --------------------------
const batchRow = (kind = 'SEED'): Row => ({
  id: randomUUID(),
  kind,
  status: 'APPLIED',
  profile: 'cv2-05v6a',
  tool_commit: 'cv2-05v6a',
  plan_sha256: sha('a'),
  upload_plan_sha256: sha('a'),
  manifests_sha256: sha('a'),
  registry_sha256: sha('a'),
  report_sha256: sha('a'),
  selection_sha256: sha('a'),
  counts: '{}',
});
const productRow = (over: Row = {}): Row => {
  const id = randomUUID();
  return {
    id,
    vendor_id: vendor,
    category_id: categoryId,
    name: 'CV2-05v-6a fixture',
    slug: `cv2-05v6a-${id}`,
    price: 10,
    currency: 'TRY',
    kind: 'OBJECT',
    status: 'DRAFT',
    width: 1,
    depth: 1,
    height: 1,
    anchor_type: 'FLOOR',
    fixture_type: 'NONE',
    updated_at: new Date(),
    ...over,
  };
};
async function newProduct(c: pg.Client) {
  const row = productRow();
  await put(c, 'products', row);
  const asset = randomUUID();
  await c.query(
    `INSERT INTO assets_3d (id, product_id, tier, source_format, updated_at) VALUES ($1, $2, 'TIER1_TEAM', 'GENERATED', now())`,
    [asset, row.id],
  );
  return { productId: row.id as string, assetId: asset };
}
async function newBatch(c: pg.Client, kind = 'SEED') {
  const row = batchRow(kind);
  await put(c, 'catalog_import_batches', row);
  return row.id as string;
}
async function newSourceProduct(c: pg.Client, batchId: string, productId: string, over: Row = {}) {
  const row: Row = {
    id: randomUUID(),
    batch_id: batchId,
    source: 'abo',
    product_key: `abo:family:${hex32()}`,
    product_id: productId,
    ...over,
  };
  await put(c, 'catalog_source_products', row);
  return row as { id: string; product_key: string; source: string };
}
const modelRow = (
  batchId: string,
  sourceProductId: string,
  productId: string | undefined,
  assetId: string,
  over: Row = {},
): Row => ({
  id: randomUUID(),
  batch_id: batchId,
  source_product_id: sourceProductId,
  product_id: productId,
  model_key: `abo:model:${hex32()}`,
  asset_id: assetId,
  category_slug: 'x',
  mount: 'floor',
  record_sha256: sha('b'),
  licence: '{}',
  attribution: 'a',
  licence_id: 'CC-BY-4.0',
  licence_url: 'https://example.invalid/l',
  author: 'a',
  changes: 'c',
  scale_evidence: 's',
  derivation: '{}',
  ...over,
});
async function newFamily(c: pg.Client) {
  const row: Row = { id: randomUUID(), vendor_id: vendor };
  await put(c, 'product_families', row);
  return row.id as string;
}
/** A bound anchor: batch, product+asset, source product, anchor model. */
async function anchor(c: pg.Client, batchId?: string) {
  const batch = batchId ?? (await newBatch(c));
  const p = await newProduct(c);
  const sp = await newSourceProduct(c, batch, p.productId);
  const model = modelRow(batch, sp.id, p.productId, p.assetId);
  await put(c, 'catalog_source_models', model);
  return { batch, ...p, sp, model };
}

beforeAll(async () => {
  if (process.env.CV2_05V6A_REVIEWED !== '1')
    throw new Error('STOP: requires the reviewed runner (CV2_05V6A_REVIEWED=1)');
  const url = new URL(process.env.DATABASE_URL ?? '');
  const expected = target === 'scratch' ? scratchDb : 'keyif_catalog_e2e';
  if (target === 'scratch' && !/^cv2_05v6a_[0-9a-f]{32}$/.test(scratchDb))
    throw new Error('Scratch database name rejected');
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.port !== '5432' ||
    url.hash !== '' ||
    url.pathname !== `/${expected}`
  ) {
    throw new Error(`Only localhost:5432 ${expected} is allowed`);
  }
  for (const [key, value] of url.searchParams)
    if (key !== 'schema' || value !== 'public') throw new Error('Only schema=public is allowed');
  observer = new pg.Client({
    connectionString: url.href,
    application_name: `${application}-observer`,
  });
  work = new pg.Client({ connectionString: url.href, application_name: `${application}-work` });
  await observer.connect();
  await work.connect();
  connected = true;
  await work.query('SET lock_timeout = 3000');
  for (const client of [observer, work]) {
    expect(
      (await client.query('SELECT current_database() AS db, current_schema() AS schema')).rows,
    ).toEqual([{ db: expected, schema: 'public' }]);
  }
  // (The scratch database is built from raw SQL by the runner and has no _prisma_migrations table.)
  const historyProblems =
    target === 'e2e'
      ? migrationHistoryProblems(
          (await observer.query(HISTORY_SQL)).rows,
          readMigrationDirectories(migrationRoot),
        )
      : [];
  if (historyProblems.length)
    throw new Error(`Migration history not acceptable: ${historyProblems.join('; ')}`);
  evidence.target = target;
  evidence.database = expected;
  planId = (await one('SELECT id FROM plan_definitions ORDER BY id LIMIT 1')).id;
  categoryId = (await one("SELECT id FROM categories WHERE slug = 'boya'")).id; // read-only reference
  baseline = await fingerprints();
  evidence.preexisting = {
    models: await count('SELECT count(*)::int AS n FROM catalog_source_models'),
    sourceFamilies: await count('SELECT count(*)::int AS n FROM catalog_source_families'),
  };
  const userId = randomUUID();
  vendor = randomUUID();
  created.users.push(userId);
  created.vendors.push(vendor);
  await observer.query(
    `INSERT INTO users (id, email, password_hash, name, role, updated_at) VALUES ($1, $2, 'x', 'cv2-05v6a', 'VENDOR_USER', now())`,
    [userId, `cv2-05v6a-${runId}@example.invalid`],
  );
  await observer.query(
    `INSERT INTO vendor_profiles (id, user_id, company_name, slug, tax_id, plan_id, status, updated_at) VALUES ($1, $2, 'cv2-05v6a', $3, $4, $5, 'APPROVED', now())`,
    [vendor, userId, `cv2-05v6a-${runId}`, `98${runId.slice(0, 8)}`, planId],
  );
});

afterAll(async () => {
  const errors: string[] = [];
  if (connected) {
    await work.query('ROLLBACK').catch(() => undefined);
    try {
      await work.query('BEGIN');
      // Provenance first (RESTRICT FKs), then families, products (assets and images cascade), vendor, user.
      await work.query(
        'DELETE FROM catalog_source_families WHERE id = ANY($1::text[]) OR batch_id = ANY($2::text[])',
        [created.sourceFamilies, created.batches],
      );
      await work.query(
        'DELETE FROM catalog_source_images WHERE source_model_id = ANY($1::text[])',
        [created.models],
      );
      await work.query(
        'DELETE FROM catalog_source_models WHERE id = ANY($1::text[]) OR batch_id = ANY($2::text[])',
        [created.models, created.batches],
      );
      await work.query(
        'DELETE FROM catalog_source_products WHERE id = ANY($1::text[]) OR batch_id = ANY($2::text[])',
        [created.sourceProducts, created.batches],
      );
      await work.query('DELETE FROM catalog_import_batches WHERE id = ANY($1::text[])', [
        created.batches,
      ]);
      await work.query(
        'DELETE FROM product_families WHERE id = ANY($1::text[]) OR vendor_id = ANY($2::text[])',
        [created.families, created.vendors],
      );
      await work.query('DELETE FROM products WHERE id = ANY($1::text[])', [created.products]);
      await work.query('DELETE FROM vendor_profiles WHERE id = ANY($1::text[])', [created.vendors]);
      await work.query('DELETE FROM users WHERE id = ANY($1::text[])', [created.users]);
      await work.query('COMMIT');
      const left = await one(
        `SELECT (SELECT count(*)::int FROM products WHERE id = ANY($1::text[])) p,
        (SELECT count(*)::int FROM catalog_source_models WHERE id = ANY($2::text[]) OR batch_id = ANY($3::text[])) m,
        (SELECT count(*)::int FROM catalog_source_families WHERE id = ANY($4::text[])) f,
        (SELECT count(*)::int FROM catalog_import_batches WHERE id = ANY($3::text[])) b,
        (SELECT count(*)::int FROM vendor_profiles WHERE id = ANY($5::text[])) v,
        (SELECT count(*)::int FROM users WHERE id = ANY($6::text[])) u`,
        [
          created.products,
          created.models,
          created.batches,
          created.sourceFamilies,
          created.vendors,
          created.users,
        ],
      );
      evidence.leftovers = left;
      if (left.p + left.m + left.f + left.b + left.v + left.u !== 0)
        errors.push(`leftovers ${JSON.stringify(left)}`);
      if (baseline) {
        const after = await fingerprints();
        evidence.preservation = {
          before: baseline,
          after,
          equal: JSON.stringify(after) === JSON.stringify(baseline),
        };
        if (JSON.stringify(after) !== JSON.stringify(baseline))
          errors.push('unrelated data fingerprints changed');
      }
    } catch (error) {
      await work.query('ROLLBACK').catch(() => undefined);
      errors.push(`cleanup: ${(error as Error).message}`);
    }
    await observer.end().catch(() => undefined);
    await work.end().catch(() => undefined);
  }
  writeFileSync(
    evidencePath,
    JSON.stringify(
      {
        ...evidence,
        fixtureIds: Object.fromEntries(Object.entries(created).map(([k, v]) => [k, v.length])),
        errors,
      },
      null,
      2,
    ) + '\n',
    { flag: 'wx', mode: 0o600 },
  );
  if (errors.length) throw new Error(`CV2-05v-6a db-check cleanup problems: ${errors.join('; ')}`);
});

describe('migration metadata and structure', () => {
  it('has the exact history record with the file checksum (e2e only: the scratch database is built from raw SQL)', async () => {
    if (target !== 'e2e') return;
    const rows = (await observer.query(HISTORY_SQL)).rows.filter(
      (r) => r.migration_name === MIGRATION,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      checksum: createHash('sha256').update(migrationSql).digest('hex'),
      applied_steps_count: 1,
    });
    expect(rows[0].finished_at).not.toBeNull();
    expect(rows[0].rolled_back_at).toBeNull();
  });

  it('sets its own lock_timeout first, so the FK/CHECK statements wait a bounded time', () => {
    const statements = migrationSql
      .split('\n')
      .filter((l) => l.trim() && !l.trim().startsWith('--'));
    expect(statements[0]).toMatch(/^SET LOCAL lock_timeout = '10s';/);
  });

  it('has product_id NOT NULL without default and the exact catalog_source_families columns', async () => {
    const column = (
      await observer.query(
        `SELECT udt_name, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'catalog_source_models' AND column_name = $1`,
        [NEW_COLUMN],
      )
    ).rows[0];
    expect(column).toEqual({ udt_name: 'text', is_nullable: 'NO', column_default: null });
    const columns = (
      await observer.query(`SELECT column_name, udt_name, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'catalog_source_families' ORDER BY ordinal_position`)
    ).rows;
    expect(columns.map((c) => `${c.column_name}:${c.udt_name}:${c.is_nullable}`)).toEqual([
      'id:text:NO',
      'batch_id:text:NO',
      'source:text:NO',
      'product_key:text:NO',
      'family_id:text:NO',
      'anchor_product_id:text:NO',
      'created_at:timestamptz:NO',
    ]);
  });

  it('keeps exactly one kind CHECK on the batches, listing the five kinds', async () => {
    const checks = (
      await observer.query(`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'public.catalog_import_batches'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%kind%'`)
    ).rows;
    expect(checks).toHaveLength(1);
    expect(checks[0].conname).toBe('catalog_import_batches_kind_check');
    for (const kind of ['SEED', 'BULK_ABO', 'FAMILY_ATTACH', 'DEACTIVATE', 'REACTIVATE'])
      expect(checks[0].def).toContain(`'${kind}'`);
    // the other batch CHECKs (status, six digests) are untouched
    expect(
      await count(
        `SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'public.catalog_import_batches'::regclass AND contype = 'c'`,
      ),
    ).toBe(9);
  });

  it('has the new indexes and constraints with the specified definitions and RESTRICT actions', async () => {
    const indexes = Object.fromEntries(
      (
        await observer.query(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
      AND tablename IN ('catalog_source_models', 'catalog_source_products', 'catalog_source_families')`)
      ).rows.map((r) => [r.indexname, r.indexdef]),
    );
    expect(indexes.catalog_source_models_source_product_idx).toMatch(/\(source_product_id\)$/);
    expect(indexes.catalog_source_models_source_product_idx).not.toMatch(/UNIQUE/);
    expect(indexes.catalog_source_products_key_product_idx).toMatch(
      /UNIQUE INDEX .* \(source, product_key, product_id\)/,
    );
    expect(indexes.catalog_source_models_product_id_key).toMatch(/UNIQUE INDEX .* \(product_id\)/);
    expect(indexes.catalog_source_families_batch_idx).toMatch(/\(batch_id\)/);
    for (const unique of ['family_id_key', 'anchor_product_id_key', 'source_product_key_key'])
      expect(Object.keys(indexes)).toContain(`catalog_source_families_${unique}`);
    const fks = (
      await observer.query(`SELECT conname, confdeltype, confupdtype, confrelid::regclass::text AS target, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE contype = 'f' AND (conrelid = 'public.catalog_source_families'::regclass OR conname = 'catalog_source_models_product_id_fkey') ORDER BY conname`)
    ).rows;
    expect(fks.map((f) => `${f.conname}>${f.target}:${f.confdeltype}${f.confupdtype}`)).toEqual([
      'catalog_source_families_anchor_product_id_fkey>products:rc',
      'catalog_source_families_batch_id_fkey>catalog_import_batches:rc',
      'catalog_source_families_family_id_fkey>product_families:rc',
      'catalog_source_families_source_key_anchor_fkey>catalog_source_products:rc',
      'catalog_source_models_product_id_fkey>products:rc',
    ]);
    expect(
      fks.find((f) => f.conname === 'catalog_source_families_source_key_anchor_fkey')?.def,
    ).toMatch(
      /FOREIGN KEY \(source, product_key, anchor_product_id\) REFERENCES catalog_source_products\(source, product_key, product_id\)/,
    );
  });
});

describe('batch kinds', () => {
  it('accepts the five kinds and refuses another', async () => {
    await tx(async (c) => {
      for (const kind of ['SEED', 'BULK_ABO', 'FAMILY_ATTACH', 'DEACTIVATE', 'REACTIVATE']) {
        const { sql, values } = insertSql('catalog_import_batches', batchRow(kind));
        await c.query('SAVEPOINT k');
        await c.query(sql, values);
        await c.query('ROLLBACK TO SAVEPOINT k');
      }
      await rejectedInsert(
        c,
        'catalog_import_batches',
        batchRow('OTHER'),
        '23514',
        'catalog_import_batches_kind_check',
      );
    });
  });
});

describe('catalog_source_models.product_id', () => {
  it('is required, must be a product, and is unique', async () => {
    await tx(async (c) => {
      const a = await anchor(c);
      await rejectedInsert(
        c,
        'catalog_source_models',
        modelRow(a.batch, a.sp.id, undefined, (await newProduct(c)).assetId),
        '23502',
      );
      await rejectedInsert(
        c,
        'catalog_source_models',
        modelRow(a.batch, a.sp.id, randomUUID(), (await newProduct(c)).assetId),
        '23503',
        'catalog_source_models_product_id_fkey',
      );
      // a second model for the same product is refused, even from another source product
      await rejectedInsert(
        c,
        'catalog_source_models',
        modelRow(a.batch, a.sp.id, a.productId, (await newProduct(c)).assetId),
        '23505',
        'catalog_source_models_product_id_key',
      );
    });
  });

  it('allows the family shape: a sibling model hangs under the anchor source product and names the sibling', async () => {
    await tx(async (c) => {
      const a = await anchor(c);
      const attach = await newBatch(c, 'FAMILY_ATTACH');
      const s = await newProduct(c);
      await put(c, 'catalog_source_models', modelRow(attach, a.sp.id, s.productId, s.assetId));
      const rows = (
        await c.query(
          `SELECT m.product_id = p.product_id AS is_anchor_model FROM catalog_source_models m
        JOIN catalog_source_products p ON p.id = m.source_product_id WHERE p.id = $1 ORDER BY 1`,
          [a.sp.id],
        )
      ).rows;
      expect(rows.map((r) => r.is_anchor_model)).toEqual([false, true]);
      // the unique (source, product_key, product_id) still pins one source product per product
      await rejectedInsert(
        c,
        'catalog_source_products',
        {
          id: randomUUID(),
          batch_id: attach,
          source: 'abo',
          product_key: a.sp.product_key,
          product_id: s.productId,
        },
        '23505',
        'catalog_source_products_source_product_key_key',
      );
    });
  });

  it('cannot lose its product: a product that has a model row cannot be deleted', async () => {
    await tx(async (c) => {
      const a = await anchor(c);
      await rejected(c, 'DELETE FROM products WHERE id = $1', [a.productId], '23503');
      const attach = await newBatch(c, 'FAMILY_ATTACH');
      const s = await newProduct(c);
      await put(c, 'catalog_source_models', modelRow(attach, a.sp.id, s.productId, s.assetId));
      await rejected(
        c,
        'DELETE FROM products WHERE id = $1',
        [s.productId],
        '23503',
        'catalog_source_models_product_id_fkey',
      );
    });
  });
});

describe('catalog_source_families', () => {
  async function seeded(c: pg.Client) {
    const a = await anchor(c);
    const attach = await newBatch(c, 'FAMILY_ATTACH');
    const family = await newFamily(c);
    const row = (over: Row = {}): Row => ({
      id: randomUUID(),
      batch_id: attach,
      source: 'abo',
      product_key: a.sp.product_key,
      family_id: family,
      anchor_product_id: a.productId,
      ...over,
    });
    return { a, attach, family, row };
  }

  it('accepts a family bound to its anchor and its source product', async () => {
    await tx(async (c) => {
      const { row } = await seeded(c);
      await put(c, 'catalog_source_families', row());
    });
  });

  it('refuses a second row per key (and so per anchor) and a reused family', async () => {
    await tx(async (c) => {
      const { row } = await seeded(c);
      await put(c, 'catalog_source_families', row());
      // the same (source, product_key) again: one family per source product, whichever unique index reports it first
      await rejectedInsert(
        c,
        'catalog_source_families',
        row({ family_id: await newFamily(c) }),
        '23505',
      );
      // another anchor, but the first row's family: one source family row per family
      const other = await anchor(c);
      await rejectedInsert(
        c,
        'catalog_source_families',
        row({ product_key: other.sp.product_key, anchor_product_id: other.productId }),
        '23505',
        'catalog_source_families_family_id_key',
      );
    });
  });

  it('refuses a key and an anchor that name different source products, and a key with no source product', async () => {
    await tx(async (c) => {
      const { a, row } = await seeded(c);
      const other = await anchor(c);
      await rejectedInsert(
        c,
        'catalog_source_families',
        row({ anchor_product_id: other.productId }),
        '23503',
        'catalog_source_families_source_key_anchor_fkey',
      );
      await rejectedInsert(
        c,
        'catalog_source_families',
        row({ product_key: `abo:family:${hex32()}` }),
        '23503',
        'catalog_source_families_source_key_anchor_fkey',
      );
      // an anchor that is no product at all is refused by the single-column FK as well
      await rejectedInsert(
        c,
        'catalog_source_families',
        row({ anchor_product_id: randomUUID() }),
        '23503',
      );
      expect(a.sp.product_key).not.toBe(other.sp.product_key);
    });
  });

  it('allows only the abo, renoda-blender and renoda-fixture sources (20261108120000) and an existing batch/family', async () => {
    await tx(async (c) => {
      const { row } = await seeded(c);
      // renoda-fixture (the CV2-16g1a door size families) is accepted on its OWN anchor: a renoda-fixture source product
      const fx = await anchor(c);
      const fixtureProduct = await newProduct(c);
      const fixtureKey = `renoda-fixture:family:${hex32()}`;
      await newSourceProduct(c, fx.batch, fixtureProduct.productId, {
        source: 'renoda-fixture',
        product_key: fixtureKey,
      });
      await put(
        c,
        'catalog_source_families',
        row({
          source: 'renoda-fixture',
          product_key: fixtureKey,
          anchor_product_id: fixtureProduct.productId,
          family_id: await newFamily(c),
        }),
      );
      // still refused for the abo anchor's key under another source label (the composite FK names the source), and for foreign sources
      await rejectedInsert(
        c,
        'catalog_source_families',
        row({ source: 'renoda-fixture' }),
        '23503',
        'catalog_source_families_source_key_anchor_fkey',
      );
      for (const source of ['renoda-paint', 'ambientcg', 'polyhaven', 'renoda-sam3d'])
        await rejectedInsert(
          c,
          'catalog_source_families',
          row({ source }),
          '23514',
          'catalog_source_families_source_check',
        );
      await rejectedInsert(
        c,
        'catalog_source_families',
        row({ batch_id: randomUUID() }),
        '23503',
        'catalog_source_families_batch_id_fkey',
      );
      await rejectedInsert(
        c,
        'catalog_source_families',
        row({ family_id: randomUUID() }),
        '23503',
        'catalog_source_families_family_id_fkey',
      );
    });
  });

  it('keeps anchor product, family and batch: deleting any of them while the row exists is refused (RESTRICT)', async () => {
    await tx(async (c) => {
      const { a, attach, family, row } = await seeded(c);
      await put(c, 'catalog_source_families', row());
      await rejected(c, 'DELETE FROM products WHERE id = $1', [a.productId], '23503');
      await rejected(
        c,
        'DELETE FROM product_families WHERE id = $1',
        [family],
        '23503',
        'catalog_source_families_family_id_fkey',
      );
      await rejected(
        c,
        'DELETE FROM catalog_import_batches WHERE id = $1',
        [attach],
        '23503',
        'catalog_source_families_batch_id_fkey',
      );
      await rejected(c, 'DELETE FROM catalog_source_products WHERE id = $1', [a.sp.id], '23503');
    });
  });
});
