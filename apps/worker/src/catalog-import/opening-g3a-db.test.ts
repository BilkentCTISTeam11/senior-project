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
import { CURTAIN_TYPES_G3A } from '@keyif/catalog-manifest/curtain-types-g3a';
import { planSeedImport, planSourceOf, type PlanInput } from '@keyif/catalog-manifest/seed-import';
import { verifiedOpeningScenario } from '../catalog/testing/opening-fixtures.js';
import { apply, type ApplyInput } from './apply.js';
import type { ImportTarget } from './profile.js';
import { changeStatus, rollback } from './rollback.js';
import { requireVendorFreePlan, scopeOfSource, snapshot } from './snapshot.js';

/**
 * CV2-16g3a (spec section 9): the textile set (33 curtain pairs) through verify -> plan -> apply (canary, then rest, hidden) ->
 * reactivate -> NOOP -> rest-first rollback on a scratch database, and g1a applied side by side. Opt-in (`CV216_SCRATCH_DB=1`): it creates
 * `keyif_cv216_scratch_<8hex>` on the local Postgres (credentials from the repo `.env` or the file named by `CV216_SCRATCH_ENV`, never
 * printed), applies every migration, and drops the database. It never touches any other database.
 */
const enabled = process.env.CV216_SCRATCH_DB === '1';
const repo = join(__dirname, '../../../..');
const CANARY = OPENING_SETS.g3a.canaryModelIds;

describe.skipIf(!enabled)('CV2-16g3a curtain delta on a scratch database', () => {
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

  const prepare = async (set: 'g1a' | 'g3a') => {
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

  it('g3a: canary (1 hidden) -> rest (32 hidden, 11 families of 3) -> reactivate -> 33 NOOP -> rest-first rollback', async () => {
    const { delta, planNow, base } = await prepare('g3a');
    const first = await planNow();
    expect(first.counts).toEqual({ CREATE: 33, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(first.uploadPlan).toHaveLength(132);

    await expect(
      apply(db, { ...base, planSha256: first.planSha256, only: ['no-such-model'] }),
    ).rejects.toThrow('only_unknown_model');
    const canary = await apply(db, { ...base, planSha256: first.planSha256, only: CANARY });
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(1);
    expect(await scalar("SELECT count(*)::int c FROM products WHERE status='INACTIVE'")).toBe(1);
    // a curtain has NO opening spec row, and the canary completes no family
    expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(0);
    // CV2-21 21a0: but it has a curtain type (from the shared constant map), and the import's content touch is absorbed (not queued for review)
    expect(await scalar('SELECT count(*)::int c FROM product_curtain_specs')).toBe(1);
    expect(
      await scalar(
        "SELECT count(*)::int c FROM product_curtain_specs s JOIN products p ON p.id=s.product_id WHERE s.curtain_type='SHEER' AND p.moderated_version = p.content_version",
      ),
    ).toBe(1);
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM catalog_source_families')).toBe(0);
    const row = (
      await q(
        `SELECT p.name, p.anchor_type::text anchor, p.fixture_type::text fixture, p.price, p.width, p.height, c.slug AS category, v.slug AS vendor
           FROM products p JOIN categories c ON c.id=p.category_id JOIN catalog_import_vendors v ON v.vendor_profile_id=p.vendor_id`,
      )
    ).rows[0];
    expect(row).toMatchObject({
      name: 'Şantuk Tül Perde, Ekru — 200 × 250 cm (çift kanat)',
      anchor: 'WALL',
      fixture: 'NONE',
      category: 'perde',
    });
    expect(Number(row.price)).toBe(1250);

    const second = await planNow();
    expect(second.counts).toEqual({ CREATE: 32, NOOP: 1, CONFLICT: 0, BLOCK: 0 });
    expect(second.planSha256).not.toBe(first.planSha256);
    await expect(
      apply(db, {
        ...base,
        planSha256: second.planSha256,
        afterCanary: { batchId: canary.batchId!, modelIds: ['perde-santuk-tul-ekru-140'] },
      }),
    ).rejects.toThrow('canary_batch_mismatch');
    const rest = await apply(db, {
      ...base,
      planSha256: second.planSha256,
      afterCanary: { batchId: canary.batchId!, modelIds: CANARY },
    });
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(33);
    expect(await scalar("SELECT count(*)::int c FROM products WHERE status='ACTIVE'")).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(0);
    // CV2-21 21a0 (R7): all 33 typed from the map (15 SHEER / 18 DRAPE), none queued for review
    const typed = (
      await q(
        `SELECT m.model_key, s.curtain_type::text t, (p.moderated_version = p.content_version) AS current
           FROM product_curtain_specs s JOIN products p ON p.id=s.product_id JOIN catalog_source_models m ON m.product_id=p.id`,
      )
    ).rows as { model_key: string; t: string; current: boolean }[];
    expect(typed).toHaveLength(33);
    for (const r of typed) {
      expect(r.t, r.model_key).toBe(CURTAIN_TYPES_G3A[r.model_key]);
      expect(r.current, r.model_key).toBe(true);
    }
    expect([typed.filter((r) => r.t === 'SHEER').length, typed.filter((r) => r.t === 'DRAPE').length]).toEqual([15, 18]);
    expect(await scalar('SELECT count(*)::int c FROM product_images')).toBe(66);
    expect(await scalar('SELECT count(*)::int c FROM assets_3d')).toBe(33);

    await expectFamilies(rest.batchId!, 11);
    const created = async (id: string) =>
      (await q("SELECT counts->>'created' AS c FROM catalog_import_batches WHERE id=$1", [id]))
        .rows[0].c;
    expect([await created(canary.batchId!), await created(rest.batchId!)]).toEqual(['1', '32']);
    const prices = loadOpeningDefaults(
      OPENING_SET_DEFAULTS_BYTES.g3a,
      OPENING_SETS.g3a.assetIds,
      OPENING_SETS.g3a,
    ).productPrices;
    for (const s of delta.verified.selected) {
      const r = (
        await q('SELECT price, name, description FROM products WHERE id=$1', [s.ids.productId])
      ).rows[0];
      expect(Number(r.price), s.record.modelId).toBe(prices[s.record.modelId]);
      expect(r.name).toBe(s.record.nameTr);
      expect(r.description).toBe(delta.descriptions[s.modelKey]);
      expect(r.description).toContain('Ray dahil değildir.');
    }

    // idempotent: 33 NOOP, a re-apply writes nothing and no second family row appears
    const third = await planNow();
    expect(third.counts).toEqual({ CREATE: 0, NOOP: 33, CONFLICT: 0, BLOCK: 0 });
    expect((await apply(db, { ...base, planSha256: third.planSha256 })).batchId).toBeNull();
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(11);

    expect((await changeStatus(db, await batchAck(canary.batchId!), 'REACTIVATE')).changed).toBe(1);
    expect((await changeStatus(db, await batchAck(rest.batchId!), 'REACTIVATE')).changed).toBe(32);
    expect(await scalar("SELECT count(*)::int c FROM products WHERE status='ACTIVE'")).toBe(33);

    // rollback, rest first: the canary alone is retained while the rest batch owns its family
    const early = await rollback(db, await batchAck(canary.batchId!));
    expect(early.retained).toHaveLength(1);
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(33);
    const restResult = await rollback(db, await batchAck(rest.batchId!));
    expect(restResult.retained).toEqual([]);
    expect(restResult.removed).toHaveLength(32);
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM product_family_members')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM catalog_source_families')).toBe(0);
    const last = await rollback(db, await batchAck(canary.batchId!));
    expect(last.retained).toEqual([]);
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM catalog_source_models')).toBe(0);
    // CV2-21 21a0: the rollback removed the typed curtains and their spec rows (cascade)
    expect(await scalar('SELECT count(*)::int c FROM product_curtain_specs')).toBe(0);
    expect((await planNow()).counts.CREATE).toBe(33);
  }, 240_000);

  it('g1a and g3a apply side by side: 5 + 11 families, independent NOOP plans, and rolling one back leaves the other whole', async () => {
    const g1a = await prepare('g1a');
    const g3a = await prepare('g3a');
    const applyAll = async (p: Awaited<ReturnType<typeof prepare>>) => {
      const plan = await p.planNow();
      return { plan, result: await apply(db, { ...p.base, planSha256: plan.planSha256 }) };
    };
    const doors = await applyAll(g1a);
    expect(doors.plan.counts.CREATE).toBe(15);
    const curtains = await applyAll(g3a);
    expect(curtains.plan.counts.CREATE).toBe(33);
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(48);
    expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(15);
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(16);
    expect(await scalar('SELECT count(*)::int c FROM product_family_members')).toBe(48);
    expect(await scalar('SELECT count(*)::int c FROM catalog_source_families')).toBe(16);
    expect(
      await scalar(
        "SELECT count(*)::int c FROM products p JOIN categories c ON c.id=p.category_id WHERE c.slug='perde'",
      ),
    ).toBe(33);
    // each set plans NOOP for its own products and re-applies nothing
    expect((await g1a.planNow()).counts).toMatchObject({ CREATE: 0, NOOP: 15, CONFLICT: 0 });
    expect((await g3a.planNow()).counts).toMatchObject({ CREATE: 0, NOOP: 33, CONFLICT: 0 });
    const again = await g3a.planNow();
    expect((await apply(db, { ...g3a.base, planSha256: again.planSha256 })).batchId).toBeNull();
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(16);

    // rolling the curtains back removes only them (11 families, 33 products); the doors stay whole
    const rolled = await rollback(db, await batchAck(curtains.result.batchId!));
    expect(rolled.retained).toEqual([]);
    expect(rolled.removed).toHaveLength(33);
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(15);
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(5);
    expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(15);
    const doorsBack = await rollback(db, await batchAck(doors.result.batchId!));
    expect(doorsBack.retained).toEqual([]);
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(0);
  }, 300_000);

  async function expectFamilies(batchId: string, count: number) {
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(count);
    expect(await scalar('SELECT count(*)::int c FROM product_family_members')).toBe(count * 3);
    const provenance = await q(
      'SELECT batch_id, source, product_key, family_id, anchor_product_id FROM catalog_source_families ORDER BY family_id',
    );
    expect(provenance.rows).toHaveLength(count);
    for (const row of provenance.rows) expect(row.source).toBe('renoda-fixture');
    const members = await q(
      `SELECT m.family_id, m.label, m.axis::text axis, m.is_default, m.sort_order, p.vendor_id, f.vendor_id AS family_vendor
         FROM product_family_members m JOIN products p ON p.id=m.product_id JOIN product_families f ON f.id=m.family_id
        ORDER BY m.family_id, m.sort_order`,
    );
    const byFamily = new Map<string, typeof members.rows>();
    for (const row of members.rows)
      byFamily.set(row.family_id, [...(byFamily.get(row.family_id) ?? []), row]);
    expect(byFamily.size).toBe(count);
    for (const rows of byFamily.values()) {
      expect(rows.map((r) => r.label)).toEqual(['140 cm', '200 cm', '280 cm']);
      expect(rows.map((r) => r.sort_order)).toEqual([0, 1, 2]);
      expect(rows.map((r) => r.axis)).toEqual(['SIZE', 'SIZE', 'SIZE']);
      expect(rows.map((r) => r.is_default)).toEqual([false, true, false]);
      expect(rows.every((r) => r.vendor_id === r.family_vendor)).toBe(true);
    }
    for (const row of provenance.rows) {
      const anchor = (
        await q('SELECT label, is_default FROM product_family_members WHERE product_id=$1', [
          row.anchor_product_id,
        ])
      ).rows[0];
      expect(anchor).toEqual({ label: '200 cm', is_default: true });
      expect(row.batch_id).toBe(batchId);
    }
  }
});
