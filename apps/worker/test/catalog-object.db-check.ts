import { randomUUID } from 'node:crypto';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { HeadObjectCommand } from '@aws-sdk/client-s3';
import { sha256 } from '@keyif/catalog-manifest';
import { deriveBulkMetadata } from '@keyif/catalog-manifest/bulk-import';
import {
  DEFAULT_SPOT_PRODUCT_ID,
  loadObjectSet,
  objectIds,
  objectUploadPlan,
  objectUploadPlanSha256,
  type LoadedObjectSet,
} from '@keyif/catalog-manifest/object-import';
import {
  REAL_OBJECT_CATEGORIES,
  syntheticStage,
  syntheticVerified,
} from '../../../packages/catalog-manifest/src/testing/bulk-import-synthetic';
import { createImporterVendor, insert, SQL_NOW } from '../src/catalog-import/apply.js';
import { applyBulk, planBulk } from '../src/catalog-import/bulk.js';
import { haltBulk, OBJECT_LATCH } from '../src/catalog-import/bulk-latch.js';
import type { BulkSet } from '../src/catalog-import/bulk-set.js';
import { run } from '../src/catalog-import/cli.js';
import {
  GENERATOR_PARAMS_PATH,
  GENERATOR_SCRIPT_PATH,
  OBJECT_IMPORT_SOURCE_PATH,
  OBJECT_MODEL_REQUIRED,
  OBJECT_SET_PATH,
  freezeObject,
  objectWaveOf,
} from '../src/catalog-import/object.js';
import { resolveProfile, type ImportTarget } from '../src/catalog-import/profile.js';
import { connectStore, connectTarget } from '../src/catalog-import/target.js';
import {
  FIXTURE_IMAGE_DIGEST,
  writeGenOutput,
} from '../src/catalog-import/testing/object-fixtures.js';

/**
 * CV2-16c1 DB-check (spec §6.2). Runs ONLY through test/run-catalog-object.cjs: a scratch database `keyif_cv216_scratch_<8 hex>` that runner
 * creates with `prisma migrate deploy` + bootstrap and drops afterwards; the check refuses any other name. The import goes through the real CLI
 * (`--kind object`, profile `scratch`) with a frozen FIXTURE set (the real params file, fixture GLBs/renders frozen by the real `freeze` into a
 * temporary repository copy: the committed pin is a TODO until the ai-server run), uploads its 8 objects to the local MinIO bucket
 * `keyif-catalog` (content-addressed keys; never deleted) and HEAD-checks them. Before the object phases a SEED fixture batch, a BULK_ABO batch
 * and a family (FAMILY_ATTACH) exist, so the object rollback runs with `catalog_source_families` rows present.
 */
const SCRATCH = /^keyif_cv216_scratch_[a-f0-9]{8}$/;
const MARK = 'c216c1a';
const repo = new URL('../../../', import.meta.url).pathname;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;

let db: pg.Client;
let target: ImportTarget;
let env: Record<string, string>;
let scratchDir: string;
let loaded: LoadedObjectSet;
const temps: string[] = [];
/** The apply preflight of this run: an authenticated HEAD of the local store (the local bucket policy does not publish `catalog/*`). */
let storeVerifier: (o: {
  url: string;
  key: string;
  bytes: number;
}) => Promise<{ status: number; bytes: number }>;
const evidence: Record<string, unknown> = {};

const one = async (sql: string, args: unknown[] = []) =>
  (await db.query(sql, args)).rows[0] as Loose;
const n = async (sql: string, args: unknown[] = []) => Number((await one(sql, args)).n);
const productIds = () => loaded.set.records.map((r) => objectIds(r).productId);
const spotCount = (status?: string) =>
  n(
    `SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])${status ? ' AND status=$2' : ''}`,
    status ? [productIds(), status] : [productIds()],
  );

async function cli(argv: string[]): Promise<{ code: number | string; out: Loose[] }> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    const code = await run(argv, env, {
      objectSet: loaded,
      objectVerifyPublicObject: storeVerifier,
    });
    return { code, out: log.mock.calls.map((c) => JSON.parse(String(c[0])) as Loose) };
  } catch (error) {
    return {
      code: (error as Error).message,
      out: log.mock.calls.map((c) => JSON.parse(String(c[0]))),
    };
  } finally {
    log.mockRestore();
  }
}
const last = (r: { out: Loose[] }) => r.out[r.out.length - 1]!;
const plan = async () => last(await cli(['plan', '--kind', 'object', '--profile', 'scratch']));
const write = (sha: string) => ['--plan-sha256', sha, '--ack', sha.slice(0, 12), '--yes'];
const applyCli = (planSha: string, extra: string[] = []) =>
  cli([
    'apply',
    '--kind',
    'object',
    '--profile',
    'scratch',
    ...write(planSha),
    '--tool-commit',
    MARK,
    ...extra,
  ]);
const switchCli = (mode: string, sha: string, extra: string[]) =>
  cli([mode, '--kind', 'object', '--profile', 'scratch', ...write(sha), ...extra]);

async function fingerprints(tables: string[], where: Record<string, string> = {}) {
  const out: Record<string, string> = {};
  for (const t of tables)
    out[t] = (
      await db.query(
        `SELECT md5(coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text)::text,'[]')) AS h FROM "${t}" x ${where[t] ?? ''}`,
      )
    ).rows[0].h;
  return out;
}
/** The rows the seed/bulk/attach fixtures own: they must never change through an object operation. */
const NOT_OBJECT = {
  catalog_import_batches:
    "WHERE kind<>'BULK_OBJECT' AND (ref_batch_id IS NULL OR ref_batch_id NOT IN (SELECT id FROM catalog_import_batches WHERE kind='BULK_OBJECT'))",
  catalog_source_products: "WHERE source<>'renoda-blender'",
  catalog_source_models: "WHERE model_key NOT LIKE 'renoda-blender:%'",
  catalog_source_images:
    "WHERE source_model_id NOT IN (SELECT id FROM catalog_source_models WHERE model_key LIKE 'renoda-blender:%')",
  catalog_source_families: '',
  product_families: '',
  product_family_members: '',
  assets_3d: "WHERE glb_object_key IS NULL OR glb_object_key NOT LIKE 'catalog/objects/%'",
};

beforeAll(async () => {
  expect(process.env.CV216C_DB_REVIEWED).toBe('1');
  const url = new URL(process.env.CV216C_SCRATCH_URL ?? '');
  const name = url.pathname.slice(1);
  expect(SCRATCH.test(name)).toBe(true);
  expect(['localhost', '127.0.0.1']).toContain(url.hostname);
  env = {
    DATABASE_URL: url.href,
    CATALOG_IMPORT_SCRATCH_DB: name,
    S3_ENDPOINT: process.env.CV216C_S3_ENDPOINT ?? '',
    S3_REGION: 'auto',
    S3_BUCKET: 'keyif-catalog',
    S3_ACCESS_KEY_ID: process.env.CV216C_S3_ACCESS_KEY_ID ?? '',
    S3_SECRET_ACCESS_KEY: process.env.CV216C_S3_SECRET_ACCESS_KEY ?? '',
    S3_FORCE_PATH_STYLE: 'true',
    ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog',
  };
  target = resolveProfile(env, 'scratch');
  expect(target.database).toBe(name);
  db = await connectTarget(target);
  expect((await one('SELECT current_database() AS db')).db).toBe(name);
  const store = connectStore(target, env);
  storeVerifier = async ({ key }) => {
    try {
      const head = await store.client.send(
        new HeadObjectCommand({ Bucket: store.bucket, Key: key }),
      );
      return { status: 200, bytes: head.ContentLength ?? 0 };
    } catch (error) {
      return { status: (error as Loose).$metadata?.httpStatusCode ?? 0, bytes: 0 };
    }
  };
  // The fixture set: the real params and script, fixture outputs, the real `freeze` into a temporary repository copy.
  const root = mkdtempSync(join(tmpdir(), 'cv216c-repo-'));
  const gen = mkdtempSync(join(tmpdir(), 'cv216c-gen-'));
  scratchDir = mkdtempSync(join(tmpdir(), 'cv216c-scratch-'));
  temps.push(root, gen, scratchDir);
  for (const rel of [GENERATOR_PARAMS_PATH, GENERATOR_SCRIPT_PATH, OBJECT_IMPORT_SOURCE_PATH]) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    copyFileSync(join(repo, rel), join(root, rel));
  }
  mkdirSync(dirname(join(root, OBJECT_SET_PATH)), { recursive: true });
  await writeGenOutput(gen, root);
  const frozen = await freezeObject({
    expectedImageDigest: FIXTURE_IMAGE_DIGEST,
    repoRoot: root,
    scratch: scratchDir,
    gen,
  });
  loaded = loadObjectSet(readFileSync(frozen.setPath, 'utf8'), {
    setSha256: frozen.setSha256,
    verifyReportSha256: frozen.verifyReportSha256,
  });
  evidence.set = { setSha256: loaded.setSha256, verifyReportSha256: loaded.verifyReportSha256 };
}, 120_000);
afterAll(async () => {
  await db?.end();
  // The runner's Playwright phase serves the same content-addressed objects to the browser (the local bucket does not publish catalog/*).
  const keep = process.env.CV216C_OBJECTS_OUT;
  if (keep && scratchDir) cpSync(join(scratchDir, 'objects'), keep, { recursive: true });
  for (const d of temps) rmSync(d, { recursive: true, force: true });
  console.info(`CV216C evidence ${JSON.stringify(evidence)}`);
});

describe('CV2-16c1 object importer on a scratch database', () => {
  it('verify (offline) writes the verify report; upload puts the 8 objects and a rerun is all equal', async () => {
    const v = await cli(['verify', '--kind', 'object', '--scratch', scratchDir]);
    expect(v.code, JSON.stringify(v)).toBe(0);
    expect(last(v)).toMatchObject({ ok: true, records: 2, objects: 8 });
    expect(sha256(readFileSync(join(scratchDir, 'out', 'verify.json')))).toBe(
      loaded.verifyReportSha256,
    );
    const sha = objectUploadPlanSha256(loaded.set);
    const args = [
      'upload',
      '--kind',
      'object',
      '--profile',
      'scratch',
      '--scratch',
      scratchDir,
      '--upload-plan-sha256',
      sha,
      '--ack',
      sha.slice(0, 12),
      '--yes',
    ];
    const up = await cli(args);
    expect(up.code, JSON.stringify(up)).toBe(0);
    const again = await cli(args);
    expect(last(again)).toMatchObject({ objects: 8, uploaded: 0, equal: 8 });
    const o = objectUploadPlan(loaded.set)[0]!;
    expect(await storeVerifier({ url: '', key: o.key, bytes: o.bytes })).toEqual({
      status: 200,
      bytes: o.bytes,
    });
    evidence.upload = { first: last(up), again: last(again) };
  }, 120_000);

  it('fixtures: a SEED batch (binds renoda-studyo, one object), a BULK_ABO batch and a FAMILY_ATTACH family', async () => {
    const seedBatch = randomUUID();
    await insert(db, 'catalog_import_batches', {
      id: seedBatch,
      kind: 'SEED',
      status: 'APPLIED',
      profile: 'scratch',
      tool_commit: MARK,
      plan_sha256: sha256('seed'),
      upload_plan_sha256: sha256('seed'),
      manifests_sha256: sha256('seed'),
      registry_sha256: sha256('seed'),
      report_sha256: sha256('seed'),
      selection_sha256: sha256('seed'),
      counts: JSON.stringify({}),
    });
    for (const [slug, name] of [
      ['renoda-studyo', 'Renoda Stüdyo'],
      ['renoda-acik-katalog', 'Renoda Açık Katalog'],
    ] as const)
      await createImporterVendor(db, {
        batchId: seedBatch,
        id: (await import('@keyif/catalog-manifest/seed-import')).vendorId(slug),
        slug,
        name,
        email: `${slug}@renoda.invalid`,
        description: 'fixture',
        passwordHash: 'x',
      });
    const studio = (await one("SELECT id FROM vendor_profiles WHERE slug='renoda-studyo'")).id;
    const cat = (await one("SELECT id FROM categories WHERE slug='kanepe'")).id;
    const pid = randomUUID();
    await insert(db, 'products', {
      id: pid,
      kind: 'OBJECT',
      vendor_id: studio,
      category_id: cat,
      name: 'Fixture sofa',
      slug: `fixture-sofa-${pid.slice(0, 8)}`,
      description: '',
      price: 1000,
      currency: 'TRY',
      width: 2,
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
    await insert(db, 'catalog_source_products', {
      id: randomUUID(),
      batch_id: seedBatch,
      source: 'renoda-fixture',
      product_key: `renoda-fixture:family:${'a'.repeat(32)}`,
      product_id: pid,
      family_original_key: null,
    });
    const categories = REAL_OBJECT_CATEGORIES.slice(4, 9);
    let verified = syntheticVerified(4, { tag: 'cv216c', categories });
    verified = {
      ...verified,
      hashes: {
        ...verified.hashes,
        selectionR4Bulk: sha256('sel-cv216c'),
        report: sha256('rep-cv216c'),
      },
    };
    const stage = syntheticStage(verified);
    const derived = deriveBulkMetadata(verified, stage.stage.imageFormats);
    const set: BulkSet = {
      verified,
      stage,
      records: new Map(derived.metadata.records.map((r) => [r.modelKey, r])),
      manifestPartSha256: derived.metadata.derivedFrom.manifestPartSha256,
      index: { files: {} } as never,
      scratch: null,
    };
    const { plan: bulkPlan } = await planBulk(db, set);
    const bulk = await applyBulk(db, {
      set,
      target,
      planSha256: bulkPlan.planSha256,
      yes: true,
      toolCommit: MARK,
      verifyPublicObject: async (o: { bytes: number }) => ({ status: 200, bytes: o.bytes }),
      maxChunks: 1,
    });
    expect(bulk.chunks[0]!.created).toBe(4);
    const anchor = await one(
      "SELECT sp.source,sp.product_key,sp.product_id,p.vendor_id FROM catalog_source_products sp JOIN products p ON p.id=sp.product_id JOIN catalog_import_batches b ON b.id=sp.batch_id WHERE b.kind='BULK_ABO' ORDER BY sp.product_key LIMIT 1",
    );
    const attach = randomUUID();
    await insert(db, 'catalog_import_batches', {
      id: attach,
      kind: 'FAMILY_ATTACH',
      status: 'APPLIED',
      profile: 'scratch',
      tool_commit: MARK,
      plan_sha256: sha256('attach'),
      upload_plan_sha256: sha256('attach'),
      manifests_sha256: sha256('attach'),
      registry_sha256: sha256('attach'),
      report_sha256: sha256('attach'),
      selection_sha256: sha256('attach'),
      counts: JSON.stringify({}),
    });
    const family = randomUUID();
    await insert(db, 'product_families', { id: family, vendor_id: anchor.vendor_id });
    await insert(db, 'product_family_members', {
      product_id: anchor.product_id,
      family_id: family,
      label: 'A',
      axis: 'COLOUR',
      colour_hex: null,
      is_default: true,
      sort_order: 0,
    });
    await insert(db, 'catalog_source_families' as never, {
      id: randomUUID(),
      batch_id: attach,
      source: anchor.source,
      product_key: anchor.product_key,
      family_id: family,
      anchor_product_id: anchor.product_id,
    });
    evidence.fixtures = await fingerprints(Object.keys(NOT_OBJECT), NOT_OBJECT);
  }, 120_000);

  it('faults: hidden spot → BLOCK category_hidden; latch → object_halted before any write; M5 CHECKs (unknown source, key shapes)', async () => {
    await db.query("UPDATE categories SET status='HIDDEN' WHERE slug='spot'");
    try {
      const hidden = await cli(['plan', '--kind', 'object', '--profile', 'scratch']);
      expect(hidden.code).toBe(2);
      expect(last(hidden).issues).toEqual([
        { productKey: 'renoda-blender:spot-slim-100', class: 'BLOCK', code: 'category_hidden' },
        { productKey: 'renoda-blender:spot-cyl-90', class: 'BLOCK', code: 'category_hidden' },
      ]);
    } finally {
      await db.query("UPDATE categories SET status='ACTIVE' WHERE slug='spot'");
    }
    const p = await plan();
    expect(p.counts).toEqual({ CREATE: 2, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(p.vendor).toEqual({ slug: 'renoda-studyo', state: 'bound' });
    const wave = objectWaveOf(loaded);
    await haltBulk(db, target, wave, 'test', OBJECT_LATCH);
    expect((await applyCli(p.planSha256, ['--max-chunks', '1'])).code).toBe('object_halted');
    expect(await spotCount()).toBe(0);
    expect(
      await n("SELECT count(*) AS n FROM catalog_import_batches WHERE kind='BULK_OBJECT'"),
    ).toBe(0);
    await db.query('DELETE FROM system_settings WHERE key LIKE $1', [
      'catalog_import.object_halted.%',
    ]);
    const batch = (await one('SELECT id FROM catalog_import_batches LIMIT 1')).id;
    const tryInsert = async (source: string, key: string) => {
      await db.query('BEGIN');
      try {
        await db.query(
          "INSERT INTO catalog_source_products(id,batch_id,source,product_key,product_id) VALUES('x',$1,$2,$3,'nope')",
          [batch, source, key],
        );
        return 'accepted';
      } catch (e) {
        return (e as Loose).constraint as string;
      } finally {
        await db.query('ROLLBACK');
      }
    };
    expect(await tryInsert('unknown', 'unknown:x')).toMatch(
      /^catalog_source_products_(source|key)_check$/,
    );
    expect(await tryInsert('renoda-blender', `renoda-blender:family:${'a'.repeat(32)}`)).toBe(
      'catalog_source_products_key_check',
    );
    expect(await tryInsert('renoda-paint', 'renoda-blender:x')).toBe(
      'catalog_source_products_key_check',
    );
    // A valid object key passes both CHECKs and only then fails the product FK (no such product).
    expect(await tryInsert('renoda-blender', 'renoda-blender:x')).toBe(
      'catalog_source_products_product_id_fkey',
    );
  }, 120_000);

  it('plan 2 CREATE → canary (1 record) → refused without --after-canary → --after-canary → report ok → plan 2 NOOP', async () => {
    const p = await plan();
    const canary = await applyCli(p.planSha256, ['--max-chunks', '1']);
    expect(canary.code, JSON.stringify(canary)).toBe(0);
    const canaryId = last(canary).chunks[0].batchId as string;
    evidence.canary = canaryId;
    expect(await spotCount('ACTIVE')).toBe(1);
    const r0 = loaded.set.records[0]!;
    const ids = objectIds(r0);
    expect(ids.productId).toBe(DEFAULT_SPOT_PRODUCT_ID);
    const row = await one(
      `SELECT p.kind,p.status,p.price::float AS price,p.currency,p.width,p.depth,p.height,p.anchor_type,p.fixture_type,p.stock,
              p.lead_time_days,p.moderated_version=p.content_version AS moderated,p.materials,p.colours,p.style_tags,p.slug,p.name,
              p.description,v.slug AS vendor,c.slug AS category,
              a.tier,a.source_format,a.status AS asset_status,a.is_current,a.version,a.glb_url,a.mobile_glb_url,a.height_map,a.recess_depth,
              a.triangle_count,a.file_size,sp.record_sha256,sp.source,sp.family_original_key
         FROM products p JOIN vendor_profiles v ON v.id=p.vendor_id JOIN categories c ON c.id=p.category_id
         JOIN assets_3d a ON a.product_id=p.id JOIN catalog_source_products sp ON sp.product_id=p.id WHERE p.id=$1`,
      [ids.productId],
    );
    expect(row).toMatchObject({
      kind: 'OBJECT',
      status: 'ACTIVE',
      price: r0.price,
      currency: 'TRY',
      width: 0.1,
      depth: 0.1,
      height: 0.035,
      anchor_type: 'CEILING',
      fixture_type: 'SPOT',
      stock: null,
      lead_time_days: null,
      moderated: true,
      materials: ['alüminyum'],
      colours: ['beyaz'],
      style_tags: ['modern', 'minimal'],
      slug: ids.slug,
      name: 'Sıva Üstü İnce LED Spot Ø100',
      vendor: 'renoda-studyo',
      category: 'spot',
      tier: 'TIER1_TEAM',
      source_format: 'GLB',
      asset_status: 'VALIDATED',
      is_current: true,
      version: 1,
      glb_url: `http://localhost:9000/keyif-catalog/${ids.primaryKey}`,
      mobile_glb_url: `http://localhost:9000/keyif-catalog/${ids.mobileKey}`,
      height_map: null,
      recess_depth: null,
      triangle_count: r0.primary.triangles,
      file_size: r0.primary.bytes,
      source: 'renoda-blender',
      family_original_key: null,
    });
    expect(row.description).toMatch(/Fiyat tahminidir/);
    expect(row.record_sha256).toMatch(/^[a-f0-9]{64}$/);
    const model = await one('SELECT * FROM catalog_source_models WHERE id=$1', [ids.modelId]);
    expect(OBJECT_MODEL_REQUIRED.filter((k) => model[k] == null)).toEqual([]);
    expect(model).toMatchObject({
      model_key: r0.productKey,
      upstream_item_id: null,
      private_name: null,
      photo_provenance: null,
      mount: 'ceiling',
      category_slug: 'spot',
      licence_id: 'CC0-1.0',
      licence_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
      attribution: 'Renoda — CC0-1.0',
      author: 'Renoda',
      changes: 'generated with gen_light.py',
      scale_evidence: `generator_params:${r0.generator.paramsSha256}`,
    });
    expect(model.derivation).toMatchObject({
      originRule: 'bottom-centre',
      receiptSha256: r0.generator.receiptSha256,
      measuredBounds: r0.primary.bounds,
    });
    const images = (
      await db.query(
        `SELECT i.sort_order,i.width,i.object_key,si.role,si.sha256,si.author,si.source_url,si.licence->>'id' AS licence
           FROM product_images i JOIN catalog_source_images si ON si.product_image_id=i.id WHERE i.product_id=$1 ORDER BY i.sort_order`,
        [ids.productId],
      )
    ).rows;
    expect(images).toEqual([
      {
        sort_order: 0,
        width: 1024,
        object_key: ids.imageKeys[0],
        role: 'studio_render',
        sha256: r0.images[0]!.sha256,
        author: 'Renoda',
        source_url: 'https://renoda.app/credits',
        licence: 'CC0-1.0',
      },
      {
        sort_order: 1,
        width: 1024,
        object_key: ids.imageKeys[1],
        role: 'room_render',
        sha256: r0.images[1]!.sha256,
        author: 'Renoda',
        source_url: 'https://renoda.app/credits',
        licence: 'CC0-1.0',
      },
    ]);
    const b = await one('SELECT * FROM catalog_import_batches WHERE id=$1', [canaryId]);
    expect(b).toMatchObject({
      kind: 'BULK_OBJECT',
      status: 'APPLIED',
      profile: 'scratch',
      selection_sha256: loaded.setSha256,
      report_sha256: loaded.verifyReportSha256,
      metadata_sha256: r0.generator.paramsSha256,
      upload_plan_sha256: objectUploadPlanSha256(loaded.set),
    });
    expect(b.counts).toMatchObject({ create: 1, noop: 0, conflict: 0, canary: true });
    const p2 = await plan();
    expect(p2.counts).toEqual({ CREATE: 1, NOOP: 1, CONFLICT: 0, BLOCK: 0 });
    expect((await applyCli(p2.planSha256)).code).toBe('canary_required');
    expect((await applyCli(p2.planSha256, ['--after-canary', randomUUID()])).code).toBe(
      'canary_unacknowledged',
    );
    expect((await applyCli(p.planSha256, ['--after-canary', canaryId])).code).toBe('plan_stale');
    const rest = await applyCli(p2.planSha256, ['--after-canary', canaryId]);
    expect(rest.code, JSON.stringify(rest)).toBe(0);
    expect(await spotCount('ACTIVE')).toBe(2);
    const rep = await cli(['report', '--kind', 'object', '--profile', 'scratch']);
    expect(rep.code, JSON.stringify(rep)).toBe(0);
    expect(last(rep)).toMatchObject({
      ok: true,
      objects: 8,
      objectsNotEqual: 0,
      status: { ACTIVE: 2 },
    });
    for (const r of last(rep).rows as Loose[])
      expect(r).toMatchObject({
        assets: 1,
        images: 2,
        models: 1,
        source_images: 2,
        modelNullColumns: [],
      });
    evidence.report = last(rep);
    const p3 = await plan();
    expect(p3.counts).toEqual({ CREATE: 0, NOOP: 2, CONFLICT: 0, BLOCK: 0 });
    await db.query('UPDATE products SET price=price+50 WHERE id=$1', [ids.productId]);
    expect((await plan()).counts.NOOP).toBe(2);
    await db.query('UPDATE products SET price=price-50 WHERE id=$1', [ids.productId]);
    expect(await fingerprints(Object.keys(NOT_OBJECT), NOT_OBJECT)).toEqual(evidence.fixtures);
  }, 180_000);

  it('deactivate --wave: both INACTIVE and apply refused object_halted; reactivate --wave restores them', async () => {
    const off = await switchCli('deactivate', loaded.setSha256, ['--wave']);
    expect(off.code, JSON.stringify(off)).toBe(0);
    expect(await spotCount('INACTIVE')).toBe(2);
    const p = await plan();
    expect((await applyCli(p.planSha256)).code).toBe('object_halted');
    const on = await switchCli('reactivate', loaded.setSha256, ['--wave']);
    expect(on.code, JSON.stringify(on)).toBe(0);
    expect(last(on).summary).toMatchObject({ batches: 2, cleared: true });
    expect(await spotCount('ACTIVE')).toBe(2);
  }, 120_000);

  it('rollback --wave with seed/bulk/family present: model order, no FK RESTRICT; a design-referenced spot retained (exit 3); re-apply', async () => {
    const before = await fingerprints(Object.keys(NOT_OBJECT), NOT_OBJECT);
    const keep = productIds()[1]!;
    const gone = productIds()[0]!;
    const user = randomUUID();
    await insert(db, 'users', {
      id: user,
      email: `cv216c-${user.slice(0, 8)}@example.test`,
      password_hash: 'x',
      role: 'END_USER',
      name: 'Design owner',
      email_verified: true,
      updated_at: SQL_NOW,
    });
    const room = randomUUID();
    await db.query(
      "INSERT INTO rooms(id,user_id,name,source,floor_polygon,ceiling_height,document,updated_at) VALUES($1,$2,'Oda','CONFIGURATOR_RECT','[[0,0],[4,0],[4,3],[0,3]]'::jsonb,2.7,'{}'::jsonb,now())",
      [room, user],
    );
    await db.query(
      "INSERT INTO designs(id,user_id,room_id,name,scene,updated_at) VALUES($1,$2,$3,'Spotlu oda',$4::jsonb,now())",
      [randomUUID(), user, room, JSON.stringify({ items: [{ id: 'i1', productId: keep }] })],
    );
    const back = await switchCli('rollback', loaded.setSha256, ['--wave']);
    expect(back.code, JSON.stringify(back)).toBe(3);
    const results = back.out.filter((l) => l.batch).map((l) => l.batch.result);
    expect(results.flatMap((r: Loose) => r.removed)).toEqual([gone]);
    expect(results.flatMap((r: Loose) => r.retained)).toEqual([keep]);
    expect(await n('SELECT count(*) AS n FROM products WHERE id=$1', [gone])).toBe(0);
    expect(await n('SELECT count(*) AS n FROM products WHERE id=$1', [keep])).toBe(1);
    const goneIds = objectIds(loaded.set.records[0]!);
    for (const [table, column, id] of [
      ['assets_3d', 'product_id', gone],
      ['product_images', 'product_id', gone],
      ['catalog_source_models', 'id', goneIds.modelId],
      ['catalog_source_products', 'id', goneIds.sourceProductId],
    ] as const)
      expect(await n(`SELECT count(*) AS n FROM ${table} WHERE ${column}=$1`, [id])).toBe(0);
    expect(
      await n('SELECT count(*) AS n FROM catalog_source_images WHERE source_model_id=$1', [
        goneIds.modelId,
      ]),
    ).toBe(0);
    expect(await n("SELECT count(*) AS n FROM vendor_profiles WHERE slug='renoda-studyo'")).toBe(1);
    expect(await fingerprints(Object.keys(NOT_OBJECT), NOT_OBJECT)).toEqual(before);
    evidence.rollback = results;
    // Re-apply: the latch of `rollback --wave` is cleared by reactivate; the removed spot returns as a new canary.
    const on = await switchCli('reactivate', loaded.setSha256, ['--wave']);
    expect(last(on).summary.cleared).toBe(true);
    const p = await plan();
    expect(p.counts).toEqual({ CREATE: 1, NOOP: 1, CONFLICT: 0, BLOCK: 0 });
    const again = await applyCli(p.planSha256, ['--max-chunks', '1']);
    expect(again.code, JSON.stringify(again)).toBe(0);
    expect(await spotCount('ACTIVE')).toBe(2);
    const final = await plan();
    expect(final.counts).toEqual({ CREATE: 0, NOOP: 2, CONFLICT: 0, BLOCK: 0 });
    evidence.final = final.planSha256;
  }, 180_000);
});
