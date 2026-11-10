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
 * CV2-16g2a: the PVC window and balcony door set (33 products, kind opening) through verify -> plan -> apply (canary, then rest, hidden) ->
 * reactivate -> NOOP -> rest-first rollback on a scratch database, with the `product_opening_specs` rows and the 12 SIZE families, and g1a applied side
 * by side. Opt-in (`CV216_SCRATCH_DB=1`): it creates
 * `keyif_cv216_scratch_<8hex>` on the local Postgres (credentials from the repo `.env` or the file named by `CV216_SCRATCH_ENV`, never
 * printed), applies every migration, and drops the database. It never touches any other database.
 */
const enabled = process.env.CV216_SCRATCH_DB === '1';
const repo = join(__dirname, '../../../..');
const CANARY = OPENING_SETS.g2a.canaryModelIds;

describe.skipIf(!enabled)(
  'CV2-16g2a PVC window and balcony door delta on a scratch database',
  () => {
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

    const prepare = async (set: 'g1a' | 'g2a') => {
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

    it('g2a: canary (1 hidden window) -> rest (32 hidden, 12 families, 33 spec rows) -> reactivate -> 33 NOOP -> rest-first rollback', async () => {
      const { delta, planNow, base } = await prepare('g2a');
      const first = await planNow();
      expect(first.counts).toEqual({ CREATE: 33, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
      expect(first.uploadPlan).toHaveLength(132);

      const canary = await apply(db, { ...base, planSha256: first.planSha256, only: CANARY });
      expect(await scalar('SELECT count(*)::int c FROM products')).toBe(1);
      expect(await scalar("SELECT count(*)::int c FROM products WHERE status='INACTIVE'")).toBe(1);
      // the canary is a window: one spec row, WINDOW / TILT_TURN, sill 0.90, clear size = nominal; no family is complete yet
      const spec = (
        await q(
          `SELECT s.opening_type::text AS type, s.operation::text AS operation, s.clear_width::float AS w, s.clear_height::float AS h, s.sill_height::float AS sill
           FROM product_opening_specs s`,
        )
      ).rows;
      expect(spec).toEqual([{ type: 'WINDOW', operation: 'TILT_TURN', w: 0.9, h: 1.2, sill: 0.9 }]);
      expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(0);
      const row = (
        await q(
          `SELECT p.name, p.anchor_type::text anchor, p.fixture_type::text fixture, p.price, p.width::float w, p.height::float h, c.slug AS category
           FROM products p JOIN categories c ON c.id=p.category_id`,
        )
      ).rows[0];
      expect(row).toMatchObject({
        name: 'PVC Pencere, Tek Kanat Vasistas, Beyaz — 90 × 120 cm',
        anchor: 'WALL',
        fixture: 'NONE',
        category: 'pencere',
      });
      expect(Number(row.price)).toBe(5000);
      // the stored outer size is the measured one: width = nominal, height = nominal + 0.02
      expect(row.w).toBeCloseTo(0.9, 3);
      expect(row.h).toBeCloseTo(1.22, 3);

      const second = await planNow();
      expect(second.counts).toEqual({ CREATE: 32, NOOP: 1, CONFLICT: 0, BLOCK: 0 });
      const rest = await apply(db, {
        ...base,
        planSha256: second.planSha256,
        afterCanary: { batchId: canary.batchId!, modelIds: CANARY },
      });
      expect(await scalar('SELECT count(*)::int c FROM products')).toBe(33);
      expect(await scalar("SELECT count(*)::int c FROM products WHERE status='ACTIVE'")).toBe(0);
      expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(33);
      expect(await scalar('SELECT count(*)::int c FROM product_images')).toBe(66);
      expect(await scalar('SELECT count(*)::int c FROM assets_3d')).toBe(33);
      const bySpec = (
        await q(
          `SELECT s.opening_type::text AS type, s.operation::text AS operation, round(s.sill_height::numeric, 2)::float AS sill, count(*)::int AS n
           FROM product_opening_specs s GROUP BY 1, 2, 3 ORDER BY 1, 2`,
        )
      ).rows;
      expect(bySpec).toEqual([
        { type: 'DOOR', operation: 'SINGLE_LEAF', sill: 0, n: 6 },
        { type: 'WINDOW', operation: 'DOUBLE_LEAF', sill: 0.9, n: 9 },
        { type: 'WINDOW', operation: 'FIXED', sill: 0.9, n: 9 },
        { type: 'WINDOW', operation: 'TILT_TURN', sill: 0.9, n: 9 },
      ]);

      await expectFamilies(rest.batchId!, 12);
      const prices = loadOpeningDefaults(
        OPENING_SET_DEFAULTS_BYTES.g2a,
        OPENING_SETS.g2a.assetIds,
        OPENING_SETS.g2a,
      ).productPrices;
      for (const s of delta.verified.selected) {
        const r = (
          await q('SELECT price, name, description FROM products WHERE id=$1', [s.ids.productId])
        ).rows[0];
        expect(Number(r.price), s.record.modelId).toBe(prices[s.record.modelId]);
        expect(r.name).toBe(s.record.nameTr);
        expect(r.description).toBe(delta.descriptions[s.modelKey]);
        expect(r.description).toContain('4+16+4 ısıcam');
      }

      // idempotent: 33 NOOP, a re-apply writes nothing and no second family row appears
      const third = await planNow();
      expect(third.counts).toEqual({ CREATE: 0, NOOP: 33, CONFLICT: 0, BLOCK: 0 });
      expect((await apply(db, { ...base, planSha256: third.planSha256 })).batchId).toBeNull();
      expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(12);

      expect((await changeStatus(db, await batchAck(canary.batchId!), 'REACTIVATE')).changed).toBe(
        1,
      );
      expect((await changeStatus(db, await batchAck(rest.batchId!), 'REACTIVATE')).changed).toBe(
        32,
      );
      expect(await scalar("SELECT count(*)::int c FROM products WHERE status='ACTIVE'")).toBe(33);

      // rollback, rest first: the canary alone is retained while the rest batch owns its family
      const early = await rollback(db, await batchAck(canary.batchId!));
      expect(early.retained).toHaveLength(1);
      const restResult = await rollback(db, await batchAck(rest.batchId!));
      expect(restResult.retained).toEqual([]);
      expect(restResult.removed).toHaveLength(32);
      expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(0);
      expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(1);
      const last = await rollback(db, await batchAck(canary.batchId!));
      expect(last.retained).toEqual([]);
      expect(await scalar('SELECT count(*)::int c FROM products')).toBe(0);
      expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(0);
      expect((await planNow()).counts.CREATE).toBe(33);
    }, 240_000);

    it('g1a and g2a apply side by side: 5 + 12 families, 15 + 33 spec rows, and rolling g2a back leaves g1a whole', async () => {
      const g1a = await prepare('g1a');
      const g2a = await prepare('g2a');
      const applyAll = async (p: Awaited<ReturnType<typeof prepare>>) => {
        const plan = await p.planNow();
        return { plan, result: await apply(db, { ...p.base, planSha256: plan.planSha256 }) };
      };
      const doors = await applyAll(g1a);
      expect(doors.plan.counts.CREATE).toBe(15);
      const windows = await applyAll(g2a);
      expect(windows.plan.counts.CREATE).toBe(33);
      expect(await scalar('SELECT count(*)::int c FROM products')).toBe(48);
      expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(48);
      expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(17);
      expect(await scalar('SELECT count(*)::int c FROM product_family_members')).toBe(48);
      // the balcony doors land in kapi beside the g1a doors, the windows in pencere
      expect(
        await scalar(
          "SELECT count(*)::int c FROM products p JOIN categories c ON c.id=p.category_id WHERE c.slug='kapi'",
        ),
      ).toBe(21);
      expect(
        await scalar(
          "SELECT count(*)::int c FROM products p JOIN categories c ON c.id=p.category_id WHERE c.slug='pencere'",
        ),
      ).toBe(27);
      expect((await g1a.planNow()).counts).toMatchObject({ CREATE: 0, NOOP: 15, CONFLICT: 0 });
      expect((await g2a.planNow()).counts).toMatchObject({ CREATE: 0, NOOP: 33, CONFLICT: 0 });

      const rolled = await rollback(db, await batchAck(windows.result.batchId!));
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

    /** Every family has 2 (balcony door) or 3 members ordered by area, labelled "W × H cm", one default that is the anchor. */
    async function expectFamilies(batchId: string, count: number) {
      expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(count);
      expect(await scalar('SELECT count(*)::int c FROM product_family_members')).toBe(33);
      const provenance = await q(
        'SELECT batch_id, source, product_key, family_id, anchor_product_id FROM catalog_source_families ORDER BY family_id',
      );
      expect(provenance.rows).toHaveLength(count);
      for (const row of provenance.rows) expect(row.source).toBe('renoda-fixture');
      const members = await q(
        `SELECT m.family_id, m.label, m.axis::text axis, m.is_default, m.sort_order, p.vendor_id, f.vendor_id AS family_vendor,
              p.width::float * p.height::float AS area
         FROM product_family_members m JOIN products p ON p.id=m.product_id JOIN product_families f ON f.id=m.family_id
        ORDER BY m.family_id, m.sort_order`,
      );
      const byFamily = new Map<string, typeof members.rows>();
      for (const row of members.rows)
        byFamily.set(row.family_id, [...(byFamily.get(row.family_id) ?? []), row]);
      expect(byFamily.size).toBe(count);
      expect([...byFamily.values()].map((rows) => rows.length).sort()).toEqual([
        2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3, 3,
      ]);
      for (const rows of byFamily.values()) {
        expect(rows.map((r) => r.sort_order)).toEqual(rows.map((_, i) => i));
        expect(rows.every((r) => r.axis === 'SIZE')).toBe(true);
        expect(rows.every((r) => /^\d+ × \d+ cm$/.test(r.label))).toBe(true);
        expect(rows.filter((r) => r.is_default)).toHaveLength(1);
        // ordered by area
        const areas = rows.map((r) => r.area as number);
        expect([...areas].sort((a, b) => a - b)).toEqual(areas);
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
  },
);
