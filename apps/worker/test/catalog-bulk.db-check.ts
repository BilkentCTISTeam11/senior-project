import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256 } from '@keyif/catalog-manifest';
import { deriveBulkMetadata } from '@keyif/catalog-manifest/bulk-import';
import {
  REAL_BULK_ROLES,
  REAL_OBJECT_CATEGORIES,
  syntheticStage,
  syntheticVerified,
} from '../../../packages/catalog-manifest/src/testing/bulk-import-synthetic';
import { insert, SQL_NOW } from '../src/catalog-import/apply.js';
import { applyBulk, bulkKillSwitch, planBulk, waveOf } from '../src/catalog-import/bulk.js';
import { assertBulkNotHalted } from '../src/catalog-import/bulk-latch.js';
import type { BulkSet } from '../src/catalog-import/bulk-set.js';
import type { ImportTarget } from '../src/catalog-import/profile.js';
import { connectTarget } from '../src/catalog-import/target.js';

/**
 * CV2-05f3-3 DB-check (spec 7.3). Runs ONLY through test/run-catalog-bulk.cjs: a scratch database that runner creates (`keyif_cv2_05f3_scratch_<hex>`),
 * brings to main's migration chain with `prisma migrate deploy` and drops afterwards. The check refuses any other database name. No network, no
 * storage: the public-object preflight is a function that answers from the plan. Every scenario uses its own synthetic identities (`tag`), so the
 * scenarios share the database but never a row.
 */
const SCRATCH = /^keyif_cv2_05f3_scratch_[0-9a-f]{12}$/;
const MARK = '05f3db0';
const VENDOR_SLUG = 'renoda-acik-katalog';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;

let db: pg.Client;
let target: ImportTarget;
let categories: string[] = [];
const clients: pg.Client[] = [];
const timings: Record<string, number> = {};

const one = async (sql: string, args: unknown[] = []) =>
  (await db.query(sql, args)).rows[0] as Loose;
const n = async (sql: string, args: unknown[] = []) => Number((await one(sql, args)).n);
const yesPreflight = async (input: { bytes: number }) => ({ status: 200, bytes: input.bytes });

async function fingerprints(tables: string[]) {
  const out: Record<string, string> = {};
  for (const t of tables)
    out[t] = (
      await db.query(
        `SELECT md5(coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text)::text,'[]')) AS h FROM "${t}" x`,
      )
    ).rows[0].h;
  return out;
}
const UNRELATED = [
  'categories',
  'category_placement_rules',
  'plan_definitions',
  'vendor_profiles',
  'catalog_import_vendors',
  'designs',
  'rooms',
  'product_families',
  'product_family_members',
  'vendor_members',
];

function makeSet(tag: string, count: number, chunkProducts?: number, over: Loose = {}): BulkSet {
  let verified = syntheticVerified(count, { tag, categories });
  verified = {
    ...verified,
    hashes: {
      ...verified.hashes,
      selectionR4Bulk: sha256(`selection-${tag}`),
      report: sha256(`report-${tag}`),
    },
    ...over,
  };
  const stage = syntheticStage(verified);
  const derived = deriveBulkMetadata(verified, stage.stage.imageFormats);
  return {
    verified,
    stage,
    records: new Map(derived.metadata.records.map((r) => [r.modelKey, r])),
    manifestPartSha256: derived.metadata.derivedFrom.manifestPartSha256,
    index: { files: {} } as never,
    scratch: null,
    chunkProducts,
  };
}
const applyInput = (set: BulkSet, planSha256: string, over: Loose = {}) => ({
  set,
  target,
  planSha256,
  yes: true,
  toolCommit: MARK,
  verifyPublicObject: yesPreflight,
  ...over,
});
const planOf = async (set: BulkSet, client = db) => (await planBulk(client, set)).plan;
const batchesOf = (set: BulkSet) =>
  db
    .query(
      "SELECT id,status,counts FROM catalog_import_batches WHERE kind='BULK_ABO' AND selection_sha256=$1 ORDER BY created_at,id",
      [waveOf(set).selectionSha256],
    )
    .then((r) => r.rows as Loose[]);
const expectCode = async (work: () => Promise<unknown>, code: string) => {
  let got = 'no error';
  try {
    await work();
  } catch (error) {
    got = (error as Error).message;
  }
  expect(got).toBe(code);
};
const productsOf = (set: BulkSet) =>
  n('SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])', [
    set.verified.anchors.map((a) => a.record.modelId).length
      ? [...set.records.values()].map((r) => r.ids.productId)
      : [],
  ]);

beforeAll(async () => {
  expect(process.env.CV2_05F3_DB_REVIEWED).toBe('1');
  const url = new URL(process.env.CV2_05F3_SCRATCH_URL ?? '');
  const name = url.pathname.slice(1);
  expect(SCRATCH.test(name)).toBe(true);
  expect(['localhost', '127.0.0.1']).toContain(url.hostname);
  target = {
    profile: 'e2e',
    databaseUrl: url.href,
    database: name,
    port: 5432,
    bucket: 'keyif-catalog',
    publicUrl: 'http://localhost:9000/keyif-catalog',
  };
  db = await connectTarget(target);
  const facts = await one('SELECT current_database() AS db');
  expect(facts.db).toBe(name);
  // fixtures: the free plan and the bound importer vendor (what the seed batch created live)
  await insert(db, 'plan_definitions' as never, {
    id: randomUUID(),
    audience: 'VENDOR',
    code: 'vendor_free',
    name: 'Vendor free',
  });
  const userId = randomUUID();
  const vendorId = randomUUID();
  await insert(db, 'users', {
    id: userId,
    email: 'renoda-acik-katalog@renoda.invalid',
    password_hash: 'x',
    role: 'VENDOR_USER',
    name: 'Renoda Açık Katalog',
    email_verified: true,
    updated_at: SQL_NOW,
  });
  await insert(db, 'vendor_profiles', {
    id: vendorId,
    user_id: userId,
    company_name: 'Renoda Açık Katalog',
    slug: VENDOR_SLUG,
    tax_id: 'import-fixture',
    description: 'fixture',
    status: 'APPROVED',
    plan_id: (await one("SELECT id FROM plan_definitions WHERE code='vendor_free'")).id,
    contact_prefs: JSON.stringify({ inquiry: false }),
    updated_at: SQL_NOW,
  });
  const seedBatch = randomUUID();
  await insert(db, 'catalog_import_batches', {
    id: seedBatch,
    kind: 'SEED',
    status: 'APPLIED',
    profile: 'e2e',
    tool_commit: MARK,
    plan_sha256: sha256('seed'),
    upload_plan_sha256: sha256('seed'),
    manifests_sha256: sha256('seed'),
    registry_sha256: sha256('seed'),
    report_sha256: sha256('seed'),
    selection_sha256: sha256('seed'),
    counts: JSON.stringify({}),
  });
  await insert(db, 'catalog_import_vendors', {
    id: randomUUID(),
    batch_id: seedBatch,
    slug: VENDOR_SLUG,
    user_id: userId,
    vendor_profile_id: vendorId,
  });
  // categories the synthetic anchors can use: object leaves with a live rule that lists every mount of their role (no widened ones: the pure tests cover those)
  const live = (
    await db.query(
      `SELECT c.slug,r.allowed_anchors FROM categories c JOIN category_placement_rules r ON r.category_id=c.id
       WHERE c.status='ACTIVE' AND NOT EXISTS (SELECT 1 FROM categories x WHERE x.parent_id=c.id)`,
    )
  ).rows as Loose[];
  const rules = new Map(live.map((r) => [r.slug as string, r.allowed_anchors as string[]]));
  categories = REAL_OBJECT_CATEGORIES.slice(4)
    .filter((slug) => {
      const allowed = rules.get(slug);
      return (
        !!allowed && REAL_BULK_ROLES[slug]!.mounts.every((m) => allowed.includes(m.toUpperCase()))
      );
    })
    .slice(0, 8);
  expect(categories.length).toBeGreaterThanOrEqual(5);
});
afterAll(async () => {
  for (const c of clients) await c.end();
  await db.end();
  console.info(`CV2-05f3 timings ${JSON.stringify(timings)}`);
});
const extraClient = async () => {
  const c = await connectTarget(target);
  clients.push(c);
  return c;
};

describe('CV2-05f3 bulk importer on a scratch database', () => {
  const big = () => (bigSet ??= makeSet('big', 1200));
  let bigSet: BulkSet | undefined;

  it('plans 1,200 synthetic anchors as a canary and three chunks, writes nothing, and the plan is stable', async () => {
    const set = big();
    const before = await n('SELECT count(*) AS n FROM products');
    const first = await planOf(set);
    expect(first.counts).toEqual({ CREATE: 1200, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(first.chunks.map((c) => c.index)).toEqual([0, 1, 2, 3]);
    expect(first.chunks[0]!.products).toBeLessThanOrEqual(100);
    expect(first.chunks.slice(1).every((c) => c.products <= 500)).toBe(true);
    expect((await planOf(set)).planSha256).toBe(first.planSha256);
    expect(await n('SELECT count(*) AS n FROM products')).toBe(before);
  });

  it('applies the canary alone with exact rows, then refuses a second chunk without the canary acknowledgement', async () => {
    const set = big();
    const before = await fingerprints(UNRELATED);
    const plan = await planOf(set);
    const canary = plan.chunks[0]!.products;
    const result = await applyBulk(db, applyInput(set, plan.planSha256, { maxChunks: 1 }));
    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0]).toMatchObject({ index: 0, canary: true, created: canary });
    expect(result.remainingChunks).toBe(3);
    const rows = {
      products: await n(
        'SELECT count(*) AS n FROM products WHERE id IN (SELECT product_id FROM catalog_source_models WHERE batch_id=$1)',
        [result.chunks[0]!.batchId],
      ),
      assets: await n(
        'SELECT count(*) AS n FROM assets_3d WHERE product_id IN (SELECT product_id FROM catalog_source_models WHERE batch_id=$1)',
        [result.chunks[0]!.batchId],
      ),
      sources: await n('SELECT count(*) AS n FROM catalog_source_products WHERE batch_id=$1', [
        result.chunks[0]!.batchId,
      ]),
      models: await n('SELECT count(*) AS n FROM catalog_source_models WHERE batch_id=$1', [
        result.chunks[0]!.batchId,
      ]),
      images: await n(
        'SELECT count(*) AS n FROM product_images WHERE product_id IN (SELECT product_id FROM catalog_source_models WHERE batch_id=$1)',
        [result.chunks[0]!.batchId],
      ),
      sourceImages: await n(
        'SELECT count(*) AS n FROM catalog_source_images WHERE source_model_id IN (SELECT id FROM catalog_source_models WHERE batch_id=$1)',
        [result.chunks[0]!.batchId],
      ),
    };
    const planImages = plan.records
      .filter((r) => r.chunk === 0)
      .reduce((s, r) => s + r.objectKeys.images.length, 0);
    expect(rows).toEqual({
      products: canary,
      assets: canary,
      sources: canary,
      models: canary,
      images: planImages,
      sourceImages: planImages,
    });
    const batch = await one('SELECT * FROM catalog_import_batches WHERE id=$1', [
      result.chunks[0]!.batchId,
    ]);
    expect(batch).toMatchObject({
      kind: 'BULK_ABO',
      status: 'APPLIED',
      plan_sha256: plan.planSha256,
      selection_sha256: waveOf(set).selectionSha256,
      report_sha256: waveOf(set).reportSha256,
    });
    expect(batch.counts).toMatchObject({ CREATE: canary, chunk: 0, chunks: 4, canary: true });
    // moderated like the seed, ACTIVE, provenance says "numeric gates only, not reviewed"
    expect(
      await n(
        "SELECT count(*) AS n FROM products WHERE id IN (SELECT product_id FROM catalog_source_models WHERE batch_id=$1) AND status='ACTIVE' AND moderated_version=content_version",
        [batch.id],
      ),
    ).toBe(canary);
    const model = await one(
      'SELECT derivation FROM catalog_source_models WHERE batch_id=$1 LIMIT 1',
      [batch.id],
    );
    expect(model.derivation.gate).toMatchObject({
      appearance: 'not_reviewed',
      profile: 'bulk-abo-1',
    });
    expect(await fingerprints(UNRELATED)).toEqual(before);

    // more than one chunk in a run needs the canary batch of THIS wave
    const next = await planOf(set);
    await expectCode(() => applyBulk(db, applyInput(set, next.planSha256)), 'canary_required');
    await expectCode(
      () => applyBulk(db, applyInput(set, next.planSha256, { afterCanary: randomUUID() })),
      'canary_unacknowledged',
    );
    expect(
      await n(
        "SELECT count(*) AS n FROM catalog_import_batches WHERE kind='BULK_ABO' AND selection_sha256=$1",
        [waveOf(set).selectionSha256],
      ),
    ).toBe(1);
    // stale: an approval for the plan before the canary
    await expectCode(
      () => applyBulk(db, applyInput(set, plan.planSha256, { afterCanary: batch.id })),
      'plan_stale',
    );
  });

  it('applies the rest after the canary: one batch per chunk, every chunk within 60 s, no family rows, rerun is NOOP', async () => {
    const set = big();
    const canary = (await batchesOf(set))[0]!;
    const plan = await planOf(set);
    const started = Date.now();
    const result = await applyBulk(
      db,
      applyInput(set, plan.planSha256, { afterCanary: canary.id }),
    );
    timings.restOfWaveMs = Date.now() - started;
    expect(result.chunks.map((c) => c.index)).toEqual([1, 2, 3]);
    // every chunk reports its own time (preflight, the transaction with the full re-plan, both): the G-B1 evidence for the 60 s budget
    for (const chunk of result.chunks) {
      expect(chunk.ms).toBe(chunk.preflightMs + chunk.txMs);
      expect(chunk.txMs).toBeGreaterThan(0);
      expect(chunk.ms).toBeLessThan(60_000);
    }
    timings.perChunkMsMax = Math.max(...result.chunks.map((c) => c.ms));
    timings.perChunkTxMsMax = Math.max(...result.chunks.map((c) => c.txMs));
    expect(await productsOf(set)).toBe(1200);
    expect(
      await n(
        "SELECT count(*) AS n FROM catalog_import_batches WHERE kind='BULK_ABO' AND selection_sha256=$1",
        [waveOf(set).selectionSha256],
      ),
    ).toBe(4);
    expect(await n('SELECT count(*) AS n FROM product_families')).toBe(0);
    expect(await n('SELECT count(*) AS n FROM catalog_source_families')).toBe(0);
    // NOOP rerun writes no batch
    const again = await planOf(set);
    expect(again.counts).toEqual({ CREATE: 0, NOOP: 1200, CONFLICT: 0, BLOCK: 0 });
    expect(again.planSha256).not.toBe(plan.planSha256);
    const res = await applyBulk(db, applyInput(set, again.planSha256));
    expect(res.chunks).toEqual([]);
    expect(
      await n(
        "SELECT count(*) AS n FROM catalog_import_batches WHERE kind='BULK_ABO' AND selection_sha256=$1",
        [waveOf(set).selectionSha256],
      ),
    ).toBe(4);
  });

  it('a manual edit (name, price) survives a rerun', async () => {
    const set = big();
    const record = [...set.records.values()][5]!;
    await db.query("UPDATE products SET name='Edited by an admin', price=4242 WHERE id=$1", [
      record.ids.productId,
    ]);
    const plan = await planOf(set);
    expect(plan.counts.NOOP).toBe(1200);
    await applyBulk(db, applyInput(set, plan.planSha256));
    expect(
      await one('SELECT name,price FROM products WHERE id=$1', [record.ids.productId]),
    ).toMatchObject({ name: 'Edited by an admin', price: '4242.00' });
  });

  it('rollback of the last chunk removes exactly its rows; the wave rollback keeps a favourited product and an anchor with a sibling', async () => {
    const set = big();
    const batches = await batchesOf(set);
    const last = batches[3]!;
    const lastPlan = await one('SELECT plan_sha256 FROM catalog_import_batches WHERE id=$1', [
      last.id,
    ]);
    const lastProducts = (
      await db.query('SELECT product_id FROM catalog_source_models WHERE batch_id=$1', [last.id])
    ).rows.map((r) => r.product_id as string);
    const before = await productsOf(set);
    const res = await bulkKillSwitch(db, 'rollback', {
      target,
      yes: true,
      planSha256: lastPlan.plan_sha256,
      batchId: last.id,
    });
    expect(res.batches).toHaveLength(1);
    expect(res.batches[0]!.result.removed).toHaveLength(lastProducts.length);
    expect(await productsOf(set)).toBe(before - lastProducts.length);
    expect(
      await n('SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])', [lastProducts]),
    ).toBe(0);
    expect(
      await n('SELECT count(*) AS n FROM catalog_source_models WHERE batch_id=$1', [last.id]),
    ).toBe(0);
    expect(
      (await one('SELECT status FROM catalog_import_batches WHERE id=$1', [last.id])).status,
    ).toBe('ROLLED_BACK');
    // re-plan: the rolled back chunk is CREATE again, the rest NOOP
    const replan = await planOf(set);
    expect(replan.counts.CREATE).toBe(lastProducts.length);
    expect(replan.counts.NOOP).toBe(1200 - lastProducts.length);

    // a favourite on one product of chunk 1, a family sibling on one anchor of chunk 2
    const userId = randomUUID();
    await insert(db, 'users', {
      id: userId,
      email: 'fav@renoda.invalid',
      password_hash: 'x',
      role: 'END_USER',
      name: 'Fav',
      email_verified: true,
      updated_at: SQL_NOW,
    });
    const inChunk = (k: number) => batches[k]!.id as string;
    const favProduct = (
      await one('SELECT product_id FROM catalog_source_models WHERE batch_id=$1 LIMIT 1', [
        inChunk(1),
      ])
    ).product_id as string;
    await db.query('INSERT INTO favorites(id,user_id,product_id) VALUES($1,$2,$3)', [
      randomUUID(),
      userId,
      favProduct,
    ]);
    const anchor = await one(
      'SELECT sp.id AS source_id, sp.product_id FROM catalog_source_products sp WHERE sp.batch_id=$1 LIMIT 1',
      [inChunk(2)],
    );
    const attachBatch = randomUUID();
    await insert(db, 'catalog_import_batches', {
      id: attachBatch,
      kind: 'FAMILY_ATTACH',
      status: 'APPLIED',
      profile: 'e2e',
      tool_commit: MARK,
      plan_sha256: sha256('a'),
      upload_plan_sha256: sha256('a'),
      manifests_sha256: sha256('a'),
      registry_sha256: sha256('a'),
      report_sha256: sha256('a'),
      selection_sha256: sha256('a'),
      counts: JSON.stringify({}),
    });
    const sibling = `sib-${randomUUID()}`;
    const siblingAsset = `sib-asset-${randomUUID()}`;
    const anchorRow = await one(
      'SELECT vendor_id,category_id,width,depth,height,anchor_type FROM products WHERE id=$1',
      [anchor.product_id],
    );
    await insert(db, 'products', {
      id: sibling,
      kind: 'OBJECT',
      vendor_id: anchorRow.vendor_id,
      category_id: anchorRow.category_id,
      name: 'Sibling',
      slug: `sibling-${sibling}`,
      description: '',
      price: 100,
      currency: 'TRY',
      width: anchorRow.width,
      depth: anchorRow.depth,
      height: anchorRow.height,
      anchor_type: anchorRow.anchor_type,
      fixture_type: 'NONE',
      materials: [],
      colours: [],
      style_tags: [],
      status: 'ACTIVE',
      is_bundle: false,
      updated_at: SQL_NOW,
    });
    await insert(db, 'assets_3d', {
      id: siblingAsset,
      product_id: sibling,
      tier: 'TIER1_TEAM',
      source_format: 'GLB',
      raw_object_key: 'k',
      glb_object_key: 'k',
      glb_url: 'u',
      mobile_glb_url: 'u',
      triangle_count: 1,
      file_size: 1,
      bounds_width: 1,
      bounds_height: 1,
      bounds_depth: 1,
      height_map: JSON.stringify({}),
      version: 1,
      status: 'VALIDATED',
      is_current: true,
      updated_at: SQL_NOW,
    });
    await insert(db, 'catalog_source_models', {
      id: randomUUID(),
      batch_id: attachBatch,
      source_product_id: anchor.source_id,
      product_id: sibling,
      model_key: `abo:model:${sibling}`,
      upstream_item_id: null,
      asset_id: siblingAsset,
      category_slug: 'x',
      mount: 'floor',
      record_sha256: sha256('s'),
      private_name: null,
      licence: JSON.stringify({}),
      attribution: 'a',
      licence_id: 'l',
      licence_url: 'u',
      author: 'a',
      changes: 'c',
      photo_provenance: null,
      scale_evidence: 's',
      derivation: JSON.stringify({}),
    });

    const wave = waveOf(set);
    const out = await bulkKillSwitch(db, 'rollback', {
      target,
      yes: true,
      planSha256: wave.selectionSha256,
      wave,
    });
    expect(out.halted).toBe(true);
    const retained = out.batches.flatMap((b) => (b.result.retained as string[]) ?? []);
    expect(retained.sort()).toEqual([favProduct, anchor.product_id].sort());
    expect(await productsOf(set)).toBe(2);
    // the wave latch is set; the batches that retained something stay APPLIED, the others are ROLLED_BACK
    await expectCode(() => assertBulkNotHalted(db, wave), 'bulk_halted');
    const states = (await batchesOf(set)).map((b) => b.status);
    expect(states.filter((s) => s === 'APPLIED')).toHaveLength(2);
    // idempotent: a repeat finds the same two retained products and removes nothing else
    const again = await bulkKillSwitch(db, 'rollback', {
      target,
      yes: true,
      planSha256: wave.selectionSha256,
      wave,
    });
    expect(again.batches.flatMap((b) => (b.result.retained as string[]) ?? []).sort()).toEqual(
      retained.sort(),
    );
    expect(await productsOf(set)).toBe(2);
  });

  it('a conflicting slug is CONFLICT: the record is skipped, the rest is created', async () => {
    const set = makeSet('slug', 40, 12);
    const victim = [...set.records.values()][3]!;
    const anchorVendor = await one(
      'SELECT vendor_profile_id FROM catalog_import_vendors WHERE slug=$1',
      [VENDOR_SLUG],
    );
    const category = await one('SELECT id FROM categories WHERE slug=$1', [victim.categorySlug]);
    await insert(db, 'products', {
      id: `foreign-${randomUUID()}`,
      kind: 'OBJECT',
      vendor_id: anchorVendor.vendor_profile_id,
      category_id: category.id,
      name: 'Foreign',
      slug: victim.slug,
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
    const plan = await planOf(set);
    expect(plan.counts).toMatchObject({ CONFLICT: 1, CREATE: 39, BLOCK: 0 });
    expect(plan.records.find((r) => r.modelKey === victim.modelKey)).toMatchObject({
      class: 'CONFLICT',
      code: 'slug_taken',
    });
    const first = await applyBulk(db, applyInput(set, plan.planSha256, { maxChunks: 1 }));
    expect(first.counts.CONFLICT).toBe(1);
    const canary = (await batchesOf(set))[0]!;
    const rest = await applyBulk(
      db,
      applyInput(set, (await planOf(set)).planSha256, { afterCanary: canary.id }),
    );
    expect(rest.chunks.length).toBeGreaterThan(0);
    expect(await productsOf(set)).toBe(39);
  });

  it('a BLOCK (a live rule without the anchor) writes nothing, not even a batch row', async () => {
    const set = makeSet('block', 12, 6);
    const slug = [...set.records.values()][0]!.categorySlug;
    const original = await one(
      'SELECT category_id,allowed_anchors::text AS allowed,default_anchor::text AS def FROM category_placement_rules WHERE category_id=(SELECT id FROM categories WHERE slug=$1)',
      [slug],
    );
    await db.query(
      "UPDATE category_placement_rules SET allowed_anchors='{CEILING}',default_anchor='CEILING' WHERE category_id=$1",
      [original.category_id],
    );
    try {
      const plan = await planOf(set);
      expect(plan.counts.BLOCK).toBeGreaterThan(0);
      expect(plan.records.find((r) => r.code === 'placement_anchor_not_allowed')).toBeTruthy();
      await expectCode(
        () => applyBulk(db, applyInput(set, plan.planSha256, { maxChunks: 1 })),
        'plan_blocked',
      );
      expect(await productsOf(set)).toBe(0);
      expect(
        await n(
          "SELECT count(*) AS n FROM catalog_import_batches WHERE kind='BULK_ABO' AND selection_sha256=$1",
          [waveOf(set).selectionSha256],
        ),
      ).toBe(0);
    } finally {
      await db.query(
        'UPDATE category_placement_rules SET allowed_anchors=$2::"AnchorType"[],default_anchor=$3::"AnchorType" WHERE category_id=$1',
        [original.category_id, original.allowed, original.def],
      );
    }
  });

  it('two concurrent applies serialise on the advisory lock: the second gets plan_stale', async () => {
    const set = makeSet('race', 30, 10);
    const plan = await planOf(set);
    const other = await extraClient();
    const settled = await Promise.allSettled([
      applyBulk(db, applyInput(set, plan.planSha256, { maxChunks: 1 })),
      applyBulk(other, applyInput(set, plan.planSha256, { maxChunks: 1 })),
    ]);
    const ok = settled.filter((s) => s.status === 'fulfilled');
    const failed = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect((failed[0]!.reason as Error).message).toBe('plan_stale');
    expect((await batchesOf(set)).length).toBe(1);
    expect(await productsOf(set)).toBe(plan.chunks[0]!.products);
  });

  it('drift in chunk 2 aborts chunk 2 only; the earlier chunks stay committed', async () => {
    const set = makeSet('drift', 40, 8);
    const plan = await planOf(set);
    const canary = await applyBulk(db, applyInput(set, plan.planSha256, { maxChunks: 1 }));
    const next = await planOf(set);
    const chunk2 = new Set(
      next.records.filter((r) => r.chunk === 2).flatMap((r) => [r.objectKeys.primary]),
    );
    const victim = next.records.find((r) => r.chunk === 2)!;
    let interfered = false;
    const hook = async (input: { key: string; bytes: number }) => {
      // the first HEAD of chunk 2: an admin takes the slug of one of its products, committed before the chunk's transaction
      if (!interfered && chunk2.has(input.key)) {
        interfered = true;
        const vendor = await one(
          'SELECT vendor_profile_id FROM catalog_import_vendors WHERE slug=$1',
          [VENDOR_SLUG],
        );
        const category = await one('SELECT id FROM categories WHERE slug=$1', [
          victim.categorySlug,
        ]);
        await insert(db, 'products', {
          id: `drift-${randomUUID()}`,
          kind: 'OBJECT',
          vendor_id: vendor.vendor_profile_id,
          category_id: category.id,
          name: 'Taken',
          slug: victim.slug,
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
      }
      return { status: 200, bytes: input.bytes };
    };
    await expectCode(
      () =>
        applyBulk(
          db,
          applyInput(set, next.planSha256, {
            afterCanary: canary.chunks[0]!.batchId,
            verifyPublicObject: hook,
          }),
        ),
      'plan_stale',
    );
    expect(interfered).toBe(true);
    const batches = await batchesOf(set);
    expect(batches.map((b) => b.counts.chunk)).toEqual([0, 1]);
    expect(await productsOf(set)).toBe(plan.chunks[0]!.products + next.chunks[1]!.products);
  });

  it('a wave kill switch thrown while a run is going stops the next chunk (latch read inside the transaction), and reactivate restores', async () => {
    const set = makeSet('latch', 40, 8);
    const plan = await planOf(set);
    const canary = await applyBulk(db, applyInput(set, plan.planSha256, { maxChunks: 1 }));
    const next = await planOf(set);
    const chunk2 = new Set(
      next.records.filter((r) => r.chunk === 2).map((r) => r.objectKeys.primary),
    );
    const other = await extraClient();
    const wave = waveOf(set);
    let thrown = false;
    const hook = async (input: { key: string; bytes: number }) => {
      if (!thrown && chunk2.has(input.key)) {
        thrown = true;
        await bulkKillSwitch(other, 'deactivate', {
          target,
          yes: true,
          planSha256: wave.selectionSha256,
          wave,
        });
      }
      return { status: 200, bytes: input.bytes };
    };
    await expectCode(
      () =>
        applyBulk(
          db,
          applyInput(set, next.planSha256, {
            afterCanary: canary.chunks[0]!.batchId,
            verifyPublicObject: hook,
          }),
        ),
      'bulk_halted',
    );
    expect(thrown).toBe(true);
    expect((await batchesOf(set)).map((b) => b.counts.chunk)).toEqual([0, 1]);
    // the committed chunks are INACTIVE now; a new apply is refused while the latch is set
    expect(
      await n("SELECT count(*) AS n FROM products WHERE id=ANY($1::text[]) AND status='INACTIVE'", [
        [...set.records.values()].map((r) => r.ids.productId),
      ]),
    ).toBeGreaterThan(0);
    await expectCode(
      async () => applyBulk(db, applyInput(set, (await planOf(set)).planSha256, { maxChunks: 1 })),
      'bulk_halted',
    );
    const back = await bulkKillSwitch(db, 'reactivate', {
      target,
      yes: true,
      planSha256: wave.selectionSha256,
      wave,
    });
    expect(back.cleared).toBe(true);
    expect(
      await n("SELECT count(*) AS n FROM products WHERE id=ANY($1::text[]) AND status='INACTIVE'", [
        [...set.records.values()].map((r) => r.ids.productId),
      ]),
    ).toBe(0);
    await assertBulkNotHalted(db, wave);
    // per batch deactivate/reactivate do not touch the latch
    const one1 = (await batchesOf(set))[0]!;
    const planSha = (
      await one('SELECT plan_sha256 FROM catalog_import_batches WHERE id=$1', [one1.id])
    ).plan_sha256 as string;
    const d = await bulkKillSwitch(db, 'deactivate', {
      target,
      yes: true,
      planSha256: planSha,
      batchId: one1.id,
    });
    expect(d.halted).toBe(false);
    await assertBulkNotHalted(db, wave);
    const r = await bulkKillSwitch(db, 'reactivate', {
      target,
      yes: true,
      planSha256: planSha,
      batchId: one1.id,
    });
    expect(r.batches[0]!.result.changed).toBeGreaterThan(0);
    // wrong digests and unknown waves
    await expectCode(
      () =>
        bulkKillSwitch(db, 'deactivate', {
          target,
          yes: true,
          planSha256: sha256('x'),
          batchId: one1.id,
        }),
      'batch_mismatch',
    );
    await expectCode(
      () => bulkKillSwitch(db, 'deactivate', { target, yes: true, planSha256: sha256('x'), wave }),
      'batch_mismatch',
    );
    const unknown = { selectionSha256: sha256('nobody'), reportSha256: sha256('nobody') };
    await expectCode(
      () =>
        bulkKillSwitch(db, 'rollback', {
          target,
          yes: true,
          planSha256: unknown.selectionSha256,
          wave: unknown,
        }),
      'no_matching_batches',
    );
    await expectCode(
      () =>
        bulkKillSwitch(db, 'reactivate', {
          target,
          yes: true,
          planSha256: unknown.selectionSha256,
          wave: unknown,
        }),
      'no_matching_batches',
    );
  });

  it('after the canary every further chunk needs the acknowledgement, also one chunk at a time and when the canary has no CREATE work', async () => {
    // (a) repeated `--max-chunks 1` runs
    const set = makeSet('repeat', 30, 10);
    const first = await applyBulk(
      db,
      applyInput(set, (await planOf(set)).planSha256, { maxChunks: 1 }),
    );
    expect(first.chunks[0]).toMatchObject({ index: 0, canary: true });
    expect(first.chunks[0]!.ms).toBe(first.chunks[0]!.preflightMs + first.chunks[0]!.txMs);
    const second = await planOf(set);
    await expectCode(
      () => applyBulk(db, applyInput(set, second.planSha256, { maxChunks: 1 })),
      'canary_required',
    );
    await expectCode(
      () =>
        applyBulk(
          db,
          applyInput(set, second.planSha256, { maxChunks: 1, afterCanary: randomUUID() }),
        ),
      'canary_unacknowledged',
    );
    const ok = await applyBulk(
      db,
      applyInput(set, second.planSha256, { maxChunks: 1, afterCanary: first.chunks[0]!.batchId }),
    );
    expect(ok.chunks.map((c) => c.index)).toEqual([1]);
    // (b) a canary chunk whose records are all CONFLICT has no CREATE work: nothing of the wave may be applied without a committed canary
    const nocanary = makeSet('nocanary', 30, 10);
    const planned = await planOf(nocanary);
    const vendor = await one('SELECT vendor_profile_id FROM catalog_import_vendors WHERE slug=$1', [
      VENDOR_SLUG,
    ]);
    for (const r of planned.records.filter((x) => x.chunk === 0)) {
      const category = await one('SELECT id FROM categories WHERE slug=$1', [r.categorySlug]);
      await insert(db, 'products', {
        id: `occupied-${randomUUID()}`,
        kind: 'OBJECT',
        vendor_id: vendor.vendor_profile_id,
        category_id: category.id,
        name: 'Occupied',
        slug: r.slug,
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
    }
    const conflicted = await planOf(nocanary);
    expect(conflicted.counts.CONFLICT).toBe(planned.chunks[0]!.products);
    expect(conflicted.chunks[0]!.index).toBe(0);
    await expectCode(
      () => applyBulk(db, applyInput(nocanary, conflicted.planSha256, { maxChunks: 1 })),
      'canary_required',
    );
    expect(
      await n(
        "SELECT count(*) AS n FROM catalog_import_batches WHERE kind='BULK_ABO' AND selection_sha256=$1",
        [waveOf(nocanary).selectionSha256],
      ),
    ).toBe(0);
  });

  it('deactivate --wave on an empty wave still throws the latch (0 batches); rollback --wave and reactivate on nothing are no_matching_batches', async () => {
    const set = makeSet('empty', 12, 6);
    const wave = waveOf(set);
    const res = await bulkKillSwitch(db, 'deactivate', {
      target,
      yes: true,
      planSha256: wave.selectionSha256,
      wave,
    });
    expect(res).toMatchObject({ batches: [], halted: true });
    await expectCode(() => assertBulkNotHalted(db, wave), 'bulk_halted');
    // an apply is refused while the latch stands, and writes nothing
    const plan = await planOf(set);
    await expectCode(
      () => applyBulk(db, applyInput(set, plan.planSha256, { maxChunks: 1 })),
      'bulk_halted',
    );
    expect(await productsOf(set)).toBe(0);
    await expectCode(
      () =>
        bulkKillSwitch(db, 'rollback', {
          target,
          yes: true,
          planSha256: wave.selectionSha256,
          wave,
        }),
      'no_matching_batches',
    );
    // reactivate removes it even though there is no batch; a second reactivate has nothing to do
    const back = await bulkKillSwitch(db, 'reactivate', {
      target,
      yes: true,
      planSha256: wave.selectionSha256,
      wave,
    });
    expect(back).toMatchObject({ batches: [], cleared: true });
    await assertBulkNotHalted(db, wave);
    await expectCode(
      () =>
        bulkKillSwitch(db, 'reactivate', {
          target,
          yes: true,
          planSha256: wave.selectionSha256,
          wave,
        }),
      'no_matching_batches',
    );
    expect(
      (await applyBulk(db, applyInput(set, plan.planSha256, { maxChunks: 1 }))).chunks,
    ).toHaveLength(1);
  });
});
