/**
 * M9-1b live mirror: everything that talks to Postgres, through a client from `connectTarget` (target.ts) only. The dry-run functions
 * issue SELECTs only (the CLI opens that session read-only). The apply functions write inside short transactions that re-assert
 * `current_database()` and take the importer advisory lock (the same key as the real importer, so the two never run together).
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import { createHash } from 'node:crypto';
import {
  batchIdOf,
  batchRow,
  mirrorId,
  PRODUCT_CHUNK,
  type CategoryPlan,
  type MirrorPlan,
  type ProductPlan,
  type Row,
  type VendorPlan,
} from './live-mirror-plan.js';
import {
  buildSelectExisting,
  buildUpsert,
  canonical,
  differingColumns,
  rowsPerStatement,
  SPECS,
  type TableName,
  type TableSpec,
} from './live-mirror-sql.js';
import { M9_ROOM_DATABASE, type ImportTarget } from './profile.js';

export const MIGRATIONS_DIR = new URL('../../../api/prisma/migrations/', import.meta.url).pathname;
const SELECT_KEYS = 5000;
const MIRROR_BATCH_LIKE = 'm9-live-mirror-%';

export interface TableStats {
  planned: number;
  created: number;
  updated: number;
  unchanged: number;
}
export type Stats = Partial<Record<TableName, TableStats>>;
const bump = (stats: Stats, table: TableName, delta: Partial<TableStats>) => {
  const s = (stats[table] ??= { planned: 0, created: 0, updated: 0, unchanged: 0 });
  for (const [k, v] of Object.entries(delta)) s[k as keyof TableStats] += v;
};

/**
 * The server must be on this machine: a unix socket (no address), loopback, or exactly the bridge address of the local
 * Postgres container (`expectedContainerAddr`, read by m9-catalog-db.sh from `docker inspect`; a published port reports
 * the container's own address, e.g. 172.19.0.2). Any other address (a tunnel to another host) is refused.
 */
export async function assertLocalServer(client: pg.Client, expectedContainerAddr?: string) {
  const {
    rows: [row],
  } = await client.query('SELECT host(inet_server_addr()) AS addr');
  const addr = row.addr as string | null;
  const container =
    expectedContainerAddr !== undefined && /^(?:\d{1,3}\.){3}\d{1,3}$/.test(expectedContainerAddr)
      ? expectedContainerAddr
      : undefined;
  if (
    addr !== null &&
    !(addr === '::1' || addr.startsWith('127.') || (container !== undefined && addr === container))
  )
    throw new Error('unexpected_target');
}

/** Spec section 4 step 1: all migration directories finished, none failed, `vendor_free` present. */
export async function preflight(client: pg.Client, migrationsDir = MIGRATIONS_DIR) {
  const problems: string[] = [];
  const {
    rows: [reg],
  } = await client.query("SELECT to_regclass('public._prisma_migrations') AS t");
  if (!reg.t) return { ok: false, problems: ['migrations_not_applied: run migrate deploy'] };
  const dirs = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(migrationsDir, e.name, 'migration.sql')))
    .map((e) => e.name);
  const { rows } = await client.query(
    'SELECT migration_name, finished_at IS NOT NULL AS done, rolled_back_at IS NOT NULL AS rolled FROM _prisma_migrations',
  );
  const done = new Set(
    rows.filter((r) => r.done && !r.rolled).map((r) => r.migration_name as string),
  );
  const missing = dirs.filter((d) => !done.has(d));
  if (missing.length) problems.push(`migrations_missing:${missing.length} (first ${missing[0]})`);
  const failed = rows.filter((r) => !r.done && !r.rolled);
  if (failed.length) problems.push(`migrations_failed:${failed.length}`);
  const plan = await client.query("SELECT id FROM plan_definitions WHERE code='vendor_free'");
  if (!plan.rowCount) problems.push('plan_definitions: vendor_free missing');
  return { ok: !problems.length, problems, migrationDirectories: dirs.length };
}

async function readExisting(client: pg.Client, spec: TableSpec, keys: string[]) {
  const stored = new Map<string, Row>();
  for (let i = 0; i < keys.length; i += SELECT_KEYS) {
    const { text, values } = buildSelectExisting(spec, keys.slice(i, i + SELECT_KEYS));
    const res = await client.query(text, values);
    for (const row of res.rows) stored.set(String(row[spec.key]), row);
  }
  return stored;
}

interface CategoryState {
  ids: Map<string, string>;
  missing: CategoryPlan[];
  parentMismatch: string[];
  nameDrift: number;
}
/** Categories are matched by slug; a local row with another parent slug than the snapshot is a hard failure. */
export async function categoryState(client: pg.Client, plan: MirrorPlan): Promise<CategoryState> {
  const { rows } = await client.query(
    `SELECT c.id, c.slug, c.name, p.slug AS parent_slug FROM categories c LEFT JOIN categories p ON p.id = c.parent_id WHERE c.slug = ANY($1::text[])`,
    [plan.categories.map((c) => c.slug)],
  );
  const local = new Map<string, Row>(rows.map((r) => [r.slug as string, r]));
  const state: CategoryState = { ids: new Map(), missing: [], parentMismatch: [], nameDrift: 0 };
  for (const c of plan.categories) {
    const row = local.get(c.slug);
    if (!row) {
      state.missing.push(c);
      continue;
    }
    state.ids.set(c.slug, row.id as string);
    if ((row.parent_slug ?? null) !== c.parentSlug) state.parentMismatch.push(c.slug);
    if (row.name !== c.name) state.nameDrift += 1;
  }
  return state;
}

export async function vendorState(client: pg.Client, plan: MirrorPlan) {
  const { rows } = await client.query(
    `SELECT v.id, v.slug, v.user_id, (b.id IS NOT NULL) AS bound FROM vendor_profiles v
       LEFT JOIN catalog_import_vendors b ON b.vendor_profile_id = v.id WHERE v.slug = ANY($1::text[])`,
    [plan.vendors.map((v) => v.slug)],
  );
  const existing = new Map<string, string>(rows.map((r) => [r.slug as string, r.id as string]));
  return {
    existing,
    ids: new Map(
      plan.vendors.filter((v) => existing.has(v.slug)).map((v) => [v.id, existing.get(v.slug)!]),
    ),
    toCreate: plan.vendors.filter((v) => !existing.has(v.slug)),
    /** Reused vendors without an import binding: they get one (find-or-create), so `priceIndicative` and the demo exclusion work. */
    unbound: rows
      .filter((r) => !r.bound)
      .map((r) => ({ slug: r.slug as string, id: r.id as string, userId: r.user_id as string })),
  };
}

/** The concrete rows of one product: category and vendor resolved, batch id on the provenance rows. */
export function concreteRows(
  p: ProductPlan,
  resolve: { vendorIds: Map<string, string>; categoryIds: Map<string, string>; batchId: string },
  foreignProvenance: Set<string>,
) {
  const { category_slug: _slug, ...product } = p.product;
  void _slug;
  const batch = (row: Row): Row => ({ ...row, batch_id: resolve.batchId });
  const prov = p.provenance && !foreignProvenance.has(p.id) ? p.provenance : null;
  return {
    products: {
      ...product,
      vendor_id: resolve.vendorIds.get(String(p.product.vendor_id)) ?? p.product.vendor_id,
      category_id: resolve.categoryIds.get(p.categorySlug) ?? null,
    } as Row,
    product_images: p.images,
    assets_3d: p.asset ? [p.asset] : [],
    product_variants: p.variants,
    product_surface_specs: p.spec ? [p.spec] : [],
    product_opening_specs: p.openingSpec ? [p.openingSpec] : [],
    catalog_source_products: prov ? [batch(prov.sourceProduct)] : [],
    catalog_source_models: prov?.model ? [batch(prov.model)] : [],
    catalog_source_images: prov ? prov.images : [],
    catalog_source_textures: prov ? prov.textures.map(batch) : [],
  };
}
const CHILD_TABLES = [
  'product_images',
  'assets_3d',
  'product_variants',
  'product_surface_specs',
  'product_opening_specs',
  'catalog_source_products',
  'catalog_source_models',
  'catalog_source_images',
  'catalog_source_textures',
] as const satisfies readonly TableName[];

async function foreignProvenanceIds(client: pg.Client, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let i = 0; i < ids.length; i += SELECT_KEYS) {
    const { rows } = await client.query(
      'SELECT product_id FROM catalog_source_products WHERE product_id = ANY($1::text[]) AND batch_id NOT LIKE $2',
      [ids.slice(i, i + SELECT_KEYS), MIRROR_BATCH_LIKE],
    );
    for (const r of rows) found.add(r.product_id as string);
  }
  return found;
}

export interface DryRunReport {
  preflight: { ok: boolean; problems: string[] };
  categories: {
    matched: number;
    missing: number;
    missingSlugs: string[];
    parentMismatch: string[];
    nameDrift: number;
  };
  vendors: { existing: string[]; toCreate: string[]; unbound: string[] };
  moderationPending: number;
  tables: Record<string, { planned: number; created: number; updated: number; unchanged: number }>;
  slugCollisions: number;
  immutableMismatch: string[];
  provenanceSkippedForeign: number;
  blockers: string[];
}

/** Read-only comparison of the plan with the target (the session is read-only; nothing here writes). */
export async function dryRunReport(client: pg.Client, plan: MirrorPlan): Promise<DryRunReport> {
  const pre = await preflight(client);
  const empty = {
    preflight: pre,
    categories: { matched: 0, missing: 0, missingSlugs: [], parentMismatch: [], nameDrift: 0 },
    vendors: { existing: [], toCreate: plan.vendors.map((v) => v.slug), unbound: [] },
    moderationPending: 0,
    tables: {},
    slugCollisions: 0,
    immutableMismatch: [],
    provenanceSkippedForeign: 0,
    blockers: [...pre.problems],
  } satisfies DryRunReport;
  if (!pre.ok) return empty;
  const cats = await categoryState(client, plan);
  const vendors = await vendorState(client, plan);
  const batchId = batchIdOf(plan);
  const ids = plan.products.map((p) => p.id);
  const foreign = await foreignProvenanceIds(client, ids);
  const categoryIds = new Map(cats.ids);
  for (const m of cats.missing) categoryIds.set(m.slug, `(new)${m.slug}`);
  const resolve = { vendorIds: vendors.ids, categoryIds, batchId };
  const rows: Record<(typeof CHILD_TABLES)[number] | 'products', Row[]> = {
    products: [],
    product_images: [],
    assets_3d: [],
    product_variants: [],
    product_surface_specs: [],
    product_opening_specs: [],
    catalog_source_products: [],
    catalog_source_models: [],
    catalog_source_images: [],
    catalog_source_textures: [],
  };
  for (const p of plan.products) {
    const c = concreteRows(p, resolve, foreign);
    rows.products.push(c.products);
    for (const t of CHILD_TABLES) rows[t].push(...c[t]);
  }
  const tables: DryRunReport['tables'] = {};
  const immutableMismatch: string[] = [];
  const diff = async (table: TableName, planned: Row[]) => {
    const spec: TableSpec = SPECS[table];
    const stored = await readExisting(
      client,
      spec,
      planned.map((r) => String(r[spec.key])),
    );
    const t = { planned: planned.length, created: 0, updated: 0, unchanged: 0 };
    for (const row of planned) {
      const old = stored.get(String(row[spec.key]));
      if (!old) t.created += 1;
      else {
        const d = differingColumns(spec, row, old);
        if (d.immutableMismatch.length) immutableMismatch.push(`${table}:${String(row[spec.key])}`);
        else if (d.changed.length) t.updated += 1;
        else t.unchanged += 1;
      }
    }
    tables[table] = t;
  };
  for (const table of ['products', ...CHILD_TABLES] as const) await diff(table, rows[table]);
  // Slug collisions: a different product already owns one of the planned slugs.
  const { rows: collisions } = await client.query(
    'SELECT count(*)::int AS n FROM products WHERE slug = ANY($1::text[]) AND NOT (id = ANY($2::text[]))',
    [plan.products.map((p) => p.slug), ids],
  );
  const blockers = [...pre.problems];
  // The room database holds real rooms and demo products: the mirror may only ADD there. Anything that would adopt, rewrite or
  // shadow an existing product stops the run (apply re-runs this report in its own session and refuses on any blocker).
  if (plan.database === M9_ROOM_DATABASE) {
    if (foreign.size) blockers.push(`foreign_provenance:${foreign.size}`);
    for (const table of [
      'products',
      'product_images',
      'assets_3d',
      'product_variants',
      'product_surface_specs',
      'product_opening_specs',
      'catalog_source_products',
      'catalog_source_models',
      'catalog_source_images',
      'catalog_source_textures',
    ] as const)
      if (tables[table]?.updated)
        blockers.push(`room_db_would_update:${table}:${tables[table].updated}`);
    const assetIds = plan.products.flatMap((p) => (p.asset ? [String(p.asset.id)] : []));
    const { rows: shadow } = await client.query(
      'SELECT count(*)::int AS n FROM assets_3d WHERE product_id = ANY($1::text[]) AND is_current AND NOT (id = ANY($2::text[]))',
      [ids, assetIds],
    );
    if (shadow[0].n) blockers.push(`foreign_current_asset:${shadow[0].n}`);
  }
  const { rows: pending } = await client.query(
    'SELECT count(*)::int AS n FROM products WHERE id = ANY($1::text[]) AND moderated_version IS DISTINCT FROM content_version',
    [ids],
  );
  if (cats.parentMismatch.length)
    blockers.push(`category_parent_mismatch:${cats.parentMismatch.length}`);
  if (immutableMismatch.length) blockers.push(`immutable_mismatch:${immutableMismatch.length}`);
  if (collisions[0].n) blockers.push(`slug_collisions:${collisions[0].n}`);
  return {
    preflight: pre,
    categories: {
      matched: cats.ids.size,
      missing: cats.missing.length,
      missingSlugs: cats.missing.map((m) => m.slug),
      parentMismatch: cats.parentMismatch,
      nameDrift: cats.nameDrift,
    },
    vendors: {
      existing: [...vendors.existing.keys()],
      toCreate: vendors.toCreate.map((v) => v.slug),
      unbound: vendors.unbound.map((v) => v.slug),
    },
    moderationPending: pending[0].n,
    tables,
    slugCollisions: collisions[0].n,
    immutableMismatch: immutableMismatch.slice(0, 20),
    provenanceSkippedForeign: foreign.size,
    blockers,
  };
}

/**
 * The ack of an apply. On `keyif_m9_catalog` it is the first 12 hex of the plan digest. On the room database it also covers what
 * the dry run found there (per-table created/updated/unchanged counts, categories and vendors to create), so an apply is only
 * accepted for the exact situation the owner read.
 */
export function applyAck(plan: MirrorPlan, report?: DryRunReport): string {
  if (plan.database !== M9_ROOM_DATABASE) return plan.digest.slice(0, 12);
  if (!report) throw new Error('dry_run_required');
  return createHash('sha256')
    .update(
      canonical({
        plan: plan.digest,
        tables: report.tables,
        categories: report.categories.missingSlugs,
        vendors: report.vendors,
        foreign: report.provenanceSkippedForeign,
      }),
    )
    .digest('hex')
    .slice(0, 12);
}

/** One transaction under the importer advisory lock; bounded waits; the database is re-asserted after BEGIN. */
export async function transaction<T>(
  client: pg.Client,
  target: ImportTarget,
  work: () => Promise<T>,
) {
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '300s'");
    await client.query("SET LOCAL TIME ZONE 'UTC'");
    const {
      rows: [row],
    } = await client.query('SELECT current_database() AS db');
    if (row.db !== target.database) throw new Error('unexpected_target');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('catalog-import'))");
    const result = await work();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // keep the original failure
    }
    throw error;
  }
}

/** Returns the keys of the rows this call INSERTED (an update of an existing row is not a creation). */
async function upsertRows(
  client: pg.Client,
  table: TableName,
  rows: Row[],
  stats: Stats,
): Promise<string[]> {
  const spec: TableSpec = SPECS[table];
  bump(stats, table, { planned: rows.length });
  const createdKeys: string[] = [];
  const step = rowsPerStatement(spec);
  for (let i = 0; i < rows.length; i += step) {
    const slice = rows.slice(i, i + step);
    const { text, values } = buildUpsert(spec, slice);
    const res = await client.query(text, values);
    if (spec.onConflict === 'nothing') bump(stats, table, { created: res.rowCount ?? 0 });
    else {
      const inserted = res.rows.filter((r) => r.inserted);
      createdKeys.push(...inserted.map((r) => String(r.key)));
      bump(stats, table, { created: inserted.length, updated: res.rows.length - inserted.length });
    }
  }
  const s = stats[table]!;
  s.unchanged = s.planned - s.created - s.updated;
  return createdKeys;
}

export interface ApplyInput {
  plan: MirrorPlan;
  toolCommit: string;
  /** Required on the room database: the ack the dry run printed (`applyAck`). */
  ack?: string;
}
export interface ApplyResult {
  batchId: string;
  stats: Stats;
  createdVendors: string[];
  reusedVendors: string[];
  boundVendors: string[];
  createdCategories: string[];
  moderatedProducts: number;
  provenanceSkippedForeign: number;
}
type CreatedLists = {
  createdProductIds?: string[];
  createdVendors?: string[];
  createdCategories?: { slug: string; id: string }[];
};
/**
 * Records what THIS batch created, inside the caller's transaction, so a rollback never touches pre-existing rows. Only batches
 * born with `createdTracking` carry the lists (a batch applied before this existed has none and is rolled back by its provenance).
 */
async function recordCreated(client: pg.Client, batchId: string, patch: CreatedLists) {
  const {
    rows: [row],
  } = await client.query('SELECT counts FROM catalog_import_batches WHERE id=$1 FOR UPDATE', [
    batchId,
  ]);
  const counts = (row?.counts ?? {}) as Record<string, unknown>;
  if (counts.createdTracking !== true) return;
  const merged: Record<string, unknown[]> = {};
  for (const [key, add] of Object.entries(patch) as [string, unknown[]][]) {
    const previous = Array.isArray(counts[key]) ? (counts[key] as unknown[]) : [];
    const seen = new Set(previous.map((x) => canonical(x)));
    merged[key] = [...previous, ...add.filter((x) => !seen.has(canonical(x)))];
  }
  await client.query('UPDATE catalog_import_batches SET counts = counts || $2::jsonb WHERE id=$1', [
    batchId,
    JSON.stringify(merged),
  ]);
}
const MODERATE_SQL =
  "UPDATE products SET moderated_version=content_version, moderated_at=(now() AT TIME ZONE 'UTC') WHERE id = ANY($1::text[]) AND moderated_version IS DISTINCT FROM content_version";
/**
 * Products of `ids` that THIS batch created (this call's creations are recorded first; earlier ones come from the batch's own
 * record, or from its provenance rows for a batch that has no record). Moderation is never applied to any other product.
 */
async function batchOwned(client: pg.Client, batchId: string, ids: string[]): Promise<string[]> {
  const {
    rows: [row],
  } = await client.query('SELECT counts FROM catalog_import_batches WHERE id=$1', [batchId]);
  const counts = (row?.counts ?? {}) as Record<string, unknown>;
  if (counts.createdTracking === true) {
    const own = new Set(
      Array.isArray(counts.createdProductIds) ? (counts.createdProductIds as string[]) : [],
    );
    return ids.filter((id) => own.has(id));
  }
  const { rows } = await client.query(
    'SELECT product_id FROM catalog_source_products WHERE batch_id=$1 AND product_id = ANY($2::text[])',
    [batchId, ids],
  );
  return rows.map((r) => r.product_id as string);
}

/** Creates the placeholder vendor (user, approved profile on `vendor_free`, import binding), as `createImporterVendor` does. */
async function createVendor(
  client: pg.Client,
  vendor: VendorPlan,
  batchId: string,
  passwordHash: string,
  planId: string,
  stats: Stats,
) {
  const userId = mirrorId('users', vendor.slug);
  await upsertRows(
    client,
    'users',
    [
      {
        id: userId,
        email: `${vendor.slug}@catalog.invalid`,
        password_hash: passwordHash,
        role: 'VENDOR_USER',
        name: vendor.name,
        email_verified: true,
      },
    ],
    stats,
  );
  await upsertRows(
    client,
    'vendor_profiles',
    [
      {
        id: vendor.id,
        user_id: userId,
        company_name: vendor.name,
        slug: vendor.slug,
        tax_id: `import-${vendor.id}`,
        description: vendor.description,
        status: 'APPROVED',
        plan_id: planId,
        contact_prefs: vendor.contactPrefs,
      },
    ],
    stats,
  );
  await upsertRows(
    client,
    'catalog_import_vendors',
    [
      {
        id: mirrorId('catalog_import_vendors', vendor.slug),
        batch_id: batchId,
        slug: vendor.slug,
        user_id: userId,
        vendor_profile_id: vendor.id,
      },
    ],
    stats,
  );
}

/** Spec section 4 order: preflight, batch row, vendors, categories, product chunks (with provenance), families. */
export async function applyPlan(
  client: pg.Client,
  target: ImportTarget,
  input: ApplyInput,
): Promise<ApplyResult> {
  const { plan } = input;
  if (plan.errors.length) throw new Error('plan_has_errors');
  if (!/^[a-f0-9]{7,40}$/.test(input.toolCommit)) throw new Error('tool_commit_required');
  await assertLocalServer(client, target.serverAddr);
  const pre = await preflight(client);
  if (!pre.ok) throw new Error(`preflight_failed:${pre.problems.join(';')}`);
  if (plan.database === M9_ROOM_DATABASE) {
    // The room database: the dry run is repeated in this very session, nothing is written when it has a blocker, and the ack
    // must be the one printed for exactly this situation.
    const report = await dryRunReport(client, plan);
    if (report.blockers.length) throw new Error(`blocked:${report.blockers.join(';')}`);
    if (input.ack !== applyAck(plan, report)) throw new Error('mutation_ack_required');
  }
  const stats: Stats = {};
  const batchId = batchIdOf(plan);

  // 2. batch row first: catalog_import_vendors.batch_id is a NOT NULL FK to it. A new batch records what it creates (rollback scope).
  await transaction(client, target, () =>
    upsertRows(
      client,
      'catalog_import_batches',
      [
        {
          ...batchRow(plan, input.toolCommit),
          counts: {
            ...plan.counts,
            createdTracking: true,
            createdProductIds: [],
            createdVendors: [],
            createdCategories: [],
          },
        },
      ],
      stats,
    ),
  );

  // 3. vendors (find by slug; create the missing ones; every reused one gets its import binding if it has none). The state is read
  //    again inside the transaction, after the advisory lock; hashing is slow, so it happens before and only for absent vendors.
  const hashes = new Map<string, string>();
  const early = await vendorState(client, plan);
  if (early.toCreate.length) {
    const { randomUnusablePasswordHash } = await import('./apply.js');
    for (const v of early.toCreate) hashes.set(v.slug, await randomUnusablePasswordHash());
  }
  const vendors = await transaction(client, target, async () => {
    const state = await vendorState(client, plan);
    if (state.toCreate.some((v) => !hashes.has(v.slug))) throw new Error('vendor_state_changed');
    if (state.toCreate.length) {
      const {
        rows: [planRow],
      } = await client.query("SELECT id FROM plan_definitions WHERE code='vendor_free'");
      for (const v of state.toCreate)
        await createVendor(client, v, batchId, hashes.get(v.slug)!, planRow.id as string, stats);
    }
    await upsertRows(
      client,
      'catalog_import_vendors',
      state.unbound.map((v) => ({
        id: mirrorId('catalog_import_vendors', v.slug),
        batch_id: batchId,
        slug: v.slug,
        user_id: v.userId,
        vendor_profile_id: v.id,
      })),
      stats,
    );
    await recordCreated(client, batchId, { createdVendors: state.toCreate.map((v) => v.slug) });
    return state;
  });
  const vendorIds = vendors.ids;

  // 4. categories (slug match; create the missing ones parent first; a parent mismatch is a hard failure).
  const createdCategories: string[] = [];
  const categoryIds = await transaction(client, target, async () => {
    const state = await categoryState(client, plan);
    if (state.parentMismatch.length)
      throw new Error(`category_parent_mismatch:${state.parentMismatch[0]}`);
    const made: { slug: string; id: string }[] = [];
    for (const c of state.missing) {
      const parentId = c.parentSlug ? state.ids.get(c.parentSlug) : null;
      if (c.parentSlug && !parentId) throw new Error(`category_parent_missing:${c.slug}`);
      await upsertRows(
        client,
        'categories',
        [
          {
            id: c.id,
            parent_id: parentId ?? null,
            name: c.name,
            name_en: c.nameEn,
            room_types: c.roomTypes,
            slug: c.slug,
            depth: c.depth,
            sort_order: c.sortOrder,
            status: 'ACTIVE',
          },
        ],
        stats,
      );
      state.ids.set(c.slug, c.id);
      createdCategories.push(c.slug);
      made.push({ slug: c.slug, id: c.id });
    }
    await recordCreated(client, batchId, { createdCategories: made });
    return state.ids;
  });

  // 5. products with images, asset, variants, surface spec and provenance, 200 per transaction. Every product is marked
  //    moderated at its current content version, as the seed importers do, so the 4718 rows do not land in the moderation queue.
  let provenanceSkippedForeign = 0;
  let moderatedProducts = 0;
  for (let i = 0; i < plan.products.length; i += PRODUCT_CHUNK) {
    const chunk = plan.products.slice(i, i + PRODUCT_CHUNK);
    await transaction(client, target, async () => {
      const ids = chunk.map((p) => p.id);
      const foreign = await foreignProvenanceIds(client, ids);
      provenanceSkippedForeign += [...foreign].filter((id) => ids.includes(id)).length;
      const rows = chunk.map((p) => concreteRows(p, { vendorIds, categoryIds, batchId }, foreign));
      // kind and vendor_id are immutable (triggers): an existing row that disagrees aborts the run before any write.
      const stored = await readExisting(client, SPECS.products, ids);
      for (const r of rows) {
        const old = stored.get(String(r.products.id));
        if (old && differingColumns(SPECS.products, r.products, old).immutableMismatch.length)
          throw new Error(`immutable_mismatch:${String(r.products.slug)}`);
      }
      const createdProducts = await upsertRows(
        client,
        'products',
        rows.map((r) => r.products),
        stats,
      );
      for (const t of CHILD_TABLES)
        await upsertRows(
          client,
          t,
          rows.flatMap((r) => r[t]),
          stats,
        );
      await recordCreated(client, batchId, { createdProductIds: createdProducts });
      // After the images (their trigger bumps content_version), and only for products this batch created.
      moderatedProducts +=
        (await client.query(MODERATE_SQL, [await batchOwned(client, batchId, ids)])).rowCount ?? 0;
    });
  }

  // Families (only the complete ones are in the plan), after every member exists.
  if (plan.families.length)
    await transaction(client, target, async () => {
      await upsertRows(
        client,
        'product_families',
        plan.families.map((f) => ({
          ...f.family,
          vendor_id: vendorIds.get(String(f.family.vendor_id)) ?? f.family.vendor_id,
        })),
        stats,
      );
      await upsertRows(
        client,
        'product_family_members',
        plan.families.flatMap((f) => f.members),
        stats,
      );
    });

  return {
    batchId,
    stats,
    createdVendors: vendors.toCreate.map((v) => v.slug),
    reusedVendors: [...vendors.existing.keys()],
    boundVendors: vendors.unbound.map((v) => v.slug),
    createdCategories,
    moderatedProducts,
    provenanceSkippedForeign,
  };
}

/** Post-apply assertions (spec section 7.2, scoped to the planned products). Each entry is a count of violations; all must be 0. */
export async function verifyApplied(client: pg.Client, plan: MirrorPlan) {
  const ids = plan.products.map((p) => p.id);
  const base = `${plan.assetBase}/%`;
  const checks: Record<string, string> = {
    objectsWithoutOneCurrentAsset: `SELECT count(*)::int AS n FROM products p WHERE p.id = ANY($1::text[]) AND p.kind='OBJECT' AND (SELECT count(*) FROM assets_3d a WHERE a.product_id=p.id AND a.is_current AND a.status='VALIDATED') <> 1`,
    surfacesWithoutSpec: `SELECT count(*)::int AS n FROM products p WHERE p.id = ANY($1::text[]) AND p.kind='SURFACE' AND NOT EXISTS (SELECT 1 FROM product_surface_specs s WHERE s.product_id=p.id)`,
    openingProductsWithoutSpec: `SELECT count(*)::int AS n FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = ANY($1::text[]) AND c.slug IN ('kapi','pencere') AND NOT EXISTS (SELECT 1 FROM product_opening_specs s WHERE s.product_id=p.id)`,
    foreignImageHosts: `SELECT count(*)::int AS n FROM product_images i WHERE i.product_id = ANY($1::text[]) AND i.url NOT LIKE $2`,
    foreignGlbHosts: `SELECT count(*)::int AS n FROM assets_3d a WHERE a.product_id = ANY($1::text[]) AND (a.glb_url NOT LIKE $2 OR (a.mobile_glb_url IS NOT NULL AND a.mobile_glb_url NOT LIKE $2) OR (a.fold_glb_url IS NOT NULL AND a.fold_glb_url NOT LIKE $2) OR (a.fold_mobile_glb_url IS NOT NULL AND a.fold_mobile_glb_url NOT LIKE $2))`,
    aboWithoutCcBy: `SELECT count(*)::int AS n FROM catalog_source_products sp WHERE sp.product_id = ANY($1::text[]) AND sp.source='abo' AND NOT EXISTS (SELECT 1 FROM catalog_source_models m WHERE m.source_product_id=sp.id AND m.licence_id='CC-BY-4.0')`,
  };
  const out: Record<string, number> = {};
  for (const [name, text] of Object.entries(checks)) {
    const res = await client.query(text, name.startsWith('foreign') ? [ids, base] : [ids]);
    out[name] = res.rows[0].n as number;
  }
  return out;
}

export interface RollbackPreview {
  batchId: string;
  batchExists: boolean;
  alreadyRolledBack: boolean;
  /** True when the batch recorded what it created (`createdTracking`); false for a batch applied before that existed. */
  tracked: boolean;
  counts: Record<string, number>;
  deletableProductIds: string[];
  familyIds: string[];
  createdCategories: { slug: string; id: string }[];
  /** Slugs of vendors this batch created; null = untracked batch (every vendor bound in it is treated as created). */
  createdVendors: string[] | null;
  ack: string;
}
/**
 * Read-only: what a rollback of `batchId` would delete. The scope is exactly what the batch created: the product ids recorded in
 * its counts at apply time (a batch without that record falls back to the products whose provenance row names the batch).
 * A product that existed before the batch, or that carries provenance of another batch, is never listed. The ack digest covers
 * the target, the batch and these counts.
 */
export async function rollbackPreview(
  client: pg.Client,
  target: ImportTarget,
  plan: MirrorPlan,
  batchId: string,
): Promise<RollbackPreview> {
  if (batchId !== batchIdOf(plan)) throw new Error('batch_mismatch');
  const batch = await client.query(
    'SELECT rolled_back_at IS NOT NULL AS rolled, counts FROM catalog_import_batches WHERE id=$1',
    [batchId],
  );
  const stored = (batch.rows[0]?.counts ?? {}) as Record<string, unknown>;
  const tracked = stored.createdTracking === true;
  const list = (key: string) => (Array.isArray(stored[key]) ? (stored[key] as unknown[]) : []);
  const candidates = tracked
    ? (list('createdProductIds') as string[])
    : (
        await client.query('SELECT product_id FROM catalog_source_products WHERE batch_id=$1', [
          batchId,
        ])
      ).rows.map((r) => r.product_id as string);
  const present = new Set<string>();
  const others = new Set<string>();
  for (let i = 0; i < candidates.length; i += SELECT_KEYS) {
    const part = candidates.slice(i, i + SELECT_KEYS);
    for (const r of (
      await client.query('SELECT id FROM products WHERE id = ANY($1::text[])', [part])
    ).rows)
      present.add(r.id as string);
    for (const r of (
      await client.query(
        'SELECT product_id FROM catalog_source_products WHERE product_id = ANY($1::text[]) AND batch_id <> $2',
        [part, batchId],
      )
    ).rows)
      others.add(r.product_id as string);
  }
  const deletableProductIds = candidates.filter((id) => present.has(id) && !others.has(id));
  const familyIds = plan.families.map((f) => String(f.family.id));
  const createdCategories = list('createdCategories') as { slug: string; id: string }[];
  const createdVendors = tracked ? (list('createdVendors') as string[]) : null;
  const count = async (text: string, values: unknown[]) =>
    ((await client.query(text, values)).rows[0].n as number) ?? 0;
  const counts = {
    catalog_source_images: await count(
      'SELECT count(*)::int AS n FROM catalog_source_images i JOIN catalog_source_models m ON m.id=i.source_model_id WHERE m.batch_id=$1',
      [batchId],
    ),
    catalog_source_textures: await count(
      'SELECT count(*)::int AS n FROM catalog_source_textures WHERE batch_id=$1',
      [batchId],
    ),
    catalog_source_models: await count(
      'SELECT count(*)::int AS n FROM catalog_source_models WHERE batch_id=$1',
      [batchId],
    ),
    catalog_source_families: await count(
      'SELECT count(*)::int AS n FROM catalog_source_families WHERE batch_id=$1',
      [batchId],
    ),
    catalog_source_products: await count(
      'SELECT count(*)::int AS n FROM catalog_source_products WHERE batch_id=$1',
      [batchId],
    ),
    products: deletableProductIds.length,
    product_families: familyIds.length,
    categories: createdCategories.length,
    catalog_import_vendors: await count(
      'SELECT count(*)::int AS n FROM catalog_import_vendors WHERE batch_id=$1',
      [batchId],
    ),
  };
  const ack = createHash('sha256')
    .update(
      canonical({
        mode: 'rollback',
        database: target.database,
        batchId,
        tracked,
        counts,
        createdVendors,
      }),
    )
    .digest('hex')
    .slice(0, 12);
  return {
    batchId,
    batchExists: !!batch.rowCount,
    alreadyRolledBack: !!batch.rows[0]?.rolled,
    tracked,
    counts,
    deletableProductIds,
    familyIds,
    createdCategories,
    createdVendors,
    ack,
  };
}

/** Provenance first (all FKs are RESTRICT), then products (cascade), families, vendors and categories this batch created, the batch row last. */
export async function applyRollback(
  client: pg.Client,
  target: ImportTarget,
  preview: RollbackPreview,
) {
  if (!preview.batchExists) throw new Error('batch_not_found');
  await assertLocalServer(client, target.serverAddr);
  const id = preview.batchId;
  return transaction(client, target, async () => {
    const deleted: Record<string, number> = {};
    const run = async (name: string, text: string, values: unknown[]) => {
      deleted[name] = (await client.query(text, values)).rowCount ?? 0;
    };
    await run(
      'catalog_source_images',
      'DELETE FROM catalog_source_images WHERE source_model_id IN (SELECT id FROM catalog_source_models WHERE batch_id=$1)',
      [id],
    );
    await run('catalog_source_textures', 'DELETE FROM catalog_source_textures WHERE batch_id=$1', [
      id,
    ]);
    await run('catalog_source_models', 'DELETE FROM catalog_source_models WHERE batch_id=$1', [id]);
    await run('catalog_source_families', 'DELETE FROM catalog_source_families WHERE batch_id=$1', [
      id,
    ]);
    await run('catalog_source_products', 'DELETE FROM catalog_source_products WHERE batch_id=$1', [
      id,
    ]);
    let products = 0;
    for (let i = 0; i < preview.deletableProductIds.length; i += SELECT_KEYS)
      products +=
        (
          await client.query('DELETE FROM products WHERE id = ANY($1::text[])', [
            preview.deletableProductIds.slice(i, i + SELECT_KEYS),
          ])
        ).rowCount ?? 0;
    deleted.products = products;
    await run(
      'product_families',
      'DELETE FROM product_families f WHERE f.id = ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM product_family_members m WHERE m.family_id=f.id)',
      [preview.familyIds],
    );
    // Vendors: the binding of this batch always goes; the profile and user only when this batch created them (an untracked batch
    // created every vendor bound in it), and never while the vendor still owns products.
    const { rows: bound } = await client.query(
      'SELECT id, slug, user_id, vendor_profile_id FROM catalog_import_vendors WHERE batch_id=$1',
      [id],
    );
    for (const b of bound) {
      const created = preview.createdVendors === null || preview.createdVendors.includes(b.slug);
      const owns = await client.query('SELECT 1 FROM products WHERE vendor_id=$1 LIMIT 1', [
        b.vendor_profile_id,
      ]);
      if (created && owns.rowCount) continue;
      await client.query('DELETE FROM catalog_import_vendors WHERE id=$1', [b.id]);
      if (!created) continue;
      await client.query('DELETE FROM vendor_profiles WHERE id=$1', [b.vendor_profile_id]);
      await client.query('DELETE FROM users WHERE id=$1', [b.user_id]);
    }
    // Categories this batch created, deepest first; one that is still in use (or protected by another reference) stays.
    let removed = 0;
    for (const c of [...preview.createdCategories].reverse()) {
      await client.query('SAVEPOINT category_delete');
      try {
        const res = await client.query(
          `DELETE FROM categories c WHERE c.id=$1 AND c.slug=$2
             AND NOT EXISTS (SELECT 1 FROM products p WHERE p.category_id=c.id)
             AND NOT EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id=c.id)`,
          [c.id, c.slug],
        );
        removed += res.rowCount ?? 0;
        await client.query('RELEASE SAVEPOINT category_delete');
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT category_delete');
      }
    }
    deleted.categories = removed;
    // A vendor kept because it still owns products keeps its binding, and with it the batch row (FK).
    await run(
      'catalog_import_batches',
      'DELETE FROM catalog_import_batches WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM catalog_import_vendors WHERE batch_id=$1)',
      [id],
    );
    return deleted;
  });
}
