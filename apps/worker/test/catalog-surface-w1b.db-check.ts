import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sha256 } from '@keyif/catalog-manifest';
import {
  computeSurfaceSetPin,
  loadSurfaceSet,
  serializeSurfaceSet,
  surfaceIds,
  surfaceUploadPlan,
  surfaceUploadPlanSha256,
  type LoadedSurfaceSet,
} from '@keyif/catalog-manifest/surface-import';
import { insert, SQL_NOW } from '../src/catalog-import/apply.js';
import { run } from '../src/catalog-import/cli.js';
import { resolveProfile, type ImportTarget } from '../src/catalog-import/profile.js';
import { applySurface, planSurface, surfaceWaveOf } from '../src/catalog-import/surface.js';
import { connectStore, connectTarget } from '../src/catalog-import/target.js';
import {
  FIXTURE_PROBE_KEY,
  buildSurfaceFixture,
  writeSurfaceFixtureObjects,
  type SurfaceFixture,
} from './support/surface-fixtures.js';
import { HeadObjectCommand } from '@aws-sdk/client-s3';

/**
 * CV2-16b1b DB-check (spec §9.3). Runs ONLY through test/run-catalog-surface.cjs (`CV216B_SET=w1b`), on the scratch database
 * `keyif_cv216_scratch_<8 hex>` the runner created, AFTER the W1a DB-check: the seed, bulk, family and W1a paint batches are present.
 * The W1b set is the fixture set (`surface-fixtures.ts`; the real W1b set stays unpinned until the owner's fetch) passed through the
 * `surfaceSet` seam with `--set w1b`. Objects go to the local MinIO bucket `keyif-catalog` (content-addressed keys, never deleted).
 */
const SCRATCH = /^keyif_cv216_scratch_[a-f0-9]{8}$/;
const MARK = 'c216b1b';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;

let db: pg.Client;
let target: ImportTarget;
let env: Record<string, string>;
let scratchDir: string;
let fixture: SurfaceFixture;
let loaded: LoadedSurfaceSet;
let storeVerifier: (o: {
  url: string;
  key: string;
  bytes: number;
}) => Promise<{ status: number; bytes: number }>;
const evidence: Record<string, unknown> = {};

const one = async (sql: string, args: unknown[] = []) =>
  (await db.query(sql, args)).rows[0] as Loose;
const n = async (sql: string, args: unknown[] = []) => Number((await one(sql, args)).n);
const ids = () => loaded.set.records.map((r) => surfaceIds(r).productId);
const count = (status?: string) =>
  n(
    `SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])${status ? ' AND status=$2' : ''}`,
    status ? [ids(), status] : [ids()],
  );
const probe = () => loaded.set.records.find((r) => r.assetId === FIXTURE_PROBE_KEY)!;

async function cli(argv: string[], seam = true): Promise<{ code: number | string; out: Loose[] }> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    const code = await run(
      argv,
      env,
      seam ? { surfaceSet: loaded, surfaceVerifyPublicObject: storeVerifier } : {},
    );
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
const W1B = ['--kind', 'surface', '--set', 'w1b'];
const plan = async () => last(await cli(['plan', ...W1B, '--profile', 'scratch']));
const ack = (sha: string) => ['--plan-sha256', sha, '--ack', sha.slice(0, 12), '--yes'];
const applyCli = (sha: string, extra: string[] = []) =>
  cli(['apply', ...W1B, '--profile', 'scratch', ...ack(sha), '--tool-commit', MARK, ...extra]);
const switchCli = (mode: string, sha: string, extra: string[]) =>
  cli([mode, ...W1B, '--profile', 'scratch', ...ack(sha), ...extra]);
/** A changed copy of the fixture set, pinned to its own shas (fault cases). */
const variantSet = (edit: (set: LoadedSurfaceSet['set']) => void) => {
  const set = structuredClone(loaded.set);
  edit(set);
  const text = serializeSurfaceSet(set);
  return loadSurfaceSet(text, computeSurfaceSetPin(text), 'w1b');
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
  fixture = await buildSurfaceFixture();
  loaded = fixture.loaded;
  scratchDir = mkdtempSync(join(tmpdir(), 'cv216b-w1b-'));
  writeSurfaceFixtureObjects(fixture, scratchDir);
}, 120_000);
afterAll(async () => {
  await db?.end();
  rmSync(scratchDir, { recursive: true, force: true });
  console.info(`CV216B-W1B evidence ${JSON.stringify(evidence)}`);
});

describe('CV2-16b1b textured surfaces (W1b fixture set) on the scratch database', () => {
  it('W1a and the earlier batches are present; a W1a re-plan is all NOOP', async () => {
    expect(
      await n(
        "SELECT count(*) AS n FROM catalog_import_batches WHERE kind='BULK_SURFACE' AND status='APPLIED'",
      ),
    ).toBeGreaterThan(0);
    expect(
      await n(
        "SELECT count(*) AS n FROM catalog_import_batches WHERE kind IN ('SEED','BULK_ABO','FAMILY_ATTACH')",
      ),
    ).toBeGreaterThanOrEqual(3);
    const w1a = last(await cli(['plan', '--kind', 'surface', '--profile', 'scratch'], false));
    expect(w1a.counts).toEqual({ CREATE: 0, NOOP: 60, CONFLICT: 0, BLOCK: 0 });
    evidence.w1aPlan = w1a.planSha256;
  }, 120_000);

  it('verify (offline) writes the pinned verify report; upload puts every map and thumbnail; a rerun is all equal', async () => {
    const v = await cli(['verify', ...W1B, '--scratch', scratchDir]);
    expect(v.code, JSON.stringify(v)).toBe(0);
    const objects = surfaceUploadPlan(loaded.set).length;
    expect(last(v)).toMatchObject({ ok: true, records: 27, objects });
    expect(sha256(readFileSync(join(scratchDir, 'out', 'verify.json')))).toBe(
      loaded.verifyReportSha256,
    );
    const sha = surfaceUploadPlanSha256(loaded.set);
    const args = [
      'upload',
      ...W1B,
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
    expect(last(again)).toMatchObject({ objects, uploaded: 0, equal: objects });
    evidence.upload = { objects, again: last(again) };
  }, 180_000);

  it('faults: a missing colour map (HEAD preflight refuses), fayans with CEILING and a live rule (targets_outside_leaf), a HIDDEN leaf', async () => {
    // A colour map whose object was never uploaded: refused before BEGIN, nothing written.
    const missing = variantSet((set) => {
      const t = set.records
        .find((r) => r.assetId === FIXTURE_PROBE_KEY)!
        .textures.find((x) => x.slot === 'color' && !x.variantKey)!;
      t.sha256 = sha256(`never-uploaded-${randomUUID()}`);
    });
    const { plan: mp } = await planSurface(db, missing);
    expect(mp.counts.CREATE).toBe(27);
    await expect(
      applySurface(db, {
        loaded: missing,
        target,
        planSha256: mp.planSha256,
        yes: true,
        toolCommit: MARK,
        verifyPublicObject: storeVerifier,
        maxChunks: 1,
      }),
    ).rejects.toThrow('public_object_preflight_failed');
    expect(await count()).toBe(0);
    // A fayans record that claims CEILING: BLOCK (offline pinned rule) and the whole apply refuses.
    const ceiling = variantSet((set) => {
      set.records.find((r) => r.categorySlug === 'fayans')!.spec.targets = ['FLOOR', 'CEILING'];
    });
    const { plan: cp } = await planSurface(db, ceiling);
    expect(cp.records.filter((r) => r.class === 'BLOCK').map((r) => r.code)).toEqual([
      'targets_outside_leaf',
    ]);
    await expect(
      applySurface(db, {
        loaded: ceiling,
        target,
        planSha256: cp.planSha256,
        yes: true,
        toolCommit: MARK,
        verifyPublicObject: storeVerifier,
        maxChunks: 1,
      }),
    ).rejects.toThrow('plan_blocked');
    // The live rule on the target is re-checked: parke narrowed to WALL (rolled back) blocks the parquet records.
    await db.query('BEGIN');
    await db.query(
      "UPDATE category_placement_rules SET default_anchor='WALL', allowed_anchors=ARRAY['WALL']::\"AnchorType\"[] WHERE category_id=(SELECT id FROM categories WHERE slug='parke')",
    );
    const { plan: lp } = await planSurface(db, loaded);
    await db.query('ROLLBACK');
    expect(new Set(lp.records.filter((r) => r.class === 'BLOCK').map((r) => r.code))).toEqual(
      new Set(['targets_outside_leaf']),
    );
    expect(lp.counts.BLOCK).toBe(6);
    // A HIDDEN leaf: category_ineligible in the plan; hidden during the chunk: surface_not_ready and the chunk rolls back.
    await db.query('BEGIN');
    await db.query("UPDATE categories SET status='HIDDEN' WHERE slug='tas'");
    const { plan: hp } = await planSurface(db, loaded);
    await db.query('ROLLBACK');
    expect(hp.records.filter((r) => r.class === 'BLOCK').map((r) => r.code)).toEqual(
      Array(4).fill('category_ineligible'),
    );
    const { plan: p } = await planSurface(db, loaded);
    await expect(
      applySurface(db, {
        loaded,
        target,
        planSha256: p.planSha256,
        yes: true,
        toolCommit: MARK,
        verifyPublicObject: storeVerifier,
        maxChunks: 1,
        faults: {
          beforeReadiness: async (c) =>
            void (await c.query("UPDATE categories SET status='HIDDEN' WHERE slug='parke'")),
        },
      }),
    ).rejects.toThrow('surface_not_ready');
    expect(await count()).toBe(0);
    expect((await one("SELECT status FROM categories WHERE slug='parke'")).status).toBe('ACTIVE');
    expect(
      await n('SELECT count(*) AS n FROM product_variants WHERE id=ANY($1::text[])', [
        loaded.set.records.flatMap((r) => Object.values(surfaceIds(r).variantIds)),
      ]),
    ).toBe(0);
  }, 180_000);

  it('plan (27 CREATE) → canary → --after-canary → report (variants, every object, variant values) → plan all NOOP', async () => {
    const p = await plan();
    expect(p.counts).toEqual({ CREATE: 27, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(p.setId).toBe('cv216-w1b-textured');
    const canary = await applyCli(p.planSha256, ['--max-chunks', '1']);
    expect(canary.code, JSON.stringify(canary)).toBe(0);
    const canaryId = last(canary).chunks[0].batchId as string;
    evidence.canary = canaryId;
    expect(await count('ACTIVE')).toBe(25);
    // Chunk 0 holds a Poly Haven product and a product with variants.
    const c0 = loaded.set.records.slice(0, 25);
    expect(
      c0.some((r) => r.source === 'polyhaven') && c0.some((r) => (r.variants ?? []).length),
    ).toBe(true);
    // Rows of the probe (§6 apply order and contracts).
    const r = probe();
    const pid = surfaceIds(r);
    const base = 'http://localhost:9000/keyif-catalog/';
    const key = (slot: string, variant?: string) => {
      const t = r.textures.find((x) => x.slot === slot && x.variantKey === variant)!;
      return `catalog/surfaces/ambientcg/${FIXTURE_PROBE_KEY}/${t.sha256}.webp`;
    };
    const row = await one(
      `SELECT p.kind,p.status,p.price::float AS price,p.anchor_type,p.materials,p.moderated_version=p.content_version AS moderated,
              s.price_unit,s.targets::text AS targets,s.repeat_width,s.repeat_height,s.color_map_url,s.normal_map_url,s.roughness_map_url
         FROM products p JOIN product_surface_specs s ON s.product_id=p.id WHERE p.id=$1`,
      [pid.productId],
    );
    expect(row).toMatchObject({
      kind: 'SURFACE',
      status: 'ACTIVE',
      price: 1950,
      anchor_type: 'FLOOR',
      materials: ['meşe'],
      moderated: true,
      price_unit: 'M2',
      targets: '{FLOOR}',
      repeat_width: 0.5,
      repeat_height: 0.5,
      color_map_url: base + key('color'),
      normal_map_url: base + key('normal'),
      roughness_map_url: base + key('roughness'),
    });
    const images = (
      await db.query(
        'SELECT id,object_key,sort_order FROM product_images WHERE product_id=$1 ORDER BY sort_order',
        [pid.productId],
      )
    ).rows;
    expect(images).toEqual(
      pid.images.map((i, k) => ({ id: i.id, object_key: i.key, sort_order: k })),
    );
    const variants = (
      await db.query(
        'SELECT id,name,type,value,price_delta::float AS price_delta,available,sort_order,sku,stock,min_stock,lead_time_days FROM product_variants WHERE product_id=$1 ORDER BY sort_order',
        [pid.productId],
      )
    ).rows;
    // SKU n = position among the set's parquet records: the canary order puts the Poly Haven parquet first, the probe second.
    expect(variants).toEqual([
      {
        id: pid.variantIds.koyu,
        name: 'Koyu',
        type: 'MATERIAL',
        value: base + key('color', 'koyu'),
        price_delta: 0,
        available: true,
        sort_order: 0,
        sku: 'RS-parke-2-koyu',
        stock: null,
        min_stock: null,
        lead_time_days: null,
      },
      {
        id: pid.variantIds.gri,
        name: 'Gri',
        type: 'MATERIAL',
        value: base + key('color', 'gri'),
        price_delta: 0,
        available: true,
        sort_order: 1,
        sku: 'RS-parke-2-gri',
        stock: null,
        min_stock: null,
        lead_time_days: null,
      },
    ]);
    const textures = (
      await db.query(
        'SELECT t.slot,t.variant_key,t.shared,t.object_key,t.product_image_id,t.licence_id,t.author FROM catalog_source_textures t JOIN catalog_source_products sp ON sp.id=t.source_product_id WHERE sp.product_id=$1 ORDER BY t.variant_key NULLS FIRST,t.slot',
        [pid.productId],
      )
    ).rows;
    expect(textures).toHaveLength(8);
    expect(
      textures
        .filter((t) => t.slot === 'thumbnail')
        .map((t) => [t.variant_key, t.product_image_id, t.licence_id]),
    ).toEqual([
      [null, pid.images[0]!.id, 'LicenseRef-Renoda'],
      ['gri', pid.images[2]!.id, 'LicenseRef-Renoda'],
      ['koyu', pid.images[1]!.id, 'LicenseRef-Renoda'],
    ]);
    expect(
      textures
        .filter((t) => t.slot !== 'thumbnail')
        .every((t) => t.licence_id === 'CC0-1.0' && t.author === 'ambientCG' && !t.shared),
    ).toBe(true);
    const ph = await one(
      "SELECT DISTINCT t.author FROM catalog_source_textures t JOIN catalog_source_products sp ON sp.id=t.source_product_id WHERE sp.source='polyhaven' AND t.licence_id='CC0-1.0'",
    );
    expect(ph.author).toBe('Rob Tuytel / Poly Haven');
    const b = await one('SELECT * FROM catalog_import_batches WHERE id=$1', [canaryId]);
    expect(b).toMatchObject({
      kind: 'BULK_SURFACE',
      selection_sha256: loaded.setSha256,
      report_sha256: loaded.verifyReportSha256,
      metadata_sha256: loaded.paletteSha256,
    });
    expect(b.counts).toMatchObject({ create: 25, canary: true, variants: 7 });
    // The rest needs the canary acknowledgement.
    const p2 = await plan();
    expect(p2.counts).toEqual({ CREATE: 2, NOOP: 25, CONFLICT: 0, BLOCK: 0 });
    expect((await applyCli(p2.planSha256)).code).toBe('canary_required');
    const rest = await applyCli(p2.planSha256, ['--after-canary', canaryId]);
    expect(rest.code, JSON.stringify(rest)).toBe(0);
    expect(await count('ACTIVE')).toBe(27);
    const rep = await cli(['report', ...W1B, '--profile', 'scratch']);
    expect(rep.code, JSON.stringify(rep)).toBe(0);
    expect(last(rep)).toMatchObject({
      ok: true,
      objects: surfaceUploadPlan(loaded.set).length,
      objectsNotEqual: 0,
      variants: 7,
      variantValuesChecked: 7,
      status: { ACTIVE: 27 },
    });
    evidence.report = last(rep);
    expect((await plan()).counts).toEqual({ CREATE: 0, NOOP: 27, CONFLICT: 0, BLOCK: 0 });
    // A variant value that no longer points at our object makes the report fail.
    await db.query(
      "UPDATE product_variants SET value='https://elsewhere.invalid/x.webp' WHERE id=$1",
      [pid.variantIds.gri],
    );
    expect(last(await cli(['report', ...W1B, '--profile', 'scratch']))).toMatchObject({
      ok: false,
    });
    await db.query('UPDATE product_variants SET value=$2 WHERE id=$1', [
      pid.variantIds.gri,
      base + key('color', 'gri'),
    ]);
    // Review item 3: our own object, but the OTHER variant's colour map (wrong own key), also fails.
    await db.query('UPDATE product_variants SET value=$2 WHERE id=$1', [
      pid.variantIds.gri,
      base + key('color', 'koyu'),
    ]);
    const wrongKey = last(await cli(['report', ...W1B, '--profile', 'scratch']));
    expect(wrongKey).toMatchObject({ ok: false });
    expect(wrongKey.problems).toContainEqual({
      productKey: r.productKey,
      problem: 'variant_value',
    });
    await db.query('UPDATE product_variants SET value=$2 WHERE id=$1', [
      pid.variantIds.gri,
      base + key('color', 'gri'),
    ]);
    expect(last(await cli(['report', ...W1B, '--profile', 'scratch']))).toMatchObject({ ok: true });
    // W1a is untouched by the W1b wave.
    expect(
      last(await cli(['plan', '--kind', 'surface', '--profile', 'scratch'], false)).counts.NOOP,
    ).toBe(60);
  }, 240_000);

  it('an admin-added variant keeps the plan NOOP; deactivate --wave / reactivate --wave', async () => {
    const tiles = loaded.set.records.find((r) => r.assetId === 'tiles-fixture-porselen')!;
    const foreign = randomUUID();
    await db.query(
      "INSERT INTO product_variants (id,product_id,name,type,value,price_delta,available,sort_order) VALUES ($1,$2,'Admin rengi','COLOUR','#123456',0,true,9)",
      [foreign, surfaceIds(tiles).productId],
    );
    evidence.foreignVariant = foreign;
    expect((await plan()).counts.NOOP).toBe(27);
    const off = await switchCli('deactivate', loaded.setSha256, ['--wave']);
    expect(off.code, JSON.stringify(off)).toBe(0);
    expect(await count('INACTIVE')).toBe(27);
    // The W1a paints are a different wave: still ACTIVE.
    expect(
      await n(
        "SELECT count(*) AS n FROM products p JOIN product_surface_specs s ON s.product_id=p.id WHERE s.price_unit='LITRE' AND p.status='ACTIVE' AND p.vendor_id=(SELECT id FROM vendor_profiles WHERE slug='renoda-studyo')",
      ),
    ).toBe(60);
    const on = await switchCli('reactivate', loaded.setSha256, ['--wave']);
    expect(on.code, JSON.stringify(on)).toBe(0);
    expect(await count('ACTIVE')).toBe(27);
  }, 180_000);

  it('rollback --batch canary: a design on a variant keeps the product and ALL its variants; a foreign variant keeps its product; the rest go with their own variants; re-apply', async () => {
    const canaryId = evidence.canary as string;
    const canaryPlan = (
      await one('SELECT plan_sha256 FROM catalog_import_batches WHERE id=$1', [canaryId])
    ).plan_sha256;
    const keep = surfaceIds(probe());
    const tiles = surfaceIds(
      loaded.set.records.find((r) => r.assetId === 'tiles-fixture-porselen')!,
    );
    const user = randomUUID();
    await insert(db, 'users', {
      id: user,
      email: `cv216b1b-${user.slice(0, 8)}@example.test`,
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
      "INSERT INTO designs(id,user_id,room_id,name,scene,updated_at) VALUES($1,$2,$3,'Parke oda',$4::jsonb,now())",
      [
        randomUUID(),
        user,
        room,
        JSON.stringify({
          items: [],
          floor: { material: { productId: keep.productId, variantId: keep.variantIds.gri } },
        }),
      ],
    );
    const paper = surfaceIds(
      loaded.set.records.find((r) => r.assetId === 'wallpaper-fixture-keten')!,
    );
    const removedBefore = loaded.set.records
      .slice(0, 25)
      .map((r) => surfaceIds(r))
      .filter((x) => ![keep.productId, tiles.productId, paper.productId].includes(x.productId));
    // The batch recorded the fingerprint of every variant it wrote (security review L6).
    expect(
      Object.keys(
        (await one('SELECT counts FROM catalog_import_batches WHERE id=$1', [canaryId])).counts
          .variantFingerprints,
      ).sort(),
    ).toEqual([keep, tiles, paper].flatMap((x) => Object.values(x.variantIds)).sort());
    // Review item 4: any FK to one of our own variants keeps the product (a scratch-only table, dropped below).
    await db.query(
      'CREATE TABLE cv216b1b_variant_ref (variant_id text REFERENCES product_variants(id))',
    );
    await db.query('INSERT INTO cv216b1b_variant_ref VALUES ($1)', [paper.variantIds.gri]);
    const back = await switchCli('rollback', canaryPlan, ['--batch', canaryId]);
    await db.query('DROP TABLE cv216b1b_variant_ref');
    expect(back.code, JSON.stringify(back)).toBe(3);
    const result = back.out.find((l) => l.batch)!.batch.result;
    expect(result.removed).toHaveLength(22);
    expect([...result.retained].sort()).toEqual(
      [keep.productId, tiles.productId, paper.productId].sort(),
    );
    // Security review L6: an admin edit of one of our own variants also keeps the product (rollback retry)...
    await db.query("UPDATE product_variants SET name='Gri (admin)' WHERE id=$1", [
      paper.variantIds.gri,
    ]);
    const edited = await switchCli('rollback', canaryPlan, ['--batch', canaryId]);
    expect(edited.code, JSON.stringify(edited)).toBe(3);
    expect(edited.out.find((l) => l.batch)!.batch.result.retained).toContain(paper.productId);
    // ...and once the row is back to what the importer wrote, a retry removes it with its own variants.
    await db.query("UPDATE product_variants SET name='Gri' WHERE id=$1", [paper.variantIds.gri]);
    const retry = await switchCli('rollback', canaryPlan, ['--batch', canaryId]);
    expect(retry.code, JSON.stringify(retry)).toBe(3);
    expect(retry.out.find((l) => l.batch)!.batch.result.removed).toEqual([paper.productId]);
    removedBefore.push(paper);
    // The retained products keep all their variants (own + foreign); the removed ones lost their own.
    expect(
      await n('SELECT count(*) AS n FROM product_variants WHERE product_id=$1', [keep.productId]),
    ).toBe(2);
    expect(
      await n('SELECT count(*) AS n FROM product_variants WHERE product_id=$1', [tiles.productId]),
    ).toBe(3);
    expect(
      await n('SELECT count(*) AS n FROM product_variants WHERE id=ANY($1::text[])', [
        removedBefore.flatMap((x) => Object.values(x.variantIds)),
      ]),
    ).toBe(0);
    expect(
      await n('SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])', [
        removedBefore.map((x) => x.productId),
      ]),
    ).toBe(0);
    expect(
      (await one('SELECT status FROM catalog_import_batches WHERE id=$1', [canaryId])).status,
    ).toBe('APPLIED');
    evidence.rollback = {
      removed: result.removed.length + 1,
      retained: [keep.productId, tiles.productId],
      fkKept: paper.productId,
      editKept: true,
    };
    // Re-apply: the 23 come back in a new canary chunk.
    const p = await plan();
    expect(p.counts).toEqual({ CREATE: 23, NOOP: 4, CONFLICT: 0, BLOCK: 0 });
    const again = await applyCli(p.planSha256, ['--max-chunks', '1']);
    expect(again.code, JSON.stringify(again)).toBe(0);
    expect(await count('ACTIVE')).toBe(27);
    const final = await plan();
    expect(final.counts).toEqual({ CREATE: 0, NOOP: 27, CONFLICT: 0, BLOCK: 0 });
    // Leave the foreign variant out of the HTTP/Playwright phases (the admin removes it again).
    await db.query('DELETE FROM product_variants WHERE id=$1', [evidence.foreignVariant]);
    evidence.final = { plan: final.planSha256, wave: surfaceWaveOf(loaded) };
  }, 240_000);
});
