import { randomBytes, randomUUID } from 'node:crypto';
import { argon2id } from 'hash-wasm';
import type pg from 'pg';
import type { OpeningDeltaFamily } from '@keyif/catalog-manifest/opening-delta';
import {
  isTextileSetRecord,
  openingSpecOf,
  sha256,
  stableJson,
} from '@keyif/catalog-manifest';
import { curtainTypeOfModelKey } from '@keyif/catalog-manifest/curtain-types-g3a';
import {
  HeightMapSchema,
  planSeedImport,
  planSourceOf,
  uuid5,
  type PlanInput,
  type PlanSource,
} from '@keyif/catalog-manifest/seed-import';
import type { ImportTarget } from './profile.js';
import { assertImportableCategory } from './reserved-categories.js';
import { requireVendorFreePlan, scopeOfSource, snapshot } from './snapshot.js';
import { flagTestListing } from './test-listing.js';
/**
 * Review m9 (owner decision 2026-10-28): the importer vendors get a password hash of a secret that exists only inside
 * this function: 32 bytes from `crypto.randomBytes`, hashed with the API's own argon2id scheme (same parameters and
 * encoding as `apps/api/src/auth/password.ts`, so `verifyPassword` accepts the format), never returned, logged or
 * stored. Nobody can log in until a person is bound through the vendor flow. One fresh hash per vendor per apply.
 */
export async function randomUnusablePasswordHash(): Promise<string> {
  return argon2id({
    password: randomBytes(32).toString('hex'),
    salt: randomBytes(16),
    parallelism: 4,
    iterations: 3,
    memorySize: 65536,
    hashLength: 32,
    outputType: 'encoded',
  });
}
export interface StagedRecord {
  heightMap: unknown;
  mobile: { sha256: string; bytes: number };
}
export type HeadVerifier = (input: {
  url: string;
  key: string;
  bytes: number;
}) => Promise<{ status: number; bytes: number }>;

/** CV2-05f3: the first object that failed a public preflight; keys are public uuid paths, nothing secret. */
export interface PreflightFailure {
  key: string;
  /** `status 404 bytes 0/123`, `error http_timeout` or `not_in_upload_plan`. */
  reason: string;
}
export const preflightCheckReason = (check: { status: number; bytes: number }, expected: number) =>
  `status ${check.status} bytes ${check.bytes}/${expected}`;
export const preflightErrorReason = (error: unknown) =>
  `error ${error instanceof Error ? error.message : String(error)}`;
/**
 * The unchanged machine code `public_object_preflight_failed`, with the first failure written as one stderr line and kept as
 * the error's `cause`, so an operator can tell which object (and why) stopped the chunk.
 */
export function publicPreflightFailed(failure: PreflightFailure): Error {
  process.stderr.write(`public preflight: first failure ${failure.key} ${failure.reason}\n`);
  return new Error('public_object_preflight_failed', { cause: failure });
}
export interface ApplyInput {
  plan: PlanInput;
  target: ImportTarget;
  planSha256: string;
  yes: boolean;
  toolCommit: string;
  /** Bundle-path stage output; omitted for committed metadata, which carries it (`local-seed`). */
  staged?: Readonly<Record<string, StagedRecord>>;
  verifyPublicObject?: HeadVerifier;
  /**
   * CV2-16d1: status the created products start in. `ACTIVE` (default) is the seed's behaviour; `INACTIVE` is the hidden-first
   * apply of the opening delta (tooling flips only ACTIVE <-> INACTIVE afterwards, `rollback.ts`).
   */
  initialStatus?: 'ACTIVE' | 'INACTIVE';
  /**
   * CV2-16d1: explicit `modelId`s; only those CREATE rows are written, every other row stays planned (the canary). An id the plan
   * does not know is `only_unknown_model`; a known id that is not CREATE (already imported) is skipped.
   */
  only?: readonly string[];
  /**
   * CV2-16d1: the second step after a canary. The named batch must be APPLIED and hold exactly the products of `modelIds`
   * (`canary_batch_mismatch` otherwise); the plan (and so its sha) is recomputed from the database, so the sha passed to this
   * apply is the one printed by `plan` AFTER the canary (2 NOOP + the rest CREATE), never the canary's own.
   */
  afterCanary?: { batchId: string; modelIds: readonly string[] };
  /** CV2-16g1a: `modelKey -> description` (the seed path writes none; the opening delta supplies reviewed copy). */
  descriptions?: Readonly<Record<string, string>>;
  /**
   * CV2-16g1a: the SIZE families of the opening delta. After the products of a run are written, every family whose members ALL exist
   * (written by this run or an earlier one) and that has no row yet is written in the same transaction: `product_families`,
   * `product_family_members` (anchor default) and the `catalog_source_families` provenance row. A canary run therefore writes none of the
   * families whose members it does not complete; hidden/INACTIVE status needs no family handling (it is per product).
   */
  families?: readonly OpeningDeltaFamily[];
}
export const INSERT_COLUMNS = {
  users: ['id', 'email', 'password_hash', 'role', 'name', 'email_verified', 'updated_at'],
  vendor_profiles: [
    'id',
    'user_id',
    'company_name',
    'slug',
    'tax_id',
    'description',
    'status',
    'plan_id',
    'contact_prefs',
    'updated_at',
  ],
  products: [
    'id',
    'kind',
    'vendor_id',
    'category_id',
    'name',
    'slug',
    'description',
    'price',
    'currency',
    'width',
    'depth',
    'height',
    'anchor_type',
    'fixture_type',
    'materials',
    'colours',
    'style_tags',
    'status',
    'is_bundle',
    'updated_at',
  ],
  assets_3d: [
    'id',
    'product_id',
    'tier',
    'source_format',
    'raw_object_key',
    'glb_object_key',
    'glb_url',
    'mobile_glb_url',
    'triangle_count',
    'file_size',
    'bounds_width',
    'bounds_height',
    'bounds_depth',
    'height_map',
    'version',
    'status',
    'is_current',
    'updated_at',
  ],
  product_images: ['id', 'product_id', 'url', 'object_key', 'width', 'height', 'sort_order'],
  // CV2-05v-6a: the model row names its own product (NOT NULL since 20261030090000): a missing column fails here, not in SQL.
  catalog_source_models: [
    'id',
    'batch_id',
    'source_product_id',
    'product_id',
    'model_key',
    'upstream_item_id',
    'asset_id',
    'category_slug',
    'mount',
    'record_sha256',
    'private_name',
    'licence',
    'attribution',
    'licence_id',
    'licence_url',
    'author',
    'changes',
    'photo_provenance',
    'scale_evidence',
    'derivation',
  ],
  // CV2-05v-6a: family tables, written by the wave-2 attach path (05v-6c); the contract is pinned now so the first writer cannot drift.
  product_families: ['id', 'vendor_id'],
  product_family_members: [
    'product_id',
    'family_id',
    'label',
    'axis',
    'colour_hex',
    'is_default',
    'sort_order',
  ],
  // CV2-16b1a: the surface path (`surface.ts`). Only these two tables join the global contract.
  product_surface_specs: [
    'product_id',
    'targets',
    'price_unit',
    'repeat_width',
    'repeat_height',
    'color_map_url',
    'normal_map_url',
    'roughness_map_url',
    'paint_hex',
    'paint_code',
    'coverage_m2_per_litre',
    'coats',
    // CV2-18: the importer never invents a waste override or pack size (NULL = category default / not sold in packs).
    'waste_pct',
    'pack_m2',
  ],
  catalog_source_textures: [
    'id',
    'batch_id',
    'source_product_id',
    'slot',
    'variant_key',
    'shared',
    'sha256',
    'object_key',
    'product_image_id',
    'source',
    'asset_id',
    'licence_id',
    'licence_url',
    'author',
    'source_url',
    'changes',
  ],
} satisfies Record<string, readonly string[]>;
/**
 * CV2-16b1a: per-kind contracts of a table that has no global one. The surface path writes `catalog_source_products` with
 * `record_sha256` through `catalog_source_products:surface`; the seed/bulk/attach writes of that table (without `record_sha256`)
 * stay outside any contract exactly as before, so `insert_columns_changed` keeps its meaning for them.
 */
export const KIND_INSERT_COLUMNS = {
  'catalog_source_products:surface': [
    'id',
    'batch_id',
    'source',
    'product_key',
    'product_id',
    'record_sha256',
  ],
  // CV2-16b1b: the colourways of a textured surface (MATERIAL, value = the variant colour-map URL, priceDelta 0, stock fields NULL).
  'product_variants:surface': [
    'id',
    'product_id',
    'name',
    'type',
    'value',
    'price_delta',
    'available',
    'sort_order',
    'sku',
    'stock',
    'min_stock',
    'lead_time_days',
  ],
  // CV2-16c1: the object path (`object.ts`) writes the same columns through its own sibling contract; `:surface` is unchanged.
  'catalog_source_products:object': [
    'id',
    'batch_id',
    'source',
    'product_key',
    'product_id',
    'record_sha256',
  ],
  // CV2-04g S3: a recessed ceiling downlight (object wave `rec`) writes its recess metadata with the row: the base columns plus the two
  // recess columns (`recess_depth` in metres, `recess_shape` CIRCLE). Every other `assets_3d` write keeps the global contract.
  'assets_3d:object-recess': [...INSERT_COLUMNS.assets_3d, 'recess_depth', 'recess_shape'],
  // CV2-24 4c: a duvet or bedspread (object record with `drape`) writes its drape metadata and the folded model with the row: the base columns
  // plus the six drape and seven fold columns, ALL thirteen always present (fold null when the record has no fold). Never together with recess.
  'assets_3d:object-drape': [
    ...INSERT_COLUMNS.assets_3d,
    'drape_version',
    'drape_side',
    'drape_foot',
    'drape_down',
    'drape_ref_w',
    'drape_ref_l',
    'fold_glb_url',
    'fold_mobile_glb_url',
    'fold_bounds_width',
    'fold_bounds_depth',
    'fold_bounds_height',
    'fold_triangle_count',
    'fold_file_size',
  ],
  // CV2-16d1: the opening spec of a door/window written by the seed path, with the 16d0a columns (clear size = nominal, sill, slide depth, stack hint) and, since CV2-16g1b-1a-i, `slide_mode`.
  'product_opening_specs:seed': [
    'product_id',
    'opening_type',
    'operation',
    'clear_width',
    'clear_height',
    'sill_height',
    'slide_depth',
    'stack_hint',
    'slide_mode',
  ],
  // CV2-21 21a0: the curtain type of a G3a textile record, from the shared constant map (never from the record, so no pinned digest moves).
  'product_curtain_specs:seed': ['product_id', 'curtain_type'],
} satisfies Record<string, readonly string[]>;
export type KindContract = keyof typeof KIND_INSERT_COLUMNS;
/** Timestamp sentinel: `timestamp without time zone` columns hold UTC, written from SQL (never a JS Date). */
export const SQL_NOW = Symbol('sql-now');
const NOW_SQL = "(now() AT TIME ZONE 'UTC')";
export type ImportTable =
  | keyof typeof INSERT_COLUMNS
  | 'catalog_import_batches'
  | 'catalog_import_vendors'
  | 'catalog_source_products'
  | 'catalog_source_families'
  | 'catalog_source_images'
  | 'product_opening_specs'
  | 'product_curtain_specs'
  | 'product_variants';
/** The table a per-kind contract key writes (`<table>:<kind>`). */
const tableOfContract = (key: KindContract) => key.slice(0, key.indexOf(':')) as ImportTable;
const quoteIdent = (value: string) => `"${value.replace(/"/g, '""')}"`;
/** Table and column names are closed application constants (typed); values are always bound. */
export async function insert(
  client: pg.Client,
  table: ImportTable,
  data: Record<string, unknown>,
  kindContract?: KindContract,
) {
  const names = Object.keys(data);
  if (kindContract && tableOfContract(kindContract) !== table)
    throw new Error('insert_columns_changed');
  const contract = kindContract
    ? KIND_INSERT_COLUMNS[kindContract]
    : (INSERT_COLUMNS as Record<string, readonly string[] | undefined>)[table];
  if (contract && (names.length !== contract.length || names.some((n) => !contract.includes(n))))
    throw new Error('insert_columns_changed');
  const values: unknown[] = [];
  const slots = names.map((n) => {
    const value = data[n];
    if (value === SQL_NOW) return NOW_SQL;
    values.push(value);
    return `$${values.length}`;
  });
  await client.query(
    `INSERT INTO ${quoteIdent(table)} (${names.map(quoteIdent).join(',')}) VALUES (${slots.join(',')})`,
    values,
  );
}
/**
 * One transaction under the importer advisory lock. Bounded waits (a stuck admin transaction cannot hold
 * the importer forever) and the connected database is re-asserted against the target after BEGIN.
 */
export async function transaction<T>(
  client: pg.Client,
  target: ImportTarget,
  work: () => Promise<T>,
): Promise<T> {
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
/** Whole-row fingerprint of a vendor's profile and user, taken by `apply` and compared by `rollback`. */
export async function vendorFingerprint(client: pg.Client, vendorProfileId: string) {
  const row = await client.query(
    "SELECT md5(to_jsonb(v)::text || '|' || to_jsonb(u)::text) AS h FROM vendor_profiles v JOIN users u ON u.id=v.user_id WHERE v.id=$1",
    [vendorProfileId],
  );
  return (row.rows[0]?.h ?? null) as string | null;
}
/**
 * CV2-16d1: the canary batch named by `afterCanary` must be an APPLIED SEED batch whose products are exactly the canary models
 * (resolved to product keys through the plan source). Runs inside the apply transaction, so it cannot race the lock.
 */
async function assertCanaryBatch(
  client: pg.Client,
  source: PlanSource,
  canary: { batchId: string; modelIds: readonly string[] },
) {
  const keys = canary.modelIds.map(
    (id) => source.records.find((s) => s.record.modelId === id)?.record.productKey,
  );
  if (!canary.modelIds.length || keys.some((k) => !k)) throw new Error('canary_batch_mismatch');
  const batch = await client.query(
    'SELECT status::text AS status, kind::text AS kind FROM catalog_import_batches WHERE id=$1',
    [canary.batchId],
  );
  if (batch.rows[0]?.status !== 'APPLIED' || batch.rows[0]?.kind !== 'SEED')
    throw new Error('canary_batch_mismatch');
  const held = await client.query(
    'SELECT product_key FROM catalog_source_products WHERE batch_id=$1 ORDER BY product_key',
    [canary.batchId],
  );
  const expected = [...(keys as string[])].sort();
  const actual = held.rows.map((r) => r.product_key as string);
  if (actual.length !== expected.length || actual.some((k, i) => k !== expected[i]))
    throw new Error('canary_batch_mismatch');
}
export async function apply(client: pg.Client, input: ApplyInput) {
  if (
    !input.yes ||
    !/^[a-f0-9]{64}$/.test(input.planSha256) ||
    !/^[a-f0-9]{7,40}$/.test(input.toolCommit)
  )
    throw new Error('mutation_ack_required');
  const source = planSourceOf(input.plan);
  const stagedAll = input.staged ?? source.staged;
  if (!stagedAll) throw new Error('stage_required');
  const plan = (locked: boolean) =>
    snapshot(client, locked, scopeOfSource(source)).then((snap) =>
      planSeedImport({ ...input.plan, snapshot: requireVendorFreePlan(snap) }),
    );
  // Spec §2.4 / F6: apply refuses to start unless a planned primary object is publicly reachable with
  // the expected length. It runs before BEGIN so no network I/O happens while the advisory lock is held.
  const onlyIds = input.only ? new Set(input.only) : null;
  const modelIdOf = new Map(source.records.map((s) => [s.record.modelKey, s.record.modelId]));
  if (onlyIds) {
    const known = new Set(modelIdOf.values());
    if (onlyIds.size !== input.only!.length || [...onlyIds].some((id) => !known.has(id)))
      throw new Error('only_unknown_model');
  }
  const early = await plan(false);
  if (early.planSha256 !== input.planSha256) throw new Error('plan_stale');
  if (early.counts.BLOCK) throw new Error('plan_blocked');
  const firstCreate = early.records.find(
    (r) => r.class === 'CREATE' && (!onlyIds || onlyIds.has(modelIdOf.get(r.modelKey)!)),
  );
  if (firstCreate) {
    if (!input.verifyPublicObject) throw new Error('public_object_preflight_unavailable');
    const first = early.uploadPlan.find((o) => o.key === firstCreate.objectKeys.primary)!;
    const check = await input.verifyPublicObject({
      url: `${input.target.publicUrl.replace(/\/$/, '')}/${first.key}`,
      key: first.key,
      bytes: first.bytes,
    });
    if (check.status !== 200 || check.bytes !== first.bytes)
      throw publicPreflightFailed({
        key: first.key,
        reason: preflightCheckReason(check, first.bytes),
      });
  }
  // Hashing is slow (64 MiB, 3 passes): do it before the transaction and its advisory lock, one hash per vendor.
  const passwordHashes = new Map<string, string>();
  for (const v of early.vendors)
    if (v.state === 'absent') passwordHashes.set(v.slug, await randomUnusablePasswordHash());
  return transaction(client, input.target, async () => {
    // Re-read the rows the plan depends on under FOR SHARE after the lock; any drift is plan_stale.
    const current = await plan(true);
    if (current.planSha256 !== input.planSha256) throw new Error('plan_stale');
    if (current.counts.BLOCK) throw new Error('plan_blocked');
    if (input.afterCanary) await assertCanaryBatch(client, source, input.afterCanary);
    const creates = current.records.filter(
      (r) => r.class === 'CREATE' && (!onlyIds || onlyIds.has(modelIdOf.get(r.modelKey)!)),
    );
    if (!creates.length) return { batchId: null, counts: current.counts };
    for (const row of creates) {
      const staged = stagedAll[row.modelKey];
      if (!staged) throw new Error('stage_required');
      // m6: the height map is stored verbatim, so its shape is validated here as well as in `stage`.
      if (!HeightMapSchema.safeParse(staged.heightMap).success)
        throw new Error('height_map_invalid');
    }
    const batchId = randomUUID();
    await insert(client, 'catalog_import_batches', {
      id: batchId,
      kind: 'SEED',
      status: 'APPLIED',
      profile: input.target.profile,
      tool_commit: input.toolCommit,
      plan_sha256: current.planSha256,
      upload_plan_sha256: current.uploadPlanSha256,
      manifests_sha256: current.inputs.manifestsSha256,
      registry_sha256: current.inputs.registrySha256,
      report_sha256: current.inputs.reportSha256,
      selection_sha256: current.inputs.selectionSha256,
      metadata_sha256: metadataDigest({
        manifestPart: source.manifestPartSha256,
        staged: Object.fromEntries(
          source.records.map((x) => [
            x.record.modelKey,
            stagedAll[x.record.modelKey]
              ? {
                  heightMap: stagedAll[x.record.modelKey]!.heightMap,
                  mobile: stagedAll[x.record.modelKey]!.mobile,
                }
              : null,
          ]),
        ),
      }),
      counts: JSON.stringify(current.counts),
    });
    for (const vendor of current.vendors.filter(
      (v) => v.state === 'absent' && creates.some((r) => r.vendorSlug === v.slug),
    ))
      await createImporterVendor(client, {
        batchId,
        id: vendor.id,
        slug: vendor.slug,
        name: vendor.name,
        email: vendor.userEmail,
        description: source.vendors.find((v) => v.slug === vendor.slug)!.description,
        passwordHash: passwordHashes.get(vendor.slug)!,
      });
    for (const row of creates) {
      const entry = source.records.find((s) => s.record.modelKey === row.modelKey)!;
      const m = entry.record;
      const vendor = await client.query(
        'SELECT vendor_profile_id FROM catalog_import_vendors WHERE slug=$1',
        [row.vendorSlug],
      );
      const category = await client.query('SELECT id FROM categories WHERE slug=$1', [
        assertImportableCategory(m.categorySlug),
      ]);
      await insertRecord(
        client,
        entry,
        batchId,
        vendor.rows[0].vendor_profile_id,
        category.rows[0].id,
        input,
        stagedAll[row.modelKey]!,
      );
    }
    const familiesWritten = await insertOpeningFamilies(
      client,
      input.families ?? [],
      batchId,
      creates,
    );
    // Baseline for rollback's "has a person touched this vendor?" test (any column of profile or user).
    const created = current.vendors.filter(
      (v) => v.state === 'absent' && creates.some((r) => r.vendorSlug === v.slug),
    );
    const vendorFingerprints: Record<string, string> = {};
    for (const v of created) vendorFingerprints[v.id] = (await vendorFingerprint(client, v.id))!;
    await client.query(
      'UPDATE catalog_import_batches SET counts = counts || $2::jsonb WHERE id=$1',
      [
        batchId,
        // CV2-16d1: a hidden-first batch records its initial status so `reactivate` (rollback.ts) knows its products are pending.
        JSON.stringify({
          vendorFingerprints,
          ...(input.initialStatus === 'INACTIVE' ? { initialStatus: 'INACTIVE' } : {}),
          // CV2-16d1: after a canary the plan counts say CREATE 8 while only some rows were written; `created` is what this batch wrote.
          ...(input.only || input.initialStatus === 'INACTIVE' ? { created: creates.length } : {}),
          ...(familiesWritten.length ? { openingFamilies: familiesWritten } : {}),
        }),
      ],
    );
    return { batchId, counts: current.counts };
  });
}
/**
 * The importer vendor (placeholder user with an unusable password, APPROVED profile on `vendor_free`, inquiry off) and its binding
 * row, written inside the caller's batch transaction. Used by the seed `apply` and (CV2-16b1a) by the surface path when the vendor
 * is absent (a scratch database); the caller records the vendor fingerprint after its own inserts.
 */
export async function createImporterVendor(
  client: pg.Client,
  vendor: {
    batchId: string;
    id: string;
    slug: string;
    name: string;
    email: string;
    description: string;
    passwordHash: string;
  },
) {
  const userId = uuid5(`vendor:${vendor.slug}:user`);
  await insert(client, 'users', {
    id: userId,
    email: vendor.email,
    password_hash: vendor.passwordHash,
    role: 'VENDOR_USER',
    name: vendor.name,
    email_verified: true,
    updated_at: SQL_NOW,
  });
  await insert(client, 'vendor_profiles', {
    id: vendor.id,
    user_id: userId,
    company_name: vendor.name,
    slug: vendor.slug,
    tax_id: `import-${vendor.id}`,
    description: vendor.description,
    status: 'APPROVED',
    plan_id: (await client.query("SELECT id FROM plan_definitions WHERE code='vendor_free'"))
      .rows[0].id,
    contact_prefs: JSON.stringify({ inquiry: false }),
    updated_at: SQL_NOW,
  });
  await insert(client, 'catalog_import_vendors', {
    id: uuid5(`binding:${vendor.slug}`),
    batch_id: vendor.batchId,
    slug: vendor.slug,
    user_id: userId,
    vendor_profile_id: vendor.id,
  });
  return { userId };
}
/**
 * CV2-16g1a (spec rev 2 section 7.4): writes the opening delta's size families whose members all exist now and that are not written yet.
 * Same tables, provenance shape and DB triggers as the object path's `insertObjectFamily`; `catalog_source_families.source` is
 * `renoda-fixture` (migration 20261108120000). Idempotent: a family that already has its provenance row is skipped, a family with a
 * member still missing (a canary run) is left for the run that creates the member. Returns the family keys written.
 */
async function insertOpeningFamilies(
  client: pg.Client,
  families: readonly OpeningDeltaFamily[],
  batchId: string,
  creates: readonly { modelKey: string }[],
): Promise<string[]> {
  const written: string[] = [];
  const createdNow = new Set(creates.map((c) => c.modelKey));
  for (const family of families) {
    // Only a family this run touched can have become complete.
    if (!family.members.some((m) => createdNow.has(m.modelKey))) continue;
    const have = await client.query(
      'SELECT id FROM products WHERE id=ANY($1::text[]) ORDER BY id',
      [family.members.map((m) => m.productId)],
    );
    if (have.rowCount !== family.members.length) continue;
    const existing = await client.query(
      'SELECT 1 FROM catalog_source_families WHERE id=$1 OR family_id=$2',
      [family.sourceFamilyId, family.familyId],
    );
    if (existing.rowCount) continue;
    const vendor = await client.query('SELECT vendor_id FROM products WHERE id=$1', [
      family.anchorProductId,
    ]);
    await insert(client, 'product_families', {
      id: family.familyId,
      vendor_id: vendor.rows[0].vendor_id,
    });
    for (const m of family.members)
      await insert(client, 'product_family_members', {
        product_id: m.productId,
        family_id: family.familyId,
        label: m.label,
        axis: family.axis,
        colour_hex: null,
        is_default: m.isDefault,
        sort_order: m.sortOrder,
      });
    await insert(client, 'catalog_source_families', {
      id: family.sourceFamilyId,
      batch_id: batchId,
      source: family.anchorProductKey.slice(0, family.anchorProductKey.indexOf(':')),
      product_key: family.anchorProductKey,
      family_id: family.familyId,
      anchor_product_id: family.anchorProductId,
    });
    written.push(family.familyKey);
  }
  return written;
}
export async function insertRecord(
  client: pg.Client,
  entry: PlanSource['records'][number],
  batch: string,
  vendor: string,
  category: string,
  input: ApplyInput,
  staged: StagedRecord,
) {
  const m = entry.record;
  const url = (key: string) => `${input.target.publicUrl.replace(/\/$/, '')}/${key}`;
  // Derived mobile files are recorded by their facts; A's own mobile by its metadata object.
  const mobile = entry.mobileDerived ? staged.mobile : m.mobile;
  const plannedMobile = input.plan.derivedMobile?.[m.modelKey];
  if (
    'derivation' in m.mobile &&
    (!plannedMobile ||
      plannedMobile.sha256 !== staged.mobile.sha256 ||
      plannedMobile.bytes !== staged.mobile.bytes)
  )
    throw new Error('stage_mobile_mismatch');
  await insert(client, 'products', {
    id: m.ids.productId,
    kind: 'OBJECT',
    vendor_id: vendor,
    category_id: category,
    name: m.publicName,
    slug: m.slug,
    description: input.descriptions?.[m.modelKey] ?? '',
    price: m.price,
    currency: 'TRY',
    width: m.dimensions.width,
    depth: m.dimensions.depth,
    height: m.dimensions.height,
    anchor_type: m.anchorType,
    fixture_type: m.fixtureType,
    materials: [],
    colours: [],
    style_tags: [],
    status: input.initialStatus ?? 'ACTIVE',
    is_bundle: false,
    updated_at: SQL_NOW,
  });
  await flagTestListing(client, m.ids.productId, m.publicName);
  // CV2-16d1-lite: a door/window gets its spec row in the same transaction (the OBJECT-only trigger fires on it);
  // `openingSpecOf` refuses a non-WALL anchor, a wrong type or a leaf without spec (`cam-bolme`, any other) with an opening block.
  const spec = openingSpecOf({
    categorySlug: m.categorySlug,
    mount: m.mount,
    anchorType: m.anchorType,
    opening: m.opening,
  });
  if (spec)
    await insert(
      client,
      'product_opening_specs',
      {
        product_id: m.ids.productId,
        opening_type: spec.openingType,
        operation: spec.operation,
        clear_width: spec.clearWidth,
        clear_height: spec.clearHeight,
        sill_height: spec.sillHeight,
        slide_depth: spec.slideDepth,
        stack_hint: spec.stackHint,
        // CV2-16g1b-1a-i: NULL for every hinged door (the 15 g1a rows); SLIDING rows of the g1b set carry their mode.
        slide_mode: spec.slideMode,
      },
      'product_opening_specs:seed',
    );
  // CV2-21 21a0 (R7): a G3a textile record gets its curtain type from the shared constant map, written BEFORE the final
  // `moderated_version = content_version` stamp below so the content touch of this insert is absorbed (the product is not queued for
  // review). A textile record whose key is missing from the map is an import error; other `perde` records stay untyped (name fallback).
  if (isTextileSetRecord(m)) {
    const curtainType = curtainTypeOfModelKey(m.modelKey);
    if (!curtainType) throw new Error('curtain_type_missing');
    await insert(
      client,
      'product_curtain_specs',
      { product_id: m.ids.productId, curtain_type: curtainType },
      'product_curtain_specs:seed',
    );
  }
  await insert(client, 'assets_3d', {
    id: m.ids.assetId,
    product_id: m.ids.productId,
    tier: 'TIER1_TEAM',
    source_format: 'GLB',
    raw_object_key: m.primary.key,
    glb_object_key: m.primary.key,
    glb_url: url(m.primary.key),
    mobile_glb_url: url(m.mobile.key),
    triangle_count: m.primary.triangles,
    file_size: m.primary.bytes,
    bounds_width: m.primary.bounds.max[0] - m.primary.bounds.min[0],
    bounds_height: m.primary.bounds.max[1] - m.primary.bounds.min[1],
    bounds_depth: m.primary.bounds.max[2] - m.primary.bounds.min[2],
    height_map: JSON.stringify(staged.heightMap),
    version: 1,
    status: 'VALIDATED',
    is_current: true,
    updated_at: SQL_NOW,
  });
  const sourceId = uuid5(`source:${m.productKey}`),
    modelId = uuid5(`source:${m.modelKey}`);
  await insert(client, 'catalog_source_products', {
    id: sourceId,
    batch_id: batch,
    source: m.source,
    product_key: m.productKey,
    product_id: m.ids.productId,
    family_original_key: entry.familyOriginalKey,
  });
  await insert(client, 'catalog_source_models', {
    id: modelId,
    batch_id: batch,
    source_product_id: sourceId,
    // The model's own product (the anchor model of a seed/bulk product); an attached sibling model names the sibling.
    product_id: m.ids.productId,
    model_key: m.modelKey,
    upstream_item_id: m.upstreamItemId,
    asset_id: m.ids.assetId,
    category_slug: m.categorySlug,
    mount: m.mount,
    record_sha256: m.recordSha256,
    private_name: null,
    licence: JSON.stringify(m.licence),
    attribution: m.licence.model.attribution,
    licence_id: m.licence.model.id,
    licence_url: m.licence.model.termsUrl,
    author: m.licence.model.author,
    changes: m.licence.model.changes,
    photo_provenance: m.licence.photoProvenance ? JSON.stringify(m.licence.photoProvenance) : null,
    scale_evidence: m.scaleEvidence,
    derivation: JSON.stringify({ mobile }),
  });
  for (const [i, image] of m.images.entries()) {
    await insert(client, 'product_images', {
      id: m.ids.imageIds[i],
      product_id: m.ids.productId,
      url: url(image.key),
      object_key: image.key,
      width: image.width,
      height: image.height,
      sort_order: i,
    });
    await insert(client, 'catalog_source_images', {
      id: uuid5(`source:${m.modelKey}:${image.sha256}`),
      source_model_id: modelId,
      sha256: image.sha256,
      role: image.role,
      product_image_id: m.ids.imageIds[i],
      licence: JSON.stringify(image.licence),
      author: image.licence.author,
      source_url: image.licence.sourceUrl,
      changes: image.licence.changes,
    });
  }
  await client.query(
    "UPDATE products SET moderated_version=content_version,moderated_at=(now() AT TIME ZONE 'UTC') WHERE id=$1",
    [m.ids.productId],
  );
}
export const metadataDigest = (value: unknown) => sha256(stableJson(value));
