import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  OPENING_SET_DEFAULTS_BYTES,
  OPENING_SETS,
  loadOpeningDefaults,
} from '@keyif/catalog-manifest/opening-delta';
import { planSeedImport, planSourceOf, type PlanInput } from '@keyif/catalog-manifest/seed-import';
import { verifiedOpeningScenario } from '../catalog/testing/opening-fixtures.js';
import { apply, type ApplyInput } from './apply.js';
import type { ImportTarget } from './profile.js';
import { changeStatus, rollback } from './rollback.js';
import { requireVendorFreePlan, scopeOfSource, snapshot } from './snapshot.js';

/**
 * CV2-16g1b: the sliding door set (21 products, kind opening, SLIDING) through verify -> plan -> apply (canary, then rest, hidden) ->
 * reactivate -> NOOP -> rest-first rollback on a scratch database, with the `product_opening_specs` rows (`slide_mode`, `slide_depth`, `stack_hint`) and
 * the 7 SIZE families, and g1a, g2a applied side by side. Opt-in (`CV216_SCRATCH_DB=1`): it creates
 * `keyif_cv216_scratch_<8hex>` on the local Postgres (credentials from the repo `.env` or the file named by `CV216_SCRATCH_ENV`, never
 * printed), applies every migration, and drops the database. It never touches any other database.
 */
const enabled = process.env.CV216_SCRATCH_DB === '1';
const repo = join(__dirname, '../../../..');
const CANARY = OPENING_SETS.g1b.canaryModelIds;

describe.skipIf(!enabled)('CV2-16g1b sliding door delta on a scratch database', () => {
  const name = `keyif_cv216_scratch_${randomBytes(4).toString('hex')}`;
  let admin: pg.Client, db: pg.Client, target: ImportTarget;
  const q = (sql: string, v: unknown[] = []) => db.query(sql, v);
  const scalar = async (sql: string) => (await q(sql)).rows[0].c as number;

  beforeAll(async () => {
    const file = readFileSync(process.env.CV216_SCRATCH_ENV ?? join(repo, '.env'), 'utf8');
    const line = file.split('\n').find((l) => l.startsWith('DATABASE_URL='))!;
    const base = new URL(line.slice('DATABASE_URL='.length).replace(/^["']|["']$/g, ''));
    base.search = '';
    admin = new pg.Client({ connectionString: new URL('/postgres', base).toString() });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(`/${name}`, base).toString();
    db = new pg.Client({ connectionString: url });
    await db.connect();
    const root = join(repo, 'apps/api/prisma/migrations');
    for (const d of readdirSync(root, { withFileTypes: true })
      .filter((x) => x.isDirectory() && /^\d/.test(x.name))
      .map((x) => x.name)
      .sort())
      await db.query(readFileSync(join(root, d, 'migration.sql'), 'utf8'));
    target = {
      profile: 'scratch',
      databaseUrl: url,
      database: name,
      port: 5432,
      bucket: 'scratch',
      publicUrl: 'http://127.0.0.1:1/scratch',
    };
    await q(
      "INSERT INTO plan_definitions(id,audience,code,name) VALUES ('p1','VENDOR','vendor_free','Free') ON CONFLICT DO NOTHING",
    );
  }, 120_000);
  afterAll(async () => {
    await db?.end().catch(() => {});
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${name}`);
      await admin.end();
    }
  });

  const prepare = async (set: 'g1a' | 'g1b' | 'g2a') => {
    const { delta } = await verifiedOpeningScenario({}, set);
    const planInput: PlanInput = { verified: delta.verified, imageFormats: delta.imageFormats };
    const planNow = async () =>
      planSeedImport({
        ...planInput,
        snapshot: requireVendorFreePlan(
          await snapshot(db, false, scopeOfSource(planSourceOf(planInput))),
        ),
      });
    const base: Omit<ApplyInput, 'planSha256'> = {
      plan: planInput,
      target,
      yes: true,
      toolCommit: 'abcdef1',
      staged: delta.staged as ApplyInput['staged'],
      verifyPublicObject: async ({ bytes }) => ({ status: 200, bytes }),
      initialStatus: 'INACTIVE',
      descriptions: delta.descriptions,
      families: delta.families,
    };
    return { delta, planNow, base };
  };
  const batchAck = async (id: string) => ({
    batchId: id,
    planSha256: (await q('SELECT plan_sha256 FROM catalog_import_batches WHERE id=$1', [id]))
      .rows[0].plan_sha256 as string,
    yes: true,
    target,
  });

  it('g1b: canary (1 hidden barn) -> rest (20 hidden, 7 families, 21 spec rows with slide_mode) -> reactivate -> 21 NOOP -> rest-first rollback', async () => {
    const { delta, planNow, base } = await prepare('g1b');
    const first = await planNow();
    expect(first.counts).toEqual({ CREATE: 21, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(first.uploadPlan).toHaveLength(84);

    const canary = await apply(db, { ...base, planSha256: first.planSha256, only: CANARY });
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(1);
    expect(await scalar("SELECT count(*)::int c FROM products WHERE status='INACTIVE'")).toBe(1);
    // the canary is the 90 cm white-lake barn: one spec row, DOOR / SLIDING / SURFACE, clear size = the HOLE, slide depth 0.095, stack LEFT
    const spec = (
      await q(
        `SELECT s.opening_type::text AS type, s.operation::text AS operation, s.slide_mode::text AS mode, s.clear_width::float AS w, s.clear_height::float AS h,
                  s.sill_height::float AS sill, s.slide_depth::float AS depth, s.stack_hint::text AS stack
           FROM product_opening_specs s`,
      )
    ).rows;
    expect(spec).toEqual([
      {
        type: 'DOOR',
        operation: 'SLIDING',
        mode: 'SURFACE',
        w: 0.9,
        h: 2.1,
        sill: 0,
        depth: 0.095,
        stack: 'LEFT',
      },
    ]);
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(0);
    const row = (
      await q(
        `SELECT p.name, p.anchor_type::text anchor, p.fixture_type::text fixture, p.price, p.width::float w, p.height::float h, c.slug AS category
           FROM products p JOIN categories c ON c.id=p.category_id`,
      )
    ).rows[0];
    expect(row).toMatchObject({
      name: 'Barn Sürgülü Kapı, Beyaz Lake — 90 cm açıklık (kanat 100 cm)',
      anchor: 'WALL',
      fixture: 'NONE',
      category: 'kapi',
    });
    expect(Number(row.price)).toBe(11000);
    // the stored outer size is the measured leaf: 0.10 wider than the hole and 2.20 high (the hole is `clear_*`)
    expect(row.w).toBeCloseTo(1.0, 3);
    expect(row.h).toBeCloseTo(2.2, 3);

    const second = await planNow();
    expect(second.counts).toEqual({ CREATE: 20, NOOP: 1, CONFLICT: 0, BLOCK: 0 });
    const rest = await apply(db, {
      ...base,
      planSha256: second.planSha256,
      afterCanary: { batchId: canary.batchId!, modelIds: CANARY },
    });
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(21);
    expect(await scalar("SELECT count(*)::int c FROM products WHERE status='ACTIVE'")).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(21);
    expect(await scalar('SELECT count(*)::int c FROM product_images')).toBe(42);
    expect(await scalar('SELECT count(*)::int c FROM assets_3d')).toBe(21);
    const bySpec = (
      await q(
        `SELECT s.opening_type::text AS type, s.operation::text AS operation, s.slide_mode::text AS mode, s.stack_hint::text AS stack,
                  round(s.sill_height::numeric, 2)::float AS sill, round(s.slide_depth::numeric, 3)::float AS depth, count(*)::int AS n
           FROM product_opening_specs s GROUP BY 1, 2, 3, 4, 5, 6 ORDER BY 3`,
      )
    ).rows;
    expect(bySpec).toEqual([
      {
        type: 'DOOR',
        operation: 'SLIDING',
        mode: 'IN_FRAME',
        stack: 'LEFT',
        sill: 0,
        depth: 0.025,
        n: 9,
      },
      {
        type: 'DOOR',
        operation: 'SLIDING',
        mode: 'POCKET',
        stack: 'LEFT',
        sill: 0,
        depth: 0.01,
        n: 3,
      },
      {
        type: 'DOOR',
        operation: 'SLIDING',
        mode: 'SURFACE',
        stack: 'LEFT',
        sill: 0,
        depth: 0.095,
        n: 9,
      },
    ]);
    // clear size: the hole of a barn (90 -> 80/90/100 x 210), the outer size of a pocket door and a sürme
    const holes = (
      await q(
        `SELECT s.slide_mode::text AS mode, round(s.clear_width::numeric, 2)::float AS w, round(s.clear_height::numeric, 2)::float AS h, count(*)::int AS n
           FROM product_opening_specs s GROUP BY 1, 2, 3 ORDER BY 1, 2`,
      )
    ).rows;
    expect(holes).toEqual([
      { mode: 'IN_FRAME', w: 1.5, h: 2.2, n: 3 },
      { mode: 'IN_FRAME', w: 1.8, h: 2.2, n: 3 },
      { mode: 'IN_FRAME', w: 2.1, h: 2.2, n: 3 },
      { mode: 'POCKET', w: 0.8, h: 2.1, n: 1 },
      { mode: 'POCKET', w: 0.9, h: 2.1, n: 1 },
      { mode: 'POCKET', w: 1, h: 2.1, n: 1 },
      { mode: 'SURFACE', w: 0.8, h: 2.1, n: 3 },
      { mode: 'SURFACE', w: 0.9, h: 2.1, n: 3 },
      { mode: 'SURFACE', w: 1, h: 2.1, n: 3 },
    ]);

    await expectFamilies(rest.batchId!, 7);
    const prices = loadOpeningDefaults(
      OPENING_SET_DEFAULTS_BYTES.g1b,
      OPENING_SETS.g1b.assetIds,
      OPENING_SETS.g1b,
    ).productPrices;
    for (const s of delta.verified.selected) {
      const r = (
        await q('SELECT price, name, description FROM products WHERE id=$1', [s.ids.productId])
      ).rows[0];
      expect(Number(r.price), s.record.modelId).toBe(prices[s.record.modelId]);
      expect(r.name).toBe(s.record.nameTr);
      expect(r.description).toBe(delta.descriptions[s.modelKey]);
    }
    const pocketDescription = (
      await q("SELECT description FROM products WHERE name LIKE 'Cep Kapı%' LIMIT 1")
    ).rows[0].description as string;
    expect(pocketDescription).toContain('Kaset dahil');
    expect(pocketDescription).toContain('yalnız en az 12,5 cm iç duvar');

    // idempotent: 21 NOOP, a re-apply writes nothing and no second family row appears
    const third = await planNow();
    expect(third.counts).toEqual({ CREATE: 0, NOOP: 21, CONFLICT: 0, BLOCK: 0 });
    expect((await apply(db, { ...base, planSha256: third.planSha256 })).batchId).toBeNull();
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(7);

    expect((await changeStatus(db, await batchAck(canary.batchId!), 'REACTIVATE')).changed).toBe(1);
    expect((await changeStatus(db, await batchAck(rest.batchId!), 'REACTIVATE')).changed).toBe(20);
    expect(await scalar("SELECT count(*)::int c FROM products WHERE status='ACTIVE'")).toBe(21);

    // rollback, rest first: the canary alone is retained while the rest batch owns its family
    const early = await rollback(db, await batchAck(canary.batchId!));
    expect(early.retained).toHaveLength(1);
    const restResult = await rollback(db, await batchAck(rest.batchId!));
    expect(restResult.retained).toEqual([]);
    expect(restResult.removed).toHaveLength(20);
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(1);
    const last = await rollback(db, await batchAck(canary.batchId!));
    expect(last.retained).toEqual([]);
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(0);
    expect((await planNow()).counts.CREATE).toBe(21);
  }, 240_000);

  it('g1a, g1b and g2a apply side by side: 5 + 7 + 12 families, 15 + 21 + 33 spec rows, and rolling g1b back leaves g1a and g2a whole', async () => {
    const g1a = await prepare('g1a');
    const g1b = await prepare('g1b');
    const g2a = await prepare('g2a');
    const applyAll = async (p: Awaited<ReturnType<typeof prepare>>) => {
      const plan = await p.planNow();
      return { plan, result: await apply(db, { ...p.base, planSha256: plan.planSha256 }) };
    };
    const doors = await applyAll(g1a);
    expect(doors.plan.counts.CREATE).toBe(15);
    const sliding = await applyAll(g1b);
    expect(sliding.plan.counts.CREATE).toBe(21);
    const windows = await applyAll(g2a);
    expect(windows.plan.counts.CREATE).toBe(33);
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(69);
    expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(69);
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(24);
    expect(await scalar('SELECT count(*)::int c FROM product_family_members')).toBe(69);
    // the sliding doors land in kapi beside the g1a doors and the g2a balcony doors; only the sliding rows carry slide_mode
    expect(
      await scalar(
        "SELECT count(*)::int c FROM products p JOIN categories c ON c.id=p.category_id WHERE c.slug='kapi'",
      ),
    ).toBe(42);
    expect(
      await scalar(
        'SELECT count(*)::int c FROM product_opening_specs WHERE slide_mode IS NOT NULL',
      ),
    ).toBe(21);
    expect(
      await scalar(
        "SELECT count(*)::int c FROM product_opening_specs WHERE operation='SLIDING' AND slide_mode IS NULL",
      ),
    ).toBe(0);
    expect((await g1a.planNow()).counts).toMatchObject({ CREATE: 0, NOOP: 15, CONFLICT: 0 });
    expect((await g1b.planNow()).counts).toMatchObject({ CREATE: 0, NOOP: 21, CONFLICT: 0 });
    expect((await g2a.planNow()).counts).toMatchObject({ CREATE: 0, NOOP: 33, CONFLICT: 0 });

    const rolled = await rollback(db, await batchAck(sliding.result.batchId!));
    expect(rolled.retained).toEqual([]);
    expect(rolled.removed).toHaveLength(21);
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(48);
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(17);
    expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(48);
    expect(
      await scalar(
        'SELECT count(*)::int c FROM product_opening_specs WHERE slide_mode IS NOT NULL',
      ),
    ).toBe(0);
    for (const r of [windows, doors]) {
      const back = await rollback(db, await batchAck(r.result.batchId!));
      expect(back.retained).toEqual([]);
    }
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(0);
  }, 300_000);

  /** Every family has 3 members ordered by width, labelled by its size, one default that is the anchor. */
  async function expectFamilies(batchId: string, count: number) {
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(count);
    expect(await scalar('SELECT count(*)::int c FROM product_family_members')).toBe(21);
    const provenance = await q(
      'SELECT batch_id, source, product_key, family_id, anchor_product_id FROM catalog_source_families ORDER BY family_id',
    );
    expect(provenance.rows).toHaveLength(count);
    for (const row of provenance.rows) expect(row.source).toBe('renoda-fixture');
    const members = await q(
      `SELECT m.family_id, m.label, m.axis::text axis, m.is_default, m.sort_order, p.vendor_id, f.vendor_id AS family_vendor,
              p.width::float AS w
         FROM product_family_members m JOIN products p ON p.id=m.product_id JOIN product_families f ON f.id=m.family_id
        ORDER BY m.family_id, m.sort_order`,
    );
    const byFamily = new Map<string, typeof members.rows>();
    for (const row of members.rows)
      byFamily.set(row.family_id, [...(byFamily.get(row.family_id) ?? []), row]);
    expect(byFamily.size).toBe(count);
    expect([...byFamily.values()].map((rows) => rows.length)).toEqual([3, 3, 3, 3, 3, 3, 3]);
    for (const rows of byFamily.values()) {
      expect(rows.map((r) => r.sort_order)).toEqual(rows.map((_, i) => i));
      expect(rows.every((r) => r.axis === 'SIZE')).toBe(true);
      expect(
        rows.every((r) =>
          /^(\d+ cm açıklık \(kanat \d+ cm\)|\d+ cm|\d+ × \d+ cm)$/.test(r.label as string),
        ),
      ).toBe(true);
      expect(rows.filter((r) => r.is_default)).toHaveLength(1);
      // ordered by width (the outer width grows with the hole)
      const widths = rows.map((r) => r.w as number);
      expect([...widths].sort((a, b) => a - b)).toEqual(widths);
      expect(rows.every((r) => r.vendor_id === r.family_vendor)).toBe(true);
    }
    for (const row of provenance.rows) {
      const anchor = (
        await q('SELECT is_default FROM product_family_members WHERE product_id=$1', [
          row.anchor_product_id,
        ])
      ).rows[0];
      expect(anchor).toEqual({ is_default: true });
      expect(row.batch_id).toBe(batchId);
    }
  }
});
