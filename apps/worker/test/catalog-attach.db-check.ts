import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256 } from '@keyif/catalog-manifest';
import { planSeedImport, uuid5, verifySeedInputs } from '@keyif/catalog-manifest/seed-import';
import {
  attachFamilyId,
  attachProductId,
  planFamilyAttach,
  type AttachMemberSource,
  type FamilyAttachPlan,
} from '@keyif/catalog-manifest/family-attach';
import {
  SYN_INPUTS,
  synthAttach,
  synthFamily,
  type SynthFamily,
  type SynthFamilySpec,
} from '../../../packages/catalog-manifest/src/testing/attach-synthetic';
import { seedScenario } from '../../../packages/catalog-manifest/src/testing/seed-synthetic';
import { embeddedAttachData, familySortOrder } from '@keyif/catalog-manifest/family-attach';
import { apply as applySeed, insert, SQL_NOW } from '../src/catalog-import/apply.js';
import { applyAttach, planAttach, type AttachPlanBase } from '../src/catalog-import/attach.js';
import { attachScope, attachSnapshot } from '../src/catalog-import/attach-snapshot.js';
import type { AttachSet } from '../src/catalog-import/attach-inputs.js';
import { attachBatchesOf, rollbackAttach } from '../src/catalog-import/attach-rollback.js';
import { run } from '../src/catalog-import/cli.js';
import { resolveProfile } from '../src/catalog-import/profile.js';
import { snapshot as seedSnapshot, snapshotScope } from '../src/catalog-import/snapshot.js';
import { connectTarget } from '../src/catalog-import/target.js';
import { startFakeS3, type FakeS3 } from './support/fake-s3.js';

/**
 * CV2-05v-6c DB-check. Runs only through test/run-catalog-attach.cjs (reviewed runner: keyif_catalog_e2e, a loopback fake S3, no
 * network). Every row it writes is either named by a deterministic synthetic id or carries the batch marker `MARK` in `tool_commit`;
 * `purgeAll()` removes exactly those, and the run ends with a whole-database fingerprint comparison.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;
const MARK = '6cdb00c';
const BUCKET = 'keyif-catalog';
const VENDOR_ID = 'syn-vendor-0001';
const VENDOR_USER = 'syn-vendor-user-0001';
const LOCK_KEY = "hashtext('cv2-05v-6c-db-check')";

let db: pg.Client;
let target: ReturnType<typeof resolveProfile>;
let fake: FakeS3;
let initial: Record<string, string>;
/** Rows this run creates outside the importer (foreign products, favourites), for `purgeAll()`. */
const extra = { products: [] as string[], favorites: [] as string[], designs: [] as string[] };

const env = (): Record<string, string | undefined> => ({
  ...process.env,
  S3_ENDPOINT: fake.url,
  S3_BUCKET: BUCKET,
  ASSET_PUBLIC_URL: `${fake.url}/${BUCKET}`,
  S3_ACCESS_KEY_ID: 'fake',
  S3_SECRET_ACCESS_KEY: 'fake',
  S3_REGION: 'auto',
  GIT_SHA: MARK,
});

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
const one = async (sql: string, args: unknown[] = []) => (await db.query(sql, args)).rows[0];
const n = async (sql: string, args: unknown[] = []) => Number((await one(sql, args)).n);

/* ----------------------------------------------------------------- purge */

/** Removes exactly the rows this run created (children first); never a whole table. */
async function purgeAll() {
  await db.query('BEGIN');
  try {
    const batches = (
      await db.query('SELECT id FROM catalog_import_batches WHERE tool_commit=$1', [MARK])
    ).rows.map((r) => r.id as string);
    const models = (
      await db.query(
        'SELECT id,product_id FROM catalog_source_models WHERE batch_id=ANY($1::text[])',
        [batches],
      )
    ).rows;
    const sourceProducts = (
      await db.query(
        'SELECT id,product_id FROM catalog_source_products WHERE batch_id=ANY($1::text[])',
        [batches],
      )
    ).rows;
    const productIds = [
      ...new Set([
        ...models.map((r) => r.product_id as string),
        ...sourceProducts.map((r) => r.product_id as string),
        ...extra.products,
      ]),
    ];
    const families = (
      await db.query(
        'SELECT DISTINCT family_id FROM product_family_members WHERE product_id=ANY($1::text[]) UNION SELECT family_id FROM catalog_source_families WHERE batch_id=ANY($2::text[])',
        [productIds, batches],
      )
    ).rows.map((r) => r.family_id as string);
    await db.query('DELETE FROM designs WHERE id=ANY($1::text[])', [extra.designs]);
    await db.query('DELETE FROM favorites WHERE id=ANY($1::text[])', [extra.favorites]);
    await db.query('DELETE FROM catalog_source_images WHERE source_model_id=ANY($1::text[])', [
      models.map((r) => r.id),
    ]);
    await db.query('DELETE FROM catalog_source_models WHERE batch_id=ANY($1::text[])', [batches]);
    await db.query('DELETE FROM catalog_source_families WHERE batch_id=ANY($1::text[])', [batches]);
    await db.query(
      'DELETE FROM product_family_members WHERE product_id=ANY($1::text[]) OR family_id=ANY($2::text[])',
      [productIds, families],
    );
    await db.query('DELETE FROM product_families WHERE id=ANY($1::text[])', [families]);
    await db.query('DELETE FROM catalog_source_products WHERE batch_id=ANY($1::text[])', [batches]);
    await db.query('DELETE FROM product_images WHERE product_id=ANY($1::text[])', [productIds]);
    await db.query('DELETE FROM assets_3d WHERE product_id=ANY($1::text[])', [productIds]);
    await db.query('DELETE FROM products WHERE id=ANY($1::text[])', [productIds]);
    const bound = (
      await db.query(
        'SELECT id,vendor_profile_id,user_id FROM catalog_import_vendors WHERE batch_id=ANY($1::text[])',
        [batches],
      )
    ).rows;
    await db.query('DELETE FROM catalog_import_vendors WHERE batch_id=ANY($1::text[])', [batches]);
    await db.query('DELETE FROM vendor_members WHERE vendor_id=ANY($1::text[])', [
      bound.map((r) => r.vendor_profile_id),
    ]);
    await db.query('DELETE FROM vendor_profiles WHERE id=ANY($1::text[])', [
      bound.map((r) => r.vendor_profile_id),
    ]);
    await db.query('DELETE FROM users WHERE id=ANY($1::text[])', [bound.map((r) => r.user_id)]);
    await db.query('DELETE FROM catalog_import_batches WHERE ref_batch_id=ANY($1::text[])', [
      batches,
    ]);
    await db.query('DELETE FROM catalog_import_batches WHERE id=ANY($1::text[])', [batches]);
    await db.query('DELETE FROM vendor_profiles WHERE id=$1', [VENDOR_ID]);
    await db.query('DELETE FROM users WHERE id=$1', [VENDOR_USER]);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
  extra.products.length = extra.favorites.length = extra.designs.length = 0;
  fake.objects.clear();
  fake.log.length = 0;
}

/* -------------------------------------------------------------- scenario */

interface Scenario {
  base: AttachPlanBase;
  families: SynthFamily[];
  set: AttachSet;
  files: Map<string, Buffer>;
}
const heightMap = { n: 1, min: [0], max: [0.5] };
const blobOf = (label: string) => ({
  sha256: sha256(Buffer.from(label)),
  bytes: Buffer.from(label).length,
});

/** A synthetic wave-2 input whose files are real bytes (their sha256 and size are the sources'), and its anchors are NOT yet in the database. */
function scenario(
  specs: readonly SynthFamilySpec[],
  patch?: (base: AttachPlanBase) => AttachPlanBase,
): Scenario {
  const synth = synthAttach(specs);
  const files = new Map<string, Buffer>();
  const blob = (label: string) => {
    const bytes = Buffer.from(label);
    const hash = sha256(bytes);
    files.set(hash, bytes);
    return { sha256: hash, bytes: bytes.length };
  };
  const members = synth.input.members.map((m): AttachMemberSource => ({
    ...m,
    primary: { ...m.primary, ...blob(`glb:${m.modelKey}`) },
    mobile: blob(`mobile:${m.modelKey}`),
    images: m.images.map((image, k) => ({ ...image, ...blob(`image:${m.modelKey}:${k}`) })),
  }));
  let base: AttachPlanBase = {
    inputs: synth.input.inputs,
    families: synth.input.families,
    members,
    labels: synth.input.labels,
    defaults: synth.input.defaults,
    roles: synth.input.roles,
  };
  if (patch) base = patch(base);
  const siblings = new Set(base.families.flatMap((f) => f.members.filter((m) => m !== f.anchor)));
  const staged = Object.fromEntries(
    base.members
      .filter((m) => siblings.has(m.modelKey))
      .map((m) => [m.modelKey, { heightMap, mobile: m.mobile! }]),
  );
  const set: AttachSet = {
    base,
    staged,
    bytesOf: async (object) => {
      const bytes = files.get(object.sha256);
      if (!bytes) throw new Error('bundle_file_missing');
      return bytes;
    },
  };
  return { base, families: synth.families, set, files };
}

/** The importer vendor (user, profile) the synthetic anchors belong to. */
async function ensureVendor() {
  if (await n('SELECT count(*) AS n FROM vendor_profiles WHERE id=$1', [VENDOR_ID])) return;
  const planId = (await one("SELECT id FROM plan_definitions WHERE code='vendor_free'")).id;
  await insert(db, 'users', {
    id: VENDOR_USER,
    email: 'syn-vendor-0001@renoda.invalid',
    password_hash: 'x',
    role: 'VENDOR_USER',
    name: 'syn',
    email_verified: true,
    updated_at: SQL_NOW,
  });
  await insert(db, 'vendor_profiles', {
    id: VENDOR_ID,
    user_id: VENDOR_USER,
    company_name: 'Synthetic ABO',
    slug: 'syn-vendor-0001',
    tax_id: 'syn-vendor-0001',
    description: '',
    status: 'APPROVED',
    plan_id: planId,
    contact_prefs: '{}',
    updated_at: SQL_NOW,
  });
}
const ANCHOR_TYPE = {
  floor: 'FLOOR',
  wall: 'WALL',
  ceiling: 'CEILING',
  surface: 'SURFACE',
} as const;

/** Inserts the anchor of a synthetic family the way wave 1 / the seed would have (product, asset, source product, anchor model). */
async function insertAnchor(f: SynthFamily, set: AttachSet, batchId: string) {
  const anchor = set.base.members.find((m) => m.modelKey === f.family.anchor)!;
  const category = (await one('SELECT id FROM categories WHERE slug=$1', [f.category])).id;
  const productId = f.anchorProductId;
  await insert(db, 'products', {
    id: productId,
    kind: 'OBJECT',
    vendor_id: VENDOR_ID,
    category_id: category,
    name: f.name,
    slug: `anchor-${f.family.productKey.slice(-12)}`,
    description: '',
    price: 1000,
    currency: 'TRY',
    width: anchor.dimensions.width,
    depth: anchor.dimensions.depth,
    height: anchor.dimensions.height,
    anchor_type: ANCHOR_TYPE[anchor.mount],
    fixture_type: 'NONE',
    materials: [],
    colours: [],
    style_tags: [],
    status: 'ACTIVE',
    is_bundle: false,
    updated_at: SQL_NOW,
  });
  const assetId = uuid5(`${f.family.anchor}:asset:1`);
  await insert(db, 'assets_3d', {
    id: assetId,
    product_id: productId,
    tier: 'TIER1_TEAM',
    source_format: 'GLB',
    raw_object_key: `products/${productId}/assets/${assetId}.glb`,
    glb_object_key: `products/${productId}/assets/${assetId}.glb`,
    glb_url: `${fake.url}/${BUCKET}/products/${productId}/assets/${assetId}.glb`,
    mobile_glb_url: `${fake.url}/${BUCKET}/products/${productId}/assets/${assetId}.mobile.glb`,
    triangle_count: 1200,
    file_size: 1000,
    bounds_width: 0.8,
    bounds_height: 0.6,
    bounds_depth: 0.5,
    height_map: JSON.stringify(heightMap),
    version: 1,
    status: 'VALIDATED',
    is_current: true,
    updated_at: SQL_NOW,
  });
  const sourceId = uuid5(`source:${f.family.productKey}`);
  await insert(db, 'catalog_source_products', {
    id: sourceId,
    batch_id: batchId,
    source: 'abo',
    product_key: f.family.productKey,
    product_id: productId,
    family_original_key: null,
  });
  await insert(db, 'catalog_source_models', {
    id: uuid5(`source:${f.family.anchor}`),
    batch_id: batchId,
    source_product_id: sourceId,
    product_id: productId,
    model_key: f.family.anchor,
    upstream_item_id: anchor.upstreamItemId,
    asset_id: assetId,
    category_slug: anchor.categorySlug,
    mount: anchor.mount,
    record_sha256: anchor.recordSha256,
    private_name: null,
    licence: JSON.stringify(anchor.licence),
    attribution: anchor.licence.model.attribution,
    licence_id: anchor.licence.model.id,
    licence_url: anchor.licence.model.termsUrl,
    author: anchor.licence.model.author,
    changes: anchor.licence.model.changes,
    photo_provenance: null,
    scale_evidence: anchor.scaleEvidence,
    derivation: JSON.stringify({ mobile: anchor.mobile }),
  });
}
async function insertAnchorBatch() {
  const id = randomUUID();
  const hash = sha256(`anchors-${id}`);
  await insert(db, 'catalog_import_batches', {
    id,
    kind: 'BULK_ABO',
    status: 'APPLIED',
    profile: 'e2e',
    tool_commit: MARK,
    plan_sha256: hash,
    upload_plan_sha256: hash,
    manifests_sha256: hash,
    registry_sha256: hash,
    report_sha256: hash,
    selection_sha256: hash,
    metadata_sha256: null,
    counts: '{}',
    ref_batch_id: null,
  });
  return id;
}
/** Purges, then seeds the anchors of `sc` (all of them unless `skip` says a family is not imported yet). */
async function seedAnchors(
  sc: Scenario,
  skip: (f: SynthFamily, i: number) => boolean = () => false,
) {
  await purgeAll();
  await ensureVendor();
  const batch = await insertAnchorBatch();
  for (const [i, f] of sc.families.entries()) if (!skip(f, i)) await insertAnchor(f, sc.set, batch);
}

/** Runs the importer CLI (capturing its JSON lines). */
async function cli(
  args: string[],
  set: AttachSet | undefined,
  extraEnv: Record<string, string> = {},
) {
  const lines: Loose[] = [];
  const log = console.log;
  console.log = (text: string) => {
    try {
      lines.push(JSON.parse(text));
    } catch {
      /* ignore */
    }
  };
  try {
    const code = await run(
      [args[0]!, '--kind', 'attach', ...args.slice(1)],
      { ...env(), ...extraEnv },
      { attachSet: set },
    );
    return { code, lines, last: lines[lines.length - 1]! };
  } finally {
    console.log = log;
  }
}
const common = ['--profile', 'e2e'];
const ack = (digest: string) => ['--plan-sha256', digest, '--ack', digest.slice(0, 12), '--yes'];

const approve = async (sc: Scenario, maxChunks?: number) => {
  const plan = await planAttach(db, sc.base);
  const result = await applyAttach(db, {
    base: sc.base,
    target,
    planSha256: plan.planSha256,
    yes: true,
    toolCommit: MARK,
    staged: sc.set.staged,
    verifyPublicObject: async (input) => ({ status: 200, bytes: input.bytes }),
    maxChunks,
  });
  return { plan, result };
};

/** Seeded and new families in a mix of axes and mounts: 4 seeded (a mount-differing sibling, a size family, a photo-chip family), 3 new. 12 siblings in all (8 + 4). */
const MIX: SynthFamilySpec[] = [
  { members: 3, wave: 'seeded' },
  { members: 2, wave: 'seeded', category: 'both', siblingMounts: ['wall'] },
  { members: 4, wave: 'seeded', axis: 'COLOUR_SIZE', scale: [1.2, 1.4, 1.6] },
  { members: 3, wave: 'seeded', chips: [0, 1] },
  { members: 2, wave: 'new', category: 'wall' },
  { members: 2, wave: 'new' },
  { members: 3, wave: 'new', category: 'wall' },
];

async function upload(sc: Scenario, plan: FamilyAttachPlan) {
  return cli(['upload', ...common, '--upload-plan-sha256', plan.uploadPlanSha256, '--yes'], sc.set);
}
async function visibleStandalone(sc: Scenario) {
  const ids = sc.families.flatMap((f) => f.members.map((m) => attachProductId(m.modelKey)));
  return n(
    `SELECT count(*) AS n FROM products p WHERE p.id=ANY($1::text[]) AND p.status='ACTIVE' AND p.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM product_family_members m WHERE m.product_id=p.id)`,
    [ids],
  );
}

describe('CV2-05v-6c attach DB-check', () => {
  beforeAll(async () => {
    if (process.env.CV2_05V6C_DB_REVIEWED !== '1') throw new Error('Reviewed runner required');
    fake = await startFakeS3(BUCKET);
    target = resolveProfile(env(), 'e2e');
    db = await connectTarget(target);
    expect((await db.query('SELECT current_database() AS name')).rows[0].name).toBe(
      'keyif_catalog_e2e',
    );
    expect((await db.query(`SELECT pg_try_advisory_lock(${LOCK_KEY}) AS got`)).rows[0].got).toBe(
      true,
    );
    expect(
      await n('SELECT count(*) AS n FROM catalog_import_batches WHERE tool_commit=$1', [MARK]),
    ).toBe(0);
    initial = await fingerprints();
  });
  afterAll(async () => {
    if (db) {
      await purgeAll();
      const after = await fingerprints();
      await db.query(`SELECT pg_advisory_unlock(${LOCK_KEY})`);
      await db.end();
      expect(after).toEqual(initial);
    }
    await fake?.close();
  });

  /* ------------------------------------------------------ attachSnapshot */

  describe('attachSnapshot fills AttachSnapshot exactly', () => {
    it('reads the unbound, bound, family and collision facts of the database', async () => {
      const sc = scenario(MIX);
      await seedAnchors(sc, (_f, i) => i === 6); // family 7: wave 1 has not imported its anchor
      const scope = attachScope(sc.base.families);
      const snap = await attachSnapshot(db, false, scope);
      const f0 = sc.families[0]!;
      const row = snap.families[f0.family.productKey]!;
      expect(row.sourceProductId).toBe(uuid5(`source:${f0.family.productKey}`));
      expect(row.anchorModelKeys).toEqual([f0.family.anchor]);
      expect(row.anchor).toEqual({
        productId: f0.anchorProductId,
        status: 'ACTIVE',
        deleted: false,
        takenDown: false,
        vendorId: VENDOR_ID,
        vendorStatus: 'APPROVED',
        kind: 'OBJECT',
        isBundle: false,
        categorySlug: f0.category,
        name: f0.name,
      });
      expect(row.family).toBeNull();
      // an unbound family has no entry at all
      expect(snap.families[sc.families[6]!.family.productKey]).toBeUndefined();
      expect(snap.vendorFreePlan).toBe(true);
      expect(snap.categories.sehpa).toEqual({ leaf: true, active: true });
      expect(snap.placementRules.sehpa).toEqual(['FLOOR']);
      // only the anchors are bound models; nothing is created yet
      expect(Object.keys(snap.boundModels).sort()).toEqual(
        sc.families
          .slice(0, 6)
          .map((f) => f.family.anchor)
          .sort(),
      );
      expect(snap.productIds).toEqual([]);
      expect(snap.familyIds).toEqual([]);
    });

    it('sees family rows with every member, bound siblings, and the ids / slugs / family ids a created row could collide with', async () => {
      const sc = scenario(MIX);
      await seedAnchors(sc);
      await approve(sc, 1);
      const snap = await attachSnapshot(db, false, attachScope(sc.base.families));
      const f0 = sc.families[0]!;
      const row = snap.families[f0.family.productKey]!;
      expect(row.family!.familyId).toBe(attachFamilyId(f0.family.productKey));
      expect(row.family!.vendorId).toBe(VENDOR_ID);
      expect(row.family!.members.map((m) => [m.productId, m.sortOrder, m.isDefault])).toEqual([
        [f0.anchorProductId, 0, true],
        ...f0.members.slice(1).map((m) => [attachProductId(m.modelKey), expect.any(Number), false]),
      ]);
      // a bound sibling: provenance under the anchor's source product key, its own product
      const sibling = f0.members[1]!;
      expect(snap.boundModels[sibling.modelKey]).toEqual({
        sourceProductKey: f0.family.productKey,
        productId: attachProductId(sibling.modelKey),
        recordSha256: sc.base.members.find((m) => m.modelKey === sibling.modelKey)!.recordSha256,
      });
      // the anchor models stay the ONLY anchor models of their key (a sibling model is not an anchor model)
      expect(row.anchorModelKeys).toEqual([f0.family.anchor]);
      expect(snap.productIds).toContain(attachProductId(sibling.modelKey));
      expect(snap.familyIds).toContain(attachFamilyId(f0.family.productKey));
      expect(snap.productSlugs.length).toBeGreaterThan(0);
    });

    it('turns database states into the documented planner classes', async () => {
      const sc = scenario([
        { members: 2 },
        { members: 2 },
        { members: 2 },
        { members: 2 },
        { members: 2 },
        { members: 2 },
      ]);
      await seedAnchors(sc, (_f, i) => i === 5);
      const id = (i: number) => sc.families[i]!.anchorProductId;
      await db.query("UPDATE products SET status='INACTIVE' WHERE id=$1", [id(0)]);
      await db.query('UPDATE products SET taken_down_at=now() WHERE id=$1', [id(1)]);
      await db.query('UPDATE products SET deleted_at=now() WHERE id=$1', [id(2)]);
      await db.query('UPDATE products SET is_bundle=true WHERE id=$1', [id(3)]);
      await db
        .query("UPDATE vendor_profiles SET status='SUSPENDED' WHERE id=$1", [VENDOR_ID])
        .catch(() => undefined);
      const plan = await planAttach(db, sc.base);
      const codes = plan.families.map((f) => f.members[0]!.code);
      // vendor suspension (when allowed) makes every bound family `anchor_withdrawn`; otherwise the per-product states show
      const suspended =
        (await one('SELECT status FROM vendor_profiles WHERE id=$1', [VENDOR_ID])).status ===
        'SUSPENDED';
      await db.query("UPDATE vendor_profiles SET status='APPROVED' WHERE id=$1", [VENDOR_ID]);
      const plan2 = await planAttach(db, sc.base);
      const byKey = (p: FamilyAttachPlan, i: number) =>
        p.families.find((f) => f.productKey === sc.families[i]!.family.productKey)!.members[0]!
          .code;
      expect([0, 1, 2, 3, 4, 5].map((i) => byKey(plan2, i))).toEqual([
        'anchor_inactive',
        'anchor_withdrawn',
        'anchor_withdrawn',
        'anchor_not_object',
        null,
        'family_not_bound',
      ]);
      if (suspended)
        expect(codes.every((c) => c === 'anchor_withdrawn' || c === 'family_not_bound')).toBe(true);
    });

    it('collisions: an unrelated product with a sibling id or slug suffix, and a family id taken, are CONFLICTs; a foreign family row is read whole', async () => {
      const sc = scenario([{ members: 3 }, { members: 2 }, { members: 2 }]);
      await seedAnchors(sc);
      const [f0, f1, f2] = sc.families as [SynthFamily, SynthFamily, SynthFamily];
      const category = (await one("SELECT id FROM categories WHERE slug='sehpa'")).id;
      const foreign = async (id: string, slug: string) => {
        extra.products.push(id);
        await insert(db, 'products', {
          id,
          kind: 'OBJECT',
          vendor_id: VENDOR_ID,
          category_id: category,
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
      };
      // 1. a product holding the deterministic id of f0's first sibling
      await foreign(attachProductId(f0.members[1]!.modelKey), `foreign-${randomUUID()}`);
      // 2. a product whose slug is exactly the one f1's sibling would get
      const probe = planFamilyAttach({
        ...sc.base,
        snapshot: await attachSnapshot(db, false, attachScope(sc.base.families)),
      });
      const slug = probe.families.find((f) => f.productKey === f1.family.productKey)!.members[0]!
        .desired!.slug;
      await foreign(randomUUID(), slug);
      // 3. a family row that already holds f2's deterministic id (not linked to the anchor)
      await insert(db, 'product_families', {
        id: attachFamilyId(f2.family.productKey),
        vendor_id: VENDOR_ID,
      });
      extra.products.push(); // (family rows are removed with the catalog_source_families cleanup below)
      try {
        const plan = await planAttach(db, sc.base);
        const code = (f: SynthFamily, i = 0) =>
          plan.families.find((p) => p.productKey === f.family.productKey)!.members[i]!;
        expect([code(f0).class, code(f0).code]).toEqual(['CONFLICT', 'id_taken']);
        expect([code(f1).class, code(f1).code]).toEqual(['CONFLICT', 'slug_taken']);
        expect([code(f2).class, code(f2).code]).toEqual(['CONFLICT', 'family_id_taken']);
      } finally {
        await db.query('DELETE FROM product_families WHERE id=$1', [
          attachFamilyId(f2.family.productKey),
        ]);
      }
    });
  });

  /* ------------------------------------------------- plan, upload, apply */

  describe('plan, upload, canary and rest', () => {
    it('plan --kind attach prints counts, chunks and the G-R1 figures without writing', async () => {
      const sc = scenario(MIX);
      await seedAnchors(sc);
      const before = await fingerprints();
      const r = await cli(['plan', ...common], sc.set);
      expect(r.code).toBe(0);
      expect(r.last.counts.families.ATTACH).toBe(7);
      expect(r.last.counts.members.CREATE).toBe(12);
      expect(r.last.objects).toBe(r.last.counts.members.CREATE * 4);
      expect(r.last.chunks.map((c: Loose) => [c.wave, c.canary])).toEqual([
        ['seeded', true],
        ['new', false],
      ]);
      expect(r.last.canary.covered).toEqual(expect.arrayContaining(['mountDiffers', 'photo']));
      expect(await fingerprints()).toEqual(before);
    });

    it('upload puts the plan objects with If-None-Match, a rerun uploads nothing, and a different object at a key stops', async () => {
      const sc = scenario(MIX);
      await seedAnchors(sc);
      const plan = await planAttach(db, sc.base);
      const first = await upload(sc, plan);
      expect(first.code).toBe(0);
      expect(first.last).toMatchObject({
        objects: plan.uploadPlan.length,
        uploaded: plan.uploadPlan.length,
        equal: 0,
      });
      const keys = plan.uploadPlan.map((o) => `${BUCKET}/${o.key}`).sort();
      expect([...fake.objects.keys()].sort()).toEqual(plan.uploadPlan.map((o) => o.key).sort());
      expect(keys.length).toBe(plan.uploadPlan.length);
      const again = await upload(sc, plan);
      expect(again.last).toMatchObject({ uploaded: 0, equal: plan.uploadPlan.length });
      // a different object at a key: STOP, nothing replaced
      const key = plan.uploadPlan[0]!.key;
      fake.objects.get(key)!.body = Buffer.from('other');
      await expect(upload(sc, plan)).rejects.toThrow('object_exists_different');
      // the wrong digest is refused before any object is read
      await expect(
        cli(['upload', ...common, '--upload-plan-sha256', sha256('x'), '--yes'], sc.set),
      ).rejects.toThrow('upload_plan_mismatch');
    });

    it('canary --max-chunks 1 writes exactly chunk 0; the remaining chunk needs a re-approved digest; the anchors are byte-identical', async () => {
      const sc = scenario(MIX);
      await seedAnchors(sc);
      const plan = await planAttach(db, sc.base);
      await upload(sc, plan);
      const anchorIds = sc.families.map((f) => f.anchorProductId);
      const anchorSql =
        "SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text,'[]')) AS h FROM products t WHERE t.id=ANY($1::text[])";
      const anchorBefore = (await one(anchorSql, [anchorIds])).h;
      const sourcesBefore = await one(
        "SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text,'[]')) AS h FROM catalog_source_products t WHERE t.batch_id IN (SELECT batch_id FROM catalog_source_products WHERE product_id=ANY($1::text[]))",
        [anchorIds],
      );
      const canary = await cli(
        ['apply', ...common, ...ack(plan.planSha256), '--max-chunks', '1'],
        sc.set,
      );
      expect(canary.code).toBe(0);
      expect(canary.last.chunks).toHaveLength(1);
      expect(canary.last.remainingChunks).toBe(1);
      const created = canary.last.chunks[0].created as number;
      expect(created).toBe(plan.chunks[0]!.created);
      const seeded = sc.families.slice(0, 4);
      const siblingIds = seeded.flatMap((f) =>
        f.members.slice(1).map((m) => attachProductId(m.modelKey)),
      );
      expect(
        await n('SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])', [siblingIds]),
      ).toBe(siblingIds.length);
      expect(
        await n(
          "SELECT count(*) AS n FROM assets_3d WHERE product_id=ANY($1::text[]) AND status='VALIDATED' AND is_current",
          [siblingIds],
        ),
      ).toBe(siblingIds.length);
      expect(
        await n('SELECT count(*) AS n FROM product_images WHERE product_id=ANY($1::text[])', [
          siblingIds,
        ]),
      ).toBe(siblingIds.length * 2);
      expect(
        await n(
          'SELECT count(*) AS n FROM catalog_source_models WHERE product_id=ANY($1::text[])',
          [siblingIds],
        ),
      ).toBe(siblingIds.length);
      expect(
        await n(
          'SELECT count(*) AS n FROM catalog_source_images i JOIN catalog_source_models m ON m.id=i.source_model_id WHERE m.product_id=ANY($1::text[])',
          [siblingIds],
        ),
      ).toBe(siblingIds.length * 2);
      expect(
        await n('SELECT count(*) AS n FROM product_families WHERE id=ANY($1::text[])', [
          seeded.map((f) => attachFamilyId(f.family.productKey)),
        ]),
      ).toBe(4);
      expect(
        await n('SELECT count(*) AS n FROM catalog_source_families WHERE batch_id=$1', [
          canary.last.chunks[0].batchId,
        ]),
      ).toBe(4);
      // the wave-2 family is not touched: chunk 1 families have nothing
      const rest = sc.families.slice(4);
      expect(
        await n('SELECT count(*) AS n FROM product_families WHERE id=ANY($1::text[])', [
          rest.map((f) => attachFamilyId(f.family.productKey)),
        ]),
      ).toBe(0);
      // batch row
      const b = await one('SELECT * FROM catalog_import_batches WHERE id=$1', [
        canary.last.chunks[0].batchId,
      ]);
      expect(b).toMatchObject({
        kind: 'FAMILY_ATTACH',
        status: 'APPLIED',
        profile: 'e2e',
        tool_commit: MARK,
        plan_sha256: plan.planSha256,
        upload_plan_sha256: plan.uploadPlanSha256,
        selection_sha256: SYN_INPUTS.selectionR4FamiliesSha256,
      });
      expect(b.counts).toMatchObject({
        wave: 'seeded',
        CREATE: created,
        chunk: { index: 0, of: 2, families: 4, created },
      });
      // anchors: no UPDATE of any existing row (full-row fingerprints), anchor membership written as default / sort order 0
      expect((await one(anchorSql, [anchorIds])).h).toBe(anchorBefore);
      expect(
        (
          await one(
            "SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text,'[]')) AS h FROM catalog_source_products t WHERE t.batch_id IN (SELECT batch_id FROM catalog_source_products WHERE product_id=ANY($1::text[]))",
            [anchorIds],
          )
        ).h,
      ).toBe(sourcesBefore.h);
      expect(
        await n(
          'SELECT count(*) AS n FROM product_family_members WHERE product_id=ANY($1::text[]) AND is_default AND sort_order=0',
          [seeded.map((f) => f.anchorProductId)],
        ),
      ).toBe(4);
      // created siblings are moderated and ACTIVE, copy the anchor's vendor and category, and carry a membership
      const s0 = await one(
        'SELECT p.*, c.slug AS category FROM products p JOIN categories c ON c.id=p.category_id WHERE p.id=$1',
        [siblingIds[0]],
      );
      expect(s0).toMatchObject({
        status: 'ACTIVE',
        vendor_id: VENDOR_ID,
        kind: 'OBJECT',
        is_bundle: false,
        category: seeded[0]!.category,
      });
      expect(s0.moderated_version).toBe(s0.content_version);
      // the old digest is stale after the canary (the plan changed), so the rest needs a new approval
      await expect(cli(['apply', ...common, ...ack(plan.planSha256)], sc.set)).rejects.toThrow(
        'plan_stale',
      );
      const resume = await cli(['plan', ...common], sc.set);
      expect(resume.last.canary.alreadyRun).toBe(true);
      expect(resume.last.counts.members.NOOP).toBe(siblingIds.length);
      const rest2 = await cli(['apply', ...common, ...ack(resume.last.planSha256)], sc.set);
      expect(rest2.code).toBe(0);
      expect(rest2.last.chunks.map((c: Loose) => c.wave)).toEqual(['new']);
      expect(rest2.last.remainingChunks).toBe(0);
    });

    it('report --kind attach is ok after the canary and after the rest, and finds drift', async () => {
      const sc = scenario(MIX);
      await seedAnchors(sc);
      const plan = await planAttach(db, sc.base);
      await upload(sc, plan);
      const empty = await cli(['report', ...common], sc.set);
      expect(empty.code).toBe(2);
      expect(empty.last.problems).toContain('nothing_attached');
      await cli(['apply', ...common, ...ack(plan.planSha256), '--max-chunks', '1'], sc.set);
      const canary = await cli(['report', ...common, '--sample', '5'], sc.set);
      expect(canary.code).toBe(0);
      expect(canary.last).toMatchObject({
        ok: true,
        problems: [],
        families: { applied: 4, pending: 3 },
        members: { attached: 8, pending: 4 },
      });
      expect(canary.last.publicSample).toEqual({ requested: 5, ok: 5, failed: 0 });
      expect(canary.last.objects).toEqual({ checked: 32, equal: 32, missing: 0, different: 0 });
      expect(canary.last.perFamily.every((x: Loose) => x.members >= 2)).toBe(true);
      const resume = await planAttach(db, sc.base);
      await cli(['apply', ...common, ...ack(resume.planSha256)], sc.set);
      const done = await cli(['report', ...common, '--sample', '5'], sc.set);
      expect(done.last).toMatchObject({
        ok: true,
        problems: [],
        families: { applied: 7, pending: 0 },
        members: { attached: 12, pending: 0 },
      });
      // drift the report must see: a label edit, an inactive sibling, a missing object
      const victim = attachProductId(sc.families[0]!.members[1]!.modelKey);
      await db.query("UPDATE product_family_members SET label='Elle degisti' WHERE product_id=$1", [
        victim,
      ]);
      await db.query("UPDATE products SET status='INACTIVE' WHERE id=$1", [victim]);
      fake.objects.delete(plan.uploadPlan[0]!.key);
      const bad = await cli(['report', ...common], sc.set);
      expect(bad.code).toBe(2);
      expect(bad.last.problems).toEqual(
        expect.arrayContaining([
          `membership:${sc.families[0]!.members[1]!.modelKey}`,
          `not_active:${sc.families[0]!.members[1]!.modelKey}`,
          'objects_not_equal',
        ]),
      );
    });

    it('a rerun is idempotent: every member NOOP, no chunk, no batch row, nothing written', async () => {
      const sc = scenario(MIX);
      await seedAnchors(sc);
      await approve(sc);
      const resume = await planAttach(db, sc.base);
      expect(resume.counts.members).toMatchObject({ CREATE: 0, NOOP: 12 });
      expect(resume.chunks).toEqual([]);
      expect(resume.uploadPlan).toEqual([]);
      const before = await fingerprints();
      const batches = await n(
        'SELECT count(*) AS n FROM catalog_import_batches WHERE tool_commit=$1',
        [MARK],
      );
      const again = await cli(['apply', ...common, ...ack(resume.planSha256)], sc.set);
      expect(again.code).toBe(0);
      expect(again.last.chunks).toEqual([]);
      expect(await fingerprints()).toEqual(before);
      expect(
        await n('SELECT count(*) AS n FROM catalog_import_batches WHERE tool_commit=$1', [MARK]),
      ).toBe(batches);
    });

    it('the seed importer is unaffected by attached siblings: its snapshot sees anchor models only', async () => {
      const sc = scenario(MIX);
      await seedAnchors(sc);
      await approve(sc);
      const snap = await seedSnapshot(db, false);
      const siblingKeys = sc.families.flatMap((f) => f.members.slice(1).map((m) => m.modelKey));
      for (const key of siblingKeys) expect(snap.boundModels[key]).toBeUndefined();
      for (const f of sc.families) expect(snap.boundModels[f.family.anchor]).toBeDefined();
    });

    it('refusals: no --yes, a stale digest, a BLOCK or CONFLICT in the plan, missing stage data', async () => {
      const sc = scenario(MIX);
      await seedAnchors(sc);
      const plan = await planAttach(db, sc.base);
      const common2 = {
        base: sc.base,
        target,
        toolCommit: MARK,
        staged: sc.set.staged,
        verifyPublicObject: async (i: { bytes: number }) => ({ status: 200, bytes: i.bytes }),
      };
      await expect(
        applyAttach(db, { ...common2, planSha256: plan.planSha256, yes: false }),
      ).rejects.toThrow('mutation_ack_required');
      await expect(
        applyAttach(db, { ...common2, planSha256: sha256('other'), yes: true }),
      ).rejects.toThrow('plan_stale');
      await expect(
        applyAttach(db, { ...common2, planSha256: plan.planSha256, yes: true, maxChunks: 0 }),
      ).rejects.toThrow('invalid_arguments');
      const { [sc.families[0]!.members[1]!.modelKey]: _gone, ...fewer } = sc.set.staged;
      await expect(
        applyAttach(db, { ...common2, staged: fewer, planSha256: plan.planSha256, yes: true }),
      ).rejects.toThrow('stage_required');
      const noVerifier = { ...common2, verifyPublicObject: undefined };
      await expect(
        applyAttach(db, { ...noVerifier, planSha256: plan.planSha256, yes: true }),
      ).rejects.toThrow('public_object_preflight_unavailable');
      // a BLOCK (a mount the role table forbids) is exit 2 and blocks apply
      const blocked = scenario(MIX, (b) => ({
        ...b,
        roles: { ...b.roles, 'kutu-sepet': { ...b.roles['kutu-sepet']!, mounts: ['floor'] } },
      }));
      const blockPlan = await planAttach(db, blocked.base);
      expect(blockPlan.counts.codes['BLOCK:placement_anchor_not_allowed']).toBe(1);
      await expect(
        applyAttach(db, {
          ...common2,
          base: blocked.base,
          staged: blocked.set.staged,
          planSha256: blockPlan.planSha256,
          yes: true,
        }),
      ).rejects.toThrow('plan_blocked');
      // a CONFLICT (member_changed) blocks the whole run
      const first = await approve(sc, 1);
      expect(first.result.chunks).toHaveLength(1);
      const changed = scenario(MIX, (b) => ({
        ...b,
        members: b.members.map((m) =>
          m.modelKey === sc.families[0]!.members[1]!.modelKey
            ? { ...m, recordSha256: sha256('changed') }
            : m,
        ),
      }));
      const conflictPlan = await planAttach(db, changed.base);
      expect(conflictPlan.counts.codes['CONFLICT:member_changed']).toBe(1);
      await expect(
        applyAttach(db, {
          ...common2,
          base: changed.base,
          staged: changed.set.staged,
          planSha256: conflictPlan.planSha256,
          yes: true,
        }),
      ).rejects.toThrow('plan_conflict');
      expect((await cli(['plan', ...common], changed.set)).code).toBe(3);
    });
  });

  /* ----------------------------------------------- B3 / drift / crash */

  describe('per-chunk object HEAD and drift', () => {
    it('B3: a missing mobile GLB of the SECOND chunk stops before any write of that chunk; the first chunk stays', async () => {
      const sc = scenario(MIX);
      await seedAnchors(sc);
      const plan = await planAttach(db, sc.base);
      await upload(sc, plan);
      const victim = plan.families
        .find((f) => f.chunk === 1)!
        .members.find((m) => m.class === 'CREATE')!;
      fake.objects.delete(victim.desired!.objectKeys.mobile);
      await expect(cli(['apply', ...common, ...ack(plan.planSha256)], sc.set)).rejects.toThrow(
        'public_object_preflight_failed',
      );
      const seeded = plan.families
        .filter((f) => f.chunk === 0)
        .flatMap((f) => f.members.map((m) => m.productId));
      const rest = plan.families
        .filter((f) => f.chunk === 1)
        .flatMap((f) => f.members.map((m) => m.productId));
      expect(await n('SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])', [seeded])).toBe(
        seeded.length,
      );
      expect(await n('SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])', [rest])).toBe(
        0,
      );
      expect(
        await n('SELECT count(*) AS n FROM product_families WHERE id=ANY($1::text[])', [
          plan.families.filter((f) => f.chunk === 1).map((f) => f.familyId),
        ]),
      ).toBe(0);
    });

    it('B3: a wrong length or a non-200 status is a miss too, and nothing is written at all when chunk 0 fails', async () => {
      const sc = scenario(MIX);
      await seedAnchors(sc);
      const plan = await planAttach(db, sc.base);
      await upload(sc, plan);
      const victim = plan.families
        .find((f) => f.chunk === 0)!
        .members.find((m) => m.class === 'CREATE')!;
      const key = victim.desired!.objectKeys.primary;
      const keep = fake.objects.get(key)!.body;
      fake.objects.get(key)!.body = Buffer.concat([keep, Buffer.from('x')]);
      const before = await fingerprints();
      await expect(cli(['apply', ...common, ...ack(plan.planSha256)], sc.set)).rejects.toThrow(
        'public_object_preflight_failed',
      );
      expect(await fingerprints()).toEqual(before);
      fake.objects.get(key)!.body = keep;
      fake.options.publicStatus = 403;
      await expect(cli(['apply', ...common, ...ack(plan.planSha256)], sc.set)).rejects.toThrow(
        'public_object_preflight_failed',
      );
      fake.options.publicStatus = 0;
      expect(await fingerprints()).toEqual(before);
    });

    it('a change of the database between chunks aborts the next chunk with plan_stale and no write; earlier chunks stay committed', async () => {
      const sc = scenario(MIX);
      await seedAnchors(sc);
      const plan = await planAttach(db, sc.base);
      const second = plan.families.find((f) => f.chunk === 1)!;
      let calls = 0;
      const verify = async (input: { key: string; bytes: number }) => {
        // the first chunk's HEADs come first; the first HEAD of chunk 1 is where the anchor of a chunk-1 family is renamed
        calls++;
        if (input.key.includes(second.members.find((m) => m.class === 'CREATE')!.productId))
          await db.query("UPDATE products SET status='INACTIVE' WHERE id=$1", [
            second.anchorProductId,
          ]);
        return { status: 200, bytes: input.bytes };
      };
      await expect(
        applyAttach(db, {
          base: sc.base,
          target,
          planSha256: plan.planSha256,
          yes: true,
          toolCommit: MARK,
          staged: sc.set.staged,
          verifyPublicObject: verify,
        }),
      ).rejects.toThrow('plan_stale');
      expect(calls).toBeGreaterThan(0);
      expect(
        await n(
          "SELECT count(*) AS n FROM catalog_import_batches WHERE kind='FAMILY_ATTACH' AND tool_commit=$1",
          [MARK],
        ),
      ).toBe(1);
      const chunk1 = plan.families
        .filter((f) => f.chunk === 1)
        .flatMap((f) => f.members.map((m) => m.productId));
      expect(await n('SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])', [chunk1])).toBe(
        0,
      );
    });

    it('a crash inside a chunk leaves nothing of it (one transaction), and the resume plan carries the rest', async () => {
      const sc = scenario(MIX);
      await seedAnchors(sc);
      const plan = await planAttach(db, sc.base);
      // a staged record that breaks the 3rd insert of the second chunk is not possible without touching the code; break the DB instead:
      // a product with the id of one chunk-1 sibling appears after the early plan was approved (a concurrent writer)
      const second = plan.families.find((f) => f.chunk === 1)!;
      const victim = second.members.find((m) => m.class === 'CREATE')!;
      const category = (await one("SELECT id FROM categories WHERE slug='sehpa'")).id;
      let injected = false;
      const verify = async (input: { key: string; bytes: number }) => {
        if (!injected && input.key.includes(victim.productId)) {
          injected = true;
          extra.products.push(victim.productId);
          await insert(db, 'products', {
            id: victim.productId,
            kind: 'OBJECT',
            vendor_id: VENDOR_ID,
            category_id: category,
            name: 'late',
            slug: `late-${randomUUID()}`,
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
      await expect(
        applyAttach(db, {
          base: sc.base,
          target,
          planSha256: plan.planSha256,
          yes: true,
          toolCommit: MARK,
          staged: sc.set.staged,
          verifyPublicObject: verify,
        }),
      ).rejects.toThrow('plan_stale');
      const resume = await planAttach(db, sc.base);
      expect(resume.counts.codes['CONFLICT:id_taken']).toBe(1);
      expect(resume.canary.alreadyRun).toBe(true);
    });

    it('concurrent applies are safe: the advisory lock serialises them and the loser sees plan_stale', async () => {
      const sc = scenario(MIX);
      await seedAnchors(sc);
      const plan = await planAttach(db, sc.base);
      const other = await connectTarget(target);
      try {
        const input = (
          verify: (i: { bytes: number }) => Promise<{ status: number; bytes: number }>,
        ) => ({
          base: sc.base,
          target,
          planSha256: plan.planSha256,
          yes: true,
          toolCommit: MARK,
          staged: sc.set.staged,
          verifyPublicObject: verify,
        });
        const ok = async (i: { bytes: number }) => ({ status: 200, bytes: i.bytes });
        const results = await Promise.allSettled([
          applyAttach(db, input(ok)),
          applyAttach(other, input(ok)),
        ]);
        const fulfilled = results.filter((r) => r.status === 'fulfilled');
        expect(fulfilled.length).toBeGreaterThanOrEqual(1);
        for (const r of results)
          if (r.status === 'rejected')
            expect(String(r.reason.message)).toMatch(/plan_stale|unique|duplicate|23505/);
        // whatever happened, every sibling exists once
        const all = sc.families.flatMap((f) =>
          f.members.slice(1).map((m) => attachProductId(m.modelKey)),
        );
        expect(await n('SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])', [all])).toBe(
          all.length,
        );
      } finally {
        await other.end();
      }
    });
  });

  /* ----------------------------------------- a real seed import first */

  describe('anchors from the real seed importer', () => {
    it('attaches siblings to an anchor the SEED apply created; the seed plan stays all NOOP and the anchor row is untouched', async () => {
      await purgeAll();
      const s = seedScenario();
      const verified = verifySeedInputs(s.bytes, s.pins, s.data);
      const derivedMobile = Object.fromEntries(
        verified.selected
          .filter((x) => x.mobilePending)
          .map((x) => [x.modelKey, { sha256: 'd'.repeat(64), bytes: 1234 }]),
      );
      const staged = Object.fromEntries(
        verified.selected.map((x) => [
          x.modelKey,
          {
            heightMap,
            mobile: derivedMobile[x.modelKey] ?? { sha256: 'd'.repeat(64), bytes: 1234 },
          },
        ]),
      );
      const seedInput = async () => {
        const plan = {
          verified,
          imageFormats: s.imageFormats,
          derivedMobile,
          snapshot: await seedSnapshot(db, false, snapshotScope(verified)),
        };
        return {
          plan,
          target,
          planSha256: planSeedImport(plan).planSha256,
          yes: true,
          toolCommit: MARK,
          staged,
          verifyPublicObject: async (i: { bytes: number }) => ({ status: 200, bytes: i.bytes }),
        };
      };
      const seeded = await applySeed(db, await seedInput());
      expect(seeded.batchId).not.toBeNull();
      // the family around the seeded ABO model: the anchor's facts are the seeded record's, two synthetic siblings follow
      const anchor = verified.selected.find((x) => x.record.source === 'abo')!;
      const donor = synthFamily(90, { members: 3 });
      const anchorKey = anchor.modelKey;
      const keys = [anchorKey, 'abo:model:SEEDSIB01', 'abo:model:SEEDSIB02'];
      const order = familySortOrder(anchorKey, keys);
      const sources = donor.members.map((m, i): AttachMemberSource => ({
        ...m,
        modelKey: keys[i]!,
        modelId: keys[i]!.slice('abo:model:'.length),
        productKey: anchor.productKey,
        categorySlug: anchor.record.categorySlug,
        mount: anchor.record.mount,
        dimensions: anchor.record.dimensions!,
        primary: { ...m.primary, ...blobOf(`seed-glb:${keys[i]}`) },
        mobile: blobOf(`seed-mobile:${keys[i]}`),
        images: m.images.map((im, k) => ({ ...im, ...blobOf(`seed-image:${keys[i]}:${k}`) })),
      }));
      const reviewed = embeddedAttachData();
      const labelOf = (key: string, label: string, colourHex: string) => ({
        modelKey: key,
        label,
        axis: 'COLOUR' as const,
        colourHex,
        facetToken: null,
        materialKeys: [],
        sortOrder: order.get(key)!,
        photoChip: false,
        held: false,
      });
      const base: AttachPlanBase = {
        inputs: SYN_INPUTS,
        families: [
          {
            productKey: anchor.productKey,
            anchor: anchorKey,
            members: [...keys].sort(),
            wave: 'seeded',
          },
        ],
        members: sources,
        labels: {
          schemaVersion: 1,
          revision: 'synthetic',
          derivation: { familiesSha256: SYN_INPUTS.selectionR4FamiliesSha256 },
          families: [
            {
              productKey: anchor.productKey,
              members: [
                labelOf(anchorKey, 'Beyaz', '#f5f5f5'),
                labelOf(keys[1]!, 'Siyah', '#111111'),
                labelOf(keys[2]!, 'Gri', '#808080'),
              ],
            },
          ],
        },
        defaults: reviewed.defaults,
        roles: reviewed.roles,
      };
      const siblingStaged = Object.fromEntries(
        sources.slice(1).map((m) => [m.modelKey, { heightMap, mobile: m.mobile! }]),
      );
      const anchorSql = 'SELECT md5(to_jsonb(p)::text) AS h FROM products p WHERE p.id=$1';
      const anchorBefore = (await one(anchorSql, [anchor.ids.productId])).h;
      const plan = await planAttach(db, base);
      expect(plan.counts.members.CREATE).toBe(2);
      expect(plan.counts.families.ATTACH).toBe(1);
      const result = await applyAttach(db, {
        base,
        target,
        planSha256: plan.planSha256,
        yes: true,
        toolCommit: MARK,
        staged: siblingStaged,
        verifyPublicObject: async (i) => ({ status: 200, bytes: i.bytes }),
      });
      expect(result.chunks).toHaveLength(1);
      // the family: the seeded anchor is the default member, the siblings follow, the anchor row is byte-identical
      const rows = (
        await db.query(
          'SELECT product_id,label,is_default,sort_order FROM product_family_members WHERE family_id=$1 ORDER BY sort_order',
          [attachFamilyId(anchor.productKey)],
        )
      ).rows;
      expect(rows).toHaveLength(3);
      expect(rows[0]).toMatchObject({
        product_id: anchor.ids.productId,
        label: 'Beyaz',
        is_default: true,
        sort_order: 0,
      });
      expect((await one(anchorSql, [anchor.ids.productId])).h).toBe(anchorBefore);
      // the SEED planner still sees only its own models: everything NOOP, no family_has_unseen_child
      const again = planSeedImport({ ...(await seedInput()).plan });
      expect(again.counts).toMatchObject({ CREATE: 0, CONFLICT: 0, BLOCK: 0 });
      expect(again.counts.NOOP).toBe(verified.selected.length);
      // a repeated attach plan is all NOOP and the seed credits join (model.product_id) holds: one model per member
      const resume = await planAttach(db, base);
      expect(resume.counts.members).toMatchObject({ CREATE: 0, NOOP: 2 });
      expect(
        await n(
          'SELECT count(*) AS n FROM catalog_source_models WHERE source_product_id=(SELECT id FROM catalog_source_products WHERE product_id=$1)',
          [anchor.ids.productId],
        ),
      ).toBe(3);
    });
  });

  /* ------------------------------------------------------- kill switch */

  describe('kill switch and rollback', () => {
    async function applied() {
      const sc = scenario(MIX);
      await seedAnchors(sc);
      const plan = await planAttach(db, sc.base);
      await approve(sc, 1);
      const resume = await planAttach(db, sc.base);
      await approve(sc);
      const batches = await attachBatchesOf(db, SYN_INPUTS.selectionR4FamiliesSha256);
      expect(batches.map((b) => b.wave).sort()).toEqual(['new', 'seeded']);
      return { sc, plan, resume, batches };
    }
    const siblingStatus = async (sc: Scenario, wave: 'seeded' | 'new') =>
      (
        await db.query('SELECT p.status FROM products p WHERE p.id=ANY($1::text[])', [
          sc.families
            .filter((f) => f.family.wave === wave)
            .flatMap((f) => f.members.slice(1).map((m) => attachProductId(m.modelKey))),
        ])
      ).rows.map((r) => r.status as string);
    const anchorsStatus = async (sc: Scenario) =>
      (
        await db.query('SELECT DISTINCT status FROM products WHERE id=ANY($1::text[])', [
          sc.families.map((f) => f.anchorProductId),
        ])
      ).rows.map((r) => r.status);

    it('deactivate / reactivate by --wave touch only that sub-wave; anchors, families and memberships stay', async () => {
      const { sc } = await applied();
      const memberCount = await n(
        'SELECT count(*) AS n FROM product_family_members WHERE family_id=ANY($1::text[])',
        [sc.families.map((f) => attachFamilyId(f.family.productKey))],
      );
      const digest = SYN_INPUTS.selectionR4FamiliesSha256;
      const d = await cli(['deactivate', ...common, ...ack(digest), '--wave', 'new'], undefined);
      expect(d.code).toBe(0);
      expect(d.last.batches).toHaveLength(1);
      expect(d.last.batches[0].wave).toBe('new');
      expect(new Set(await siblingStatus(sc, 'new'))).toEqual(new Set(['INACTIVE']));
      expect(new Set(await siblingStatus(sc, 'seeded'))).toEqual(new Set(['ACTIVE']));
      expect(await anchorsStatus(sc)).toEqual(['ACTIVE']);
      expect(
        await n(
          'SELECT count(*) AS n FROM product_family_members WHERE family_id=ANY($1::text[])',
          [sc.families.map((f) => attachFamilyId(f.family.productKey))],
        ),
      ).toBe(memberCount);
      // idempotent
      const again = await cli(
        ['deactivate', ...common, ...ack(digest), '--wave', 'new'],
        undefined,
      );
      expect(again.last.batches[0].result.changed).toBe(0);
      // no wave: every batch, newest first
      const all = await cli(['deactivate', ...common, ...ack(digest)], undefined);
      expect(all.last.batches).toHaveLength(2);
      expect(
        new Set([...(await siblingStatus(sc, 'new')), ...(await siblingStatus(sc, 'seeded'))]),
      ).toEqual(new Set(['INACTIVE']));
      // content versions are restored (a status flip is not a content edit)
      const moderated = await n(
        'SELECT count(*) AS n FROM products WHERE id=ANY($1::text[]) AND moderated_version=content_version',
        [sc.families.flatMap((f) => f.members.slice(1).map((m) => attachProductId(m.modelKey)))],
      );
      expect(moderated).toBe(12);
      const r = await cli(['reactivate', ...common, ...ack(digest), '--wave', 'seeded'], undefined);
      expect(r.code).toBe(0);
      expect(new Set(await siblingStatus(sc, 'seeded'))).toEqual(new Set(['ACTIVE']));
      expect(new Set(await siblingStatus(sc, 'new'))).toEqual(new Set(['INACTIVE']));
      await cli(['reactivate', ...common, ...ack(digest)], undefined);
      expect(
        new Set([...(await siblingStatus(sc, 'new')), ...(await siblingStatus(sc, 'seeded'))]),
      ).toEqual(new Set(['ACTIVE']));
    });

    it('a single batch needs its own digest; --wave cannot be combined with --batch; an unknown wave or kind is refused', async () => {
      const { batches } = await applied();
      const b = batches[0]!;
      await expect(
        cli(
          ['deactivate', ...common, ...ack(b.planSha256), '--batch', b.id, '--wave', 'new'],
          undefined,
        ),
      ).rejects.toThrow('invalid_arguments');
      await expect(
        cli(['deactivate', ...common, ...ack(sha256('wrong')), '--batch', b.id], undefined),
      ).rejects.toThrow('batch_mismatch');
      await expect(
        cli(
          ['deactivate', ...common, ...ack(SYN_INPUTS.selectionR4FamiliesSha256), '--wave', 'both'],
          undefined,
        ),
      ).rejects.toThrow('invalid_arguments');
      await expect(run(['plan', '--kind', 'other', ...common], env(), {})).rejects.toThrow(
        'invalid_arguments',
      );
      const ok = await cli(
        ['deactivate', ...common, ...ack(b.planSha256), '--batch', b.id],
        undefined,
      );
      expect(ok.code).toBe(0);
      expect(ok.last.batches).toHaveLength(1);
    });

    it('rollback without a prior deactivate: removes owned rows in FK order, retains a referenced sibling as a standalone INACTIVE product, leaves zero visible standalone cards (A3)', async () => {
      const { sc } = await applied();
      const f = sc.families[2]!; // 4 members: anchor + 3 siblings, all in the seeded sub-wave
      const [s1, s2] = [
        attachProductId(f.members[1]!.modelKey),
        attachProductId(f.members[2]!.modelKey),
      ];
      // s1: a favourite references it; s2: a saved design's scene mentions it
      const fav = randomUUID();
      extra.favorites.push(fav);
      await insert(db, 'favorites', { id: fav, user_id: VENDOR_USER, product_id: s1 }).catch(
        async () => {
          // the favourites table may carry more NOT NULL columns; fall back to an INSERT built from the schema
          await db.query('INSERT INTO favorites(id,user_id,product_id) VALUES($1,$2,$3)', [
            fav,
            VENDOR_USER,
            s1,
          ]);
        },
      );
      const roomId = randomUUID();
      const designId = randomUUID();
      extra.designs.push(designId);
      await db.query(
        "INSERT INTO rooms(id,name,source,floor_polygon,ceiling_height,document,updated_at) VALUES($1,'cv2 6c','CONFIGURATOR_RECT','[[0,0],[4,0],[4,4],[0,4]]',3,'{}',(now() AT TIME ZONE 'UTC'))",
        [roomId],
      );
      await db.query(
        "INSERT INTO designs(id,user_id,room_id,name,scene,updated_at) VALUES($1,$2,$3,'cv2 6c',$4,(now() AT TIME ZONE 'UTC'))",
        [designId, VENDOR_USER, roomId, JSON.stringify({ items: [{ productId: s2 }] })],
      );
      try {
        const seeded = (
          await attachBatchesOf(db, SYN_INPUTS.selectionR4FamiliesSha256, 'seeded')
        )[0]!;
        const before = await one(
          'SELECT content_version, content_updated_at FROM products WHERE id=$1',
          [s1],
        );
        const r = await cli(
          ['rollback', ...common, ...ack(seeded.planSha256), '--batch', seeded.id],
          undefined,
        );
        expect(r.code).toBe(3); // a retained sibling is a partial rollback
        const result = r.last.batches[0].result;
        expect(result.retained.sort()).toEqual([s1, s2].sort());
        expect(result.removed).toHaveLength(8 - 2);
        // the retained siblings: INACTIVE, no membership, model row stays, content version untouched, listed in the batch counts
        for (const id of [s1, s2]) {
          const row = await one('SELECT status FROM products WHERE id=$1', [id]);
          expect(row.status).toBe('INACTIVE');
          expect(
            await n('SELECT count(*) AS n FROM product_family_members WHERE product_id=$1', [id]),
          ).toBe(0);
          expect(
            await n('SELECT count(*) AS n FROM catalog_source_models WHERE product_id=$1', [id]),
          ).toBe(1);
          expect(
            await n(
              'SELECT count(*) AS n FROM catalog_source_images i JOIN catalog_source_models m ON m.id=i.source_model_id WHERE m.product_id=$1',
              [id],
            ),
          ).toBe(2);
        }
        const after = await one(
          'SELECT content_version, content_updated_at FROM products WHERE id=$1',
          [s1],
        );
        expect(after).toEqual(before);
        const b = await one('SELECT status, counts FROM catalog_import_batches WHERE id=$1', [
          seeded.id,
        ]);
        expect(b.status).toBe('APPLIED');
        expect(b.counts.rollback.retained.sort()).toEqual([s1, s2].sort());
        // zero visible standalone cards, anchors untouched, the removed siblings are gone
        expect(await visibleStandalone(sc)).toBe(0);
        expect(
          new Set(
            (
              await db.query('SELECT status FROM products WHERE id=ANY($1::text[])', [
                sc.families.map((x) => x.anchorProductId),
              ])
            ).rows.map((x) => x.status),
          ),
        ).toEqual(new Set(['ACTIVE']));
        const removedId = attachProductId(sc.families[0]!.members[1]!.modelKey);
        expect(await n('SELECT count(*) AS n FROM products WHERE id=$1', [removedId])).toBe(0);
        // families that lost every sibling are gone with their provenance row, the one with a retained sibling keeps its anchor membership
        expect(
          await n('SELECT count(*) AS n FROM product_families WHERE id=ANY($1::text[])', [
            sc.families.slice(0, 2).map((x) => attachFamilyId(x.family.productKey)),
          ]),
        ).toBe(0);
        expect(
          await n(
            'SELECT count(*) AS n FROM catalog_source_families WHERE family_id=ANY($1::text[])',
            [sc.families.slice(0, 2).map((x) => attachFamilyId(x.family.productKey))],
          ),
        ).toBe(0);
        // zero-member families never remain
        expect(
          await n(
            'SELECT count(*) AS n FROM product_families f WHERE NOT EXISTS (SELECT 1 FROM product_family_members m WHERE m.family_id=f.id) AND f.id=ANY($1::text[])',
            [sc.families.map((x) => attachFamilyId(x.family.productKey))],
          ),
        ).toBe(0);
        // a repeat while the references stand: the same outcome, still APPLIED; once they are gone the retained siblings are removed
        const repeat = await cli(
          ['rollback', ...common, ...ack(seeded.planSha256), '--batch', seeded.id],
          undefined,
        );
        expect(repeat.last.batches[0].result.retained.sort()).toEqual([s1, s2].sort());
        await db.query('DELETE FROM favorites WHERE id=$1', [fav]);
        await db.query('DELETE FROM designs WHERE id=$1', [designId]);
        await db.query('DELETE FROM rooms WHERE id=$1', [roomId]);
        const last = await cli(
          ['rollback', ...common, ...ack(seeded.planSha256), '--batch', seeded.id],
          undefined,
        );
        expect(last.code).toBe(0);
        expect(last.last.batches[0].result.removed.sort()).toEqual([s1, s2].sort());
        expect(
          (await one('SELECT status FROM catalog_import_batches WHERE id=$1', [seeded.id])).status,
        ).toBe('ROLLED_BACK');
        expect(
          await n('SELECT count(*) AS n FROM product_families WHERE id=$1', [
            attachFamilyId(f.family.productKey),
          ]),
        ).toBe(0);
        const noop = await cli(
          ['rollback', ...common, ...ack(seeded.planSha256), '--batch', seeded.id],
          undefined,
        );
        expect(noop.last.batches[0].result.noop).toBe(true);
      } finally {
        await db.query('DELETE FROM favorites WHERE id=$1', [fav]);
        await db.query('DELETE FROM designs WHERE id=$1', [designId]);
        await db.query('DELETE FROM rooms WHERE id=$1', [roomId]);
      }
    });

    it('reactivate never revives a sibling that a partial rollback retained (it would be a standalone duplicate card)', async () => {
      const { sc } = await applied();
      const f = sc.families[2]!;
      const kept = attachProductId(f.members[1]!.modelKey);
      const fav = randomUUID();
      extra.favorites.push(fav);
      await db.query('INSERT INTO favorites(id,user_id,product_id) VALUES($1,$2,$3)', [
        fav,
        VENDOR_USER,
        kept,
      ]);
      const seeded = (
        await attachBatchesOf(db, SYN_INPUTS.selectionR4FamiliesSha256, 'seeded')
      )[0]!;
      await cli(
        ['deactivate', ...common, ...ack(seeded.planSha256), '--batch', seeded.id],
        undefined,
      );
      const r = await cli(
        ['rollback', ...common, ...ack(seeded.planSha256), '--batch', seeded.id],
        undefined,
      );
      expect(r.code).toBe(3);
      const back = await cli(
        ['reactivate', ...common, ...ack(seeded.planSha256), '--batch', seeded.id],
        undefined,
      );
      expect(back.code).toBe(0);
      expect((await one('SELECT status FROM products WHERE id=$1', [kept])).status).toBe(
        'INACTIVE',
      );
      expect(await visibleStandalone(sc)).toBe(0);
    });

    it('wave-level rollback undoes only the chosen sub-wave and is idempotent; the anchors survive', async () => {
      const { sc } = await applied();
      const digest = SYN_INPUTS.selectionR4FamiliesSha256;
      const r = await cli(['rollback', ...common, ...ack(digest), '--wave', 'new'], undefined);
      expect(r.code).toBe(0);
      expect(r.last.batches).toHaveLength(1);
      const fresh = sc.families.filter((f) => f.family.wave === 'new');
      const seeded = sc.families.filter((f) => f.family.wave === 'seeded');
      expect(
        await n('SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])', [
          fresh.flatMap((f) => f.members.slice(1).map((m) => attachProductId(m.modelKey))),
        ]),
      ).toBe(0);
      expect(
        await n('SELECT count(*) AS n FROM product_families WHERE id=ANY($1::text[])', [
          fresh.map((f) => attachFamilyId(f.family.productKey)),
        ]),
      ).toBe(0);
      expect(
        await n('SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])', [
          seeded.flatMap((f) => f.members.slice(1).map((m) => attachProductId(m.modelKey))),
        ]),
      ).toBe(8);
      expect(
        await n('SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])', [
          fresh.map((f) => f.anchorProductId),
        ]),
      ).toBe(3);
      expect(
        (await cli(['rollback', ...common, ...ack(digest), '--wave', 'new'], undefined)).last
          .batches,
      ).toEqual([]);
      const rest = await cli(['rollback', ...common, ...ack(digest)], undefined);
      expect(rest.last.batches).toHaveLength(1);
      expect(
        await n(
          'SELECT count(*) AS n FROM catalog_source_models WHERE model_key LIKE $1 AND product_id<>(SELECT product_id FROM catalog_source_products p WHERE p.id=source_product_id)',
          ['abo:model:S%'],
        ),
      ).toBe(0);
      // after the rollback the anchors can be attached again (the plan is a fresh CREATE)
      const again = await planAttach(db, sc.base);
      expect(again.counts.members.CREATE).toBe(12);
    });

    it('a later batch cleans up a family whose creating batch is already rolled back; a family of an active batch is kept', async () => {
      const full = scenario([{ members: 3, wave: 'new' }]);
      const first = scenario([{ members: 3, wave: 'new' }], (b) => ({
        ...b,
        families: b.families.map((f) => ({ ...f, members: f.members.slice(0, 2) })),
      }));
      await seedAnchors(full);
      const x = await approve(first); // batch X creates the family with the first sibling only
      const y = await approve(full); // batch Y adds the second sibling to the same family
      const [bx, by] = await Promise.all(
        [x, y].map(
          async (_, i) =>
            (
              await db.query(
                "SELECT id,plan_sha256 FROM catalog_import_batches WHERE kind='FAMILY_ATTACH' AND tool_commit=$1 ORDER BY created_at",
                [MARK],
              )
            ).rows[i],
        ),
      );
      const familyId = attachFamilyId(full.families[0]!.family.productKey);
      expect(x.result.chunks).toHaveLength(1);
      expect(y.result.chunks).toHaveLength(1);
      // rolling back Y first: the family belongs to the active batch X and keeps its sibling
      await rollbackAttach(db, { batchId: by.id, planSha256: by.plan_sha256, yes: true, target });
      expect(
        await n('SELECT count(*) AS n FROM product_family_members WHERE family_id=$1', [familyId]),
      ).toBe(2);
      // re-attach Y's sibling, roll back X first: Y's sibling keeps the family alive (creator rolled back)
      const y2 = await approve(full);
      expect(y2.result.chunks).toHaveLength(1);
      await rollbackAttach(db, { batchId: bx.id, planSha256: bx.plan_sha256, yes: true, target });
      expect(
        await n('SELECT count(*) AS n FROM product_family_members WHERE family_id=$1', [familyId]),
      ).toBe(2);
      expect(
        (await one('SELECT status FROM catalog_import_batches WHERE id=$1', [bx.id])).status,
      ).toBe('ROLLED_BACK');
      const b2 = (
        await db.query(
          "SELECT id,plan_sha256 FROM catalog_import_batches WHERE kind='FAMILY_ATTACH' AND tool_commit=$1 AND status='APPLIED'",
          [MARK],
        )
      ).rows[0];
      await rollbackAttach(db, { batchId: b2.id, planSha256: b2.plan_sha256, yes: true, target });
      expect(await n('SELECT count(*) AS n FROM product_families WHERE id=$1', [familyId])).toBe(0);
      expect(
        await n('SELECT count(*) AS n FROM catalog_source_families WHERE family_id=$1', [familyId]),
      ).toBe(0);
    });

    it('the seed importer rollback keeps an anchor that has siblings (retain rule) and kinds do not mix', async () => {
      const { sc, batches } = await applied();
      const b = batches[0]!;
      await expect(
        (await import('../src/catalog-import/rollback.js')).rollback(db, {
          batchId: b.id,
          planSha256: b.planSha256,
          yes: true,
          target,
        }),
      ).rejects.toThrow('batch_mismatch');
      expect(
        await n('SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])', [
          sc.families.map((f) => f.anchorProductId),
        ]),
      ).toBe(7);
    });
  });
});
