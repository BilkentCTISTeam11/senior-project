import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
  objectFamilyIds,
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
  unpinnedObjectImportSource,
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
const SLIM = 'renoda-blender:spot-slim';
const CYL = 'renoda-blender:spot-cyl';
const FAMILY_IDS = [objectFamilyIds(SLIM).familyId, objectFamilyIds(CYL).familyId];
/** The rows the seed/bulk/attach fixtures own: they must never change through an object operation. */
const NOT_OBJECT = {
  catalog_import_batches:
    "WHERE kind<>'BULK_OBJECT' AND (ref_batch_id IS NULL OR ref_batch_id NOT IN (SELECT id FROM catalog_import_batches WHERE kind='BULK_OBJECT'))",
  catalog_source_products: "WHERE source<>'renoda-blender'",
  catalog_source_models: "WHERE model_key NOT LIKE 'renoda-blender:%'",
  catalog_source_images:
    "WHERE source_model_id NOT IN (SELECT id FROM catalog_source_models WHERE model_key LIKE 'renoda-blender:%')",
  catalog_source_families: "WHERE source<>'renoda-blender'",
  product_families: `WHERE id NOT IN ('${FAMILY_IDS.join("','")}')`,
  product_family_members: `WHERE family_id NOT IN ('${FAMILY_IDS.join("','")}')`,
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
  scratchDir = mkdtempSync(join(tmpdir(), 'cv216c-scratch-'));
  temps.push(scratchDir);
  const real = process.env.CV216C_REAL_SCRATCH;
  if (real) {
    // The REAL committed set (ai-server run, frozen 2026-11-03): its 36 objects are copied from the Mac scratch directory `freeze` wrote
    // (read-only use; this check never writes there).
    expect(real.startsWith('/')).toBe(true);
    loaded = loadObjectSet();
    cpSync(join(real, 'objects'), join(scratchDir, 'objects'), { recursive: true });
    mkdirSync(join(scratchDir, 'out'));
  } else {
    // The fixture set: the real params and script, fixture outputs, the real `freeze` into a temporary repository copy.
    const root = mkdtempSync(join(tmpdir(), 'cv216c-repo-'));
    const gen = mkdtempSync(join(tmpdir(), 'cv216c-gen-'));
    temps.push(root, gen);
    for (const rel of [GENERATOR_PARAMS_PATH, GENERATOR_SCRIPT_PATH, OBJECT_IMPORT_SOURCE_PATH]) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      copyFileSync(join(repo, rel), join(root, rel));
    }
    const source = join(root, OBJECT_IMPORT_SOURCE_PATH);
    writeFileSync(source, unpinnedObjectImportSource(readFileSync(source, 'utf8')));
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
  }
  evidence.real = !!real;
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
  it('verify (offline) writes the verify report; upload puts the 36 objects and a rerun is all equal', async () => {
    const v = await cli(['verify', '--kind', 'object', '--scratch', scratchDir]);
    expect(v.code, JSON.stringify(v)).toBe(0);
    expect(last(v)).toMatchObject({ ok: true, records: 9, objects: 36 });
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
    expect(last(again)).toMatchObject({ objects: 36, uploaded: 0, equal: 36 });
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

  it('faults: hidden spot → BLOCK; latch → object_halted before any write; M5 CHECKs (sources, key shapes, family source)', async () => {
    await db.query("UPDATE categories SET status='HIDDEN' WHERE slug='spot'");
    try {
      const hidden = await cli(['plan', '--kind', 'object', '--profile', 'scratch']);
      expect(hidden.code).toBe(2);
      const out = last(hidden);
      expect(out.counts).toEqual({ CREATE: 0, NOOP: 0, CONFLICT: 0, BLOCK: 9 });
      expect(new Set(out.issues.map((i: Loose) => i.code))).toEqual(new Set(['category_hidden']));
      expect(out.families.map((f: Loose) => f.code)).toEqual([
        'family_member_blocked',
        'family_member_blocked',
      ]);
    } finally {
      await db.query("UPDATE categories SET status='ACTIVE' WHERE slug='spot'");
    }
    const p = await plan();
    expect(p.counts).toEqual({ CREATE: 9, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(p.familyCounts).toEqual({ CREATE: 2, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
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
    expect(await tryInsert('renoda-blender', 'renoda-blender:x')).toBe(
      'catalog_source_products_product_id_fkey',
    );
    // The family source CHECK (folded into M5): renoda-blender passes it, another source does not.
    const tryFamily = async (source: string) => {
      await db.query('BEGIN');
      try {
        await db.query(
          "INSERT INTO catalog_source_families(id,batch_id,source,product_key,family_id,anchor_product_id) VALUES('x',$1,$2,'k','nofam','noprod')",
          [batch, source],
        );
        return 'accepted';
      } catch (e) {
        return (e as Loose).constraint as string;
      } finally {
        await db.query('ROLLBACK');
      }
    };
    expect(await tryFamily('renoda-paint')).toBe('catalog_source_families_source_check');
    expect(await tryFamily('renoda-blender')).not.toBe('catalog_source_families_source_check');
  }, 120_000);

  it('plan 9 + 2 families CREATE → canary (slim family, 5) → refused without --after-canary → cylinder family → report ok → all NOOP', async () => {
    const p = await plan();
    const canary = await applyCli(p.planSha256, ['--max-chunks', '1']);
    expect(canary.code, JSON.stringify(canary)).toBe(0);
    const c0 = last(canary).chunks[0];
    expect(c0).toMatchObject({ index: 0, canary: true, created: 5, families: [SLIM] });
    const canaryId = c0.batchId as string;
    evidence.canary = canaryId;
    expect(await spotCount('ACTIVE')).toBe(5);
    const slim100 = loaded.set.records.find((r) => r.assetId === 'spot-slim-100')!;
    const ids = objectIds(slim100);
    expect(ids.productId).toBe(DEFAULT_SPOT_PRODUCT_ID);
    const row = await one(
      `SELECT p.kind,p.status,p.price::float AS price,p.width,p.depth,p.height,p.anchor_type,p.fixture_type,p.slug,p.name,
              p.moderated_version=p.content_version AS moderated,v.slug AS vendor,c.slug AS category,
              a.status AS asset_status,a.is_current,a.glb_url,a.mobile_glb_url,a.height_map,sp.source
         FROM products p JOIN vendor_profiles v ON v.id=p.vendor_id JOIN categories c ON c.id=p.category_id
         JOIN assets_3d a ON a.product_id=p.id JOIN catalog_source_products sp ON sp.product_id=p.id WHERE p.id=$1`,
      [ids.productId],
    );
    expect(row).toMatchObject({
      kind: 'OBJECT',
      status: 'ACTIVE',
      price: 250,
      width: 0.1,
      depth: 0.1,
      height: 0.035,
      anchor_type: 'CEILING',
      fixture_type: 'SPOT',
      slug: ids.slug,
      name: 'Sıva Üstü İnce LED Spot Ø100',
      moderated: true,
      vendor: 'renoda-studyo',
      category: 'spot',
      asset_status: 'VALIDATED',
      is_current: true,
      glb_url: `http://localhost:9000/keyif-catalog/${ids.primaryKey}`,
      mobile_glb_url: `http://localhost:9000/keyif-catalog/${ids.mobileKey}`,
      height_map: null,
      source: 'renoda-blender',
    });
    expect(row.slug).toMatch(/^siva-ustu-ince-led-spot-100-/);
    const model = await one('SELECT * FROM catalog_source_models WHERE id=$1', [ids.modelId]);
    expect(OBJECT_MODEL_REQUIRED.filter((k) => model[k] == null)).toEqual([]);
    expect(model.derivation).toMatchObject({
      originRule: 'bottom-centre',
      receiptSha256: slim100.generator.receiptSha256,
      measuredBounds: slim100.primary.bounds,
    });
    expect(
      await n(
        'SELECT count(*) AS n FROM catalog_source_images si JOIN catalog_source_models m ON m.id=si.source_model_id WHERE m.product_id=$1',
        [ids.productId],
      ),
    ).toBe(2);
    // The slim family: product_families + 5 members (Ø100 default, sort by diameter) + its provenance row on the canary batch.
    const fam = objectFamilyIds(SLIM);
    const members = (
      await db.query(
        'SELECT p.name,m.label,m.axis,m.is_default,m.sort_order FROM product_family_members m JOIN products p ON p.id=m.product_id WHERE m.family_id=$1 ORDER BY m.sort_order',
        [fam.familyId],
      )
    ).rows;
    expect(members.map((m) => [m.label, m.axis, m.is_default, m.sort_order])).toEqual([
      ['Ø80 mm', 'SIZE', false, 0],
      ['Ø100 mm', 'SIZE', true, 1],
      ['Ø120 mm', 'SIZE', false, 2],
      ['Ø150 mm', 'SIZE', false, 3],
      ['Ø200 mm', 'SIZE', false, 4],
    ]);
    expect(
      await one(
        'SELECT batch_id,source,product_key,family_id,anchor_product_id FROM catalog_source_families WHERE id=$1',
        [fam.sourceFamilyId],
      ),
    ).toEqual({
      batch_id: canaryId,
      source: 'renoda-blender',
      product_key: 'renoda-blender:spot-slim-100',
      family_id: fam.familyId,
      anchor_product_id: ids.productId,
    });
    const b = await one('SELECT * FROM catalog_import_batches WHERE id=$1', [canaryId]);
    expect(b).toMatchObject({
      kind: 'BULK_OBJECT',
      selection_sha256: loaded.setSha256,
      report_sha256: loaded.verifyReportSha256,
      upload_plan_sha256: objectUploadPlanSha256(loaded.set),
    });
    expect(b.counts).toMatchObject({ create: 5, canary: true, families: [SLIM] });
    const p2 = await plan();
    expect(p2.counts).toEqual({ CREATE: 4, NOOP: 5, CONFLICT: 0, BLOCK: 0 });
    expect(p2.familyCounts).toEqual({ CREATE: 1, NOOP: 1, CONFLICT: 0, BLOCK: 0 });
    expect((await applyCli(p2.planSha256)).code).toBe('canary_required');
    expect((await applyCli(p2.planSha256, ['--after-canary', randomUUID()])).code).toBe(
      'canary_unacknowledged',
    );
    expect((await applyCli(p.planSha256, ['--after-canary', canaryId])).code).toBe('plan_stale');
    const rest = await applyCli(p2.planSha256, ['--after-canary', canaryId]);
    expect(rest.code, JSON.stringify(rest)).toBe(0);
    expect(last(rest).chunks).toMatchObject([{ index: 1, created: 4, families: [CYL] }]);
    expect(await spotCount('ACTIVE')).toBe(9);
    const rep = await cli(['report', '--kind', 'object', '--profile', 'scratch']);
    expect(rep.code, JSON.stringify(rep)).toBe(0);
    expect(last(rep)).toMatchObject({
      ok: true,
      objects: 36,
      objectsNotEqual: 0,
      status: { ACTIVE: 9 },
      familyCounts: { NOOP: 2 },
    });
    expect(last(rep).families.map((f: Loose) => f.members)).toEqual([5, 4]);
    for (const r of last(rep).rows as Loose[])
      expect(r).toMatchObject({
        assets: 1,
        images: 2,
        models: 1,
        source_images: 2,
        modelNullColumns: [],
      });
    evidence.report = { counts: last(rep).counts, families: last(rep).families };
    const p3 = await plan();
    expect(p3.counts).toEqual({ CREATE: 0, NOOP: 9, CONFLICT: 0, BLOCK: 0 });
    // NOOP stays NOOP: an owner's price edit, and an INACTIVE member (status is never drift).
    await db.query('UPDATE products SET price=price+50 WHERE id=$1', [ids.productId]);
    await db.query("UPDATE products SET status='INACTIVE' WHERE id=$1", [productIds()[0]]);
    const p4 = await plan();
    expect(p4.counts.NOOP).toBe(9);
    expect(p4.familyCounts.NOOP).toBe(2);
    await db.query('UPDATE products SET price=price-50 WHERE id=$1', [ids.productId]);
    await db.query("UPDATE products SET status='ACTIVE' WHERE id=$1", [productIds()[0]]);
    // A label edit is drift: the family is reported and nothing of it is written.
    await db.query("UPDATE product_family_members SET label='Küçük' WHERE product_id=$1", [
      productIds()[0],
    ]);
    const drift = await plan();
    expect(drift.families[0]).toMatchObject({ class: 'CONFLICT', code: 'family_drift' });
    await db.query("UPDATE product_family_members SET label='Ø80 mm' WHERE product_id=$1", [
      productIds()[0],
    ]);
    expect(await fingerprints(Object.keys(NOT_OBJECT), NOT_OBJECT)).toEqual(evidence.fixtures);
  }, 240_000);

  it('deactivate --wave: all 9 INACTIVE and apply refused object_halted; reactivate --wave restores them; one family alone by --batch', async () => {
    const off = await switchCli('deactivate', loaded.setSha256, ['--wave']);
    expect(off.code, JSON.stringify(off)).toBe(0);
    expect(await spotCount('INACTIVE')).toBe(9);
    const p = await plan();
    expect((await applyCli(p.planSha256)).code).toBe('object_halted');
    const on = await switchCli('reactivate', loaded.setSha256, ['--wave']);
    expect(on.code, JSON.stringify(on)).toBe(0);
    expect(last(on).summary).toMatchObject({ batches: 2, cleared: true });
    expect(await spotCount('ACTIVE')).toBe(9);
    const cyl = (await objectBatches()).find((b) => !b.counts.canary)!;
    const one1 = await switchCli('deactivate', cyl.plan_sha256, ['--batch', cyl.id]);
    expect(one1.code).toBe(0);
    expect(await spotCount('INACTIVE')).toBe(4);
    expect((await switchCli('reactivate', cyl.plan_sha256, ['--batch', cyl.id])).code).toBe(0);
    expect(await spotCount('ACTIVE')).toBe(9);
  }, 120_000);

  it('family rollback: unreferenced cylinder family → ROLLED_BACK; slim family with a member in a design → retained whole (exit 3); after the reference is gone → ROLLED_BACK; re-apply', async () => {
    const before = await fingerprints(Object.keys(NOT_OBJECT), NOT_OBJECT);
    const batches = await objectBatches();
    const slimBatch = batches.find((b) => b.counts.canary)!;
    const cylBatch = batches.find((b) => !b.counts.canary)!;
    const cylIds = productIds().slice(5);
    const slimIds = productIds().slice(0, 5);
    const back = await switchCli('rollback', cylBatch.plan_sha256, ['--batch', cylBatch.id]);
    expect(back.code, JSON.stringify(back)).toBe(0);
    const r1 = back.out.find((l) => l.batch)!.batch.result;
    expect(r1).toMatchObject({
      retained: [],
      familiesRemoved: [objectFamilyIds(CYL).familyId],
      familiesRetained: [],
    });
    expect([...r1.removed].sort()).toEqual([...cylIds].sort());
    expect(
      (await one('SELECT status FROM catalog_import_batches WHERE id=$1', [cylBatch.id])).status,
    ).toBe('ROLLED_BACK');
    expect(await n('SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])', [cylIds])).toBe(
      0,
    );
    expect(
      await n('SELECT count(*) AS n FROM product_families WHERE id=$1', [
        objectFamilyIds(CYL).familyId,
      ]),
    ).toBe(0);
    // A saved design that uses Ø150 of the slim family.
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
    const design = randomUUID();
    await db.query(
      "INSERT INTO designs(id,user_id,room_id,name,scene,updated_at) VALUES($1,$2,$3,'Spotlu oda',$4::jsonb,now())",
      [design, user, room, JSON.stringify({ items: [{ id: 'i1', productId: slimIds[3] }] })],
    );
    const kept = await switchCli('rollback', slimBatch.plan_sha256, ['--batch', slimBatch.id]);
    expect(kept.code, JSON.stringify(kept)).toBe(3);
    const r2 = kept.out.find((l) => l.batch)!.batch.result;
    expect(r2).toMatchObject({ removed: [], familiesRetained: [objectFamilyIds(SLIM).familyId] });
    expect([...r2.retained].sort()).toEqual([...slimIds].sort());
    expect(
      await n('SELECT count(*) AS n FROM product_family_members WHERE family_id=$1', [
        objectFamilyIds(SLIM).familyId,
      ]),
    ).toBe(5);
    expect(
      (await one('SELECT status FROM catalog_import_batches WHERE id=$1', [slimBatch.id])).status,
    ).toBe('APPLIED');
    // The reference goes; the retry removes the whole family.
    await db.query('DELETE FROM designs WHERE id=$1', [design]);
    const again = await switchCli('rollback', slimBatch.plan_sha256, ['--batch', slimBatch.id]);
    expect(again.code, JSON.stringify(again)).toBe(0);
    const r3 = again.out.find((l) => l.batch)!.batch.result;
    expect([...r3.removed].sort()).toEqual([...slimIds].sort());
    expect(r3.familiesRemoved).toEqual([objectFamilyIds(SLIM).familyId]);
    expect(
      (await one('SELECT status FROM catalog_import_batches WHERE id=$1', [slimBatch.id])).status,
    ).toBe('ROLLED_BACK');
    expect(await spotCount()).toBe(0);
    expect(
      await n("SELECT count(*) AS n FROM catalog_source_families WHERE source='renoda-blender'"),
    ).toBe(0);
    expect(await fingerprints(Object.keys(NOT_OBJECT), NOT_OBJECT)).toEqual(before);
    evidence.familyRollback = { cylinder: r1, retained: r2, retry: r3 };
    await reapplyAll();
  }, 240_000);

  it('a family batch rolled back while an earlier batch owns one member: that product survives, the family is detached', async () => {
    const before = await fingerprints(Object.keys(NOT_OBJECT), NOT_OBJECT);
    const slimBatch = (await objectBatches())
      .filter((b) => b.status === 'APPLIED')
      .find((b) => b.counts.canary)!;
    const slim100 = objectIds(loaded.set.records.find((r) => r.assetId === 'spot-slim-100')!);
    // An earlier BULK_OBJECT batch that (as far as provenance says) created spot-slim-100.
    const earlier = randomUUID();
    await insert(db, 'catalog_import_batches', {
      id: earlier,
      kind: 'BULK_OBJECT',
      status: 'APPLIED',
      profile: 'scratch',
      tool_commit: MARK,
      plan_sha256: sha256('earlier-object'),
      upload_plan_sha256: sha256('earlier-object'),
      manifests_sha256: sha256('earlier-object'),
      registry_sha256: sha256('earlier-object'),
      report_sha256: sha256('earlier-object'),
      selection_sha256: sha256('earlier-object'),
      counts: JSON.stringify({}),
    });
    // Security re-review #5: when EVERY member belongs to another, live batch, the family is retained (not this batch's to drop).
    const slimAll = loaded.set.records.slice(0, 5).map((x) => objectIds(x));
    const move = async (to: string, list: typeof slimAll) => {
      for (const x of list) {
        await db.query('UPDATE catalog_source_products SET batch_id=$1 WHERE id=$2', [
          to,
          x.sourceProductId,
        ]);
        await db.query('UPDATE catalog_source_models SET batch_id=$1 WHERE id=$2', [to, x.modelId]);
      }
    };
    await move(earlier, slimAll);
    const kept = await switchCli('rollback', slimBatch.plan_sha256, ['--batch', slimBatch.id]);
    expect(kept.code, JSON.stringify(kept)).toBe(3);
    const rk = kept.out.find((l) => l.batch)!.batch.result;
    expect(rk).toMatchObject({
      removed: [],
      retained: [],
      familiesRetained: [objectFamilyIds(SLIM).familyId],
      familiesDetached: [],
      detached: [],
    });
    expect(
      await n('SELECT count(*) AS n FROM product_family_members WHERE family_id=$1', [
        objectFamilyIds(SLIM).familyId,
      ]),
    ).toBe(5);
    expect(await spotCount('ACTIVE')).toBe(9);
    expect(
      (await one('SELECT status FROM catalog_import_batches WHERE id=$1', [slimBatch.id])).status,
    ).toBe('APPLIED');
    // Back to: only spot-slim-100 belongs to the earlier batch.
    await move(
      slimBatch.id,
      slimAll.filter((x) => x.productId !== slim100.productId),
    );
    const back = await switchCli('rollback', slimBatch.plan_sha256, ['--batch', slimBatch.id]);
    expect(back.code, JSON.stringify(back)).toBe(0);
    const r = back.out.find((l) => l.batch)!.batch.result;
    expect(r.removed).toHaveLength(4);
    expect(r.removed).not.toContain(slim100.productId);
    expect(r.familiesDetached).toEqual([objectFamilyIds(SLIM).familyId]);
    // Re-review #1: the detached foreign member is recorded and is no ACTIVE standalone card.
    expect(r).toMatchObject({
      detached: [slim100.productId],
      detachedDeactivated: [slim100.productId],
    });
    expect((await one('SELECT status FROM products WHERE id=$1', [slim100.productId])).status).toBe(
      'INACTIVE',
    );
    const after = await one('SELECT status,counts FROM catalog_import_batches WHERE id=$1', [
      slimBatch.id,
    ]);
    expect(after.status).toBe('ROLLED_BACK');
    expect(after.counts.rollback).toMatchObject({ detached: [slim100.productId] });
    expect(await n('SELECT count(*) AS n FROM products WHERE id=$1', [slim100.productId])).toBe(1);
    expect(
      await n('SELECT count(*) AS n FROM assets_3d WHERE product_id=$1', [slim100.productId]),
    ).toBe(1);
    expect(
      await n('SELECT count(*) AS n FROM product_family_members WHERE product_id=$1', [
        slim100.productId,
      ]),
    ).toBe(0);
    expect(
      await n('SELECT count(*) AS n FROM product_families WHERE id=$1', [
        objectFamilyIds(SLIM).familyId,
      ]),
    ).toBe(0);
    // Plan: slim-100 is NOOP (its provenance stays), so its family cannot be re-created piecemeal.
    const p = await plan();
    expect(p.families[0]).toMatchObject({ class: 'CONFLICT', code: 'family_member_blocked' });
    expect(p.counts).toEqual({ CREATE: 0, NOOP: 5, CONFLICT: 4, BLOCK: 0 });
    expect(p.issues.map((i: Loose) => [i.productKey, i.code]).sort()).toEqual(
      ['spot-slim-120', 'spot-slim-150', 'spot-slim-200', 'spot-slim-80']
        .map((a) => [`renoda-blender:${a}`, 'family_blocked'])
        .sort(),
    );
    // Recovery (runbook §11.6): roll back the earlier batch (slim-100 is INACTIVE and unreferenced) and re-apply the slim family.
    const e = await switchCli('rollback', sha256('earlier-object'), ['--batch', earlier]);
    expect(e.code, JSON.stringify(e)).toBe(0);
    expect(await fingerprints(Object.keys(NOT_OBJECT), NOT_OBJECT)).toEqual(before);
    await reapplyAll();
  }, 240_000);
});

/** Applies whatever the plan creates: the canary chunk first, then the rest after it. Ends with every record and family NOOP. */
async function reapplyAll() {
  let p = await plan();
  if (p.counts.CREATE && p.families.some((f: Loose) => f.chunk === 0 && f.class === 'CREATE')) {
    const c = await applyCli(p.planSha256, ['--max-chunks', '1']);
    expect(c.code, JSON.stringify(c)).toBe(0);
    p = await plan();
  }
  if (p.counts.CREATE) {
    const canary = (await objectBatches())
      .filter((b) => b.status === 'APPLIED' && b.counts.canary)
      .pop()!;
    const r = await applyCli(p.planSha256, ['--after-canary', canary.id]);
    expect(r.code, JSON.stringify(r)).toBe(0);
  }
  const final = await plan();
  expect(final.counts).toEqual({ CREATE: 0, NOOP: 9, CONFLICT: 0, BLOCK: 0 });
  expect(final.familyCounts).toEqual({ CREATE: 0, NOOP: 2, CONFLICT: 0, BLOCK: 0 });
  expect(await spotCount('ACTIVE')).toBe(9);
  evidence.final = final.planSha256;
}
async function objectBatches() {
  return (
    await db.query(
      "SELECT id,status,plan_sha256,counts FROM catalog_import_batches WHERE kind='BULK_OBJECT' AND selection_sha256=$1 ORDER BY created_at,id",
      [loaded.setSha256],
    )
  ).rows as Loose[];
}
