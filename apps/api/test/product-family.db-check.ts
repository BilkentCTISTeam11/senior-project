/**
 * REVIEW GATED (CV2-05v-1). Real PostgreSQL only: keyif_catalog_e2e, or the fresh scratch database that the reviewed
 * runner (test/run-product-family.cjs) created for this run (CV2_05V1_SCRATCH_DB). No AppModule, Redis, storage client or
 * HTTP server. Run only through `pnpm --filter @keyif/api test:product-family:reviewed`.
 *
 * It never runs DDL (except, on the scratch database only, a transaction-local DISABLE TRIGGER that is rolled back, to
 * prove the deferred backstop independently of the immediate immutability guard), never migrates, seeds or resets.
 * All fixtures (two vendors with users, their products and families) carry this run's ids and are removed afterwards;
 * the fingerprints of the preserved tables must be unchanged by the whole run.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAcceptableFamilyLabel } from '../src/catalog/product-families';
import { HISTORY_SQL, migrationHistoryProblems, readMigrationDirectories } from './migration-history.cjs';

const runId = randomUUID();
const application = `cv2-05v1-${runId}`;
const migrationRoot = resolve(__dirname, '../prisma/migrations');
const MIGRATION = '20261029110000_product_families';
const MIGRATION_MATERIAL = '20261030100000_family_axis_material';
const migrationSql = readFileSync(resolve(migrationRoot, MIGRATION, 'migration.sql'), 'utf8');
const materialMigrationSql = readFileSync(resolve(migrationRoot, MIGRATION_MATERIAL, 'migration.sql'), 'utf8');
const AXES = ['COLOUR', 'SIZE', 'COLOUR_SIZE', 'OTHER', 'MATERIAL', 'COLOUR_MATERIAL', 'MATERIAL_SIZE', 'COLOUR_MATERIAL_SIZE'];
const COLOUR_AXES = ['COLOUR', 'COLOUR_SIZE', 'COLOUR_MATERIAL', 'COLOUR_MATERIAL_SIZE'];
const evidencePath = `${process.env.CV2_05V1_RUN_DIR ?? '/tmp'}/db-check-evidence-${process.env.CV2_05V1_TARGET ?? 'unknown'}-${runId}.json`;
const evidence: Record<string, unknown> = { runId };
const ids = { products: [] as string[], families: [] as string[], vendors: [] as string[], users: [] as string[] };
const preserved = ['products', 'categories', 'vendor_profiles', 'users', 'product_images', 'product_variants', 'assets_3d', 'bundle_members', 'designs'] as const;
const target = process.env.CV2_05V1_TARGET === 'scratch' ? 'scratch' : 'e2e';
const scratchDb = process.env.CV2_05V1_SCRATCH_DB ?? '';

let observer: pg.Client;
let work: pg.Client;
let connected = false;
let connectionString = '';
let vendorA: string;
let vendorB: string;
let categoryId: string;
let planId: string;
let baseline: Record<string, string> | undefined;
type Row = Record<string, unknown>;

async function fingerprints(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const table of preserved) {
    const exclude = table === 'products' ? ids.products : table === 'vendor_profiles' ? ids.vendors : table === 'users' ? ids.users : [];
    // Closed literal table list; only hashes leave PostgreSQL. Fixture ids of this run are excluded.
    result[table] = (await observer.query(
      `SELECT md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY id)::text, '[]')) AS value FROM "${table}" t WHERE NOT (id = ANY($1::text[]))`,
      [exclude],
    )).rows[0].value;
  }
  return result;
}
function insertSql(table: string, row: Row) {
  const entries = Object.entries(row).filter(([, v]) => v !== undefined);
  return { sql: `INSERT INTO ${table} (${entries.map(([k]) => k).join(', ')}) VALUES (${entries.map((_, i) => `$${i + 1}`).join(', ')})`, values: entries.map(([, v]) => v) };
}
async function put(client: pg.Client, table: string, row: Row) {
  if (table === 'products') ids.products.push(row.id as string);
  if (table === 'product_families') ids.families.push(row.id as string);
  const { sql, values } = insertSql(table, row);
  return client.query(sql, values);
}
const product = (vendor: string, over: Row = {}): Row => {
  const id = randomUUID();
  return { id, vendor_id: vendor, category_id: categoryId, name: 'CV2-05v-1 fixture', slug: `cv2-05v1-${id}`, price: 10, currency: 'TRY', kind: 'OBJECT', status: 'DRAFT', width: 1, depth: 1, height: 1, anchor_type: 'FLOOR', fixture_type: 'NONE', updated_at: new Date(), ...over };
};
// main's model (#25 + 03r): a SURFACE product keeps placeholder 1 x 1 x 0.01 dimensions and its spec lives in product_surface_specs.
const surface = (vendor: string, over: Row = {}) => product(vendor, { kind: 'SURFACE', width: 1, depth: 1, height: 0.01, ...over });
const member = (productId: unknown, familyId: unknown, over: Row = {}): Row => ({ product_id: productId, family_id: familyId, label: `L-${String(productId).slice(0, 8)}`, axis: 'COLOUR', colour_hex: '#102030', ...over });
const family = (vendor: string, over: Row = {}): Row => ({ id: randomUUID(), vendor_id: vendor, ...over });

async function newProduct(c: pg.Client, vendor: string, over: Row = {}) {
  const row = product(vendor, over);
  await put(c, 'products', row);
  return row.id as string;
}
async function newFamily(c: pg.Client, vendor: string) {
  const row = family(vendor);
  await put(c, 'product_families', row);
  return row.id as string;
}
async function tx<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  await work.query('BEGIN');
  try { return await fn(work); } finally { await work.query('ROLLBACK'); }
}
async function rejected(client: pg.Client, sql: string, values: unknown[], code: string, constraint: string) {
  await client.query('SAVEPOINT rejected');
  let error: pg.DatabaseError | undefined;
  try { await client.query(sql, values); } catch (caught) { error = caught as pg.DatabaseError; } finally {
    await client.query('ROLLBACK TO SAVEPOINT rejected');
    await client.query('RELEASE SAVEPOINT rejected');
  }
  expect({ code: error?.code, constraint: error?.constraint ?? '' }).toEqual({ code, constraint });
}
async function rejectedInsert(client: pg.Client, table: string, row: Row, code: string, constraint: string) {
  if (table === 'products') ids.products.push(row.id as string);
  if (table === 'product_families') ids.families.push(row.id as string);
  const { sql, values } = insertSql(table, row);
  await rejected(client, sql, values, code, constraint);
}
/** Deferred constraint triggers fire at COMMIT: a failed COMMIT must leave nothing behind. */
async function commitRejected(fn: (client: pg.Client) => Promise<void>, constraint: string) {
  await work.query('BEGIN');
  let error: pg.DatabaseError | undefined;
  try { await fn(work); await work.query('COMMIT'); } catch (caught) {
    error = caught as pg.DatabaseError;
    await work.query('ROLLBACK').catch(() => undefined);
  }
  expect({ code: error?.code, constraint: error?.constraint ?? '' }).toEqual({ code: '23514', constraint });
}
const one = async (sql: string, values: unknown[] = []) => (await observer.query(sql, values)).rows[0];
const count = async (sql: string, values: unknown[] = []) => Number((await one(sql, values)).n);

beforeAll(async () => {
  if (process.env.CV2_05V1_REVIEWED !== '1') throw new Error('STOP: requires the reviewed runner (CV2_05V1_REVIEWED=1)');
  const url = new URL(process.env.DATABASE_URL ?? '');
  const expected = target === 'scratch' ? scratchDb : 'keyif_catalog_e2e';
  if (target === 'scratch' && !/^cv2_05v1_[0-9a-f]{32}$/.test(scratchDb)) throw new Error('Scratch database name rejected');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost', '127.0.0.1'].includes(url.hostname) || url.port !== '5432' || url.hash !== '' || url.pathname !== `/${expected}`) {
    throw new Error(`Only localhost:5432 ${expected} is allowed`);
  }
  for (const [key, value] of url.searchParams) if (key !== 'schema' || value !== 'public') throw new Error('Only schema=public is allowed');
  connectionString = url.href;
  observer = new pg.Client({ connectionString: url.href, application_name: `${application}-observer` });
  work = new pg.Client({ connectionString: url.href, application_name: `${application}-work` });
  await observer.connect();
  await work.connect();
  connected = true;
  await work.query('SET lock_timeout = 3000');
  for (const client of [observer, work]) {
    expect((await client.query('SELECT current_database() AS db, current_schema() AS schema')).rows).toEqual([{ db: expected, schema: 'public' }]);
  }
  // Release gate before ANY fixture write: same history rule as the other reviewed runners.
  // (The scratch database is built from raw SQL by the runner and has no _prisma_migrations table.)
  const historyProblems = target === 'e2e' ? migrationHistoryProblems((await observer.query(HISTORY_SQL)).rows, readMigrationDirectories(migrationRoot)) : [];
  if (historyProblems.length) throw new Error(`Migration history not acceptable: ${historyProblems.join('; ')}`);
  evidence.target = target;
  evidence.database = expected;
  evidence.historyProblems = historyProblems;
  planId = (await one('SELECT id FROM plan_definitions ORDER BY id LIMIT 1')).id;
  categoryId = (await one("SELECT id FROM categories WHERE slug = 'boya'")).id; // read-only reference
  evidence.preexistingFamilies = await count('SELECT count(*)::int AS n FROM product_families');
  evidence.preexistingMembers = await count('SELECT count(*)::int AS n FROM product_family_members');
  baseline = await fingerprints();
  // Two fixture vendors (own users) so no real vendor row is touched; vendor B is deleted by a test.
  for (const label of ['a', 'b']) {
    const userId = randomUUID();
    const vendorId = randomUUID();
    ids.users.push(userId);
    ids.vendors.push(vendorId);
    await observer.query(`INSERT INTO users (id, email, password_hash, name, role, updated_at) VALUES ($1, $2, 'x', $3, 'VENDOR_USER', now())`, [userId, `cv2-05v1-${label}-${runId}@example.invalid`, `cv2-05v1 ${label}`]);
    await observer.query(`INSERT INTO vendor_profiles (id, user_id, company_name, slug, tax_id, plan_id, status, updated_at) VALUES ($1, $2, $3, $4, $5, $6, 'APPROVED', now())`,
      [vendorId, userId, `cv2-05v1 ${label}`, `cv2-05v1-${label}-${runId}`, `99${label === 'a' ? '1' : '2'}${runId.slice(0, 7)}`, planId]);
  }
  [vendorA, vendorB] = ids.vendors as [string, string];
});

afterAll(async () => {
  const errors: string[] = [];
  if (connected) {
    await work.query('ROLLBACK').catch(() => undefined);
    try {
      await work.query('BEGIN');
      await work.query('DELETE FROM product_families WHERE id = ANY($1::text[])', [ids.families]);
      await work.query('DELETE FROM products WHERE id = ANY($1::text[])', [ids.products]);
      await work.query('DELETE FROM vendor_profiles WHERE id = ANY($1::text[])', [ids.vendors]);
      await work.query('DELETE FROM users WHERE id = ANY($1::text[])', [ids.users]);
      await work.query('COMMIT');
      const left = await one(`SELECT (SELECT count(*)::int FROM products WHERE id = ANY($1::text[]) OR vendor_id = ANY($3::text[])) p,
        (SELECT count(*)::int FROM product_families WHERE id = ANY($2::text[]) OR vendor_id = ANY($3::text[])) f,
        (SELECT count(*)::int FROM product_family_members WHERE product_id = ANY($1::text[]) OR family_id = ANY($2::text[])) m,
        (SELECT count(*)::int FROM vendor_profiles WHERE id = ANY($3::text[])) v,
        (SELECT count(*)::int FROM users WHERE id = ANY($4::text[])) u`, [ids.products, ids.families, ids.vendors, ids.users]);
      evidence.leftovers = left;
      if (left.p + left.f + left.m + left.v + left.u !== 0) errors.push(`leftovers ${JSON.stringify(left)}`);
      evidence.postFamilies = await count('SELECT count(*)::int AS n FROM product_families');
      evidence.postMembers = await count('SELECT count(*)::int AS n FROM product_family_members');
      if (evidence.postFamilies !== evidence.preexistingFamilies || evidence.postMembers !== evidence.preexistingMembers) errors.push('family table row counts changed');
      if (baseline) {
        const after = await fingerprints();
        evidence.preservation = { before: baseline, after, equal: JSON.stringify(after) === JSON.stringify(baseline) };
        if (JSON.stringify(after) !== JSON.stringify(baseline)) errors.push('unrelated data fingerprints changed');
      }
    } catch (error) {
      await work.query('ROLLBACK').catch(() => undefined);
      errors.push(`cleanup: ${(error as Error).message}`);
    }
    await observer.end().catch(() => undefined);
    await work.end().catch(() => undefined);
  }
  writeFileSync(evidencePath, JSON.stringify({ ...evidence, fixtureIds: { products: ids.products.length, families: ids.families.length, vendors: ids.vendors.length }, errors }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  if (errors.length) throw new Error(`CV2-05v-1 db-check cleanup problems: ${errors.join('; ')}`);
});

describe('migration metadata', () => {
  it('has the exact history record with the file checksum (e2e only: the scratch database is built from raw SQL)', async () => {
    if (target !== 'e2e') return;
    const rows = (await observer.query(HISTORY_SQL)).rows.filter((r) => r.migration_name === MIGRATION);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ checksum: createHash('sha256').update(migrationSql).digest('hex'), applied_steps_count: 1 });
    expect(rows[0].finished_at).not.toBeNull();
    expect(rows[0].rolled_back_at).toBeNull();
    const material = (await observer.query(HISTORY_SQL)).rows.filter((r) => r.migration_name === MIGRATION_MATERIAL);
    expect(material).toHaveLength(1);
    expect(material[0]).toMatchObject({ checksum: createHash('sha256').update(materialMigrationSql).digest('hex'), applied_steps_count: 1 });
    expect(material[0].finished_at).not.toBeNull();
    expect(material[0].rolled_back_at).toBeNull();
  });

  it('created exactly the two tables with the specified columns, no column on products and the enum', async () => {
    const columns = (await observer.query(`SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN ('product_families', 'product_family_members') ORDER BY table_name, ordinal_position`)).rows;
    expect(columns.map((c) => `${c.table_name}.${c.column_name}:${c.udt_name}:${c.is_nullable}`)).toEqual([
      'product_families.id:text:NO', 'product_families.vendor_id:text:NO', 'product_families.created_at:timestamp:NO',
      'product_family_members.product_id:text:NO', 'product_family_members.family_id:text:NO', 'product_family_members.label:text:NO',
      'product_family_members.axis:FamilyAxis:NO', 'product_family_members.colour_hex:text:YES', 'product_family_members.is_default:bool:NO',
      'product_family_members.sort_order:int4:NO', 'product_family_members.created_at:timestamp:NO',
    ]);
    expect(columns.find((c) => c.column_name === 'is_default')?.column_default).toBe('false');
    expect(columns.find((c) => c.table_name === 'product_families' && c.column_name === 'id')?.column_default).toBeNull();
    expect((await observer.query(`SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'FamilyAxis' ORDER BY e.enumsortorder`)).rows.map((r) => r.enumlabel))
      .toEqual(AXES);
    expect(await count(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('products', 'vendor_profiles') AND column_name ~ 'famil'`)).toBe(0);
  });

  it('has validated CHECKs, FKs with ON DELETE CASCADE and the unique/partial indexes', async () => {
    const checks = (await observer.query(`SELECT conname, convalidated FROM pg_constraint WHERE conrelid = 'public.product_family_members'::regclass AND contype = 'c' ORDER BY conname`)).rows;
    expect(checks).toEqual([
      { conname: 'product_family_members_colour_axis', convalidated: true }, { conname: 'product_family_members_colour_hex_valid', convalidated: true },
      { conname: 'product_family_members_label_valid', convalidated: true },
    ]);
    const fks = (await observer.query(`SELECT conname, confdeltype, confrelid::regclass::text AS target FROM pg_constraint WHERE contype = 'f'
      AND conrelid IN ('public.product_families'::regclass, 'public.product_family_members'::regclass) ORDER BY conname`)).rows;
    expect(fks).toEqual([
      { conname: 'product_families_vendor_id_fkey', confdeltype: 'c', target: 'vendor_profiles' },
      { conname: 'product_family_members_family_id_fkey', confdeltype: 'c', target: 'product_families' },
      { conname: 'product_family_members_product_id_fkey', confdeltype: 'c', target: 'products' },
    ]);
    const indexes = (await observer.query(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('product_families', 'product_family_members') ORDER BY indexname`)).rows;
    expect(indexes.map((i) => i.indexname)).toEqual([
      'product_families_pkey', 'product_families_vendor_id_idx', 'product_family_members_family_id_label_key', 'product_family_members_family_id_sort_order_idx',
      'product_family_members_one_default', 'product_family_members_pkey',
    ]);
    expect(indexes.find((i) => i.indexname === 'product_family_members_one_default')?.indexdef).toMatch(/UNIQUE INDEX .* \(family_id\) WHERE is_default/);
    expect(indexes.find((i) => i.indexname === 'product_family_members_family_id_label_key')?.indexdef).toMatch(/UNIQUE INDEX .* \(family_id, label\)/);
  });

  it('has the immediate immutability triggers and the deferred membership triggers, all enabled, with their exact function bodies', async () => {
    const rows = (await observer.query(`SELECT c.relname AS table_name, t.tgname, t.tgenabled, t.tgdeferrable, t.tginitdeferred, t.tgconstraint <> 0 AS is_constraint,
        t.tgtype, p.proname, pg_get_triggerdef(t.oid) AS def, p.prosrc
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE NOT t.tgisinternal AND t.tgname IN ('products_vendor_immutable_trg', 'product_families_vendor_immutable_trg', 'product_family_members_object_only_trg',
        'products_family_member_guard_trg', 'product_families_member_guard_trg') ORDER BY t.tgname`)).rows;
    expect(rows.map((r) => r.tgname)).toEqual(['product_families_member_guard_trg', 'product_families_vendor_immutable_trg', 'product_family_members_object_only_trg', 'products_family_member_guard_trg', 'products_vendor_immutable_trg']);
    for (const r of rows) expect(r.tgenabled, r.tgname).toBe('O');
    const by = Object.fromEntries(rows.map((r) => [r.tgname, r]));
    // BEFORE (tgtype bit 2) UPDATE (bit 16) FOR EACH ROW (bit 1) = 19; AFTER UPDATE row = 17; AFTER INSERT OR UPDATE row = 21.
    expect(by.products_vendor_immutable_trg).toMatchObject({ table_name: 'products', tgtype: 19, is_constraint: false, proname: 'products_vendor_immutable' });
    expect(by.products_vendor_immutable_trg.def).toMatch(/BEFORE UPDATE OF vendor_id ON public\.products/);
    expect(by.product_families_vendor_immutable_trg).toMatchObject({ table_name: 'product_families', tgtype: 19, is_constraint: false, proname: 'product_families_vendor_immutable' });
    expect(by.product_family_members_object_only_trg).toMatchObject({ table_name: 'product_family_members', tgtype: 21, is_constraint: true, tgdeferrable: true, tginitdeferred: true, proname: 'product_family_members_object_only' });
    expect(by.products_family_member_guard_trg).toMatchObject({ table_name: 'products', tgtype: 17, is_constraint: true, tgdeferrable: true, tginitdeferred: true });
    expect(by.products_family_member_guard_trg.def).toMatch(/AFTER UPDATE OF vendor_id, is_bundle, kind ON public\.products/);
    expect(by.product_families_member_guard_trg).toMatchObject({ table_name: 'product_families', tgtype: 17, is_constraint: true, tgdeferrable: true, tginitdeferred: true });
    expect(by.product_families_member_guard_trg.def).toMatch(/AFTER UPDATE OF vendor_id ON public\.product_families/);
    for (const name of ['products_vendor_immutable', 'product_families_vendor_immutable', 'product_family_members_object_only']) {
      const body = migrationSql.match(new RegExp(`CREATE FUNCTION "${name}"\\(\\) RETURNS trigger AS \\$\\$([\\s\\S]*?)\\$\\$ LANGUAGE plpgsql;`))?.[1];
      expect(body, name).toBeDefined();
      expect((await one('SELECT prosrc FROM pg_proc WHERE proname = $1', [name])).prosrc.trim()).toBe(body!.trim());
    }
  });
});

describe('valid families', () => {
  it('commits a two-member family with one default; the same label may repeat in another family; a member row is minimal', async () => {
    await work.query('BEGIN');
    const f1 = await newFamily(work, vendorA);
    const f2 = await newFamily(work, vendorA);
    const p1 = await newProduct(work, vendorA);
    const p2 = await newProduct(work, vendorA);
    const p3 = await newProduct(work, vendorA);
    await put(work, 'product_family_members', member(p1, f1, { label: 'Lacivert', is_default: true, sort_order: 0 }));
    await put(work, 'product_family_members', member(p2, f1, { label: 'Gri', colour_hex: null, axis: 'SIZE', sort_order: 1 }));
    await put(work, 'product_family_members', member(p3, f2, { label: 'Lacivert', is_default: true, axis: 'COLOUR_SIZE' }));
    await work.query('COMMIT');
    const rows = (await observer.query('SELECT product_id, label, axis::text, colour_hex, is_default, sort_order FROM product_family_members WHERE family_id = $1 ORDER BY sort_order', [f1])).rows;
    expect(rows).toEqual([
      { product_id: p1, label: 'Lacivert', axis: 'COLOUR', colour_hex: '#102030', is_default: true, sort_order: 0 },
      { product_id: p2, label: 'Gri', axis: 'SIZE', colour_hex: null, is_default: false, sort_order: 1 },
    ]);
    // Defaults: is_default false, sort_order 0, created_at set.
    await tx(async (c) => {
      const p = await newProduct(c, vendorA);
      const f = await newFamily(c, vendorA);
      await put(c, 'product_family_members', { product_id: p, family_id: f, label: 'x', axis: 'OTHER' });
      expect((await c.query('SELECT is_default, sort_order, colour_hex, created_at IS NOT NULL AS stamped FROM product_family_members WHERE product_id = $1', [p])).rows[0])
        .toEqual({ is_default: false, sort_order: 0, colour_hex: null, stamped: true });
    });
    // A boundary-length label (40) and a 1-character label commit.
    await tx(async (c) => {
      const f = await newFamily(c, vendorA);
      await put(c, 'product_family_members', member(await newProduct(c, vendorA), f, { label: 'ş'.repeat(40) }));
      await put(c, 'product_family_members', member(await newProduct(c, vendorA), f, { label: 'x' }));
      await c.query('SET CONSTRAINTS ALL IMMEDIATE');
    });
  });

  it('a product belongs to at most one family (primary key)', async () => {
    await tx(async (c) => {
      const p = await newProduct(c, vendorA);
      const f1 = await newFamily(c, vendorA);
      const f2 = await newFamily(c, vendorA);
      await put(c, 'product_family_members', member(p, f1));
      await rejectedInsert(c, 'product_family_members', member(p, f2), '23505', 'product_family_members_pkey');
    });
  });
});

describe('value constraints (immediate)', () => {
  const label: [string, string][] = [['empty', ''], ['spaces only', '   '], ['leading space', ' Gri'], ['trailing space', 'Gri '], ['41 characters', 'x'.repeat(41)],
    ['a newline', 'a\nb'], ['only a newline', '\n'], ['a tab', 'a\tb'], ['a carriage return', 'a\rb'], ['DEL', 'a\u007fb'], ['a C1 control', 'a\u0085b'],
    ['a no-break space', 'a\u00a0b'], ['a no-break space only', '\u00a0'], ['an ideographic space', 'Gri\u3000'], ['an em space', 'a\u2003b'],
    ['a zero-width space', 'Gri\u200b'], ['only a zero-width space', '\u200b'], ['a zero-width joiner', 'a\u200db'], ['a bidi override', 'a\u202eb'], ['a bidi isolate', 'a\u2066b'],
    ['a BOM', '\ufeffGri'], ['a soft hyphen', 'a\u00adb'], ['a line separator', 'a\u2028b'], ['a paragraph separator', 'a\u2029b'], ['a tag character', 'a\u{e0041}b'],
    ['decomposed (non-NFC) text', 'Şeftali'.normalize('NFD')]];
  it.each(label)('refuses a label that is %s', async (_n, value) => {
    await tx(async (c) => {
      const f = await newFamily(c, vendorA);
      await rejectedInsert(c, 'product_family_members', member(await newProduct(c, vendorA), f, { label: value }), '23514', 'product_family_members_label_valid');
    });
  });
  it.each(['#ABCDEF', '#abc', 'red', '#1a2b3', '#1a2b3cd', '1a2b3c', ''])('refuses colour_hex %j', async (hex) => {
    await tx(async (c) => {
      const f = await newFamily(c, vendorA);
      await rejectedInsert(c, 'product_family_members', member(await newProduct(c, vendorA), f, { colour_hex: hex }), '23514', 'product_family_members_colour_hex_valid');
    });
  });
  it.each(['SIZE', 'OTHER', 'MATERIAL', 'MATERIAL_SIZE'])('refuses a swatch colour on axis %s', async (axis) => {
    await tx(async (c) => {
      const f = await newFamily(c, vendorA);
      await rejectedInsert(c, 'product_family_members', member(await newProduct(c, vendorA), f, { axis, colour_hex: '#102030' }), '23514', 'product_family_members_colour_axis');
    });
  });
  it('refuses a duplicate label within a family and a second default, but allows the same label in another family', async () => {
    await tx(async (c) => {
      const f = await newFamily(c, vendorA);
      await put(c, 'product_family_members', member(await newProduct(c, vendorA), f, { label: 'Gri', is_default: true }));
      await rejectedInsert(c, 'product_family_members', member(await newProduct(c, vendorA), f, { label: 'Gri' }), '23505', 'product_family_members_family_id_label_key');
      await rejectedInsert(c, 'product_family_members', member(await newProduct(c, vendorA), f, { label: 'Mavi', is_default: true }), '23505', 'product_family_members_one_default');
      await put(c, 'product_family_members', member(await newProduct(c, vendorA), f, { label: 'Mavi', is_default: false }));
      const other = await newFamily(c, vendorA);
      await put(c, 'product_family_members', member(await newProduct(c, vendorA), other, { label: 'Gri', is_default: true }));
    });
  });
  it('refuses an UPDATE that would break the rules (label, hex, second default)', async () => {
    await tx(async (c) => {
      const f = await newFamily(c, vendorA);
      const a = await newProduct(c, vendorA);
      const b = await newProduct(c, vendorA);
      await put(c, 'product_family_members', member(a, f, { label: 'A', is_default: true }));
      await put(c, 'product_family_members', member(b, f, { label: 'B' }));
      await rejected(c, `UPDATE product_family_members SET label = ' B' WHERE product_id = $1`, [b], '23514', 'product_family_members_label_valid');
      await rejected(c, `UPDATE product_family_members SET label = 'A' WHERE product_id = $1`, [b], '23505', 'product_family_members_family_id_label_key');
      await rejected(c, `UPDATE product_family_members SET is_default = true WHERE product_id = $1`, [b], '23505', 'product_family_members_one_default');
      await rejected(c, `UPDATE product_family_members SET axis = 'SIZE' WHERE product_id = $1`, [a], '23514', 'product_family_members_colour_axis');
    });
  });
});

describe('material axis values (CV2-05v-1b)', () => {
  it('knows exactly the eight axis values, in order, and compares the axis as text in the colour CHECK', async () => {
    const labels = (await observer.query(`SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'FamilyAxis' ORDER BY e.enumsortorder`)).rows.map((r) => r.enumlabel);
    expect(labels).toEqual(AXES);
    const def = (await one(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid = 'public.product_family_members'::regclass AND conname = 'product_family_members_colour_axis'`)).d as string;
    expect(def).toContain('(axis)::text = ANY');
    for (const axis of COLOUR_AXES) expect(def, axis).toContain(`'${axis}'`);
    for (const axis of AXES.filter((a) => !COLOUR_AXES.includes(a))) expect(def, axis).not.toContain(`'${axis}'`);
    expect((await one(`SELECT convalidated AS v FROM pg_constraint WHERE conname = 'product_family_members_colour_axis'`)).v).toBe(true);
  });

  it.each(AXES)('accepts axis %s and stores a swatch colour only on the colour-bearing axes', async (axis) => {
    const carriesColour = COLOUR_AXES.includes(axis);
    await tx(async (c) => {
      const f = await newFamily(c, vendorA);
      const plain = await newProduct(c, vendorA);
      await put(c, 'product_family_members', member(plain, f, { label: 'Düz', axis, colour_hex: null }));
      const swatch = member(await newProduct(c, vendorA), f, { label: 'Renkli', axis, colour_hex: '#a1b2c3' });
      if (carriesColour) await put(c, 'product_family_members', swatch);
      else await rejectedInsert(c, 'product_family_members', swatch, '23514', 'product_family_members_colour_axis');
      expect((await c.query('SELECT axis::text AS axis FROM product_family_members WHERE product_id = $1', [plain])).rows[0].axis).toBe(axis);
    });
  });

  it('refuses an UPDATE that moves a coloured member to an axis without colour, and allows moving between colour-bearing axes', async () => {
    await tx(async (c) => {
      const f = await newFamily(c, vendorA);
      const a = await newProduct(c, vendorA);
      await put(c, 'product_family_members', member(a, f, { label: 'A', axis: 'COLOUR_MATERIAL' }));
      await rejected(c, `UPDATE product_family_members SET axis = 'MATERIAL_SIZE' WHERE product_id = $1`, [a], '23514', 'product_family_members_colour_axis');
      await rejected(c, `UPDATE product_family_members SET axis = 'MATERIAL' WHERE product_id = $1`, [a], '23514', 'product_family_members_colour_axis');
      await c.query(`UPDATE product_family_members SET axis = 'COLOUR_MATERIAL_SIZE' WHERE product_id = $1`, [a]);
      await c.query(`UPDATE product_family_members SET colour_hex = NULL, axis = 'MATERIAL_SIZE' WHERE product_id = $1`, [a]);
      expect((await c.query('SELECT axis::text AS axis FROM product_family_members WHERE product_id = $1', [a])).rows[0].axis).toBe('MATERIAL_SIZE');
    });
  });
});

describe('label rule parity (database CHECK vs application validator)', () => {
  it('agrees with isAcceptableFamilyLabel for every BMP code point and for supplementary samples (single character between two letters)', async () => {
    const def = (await one(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'product_family_members_label_valid'`)).d as string;
    const expression = def.replace(/^CHECK /, '');
    const rows = (await observer.query(`SELECT n FROM (SELECT n, 'a' || chr(n) || 'b' AS label FROM generate_series(1, 65535) n WHERE n NOT BETWEEN 55296 AND 57343) s WHERE ${expression} ORDER BY n`)).rows.map((r) => r.n as number);
    const dbAccepts = new Set(rows);
    const disagreements: string[] = [];
    for (let n = 1; n <= 0xffff; n++) {
      if (n >= 0xd800 && n <= 0xdfff) continue;
      const app = isAcceptableFamilyLabel(`a${String.fromCodePoint(n)}b`);
      if (app !== dbAccepts.has(n)) disagreements.push(`U+${n.toString(16).padStart(4, '0')} app=${app} db=${dbAccepts.has(n)}`);
    }
    expect(disagreements).toEqual([]);
    evidence.labelParity = { bmpAccepted: dbAccepts.size, bmpRejected: 65535 - 2048 - dbAccepts.size };
    for (const cp of [0xe0001, 0xe0041, 0xe007f, 0x1f600, 0x10000]) {
      const sample = `a${String.fromCodePoint(cp)}b`;
      const dbOk = (await observer.query(`SELECT ${expression.replace(/\blabel\b/g, () => '$1::text')} AS ok`, [sample])).rows[0].ok as boolean;
      expect({ cp, dbOk }).toEqual({ cp, dbOk: isAcceptableFamilyLabel(sample) });
    }
  });
});

describe('membership guards (deferred, final committed state)', () => {
  it('refuses a bundle product as member at commit and persists nothing', async () => {
    let p = '';
    let f = '';
    await commitRejected(async (c) => {
      p = await newProduct(c, vendorA, { is_bundle: true });
      f = await newFamily(c, vendorA);
      await put(c, 'product_family_members', member(p, f));
    }, 'product_family_members_not_bundle');
    expect(await count('SELECT count(*)::int AS n FROM products WHERE id = $1', [p])).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM product_families WHERE id = $1', [f])).toBe(0);
  });

  it('refuses a SURFACE product as member at commit and persists nothing', async () => {
    let p = '';
    await commitRejected(async (c) => {
      const row = surface(vendorA);
      p = row.id as string;
      await put(c, 'products', row);
      await c.query(`INSERT INTO product_surface_specs (product_id, targets, price_unit, repeat_width, repeat_height) VALUES ($1, '{FLOOR}'::"SurfaceTarget"[], 'M2', 1, 1)`, [p]);
      const f = await newFamily(c, vendorA);
      await put(c, 'product_family_members', member(p, f));
    }, 'product_family_members_object_only');
    expect(await count('SELECT count(*)::int AS n FROM product_family_members WHERE product_id = $1', [p])).toBe(0);
  });

  it('refuses a cross-vendor member at commit, whichever side is written second', async () => {
    await commitRejected(async (c) => {
      const f = await newFamily(c, vendorA);
      await put(c, 'product_family_members', member(await newProduct(c, vendorB), f));
    }, 'product_family_members_vendor_match');
    // Member inserted first (family and product exist already under different vendors), then re-pointed to another family.
    await work.query('BEGIN');
    const fa = await newFamily(work, vendorA);
    const pa = await newProduct(work, vendorA);
    await put(work, 'product_family_members', member(pa, fa));
    await work.query('COMMIT');
    await commitRejected(async (c) => {
      const fb = await newFamily(c, vendorB);
      await c.query('UPDATE product_family_members SET family_id = $1 WHERE product_id = $2', [fb, pa]);
    }, 'product_family_members_vendor_match');
    expect((await one('SELECT family_id FROM product_family_members WHERE product_id = $1', [pa])).family_id).toBe(fa);
  });

  it('refuses turning a member into a bundle at commit, leaves the product unchanged, and allows it once the membership is gone', async () => {
    await work.query('BEGIN');
    const f = await newFamily(work, vendorA);
    const p = await newProduct(work, vendorA);
    await put(work, 'product_family_members', member(p, f));
    await work.query('COMMIT');
    await commitRejected(async (c) => { await c.query('UPDATE products SET is_bundle = true WHERE id = $1', [p]); }, 'product_family_members_not_bundle');
    expect((await one('SELECT is_bundle FROM products WHERE id = $1', [p])).is_bundle).toBe(false);
    // Final state wins: leaving the family and becoming a bundle in one transaction is consistent.
    await work.query('BEGIN');
    await work.query('UPDATE products SET is_bundle = true WHERE id = $1', [p]);
    await work.query('DELETE FROM product_family_members WHERE product_id = $1', [p]);
    await work.query('COMMIT');
    expect((await one('SELECT is_bundle FROM products WHERE id = $1', [p])).is_bundle).toBe(true);
  });

  it('keeps products_kind_immutable for a member (SURFACE can never be reached by UPDATE)', async () => {
    await tx(async (c) => {
      const f = await newFamily(c, vendorA);
      const p = await newProduct(c, vendorA);
      await put(c, 'product_family_members', member(p, f));
      await rejected(c, `UPDATE products SET kind = 'SURFACE' WHERE id = $1`, [p], '23514', 'products_kind_immutable');
    });
  });
});

describe('hot paths and concurrency', () => {
  it('ordinary product updates on a member commit (same-value is_bundle/vendor_id/kind in the SET list)', async () => {
    await work.query('BEGIN');
    const f = await newFamily(work, vendorA);
    const p = await newProduct(work, vendorA);
    await put(work, 'product_family_members', member(p, f));
    await work.query('COMMIT');
    await work.query('BEGIN');
    await work.query('UPDATE products SET name = $2, price = 12, is_bundle = false, vendor_id = $3, kind = $4 WHERE id = $1', [p, 'renamed member', vendorA, 'OBJECT']);
    await work.query('COMMIT');
    expect((await one('SELECT name, is_bundle FROM products WHERE id = $1', [p]))).toEqual({ name: 'renamed member', is_bundle: false });
  });

  it('moves a member between two families of the same vendor', async () => {
    await tx(async (c) => {
      const f1 = await newFamily(c, vendorA);
      const f2 = await newFamily(c, vendorA);
      const p = await newProduct(c, vendorA);
      await put(c, 'product_family_members', member(p, f1, { label: 'A' }));
      await c.query('UPDATE product_family_members SET family_id = $1 WHERE product_id = $2', [f2, p]);
      await c.query('SET CONSTRAINTS ALL IMMEDIATE');
      expect((await c.query('SELECT family_id FROM product_family_members WHERE product_id = $1', [p])).rows[0].family_id).toBe(f2);
    });
  });

  it('race 1: once the membership check holds its lock, a concurrent is_bundle update must wait (no write skew)', async () => {
    await work.query('BEGIN');
    const f = await newFamily(work, vendorA);
    const p = await newProduct(work, vendorA);
    await work.query('COMMIT');
    const racer = new pg.Client({ connectionString, application_name: `${application}-racer` });
    await racer.connect();
    try {
      await work.query('BEGIN');
      await put(work, 'product_family_members', member(p, f));
      await work.query('SET CONSTRAINTS ALL IMMEDIATE'); // the commit-time check runs now and keeps FOR SHARE on the product row
      await racer.query('SET lock_timeout = 400');
      let error: pg.DatabaseError | undefined;
      try { await racer.query('UPDATE products SET is_bundle = true WHERE id = $1', [p]); } catch (caught) { error = caught as pg.DatabaseError; }
      expect(error?.code).toBe('55P03'); // lock_not_available: the bundle flip waits for the membership transaction
      await work.query('COMMIT');
    } finally {
      await work.query('ROLLBACK').catch(() => undefined);
      await racer.end().catch(() => undefined);
    }
    expect((await one('SELECT is_bundle FROM products WHERE id = $1', [p])).is_bundle).toBe(false);
  });

  it('race 2: a membership commit that waits behind an uncommitted is_bundle update re-reads it and is refused', async () => {
    await work.query('BEGIN');
    const f = await newFamily(work, vendorA);
    const p = await newProduct(work, vendorA);
    await work.query('COMMIT');
    const racer = new pg.Client({ connectionString, application_name: `${application}-racer` });
    await racer.connect();
    try {
      await racer.query('BEGIN');
      await racer.query('UPDATE products SET is_bundle = true WHERE id = $1', [p]);
      await work.query('BEGIN');
      await put(work, 'product_family_members', member(p, f));
      let settled = false;
      const committing = work.query('COMMIT').then(() => ({ ok: true as const }), (error: pg.DatabaseError) => ({ ok: false as const, error }));
      void committing.then(() => { settled = true; });
      await new Promise((r) => setTimeout(r, 500));
      expect(settled).toBe(false); // blocked behind the racer's row lock
      await racer.query('COMMIT');
      const result = await committing;
      expect(result.ok).toBe(false);
      if (!result.ok) expect({ code: result.error.code, constraint: result.error.constraint }).toEqual({ code: '23514', constraint: 'product_family_members_not_bundle' });
    } finally {
      await racer.query('ROLLBACK').catch(() => undefined);
      await work.query('ROLLBACK').catch(() => undefined);
      await racer.end().catch(() => undefined);
    }
    expect(await count('SELECT count(*)::int AS n FROM product_family_members WHERE product_id = $1', [p])).toBe(0);
    expect((await one('SELECT is_bundle FROM products WHERE id = $1', [p])).is_bundle).toBe(true);
  });
});

describe('vendor immutability (immediate)', () => {
  it('refuses changing products.vendor_id for a standalone product and for a member; the same value is allowed', async () => {
    await tx(async (c) => {
      const standalone = await newProduct(c, vendorA);
      const f = await newFamily(c, vendorA);
      const m = await newProduct(c, vendorA);
      await put(c, 'product_family_members', member(m, f));
      for (const id of [standalone, m]) {
        await rejected(c, 'UPDATE products SET vendor_id = $1 WHERE id = $2', [vendorB, id], '23514', 'products_vendor_immutable');
        await c.query('UPDATE products SET vendor_id = $1 WHERE id = $2', [vendorA, id]); // same value: allowed
        expect((await c.query('SELECT vendor_id FROM products WHERE id = $1', [id])).rows[0].vendor_id).toBe(vendorA);
      }
      await c.query('SET CONSTRAINTS ALL IMMEDIATE');
    });
  });

  it('refuses changing product_families.vendor_id (even for an empty family); the same value is allowed', async () => {
    await tx(async (c) => {
      const empty = await newFamily(c, vendorA);
      const f = await newFamily(c, vendorA);
      await put(c, 'product_family_members', member(await newProduct(c, vendorA), f));
      for (const id of [empty, f]) {
        await rejected(c, 'UPDATE product_families SET vendor_id = $1 WHERE id = $2', [vendorB, id], '23514', 'product_families_vendor_immutable');
        await c.query('UPDATE product_families SET vendor_id = $1 WHERE id = $2', [vendorA, id]);
      }
      await c.query('SET CONSTRAINTS ALL IMMEDIATE');
    });
  });

  it.runIf(target === 'scratch')('scratch only: with the immediate guards disabled (transaction-local, rolled back) the deferred backstops still refuse a vendor drift', async () => {
    await work.query('BEGIN');
    const f = await newFamily(work, vendorA);
    const p = await newProduct(work, vendorA);
    await put(work, 'product_family_members', member(p, f));
    await work.query('COMMIT');
    for (const [disable, update, constraint] of [
      ['ALTER TABLE products DISABLE TRIGGER products_vendor_immutable_trg', `UPDATE products SET vendor_id = '${vendorB}' WHERE id = '${p}'`, 'product_family_members_vendor_match'],
      ['ALTER TABLE product_families DISABLE TRIGGER product_families_vendor_immutable_trg', `UPDATE product_families SET vendor_id = '${vendorB}' WHERE id = '${f}'`, 'product_family_members_vendor_match'],
    ] as const) {
      await work.query('BEGIN');
      let error: pg.DatabaseError | undefined;
      try { await work.query(disable); await work.query(update); await work.query('COMMIT'); } catch (caught) { error = caught as pg.DatabaseError; await work.query('ROLLBACK').catch(() => undefined); }
      expect({ code: error?.code, constraint: error?.constraint ?? '' }).toEqual({ code: '23514', constraint });
    }
    expect((await one('SELECT vendor_id FROM products WHERE id = $1', [p])).vendor_id).toBe(vendorA);
    expect((await one(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname IN ('products_vendor_immutable_trg', 'product_families_vendor_immutable_trg') AND tgenabled = 'O'`)).n).toBe(2);
  });
});

describe('deletes', () => {
  it('deleting one member product leaves its siblings and the family', async () => {
    await work.query('BEGIN');
    const f = await newFamily(work, vendorA);
    const [a, b, c3] = [await newProduct(work, vendorA), await newProduct(work, vendorA), await newProduct(work, vendorA)];
    await put(work, 'product_family_members', member(a, f, { label: 'A', is_default: true }));
    await put(work, 'product_family_members', member(b, f, { label: 'B' }));
    await put(work, 'product_family_members', member(c3, f, { label: 'C' }));
    await work.query('COMMIT');
    await work.query('DELETE FROM products WHERE id = $1', [a]);
    expect((await observer.query('SELECT product_id FROM product_family_members WHERE family_id = $1 ORDER BY label', [f])).rows.map((r) => r.product_id)).toEqual([b, c3]);
    expect(await count('SELECT count(*)::int AS n FROM product_families WHERE id = $1', [f])).toBe(1);
    expect(await count('SELECT count(*)::int AS n FROM products WHERE id = ANY($1::text[])', [[b, c3]])).toBe(2);
  });

  it('deleting a family removes only its member rows; the products remain standalone', async () => {
    await work.query('BEGIN');
    const f = await newFamily(work, vendorA);
    const a = await newProduct(work, vendorA);
    const b = await newProduct(work, vendorA);
    await put(work, 'product_family_members', member(a, f, { label: 'A' }));
    await put(work, 'product_family_members', member(b, f, { label: 'B' }));
    await work.query('COMMIT');
    await work.query('DELETE FROM product_families WHERE id = $1', [f]);
    expect(await count('SELECT count(*)::int AS n FROM product_family_members WHERE family_id = $1', [f])).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM products WHERE id = ANY($1::text[])', [[a, b]])).toBe(2);
  });

  it('deleting an unbound fixture vendor cascades to its families, memberships and products', async () => {
    await work.query('BEGIN');
    const f = await newFamily(work, vendorB);
    const a = await newProduct(work, vendorB);
    const b = await newProduct(work, vendorB);
    await put(work, 'product_family_members', member(a, f, { label: 'A' }));
    await put(work, 'product_family_members', member(b, f, { label: 'B' }));
    await work.query('COMMIT');
    await work.query('DELETE FROM vendor_profiles WHERE id = $1', [vendorB]);
    expect(await count('SELECT count(*)::int AS n FROM product_families WHERE id = $1', [f])).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM product_family_members WHERE family_id = $1', [f])).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM products WHERE id = ANY($1::text[])', [[a, b]])).toBe(0);
  });
});
