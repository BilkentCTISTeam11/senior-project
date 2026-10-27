/**
 * REVIEW GATED (CV2-03c). Real PostgreSQL keyif_catalog_e2e only: the replacement admission constraints, association and
 * content triggers, plus the real SurfaceProductsService and worker functions over separate connections.
 * No AppModule, Redis, storage client or HTTP server. Run only through `pnpm --filter @keyif/api test:surface-admission:reviewed` (test/run-surface-admission.cjs).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';
import { HISTORY_SQL, migrationHistoryProblems, readMigrationDirectories } from './migration-history.cjs';
import { AuditService } from '../src/audit/audit.service';
import type { AuthUser } from '../src/auth/auth.types';
import type { AppConfigService } from '../src/config/app-config.service';
import { PrismaService } from '../src/prisma/prisma.service';
import type { UpdateSurfaceProductDto } from '../src/catalog/dto/surface-product.dto';
import { SurfaceProductsService } from '../src/catalog/surface-products.service';
import { TenantService } from '../src/tenancy/tenant.service';

const runId = randomUUID();
const application = `cv2-03c-${runId}`;
const actorId = randomUUID(); // audit actor; no user row/FK is required
const migrationRoot = resolve(__dirname, '../prisma/migrations');
const MIGRATION = '20261027213000_surface_draft_admission';
const evidencePath = `${process.env.CV2_03C_RUN_DIR ?? '/tmp'}/db-check-evidence-${runId}.json`;
const ids = { products: [] as string[], categories: [] as string[], assets: [] as string[] };
const evidence: Record<string, unknown> = { runId };
const preserved = ['products', 'categories', 'vendor_profiles', 'product_images', 'product_variants', 'assets_3d', 'bundle_members', 'model_requests', 'category_placement_rules', 'users', 'admin_audit_logs'] as const;

let observer: pg.Client; // autocommit observer
let work: pg.Client; // one transaction at a time
let connected = false;
let vendorId: string;
let rootCategoryId: string;
let leafCategoryId: string;
let ownCategoryId: string;
let baseline: Record<string, string> | undefined;
const pools: PrismaService[] = [];
const services: SurfaceProductsService[] = [];
const user = { id: 'cv2-03c-user', role: 'VENDOR_USER' } as AuthUser;
const req = { method: 'PATCH', originalUrl: '/db-check' } as Request;

async function fingerprints(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const table of preserved) {
    const exclude = table === 'products' ? ids.products : table === 'categories' ? ids.categories : table === 'assets_3d' ? ids.assets : [];
    const query = table === 'admin_audit_logs'
      ? `SELECT md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY id)::text, '[]')) AS value FROM "${table}" t WHERE actor_id <> $1`
      : table === 'category_placement_rules'
        ? `SELECT md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY category_id)::text, '[]')) AS value FROM "${table}" t WHERE NOT (category_id = ANY($1::text[]))`
        : `SELECT md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY id)::text, '[]')) AS value FROM "${table}" t WHERE NOT (id = ANY($1::text[]))`;
    // Closed literal table list; only hashes leave PostgreSQL.
    result[table] = (await observer.query(query, [table === 'admin_audit_logs' ? actorId : exclude])).rows[0].value;
  }
  return result;
}

type Row = Record<string, unknown>;
function insertSql(table: string, row: Row): { sql: string; values: unknown[] } {
  const entries = Object.entries(row).filter(([, v]) => v !== undefined);
  return {
    sql: `INSERT INTO ${table} (${entries.map(([k]) => k).join(', ')}) VALUES (${entries.map((_, i) => `$${i + 1}`).join(', ')})`,
    values: entries.map(([, v]) => v),
  };
}
const product = (over: Row = {}): Row => {
  const id = randomUUID();
  return {
    id, vendor_id: vendorId, category_id: leafCategoryId, name: 'CV2-03c fixture', slug: `cv2-03c-${id}`, price: 10, currency: 'TRY',
    kind: 'OBJECT', status: 'DRAFT', width: 1, depth: 1, height: 1, anchor_type: 'FLOOR', fixture_type: 'NONE', updated_at: new Date(), ...over,
  };
};
const surface = (over: Row = {}): Row =>
  product({ kind: 'SURFACE', width: null, depth: null, height: null, anchor_type: null, fixture_type: null, ...over });
const profile = (productId: unknown, targets: string[] | null = ['FLOOR']): Row => ({ product_id: productId, targets: targets === null ? null : `{${targets.map((t) => t ?? 'NULL').join(',')}}` });

async function put(client: pg.Client, table: string, row: Row) {
  if (table === 'products') ids.products.push(row.id as string);
  const { sql, values } = insertSql(table, row);
  return client.query(table === 'product_surface_profiles' ? sql.replace('$2', '$2::"SurfaceTarget"[]') : sql, values);
}
async function draft(client: pg.Client, over: Row = {}, targets: string[] = ['FLOOR']) {
  const row = surface(over);
  await put(client, 'products', row);
  await put(client, 'product_surface_profiles', profile(row.id, targets));
  return row.id as string;
}
async function tx<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  await work.query('BEGIN');
  try {
    return await fn(work);
  } finally {
    await work.query('ROLLBACK');
  }
}
async function rejected(client: pg.Client, sql: string, values: unknown[], code: string, constraint: string) {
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
  expect({ code: error?.code, constraint: error?.constraint ?? '' }).toEqual({ code, constraint });
}
async function rejectedInsert(client: pg.Client, table: string, row: Row, code: string, constraint: string) {
  if (table === 'products') ids.products.push(row.id as string);
  const { sql, values } = insertSql(table, row);
  await rejected(client, table === 'product_surface_profiles' ? sql.replace('$2', '$2::"SurfaceTarget"[]') : sql, values, code, constraint);
}
/** Deferred constraint triggers fire at COMMIT: a failed COMMIT must leave nothing behind. */
async function commitRejected(fn: (client: pg.Client) => Promise<void>, constraint: string) {
  await work.query('BEGIN');
  let error: pg.DatabaseError | undefined;
  try {
    await fn(work);
    await work.query('COMMIT');
  } catch (caught) {
    error = caught as pg.DatabaseError;
    await work.query('ROLLBACK').catch(() => undefined);
  }
  expect({ code: error?.code, constraint: error?.constraint ?? '' }).toEqual({ code: '23514', constraint });
}
const one = async (sql: string, values: unknown[] = []) => (await observer.query(sql, values)).rows[0];
const productRow = async (id: string) => (await one('SELECT to_jsonb(p) AS value FROM products p WHERE id = $1', [id]))?.value;

beforeAll(async () => {
  if (process.env.CV2_03C_REVIEWED !== '1') throw new Error('STOP: requires the reviewed runner (CV2_03C_REVIEWED=1)');
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost', '127.0.0.1'].includes(url.hostname) || url.port !== '5432' || url.hash !== '' || url.pathname !== '/keyif_catalog_e2e') {
    throw new Error('Only localhost:5432 keyif_catalog_e2e is allowed');
  }
  for (const [key, value] of url.searchParams) if (key !== 'schema' || value !== 'public') throw new Error('Only schema=public is allowed');
  Object.assign(process.env, {
    PGOPTIONS: '-c lock_timeout=3000 -c search_path=public', PGAPPNAME: application, NODE_ENV: 'test', LOG_LEVEL: 'error',
    REDIS_URL: 'redis://localhost:6379/6', S3_ENDPOINT: 'http://localhost:9000', S3_BUCKET: 'keyif-catalog',
    ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog', BLENDER_MODE: 'off',
    S3_ACCESS_KEY_ID: 'unused-db-check', S3_SECRET_ACCESS_KEY: 'unused-db-check',
  });
  observer = new pg.Client({ connectionString: url.href, application_name: `${application}-observer` });
  work = new pg.Client({ connectionString: url.href, application_name: `${application}-work` });
  await observer.connect();
  await work.connect();
  connected = true;
  for (const client of [observer, work]) {
    expect((await client.query('SELECT current_database() AS db, current_schema() AS schema')).rows).toEqual([{ db: 'keyif_catalog_e2e', schema: 'public' }]);
  }
  // Release gate before ANY fixture write: the same history rule as the runner (no unresolved failed row, exactly one
  // successful row per migration with the file's checksum; resolved rollback rows from a recovery are ignored).
  const historyProblems = migrationHistoryProblems((await observer.query(HISTORY_SQL)).rows, readMigrationDirectories(migrationRoot));
  if (historyProblems.length) throw new Error(`Migration history not acceptable: ${historyProblems.join('; ')}`);
  // Drafts leaked by other (aborted) runs are tolerated: they are part of the baseline fingerprints. Only rows carrying this
  // run's own ids matter, and those are asserted absent below.
  evidence.preexistingSurfaceRows = (await one("SELECT count(*)::int AS n FROM products WHERE kind = 'SURFACE'")).n;
  vendorId = (await one("SELECT id FROM vendor_profiles WHERE status = 'APPROVED' ORDER BY id LIMIT 1")).id;
  rootCategoryId = (await one("SELECT id FROM categories WHERE slug = 'yuzey-malzemeleri'")).id;
  leafCategoryId = (await one("SELECT id FROM categories WHERE slug = 'boya'")).id; // read-only reference
  ownCategoryId = randomUUID();
  ids.categories.push(ownCategoryId);
  await observer.query(`INSERT INTO categories (id, parent_id, name, slug, depth) VALUES ($1, $2, $3, $4, 1)`, [ownCategoryId, rootCategoryId, `cv2-03c ${runId}`, `cv2-03c-${runId}`]);
  baseline = await fingerprints();
  const config = { get: () => url.href, isProduction: false } as unknown as AppConfigService;
  for (let i = 0; i < 3; i++) {
    const prisma = new PrismaService(config);
    await prisma.$connect();
    const identity = await prisma.$queryRawUnsafe<{ db: string; schema: string }[]>('SELECT current_database() AS db, current_schema() AS schema');
    expect(identity).toEqual([{ db: 'keyif_catalog_e2e', schema: 'public' }]);
    pools.push(prisma);
    services.push(new SurfaceProductsService(prisma, new TenantService(prisma), new AuditService(prisma)));
  }
});

afterAll(async () => {
  const errors: string[] = [];
  try {
    if (connected) await work.query('ROLLBACK').catch(() => undefined);
  } catch { errors.push('rollback'); }
  for (const prisma of pools) {
    try { await prisma.$disconnect(); } catch { errors.push('prisma close'); }
  }
  if (connected) {
    try {
      // Exact ledger removal: hard-delete the products (profiles cascade), audit rows through the maintenance switch.
      await work.query('BEGIN');
      await work.query(`SET LOCAL keyif.audit_maintenance = 'on'`);
      await work.query('DELETE FROM admin_audit_logs WHERE actor_id = $1 AND target_id = ANY($2::text[])', [actorId, ids.products]);
      await work.query('DELETE FROM assets_3d WHERE id = ANY($1::text[])', [ids.assets]);
      await work.query('DELETE FROM products WHERE id = ANY($1::text[])', [ids.products]);
      await work.query('DELETE FROM categories WHERE id = ANY($1::text[])', [ids.categories]);
      await work.query('COMMIT');
      const left = await one(`SELECT (SELECT count(*)::int FROM products WHERE id = ANY($1::text[])) p,
        (SELECT count(*)::int FROM product_surface_profiles WHERE product_id = ANY($1::text[])) s,
        (SELECT count(*)::int FROM categories WHERE id = ANY($2::text[])) c,
        (SELECT count(*)::int FROM admin_audit_logs WHERE actor_id = $3) a`, [ids.products, ids.categories, actorId]);
      evidence.leftovers = left;
      if (left.p + left.s + left.c + left.a !== 0) errors.push(`leftovers ${JSON.stringify(left)}`);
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
  writeFileSync(evidencePath, JSON.stringify({ ...evidence, ids: { products: ids.products.length, categories: ids.categories.length }, errors }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  if (errors.length) throw new Error(`CV2-03c db-check cleanup problems: ${errors.join('; ')}`);
});

describe('repeat verification of the applied replacement migration (no DDL is run here)', () => {
  it('has the exact history record, unchanged earlier checksums and no pending or failed migration', async () => {
    const history = (await observer.query(HISTORY_SQL)).rows;
    const directories = readMigrationDirectories(migrationRoot);
    expect(migrationHistoryProblems(history, directories)).toEqual([]);
    // The successful row of the replacement migration was applied in one step (resolved rollback rows are ignored).
    expect(history.find((r) => r.migration_name === MIGRATION && r.finished_at && !r.rolled_back_at)).toMatchObject({ applied_steps_count: 1 });
    // 03a's applied SQL/checksum is untouched.
    const foundation = '20261023080000_product_kind_foundation';
    expect(history.find((r) => r.migration_name === foundation && r.finished_at && !r.rolled_back_at)?.checksum).toBe(directories.find((d) => d.name === foundation)?.checksum);
    evidence.migrationsVerified = directories.length;
  });

  it('has every replacement constraint validated, the closed gate gone and the immutability trigger kept', async () => {
    const checks = (await observer.query(`SELECT conname, convalidated, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'public.products'::regclass AND contype = 'c' ORDER BY conname`)).rows;
    expect(checks.map((c) => c.conname)).toEqual(['products_kind_shape', 'products_surface_commercial', 'products_surface_publication_closed']);
    expect(checks.every((c) => c.convalidated)).toBe(true);
    const profile = (await observer.query(`SELECT conname, convalidated FROM pg_constraint WHERE conrelid = 'public.product_surface_profiles'::regclass AND contype = 'c'`)).rows;
    expect(profile).toEqual([{ conname: 'surface_profile_targets_valid', convalidated: true }]);
    const columns = (await observer.query(`SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'products'
      AND column_name IN ('width', 'depth', 'height', 'anchor_type', 'fixture_type', 'kind') ORDER BY column_name`)).rows;
    expect(columns).toEqual([
      { column_name: 'anchor_type', is_nullable: 'YES' }, { column_name: 'depth', is_nullable: 'YES' }, { column_name: 'fixture_type', is_nullable: 'YES' },
      { column_name: 'height', is_nullable: 'YES' }, { column_name: 'kind', is_nullable: 'NO' }, { column_name: 'width', is_nullable: 'YES' },
    ]);
    const defaults = (await observer.query(`SELECT column_name, column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='products' AND column_name IN ('anchor_type','fixture_type') ORDER BY 1`)).rows;
    expect(defaults).toEqual([{ column_name: 'anchor_type', column_default: `'FLOOR'::"AnchorType"` }, { column_name: 'fixture_type', column_default: `'NONE'::"FixtureType"` }]);
    const triggers = (await observer.query(`SELECT c.relname AS table_name, t.tgname, t.tgdeferrable, t.tginitdeferred, t.tgenabled, t.tgconstraint <> 0 AS is_constraint
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND t.tgname ~ '(kind_immutable|object_parent|surface_profile|surface_profiles|content_touch)' ORDER BY t.tgname`)).rows;
    const names = triggers.map((t) => t.tgname);
    for (const expected of ['products_kind_immutable_trg', 'assets_3d_object_parent_ins', 'assets_3d_object_parent_upd', 'model_requests_object_parent_ins', 'model_requests_object_parent_upd',
      'product_variants_object_parent_ins', 'product_variants_object_parent_upd', 'bundle_members_object_parents_ins', 'bundle_members_object_parents_upd',
      'products_surface_profile_consistency_trg', 'product_surface_profiles_consistency_trg', 'product_surface_profiles_parent_immutable_trg',
      'product_surface_profiles_delete_guard_trg', 'surface_profile_content_touch_trg', 'products_content_touch_trg']) {
      expect(names, expected).toContain(expected);
    }
    for (const name of ['products_surface_profile_consistency_trg', 'product_surface_profiles_consistency_trg']) {
      expect(triggers.find((t) => t.tgname === name)).toMatchObject({ tgdeferrable: true, tginitdeferred: true, tgenabled: 'O', is_constraint: true });
    }
    for (const t of triggers) expect(t.tgenabled, t.tgname).toBe('O');
    expect((await one(`SELECT count(*)::int n FROM pg_constraint WHERE conrelid='public.products'::regclass AND conname='products_kind_admission'`)).n).toBe(0);
    expect((await one(`SELECT count(*)::int n FROM pg_type WHERE typname = 'SurfaceTarget'`)).n).toBe(1);
  });
});

describe('real SURFACE drafts admitted by the migration', () => {
  it('commits a draft with its profile, a null geometry row and content version 1', async () => {
    await work.query('BEGIN');
    const id = await draft(work, { name: 'CV2-03c committed draft', sku: `cv2-03c-${runId}` }, ['WALL', 'FLOOR'].sort());
    await work.query('COMMIT');
    const row = await productRow(id);
    expect(row).toMatchObject({ kind: 'SURFACE', status: 'DRAFT', width: null, depth: null, height: null, anchor_type: null, fixture_type: null, stock: null, is_bundle: false, content_version: 1, moderated_version: null });
    expect((await one('SELECT targets::text[] AS t FROM product_surface_profiles WHERE product_id = $1', [id])).t).toEqual(['FLOOR', 'WALL']);
  });

  it('OBJECT behaviour is unchanged: defaults FLOOR/NONE apply, kind defaults to OBJECT, the real controls stay valid', async () => {
    await tx(async (c) => {
      const row = product({ anchor_type: undefined, fixture_type: undefined, kind: undefined });
      await put(c, 'products', row);
      expect((await c.query('SELECT kind::text, anchor_type::text, fixture_type::text, content_version FROM products WHERE id = $1', [row.id])).rows[0])
        .toEqual({ kind: 'OBJECT', anchor_type: 'FLOOR', fixture_type: 'NONE', content_version: 1 });
    });
  });

  it('every existing product satisfies the new shape (nothing was coerced, repaired or deleted)', async () => {
    expect((await one(`SELECT count(*)::int n FROM products WHERE kind = 'OBJECT' AND NOT (width > 0 AND depth > 0 AND height > 0 AND anchor_type IS NOT NULL AND fixture_type IS NOT NULL)`)).n).toBe(0);
  });
});

describe('SQL negatives: product shape, publication and commercial constraints', () => {
  const shape: [string, Row][] = [
    ['OBJECT without width', { width: null }],
    ['OBJECT without depth', { depth: null }],
    ['OBJECT without height', { height: null }],
    ['OBJECT without anchor', { anchor_type: null }],
    ['OBJECT without fixture', { fixture_type: null }],
    ['OBJECT zero width', { width: 0 }],
    ['OBJECT negative depth', { depth: -1 }],
    ['OBJECT NaN height', { height: Number.NaN }],
    ['OBJECT +Infinity width', { width: Number.POSITIVE_INFINITY }],
    ['OBJECT -Infinity depth', { depth: Number.NEGATIVE_INFINITY }],
    ['SURFACE with width', { kind: 'SURFACE', width: 1, depth: null, height: null, anchor_type: null, fixture_type: null }],
    ['SURFACE with fake 1x1x1 geometry', { kind: 'SURFACE', anchor_type: null, fixture_type: null }],
    ['SURFACE with the default FLOOR/NONE (columns omitted)', { kind: 'SURFACE', width: null, depth: null, height: null, anchor_type: undefined, fixture_type: undefined }],
    ['SURFACE with anchor only', { kind: 'SURFACE', width: null, depth: null, height: null, anchor_type: 'WALL', fixture_type: null }],
    ['SURFACE with fixture only', { kind: 'SURFACE', width: null, depth: null, height: null, anchor_type: null, fixture_type: 'NONE' }],
    ['SURFACE bundle', { kind: 'SURFACE', width: null, depth: null, height: null, anchor_type: null, fixture_type: null, is_bundle: true }],
  ];
  it.each(shape)('rejects %s with products_kind_shape and persists nothing', async (_label, over) => {
    await tx(async (c) => {
      const row = product(over);
      await rejectedInsert(c, 'products', row, '23514', 'products_kind_shape');
      expect((await c.query('SELECT id FROM products WHERE id = $1', [row.id])).rowCount).toBe(0);
    });
  });

  it.each(['ACTIVE', 'INACTIVE'])('rejects a SURFACE with status %s (publication closed) on insert and on update', async (status) => {
    await tx(async (c) => {
      await rejectedInsert(c, 'products', surface({ status }), '23514', 'products_surface_publication_closed');
      const id = await draft(c);
      const before = await c.query('SELECT to_jsonb(p) AS v FROM products p WHERE id = $1', [id]);
      await rejected(c, 'UPDATE products SET status = $1 WHERE id = $2', [status, id], '23514', 'products_surface_publication_closed');
      expect((await c.query('SELECT to_jsonb(p) AS v FROM products p WHERE id = $1', [id])).rows).toEqual(before.rows);
    });
  });

  it('rejects malformed deletion state and keeps every other check on soft-deleted rows', async () => {
    await tx(async (c) => {
      await rejectedInsert(c, 'products', surface({ status: 'DELETED' }), '23514', 'products_surface_publication_closed');
      await rejectedInsert(c, 'products', surface({ status: 'DRAFT', deleted_at: new Date() }), '23514', 'products_surface_publication_closed');
      const id = await draft(c);
      await rejected(c, `UPDATE products SET status = 'DELETED' WHERE id = $1`, [id], '23514', 'products_surface_publication_closed');
      // A valid soft deletion is admitted...
      await c.query(`UPDATE products SET status = 'DELETED', deleted_at = now() WHERE id = $1`, [id]);
      // ...and deletion is not a bypass for malformed geometry or commercial data.
      await rejected(c, 'UPDATE products SET width = 1 WHERE id = $1', [id], '23514', 'products_kind_shape');
      await rejected(c, 'UPDATE products SET stock = 4 WHERE id = $1', [id], '23514', 'products_surface_commercial');
      await rejected(c, `UPDATE products SET status = 'ACTIVE', deleted_at = NULL WHERE id = $1`, [id], '23514', 'products_surface_publication_closed');
    });
  });

  const commercial: [string, Row][] = [
    ['stock', { stock: 1 }], ['min_stock', { min_stock: 0 }], ['lead_time_days', { lead_time_days: 3 }], ['non-TRY currency', { currency: 'USD' }],
    ['negative price', { price: -0.01 }], ['NaN price', { price: 'NaN' }],
  ];
  it.each(commercial)('rejects a SURFACE with %s by products_surface_commercial', async (_label, over) => {
    await tx(async (c) => {
      await rejectedInsert(c, 'products', surface(over), '23514', 'products_surface_commercial');
    });
  });

  it('keeps OBJECT inventory, currency and prices unconstrained by the surface-only checks', async () => {
    await tx(async (c) => {
      await put(c, 'products', product({ stock: 5, min_stock: 1, lead_time_days: 2, currency: 'USD', price: 0 }));
    });
  });
});

describe('SQL negatives: kind immutability and the profile contract', () => {
  it('rejects OBJECT to SURFACE and SURFACE to OBJECT with the whole row preserved; same-kind update is a no-op', async () => {
    await tx(async (c) => {
      const object = (product().id as string);
      await put(c, 'products', { ...product(), id: object, slug: `cv2-03c-${object}` });
      const surfaceId = await draft(c);
      for (const [id, to] of [[object, 'SURFACE'], [surfaceId, 'OBJECT']] as const) {
        const before = (await c.query('SELECT to_jsonb(p) AS v FROM products p WHERE id = $1', [id])).rows;
        await rejected(c, 'UPDATE products SET kind = $1 WHERE id = $2', [to, id], '23514', 'products_kind_immutable');
        expect((await c.query('SELECT to_jsonb(p) AS v FROM products p WHERE id = $1', [id])).rows).toEqual(before);
        const same = await c.query('UPDATE products SET kind = kind WHERE id = $1', [id]);
        expect(same.rowCount).toBe(1);
        expect((await c.query('SELECT to_jsonb(p) AS v FROM products p WHERE id = $1', [id])).rows).toEqual(before);
      }
    });
  });

  const targets: [string, string[] | null, string, string][] = [
    ['empty', [], '23514', 'surface_profile_targets_valid'],
    ['duplicate', ['FLOOR', 'FLOOR'], '23514', 'surface_profile_targets_valid'],
    ['NULL element', ['FLOOR', null as unknown as string], '23514', 'surface_profile_targets_valid'],
    ['NULL array', null, '23502', ''],
  ];
  it.each(targets)('rejects %s targets', async (_label, value, code, constraint) => {
    await tx(async (c) => {
      const row = surface();
      await put(c, 'products', row);
      const insert = { product_id: row.id, targets: value === null ? null : value.length ? `{${value.map((t) => t ?? 'NULL').join(',')}}` : '{}' };
      const { sql, values } = insertSql('product_surface_profiles', insert);
      await rejected(c, sql.replace('$2', '$2::"SurfaceTarget"[]'), values, code, constraint);
      if (code === '23502') return;
    });
  });

  it('rejects a duplicate-free array that is not one-dimensional or not 1-based, and an unknown enum label', async () => {
    await tx(async (c) => {
      const row = surface();
      await put(c, 'products', row);
      await rejected(c, `INSERT INTO product_surface_profiles (product_id, targets) VALUES ($1, '[0:1]={FLOOR,WALL}'::"SurfaceTarget"[])`, [row.id], '23514', 'surface_profile_targets_valid');
      await rejected(c, `INSERT INTO product_surface_profiles (product_id, targets) VALUES ($1, '{ROOF}'::"SurfaceTarget"[])`, [row.id], '22P02', '');
    });
  });

  it('requires a profile for every surviving SURFACE and forbids one on every OBJECT, at commit', async () => {
    await commitRejected(async (c) => { await put(c, 'products', surface()); }, 'product_surface_profile_required');
    await commitRejected(async (c) => {
      const row = product();
      await put(c, 'products', row);
      await put(c, 'product_surface_profiles', profile(row.id));
    }, 'product_surface_profile_object_forbidden');
    // An immediate check inside the transaction surfaces the same failure.
    await tx(async (c) => {
      await put(c, 'products', surface());
      await rejected(c, 'SET CONSTRAINTS ALL IMMEDIATE', [], '23514', 'product_surface_profile_required');
    });
    expect((await one(`SELECT count(*)::int n FROM products WHERE id = ANY($1::text[]) AND deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM product_surface_profiles s WHERE s.product_id = products.id)`, [ids.products])).n).toBe(0);
  });

  it('refuses profile deletion, reparenting and DELETE + INSERT replacement while the product exists', async () => {
    await tx(async (c) => {
      const id = await draft(c, {}, ['FLOOR', 'WALL']);
      const other = await draft(c);
      const before = (await c.query('SELECT to_jsonb(p) AS v FROM product_surface_profiles p WHERE product_id = $1', [id])).rows;
      await rejected(c, 'DELETE FROM product_surface_profiles WHERE product_id = $1', [id], '23514', 'product_surface_profiles_delete_guard');
      await rejected(c, 'UPDATE product_surface_profiles SET product_id = $2 WHERE product_id = $1', [id, other], '23514', 'product_surface_profiles_parent_immutable');
      expect((await c.query('SELECT to_jsonb(p) AS v FROM product_surface_profiles p WHERE product_id = $1', [id])).rows).toEqual(before);
      expect((await c.query('SELECT content_version FROM products WHERE id = $1', [id])).rows[0].content_version).toBe(1);
    });
    // DELETE + INSERT replacement is stopped at the DELETE, so the revision cannot be dodged by a later INSERT.
    await work.query('BEGIN');
    const committed = await draft(work, {}, ['FLOOR']);
    await work.query('COMMIT');
    await tx(async (c) => {
      await rejected(c, 'DELETE FROM product_surface_profiles WHERE product_id = $1', [committed], '23514', 'product_surface_profiles_delete_guard');
      await rejected(c, `INSERT INTO product_surface_profiles (product_id, targets) VALUES ($1, '{WALL}'::"SurfaceTarget"[])`, [committed], '23505', 'product_surface_profiles_pkey');
    });
    expect(await one('SELECT targets::text[] AS t, (SELECT content_version FROM products WHERE id = $1) AS v FROM product_surface_profiles WHERE product_id = $1', [committed])).toEqual({ t: ['FLOOR'], v: 1 });
  });

  it('allows a legitimate hard delete of the parent to cascade the profile', async () => {
    await work.query('BEGIN');
    const id = await draft(work, {}, ['CEILING']);
    await work.query('COMMIT');
    expect((await one('SELECT count(*)::int n FROM product_surface_profiles WHERE product_id = $1', [id])).n).toBe(1);
    await work.query('BEGIN');
    await work.query('DELETE FROM products WHERE id = $1', [id]);
    await work.query('COMMIT');
    expect(await one('SELECT (SELECT count(*)::int FROM products WHERE id = $1) p, (SELECT count(*)::int FROM product_surface_profiles WHERE product_id = $1) s', [id])).toEqual({ p: 0, s: 0 });
  });
});

describe('SQL negatives: authoritative associations', () => {
  const missing = randomUUID();
  const base = { assets_3d: 'assets_3d_object_parent', model_requests: 'model_requests_object_parent', product_variants: 'product_variants_object_parent' } as const;
  const childRow = (table: keyof typeof base, productId: string): Row => {
    const id = randomUUID();
    if (table === 'assets_3d') ids.assets.push(id);
    return table === 'assets_3d'
      ? { id, product_id: productId, tier: 'TIER1_TEAM', source_format: 'GLB', updated_at: new Date() }
      : table === 'model_requests'
        ? { id, product_id: productId, vendor_id: vendorId, photos: '[]', updated_at: new Date() }
        : { id, product_id: productId, name: 'v', type: 'COLOUR', value: '#fff' };
  };

  it.each(Object.keys(base) as (keyof typeof base)[])('%s: INSERT and FK reassignment to a SURFACE fail, OBJECT parents and missing parents keep their semantics', async (table) => {
    await tx(async (c) => {
      const objectId = randomUUID();
      await put(c, 'products', { ...product(), id: objectId, slug: `cv2-03c-${objectId}` });
      const surfaceId = await draft(c);
      await rejectedInsert(c, table, childRow(table, surfaceId), '23514', base[table]);
      // Missing parent: the foreign key still answers.
      await rejectedInsert(c, table, childRow(table, missing), '23503', `${table}_product_id_fkey`);
      const okRow = childRow(table, objectId);
      await put(c, table, okRow);
      await rejected(c, `UPDATE ${table} SET product_id = $1 WHERE id = $2`, [surfaceId, okRow.id], '23514', base[table]);
      expect((await c.query(`SELECT product_id FROM ${table} WHERE id = $1`, [okRow.id])).rows[0].product_id).toBe(objectId);
      // Same-parent update and an OBJECT-to-OBJECT move are allowed.
      await c.query(`UPDATE ${table} SET product_id = product_id WHERE id = $1`, [okRow.id]);
      const second = randomUUID();
      await put(c, 'products', { ...product(), id: second, slug: `cv2-03c-${second}` });
      await c.query(`UPDATE ${table} SET product_id = $1 WHERE id = $2`, [second, okRow.id]);
    });
  });

  it('bundle_members: a SURFACE can be neither the bundle nor a member, on insert or reassignment', async () => {
    await tx(async (c) => {
      const o1 = randomUUID(); const o2 = randomUUID();
      await put(c, 'products', { ...product(), id: o1, slug: `cv2-03c-${o1}` });
      await put(c, 'products', { ...product(), id: o2, slug: `cv2-03c-${o2}` });
      const s = await draft(c);
      const member = (bundle: string, memberId: string): Row => ({ id: randomUUID(), bundle_product_id: bundle, member_product_id: memberId });
      await rejectedInsert(c, 'bundle_members', member(s, o2), '23514', 'bundle_members_object_parents');
      await rejectedInsert(c, 'bundle_members', member(o1, s), '23514', 'bundle_members_object_parents');
      await rejectedInsert(c, 'bundle_members', member(o1, missing), '23503', 'bundle_members_member_product_id_fkey');
      const ok = member(o1, o2);
      await put(c, 'bundle_members', ok);
      await rejected(c, 'UPDATE bundle_members SET member_product_id = $1 WHERE id = $2', [s, ok.id], '23514', 'bundle_members_object_parents');
      await rejected(c, 'UPDATE bundle_members SET bundle_product_id = $1 WHERE id = $2', [s, ok.id], '23514', 'bundle_members_object_parents');
      expect((await c.query('SELECT bundle_product_id, member_product_id FROM bundle_members WHERE id = $1', [ok.id])).rows[0]).toEqual({ bundle_product_id: o1, member_product_id: o2 });
    });
  });
});

describe('content version and review invalidation in SQL', () => {
  const version = async (c: pg.Client, id: string) => (await c.query('SELECT content_version, moderated_version FROM products WHERE id = $1', [id])).rows[0];

  it('bumps only for real content changes: targets, scalar fields and SKU for SURFACE; never for no-ops, counters or moderation', async () => {
    await tx(async (c) => {
      const id = await draft(c, { sku: 'S-1' }, ['FLOOR']);
      expect(await version(c, id)).toMatchObject({ content_version: 1 });
      await c.query(`UPDATE product_surface_profiles SET targets = '{FLOOR}'::"SurfaceTarget"[] WHERE product_id = $1`, [id]);
      await c.query('UPDATE products SET view_count = view_count + 1, place_count = place_count + 1, average_score = 4, review_count = 2 WHERE id = $1', [id]);
      await c.query('UPDATE products SET moderated_version = content_version, moderated_at = now(), moderated_by_id = $2 WHERE id = $1', [id, actorId]);
      await c.query('UPDATE products SET sku = sku, name = name, price = price WHERE id = $1', [id]);
      expect(await version(c, id)).toMatchObject({ content_version: 1, moderated_version: 1 });
      await c.query(`UPDATE product_surface_profiles SET targets = '{FLOOR,WALL}'::"SurfaceTarget"[] WHERE product_id = $1`, [id]);
      expect(await version(c, id)).toMatchObject({ content_version: 2, moderated_version: 1 });
      await c.query(`UPDATE products SET sku = 'S-2' WHERE id = $1`, [id]);
      expect(await version(c, id)).toMatchObject({ content_version: 3 });
      await c.query(`UPDATE products SET sku = NULL WHERE id = $1`, [id]);
      expect(await version(c, id)).toMatchObject({ content_version: 4 });
      await c.query(`UPDATE products SET price = 12.34, name = 'x' WHERE id = $1`, [id]);
      expect((await version(c, id)).content_version).toBe(5);
      // A transaction touching product and targets may bump twice: monotonic invalidation, not one per request.
      await c.query(`UPDATE product_surface_profiles SET targets = '{WALL}'::"SurfaceTarget"[] WHERE product_id = $1`, [id]);
      await c.query(`UPDATE products SET description = 'd' WHERE id = $1`, [id]);
      expect((await version(c, id)).content_version).toBe(7);
      await c.query(`UPDATE products SET status = 'DELETED', deleted_at = now() WHERE id = $1`, [id]);
      expect((await version(c, id)).content_version).toBe(8);
    });
  });

  it('keeps the legacy OBJECT comparison: a SKU change on an OBJECT is not a content change', async () => {
    await tx(async (c) => {
      const row = product({ sku: 'O-1' });
      await put(c, 'products', row);
      await c.query(`UPDATE products SET sku = 'O-2' WHERE id = $1`, [row.id]);
      expect(await version(c, row.id as string)).toMatchObject({ content_version: 1 });
      await c.query('UPDATE products SET width = 2 WHERE id = $1', [row.id]);
      expect(await version(c, row.id as string)).toMatchObject({ content_version: 2 });
    });
  });
});

// ───────────────────────── real service: concurrency and coherence ─────────────────────────
async function committedDraft(over: Row = {}, targets = ['FLOOR']): Promise<{ id: string; revision: number }> {
  await work.query('BEGIN');
  const id = await draft(work, { vendor_id: vendorId, category_id: ownCategoryId, ...over }, targets);
  await work.query('COMMIT');
  return { id, revision: 1 };
}
const settle = async (promises: Promise<unknown>[]) => Promise.allSettled(promises);
const code = (result: PromiseSettledResult<unknown>) =>
  result.status === 'rejected' ? ((result.reason as { response?: { code?: string } }).response?.code ?? String(result.reason)) : 'OK';

describe('concurrent edit, review and delete over separate connections', () => {
  it('two edits with the same token: exactly one wins and the loser changes nothing', async () => {
    const d = await committedDraft();
    const results = await settle([
      services[0]!.vendorUpdate(d.id, vendorId, 1, { name: 'Kazanan A' }, user, req),
      services[1]!.vendorUpdate(d.id, vendorId, 1, { name: 'Kazanan B' }, user, req),
    ]);
    expect(results.map(code).sort()).toEqual(['OK', 'SURFACE_REVISION_CONFLICT']);
    const winner = results.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ name: string; revision: number }>;
    expect(await one('SELECT name, content_version FROM products WHERE id = $1', [d.id])).toEqual({ name: winner.value.name, content_version: 2 });
  });

  it('two acknowledgements of one revision: one wins, one audit row, the loser answers SURFACE_ALREADY_REVIEWED', async () => {
    const d = await committedDraft();
    const admin = { id: actorId } as AuthUser;
    const results = await settle([services[0]!.adminReview(d.id, { expectedRevision: 1 }, admin), services[1]!.adminReview(d.id, { expectedRevision: 1 }, admin)]);
    expect(results.map(code).sort()).toEqual(['OK', 'SURFACE_ALREADY_REVIEWED']);
    expect((await one(`SELECT count(*)::int n FROM admin_audit_logs WHERE target_id = $1 AND action = 'surface_product.metadata_review'`, [d.id])).n).toBe(1);
  });

  /**
   * Deterministic interleaving: a third connection holds FOR UPDATE on the product, the callers are started one at a time
   * and each is proven blocked in pg_stat_activity before the next starts, then the holder is released. Row-lock waiters
   * are woken in arrival order, so the first starter wins the lock.
   */
  async function ordered(productId: string, starters: (() => Promise<unknown>)[], holdUntilSettled = false): Promise<PromiseSettledResult<unknown>[]> {
    const holder = new pg.Client({ connectionString: new URL(process.env.DATABASE_URL!).href, application_name: `${application}-holder` });
    await holder.connect();
    const pending: Promise<unknown>[] = [];
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM products WHERE id = $1 FOR UPDATE', [productId]);
      const started = Date.now();
      for (const start of starters) {
        pending.push(start());
        for (;;) {
          const waiting = (await observer.query(
            `SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'`, [application])).rows[0].n;
          if (waiting === pending.length) break;
          if (Date.now() - started > 2000) throw new Error(`only ${waiting}/${pending.length} callers blocked on the product lock within 2s`);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }
      // For the bounded-wait test the lock outlives the callers' lock_timeout: release only after they gave up.
      if (holdUntilSettled) await Promise.allSettled(pending);
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.end().catch(() => undefined);
    }
    return Promise.allSettled(pending);
  }
  const tally = (outcomes: string[]) => outcomes.reduce<Record<string, number>>((acc, o) => ({ ...acc, [o]: (acc[o] ?? 0) + 1 }), {});

  it('review vs edit: both interleavings are forced and each keeps the invariant', async () => {
    const admin = { id: actorId } as AuthUser;
    const outcomes: string[] = [];
    for (const order of ['review-first', 'edit-first'] as const) {
      for (let round = 0; round < 3; round++) {
        const d = await committedDraft();
        const review = () => services[0]!.adminReview(d.id, { expectedRevision: 1, note: `${order} ${round}` }, admin);
        const edit = () => services[1]!.vendorUpdate(d.id, vendorId, 1, { price: 20 + round }, user, req);
        const [first, second] = order === 'review-first' ? [review, edit] : [edit, review];
        const results = await ordered(d.id, [first, second]);
        const reviewResult = results[order === 'review-first' ? 0 : 1]!;
        const editResult = results[order === 'review-first' ? 1 : 0]!;
        expect(code(editResult)).toBe('OK'); // a review never invalidates the edit token
        const row = await one('SELECT content_version, moderated_version FROM products WHERE id = $1', [d.id]);
        const audits = (await one(`SELECT count(*)::int n FROM admin_audit_logs WHERE target_id = $1 AND action = 'surface_product.metadata_review'`, [d.id])).n;
        expect(row.content_version).toBe(2);
        if (order === 'review-first') {
          expect(code(reviewResult)).toBe('OK');
          expect(row.moderated_version).toBe(1); // acknowledged exactly revision 1; the edit made it pending again
          expect(audits).toBe(1);
          outcomes.push('review-then-edit');
        } else {
          expect(code(reviewResult)).toBe('SURFACE_REVISION_CONFLICT'); // never revision paired with unseen content
          expect(row.moderated_version).toBeNull();
          expect(audits).toBe(0);
          outcomes.push('edit-then-review');
        }
      }
    }
    const counts = tally(outcomes);
    expect(counts['review-then-edit']).toBeGreaterThan(0);
    expect(counts['edit-then-review']).toBeGreaterThan(0);
    evidence.reviewEditOutcomes = counts;
  });

  it('delete vs edit: both interleavings are forced; the loser writes nothing', async () => {
    const outcomes: string[] = [];
    for (const order of ['delete-first', 'edit-first'] as const) {
      for (let round = 0; round < 3; round++) {
        const d = await committedDraft();
        const del = () => services[0]!.vendorRemove(d.id, vendorId, 1, user, req);
        const edit = () => services[1]!.vendorUpdate(d.id, vendorId, 1, { description: 'geç' }, user, req);
        const [first, second] = order === 'delete-first' ? [del, edit] : [edit, del];
        const results = await ordered(d.id, [first, second]);
        const delResult = results[order === 'delete-first' ? 0 : 1]!;
        const editResult = results[order === 'delete-first' ? 1 : 0]!;
        const row = await one('SELECT status::text, deleted_at, description, content_version FROM products WHERE id = $1', [d.id]);
        if (order === 'delete-first') {
          expect(code(delResult)).toBe('OK');
          expect(code(editResult)).toBe('NOT_FOUND'); // the deleted draft is no longer visible under the lock
          outcomes.push('delete-first');
        } else {
          expect(code(editResult)).toBe('OK');
          expect(code(delResult)).toBe('SURFACE_REVISION_CONFLICT');
          expect(row).toMatchObject({ status: 'DRAFT', deleted_at: null, description: 'geç' });
          outcomes.push('edit-first');
        }
      }
    }
    const counts = tally(outcomes);
    expect(counts['delete-first']).toBeGreaterThan(0);
    expect(counts['edit-first']).toBeGreaterThan(0);
    evidence.deleteEditOutcomes = counts;
  });

  it('a row lock held longer than the bound answers 409 SURFACE_BUSY for edit, delete and review, with no write or audit', async () => {
    const d = await committedDraft();
    const admin = { id: actorId } as AuthUser;
    const before = await one('SELECT to_jsonb(p) AS v FROM products p WHERE id = $1', [d.id]);
    const started = Date.now();
    const results = await ordered(d.id, [
      () => services[0]!.vendorUpdate(d.id, vendorId, 1, { description: 'meşgul' }, user, req),
      () => services[1]!.vendorRemove(d.id, vendorId, 1, user, req),
      () => services[2]!.adminReview(d.id, { expectedRevision: 1 }, admin),
    ], true);
    const elapsed = Date.now() - started;
    expect(results.map(code)).toEqual(['SURFACE_BUSY', 'SURFACE_BUSY', 'SURFACE_BUSY']);
    // lock_timeout (3s) decided, not Prisma's transaction expiry and not a driver hang.
    expect(elapsed).toBeGreaterThanOrEqual(2500);
    expect(elapsed).toBeLessThan(9000);
    expect(await one('SELECT to_jsonb(p) AS v FROM products p WHERE id = $1', [d.id])).toEqual(before);
    expect((await one(`SELECT count(*)::int n FROM admin_audit_logs WHERE target_id = $1`, [d.id])).n).toBe(0);
    // Once the lock is free the same token still works: nothing was half applied.
    const retry = await services[0]!.vendorUpdate(d.id, vendorId, 1, { description: 'tamam' }, user, req);
    expect(retry.revision).toBe(2);
    evidence.busyElapsedMs = elapsed;
  });

  it('a concurrent read returns entirely old or entirely new content together with its revision', async () => {
    const d = await committedDraft({ name: 'Durum 1' }, ['FLOOR']);
    const states = new Map<number, { name: string; targets: string[] }>([[1, { name: 'Durum 1', targets: ['FLOOR'] }]]);
    let done = false;
    const torn: unknown[] = [];
    let reads = 0;
    const admin = (id: string) => services[2]!.adminDetail(id);
    const reader = async (service: SurfaceProductsService, viaAdmin: boolean) => {
      while (!done) {
        const view = viaAdmin ? await admin(d.id) : await service.vendorDetail(d.id, vendorId, user, req);
        const list = viaAdmin ? (await services[2]!.adminList({ vendorId, page: 1, pageSize: 100 })).items.find((i) => i.id === d.id) : undefined;
        for (const v of [view, list]) {
          if (!v) continue;
          reads++;
          const expected = states.get(v.revision);
          // The writer records a state only after its commit; a read may run ahead of that record by one revision.
          if (expected && (expected.name !== v.name || expected.targets.join() !== v.targets.join())) torn.push({ revision: v.revision, name: v.name, targets: v.targets, expected });
          if (!expected) pending.push(v);
        }
      }
    };
    const pending: { revision: number; name: string; targets: string[] }[] = [];
    const readers = Promise.all([reader(services[1]!, false), reader(services[1]!, true)]);
    let revision = 1;
    for (let i = 2; i <= 26; i++) {
      const body = i % 2 === 0 ? { name: `Durum ${i}` } : { targets: i % 4 === 1 ? ['WALL', 'CEILING'] : ['FLOOR'] };
      const res = await services[0]!.vendorUpdate(d.id, vendorId, revision, body as UpdateSurfaceProductDto, user, req);
      revision = res.revision;
      states.set(revision, { name: res.name, targets: res.targets });
    }
    done = true;
    await readers;
    // Reads that ran ahead of the writer's bookkeeping are checked against the final record afterwards.
    for (const v of pending) {
      const expected = states.get(v.revision);
      expect(expected, `revision ${v.revision}`).toBeDefined();
      if (expected!.name !== v.name || expected!.targets.join() !== v.targets.join()) torn.push({ revision: v.revision, name: v.name, targets: v.targets, expected });
    }
    expect(torn).toEqual([]);
    expect(reads).toBeGreaterThan(20);
    evidence.coherentReads = reads;
  });

  it('category rename, edits, reviews and deletes interleave without deadlock (product lock first, no category lock after it)', async () => {
    const drafts = await Promise.all([committedDraft(), committedDraft(), committedDraft()]);
    const admin = { id: actorId } as AuthUser;
    const failures: string[] = [];
    const note = (r: PromiseSettledResult<unknown>[]) => r.forEach((x) => { if (x.status === 'rejected' && !(x.reason as { response?: unknown }).response) failures.push(String((x.reason as Error).message)); });
    const revisions = new Map(drafts.map((d) => [d.id, 1]));
    const updateFailures: string[] = [];
    for (let round = 0; round < 15; round++) {
      const tasks: Promise<unknown>[] = [
        observer.query('UPDATE categories SET name = $2 WHERE id = $1', [ownCategoryId, `cv2-03c rename ${round}`]),
      ];
      for (const [i, d] of drafts.entries()) {
        const current = revisions.get(d.id)!;
        tasks.push(services[i % 3]!.vendorUpdate(d.id, vendorId, current, i === 0 ? { targets: round % 2 ? ['WALL'] : ['FLOOR', 'CEILING'] } : { name: `Kilitsiz ${round}-${i}` }, user, req)
          .then((v) => { revisions.set(d.id, v.revision); return v; }, (error) => { updateFailures.push(code({ status: 'rejected', reason: error })); throw error; }));
        if (i === 1) tasks.push(services[(i + 1) % 3]!.adminReview(d.id, { expectedRevision: current }, admin));
      }
      note(await settle(tasks));
      for (const d of drafts) revisions.set(d.id, (await one('SELECT content_version FROM products WHERE id = $1', [d.id])).content_version);
    }
    expect(failures.filter((m) => /deadlock|lock timeout|55P03|40P01/i.test(m))).toEqual([]);
    expect(failures).toEqual([]);
    expect(updateFailures).toEqual([]);
  });
});

describe('worker and promotion paths with a real OBJECT asset and a real SURFACE product', () => {
  it('rejects the tuple, the promotion and the job before any asset, flag or storage change', async () => {
    const worker = (await import(resolve(__dirname, '../../worker/src/db.ts'))) as { pool: pg.Pool; assertObjectAssetTarget: (a: string, p: string) => Promise<void>; promoteAsset: (a: string, p: string) => Promise<void> };
    const storage = (await import(resolve(__dirname, '../../worker/src/storage.ts'))) as { s3: { send: (c: unknown) => unknown } };
    const pipeline = (await import(resolve(__dirname, '../../worker/src/pipeline.ts'))) as { handleJob: (job: unknown, log: unknown) => Promise<unknown> };
    const send = vi.spyOn(storage.s3, 'send');
    try {
      const objectId = randomUUID(); const assetId = randomUUID(); const otherAssetId = randomUUID();
      await work.query('BEGIN');
      await put(work, 'products', { ...product(), id: objectId, slug: `cv2-03c-${objectId}` });
      for (const [id, current, status] of [[assetId, true, 'VALIDATED'], [otherAssetId, false, 'VALIDATED']] as const) {
        ids.assets.push(id);
        await work.query(`INSERT INTO assets_3d (id, product_id, tier, source_format, status, is_current, updated_at) VALUES ($1, $2, 'TIER1_TEAM', 'GLB', $3, $4, now())`, [id, objectId, status, current]);
      }
      const surfaceId = await draft(work);
      await work.query('COMMIT');
      const snapshot = async () => (await observer.query('SELECT id, status::text, is_current, glb_url, version FROM assets_3d WHERE id = ANY($1::text[]) ORDER BY id', [[assetId, otherAssetId]])).rows;
      const before = await snapshot();
      await expect(worker.assertObjectAssetTarget(assetId, objectId)).resolves.toBeUndefined();
      for (const operation of [worker.assertObjectAssetTarget, worker.promoteAsset]) {
        await expect(operation(assetId, surfaceId)).rejects.toMatchObject({ code: 'ASSET_TARGET_INVALID' });
        await expect(operation(otherAssetId, surfaceId)).rejects.toMatchObject({ code: 'ASSET_TARGET_INVALID' });
      }
      const job = { type: 'process-asset', assetId, productId: surfaceId, rawObjectKey: 'cv2-03c/unused.glb', sourceFormat: 'GLB', declared: { width: 1, depth: 1, height: 1 } };
      await expect(pipeline.handleJob(job, { info() {}, warn() {}, error() {} })).rejects.toMatchObject({ code: 'ASSET_TARGET_INVALID' });
      await expect(pipeline.handleJob({ ...job, type: 'generate-parametric', anchorType: 'FLOOR' }, { info() {}, warn() {}, error() {} })).rejects.toMatchObject({ code: 'ASSET_TARGET_INVALID' });
      expect(await snapshot()).toEqual(before); // no other asset was marked FAILED, no flag moved
      expect(send).not.toHaveBeenCalled();
      // The OBJECT promotion path is intact (product -> asset order) and moves only its own flags.
      await worker.promoteAsset(otherAssetId, objectId);
      expect((await snapshot()).map((r) => [r.id === otherAssetId, r.is_current])).toEqual(expect.arrayContaining([[true, true], [false, false]]));
      // Backfill selectors stay OBJECT-only (their SQL is checked, never executed).
      for (const file of ['mobile-backfill.ts', 'height-map-backfill.ts']) {
        expect(readFileSync(resolve(__dirname, '../../worker/src', file), 'utf8')).toContain("p.kind = 'OBJECT'");
      }
    } finally {
      send.mockRestore();
      await worker.pool.end().catch(() => undefined);
    }
  });
});
