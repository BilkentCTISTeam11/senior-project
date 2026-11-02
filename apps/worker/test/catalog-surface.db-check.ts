import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sha256 } from '@keyif/catalog-manifest';
import { deriveBulkMetadata } from '@keyif/catalog-manifest/bulk-import';
import {
  loadPaintPalette,
  loadSurfaceSet,
  surfaceIds,
  surfaceUploadPlan,
  surfaceUploadPlanSha256,
} from '@keyif/catalog-manifest/surface-import';
import {
  REAL_OBJECT_CATEGORIES,
  syntheticStage,
  syntheticVerified,
} from '../../../packages/catalog-manifest/src/testing/bulk-import-synthetic';
import { createImporterVendor, insert, SQL_NOW } from '../src/catalog-import/apply.js';
import { applyBulk, planBulk } from '../src/catalog-import/bulk.js';
import { haltBulk, SURFACE_LATCH, assertBulkNotHalted } from '../src/catalog-import/bulk-latch.js';
import type { BulkSet } from '../src/catalog-import/bulk-set.js';
import { run } from '../src/catalog-import/cli.js';
import { resolveProfile, type ImportTarget } from '../src/catalog-import/profile.js';
import { publicVerifier } from '../src/catalog-import/public-http.js';
import {
  applySurface,
  buildPaintSetWithThumbnails,
  planSurface,
  surfaceWaveOf,
} from '../src/catalog-import/surface.js';
import { connectStore, connectTarget } from '../src/catalog-import/target.js';
import { HeadObjectCommand } from '@aws-sdk/client-s3';

/**
 * CV2-16b1a DB-check (spec §9.2). Runs ONLY through test/run-catalog-surface.cjs: a scratch database `keyif_cv216_scratch_<8 hex>` that runner
 * creates with `prisma migrate deploy` + bootstrap and drops afterwards; the check refuses any other name. The import goes through the real CLI
 * (`--kind surface`, profile `scratch`), uploads the 60 thumbnails to the local MinIO bucket `keyif-catalog` (content-addressed keys; never deleted),
 * and HEAD-checks them through the public URL. Before the surface phases a SEED fixture batch, a BULK_ABO batch and a family (FAMILY_ATTACH)
 * exist, so the surface rollback runs with `catalog_source_families` rows present.
 */
const SCRATCH = /^keyif_cv216_scratch_[a-f0-9]{8}$/;
const MARK = 'c216b1a';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;

let db: pg.Client;
let target: ImportTarget;
let env: Record<string, string>;
let scratchDir: string;
/**
 * The apply preflight of this run: an authenticated HEAD of the local store (length must match). The local bucket's public policy
 * (`ensureBucket`, applied by hand to this dev bucket earlier) publishes only `products/*` and `proxy-meshes/*`, so the public HEAD of a
 * `catalog/surfaces/*` key answers 403 here; live R2 serves the whole bucket through its custom domain (runbook fact, §10 step 5).
 */
let storeVerifier: (o: {
  url: string;
  key: string;
  bytes: number;
}) => Promise<{ status: number; bytes: number }>;
const loaded = loadSurfaceSet();
const wave = surfaceWaveOf(loaded);
const evidence: Record<string, unknown> = {};

const one = async (sql: string, args: unknown[] = []) =>
  (await db.query(sql, args)).rows[0] as Loose;
const n = async (sql: string, args: unknown[] = []) => Number((await one(sql, args)).n);
const productIds = loaded.set.records.map((r) => surfaceIds(r).productId);
const paintCount = (status?: string) =>
  n(
    `SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])${status ? ' AND status=$2' : ''}`,
    status ? [productIds, status] : [productIds],
  );
const surfaceBatches = () =>
  db
    .query(
      "SELECT id,status,plan_sha256,counts FROM catalog_import_batches WHERE kind='BULK_SURFACE' AND selection_sha256=$1 ORDER BY created_at,id",
      [wave.selectionSha256],
    )
    .then((r) => r.rows as Loose[]);

/** Runs the CLI and returns the JSON lines it printed, or the error code. */
async function cli(argv: string[]): Promise<{ code: number | string; out: Loose[] }> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    const code = await run(argv, env, { surfaceVerifyPublicObject: storeVerifier });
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
const plan = async () => {
  const r = await cli(['plan', '--kind', 'surface', '--profile', 'scratch']);
  return last(r);
};
const write = (plansha: string) => [
  '--plan-sha256',
  plansha,
  '--ack',
  plansha.slice(0, 12),
  '--yes',
];
const applyCli = (planSha: string, extra: string[] = []) =>
  cli([
    'apply',
    '--kind',
    'surface',
    '--profile',
    'scratch',
    ...write(planSha),
    '--tool-commit',
    MARK,
    ...extra,
  ]);
const switchCli = (mode: string, sha: string, extra: string[]) =>
  cli([mode, '--kind', 'surface', '--profile', 'scratch', ...write(sha), ...extra]);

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
/** The rows the 05b/05f/attach fixtures own: they must never change through a surface operation. */
const NOT_SURFACE = {
  catalog_import_batches:
    "WHERE kind<>'BULK_SURFACE' AND (ref_batch_id IS NULL OR ref_batch_id NOT IN (SELECT id FROM catalog_import_batches WHERE kind='BULK_SURFACE'))",
  catalog_source_products: "WHERE source NOT IN ('renoda-paint','ambientcg','polyhaven')",
  catalog_source_models: '',
  catalog_source_images: '',
  catalog_source_families: '',
  product_families: '',
  product_family_members: '',
  assets_3d: '',
};

beforeAll(async () => {
  expect(process.env.CV216B_DB_REVIEWED).toBe('1');
  const url = new URL(process.env.CV216B_SCRATCH_URL ?? '');
  const name = url.pathname.slice(1);
  expect(SCRATCH.test(name)).toBe(true);
  expect(['localhost', '127.0.0.1']).toContain(url.hostname);
  env = {
    DATABASE_URL: url.href,
    CATALOG_IMPORT_SCRATCH_DB: name,
    S3_ENDPOINT: process.env.CV216B_S3_ENDPOINT ?? '',
    S3_REGION: 'auto',
    S3_BUCKET: 'keyif-catalog',
    S3_ACCESS_KEY_ID: process.env.CV216B_S3_ACCESS_KEY_ID ?? '',
    S3_SECRET_ACCESS_KEY: process.env.CV216B_S3_SECRET_ACCESS_KEY ?? '',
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
  // The thumbnails, rendered on this machine (they must reproduce the pinned shas: same machine as `generate`).
  scratchDir = mkdtempSync(join(tmpdir(), 'cv216b-scratch-'));
  mkdirSync(join(scratchDir, 'objects'));
  mkdirSync(join(scratchDir, 'out'));
  const normal = readFileSync(
    new URL('../../web/public/textures/paint/plaster-normal.png', import.meta.url),
  );
  const { files } = await buildPaintSetWithThumbnails(loadPaintPalette(), normal);
  for (const o of surfaceUploadPlan(loaded.set)) {
    const bytes = files.get(o.sha256);
    expect(bytes, 'thumbnail not reproducible on this machine').toBeDefined();
    writeFileSync(join(scratchDir, 'objects', `${o.sha256}.webp`), bytes!);
  }
}, 120_000);
afterAll(async () => {
  await db?.end();
  rmSync(scratchDir, { recursive: true, force: true });
  console.info(`CV216B evidence ${JSON.stringify(evidence)}`);
});

describe('CV2-16b1a surface importer on a scratch database', () => {
  it('verify (offline) writes the pinned verify report; upload puts the 60 thumbnails and a rerun is all equal', async () => {
    const v = await cli(['verify', '--kind', 'surface', '--scratch', scratchDir]);
    expect(v.code).toBe(0);
    expect(last(v)).toMatchObject({ ok: true, records: 60, objects: 60 });
    expect(sha256(readFileSync(join(scratchDir, 'out', 'verify.json')))).toBe(
      loaded.verifyReportSha256,
    );
    const sha = surfaceUploadPlanSha256(loaded.set);
    const args = [
      'upload',
      '--kind',
      'surface',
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
    expect(last(up)).toMatchObject({ objects: 60 });
    const again = await cli(args);
    expect(last(again)).toMatchObject({ objects: 60, uploaded: 0, equal: 60 });
    evidence.upload = { first: last(up), again: last(again) };
    // Every object is in the store with its length (the preflight of this run); the public answer is recorded (403 locally, see above).
    const o = surfaceUploadPlan(loaded.set)[0]!;
    expect(await storeVerifier({ url: '', key: o.key, bytes: o.bytes })).toEqual({
      status: 200,
      bytes: o.bytes,
    });
    evidence.publicHead = await publicVerifier('scratch')({
      url: `${target.publicUrl}/${o.key}`,
      key: o.key,
      bytes: o.bytes,
    });
    // With the real public preflight (no seam) and an object the public URL does not serve, the apply refuses before BEGIN.
    if ((evidence.publicHead as Loose).status !== 200) {
      const p = await plan();
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      await expect(
        run(
          [
            'apply',
            '--kind',
            'surface',
            '--profile',
            'scratch',
            ...write(p.planSha256),
            '--tool-commit',
            MARK,
            '--max-chunks',
            '1',
          ],
          env,
        ),
      ).rejects.toThrow('public_object_preflight_failed');
      log.mockRestore();
      err.mockRestore();
      expect(await paintCount()).toBe(0);
      expect(
        await n("SELECT count(*) AS n FROM catalog_import_batches WHERE kind='BULK_SURFACE'"),
      ).toBe(0);
    }
  }, 120_000);

  it('absent vendor (fresh scratch): the canary creates the placeholder vendor; its rollback removes products and the untouched vendor', async () => {
    const p = await plan();
    expect(p.counts).toEqual({ CREATE: 60, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(p.vendor).toEqual({ slug: 'renoda-studyo', state: 'absent' });
    const canary = await applyCli(p.planSha256, ['--max-chunks', '1']);
    expect(canary.code, JSON.stringify(canary)).toBe(0);
    const batchId = last(canary).chunks[0].batchId as string;
    expect(await paintCount('ACTIVE')).toBe(25);
    const vendor = await one(
      "SELECT v.id,v.status,v.contact_prefs,u.email,u.role FROM vendor_profiles v JOIN users u ON u.id=v.user_id WHERE v.slug='renoda-studyo'",
    );
    expect(vendor).toMatchObject({
      status: 'APPROVED',
      email: 'renoda-studyo@renoda.invalid',
      role: 'VENDOR_USER',
      contact_prefs: { inquiry: false },
    });
    expect(
      await n(
        "SELECT count(*) AS n FROM catalog_import_vendors WHERE slug='renoda-studyo' AND batch_id=$1",
        [batchId],
      ),
    ).toBe(1);
    const back = await switchCli('rollback', p.planSha256, ['--batch', batchId]);
    expect(back.code, JSON.stringify(back)).toBe(0);
    expect(await paintCount()).toBe(0);
    expect(await n("SELECT count(*) AS n FROM vendor_profiles WHERE slug='renoda-studyo'")).toBe(0);
    expect(await n('SELECT count(*) AS n FROM catalog_source_textures')).toBe(0);
    expect(
      (await one('SELECT status FROM catalog_import_batches WHERE id=$1', [batchId])).status,
    ).toBe('ROLLED_BACK');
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
    // One renoda-fixture object of the seed (provenance rows as the seed writes them).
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
    // A BULK_ABO batch through the real bulk apply (synthetic anchors).
    const categories = REAL_OBJECT_CATEGORIES.slice(4, 9);
    let verified = syntheticVerified(4, { tag: 'cv216b', categories });
    verified = {
      ...verified,
      hashes: {
        ...verified.hashes,
        selectionR4Bulk: sha256('sel-cv216b'),
        report: sha256('rep-cv216b'),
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
    expect(bulkPlan.counts.CREATE).toBe(4);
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
    // A family on the first bulk anchor, as the wave-2 attach records it.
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
    expect(await n('SELECT count(*) AS n FROM catalog_source_families')).toBe(1);
    evidence.fixtures = await fingerprints(Object.keys(NOT_SURFACE), NOT_SURFACE);
  }, 120_000);

  it('faults roll back: spec missing (COMMIT refused), boya HIDDEN (surface_not_ready), unknown source (CHECK)', async () => {
    const p = await planSurface(db, loaded);
    expect(p.plan.counts.CREATE).toBe(60);
    expect(p.plan.vendor.state).toBe('bound');
    const base = {
      loaded,
      target,
      planSha256: p.plan.planSha256,
      yes: true,
      toolCommit: MARK,
      verifyPublicObject: storeVerifier,
      maxChunks: 1,
    };
    const batchesBefore = await n(
      "SELECT count(*) AS n FROM catalog_import_batches WHERE kind='BULK_SURFACE'",
    );
    let error = '';
    await applySurface(db, { ...base, faults: { omitSpec: true } }).catch(
      (e: Error) => (error = `${e.message} ${(e as Loose).constraint ?? ''}`),
    );
    expect(error).toMatch(/product_surface_spec_required|surface spec/i);
    expect(await paintCount()).toBe(0);
    await expect(
      applySurface(db, {
        ...base,
        faults: {
          beforeReadiness: async (c) =>
            void (await c.query("UPDATE categories SET status='HIDDEN' WHERE slug='boya'")),
        },
      }),
    ).rejects.toThrow('surface_not_ready');
    expect(await paintCount()).toBe(0);
    expect((await one("SELECT status FROM categories WHERE slug='boya'")).status).toBe('ACTIVE');
    expect(
      await n("SELECT count(*) AS n FROM catalog_import_batches WHERE kind='BULK_SURFACE'"),
    ).toBe(batchesBefore);
    // M4 CHECKs (rolled back): unknown source refused, a surface key accepted, legacy/surface key shapes enforced.
    const product = (await one('SELECT id FROM products LIMIT 1')).id;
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
    void product;
    // Both CHECKs refuse an unknown source (the key CHECK names the source too); Postgres reports the first one it evaluates.
    expect(await tryInsert('unknown', 'unknown:x')).toMatch(
      /^catalog_source_products_(source|key)_check$/,
    );
    await db.query('BEGIN');
    await db.query(
      'ALTER TABLE catalog_source_products DROP CONSTRAINT catalog_source_products_key_check',
    );
    const onlySource = await db
      .query(
        "INSERT INTO catalog_source_products(id,batch_id,source,product_key,product_id) VALUES('x',$1,'unknown','unknown:x','nope')",
        [batch],
      )
      .then(
        () => 'accepted',
        (e: Loose) => e.constraint as string,
      );
    await db.query('ROLLBACK');
    expect(onlySource).toBe('catalog_source_products_source_check');
    expect(await tryInsert('abo', 'abo:abc')).toBe('catalog_source_products_key_check');
    expect(await tryInsert('renoda-paint', `renoda-paint:family:${'a'.repeat(32)}`)).toBe(
      'catalog_source_products_key_check',
    );
    // A valid surface key passes both CHECKs and only then fails the product FK (no such product).
    expect(await tryInsert('renoda-paint', 'renoda-paint:x')).toBe(
      'catalog_source_products_product_id_fkey',
    );
  }, 120_000);

  it('plan (60 CREATE) → canary → refused without --after-canary → --after-canary → report ok → plan 60 NOOP', async () => {
    const p = await plan();
    expect(p.counts).toEqual({ CREATE: 60, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    const canary = await applyCli(p.planSha256, ['--max-chunks', '1']);
    expect(canary.code, JSON.stringify(canary)).toBe(0);
    const canaryId = last(canary).chunks[0].batchId as string;
    evidence.canary = canaryId;
    expect(await paintCount('ACTIVE')).toBe(25);
    // Rows of one record (§6 / §11).
    const r0 = loaded.set.records[0]!;
    const ids = surfaceIds(r0);
    const row = await one(
      `SELECT p.kind,p.status,p.price::float AS price,p.currency,p.width,p.depth,p.height,p.anchor_type,p.fixture_type,p.stock,p.min_stock,p.lead_time_days,
              p.moderated_version=p.content_version AS moderated,p.materials,p.colours,p.style_tags,p.slug,p.name,
              s.price_unit,s.paint_hex,s.paint_code,s.coverage_m2_per_litre,s.coats,s.targets::text AS targets,s.color_map_url,s.normal_map_url,
              i.url,i.object_key,i.width AS iw,sp.record_sha256,sp.family_original_key,v.slug AS vendor
         FROM products p JOIN product_surface_specs s ON s.product_id=p.id JOIN product_images i ON i.product_id=p.id
         JOIN catalog_source_products sp ON sp.product_id=p.id JOIN vendor_profiles v ON v.id=p.vendor_id WHERE p.id=$1`,
      [ids.productId],
    );
    expect(row).toMatchObject({
      kind: 'SURFACE',
      status: 'ACTIVE',
      price: r0.price,
      currency: 'TRY',
      width: 1,
      depth: 1,
      height: 0.01,
      anchor_type: 'WALL',
      fixture_type: 'NONE',
      stock: null,
      min_stock: null,
      lead_time_days: null,
      moderated: true,
      materials: ['boya', 'su bazlı boya'],
      price_unit: 'LITRE',
      paint_hex: '#f7f7f4',
      paint_code: 'RS-001',
      coverage_m2_per_litre: 10,
      coats: 2,
      targets: '{WALL,CEILING}',
      color_map_url: null,
      normal_map_url: null,
      slug: ids.slug,
      name: 'İç Cephe Boyası – Kar Beyazı',
      iw: 512,
      object_key: ids.thumbnailKey,
      url: `http://localhost:9000/keyif-catalog/${ids.thumbnailKey}`,
      family_original_key: null,
      vendor: 'renoda-studyo',
    });
    expect(row.record_sha256).toMatch(/^[a-f0-9]{64}$/);
    const textures = (
      await db.query(
        'SELECT t.slot,t.shared,t.object_key,t.product_image_id,t.source,t.asset_id,t.licence_id,t.variant_key FROM catalog_source_textures t JOIN catalog_source_products sp ON sp.id=t.source_product_id WHERE sp.product_id=$1 ORDER BY t.slot',
        [ids.productId],
      )
    ).rows;
    expect(textures).toEqual([
      {
        slot: 'normal',
        shared: true,
        object_key: null,
        product_image_id: null,
        source: 'ambientcg',
        asset_id: 'paintedplaster017',
        licence_id: 'CC0-1.0',
        variant_key: null,
      },
      {
        slot: 'roughness',
        shared: true,
        object_key: null,
        product_image_id: null,
        source: 'ambientcg',
        asset_id: 'paintedplaster017',
        licence_id: 'CC0-1.0',
        variant_key: null,
      },
      {
        slot: 'thumbnail',
        shared: false,
        object_key: ids.thumbnailKey,
        product_image_id: ids.imageId,
        source: 'renoda-paint',
        asset_id: 'kar-beyazi',
        licence_id: 'LicenseRef-Renoda',
        variant_key: null,
      },
    ]);
    const b = await one('SELECT * FROM catalog_import_batches WHERE id=$1', [canaryId]);
    expect(b).toMatchObject({
      kind: 'BULK_SURFACE',
      status: 'APPLIED',
      profile: 'scratch',
      selection_sha256: loaded.setSha256,
      report_sha256: loaded.verifyReportSha256,
      metadata_sha256: loaded.paletteSha256,
      upload_plan_sha256: surfaceUploadPlanSha256(loaded.set),
    });
    expect(b.counts).toMatchObject({ create: 25, noop: 0, conflict: 0, canary: true });
    // Any later chunk needs the canary acknowledgement.
    const p2 = await plan();
    expect(p2.counts).toEqual({ CREATE: 35, NOOP: 25, CONFLICT: 0, BLOCK: 0 });
    expect((await applyCli(p2.planSha256)).code).toBe('canary_required');
    expect((await applyCli(p2.planSha256, ['--after-canary', randomUUID()])).code).toBe(
      'canary_unacknowledged',
    );
    expect((await applyCli(p.planSha256, ['--after-canary', canaryId])).code).toBe('plan_stale');
    const rest = await applyCli(p2.planSha256, ['--after-canary', canaryId]);
    expect(rest.code, JSON.stringify(rest)).toBe(0);
    expect(last(rest).chunks.map((c: Loose) => c.created)).toEqual([25, 10]);
    expect(await paintCount('ACTIVE')).toBe(60);
    const rep = await cli(['report', '--kind', 'surface', '--profile', 'scratch']);
    expect(rep.code, JSON.stringify(rep)).toBe(0);
    expect(last(rep)).toMatchObject({
      ok: true,
      objects: 60,
      objectsNotEqual: 0,
      status: { ACTIVE: 60 },
    });
    const p3 = await plan();
    expect(p3.counts).toEqual({ CREATE: 0, NOOP: 60, CONFLICT: 0, BLOCK: 0 });
    // NOOP by record_sha256: an owner's live price edit does not make it a conflict.
    await db.query('UPDATE products SET price=price+50 WHERE id=$1', [ids.productId]);
    expect((await plan()).counts.NOOP).toBe(60);
    await db.query('UPDATE products SET price=price-50 WHERE id=$1', [ids.productId]);
    // An apply of an all-NOOP plan writes nothing.
    const noop = await applyCli(p3.planSha256);
    expect(last(noop)).toMatchObject({ chunks: [], remainingChunks: 0 });
    expect(
      await n(
        "SELECT count(*) AS n FROM catalog_import_batches WHERE kind='BULK_SURFACE' AND status='APPLIED'",
      ),
    ).toBe(3);
  }, 180_000);

  it('deactivate --wave: 60 INACTIVE and apply refused surface_halted; reactivate --wave restores them', async () => {
    const off = await switchCli('deactivate', loaded.setSha256, ['--wave']);
    expect(off.code, JSON.stringify(off)).toBe(0);
    expect(await paintCount('INACTIVE')).toBe(60);
    await expect(assertBulkNotHalted(db, wave, SURFACE_LATCH)).rejects.toThrow('surface_halted');
    const p = await plan();
    expect((await applyCli(p.planSha256)).code).toBe('surface_halted');
    const on = await switchCli('reactivate', loaded.setSha256, ['--wave']);
    expect(on.code, JSON.stringify(on)).toBe(0);
    expect(last(on).summary).toMatchObject({ batches: 3, cleared: true });
    expect(await paintCount('ACTIVE')).toBe(60);
    expect(
      await n(
        "SELECT count(*) AS n FROM system_settings WHERE key LIKE 'catalog_import.surface_halted.%'",
      ),
    ).toBe(0);
  }, 120_000);

  it('rollback --batch canary with seed/bulk/family batches present: rows gone, a design-referenced product retained; re-apply', async () => {
    const before = await fingerprints(Object.keys(NOT_SURFACE), NOT_SURFACE);
    expect(before).toEqual(evidence.fixtures);
    const canaryId = evidence.canary as string;
    const canaryPlan = (
      await one('SELECT plan_sha256 FROM catalog_import_batches WHERE id=$1', [canaryId])
    ).plan_sha256;
    // A saved design that uses the first paint (scene JSON is a soft reference).
    const keep = productIds[0]!;
    const user = randomUUID();
    await insert(db, 'users', {
      id: user,
      email: `cv216b-${user.slice(0, 8)}@example.test`,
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
      "INSERT INTO designs(id,user_id,room_id,name,scene,updated_at) VALUES($1,$2,$3,'Boyalı oda',$4::jsonb,now())",
      [
        randomUUID(),
        user,
        room,
        JSON.stringify({ items: [], walls: [{ id: 'w1', materialProductId: keep }] }),
      ],
    );
    const back = await switchCli('rollback', canaryPlan, ['--batch', canaryId]);
    expect(back.code, JSON.stringify(back)).toBe(3); // partial: one product retained
    const result = back.out.find((l) => l.batch)!.batch.result;
    expect(result.removed).toHaveLength(24);
    expect(result.retained).toEqual([keep]);
    expect(await paintCount()).toBe(36);
    expect(await n('SELECT count(*) AS n FROM products WHERE id=$1', [keep])).toBe(1);
    expect(
      (await one('SELECT status FROM catalog_import_batches WHERE id=$1', [canaryId])).status,
    ).toBe('APPLIED');
    expect(
      await n(
        'SELECT count(*) AS n FROM catalog_source_textures t JOIN catalog_import_batches b ON b.id=t.batch_id WHERE b.id=$1',
        [canaryId],
      ),
    ).toBe(3);
    // The importer vendor of the SEED batch is untouched (the surface batch did not create it).
    expect(await n("SELECT count(*) AS n FROM vendor_profiles WHERE slug='renoda-studyo'")).toBe(1);
    expect(await fingerprints(Object.keys(NOT_SURFACE), NOT_SURFACE)).toEqual(before);
    // Re-apply: the 24 return in a new canary chunk; the retained one stays NOOP.
    const p = await plan();
    expect(p.counts).toEqual({ CREATE: 24, NOOP: 36, CONFLICT: 0, BLOCK: 0 });
    const again = await applyCli(p.planSha256, ['--max-chunks', '1']);
    expect(again.code, JSON.stringify(again)).toBe(0);
    expect(await paintCount('ACTIVE')).toBe(60);
    expect((await plan()).counts.NOOP).toBe(60);
  }, 180_000);

  it('a latch thrown mid-run stops the next chunk (earlier chunks stay committed)', async () => {
    // Roll back the two later chunks so there is multi-chunk work, then halt between chunks.
    const batches = (await surfaceBatches()).filter(
      (b) => b.status === 'APPLIED' && !b.counts.canary,
    );
    for (const b of batches) {
      const r = await switchCli('rollback', b.plan_sha256, ['--batch', b.id]);
      expect(r.code, JSON.stringify(r)).toBe(0);
    }
    expect(await paintCount()).toBe(25);
    const canary = (await surfaceBatches())
      .filter((b) => b.status === 'APPLIED' && b.counts.canary)
      .pop()!;
    const { plan: p } = await planSurface(db, loaded);
    expect(p.counts.CREATE).toBe(35);
    await expect(
      applySurface(db, {
        loaded,
        target,
        planSha256: p.planSha256,
        yes: true,
        toolCommit: MARK,
        verifyPublicObject: storeVerifier,
        afterCanary: canary.id,
        faults: { betweenChunks: async () => haltBulk(db, target, wave, 'test', SURFACE_LATCH) },
      }),
    ).rejects.toThrow('surface_halted');
    expect(await paintCount()).toBe(50);
    const on = await switchCli('reactivate', loaded.setSha256, ['--wave']);
    expect(last(on).summary.cleared).toBe(true);
    const p2 = await plan();
    expect(p2.counts.CREATE).toBe(10);
    expect((await applyCli(p2.planSha256, ['--after-canary', canary.id])).code).toBe(0);
    expect(await paintCount('ACTIVE')).toBe(60);
    const final = await plan();
    expect(final.counts).toEqual({ CREATE: 0, NOOP: 60, CONFLICT: 0, BLOCK: 0 });
    evidence.final = {
      plan: final.planSha256,
      batches: (await surfaceBatches()).map((b) => [b.status, b.counts.create, b.counts.canary]),
    };
  }, 180_000);
});
