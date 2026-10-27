import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  deriveSeedMetadata,
  planSeedImport,
  verifySeedInputs,
  vendorId,
  uuid5,
} from '@keyif/catalog-manifest/seed-import';
import { seedScenario } from '../../../packages/catalog-manifest/src/testing/seed-synthetic';
import {
  apply,
  insert,
  metadataDigest,
  INSERT_COLUMNS,
  IMPORT_PASSWORD_HASH,
  SQL_NOW,
  type ApplyInput,
} from '../src/catalog-import/apply.js';
import { run } from '../src/catalog-import/cli.js';
import { resolveProfile } from '../src/catalog-import/profile.js';
import { connectTarget } from '../src/catalog-import/target.js';
import { snapshot, snapshotScope } from '../src/catalog-import/snapshot.js';
import { rollback, changeStatus, referencingColumns } from '../src/catalog-import/rollback.js';
import { verifyPassword } from '../../api/src/auth/password';

/**
 * CV2-05b-2 DB-check. Runs only through test/run-catalog-import.cjs (reviewed runner: keyif_catalog_e2e,
 * no network, no storage). Every row it writes carries a deterministic synthetic id or a random id tracked
 * below; `purge()` removes exactly those, and the run ends with a whole-database fingerprint comparison.
 */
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
      heightMap: { width: 1, height: 1, values: [0] },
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
const extra = { products: [] as string[], vendors: [] as string[], users: [] as string[] };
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
    await db.query('DELETE FROM catalog_source_images WHERE product_image_id=ANY($1::text[])', [
      imageIds,
    ]);
    await db.query('DELETE FROM catalog_source_models WHERE asset_id=ANY($1::text[])', [assetIds]);
    await db.query('DELETE FROM catalog_source_products WHERE product_id=ANY($1::text[])', [ids]);
    await db.query('DELETE FROM product_images WHERE id=ANY($1::text[])', [imageIds]);
    await db.query('DELETE FROM assets_3d WHERE id=ANY($1::text[])', [assetIds]);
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
  extra.products.length = extra.vendors.length = extra.users.length = 0;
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
    // The importer password hash fails verification through the API's own verifier (no throw).
    await expect(
      verifyPassword(IMPORT_PASSWORD_HASH, 'deliberately-not-the-discarded-secret'),
    ).resolves.toBe(false);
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
    expect(row.counts.rollback).toEqual({ removed: first.removed, retained: [ids[1]] });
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
    expect(last).toEqual({ removed: [ids[1]], retained: [] });
    const done = (await db.query('SELECT * FROM catalog_import_batches WHERE id=$1', [batchId]))
      .rows[0];
    expect(done.status).toBe('ROLLED_BACK');
    expect(done.rolled_back_at).not.toBeNull();
    expect(await rollback(db, m)).toEqual({ removed: [], retained: [] });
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
