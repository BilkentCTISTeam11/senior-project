import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildSeedMetadataFile,
  deriveSeedMetadata,
  buildSeedHeightMaps,
  loadSeedMetadata,
  serializeHeightMaps,
  planSeedImport,
  serializeSeedMetadata,
  planSourceOf,
  verifySeedInputs,
  vendorId,
  uuid5,
  type SeedImportPins,
} from '@keyif/catalog-manifest/seed-import';
import { sha256 } from '@keyif/catalog-manifest';
import { realScenario, type RealScenario } from './support/bundle-scenario.js';
import { startFakeS3, type FakeS3 } from './support/fake-s3.js';
import { createHttpSource } from '../src/catalog-import/mirror.js';
import { probeConditionalPut, uploadObjects } from '../src/catalog-import/upload.js';
import { seedScenario } from '../../../packages/catalog-manifest/src/testing/seed-synthetic';
import {
  apply,
  insert,
  metadataDigest,
  INSERT_COLUMNS,
  KIND_INSERT_COLUMNS,
  randomUnusablePasswordHash,
  SQL_NOW,
  type ApplyInput,
} from '../src/catalog-import/apply.js';
import { run } from '../src/catalog-import/cli.js';
import { resolveProfile } from '../src/catalog-import/profile.js';
import { connectStore, connectTarget, type ObjectStore } from '../src/catalog-import/target.js';
import { buildReport } from '../src/catalog-import/report.js';
import { snapshot, snapshotScope } from '../src/catalog-import/snapshot.js';
import {
  ATTACH_BATCH_KINDS,
  rollback,
  changeStatus,
  assertPurgePreconditions,
  purgeObjects,
  referencingColumns,
  scenesReferencing,
} from '../src/catalog-import/rollback.js';
import { verifyPassword } from '../../api/src/auth/password';

/**
 * CV2-05b-2 DB-check. Runs only through test/run-catalog-import.cjs (reviewed runner: keyif_catalog_e2e,
 * no network, no storage). Every row it writes carries a deterministic synthetic id or a random id tracked
 * below; `purge()` removes exactly those, and the run ends with a whole-database fingerprint comparison.
 */
// CLI output lines are loosely typed on purpose: each mode prints its own shape.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;
const s = seedScenario();
const verified = verifySeedInputs(s.bytes, s.pins, s.data);
const scope = snapshotScope(verified);
const metadata = deriveSeedMetadata(verified, s.imageFormats);
const derivedMobile = Object.fromEntries(
  verified.selected
    .filter((x) => x.mobilePending)
    .map((x) => [x.modelKey, { sha256: 'd'.repeat(64), bytes: 1234 }]),
);
const staged = Object.fromEntries(
  verified.selected.map((x) => [
    x.modelKey,
    {
      heightMap: { n: 1, min: [0], max: [0.5] },
      mobile: derivedMobile[x.modelKey] ?? { sha256: 'd'.repeat(64), bytes: 1234 },
    },
  ]),
);
const ids = verified.selected.map((x) => x.ids.productId) as [string, string, string],
  assetIds = verified.selected.map((x) => x.ids.assetId) as [string, string, string];
const imageIds = verified.selected.flatMap((x) => x.ids.imageIds) as [string, ...string[]];
const slugs = verified.defaults.vendors.map((x) => x.slug),
  vendors = slugs.map(vendorId) as [string, string],
  users = slugs.map((x) => uuid5(`vendor:${x}:user`)) as [string, string];
const runId = randomUUID(),
  roomId = randomUUID(),
  designId = randomUUID(),
  requestId = randomUUID();
const ASSET_URL = 'http://localhost:9000/keyif-catalog';
const cliEnv = (): Record<string, string | undefined> => ({
  ...process.env,
  S3_BUCKET: 'keyif-catalog',
  ASSET_PUBLIC_URL: ASSET_URL,
});
let db: pg.Client,
  target: ReturnType<typeof resolveProfile>,
  initial: Record<string, string>,
  setup = false;
const batchIds: string[] = [];
/** Random-id rows this run creates outside the importer (foreign product/vendor/user), for purge(). */
const extra = {
  products: [] as string[],
  vendors: [] as string[],
  users: [] as string[],
  /** CV2-05v-6a: families created by `syntheticAttach`. */
  families: [] as string[],
};
/** Cleanup actions for rows created by `fillInsert`, run newest first by `purge()`. */
const cleanups: (() => Promise<void>)[] = [];
const LOCK_KEY = "hashtext('cv2-05b-2-db-check')";

async function fingerprints() {
  const tables = (
    await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")
  ).rows;
  const result: Record<string, string> = {};
  for (const { tablename } of tables) {
    if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(tablename)) throw new Error('Unsafe table');
    result[tablename] = (
      await db.query(
        `SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text)::text,'[]')) AS hash FROM "${tablename}" t`,
      )
    ).rows[0].hash;
  }
  return result;
}
async function build(client: pg.Client = db): Promise<ApplyInput> {
  const plan = {
    verified,
    imageFormats: s.imageFormats,
    derivedMobile,
    snapshot: await snapshot(client, false, scope),
  };
  return {
    plan,
    target,
    planSha256: planSeedImport(plan).planSha256,
    yes: true,
    toolCommit: '41d73bf',
    staged,
    verifyPublicObject: async (input) => ({ status: 200, bytes: input.bytes }),
  };
}
const mutation = (batchId: string, planSha256: string) => ({
  batchId,
  planSha256,
  yes: true,
  target,
});
async function runApply(input: ApplyInput, client: pg.Client = db) {
  const result = await apply(client, input);
  if (result.batchId) batchIds.push(result.batchId);
  return result;
}
/** Purge, then apply the synthetic 3-family bundle; returns the batch and the approved digest. */
async function freshApply() {
  await purge();
  const input = await build();
  const result = await runApply(input);
  return { input, batchId: result.batchId!, planSha256: input.planSha256 };
}
async function fixtureRows() {
  return (await db.query('SELECT * FROM products WHERE id=ANY($1::text[]) ORDER BY id', [ids]))
    .rows;
}
async function negative(work: () => Promise<unknown>) {
  await db.query('SAVEPOINT negative_case');
  try {
    await expect(work()).rejects.toBeDefined();
  } finally {
    await db.query('ROLLBACK TO SAVEPOINT negative_case');
  }
}
/** Removes exactly the rows this run created (children first); never a whole table. */
async function purge() {
  while (cleanups.length) await cleanups.pop()!();
  await db.query('BEGIN');
  try {
    await db.query('DELETE FROM designs WHERE id=$1', [designId]);
    await db.query('DELETE FROM rooms WHERE id=$1', [roomId]);
    await db.query('DELETE FROM model_requests WHERE id=$1', [requestId]);
    // CV2-05v-6a: the rows of synthetic wave-2 attaches (sibling models, family provenance, membership) go first.
    await db.query(
      'DELETE FROM catalog_source_families WHERE batch_id=ANY($1::text[]) OR family_id=ANY($2::text[])',
      [batchIds, extra.families],
    );
    await db.query(
      'DELETE FROM catalog_source_images WHERE source_model_id IN (SELECT id FROM catalog_source_models WHERE product_id=ANY($1::text[]))',
      [extra.products],
    );
    await db.query('DELETE FROM catalog_source_models WHERE product_id=ANY($1::text[])', [
      extra.products,
    ]);
    await db.query('DELETE FROM product_families WHERE id=ANY($1::text[])', [extra.families]);
    // By product id (the real-bundle scenario has other image ids than the fake one, same products).
    await db.query(
      'DELETE FROM catalog_source_images WHERE source_model_id IN (SELECT m.id FROM catalog_source_models m JOIN catalog_source_products p ON p.id=m.source_product_id WHERE p.product_id=ANY($1::text[]))',
      [ids],
    );
    await db.query(
      'DELETE FROM catalog_source_models WHERE source_product_id IN (SELECT id FROM catalog_source_products WHERE product_id=ANY($1::text[]))',
      [ids],
    );
    await db.query('DELETE FROM catalog_source_products WHERE product_id=ANY($1::text[])', [ids]);
    await db.query('DELETE FROM product_images WHERE product_id=ANY($1::text[])', [
      [...ids, ...extra.products],
    ]);
    await db.query('DELETE FROM assets_3d WHERE product_id=ANY($1::text[])', [
      [...ids, ...extra.products],
    ]);
    await db.query('DELETE FROM products WHERE id=ANY($1::text[])', [[...ids, ...extra.products]]);
    await db.query('DELETE FROM catalog_import_vendors WHERE vendor_profile_id=ANY($1::text[])', [
      vendors,
    ]);
    await db.query('DELETE FROM vendor_members WHERE vendor_id=ANY($1::text[])', [
      [...vendors, ...extra.vendors],
    ]);
    await db.query('DELETE FROM vendor_profiles WHERE id=ANY($1::text[])', [
      [...vendors, ...extra.vendors],
    ]);
    await db.query('DELETE FROM users WHERE id=ANY($1::text[])', [[...users, ...extra.users]]);
    // Audit rows (DEACTIVATE/REACTIVATE reference the seed batch) before their parents.
    await db.query('DELETE FROM catalog_import_batches WHERE ref_batch_id=ANY($1::text[])', [
      batchIds,
    ]);
    await db.query('DELETE FROM catalog_import_batches WHERE id=ANY($1::text[])', [batchIds]);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
  extra.products.length = extra.vendors.length = extra.users.length = extra.families.length = 0;
  batchIds.length = 0;
}
async function counts() {
  const one = async (sql: string, args: unknown[]) => Number((await db.query(sql, args)).rows[0].n);
  return {
    products: await one('SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])', [ids]),
    assets: await one('SELECT count(*) AS n FROM assets_3d WHERE id=ANY($1::text[])', [assetIds]),
    images: await one('SELECT count(*) AS n FROM product_images WHERE id=ANY($1::text[])', [
      imageIds,
    ]),
    models: await one(
      'SELECT count(*) AS n FROM catalog_source_models WHERE asset_id=ANY($1::text[])',
      [assetIds],
    ),
    vendors: await one('SELECT count(*) AS n FROM vendor_profiles WHERE id=ANY($1::text[])', [
      vendors,
    ]),
    batches: await one(
      'SELECT count(*) AS n FROM catalog_import_batches WHERE id=ANY($1::text[])',
      [batchIds],
    ),
  };
}
/** A user the importer did not create (no vendor profile, no binding row). */
async function foreignUser(email: string) {
  const userId = randomUUID();
  extra.users.push(userId);
  await insert(db, 'users', {
    id: userId,
    email,
    password_hash: 'x',
    role: 'VENDOR_USER',
    name: 'foreign',
    email_verified: true,
    updated_at: SQL_NOW,
  });
  return userId;
}
/** A product that the importer did not create (no provenance row), optionally under an existing vendor. */
async function foreignProduct(slug: string, existingVendor?: string) {
  const categoryId = (
    await db.query('SELECT id FROM categories WHERE slug=$1', [metadata.records[0]!.categorySlug])
  ).rows[0].id;
  let profileId = existingVendor!,
    userId = '';
  if (!existingVendor) {
    const planId = (await db.query("SELECT id FROM plan_definitions WHERE code='vendor_free'"))
      .rows[0].id;
    userId = await foreignUser(`foreign-${randomUUID()}@renoda.invalid`);
    profileId = randomUUID();
    extra.vendors.push(profileId);
    await insert(db, 'vendor_profiles', {
      id: profileId,
      user_id: userId,
      company_name: 'foreign',
      slug: `foreign-${profileId}`,
      tax_id: `foreign-${profileId}`,
      description: '',
      status: 'APPROVED',
      plan_id: planId,
      contact_prefs: '{}',
      updated_at: SQL_NOW,
    });
  }
  const productId = randomUUID();
  extra.products.push(productId);
  await insert(db, 'products', {
    id: productId,
    kind: 'OBJECT',
    vendor_id: profileId,
    category_id: categoryId,
    name: 'foreign',
    slug,
    description: '',
    price: 1,
    currency: 'TRY',
    width: 1,
    depth: 1,
    height: 1,
    anchor_type: 'FLOOR',
    fixture_type: 'NONE',
    materials: [],
    colours: [],
    style_tags: [],
    status: 'ACTIVE',
    is_bundle: false,
    updated_at: SQL_NOW,
  });
  return { userId, profileId, productId };
}
async function removeForeign() {
  await db.query('DELETE FROM products WHERE id=ANY($1::text[])', [extra.products]);
  await db.query('DELETE FROM vendor_profiles WHERE id=ANY($1::text[])', [extra.vendors]);
  await db.query('DELETE FROM users WHERE id=ANY($1::text[])', [extra.users]);
}
/**
 * Inserts a row into `table` filling every NOT NULL column without a default from its type, with `overrides`
 * for the references that matter. The cleanup (by the key columns) is registered for `purge()`.
 */
async function fillInsert(table: string, overrides: Record<string, unknown>, keys = ['id']) {
  if (!/^[a-z_0-9]+$/.test(table)) throw new Error('unsafe table');
  const cols = (
    await db.query(
      "SELECT column_name,udt_name,data_type FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND is_nullable='NO' AND column_default IS NULL AND is_generated='NEVER'",
      [table],
    )
  ).rows;
  const data: Record<string, unknown> = { ...overrides };
  for (const c of cols) {
    if (c.column_name in data) continue;
    if (c.column_name === 'id') data.id = randomUUID();
    else if (c.data_type === 'USER-DEFINED')
      data[c.column_name] = (
        await db.query(
          'SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname=$1 ORDER BY enumsortorder LIMIT 1',
          [c.udt_name],
        )
      ).rows[0].enumlabel;
    else if (/int|numeric|double|real/.test(c.data_type)) data[c.column_name] = 1;
    else if (c.data_type === 'boolean') data[c.column_name] = false;
    else if (/timestamp/.test(c.data_type)) data[c.column_name] = SQL_NOW;
    else if (/json/.test(c.data_type)) data[c.column_name] = '{}';
    else data[c.column_name] = `cv2-05b-${c.column_name}`;
  }
  const names = Object.keys(data);
  const values: unknown[] = [];
  const slots = names.map((n) => {
    if (data[n] === SQL_NOW) return "(now() AT TIME ZONE 'UTC')";
    values.push(data[n]);
    return `$${values.length}`;
  });
  await db.query(
    `INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(',')}) VALUES (${slots.join(',')})`,
    values,
  );
  const where = keys.map((k, i) => `"${k}"=$${i + 1}`).join(' AND ');
  const keyValues = keys.map((k) => data[k]);
  cleanups.push(async () => {
    await db.query(`DELETE FROM "${table}" WHERE ${where}`, keyValues);
  });
  return data;
}
async function exists(table: string, column: string, value: string) {
  return (
    ((await db.query(`SELECT 1 FROM "${table}" WHERE "${column}"=$1`, [value])).rowCount ?? 0) > 0
  );
}
async function vendorOf(productId: string) {
  return (await db.query('SELECT vendor_id FROM products WHERE id=$1', [productId])).rows[0]
    .vendor_id as string;
}

describe('CV2-05b-2 isolated seed importer DB-check', () => {
  beforeAll(async () => {
    if (process.env.CV2_05B_DB_REVIEWED !== '1' || !process.env.CV2_05B_RUN_DIR)
      throw new Error('Reviewed runner required');
    target = resolveProfile(cliEnv(), 'e2e');
    db = await connectTarget(target);
    expect((await db.query('SELECT current_database() AS name')).rows[0].name).toBe(
      'keyif_catalog_e2e',
    );
    // Two runs of this check must never overlap (03c's check shares the database; run them one at a time).
    expect((await db.query(`SELECT pg_try_advisory_lock(${LOCK_KEY}) AS got`)).rows[0].got).toBe(
      true,
    );
    expect(
      (await db.query('SELECT id FROM products WHERE id=ANY($1::text[])', [ids])).rowCount,
    ).toBe(0);
    expect(
      (await db.query('SELECT id FROM assets_3d WHERE id=ANY($1::text[])', [assetIds])).rowCount,
    ).toBe(0);
    expect(
      (await db.query('SELECT id FROM product_images WHERE id=ANY($1::text[])', [imageIds]))
        .rowCount,
    ).toBe(0);
    expect(
      (await db.query('SELECT id FROM vendor_profiles WHERE slug=ANY($1::text[])', [slugs]))
        .rowCount,
    ).toBe(0);
    expect(
      (
        await db.query('SELECT id FROM users WHERE id=ANY($1::text[]) OR email=ANY($2::text[])', [
          users,
          verified.defaults.vendors.map((x) => x.email),
        ])
      ).rowCount,
    ).toBe(0);
    const plan = planSeedImport((await build()).plan);
    expect(plan.counts).toEqual({ CREATE: 3, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    initial = await fingerprints();
    setup = true;
  });
  afterAll(async () => {
    if (!db) return;
    try {
      if (setup) {
        await db.query('DROP TRIGGER IF EXISTS cv2_05b_block_user_delete ON users').catch(() => 0);
        await db.query('DROP FUNCTION IF EXISTS public.cv2_05b_block_user_delete()').catch(() => 0);
        await db.query('DROP TABLE IF EXISTS cv2_05b_probe_asset_ref').catch(() => 0);
        await db.query('DROP TABLE IF EXISTS cv2_05b_probe_image_ref').catch(() => 0);
        await removeForeign().catch(() => undefined);
        await purge();
        const after = await fingerprints();
        writeFileSync(
          `${process.env.CV2_05B_RUN_DIR}/db-preservation.json`,
          JSON.stringify(
            {
              runId,
              database: 'keyif_catalog_e2e',
              before: initial,
              after,
              preserved: JSON.stringify(initial) === JSON.stringify(after),
            },
            null,
            2,
          ) + '\n',
          { flag: 'wx', mode: 0o600 },
        );
        expect(after).toEqual(initial);
      }
    } finally {
      await db.query(`SELECT pg_advisory_unlock(${LOCK_KEY})`).catch(() => undefined);
      await db.end();
    }
  });

  it('guards required INSERT columns against actual schema drift', async () => {
    for (const [table, columns] of Object.entries(INSERT_COLUMNS)) {
      const required = (
        await db.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND is_nullable='NO' AND column_default IS NULL",
          [table],
        )
      ).rows.map((r) => r.column_name);
      for (const column of required) expect(columns, `${table}.${column}`).toContain(column);
      // The contract may only list real columns.
      const all = (
        await db.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1",
          [table],
        )
      ).rows.map((r) => r.column_name);
      for (const column of columns) expect(all, `${table}.${column} exists`).toContain(column);
    }
  });

  it('guards the per-kind INSERT contracts (assets_3d:object-drape, ...) against actual schema drift', async () => {
    for (const [key, columns] of Object.entries(KIND_INSERT_COLUMNS)) {
      const table = key.slice(0, key.indexOf(':'));
      const all = (
        await db.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1",
          [table],
        )
      ).rows.map((r) => r.column_name);
      for (const column of columns) expect(all, `${key}.${column} exists`).toContain(column);
    }
  });

  it('rechecks the connected target (F17); read-only sessions cannot write (m2)', async () => {
    await expect(connectTarget({ ...target, port: 5433 })).rejects.toThrow('unexpected_target');
    await expect(connectTarget({ ...target, database: 'keyif_catalog' })).rejects.toThrow(
      'unexpected_target',
    );
    const ro = await connectTarget(target, { readOnly: true });
    try {
      expect((await ro.query('SELECT 1 AS one')).rows[0].one).toBe(1);
      await expect(ro.query('UPDATE categories SET status=status WHERE false')).rejects.toThrow(
        /read-only/,
      );
      await expect(
        ro.query('INSERT INTO catalog_import_vendors(id) VALUES (NULL)'),
      ).rejects.toThrow(/read-only/);
    } finally {
      await ro.end();
    }
    // The wrong database name is also refused inside the transaction helper (defence in depth, m4).
    const input = await build();
    await expect(
      runApply({ ...input, target: { ...target, database: 'keyif_catalog' } }),
    ).rejects.toThrow('unexpected_target');
  });

  it('applies three families exactly as planned and a re-apply writes nothing', async () => {
    await purge();
    const input = await build();
    const before = await fingerprints();
    await expect(apply(db, { ...input, verifyPublicObject: undefined })).rejects.toThrow(
      'public_object_preflight_unavailable',
    );
    await expect(
      apply(db, { ...input, verifyPublicObject: async () => ({ status: 200, bytes: 0 }) }),
    ).rejects.toThrow('public_object_preflight_failed');
    await expect(
      apply(db, { ...input, verifyPublicObject: async () => ({ status: 404, bytes: 0 }) }),
    ).rejects.toThrow('public_object_preflight_failed');
    expect(await fingerprints()).toEqual(before);
    const first = await runApply(input);
    expect(first.counts.CREATE).toBe(3);
    expect(first.batchId).not.toBeNull();
    const rows = await fixtureRows();
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r.status).toBe('ACTIVE');
      expect(r.kind).toBe('OBJECT');
      expect(r.moderated_version).toBe(r.content_version);
      expect(r.moderated_by_id).toBeNull();
      expect(r.moderated_at).not.toBeNull();
      // Trigger-maintained values exist after the raw INSERT (F11): two image inserts bumped the version.
      expect(r.content_version).toBeGreaterThan(1);
      expect(r.searchVector).not.toBeNull();
    }
    // m5: `timestamp without time zone` columns hold UTC from SQL, not a client-local Date.
    for (const [table, column, where, args] of [
      ['products', 'updated_at', 'id=ANY($1::text[])', ids],
      ['products', 'moderated_at', 'id=ANY($1::text[])', ids],
      ['assets_3d', 'updated_at', 'product_id=ANY($1::text[])', ids],
      ['users', 'updated_at', 'id=ANY($1::text[])', users],
      ['vendor_profiles', 'updated_at', 'user_id=ANY($1::text[])', users],
    ] as const) {
      const drift = await db.query(
        `SELECT max(abs(extract(epoch FROM ("${column}" - (now() AT TIME ZONE 'UTC'))))) AS d FROM "${table}" WHERE ${where}`,
        [args],
      );
      expect(Number(drift.rows[0].d), `${table}.${column}`).toBeLessThan(60);
    }
    expect(
      (
        await db.query('SELECT contact_prefs FROM vendor_profiles WHERE id=ANY($1::text[])', [
          vendors,
        ])
      ).rows.map((r) => r.contact_prefs),
    ).toEqual([{ inquiry: false }, { inquiry: false }]);
    const batch = (
      await db.query('SELECT * FROM catalog_import_batches WHERE id=$1', [first.batchId])
    ).rows[0];
    expect(batch).toMatchObject({
      kind: 'SEED',
      status: 'APPLIED',
      profile: 'e2e',
      tool_commit: '41d73bf',
      plan_sha256: input.planSha256,
    });
    // m6: the staged set is hashed into the batch.
    expect(batch.metadata_sha256).toBe(
      metadataDigest({
        manifestPart: metadata.derivedFrom.manifestPartSha256,
        staged: Object.fromEntries(verified.selected.map((x) => [x.modelKey, staged[x.modelKey]])),
      }),
    );
    expect(Object.keys(batch.counts.vendorFingerprints).sort()).toEqual([...vendors].sort());
    const assets = (await db.query('SELECT * FROM assets_3d WHERE id=ANY($1::text[])', [assetIds]))
      .rows;
    expect(assets).toHaveLength(3);
    const plannedRecords = planSeedImport(input.plan).records;
    for (const selected of verified.selected) {
      const m = metadata.records.find((x) => x.modelKey === selected.modelKey)!;
      const product = rows.find((r) => r.id === selected.ids.productId)!;
      expect(product).toMatchObject({
        name: m.publicName,
        slug: m.slug,
        description: '',
        anchor_type: m.anchorType,
        fixture_type: m.fixtureType,
        currency: 'TRY',
        is_bundle: false,
        brand: null,
        sku: null,
        external_url: null,
      });
      expect(Number(product.price)).toBe(m.price);
      expect(Number(product.width)).toBeCloseTo(m.dimensions.width, 6);
      expect(Number(product.height)).toBeCloseTo(m.dimensions.height, 6);
      expect(
        (await db.query('SELECT slug FROM categories WHERE id=$1', [product.category_id])).rows[0]
          .slug,
      ).toBe(m.categorySlug);
      const asset = assets.find((a) => a.id === selected.ids.assetId)!;
      expect(asset.recess_depth).toBeNull();
      expect(asset.recess_shape).toBeNull();
      expect(asset.is_current).toBe(true);
      expect(asset.status).toBe('VALIDATED');
      expect(asset.tier).toBe('TIER1_TEAM');
      expect(asset.version).toBe(1);
      expect(asset.height_map).toEqual(staged[selected.modelKey]!.heightMap);
      const planned = plannedRecords.find((r) => r.modelKey === selected.modelKey)!;
      expect(asset.glb_url).toBe(`${target.publicUrl}/${planned.objectKeys.primary}`);
      expect(asset.mobile_glb_url).toBe(`${target.publicUrl}/${planned.objectKeys.mobile}`);
      expect(asset.glb_object_key).toBe(planned.objectKeys.primary);
      for (const [i, id] of selected.ids.imageIds.entries()) {
        const image = (await db.query('SELECT * FROM product_images WHERE id=$1', [id])).rows[0];
        expect(image.url).toBe(`${target.publicUrl}/${planned.objectKeys.images[i]}`);
        expect(image.object_key).toBe(planned.objectKeys.images[i]);
        expect(image.sort_order).toBe(i);
      }
      const model = (
        await db.query('SELECT * FROM catalog_source_models WHERE model_key=$1', [
          selected.modelKey,
        ])
      ).rows[0];
      expect(model.private_name).toBeNull();
      expect(model.record_sha256).toBe(planned.recordSha256);
      expect(model.batch_id).toBe(first.batchId);
      // CV2-05v-6a: the model row names its own product (here also its source product's product).
      expect(model.product_id).toBe(selected.ids.productId);
    }
    expect((await counts()).models).toBe(3);
    expect(
      Number(
        (
          await db.query(
            'SELECT count(*) AS n FROM catalog_source_images WHERE product_image_id=ANY($1::text[])',
            [imageIds],
          )
        ).rows[0].n,
      ),
    ).toBe(6);
    const afterFirst = await fingerprints();
    expect((await runApply(await build())).batchId).toBeNull();
    expect(await fingerprints()).toEqual(afterFirst);
    await db.query(
      "UPDATE products SET name='manual edit',price=99,status='INACTIVE',deleted_at=now() WHERE id=$1",
      [ids[0]],
    );
    const edited = await fixtureRows();
    expect((await runApply(await build())).counts.NOOP).toBe(3);
    expect(await fixtureRows()).toEqual(edited);
    await db.query('BEGIN');
    try {
      // RESTRICT: provenance rows keep products, assets, users, profiles and batches alive.
      await negative(() => db.query('DELETE FROM products WHERE id=$1', [ids[0]]));
      await negative(() => db.query('DELETE FROM assets_3d WHERE id=$1', [assetIds[0]]));
      await negative(() => db.query('DELETE FROM users WHERE id=$1', [users[0]]));
      await negative(() => db.query('DELETE FROM vendor_profiles WHERE id=$1', [vendors[0]]));
      await negative(() =>
        db.query('DELETE FROM catalog_import_batches WHERE id=$1', [first.batchId]),
      );
      await negative(() =>
        db.query('DELETE FROM catalog_source_products WHERE product_id=$1', [ids[1]]),
      );
      await negative(() =>
        db.query('DELETE FROM catalog_source_models WHERE asset_id=$1', [assetIds[1]]),
      );
      // CHECK constraints.
      await negative(() =>
        db.query("UPDATE catalog_import_batches SET report_sha256='wrong' WHERE id=$1", [
          first.batchId,
        ]),
      );
      await negative(() =>
        db.query("UPDATE catalog_import_batches SET kind='OTHER' WHERE id=$1", [first.batchId]),
      );
      await negative(() =>
        db.query("UPDATE catalog_import_batches SET status='GONE' WHERE id=$1", [first.batchId]),
      );
      await negative(() =>
        db.query("UPDATE catalog_source_models SET mount='ceilingish' WHERE asset_id=$1", [
          assetIds[0],
        ]),
      );
      await negative(() =>
        db.query("UPDATE catalog_source_models SET record_sha256='x' WHERE asset_id=$1", [
          assetIds[0],
        ]),
      );
      await negative(() =>
        db.query(
          "UPDATE catalog_source_products SET product_key='abo:family:zz' WHERE product_id=$1",
          [ids[0]],
        ),
      );
      await negative(() =>
        db.query("UPDATE catalog_source_products SET source='other' WHERE product_id=$1", [ids[0]]),
      );
      // UNIQUE: a second provenance row for the same product / (source, product_key).
      await negative(() =>
        db.query(
          'INSERT INTO catalog_source_products SELECT $1,batch_id,source,product_key,family_original_key,product_id FROM catalog_source_products LIMIT 1',
          [randomUUID()],
        ),
      );
      await negative(() =>
        db.query(
          'INSERT INTO catalog_import_vendors(id,batch_id,slug,user_id,vendor_profile_id) SELECT $1,batch_id,slug,user_id,vendor_profile_id FROM catalog_import_vendors LIMIT 1',
          [randomUUID()],
        ),
      );
    } finally {
      await db.query('ROLLBACK');
    }
    // A dependent image provenance row is deliberately cascaded on vendor image deletion (F16).
    await db.query('DELETE FROM product_images WHERE id=$1', [imageIds[0]]);
    expect(
      (
        await db.query('SELECT id FROM catalog_source_images WHERE product_image_id=$1', [
          imageIds[0],
        ])
      ).rowCount,
    ).toBe(0);
    // m9: each importer vendor has its own random argon2id hash (API format); the API's own verifier accepts
    // the format (no throw) and returns false for every password, so nobody can log in.
    const hashes = (
      await db.query('SELECT password_hash FROM users WHERE id=ANY($1::text[])', [users])
    ).rows.map((r) => r.password_hash as string);
    expect(hashes).toHaveLength(2);
    expect(new Set(hashes).size).toBe(2);
    for (const hash of hashes) {
      expect(hash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
      for (const attempt of ['', 'deliberately-not-the-secret', 'RenodaDemo2026', hash])
        await expect(verifyPassword(hash, attempt)).resolves.toBe(false);
    }
    // A second apply of the same vendors (after a rollback) draws new secrets: the hash is never a constant.
    const again = await randomUnusablePasswordHash();
    expect(hashes).not.toContain(again);
    await expect(verifyPassword(again, 'x')).resolves.toBe(false);
  });

  it('M1: deactivate/reactivate touch only what DEACTIVATE changed (human statuses survive)', async () => {
    const { batchId, planSha256 } = await freshApply();
    const m = mutation(batchId, planSha256);
    // A human INACTIVE (admin licence complaint) and a vendor soft delete exist before the kill switch.
    await db.query("UPDATE products SET status='INACTIVE' WHERE id=$1", [ids[0]]);
    await db.query("UPDATE products SET status='DELETED',deleted_at=now() WHERE id=$1", [ids[1]]);
    const statuses = async () =>
      Object.fromEntries((await fixtureRows()).map((r) => [r.id, r.status as string]));
    const audit = async () =>
      (
        await db.query(
          'SELECT kind,counts FROM catalog_import_batches WHERE ref_batch_id=$1 ORDER BY created_at,id',
          [batchId],
        )
      ).rows;
    await expect(changeStatus(db, { ...m, yes: false }, 'DEACTIVATE')).rejects.toThrow(
      'mutation_ack_required',
    );
    await expect(
      changeStatus(db, { ...m, planSha256: 'f'.repeat(64) }, 'DEACTIVATE'),
    ).rejects.toThrow('batch_mismatch');
    const pre = await fixtureRows();
    expect((await changeStatus(db, m, 'DEACTIVATE')).changed).toBe(1);
    expect(await statuses()).toEqual({
      [ids[0]]: 'INACTIVE',
      [ids[1]]: 'DELETED',
      [ids[2]]: 'INACTIVE',
    });
    // Only `status` differs: moderation, content columns and deleted_at stay as they were.
    const post = await fixtureRows();
    expect(post.map(({ status: _s, ...r }) => r)).toEqual(pre.map(({ status: _s, ...r }) => r));
    expect((await audit()).map((a) => [a.kind, a.counts.productIds])).toEqual([
      ['DEACTIVATE', [ids[2]]],
    ]);
    expect((await changeStatus(db, m, 'DEACTIVATE')).changed).toBe(0);
    expect(await audit()).toHaveLength(1);
    expect((await changeStatus(db, m, 'REACTIVATE')).changed).toBe(1);
    expect(await statuses()).toEqual({
      [ids[0]]: 'INACTIVE',
      [ids[1]]: 'DELETED',
      [ids[2]]: 'ACTIVE',
    });
    expect((await audit()).map((a) => a.kind)).toEqual(['DEACTIVATE', 'REACTIVATE']);
    // The released set is closed: a repeat does nothing, and a later human INACTIVE is not undone.
    expect((await changeStatus(db, m, 'REACTIVATE')).changed).toBe(0);
    await db.query("UPDATE products SET status='INACTIVE' WHERE id=$1", [ids[2]]);
    expect((await changeStatus(db, m, 'REACTIVATE')).changed).toBe(0);
    expect((await statuses())[ids[2]]).toBe('INACTIVE');
    // DRAFT is not live either: deactivate leaves it, reactivate never invents ACTIVE for it.
    await db.query("UPDATE products SET status='DRAFT' WHERE id=$1", [ids[2]]);
    expect((await changeStatus(db, m, 'DEACTIVATE')).changed).toBe(0);
    expect((await statuses())[ids[2]]).toBe('DRAFT');
    // A taken-down product is not reactivated.
    await db.query("UPDATE products SET status='ACTIVE' WHERE id=$1", [ids[2]]);
    expect((await changeStatus(db, m, 'DEACTIVATE')).changed).toBe(1);
    await db.query('UPDATE products SET taken_down_at=now() WHERE id=$1', [ids[2]]);
    expect((await changeStatus(db, m, 'REACTIVATE')).changed).toBe(0);
    expect((await statuses())[ids[2]]).toBe('INACTIVE');
  });

  it('M2: a partial rollback keeps the batch APPLIED, reports leftovers, keeps the kill switch and retries', async () => {
    const { batchId, planSha256 } = await freshApply();
    const m = mutation(batchId, planSha256);
    const request = await fillInsert('model_requests', {
      id: requestId,
      vendor_id: await vendorOf(ids[1]),
      product_id: ids[1],
    });
    expect(request.product_id).toBe(ids[1]);
    const first = await rollback(db, m);
    expect(first.removed.sort()).toEqual([ids[0], ids[2]].sort());
    expect(first.retained).toEqual([ids[1]]);
    const row = (await db.query('SELECT * FROM catalog_import_batches WHERE id=$1', [batchId]))
      .rows[0];
    expect(row.status).toBe('APPLIED');
    expect(row.rolled_back_at).toBeNull();
    expect(row.counts.rollback).toEqual({
      removed: first.removed,
      retained: [ids[1]],
      anchorHasSiblings: [],
    });
    // The kill switch still works on what is left, and a replay reports the same leftover (not []).
    expect((await changeStatus(db, m, 'DEACTIVATE')).changed).toBe(1);
    expect(
      (await db.query('SELECT status FROM products WHERE id=$1', [ids[1]])).rows[0].status,
    ).toBe('INACTIVE');
    expect((await rollback(db, m)).retained).toEqual([ids[1]]);
    // CLI: a partial rollback is exit code 3, never 0.
    const quiet = console.log;
    console.log = () => undefined;
    try {
      expect(
        await run(
          [
            'rollback',
            '--profile',
            'e2e',
            '--batch',
            batchId,
            '--plan-sha256',
            planSha256,
            '--yes',
          ],
          cliEnv(),
        ),
      ).toBe(3);
    } finally {
      console.log = quiet;
    }
    // Once the reference is gone the retry completes and only then the batch is ROLLED_BACK.
    await db.query('DELETE FROM model_requests WHERE id=$1', [requestId]);
    const last = await rollback(db, m);
    expect(last).toEqual({ removed: [ids[1]], retained: [], anchorHasSiblings: [] });
    const done = (await db.query('SELECT * FROM catalog_import_batches WHERE id=$1', [batchId]))
      .rows[0];
    expect(done.status).toBe('ROLLED_BACK');
    expect(done.rolled_back_at).not.toBeNull();
    expect(await rollback(db, m)).toEqual({ removed: [], retained: [], anchorHasSiblings: [] });
    await expect(changeStatus(db, m, 'DEACTIVATE')).rejects.toThrow('batch_rolled_back');
    // Re-apply after a complete rollback re-creates everything against the bound/absent vendors.
    expect((await runApply(await build())).counts.CREATE).toBe(3);
  });

  it('M3: reference discovery comes from pg_constraint and matches an independent query', async () => {
    for (const table of ['products', 'assets_3d', 'product_images', 'vendor_profiles', 'users']) {
      const found = (await referencingColumns(db, table)).map((r) => r.table);
      const independent = (
        await db.query(
          `SELECT DISTINCT c.conrelid::regclass::text AS t FROM pg_constraint c WHERE c.contype='f' AND c.confrelid=('public.' || $1)::regclass`,
          [table],
        )
      ).rows.map((r) => r.t);
      expect([...new Set(found)].sort(), table).toEqual(independent.sort());
    }
    expect((await referencingColumns(db, 'products')).map((r) => r.table)).toEqual(
      expect.arrayContaining([
        'product_variants',
        'favorites',
        'product_reviews',
        'product_questions',
        'inquiry_threads',
        'bundle_members',
        'campaign_products',
        'interaction_events',
        'model_requests',
        // CV2-05v-6a
        'product_family_members',
        'catalog_source_models',
        'catalog_source_families',
      ]),
    );
    // A discovery that lost a required table aborts before any delete.
    const fake = {
      query: async () => ({ rows: [{ table_name: 'x', column_name: 'y', width: 1 }] }),
    } as unknown as pg.Client;
    await expect(referencingColumns(fake, 'products')).rejects.toThrow('reference_scan_incomplete');
    const composite = {
      query: async () => ({ rows: [{ table_name: 'x', column_name: 'y', width: 2 }] }),
    } as unknown as pg.Client;
    await expect(referencingColumns(composite, 'products')).rejects.toThrow(
      'reference_scan_unsupported',
    );
  });

  it('M4: every kind of reference keeps its product (rows, provenance and the reference survive)', async () => {
    // purge() removes foreign users between iterations, so each reference makes its own person.
    const person = () => foreignUser(`retention-${randomUUID()}@renoda.invalid`);
    const kinds: [string, () => Promise<string[]>][] = [
      [
        'product_variants',
        async () => {
          await fillInsert('product_variants', { product_id: ids[0] });
          return [ids[0]];
        },
      ],
      [
        'favorites',
        async () => {
          await fillInsert('favorites', { user_id: await person(), product_id: ids[0] });
          return [ids[0]];
        },
      ],
      [
        'product_reviews',
        async () => {
          await fillInsert('product_reviews', { user_id: await person(), product_id: ids[0] });
          return [ids[0]];
        },
      ],
      [
        'product_questions',
        async () => {
          await fillInsert('product_questions', { user_id: await person(), product_id: ids[0] });
          return [ids[0]];
        },
      ],
      [
        'inquiry_threads',
        async () => {
          await fillInsert('inquiry_threads', {
            user_id: await person(),
            vendor_id: await vendorOf(ids[0]),
            product_id: ids[0],
          });
          return [ids[0]];
        },
      ],
      [
        'bundle_members',
        async () => {
          await fillInsert('bundle_members', {
            bundle_product_id: ids[0],
            member_product_id: ids[1],
          });
          return [ids[0], ids[1]];
        },
      ],
      [
        'campaign_products',
        async () => {
          const campaign = await fillInsert('campaigns', { vendor_id: await vendorOf(ids[0]) });
          await fillInsert('campaign_products', { campaign_id: campaign.id, product_id: ids[0] }, [
            'campaign_id',
            'product_id',
          ]);
          return [ids[0]];
        },
      ],
      [
        'interaction_events',
        async () => {
          await fillInsert('interaction_events', { product_id: ids[0] });
          return [ids[0]];
        },
      ],
      [
        'model_requests',
        async () => {
          await fillInsert('model_requests', {
            vendor_id: await vendorOf(ids[0]),
            product_id: ids[0],
          });
          return [ids[0]];
        },
      ],
      [
        'designs.scene',
        async () => {
          await db.query(
            "INSERT INTO rooms(id,name,source,floor_polygon,ceiling_height,document,updated_at) VALUES($1,'CV2 importer fixture','CONFIGURATOR_RECT','[[0,0],[4,0],[4,4],[0,4]]',3,'{}',(now() AT TIME ZONE 'UTC'))",
            [roomId],
          );
          await db.query(
            "INSERT INTO designs(id,user_id,room_id,name,scene,updated_at) VALUES($1,$2,$3,'CV2 importer fixture',$4,(now() AT TIME ZONE 'UTC'))",
            [
              designId,
              await person(),
              roomId,
              JSON.stringify({ schemaVersion: 1, items: [{ id: 'kept', productId: ids[0] }] }),
            ],
          );
          return [ids[0]];
        },
      ],
    ];
    for (const [name, setupReference] of kinds) {
      const { batchId, planSha256 } = await freshApply();
      const keep = await setupReference();
      const result = await rollback(db, mutation(batchId, planSha256));
      expect(result.retained.sort(), name).toEqual([...keep].sort());
      expect(result.removed.sort(), name).toEqual(ids.filter((id) => !keep.includes(id)).sort());
      for (const id of keep) {
        expect(await exists('products', 'id', id), `${name} product`).toBe(true);
        expect(await exists('catalog_source_products', 'product_id', id), `${name} prov`).toBe(
          true,
        );
        expect(await exists('assets_3d', 'product_id', id), `${name} asset`).toBe(true);
        expect(await exists('product_images', 'product_id', id), `${name} image`).toBe(true);
      }
      expect(
        (await db.query('SELECT status FROM catalog_import_batches WHERE id=$1', [batchId])).rows[0]
          .status,
        name,
      ).toBe('APPLIED');
    }
    await purge();
    // Rows that point at the product's asset or image (childReferenced) are guarded too: probe tables with
    // real FKs (created and dropped here) stand in for a future referencing feature.
    for (const [table, parent] of [
      ['cv2_05b_probe_asset_ref', 'assets_3d'],
      ['cv2_05b_probe_image_ref', 'product_images'],
    ] as const) {
      const { batchId, planSha256 } = await freshApply();
      await db.query(
        `CREATE TABLE ${table} (id text PRIMARY KEY, ref_id text NOT NULL REFERENCES ${parent}(id) ON DELETE CASCADE)`,
      );
      try {
        const refId = parent === 'assets_3d' ? assetIds[0]! : imageIds[0]!;
        await db.query(`INSERT INTO ${table}(id,ref_id) VALUES ('probe',$1)`, [refId]);
        const result = await rollback(db, mutation(batchId, planSha256));
        expect(result.retained, table).toEqual([ids[0]]);
        expect(await exists(table, 'id', 'probe'), table).toBe(true);
      } finally {
        await db.query(`DROP TABLE ${table}`);
      }
    }
  });

  it('M4/owner: a vendor survives rollback when a person touched it in any way', async () => {
    const touches: [string, () => Promise<void>][] = [
      [
        'password',
        async () =>
          void (await db.query("UPDATE users SET password_hash='changed' WHERE id=$1", [users[0]])),
      ],
      [
        'company_name',
        async () =>
          void (await db.query("UPDATE vendor_profiles SET company_name='Renamed' WHERE id=$1", [
            vendors[0],
          ])),
      ],
      [
        'description',
        async () =>
          void (await db.query(
            "UPDATE vendor_profiles SET description='We sell chairs' WHERE id=$1",
            [vendors[0]],
          )),
      ],
      [
        'contact_prefs',
        async () =>
          void (await db.query(
            'UPDATE vendor_profiles SET contact_prefs=\'{"inquiry": true}\' WHERE id=$1',
            [vendors[0]],
          )),
      ],
      [
        'user name',
        async () =>
          void (await db.query("UPDATE users SET name='A Person' WHERE id=$1", [users[0]])),
      ],
      [
        'vendor_members',
        async () => {
          const person = await foreignUser(`member-${runId}@renoda.invalid`);
          await fillInsert('vendor_members', { vendor_id: vendors[0], user_id: person });
        },
      ],
      [
        'another product of the vendor',
        async () => void (await foreignProduct(`other-${runId}`, vendors[0])),
      ],
    ];
    {
      // Baseline: an untouched pair of placeholders is removed.
      const { batchId, planSha256 } = await freshApply();
      await rollback(db, mutation(batchId, planSha256));
      expect((await counts()).vendors).toBe(0);
    }
    for (const [name, touch] of touches) {
      const { batchId, planSha256 } = await freshApply();
      await touch();
      const result = await rollback(db, mutation(batchId, planSha256));
      expect(
        await exists('vendor_profiles', 'id', vendors[0]!),
        `${name}: touched vendor kept`,
      ).toBe(true);
      expect(await exists('vendor_profiles', 'id', vendors[1]!), `${name}: untouched removed`).toBe(
        false,
      );
      expect(result.retained, name).toEqual([]);
    }
  });

  it('M4: apply and rollback are atomic after the first write (whole-database fingerprint)', async () => {
    await purge();
    // A user row with the importer vendor's deterministic id but another email: the plan cannot see a
    // conflict, so the failure happens after the batch row and others were already inserted.
    await db.query(
      "INSERT INTO users(id,email,password_hash,role,name,email_verified,updated_at) VALUES($1,$2,'x','VENDOR_USER','atomic',true,(now() AT TIME ZONE 'UTC'))",
      [users[0], `atomic-${runId}@renoda.invalid`],
    );
    const input = await build();
    expect(planSeedImport(input.plan).counts.CREATE).toBe(3);
    const before = await fingerprints();
    await expect(runApply(input)).rejects.toThrow(/duplicate key/);
    expect(await fingerprints()).toEqual(before);
    await db.query('DELETE FROM users WHERE id=$1', [users[0]]);
    // Rollback: inject a failure at the very last step (the vendor user delete) after rows were deleted.
    const { batchId, planSha256 } = await freshApply();
    await db.query(
      "CREATE FUNCTION public.cv2_05b_block_user_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'cv2 injected failure'; END $$",
    );
    await db.query(
      'CREATE TRIGGER cv2_05b_block_user_delete BEFORE DELETE ON users FOR EACH ROW EXECUTE FUNCTION public.cv2_05b_block_user_delete()',
    );
    try {
      const applied = await fingerprints();
      await expect(rollback(db, mutation(batchId, planSha256))).rejects.toThrow(
        /cv2 injected failure/,
      );
      expect(await fingerprints()).toEqual(applied);
      expect((await counts()).products).toBe(3);
    } finally {
      await db.query('DROP TRIGGER cv2_05b_block_user_delete ON users');
      await db.query('DROP FUNCTION public.cv2_05b_block_user_delete()');
    }
    expect((await rollback(db, mutation(batchId, planSha256))).removed).toHaveLength(3);
  });

  it('serialises two concurrent applies into one row set (advisory lock + plan_stale)', async () => {
    await purge();
    const other = await connectTarget(target);
    try {
      const a = await build(db);
      const b = await build(other);
      expect(b.planSha256).toBe(a.planSha256);
      const results = await Promise.allSettled([runApply(a, db), runApply(b, other)]);
      const ok = results.filter((r) => r.status === 'fulfilled');
      const failed = results.filter((r) => r.status === 'rejected');
      expect(ok).toHaveLength(1);
      expect(failed).toHaveLength(1);
      expect(String((failed[0] as PromiseRejectedResult).reason.message)).toBe('plan_stale');
      expect(await counts()).toEqual({
        products: 3,
        assets: 3,
        images: 6,
        models: 3,
        vendors: 2,
        batches: 1,
      });
      // Idempotent afterwards: a third apply plans three NOOPs and writes nothing.
      const settled = await fingerprints();
      expect((await runApply(await build())).batchId).toBeNull();
      expect(await fingerprints()).toEqual(settled);
    } finally {
      await other.end();
    }
  });

  it('negative plans: stale digest, missing acknowledgement, unusable category write nothing', async () => {
    await purge();
    const input = await build();
    const before = await fingerprints();
    await expect(runApply({ ...input, planSha256: 'a'.repeat(64) })).rejects.toThrow('plan_stale');
    await expect(runApply({ ...input, yes: false })).rejects.toThrow('mutation_ack_required');
    await expect(runApply({ ...input, planSha256: 'not-a-digest' })).rejects.toThrow(
      'mutation_ack_required',
    );
    await expect(runApply({ ...input, toolCommit: 'HEAD; drop table' })).rejects.toThrow(
      'mutation_ack_required',
    );
    expect(await fingerprints()).toEqual(before);
    // Category not ACTIVE => BLOCK for every record of that leaf, zero writes. The row is restored below
    // and the final whole-database fingerprint proves it.
    const slug = metadata.records[0]!.categorySlug;
    const original = (await db.query('SELECT status FROM categories WHERE slug=$1', [slug])).rows[0]
      .status;
    await db.query("UPDATE categories SET status='HIDDEN' WHERE slug=$1", [slug]);
    try {
      const blocked = await build();
      const plan = planSeedImport(blocked.plan);
      expect(plan.counts.BLOCK).toBeGreaterThan(0);
      expect(
        plan.records.find((r) => r.productKey === metadata.records[0]!.productKey),
      ).toMatchObject({
        class: 'BLOCK',
        code: 'category_unusable',
      });
      const mid = await fingerprints();
      await expect(runApply(blocked)).rejects.toThrow('plan_blocked');
      expect(await fingerprints()).toEqual(mid);
    } finally {
      await db.query('UPDATE categories SET status=$2 WHERE slug=$1', [slug, original]);
    }
    expect(await fingerprints()).toEqual(before);
    const snap = await snapshot(db, false, scope);
    expect(snap.categories[slug]).toEqual({ leaf: true, active: true });
    expect(snap.placementRules[slug]).toContain(metadata.records[0]!.anchorType);
    expect(snap.vendorFreePlan).toBe(true);
  });

  it('conflicts: slug taken, unbound same-email vendor (case-insensitive); neither is adopted or reset', async () => {
    await purge();
    const m0 = metadata.records[0]!;
    // (1) a product that is not the importer's holds the planned slug.
    const taken = await foreignProduct(m0.slug);
    {
      const input = await build();
      const plan = planSeedImport(input.plan);
      expect(plan.records.find((r) => r.productKey === m0.productKey)).toMatchObject({
        class: 'CONFLICT',
        code: 'slug_taken',
      });
      expect(plan.counts).toMatchObject({ CREATE: 2, CONFLICT: 1 });
      const result = await runApply(input);
      expect(result.counts).toMatchObject({ CREATE: 2, CONFLICT: 1 });
      expect((await counts()).products).toBe(2);
      expect(
        (await db.query('SELECT slug,vendor_id FROM products WHERE id=$1', [taken.productId]))
          .rows[0],
      ).toEqual({ slug: m0.slug, vendor_id: taken.profileId });
      await rollback(db, mutation(result.batchId!, input.planSha256));
    }
    await purge();
    // (2) a user holds an importer vendor's email (any letter case) without a binding row.
    const vendor = verified.defaults.vendors.find((v) => v.sources.includes(m0.source))!;
    const unboundUser = await foreignUser(vendor.email.toUpperCase());
    {
      const input = await build();
      const plan = planSeedImport(input.plan);
      expect(plan.vendors.find((v) => v.slug === vendor.slug)!.state).toBe('unbound');
      const conflicts = plan.records.filter((r) => r.class === 'CONFLICT');
      expect(conflicts.length).toBeGreaterThan(0);
      expect(conflicts.every((r) => r.code === 'vendor_unbound')).toBe(true);
      expect(conflicts.every((r) => r.vendorSlug === vendor.slug)).toBe(true);
      const result = await runApply(input);
      expect(result.counts.CONFLICT).toBe(conflicts.length);
      expect(
        (await db.query('SELECT password_hash,name FROM users WHERE id=$1', [unboundUser])).rows[0],
      ).toEqual({ password_hash: 'x', name: 'foreign' });
      expect(
        (await db.query('SELECT id FROM catalog_import_vendors WHERE slug=$1', [vendor.slug]))
          .rowCount,
      ).toBe(0);
      await rollback(db, mutation(result.batchId!, input.planSha256));
    }
    await purge();
  });

  it('snapshot reads only planned rows: unrelated users and products are not loaded (m1)', async () => {
    await purge();
    const other = await foreignProduct(`unrelated-${runId}`);
    const snap = await snapshot(db, false, scope);
    expect(snap.productSlugs).toEqual([]);
    expect(snap.productIds).toEqual([]);
    expect(Object.keys(snap.vendors)).toEqual([]);
    expect(JSON.stringify(snap)).not.toContain(other.productId);
    expect(JSON.stringify(snap)).not.toContain('foreign-');
    // No scope at all (CLI `snapshot` mode) reads no customer rows either.
    const bare = await snapshot(db);
    expect(bare.productIds).toEqual([]);
    expect(Object.keys(bare.vendors)).toEqual([]);
  });

  /* ------------------------------------------------------------------ CV2-05v-6a */
  /**
   * A synthetic wave-2 attach (what 05v-6c will write): a FAMILY_ATTACH batch, `siblings` new products under the anchor's
   * vendor (each with asset, one model whose source product is the ANCHOR's, one image + its provenance), the family with
   * the anchor and the siblings as members, and (when asked) the family's `catalog_source_families` row. Every random row
   * is registered for purge().
   */
  async function syntheticAttach(
    anchorIndex: number,
    {
      siblings = 1,
      sourceFamily,
      anchorMember = true,
    }: { siblings?: number; sourceFamily?: boolean; anchorMember?: boolean } = {},
  ) {
    const anchorId = ids[anchorIndex]!;
    const vendor = await vendorOf(anchorId);
    const sp = (
      await db.query(
        'SELECT id,source,product_key FROM catalog_source_products WHERE product_id=$1',
        [anchorId],
      )
    ).rows[0];
    const batch = randomUUID();
    batchIds.push(batch);
    const attachSha = sha256(`attach-plan-${batch}`);
    await insert(db, 'catalog_import_batches', {
      id: batch,
      kind: 'FAMILY_ATTACH',
      status: 'APPLIED',
      profile: 'e2e',
      tool_commit: '41d73bf',
      plan_sha256: attachSha,
      upload_plan_sha256: attachSha,
      manifests_sha256: attachSha,
      registry_sha256: attachSha,
      report_sha256: attachSha,
      selection_sha256: attachSha,
      metadata_sha256: null,
      counts: '{}',
      ref_batch_id: null,
    });
    const familyId = randomUUID();
    extra.families.push(familyId);
    await insert(db, 'product_families', { id: familyId, vendor_id: vendor });
    // `anchorMember: false` leaves the anchor without a product_family_members row, so nothing but the retain rule
    // (and, for a family provenance row, the direct FK) can keep it: the rule is then proven on its own.
    if (anchorMember)
      await insert(db, 'product_family_members', {
        product_id: anchorId,
        family_id: familyId,
        label: 'Standart',
        axis: 'COLOUR',
        colour_hex: '#102030',
        is_default: true,
        sort_order: 0,
      });
    const members: { productId: string; assetId: string; modelId: string }[] = [];
    for (let i = 1; i <= siblings; i++) {
      const sibling = await foreignProduct(`attach-sibling-${randomUUID()}`, vendor);
      const assetId = randomUUID();
      await db.query(
        `INSERT INTO assets_3d (id,product_id,tier,source_format,updated_at) VALUES ($1,$2,'TIER1_TEAM','GENERATED',now())`,
        [assetId, sibling.productId],
      );
      const imageId = randomUUID();
      await insert(db, 'product_images', {
        id: imageId,
        product_id: sibling.productId,
        url: `${target.publicUrl}/attach/${imageId}.jpg`,
        object_key: `attach/${imageId}.jpg`,
        width: 10,
        height: 10,
        sort_order: 0,
      });
      const modelId = randomUUID();
      await insert(db, 'catalog_source_models', {
        id: modelId,
        batch_id: batch,
        source_product_id: sp.id,
        product_id: sibling.productId,
        model_key: `${sp.source}:model:attach-${modelId}`,
        upstream_item_id: null,
        asset_id: assetId,
        category_slug: 'x',
        mount: 'floor',
        record_sha256: 'c'.repeat(64),
        private_name: null,
        licence: '{}',
        attribution: 'a',
        licence_id: 'CC-BY-4.0',
        licence_url: 'https://creativecommons.org/licenses/by/4.0/',
        author: 'a',
        changes: 'c',
        photo_provenance: null,
        scale_evidence: 's',
        derivation: '{}',
      });
      await db.query(
        `INSERT INTO catalog_source_images (id,source_model_id,sha256,role,product_image_id,licence,author,source_url,changes) VALUES ($1,$2,$3,'catalogue_photo',$4,'{}','a','https://example.invalid/i','c')`,
        [randomUUID(), modelId, 'e'.repeat(64), imageId],
      );
      await insert(db, 'product_family_members', {
        product_id: sibling.productId,
        family_id: familyId,
        label: `Seçenek ${i}`,
        axis: 'COLOUR',
        colour_hex: null,
        is_default: false,
        sort_order: i,
      });
      members.push({ productId: sibling.productId, assetId, modelId });
    }
    // Only ABO families attach siblings (catalog_source_families.source CHECK); the other anchors take siblings without it.
    if (sourceFamily ?? sp.source === 'abo')
      await insert(db, 'catalog_source_families', {
        id: randomUUID(),
        batch_id: batch,
        source: sp.source,
        product_key: sp.product_key,
        family_id: familyId,
        anchor_product_id: anchorId,
      });
    return { batch, attachSha, familyId, anchorId, sourceProductId: sp.id as string, members };
  }
  /** Removes one synthetic attach again, children first (what the 05v-6c rollback will do). */
  async function dropAttach(a: Awaited<ReturnType<typeof syntheticAttach>>) {
    await db.query('DELETE FROM catalog_source_families WHERE batch_id=$1', [a.batch]);
    const productIds = a.members.map((m) => m.productId);
    await db.query('DELETE FROM catalog_source_images WHERE source_model_id=ANY($1::text[])', [
      a.members.map((m) => m.modelId),
    ]);
    await db.query('DELETE FROM catalog_source_models WHERE batch_id=$1', [a.batch]);
    await db.query('DELETE FROM product_families WHERE id=$1', [a.familyId]);
    await db.query('DELETE FROM product_images WHERE product_id=ANY($1::text[])', [productIds]);
    await db.query('DELETE FROM assets_3d WHERE product_id=ANY($1::text[])', [productIds]);
    await db.query('DELETE FROM products WHERE id=ANY($1::text[])', [productIds]);
    await db.query('DELETE FROM catalog_import_batches WHERE ref_batch_id=$1', [a.batch]);
    await db.query('DELETE FROM catalog_import_batches WHERE id=$1', [a.batch]);
  }
  /** Index into `ids` of the anchor whose source is `source` (the synthetic scenario has one of each). */
  async function anchorOf(source: 'abo' | 'renoda-fixture' | 'renoda-sam3d') {
    const rows = (
      await db.query(
        'SELECT product_id FROM catalog_source_products WHERE product_id=ANY($1::text[]) AND source=$2',
        [ids, source],
      )
    ).rows;
    expect(rows).toHaveLength(1);
    return ids.indexOf(rows[0].product_id);
  }
  const row = async (sql: string, args: unknown[] = []) => (await db.query(sql, args)).rows[0];
  const num = async (sql: string, args: unknown[] = []) => Number((await row(sql, args)).n);
  /** A bucket that answers every HEAD of a planned object with exactly the planned length, hash and type. */
  const equalStore = (
    planned: readonly { key: string; bytes: number; sha256: string; contentType: string }[],
  ) => {
    const wanted = new Map(planned.map((o) => [o.key, o]));
    return {
      bucket: target.bucket,
      client: {
        send: async (command: { input: { Key: string } }) => {
          const o = wanted.get(command.input.Key)!;
          return {
            ContentLength: o.bytes,
            Metadata: { sha256: o.sha256 },
            ContentType: o.contentType,
          };
        },
      },
    } as unknown as ObjectStore;
  };

  it('6a: insertRecord writes the model row product_id; the INSERT contract and the column both refuse a row without it', async () => {
    await freshApply();
    const models = (
      await db.query(
        'SELECT m.model_key,m.product_id,p.product_id AS source_product_id FROM catalog_source_models m JOIN catalog_source_products p ON p.id=m.source_product_id WHERE m.asset_id=ANY($1::text[]) ORDER BY m.model_key',
        [assetIds],
      )
    ).rows;
    expect(models).toHaveLength(3);
    for (const m of models) expect(m.product_id).toBe(m.source_product_id);
    expect(models.map((m) => m.product_id).sort()).toEqual([...ids].sort());
    // The contract names product_id: a writer that forgets it fails in the guard, before SQL.
    expect(INSERT_COLUMNS.catalog_source_models).toContain('product_id');
    const any = (
      await db.query('SELECT * FROM catalog_source_models WHERE asset_id=$1', [assetIds[0]])
    ).rows[0];
    const { product_id: _dropped, ...withoutProductId } = any;
    await expect(
      insert(db, 'catalog_source_models', { ...withoutProductId, id: randomUUID() }),
    ).rejects.toThrow('insert_columns_changed');
    // And the column itself is NOT NULL (raw SQL, no contract).
    await db.query('BEGIN');
    try {
      await negative(() =>
        db.query(
          `INSERT INTO catalog_source_models (id,batch_id,source_product_id,model_key,asset_id,category_slug,mount,record_sha256,licence,attribution,licence_id,licence_url,author,changes,scale_evidence,derivation)
           SELECT $1,batch_id,source_product_id,$2,$3,category_slug,mount,record_sha256,licence,attribution,licence_id,licence_url,author,changes,scale_evidence,derivation FROM catalog_source_models LIMIT 1`,
          [randomUUID(), `abo:model:${randomUUID()}`, assetIds[1]],
        ),
      );
    } finally {
      await db.query('ROLLBACK');
    }
    // The family tables have a pinned contract as well (the writer arrives with 05v-6c).
    expect(INSERT_COLUMNS.product_families).toEqual(['id', 'vendor_id']);
    expect(INSERT_COLUMNS.product_family_members).toContain('is_default');
  });

  it('6a/F2: after an attach the seed plan is all NOOP and the report stays ok (no family_has_unseen_child)', async () => {
    await freshApply();
    const before = planSeedImport((await build()).plan);
    expect(before.counts).toEqual({ CREATE: 0, NOOP: 3, CONFLICT: 0, BLOCK: 0 });
    // two siblings on the ABO anchor (with its family provenance row), one on the fixture anchor, none on the third
    const first = await syntheticAttach(await anchorOf('abo'), { siblings: 2 });
    const second = await syntheticAttach(await anchorOf('renoda-fixture'));
    // the sibling model rows really hang under the anchors' source products ...
    expect(
      await num(
        'SELECT count(*) AS n FROM catalog_source_models WHERE source_product_id IN (SELECT id FROM catalog_source_products WHERE product_id=ANY($1::text[]))',
        [ids],
      ),
    ).toBe(6);
    // ... and the seed snapshot still sees exactly the three anchor models, bound 1:1.
    const snap = await snapshot(db, false, scope);
    expect(Object.keys(snap.boundModels)).toHaveLength(3);
    expect(Object.keys(snap.boundProducts)).toHaveLength(3);
    const input = await build();
    const plan = planSeedImport(input.plan);
    expect(plan.counts).toEqual({ CREATE: 0, NOOP: 3, CONFLICT: 0, BLOCK: 0 });
    expect(JSON.stringify(plan)).not.toContain('family_has_unseen_child');
    expect(plan.planSha256).toBe(before.planSha256);
    // report: the DB part is real, the bucket answers every HEAD with the planned object
    const report = await buildReport(
      db,
      equalStore(plan.uploadPlan),
      target,
      plan,
      planSourceOf(input.plan),
      { sample: 0 },
    );
    expect(report.problems).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.planned).toBe(3);
    // an apply with the approved digest writes nothing
    const fp = await fingerprints();
    expect((await runApply(input)).batchId).toBeNull();
    expect(await fingerprints()).toEqual(fp);
    await dropAttach(first);
    await dropAttach(second);
  });

  it('6a/F3: rollback retains an anchor that has siblings or a family row and keeps its models; a later rollback completes', async () => {
    const { batchId, planSha256 } = await freshApply();
    const m = mutation(batchId, planSha256);
    const [abo, fixture, sam] = [
      await anchorOf('abo'),
      await anchorOf('renoda-fixture'),
      await anchorOf('renoda-sam3d'),
    ];
    const withSiblings = await syntheticAttach(abo, { siblings: 2 }); // two siblings and the family row
    const siblingOnly = await syntheticAttach(fixture); // one sibling model, no family provenance row (not an ABO family)
    const result = await rollback(db, m);
    expect(result.removed).toEqual([ids[sam]]);
    expect(result.retained.sort()).toEqual([ids[abo], ids[fixture]].sort());
    expect(result.anchorHasSiblings.sort()).toEqual([ids[abo], ids[fixture]].sort());
    const batch = await row('SELECT * FROM catalog_import_batches WHERE id=$1', [batchId]);
    expect(batch.status).toBe('APPLIED');
    expect(batch.counts.rollback).toEqual({
      removed: [ids[sam]],
      retained: result.retained,
      anchorHasSiblings: result.anchorHasSiblings,
    });
    // The retain rule ran before any provenance delete: the anchors' source products and models and every sibling row survive.
    const kept = [ids[abo]!, ids[fixture]!];
    expect(await num('SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])', [kept])).toBe(
      2,
    );
    expect(
      await num(
        'SELECT count(*) AS n FROM catalog_source_products WHERE product_id=ANY($1::text[])',
        [kept],
      ),
    ).toBe(2);
    expect(
      await num(
        'SELECT count(*) AS n FROM catalog_source_models WHERE source_product_id=ANY($1::text[])',
        [[withSiblings.sourceProductId, siblingOnly.sourceProductId]],
      ),
    ).toBe(5);
    expect(
      await num(
        'SELECT count(*) AS n FROM catalog_source_images WHERE source_model_id=ANY($1::text[])',
        [withSiblings.members.map((x) => x.modelId)],
      ),
    ).toBe(2);
    expect(
      await num('SELECT count(*) AS n FROM catalog_source_families WHERE family_id=$1', [
        withSiblings.familyId,
      ]),
    ).toBe(1);
    expect(
      await num('SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])', [
        [...withSiblings.members, ...siblingOnly.members].map((x) => x.productId),
      ]),
    ).toBe(3);
    // the removed anchor's rows are gone; a replay reports the same retained anchors; the kill switch still works on them
    expect(
      await num('SELECT count(*) AS n FROM catalog_source_models WHERE product_id=$1', [ids[sam]]),
    ).toBe(0);
    expect((await rollback(db, m)).anchorHasSiblings.sort()).toEqual(kept.sort());
    expect((await changeStatus(db, m, 'DEACTIVATE')).changed).toBe(2);
    // siblings are not the seed batch's: the seed kill switch left them ACTIVE
    expect(
      await num("SELECT count(*) AS n FROM products WHERE id=ANY($1::text[]) AND status='ACTIVE'", [
        [...withSiblings.members, ...siblingOnly.members].map((x) => x.productId),
      ]),
    ).toBe(3);
    // Once the family provenance is gone the retry completes and the batch is ROLLED_BACK.
    await dropAttach(withSiblings);
    await dropAttach(siblingOnly);
    const last = await rollback(db, m);
    expect(last.removed.sort()).toEqual(kept.sort());
    expect(last.retained).toEqual([]);
    expect(
      (await row('SELECT status FROM catalog_import_batches WHERE id=$1', [batchId])).status,
    ).toBe('ROLLED_BACK');
    expect(
      await num('SELECT count(*) AS n FROM catalog_source_models WHERE asset_id=ANY($1::text[])', [
        assetIds,
      ]),
    ).toBe(0);
  });

  it('6a/F3: a family provenance row alone (no sibling yet) also retains its anchor', async () => {
    const { batchId, planSha256 } = await freshApply();
    const m = mutation(batchId, planSha256);
    const abo = await anchorOf('abo');
    const familyOnly = await syntheticAttach(abo, { siblings: 0 });
    expect(familyOnly.members).toEqual([]);
    const result = await rollback(db, m);
    expect(result.retained).toEqual([ids[abo]]);
    expect(result.anchorHasSiblings).toEqual([ids[abo]]);
    expect(result.removed.sort()).toEqual(ids.filter((_, i) => i !== abo).sort());
    expect(
      await num('SELECT count(*) AS n FROM catalog_source_models WHERE product_id=$1', [ids[abo]]),
    ).toBe(1);
    expect(
      await num('SELECT count(*) AS n FROM catalog_source_families WHERE batch_id=$1', [
        familyOnly.batch,
      ]),
    ).toBe(1);
    await dropAttach(familyOnly);
    expect((await rollback(db, m)).removed).toEqual([ids[abo]]);
  });

  it('6a/F3/S1: sibling provenance alone retains the anchor (no membership row, no family row on the anchor)', async () => {
    const { batchId, planSha256 } = await freshApply();
    const m = mutation(batchId, planSha256);
    const abo = await anchorOf('abo');
    const attach = await syntheticAttach(abo, {
      siblings: 1,
      sourceFamily: false,
      anchorMember: false,
    });
    // The only things that point at the anchor besides its own provenance: nothing in the generic reference scan.
    expect(
      await num('SELECT count(*) AS n FROM product_family_members WHERE product_id=$1', [ids[abo]]),
    ).toBe(0);
    expect(
      await num('SELECT count(*) AS n FROM catalog_source_families WHERE anchor_product_id=$1', [
        ids[abo],
      ]),
    ).toBe(0);
    const refs = await referencingColumns(db, 'products');
    for (const r of refs.filter(
      (x) =>
        ![
          'catalog_source_products',
          'catalog_source_models',
          'assets_3d',
          'product_images',
        ].includes(x.table),
    ))
      expect(
        await num(`SELECT count(*) AS n FROM "${r.table}" WHERE "${r.column}"=$1`, [ids[abo]]),
        r.table,
      ).toBe(0);
    const result = await rollback(db, m);
    expect(result.retained).toEqual([ids[abo]]);
    expect(result.anchorHasSiblings).toEqual([ids[abo]]);
    expect(result.removed.sort()).toEqual(ids.filter((_, i) => i !== abo).sort());
    // the sibling's provenance (model, image) and the anchor's own models survive the rollback
    expect(
      await num('SELECT count(*) AS n FROM catalog_source_models WHERE source_product_id=$1', [
        attach.sourceProductId,
      ]),
    ).toBe(2);
    expect(
      await num('SELECT count(*) AS n FROM catalog_source_images WHERE source_model_id=$1', [
        attach.members[0]!.modelId,
      ]),
    ).toBe(1);
    expect(await num('SELECT count(*) AS n FROM products WHERE id=$1', [ids[abo]])).toBe(1);
    await dropAttach(attach);
    expect((await rollback(db, m)).removed).toEqual([ids[abo]]);
  });

  it('6a/F3/S1: a family provenance row alone retains the anchor (no membership row, no sibling)', async () => {
    const { batchId, planSha256 } = await freshApply();
    const m = mutation(batchId, planSha256);
    const abo = await anchorOf('abo');
    const attach = await syntheticAttach(abo, { siblings: 0, anchorMember: false });
    expect(attach.members).toEqual([]);
    expect(
      await num('SELECT count(*) AS n FROM product_family_members WHERE product_id=$1', [ids[abo]]),
    ).toBe(0);
    expect(
      await num('SELECT count(*) AS n FROM catalog_source_models WHERE source_product_id=$1', [
        attach.sourceProductId,
      ]),
    ).toBe(1);
    const result = await rollback(db, m);
    expect(result.retained).toEqual([ids[abo]]);
    expect(result.anchorHasSiblings).toEqual([ids[abo]]);
    expect(
      await num('SELECT count(*) AS n FROM catalog_source_families WHERE batch_id=$1', [
        attach.batch,
      ]),
    ).toBe(1);
    expect(
      await num('SELECT count(*) AS n FROM catalog_source_models WHERE product_id=$1', [ids[abo]]),
    ).toBe(1);
    await dropAttach(attach);
    expect((await rollback(db, m)).removed).toEqual([ids[abo]]);
  });

  it('6a/F3: the batch kind is a parameter: attach batches are refused by the seed path, seed batches by the attach path, changeStatus follows the model rows', async () => {
    const { batchId, planSha256 } = await freshApply();
    const seed = mutation(batchId, planSha256);
    const attach = await syntheticAttach(0, { siblings: 2 });
    const mut = mutation(attach.batch, attach.attachSha);
    const contentBefore = (
      await db.query(
        'SELECT id,content_version FROM products WHERE id=ANY($1::text[]) ORDER BY id',
        [[...ids, ...attach.members.map((x) => x.productId)]],
      )
    ).rows;
    // default (seed) kinds refuse the attach batch for both entry points ...
    await expect(rollback(db, mut)).rejects.toThrow('batch_mismatch');
    await expect(changeStatus(db, mut, 'DEACTIVATE')).rejects.toThrow('batch_mismatch');
    // ... and the attach kinds refuse the seed batch
    await expect(changeStatus(db, seed, 'DEACTIVATE', ATTACH_BATCH_KINDS)).rejects.toThrow(
      'batch_mismatch',
    );
    // DEACTIVATE of the seed batch changes the three anchors and no sibling
    const sibling = (id: string) =>
      row('SELECT status FROM products WHERE id=$1', [id]).then((r) => r.status);
    expect((await changeStatus(db, seed, 'DEACTIVATE')).changed).toBe(3);
    for (const s of attach.members) expect(await sibling(s.productId)).toBe('ACTIVE');
    expect((await changeStatus(db, seed, 'REACTIVATE')).changed).toBe(3);
    // DEACTIVATE of the attach batch changes the siblings and never their anchor
    expect((await changeStatus(db, mut, 'DEACTIVATE', ATTACH_BATCH_KINDS)).changed).toBe(2);
    for (const s of attach.members) expect(await sibling(s.productId)).toBe('INACTIVE');
    expect(await sibling(ids[0])).toBe('ACTIVE');
    expect((await changeStatus(db, mut, 'REACTIVATE', ATTACH_BATCH_KINDS)).changed).toBe(2);
    for (const s of attach.members) expect(await sibling(s.productId)).toBe('ACTIVE');
    // content versions of anchors and siblings are exactly what they were (a status kill switch is not a content edit)
    const versions = async () =>
      (
        await db.query(
          'SELECT id,content_version FROM products WHERE id=ANY($1::text[]) ORDER BY id',
          [[...ids, ...attach.members.map((x) => x.productId)]],
        )
      ).rows;
    expect(await versions()).toEqual(contentBefore);
    await dropAttach(attach);
  });

  /* ------------------------------------------------------------------ CV2-05b-3 */
  describe('CV2-05b-3: bundle path, upload, report, local-seed, purge (synthetic bundle, fake S3)', () => {
    let real: RealScenario;
    let scratch: string;
    let local: FakeS3; // stands in for the local RustFS bucket and its public URL
    let r2: FakeS3; // stands in for public R2 (mirror source)
    const deps = () => ({ pins: real.s.pins, data: real.s.data });
    const env = (fake: FakeS3): Record<string, string | undefined> => ({
      ...process.env,
      S3_ENDPOINT: fake.url,
      S3_BUCKET: 'keyif-catalog',
      S3_ACCESS_KEY_ID: 'test',
      S3_SECRET_ACCESS_KEY: 'test',
      ASSET_PUBLIC_URL: `${fake.url}/keyif-catalog`,
      GIT_SHA: '05b3abc',
    });
    /** Runs the CLI, capturing its JSON lines (never real stdout noise in the log). */
    async function cli(
      args: string[],
      fake: FakeS3,
      extra: Parameters<typeof run>[2] = deps(),
    ): Promise<{ code: number; lines: Loose[] }> {
      const lines: Loose[] = [];
      const original = console.log;
      const info = console.info;
      console.log = console.info = (text: string) => {
        try {
          lines.push(JSON.parse(text));
        } catch {
          // ignore
        }
      };
      try {
        return { code: await run(args, env(fake), extra), lines };
      } finally {
        console.log = original;
        console.info = info;
      }
    }
    const last = (r: { lines: Loose[] }) => r.lines[r.lines.length - 1]!;
    /** The committed metadata (both files) of the synthetic bundle, loaded under pins that carry their hashes. */
    const synthMetadata = () => {
      const verifiedReal = verifySeedInputs(real.s.bytes, real.s.pins, real.s.data);
      const stageJson = JSON.parse(readFileSync(join(scratch, 'out', 'stage.json'), 'utf8'));
      const pure = deriveSeedMetadata(verifiedReal, stageJson.imageFormats);
      const text = serializeSeedMetadata(buildSeedMetadataFile(pure, stageJson));
      const mapsText = serializeHeightMaps(buildSeedHeightMaps(pure, stageJson));
      const pins: SeedImportPins = {
        ...real.s.pins,
        seedMetadataSha256: sha256(text),
        seedHeightMapsSha256: sha256(mapsText),
      };
      return loadSeedMetadata(text, pins, real.s.data, mapsText);
    };
    const strip = (row: Loose) =>
      Object.fromEntries(
        Object.entries(row).filter(
          ([k]) =>
            !/_at$/.test(k) && !['searchVector', 'batch_id', 'family_original_key'].includes(k),
        ),
      );
    async function snapshotRows() {
      const q = async (sql: string) =>
        (await db.query(sql, [ids])).rows.map((r) => strip(r.r as Loose));
      return {
        products: await q(
          'SELECT to_jsonb(x) AS r FROM products x WHERE id=ANY($1::text[]) ORDER BY id',
        ),
        assets: await q(
          'SELECT to_jsonb(x) AS r FROM assets_3d x WHERE product_id=ANY($1::text[]) ORDER BY id',
        ),
        images: await q(
          'SELECT to_jsonb(x) AS r FROM product_images x WHERE product_id=ANY($1::text[]) ORDER BY id',
        ),
        models: await q(
          'SELECT to_jsonb(m) AS r FROM catalog_source_models m JOIN catalog_source_products p ON p.id=m.source_product_id WHERE p.product_id=ANY($1::text[]) ORDER BY m.id',
        ),
        sourceImages: await q(
          'SELECT to_jsonb(i) AS r FROM catalog_source_images i JOIN product_images pi ON pi.id=i.product_image_id WHERE pi.product_id=ANY($1::text[]) ORDER BY i.id',
        ),
      };
    }
    beforeAll(async () => {
      real = await realScenario();
      scratch = mkdtempSync(join(tmpdir(), 'cv2-05b3-db-'));
      real.writeScratch(scratch);
      local = await startFakeS3();
      r2 = await startFakeS3();
    });
    afterAll(async () => {
      await local?.close();
      await r2?.close();
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    });
    const resetFakes = () => {
      for (const f of [local, r2]) {
        f.objects.clear();
        f.log.length = 0;
        f.options.publicStatus = 0;
      }
    };

    it('verify, stage, plan, upload, apply, report and rollback --purge-objects through the CLI (bundle path)', async () => {
      await purge();
      resetFakes();
      const before = await fingerprints();
      const a = ['--scratch', scratch, '--profile', 'e2e'];
      // verify/stage never open a connection and write only under out/.
      const verify = await cli(['verify', '--scratch', scratch], local);
      expect(verify.code).toBe(0);
      expect(last(verify)).toMatchObject({ ok: true, selected: 3, bundle: { files: 11 } });
      expect((await cli(['stage', '--scratch', scratch], local)).code).toBe(0);
      expect(await fingerprints()).toEqual(before);
      // plan: counts and digests only.
      const plan = await cli(['plan', ...a], local);
      expect(plan.code).toBe(0);
      const p = last(plan);
      expect(p.counts).toEqual({ CREATE: 3, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
      expect(p.objects).toBe(12);
      expect(JSON.stringify(p)).not.toMatch(/https?:|localhost|127\.0\.0\.1/);
      // upload: acknowledgement and the exact upload-plan digest are required; nothing written otherwise.
      await expect(cli(['upload', ...a], local)).rejects.toThrow('mutation_ack_required');
      await expect(
        cli(['upload', ...a, '--yes', '--upload-plan-sha256', 'a'.repeat(64)], local),
      ).rejects.toThrow('upload_plan_mismatch');
      expect(local.objects.size).toBe(0);
      const up = await cli(
        ['upload', ...a, '--yes', '--upload-plan-sha256', p.uploadPlanSha256],
        local,
      );
      expect(up.code).toBe(0);
      expect(local.objects.size).toBe(12);
      expect(new Set(local.log.map((l) => l.method))).toEqual(new Set(['HEAD', 'PUT']));
      // apply: wrong digest, then an anonymous public fetch that fails (no bucket policy): zero writes.
      const common = ['apply', ...a, '--yes'];
      await expect(cli([...common, '--plan-sha256', 'b'.repeat(64)], local)).rejects.toThrow(
        'plan_stale',
      );
      local.options.publicStatus = 403;
      await expect(cli([...common, '--plan-sha256', p.planSha256], local)).rejects.toThrow(
        'public_object_preflight_failed',
      );
      local.options.publicStatus = 0;
      expect(await fingerprints()).toEqual(before);
      // the commit id is required for the batch row.
      await expect(
        run(
          [...common, '--plan-sha256', p.planSha256],
          { ...env(local), GIT_SHA: undefined },
          deps(),
        ),
      ).rejects.toThrow('tool_commit_required');
      const applied = await cli([...common, '--plan-sha256', p.planSha256], local);
      expect(applied.code).toBe(0);
      const batchId = last(applied).batchId as string;
      batchIds.push(batchId);
      const batch = (await db.query('SELECT * FROM catalog_import_batches WHERE id=$1', [batchId]))
        .rows[0];
      expect(batch.tool_commit).toBe('05b3abc');
      expect(batch.upload_plan_sha256).toBe(p.uploadPlanSha256);
      // All 3 rows exist with the staged height map and the derived mobile recorded by its facts.
      const sam = (
        await db.query(
          "SELECT m.derivation, a.mobile_glb_url FROM catalog_source_models m JOIN assets_3d a ON a.id=m.asset_id WHERE m.model_key LIKE 'renoda-sam3d:%'",
        )
      ).rows[0];
      expect(Object.keys(sam.derivation.mobile).sort()).toEqual(['bytes', 'sha256']);
      expect(
        (
          await db.query('SELECT height_map FROM assets_3d WHERE id=ANY($1::text[])', [assetIds])
        ).rows.every((r) => r.height_map.n === 16 && r.height_map.min.length === 256),
      ).toBe(true);
      // second apply is all-NOOP with no new batch row.
      const again = await cli(
        [...common, '--plan-sha256', (await cli(['plan', ...a], local)).lines.at(-1)!.planSha256],
        local,
      );
      expect(again.code).toBe(0);
      expect(last(again).batchId).toBeNull();
      // report: everything matches, including a public sample re-hash.
      const report = await cli(['report', ...a, '--sample', '3'], local);
      expect(report.code).toBe(0);
      expect(last(report)).toMatchObject({
        ok: true,
        planned: 3,
        urlsOk: 3,
        vendorsBound: 2,
        objects: { checked: 12, equal: 12 },
        publicSample: { ok: 3, failed: 0 },
      });
      // a missing object makes the report fail, with a stable problem code.
      const victim = [...local.objects.keys()][0]!;
      const kept = local.objects.get(victim)!;
      local.objects.delete(victim);
      const broken = await cli(['report', ...a], local);
      expect(broken.code).toBe(2);
      expect(last(broken).problems).toContain('objects_not_equal');
      local.objects.set(victim, kept);
      // rollback --purge-objects: only the keys of the batch's upload plan, only of products that are gone.
      local.log.length = 0;
      const rolled = await cli(
        [
          'rollback',
          ...a,
          '--batch',
          batchId,
          '--plan-sha256',
          p.planSha256,
          '--yes',
          '--purge-objects',
        ],
        local,
      );
      expect(rolled.code).toBe(0);
      expect(last(rolled).purged).toEqual({ deleted: 12, kept: 0, gone: 0, foreign: 0 });
      expect(local.objects.size).toBe(0);
      const deletes = local.log.filter((l) => l.method === 'DELETE');
      expect(deletes).toHaveLength(12);
      expect(local.log.filter((l) => l.method === 'GET' || l.method === 'PUT')).toHaveLength(0);
      expect(
        deletes.every((d) => /^\/keyif-catalog\/products\/[^/]+\/(assets|images)\//.test(d.path)),
      ).toBe(true);
      expect(
        (await db.query('SELECT status FROM catalog_import_batches WHERE id=$1', [batchId])).rows[0]
          .status,
      ).toBe('ROLLED_BACK');
    });

    it('purge keeps the objects of a retained product, refuses live/foreign plans, and is restartable', async () => {
      await purge();
      resetFakes();
      const a = ['--scratch', scratch, '--profile', 'e2e'];
      await cli(['stage', '--scratch', scratch], local).catch(() => undefined); // out/ may exist already
      const p = last(await cli(['plan', ...a], local));
      await cli(['upload', ...a, '--yes', '--upload-plan-sha256', p.uploadPlanSha256], local);
      const applied = await cli(['apply', ...a, '--yes', '--plan-sha256', p.planSha256], local);
      const batchId = last(applied).batchId as string;
      batchIds.push(batchId);
      await fillInsert('favorites', {
        user_id: await foreignUser(`purge-${randomUUID()}@renoda.invalid`),
        product_id: ids[0],
      });
      const rolled = await cli(
        [
          'rollback',
          ...a,
          '--batch',
          batchId,
          '--plan-sha256',
          p.planSha256,
          '--yes',
          '--purge-objects',
        ],
        local,
      );
      expect(rolled.code).toBe(3); // partial: one product retained
      expect(last(rolled).purged).toEqual({ deleted: 8, kept: 4, gone: 0, foreign: 0 });
      expect([...local.objects.keys()].every((k) => k.startsWith(`products/${ids[0]}/`))).toBe(
        true,
      );
      // Restartable: a rerun deletes nothing more and keeps the same four.
      const rerun = await cli(
        [
          'rollback',
          ...a,
          '--batch',
          batchId,
          '--plan-sha256',
          p.planSha256,
          '--yes',
          '--purge-objects',
        ],
        local,
      );
      expect(last(rerun).purged).toEqual({ deleted: 0, kept: 4, gone: 8, foreign: 0 });
      // The plan must hash to the batch's upload_plan_sha256.
      const store = connectStore(target, env(local));
      const planned = planSeedImport({ ...(await build()).plan }).uploadPlan;
      await expect(purgeObjects(db, store, target, batchId, planned.slice(1))).rejects.toThrow(
        'upload_plan_mismatch',
      );
      // Local profiles only: a live-shaped target is refused before any request.
      await expect(
        purgeObjects(db, store, { ...target, profile: 'live' }, batchId, planned),
      ).rejects.toThrow('purge_local_only');
      await expect(
        purgeObjects(db, store, { ...target, bucket: 'other' }, batchId, planned),
      ).rejects.toThrow('purge_local_only');
    });

    it('M2: a foreign object at a plan key is never deleted; every purge precondition is checked before the rollback commits', async () => {
      await purge();
      resetFakes();
      const a = ['--scratch', scratch, '--profile', 'e2e'];
      const p = last(await cli(['plan', ...a], local));
      await cli(['upload', ...a, '--yes', '--upload-plan-sha256', p.uploadPlanSha256], local);
      const applied = await cli(['apply', ...a, '--yes', '--plan-sha256', p.planSha256], local);
      const batchId = last(applied).batchId as string;
      batchIds.push(batchId);
      const status = async () =>
        (await db.query('SELECT status FROM catalog_import_batches WHERE id=$1', [batchId])).rows[0]
          .status;
      const rollbackArgs = [
        'rollback',
        ...a,
        '--batch',
        batchId,
        '--plan-sha256',
        p.planSha256,
        '--yes',
        '--purge-objects',
      ];
      // A wrong store (bucket name) stops BEFORE the rollback commits: the batch stays APPLIED, products stay.
      await expect(
        run(rollbackArgs, { ...env(local), S3_BUCKET: 'other-bucket' }, deps()),
      ).rejects.toThrow('unexpected_target');
      const wrongEndpoint = { ...env(local), S3_ENDPOINT: 'http://10.1.2.3:9000' };
      await expect(run(rollbackArgs, wrongEndpoint, deps())).rejects.toThrow('unexpected_store');
      expect(await status()).toBe('APPLIED');
      expect(
        (await db.query('SELECT count(*)::int n FROM products WHERE id=ANY($1::text[])', [ids]))
          .rows[0].n,
      ).toBe(3);
      // The precondition function itself: a live-shaped target, another store, a plan of another hash, a bad key shape.
      const store = connectStore(target, env(local));
      const realPlan = (
        await db.query('SELECT upload_plan_sha256 FROM catalog_import_batches WHERE id=$1', [
          batchId,
        ])
      ).rows[0].upload_plan_sha256;
      expect(realPlan).toBe(p.uploadPlanSha256);
      await expect(
        assertPurgePreconditions(db, store, { ...target, profile: 'live' }, batchId, []),
      ).rejects.toThrow('purge_local_only');
      await expect(
        assertPurgePreconditions(db, store, { ...target, bucket: 'x' }, batchId, []),
      ).rejects.toThrow('purge_local_only');
      await expect(assertPurgePreconditions(db, store, target, batchId, [])).rejects.toThrow(
        'upload_plan_mismatch',
      );
      expect(await status()).toBe('APPLIED');
      // Another writer replaced one planned object after the upload: the purge leaves it and reports it (exit 3).
      const victim = [...local.objects.keys()].find(
        (k) => k.endsWith('.glb') && !k.endsWith('.mobile.glb'),
      )!;
      local.objects.set(victim, {
        body: Buffer.from('somebody else wrote this'),
        contentType: 'x',
        cacheControl: '',
        sha256: 'f'.repeat(64),
      });
      local.log.length = 0;
      const rolled = await cli(rollbackArgs, local);
      expect(rolled.code).toBe(3);
      expect(last(rolled).purged).toEqual({ deleted: 11, kept: 0, gone: 0, foreign: 1 });
      expect(local.objects.get(victim)!.body.toString()).toBe('somebody else wrote this');
      expect([...local.objects.keys()]).toEqual([victim]);
      expect(local.log.filter((l) => l.method === 'DELETE')).toHaveLength(11);
    });

    it('M1: once the metadata is pinned, a tampered stage (derived file, height map) is refused before plan/upload/apply', async () => {
      await purge();
      resetFakes();
      const a = ['--scratch', scratch, '--profile', 'e2e'];
      const verifiedReal = verifySeedInputs(real.s.bytes, real.s.pins, real.s.data);
      const stagePath = join(scratch, 'out', 'stage.json');
      const original = readFileSync(stagePath, 'utf8');
      const stageJson = JSON.parse(original);
      const pure = deriveSeedMetadata(verifiedReal, stageJson.imageFormats);
      const text = serializeSeedMetadata(buildSeedMetadataFile(pure, stageJson));
      const mapsText = serializeHeightMaps(buildSeedHeightMaps(pure, stageJson));
      const pins: SeedImportPins = {
        ...real.s.pins,
        seedMetadataSha256: sha256(text),
        seedHeightMapsSha256: sha256(mapsText),
      };
      const pinned = {
        pins,
        data: real.s.data,
        committedMetadata: text,
        committedHeightMaps: mapsText,
      };
      // The genuine stage passes the binding.
      expect((await cli(['plan', ...a], local, pinned)).code).toBe(0);
      // A hand-edited height map in stage.json (still self-consistent) is not the pinned one.
      const edited = JSON.parse(original);
      const key = Object.keys(edited.records)[0]!;
      edited.records[key].heightMap.max[0] = 0.123;
      writeFileSync(stagePath, JSON.stringify(edited, null, 2) + '\n');
      try {
        for (const mode of [
          ['plan', ...a],
          ['upload', ...a, '--yes', '--upload-plan-sha256', 'a'.repeat(64)],
          ['apply', ...a, '--yes', '--plan-sha256', 'a'.repeat(64)],
        ])
          await expect(run(mode, env(local), pinned)).rejects.toThrow('stage_metadata_mismatch');
        // A stage whose derived file changed (re-hashed, self-consistent) is refused as well.
        const forged = JSON.parse(original);
        const derivedKey = Object.keys(forged.derived)[0]!;
        forged.derived[derivedKey].sha256 = 'e'.repeat(64);
        forged.records[derivedKey].mobile.sha256 = 'e'.repeat(64);
        writeFileSync(stagePath, JSON.stringify(forged, null, 2) + '\n');
        // loadStage notices the missing derived file first; either way nothing is planned or written.
        await expect(run(['plan', ...a], env(local), pinned)).rejects.toThrow(
          'stage_derived_mismatch',
        );
      } finally {
        writeFileSync(stagePath, original);
      }
      expect(local.objects.size).toBe(0);
    });

    it('CLI input hygiene: sidecar required, --sample and --limit validated, --yes needs the digest, cleanup mode is guarded', async () => {
      await purge();
      resetFakes();
      // missing sidecar is an error, not a pass
      const { renameSync } = await import('node:fs');
      const sidecar = join(scratch, 'bundle', 'seed-export.tar.sha256');
      renameSync(sidecar, `${sidecar}.moved`);
      try {
        await expect(cli(['verify', '--scratch', scratch], local)).rejects.toThrow(
          'bundle_sidecar_missing',
        );
      } finally {
        renameSync(`${sidecar}.moved`, sidecar);
      }
      const a = ['--scratch', scratch, '--profile', 'e2e'];
      for (const bad of ['abc', '-1', '1.5', ''])
        await expect(cli(['report', ...a, '--sample', bad || ' '], local)).rejects.toThrow(
          'invalid_arguments',
        );
      const metadata = synthMetadata();
      const seedDeps = {
        metadata,
        mirrorSource: createHttpSource({
          origin: `${r2.url}/keyif-catalog`,
          loopbackForTests: true,
        }),
      };
      await expect(
        cli(
          ['local-seed', '--profile', 'e2e', '--yes', '--tool-commit', '05b3abc'],
          local,
          seedDeps,
        ),
      ).rejects.toThrow('mutation_ack_required');
      await expect(
        cli(['local-seed', '--profile', 'e2e', '--limit', '0'], local, seedDeps),
      ).rejects.toThrow('invalid_arguments');
      // plan-only local-seed runs in a read-only session: a write attempt through the same code path cannot succeed.
      const before = await fingerprints();
      expect((await cli(['local-seed', '--profile', 'e2e'], local, seedDeps)).code).toBe(0);
      expect(await fingerprints()).toEqual(before);
      // cleanup-demo-objects: ids file authoritative, local profiles only, dry run by default.
      const idsFile = join(scratch, 'demo-ids.txt');
      const demoIds = Array.from(
        { length: 2 },
        (_, i) => `0000000${i + 1}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
      );
      writeFileSync(idsFile, demoIds.join('\n') + '\n');
      for (const id of demoIds) {
        local.objects.set(`products/${id}/assets/primary.glb`, {
          body: Buffer.from('g'),
          contentType: 'x',
          cacheControl: '',
          sha256: undefined,
        });
        for (const k of [1, 2])
          local.objects.set(`products/${id}/images/${k}.jpg`, {
            body: Buffer.from('i'),
            contentType: 'x',
            cacheControl: '',
            sha256: undefined,
          });
      }
      local.objects.set('products/legacy-slug/model.glb', {
        body: Buffer.from('l'),
        contentType: 'x',
        cacheControl: '',
        sha256: undefined,
      });
      await expect(
        cli(['cleanup-demo-objects', '--profile', 'live', '--ids-file', idsFile], local),
      ).rejects.toThrow('unexpected_target');
      // (the helper's own window is 900..1200 objects, so this tiny set is refused in the CLI: nothing deleted)
      await expect(
        cli(
          ['cleanup-demo-objects', '--profile', 'e2e', '--ids-file', idsFile, '--expect-ids', '2'],
          local,
        ),
      ).rejects.toThrow('cleanup_count_unexpected');
      expect(local.objects.size).toBe(7);
      expect(local.log.some((l) => l.method === 'DELETE')).toBe(false);
    });

    it('height_map_invalid and stage_required stop an apply before any write (m6)', async () => {
      await purge();
      const before = await fingerprints();
      const input = await build();
      const bad = {
        ...input,
        staged: {
          ...staged,
          [verified.selected[0]!.modelKey]: {
            ...staged[verified.selected[0]!.modelKey]!,
            heightMap: { width: 1 },
          },
        },
      };
      await expect(runApply(bad)).rejects.toThrow('height_map_invalid');
      await expect(runApply({ ...input, staged: {} })).rejects.toThrow('stage_required');
      await expect(runApply({ ...input, staged: undefined })).rejects.toThrow('stage_required');
      expect(await fingerprints()).toEqual(before);
    });

    it('m3: one pass finds every product id in design scenes (uuid and non-uuid ids)', async () => {
      await purge();
      await db.query(
        "INSERT INTO rooms(id,name,source,floor_polygon,ceiling_height,document,updated_at) VALUES($1,'CV2 importer fixture','CONFIGURATOR_RECT','[[0,0],[4,0],[4,4],[0,4]]',3,'{}',(now() AT TIME ZONE 'UTC'))",
        [roomId],
      );
      await db.query(
        "INSERT INTO designs(id,user_id,room_id,name,scene,updated_at) VALUES($1,$2,$3,'CV2 importer fixture',$4,(now() AT TIME ZONE 'UTC'))",
        [
          designId,
          await foreignUser(`scene-${randomUUID()}@renoda.invalid`),
          roomId,
          JSON.stringify({
            items: [{ productId: ids[0] }, { productId: ids[2], note: 'legacy-id-xyz' }],
          }),
        ],
      );
      const found = await scenesReferencing(db, [...ids, 'legacy-id-xyz', 'absent-id']);
      expect([...found].sort()).toEqual([ids[0], ids[2], 'legacy-id-xyz'].sort());
      expect((await scenesReferencing(db, [])).size).toBe(0);
    });

    it('local-seed from the committed metadata equals the bundle path row for row (same record_sha256)', async () => {
      // Bundle path first: upload to the "R2" fake, apply against the "local" fake, snapshot the rows.
      await purge();
      resetFakes();
      const a = ['--scratch', scratch, '--profile', 'e2e'];
      const p = last(await cli(['plan', ...a], r2));
      await cli(['upload', ...a, '--yes', '--upload-plan-sha256', p.uploadPlanSha256], r2);
      const r2Objects = new Map(r2.objects);
      for (const [k, v] of r2Objects) local.objects.set(k, v); // the bundle path writes the local bucket via upload
      const first = await cli(['apply', ...a, '--yes', '--plan-sha256', p.planSha256], local);
      batchIds.push(last(first).batchId);
      const bundleRows = await snapshotRows();
      const bundleFamilyKeys = (
        await db.query(
          'SELECT family_original_key FROM catalog_source_products WHERE product_id=ANY($1::text[])',
          [ids],
        )
      ).rows
        .map((r) => r.family_original_key)
        .filter(Boolean);
      expect(bundleFamilyKeys).toHaveLength(1); // ABO only
      const metadata = synthMetadata();
      // Remove the bundle-path rows and objects, then local-seed through the CLI.
      const { batchId } = { batchId: batchIds[batchIds.length - 1]! };
      await rollback(db, mutation(batchId, p.planSha256));
      local.objects.clear();
      local.log.length = 0;
      const seedDeps = {
        metadata,
        mirrorSource: createHttpSource({
          origin: `${r2.url}/keyif-catalog`,
          loopbackForTests: true,
        }),
      };
      const sa = ['--profile', 'e2e'];
      // Without --yes it is a read-only plan: nothing mirrored, nothing written.
      const dry = await cli(['local-seed', ...sa], local, seedDeps);
      expect(dry.code).toBe(0);
      expect(last(dry).counts).toEqual({ CREATE: 3, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
      expect(local.objects.size).toBe(0);
      const sp = last(dry).planSha256 as string;
      await expect(
        cli(
          [
            'local-seed',
            ...sa,
            '--yes',
            '--plan-sha256',
            'c'.repeat(64),
            '--tool-commit',
            '05b3abc',
          ],
          local,
          seedDeps,
        ),
      ).rejects.toThrow('plan_stale');
      expect(local.objects.size).toBe(0);
      const seeded = await cli(
        ['local-seed', ...sa, '--yes', '--plan-sha256', sp, '--tool-commit', '05b3abc'],
        local,
        seedDeps,
      );
      expect(seeded.code).toBe(0);
      batchIds.push(last(seeded).batchId);
      expect(last(seeded).mirror).toEqual({ objects: 12, downloaded: 12, skipped: 0 });
      expect(local.objects.size).toBe(12);
      // Row for row equal (timestamps, batch and the ABO original key aside): same record_sha256, URLs, maps.
      expect(await snapshotRows()).toEqual(bundleRows);
      const seedFamilyKeys = (
        await db.query(
          'SELECT family_original_key FROM catalog_source_products WHERE product_id=ANY($1::text[])',
          [ids],
        )
      ).rows
        .map((r) => r.family_original_key)
        .filter(Boolean);
      expect(seedFamilyKeys).toEqual([]); // never committed (R2-4): NULL for local-seed rows
      // Rerun is all-NOOP, no mirror traffic needed, no new batch.
      const rerunPlan = last(await cli(['local-seed', ...sa], local, seedDeps));
      expect(rerunPlan.counts).toEqual({ CREATE: 0, NOOP: 3, CONFLICT: 0, BLOCK: 0 });
      // The embedded (real) metadata is committed since 21c4318 and loads; this e2e environment is then refused for the
      // local-catalog profile (it names keyif_catalog) before any connection is opened, so no database is touched.
      await expect(run(['local-seed', '--profile', 'local-catalog'], env(local))).rejects.toThrow(
        'unexpected_target',
      );
      // --limit seeds a subset of records only.
      await rollback(db, mutation(last(seeded).batchId, sp));
      local.objects.clear();
      const lp = last(await cli(['local-seed', ...sa, '--limit', '1'], local, seedDeps))
        .planSha256 as string;
      const limited = await cli(
        [
          'local-seed',
          ...sa,
          '--limit',
          '1',
          '--yes',
          '--plan-sha256',
          lp,
          '--tool-commit',
          '05b3abc',
        ],
        local,
        seedDeps,
      );
      batchIds.push(last(limited).batchId);
      expect(last(limited).mirror.objects).toBe(4);
      expect(
        (await db.query('SELECT count(*)::int AS n FROM products WHERE id=ANY($1::text[])', [ids]))
          .rows[0].n,
      ).toBe(1);
    });

    it('local-seed --assets remote and mirror failures: wrong profile, wrong digest, tampered source write nothing', async () => {
      await purge();
      resetFakes();
      const metadata = synthMetadata();
      const before = await fingerprints();
      // Empty "R2": every GET is a 404, so the mirror stops on the first object and nothing is written.
      const deps2 = {
        metadata,
        mirrorSource: createHttpSource({
          origin: `${r2.url}/keyif-catalog`,
          loopbackForTests: true,
        }),
      };
      const plan = last(await cli(['local-seed', '--profile', 'e2e'], local, deps2));
      await expect(
        cli(
          [
            'local-seed',
            '--profile',
            'e2e',
            '--yes',
            '--plan-sha256',
            plan.planSha256,
            '--tool-commit',
            '05b3abc',
          ],
          local,
          deps2,
        ),
      ).rejects.toThrow(/^mirror_http_status:404$/);
      expect(await fingerprints()).toEqual(before);
      // `--assets remote` is local-catalog only with the R2 public URL; e2e refuses before connecting.
      await expect(
        cli(['local-seed', '--profile', 'e2e', '--assets', 'remote'], local, deps2),
      ).rejects.toThrow('unexpected_target');
    });
  });

  it.skipIf(process.env.CV2_05B_RUSTFS_PROBE !== '1')(
    'RustFS probe (F20, R2-6): If-None-Match behaviour and the upload writer on a fresh scratch bucket, then the bucket is deleted',
    async () => {
      const client = new S3Client({
        endpoint: process.env.CV2_05B_RUSTFS_ENDPOINT,
        region: process.env.CV2_05B_RUSTFS_REGION || 'us-east-1',
        forcePathStyle: true,
        credentials: {
          accessKeyId: process.env.CV2_05B_RUSTFS_KEY!,
          secretAccessKey: process.env.CV2_05B_RUSTFS_SECRET!,
        },
      });
      expect(new URL(process.env.CV2_05B_RUSTFS_ENDPOINT!).hostname).toMatch(
        /^(localhost|127\.0\.0\.1)$/,
      );
      const bucket = `cv2-05b3-${randomUUID().slice(0, 18)}`;
      expect(bucket).not.toBe('keyif-catalog');
      const store = { client, bucket };
      const evidence: Record<string, unknown> = { bucket, endpointHost: 'localhost' };
      await client.send(new CreateBucketCommand({ Bucket: bucket }));
      try {
        const probe = await probeConditionalPut(store, randomUUID());
        evidence.probe = probe;
        expect(probe.firstStatus).toBe(200);
        const body = (n: string) => {
          const b = Buffer.from(`rustfs probe object ${n}`);
          return {
            b,
            o: {
              key: `products/probe/${n}.glb`,
              sha256: sha256(b),
              bytes: b.length,
              contentType: 'model/gltf-binary',
            },
          };
        };
        const items = ['a', 'b', 'c'].map(body);
        const mode = probe.enforced ? 'if-none-match' : 'head-then-put';
        evidence.modeUsed = mode;
        const plan = items.map((i) => i.o);
        const bytes = new Map(items.map((i) => [i.o.key, i.b]));
        const first = await uploadObjects(store, plan, async (o) => bytes.get(o.key)!, {
          yes: true,
          mode,
        });
        expect(first.uploaded).toBe(3);
        const second = await uploadObjects(store, plan, async (o) => bytes.get(o.key)!, {
          yes: true,
          mode,
        });
        expect(second).toMatchObject({ uploaded: 0, equal: 3 });
        evidence.upload = { first, second };
        // A foreign object under a planned key is refused, whichever mode is in use.
        const foreign = body('d');
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: 'products/probe/c.glb' }));
        await expect(
          uploadObjects(
            store,
            [{ ...foreign.o, key: 'products/probe/a.glb' }],
            async () => foreign.b,
            { yes: true, mode },
          ),
        ).rejects.toThrow('object_exists_different');
      } finally {
        const listed = await client.send(new ListObjectsV2Command({ Bucket: bucket }));
        for (const o of listed.Contents ?? [])
          await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: o.Key! }));
        await client.send(new DeleteBucketCommand({ Bucket: bucket }));
        evidence.bucketDeleted = true;
        writeFileSync(
          `${process.env.CV2_05B_RUN_DIR}/rustfs-probe.json`,
          JSON.stringify(evidence, null, 2) + '\n',
          { flag: 'wx', mode: 0o600 },
        );
      }
    },
    120_000,
  );

  it('keeps the legacy seed independent of importer rows (static review)', () => {
    // Static pin of the property; the real re-run is the gated test below.
    const root = `${__dirname}/../../api/prisma`;
    const seed =
      readFileSync(`${root}/seed.ts`, 'utf8') + readFileSync(`${root}/seed/catalog.ts`, 'utf8');
    expect(seed).not.toMatch(/catalog_?(import|source)|catalogImport|catalogSource/i);
    expect(seed).not.toMatch(/product\.(deleteMany|updateMany)\(/);
    expect(seed).not.toMatch(/\$executeRaw[^;]*(DELETE|TRUNCATE)[^;]*products/i);
  });

  it.skipIf(process.env.CV2_05B_LEGACY_SEED !== '1')(
    'owner-approved: the legacy prisma seed re-run on e2e leaves importer rows and bindings intact; e2e is then restored',
    async () => {
      await purge();
      const dir = process.env.CV2_05B_RUN_DIR!;
      const pre = await fingerprints();
      expect(pre).toEqual(initial);
      // 1. Full row backup of e2e (also written 0600 to the run dir for manual recovery).
      const tables = Object.keys(pre);
      const backup: Record<string, { h: string; r: unknown }[]> = {};
      for (const t of tables)
        backup[t] = (
          await db.query(`SELECT md5(to_jsonb(x)::text) AS h, to_jsonb(x) AS r FROM "${t}" x`)
        ).rows;
      writeFileSync(`${dir}/e2e-backup-before-legacy-seed.json`, JSON.stringify(backup), {
        flag: 'wx',
        mode: 0o600,
      });
      // 2. Importer rows exist before the seed runs.
      await freshApply();
      const importerState = async () => {
        const q = async (sql: string, args: unknown[]) =>
          (await db.query(sql, args)).rows[0].h as string;
        return {
          products: await q(
            "SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text,'')) AS h FROM products t WHERE id=ANY($1::text[])",
            [ids],
          ),
          assets: await q(
            "SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text,'')) AS h FROM assets_3d t WHERE id=ANY($1::text[])",
            [assetIds],
          ),
          images: await q(
            "SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text,'')) AS h FROM product_images t WHERE id=ANY($1::text[])",
            [imageIds],
          ),
          provenance: await q(
            "SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text,'')) AS h FROM catalog_source_products t WHERE product_id=ANY($1::text[])",
            [ids],
          ),
          models: await q(
            "SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text,'')) AS h FROM catalog_source_models t WHERE asset_id=ANY($1::text[])",
            [assetIds],
          ),
          sourceImages: await q(
            "SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text,'')) AS h FROM catalog_source_images t WHERE product_image_id=ANY($1::text[])",
            [imageIds],
          ),
          vendorBindings: await q(
            "SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text,'')) AS h FROM catalog_import_vendors t WHERE vendor_profile_id=ANY($1::text[])",
            [vendors],
          ),
          vendorProfiles: await q(
            "SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text,'')) AS h FROM vendor_profiles t WHERE id=ANY($1::text[])",
            [vendors],
          ),
          vendorUsers: await q(
            "SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text,'')) AS h FROM users t WHERE id=ANY($1::text[])",
            [users],
          ),
        };
      };
      const importerBefore = await importerState();
      const productsBefore = Number(
        (await db.query('SELECT count(*) AS n FROM products')).rows[0].n,
      );
      // 3. Local fake S3 on loopback: the seed's bucket/policy/object calls never reach any real storage.
      const requests: string[] = [];
      const fake = createServer((req, res) => {
        requests.push(
          `${req.method} ${(req.url ?? '').split('?')[0]!.split('/').length > 2 ? 'object' : 'bucket'}`,
        );
        req.resume();
        req.on('end', () => {
          const objectHead =
            req.method === 'HEAD' && (req.url ?? '').split('?')[0]!.split('/').length > 2;
          res.statusCode = objectHead ? 404 : 200;
          res.setHeader('ETag', '"cv2"');
          res.end();
        });
      });
      await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok));
      const port = (fake.address() as { port: number }).port;
      let exitCode: number | null;
      try {
        const env = {
          PATH: process.env.PATH!,
          HOME: process.env.HOME!,
          TMPDIR: process.env.TMPDIR ?? '/tmp',
          DATABASE_URL: target.databaseUrl,
          S3_ENDPOINT: `http://127.0.0.1:${port}`,
          S3_REGION: 'us-east-1',
          S3_ACCESS_KEY_ID: 'cv2-fake',
          S3_SECRET_ACCESS_KEY: 'cv2-fake',
          S3_BUCKET: 'keyif-catalog',
          S3_FORCE_PATH_STYLE: 'true',
          ASSET_PUBLIC_URL: ASSET_URL,
          NODE_ENV: 'test',
        };
        const log: Buffer[] = [];
        exitCode = await new Promise<number | null>((ok, fail) => {
          const child = spawn('pnpm', ['--filter', '@keyif/api', 'seed'], {
            cwd: `${__dirname}/../../..`,
            env,
          });
          child.stdout.on('data', (d: Buffer) => log.push(d));
          child.stderr.on('data', (d: Buffer) => log.push(d));
          child.on('error', fail);
          child.on('close', ok);
        });
        // The seed log is kept in the private run dir only (it may name URLs); never printed.
        writeFileSync(`${dir}/legacy-seed.log`, Buffer.concat(log), { flag: 'wx', mode: 0o600 });
      } finally {
        await new Promise<void>((ok) => fake.close(() => ok()));
      }
      writeFileSync(
        `${dir}/legacy-seed-evidence.json`,
        JSON.stringify({ exitCode, fakeS3Requests: requests.length }, null, 2) + '\n',
        { flag: 'wx', mode: 0o600 },
      );
      let failure: unknown;
      try {
        expect(exitCode).toBe(0);
        const productsAfter = Number(
          (await db.query('SELECT count(*) AS n FROM products')).rows[0].n,
        );
        expect(productsAfter).toBeGreaterThanOrEqual(productsBefore);
        // 4. Importer rows, bindings and provenance are byte-identical, and the plan still says NOOP x3.
        expect(await importerState()).toEqual(importerBefore);
        const replan = planSeedImport((await build()).plan);
        expect(replan.counts).toEqual({ CREATE: 0, NOOP: 3, CONFLICT: 0, BLOCK: 0 });
        expect((await runApply(await build())).batchId).toBeNull();
        expect(await importerState()).toEqual(importerBefore);
        writeFileSync(
          `${dir}/legacy-seed-importer-survival.json`,
          JSON.stringify(
            { productsBefore, productsAfter, importerBefore, importerAfter: await importerState() },
            null,
            2,
          ) + '\n',
          { flag: 'wx', mode: 0o600 },
        );
      } catch (error) {
        failure = error;
      }
      {
        // 5. Restore e2e to its pre-run content: delete every row that is not in the backup, re-insert the
        // missing/changed ones. Triggers and FKs are off for this transaction (superuser, e2e only).
        await db.query('BEGIN');
        try {
          await db.query("SET LOCAL session_replication_role = 'replica'");
          for (const t of tables) {
            if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(t)) throw new Error('Unsafe table');
            const wanted = backup[t]!.map((x) => x.h);
            await db.query(`DELETE FROM "${t}" x WHERE md5(to_jsonb(x)::text) <> ALL($1::text[])`, [
              wanted,
            ]);
            const have = new Set(
              (await db.query(`SELECT md5(to_jsonb(x)::text) AS h FROM "${t}" x`)).rows.map(
                (r) => r.h as string,
              ),
            );
            const missing = backup[t]!.filter((x) => !have.has(x.h)).map((x) => x.r);
            if (missing.length)
              await db.query(
                `INSERT INTO "${t}" SELECT * FROM jsonb_populate_recordset(null::"${t}", $1::jsonb)`,
                [JSON.stringify(missing)],
              );
          }
          await db.query('COMMIT');
        } catch (error) {
          await db.query('ROLLBACK');
          throw error;
        }
        // The importer rows were part of the diff and are gone with it; nothing of theirs is tracked any more.
        batchIds.length = 0;
        cleanups.length = 0;
        expect(await fingerprints()).toEqual(initial);
      }
      if (failure) throw failure;
    },
    600_000,
  );
});
