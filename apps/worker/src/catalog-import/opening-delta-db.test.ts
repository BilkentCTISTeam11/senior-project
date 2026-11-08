import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  OPENING_CANARY_MODEL_IDS,
  loadOpeningDefaults,
} from '@keyif/catalog-manifest/opening-delta';
import { planSeedImport, planSourceOf, type PlanInput } from '@keyif/catalog-manifest/seed-import';
import { verifiedOpeningScenario } from '../catalog/testing/opening-fixtures.js';
import { apply, type ApplyInput } from './apply.js';
import type { ImportTarget } from './profile.js';
import { changeStatus, rollback } from './rollback.js';
import { requireVendorFreePlan, scopeOfSource, snapshot } from './snapshot.js';

/**
 * CV2-16d1 spike (spec section 2.2): verify -> plan -> apply (canary, then rest, hidden) -> reactivate -> NOOP -> rollback on a scratch
 * database, with ZERO edits to any shared pin. Opt-in (`CV216_SCRATCH_DB=1`): it creates `keyif_cv216_scratch_<8hex>` on the local Postgres
 * (credentials from the repo `.env` or the file named by `CV216_SCRATCH_ENV`, never printed), applies every migration, and drops the
 * database. It never touches any other database.
 */
const enabled = process.env.CV216_SCRATCH_DB === '1';
const repo = join(__dirname, '../../../..');

describe.skipIf(!enabled)('CV2-16d1 opening delta on a scratch database (the spike)', () => {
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

  it('verify -> plan -> canary (2 hidden) -> rest (6 hidden, recomputed sha) -> reactivate -> 8 NOOP -> rollback', async () => {
    const { delta } = await verifiedOpeningScenario();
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
    };

    const first = await planNow();
    expect(first.counts).toEqual({ CREATE: 8, NOOP: 0, CONFLICT: 0, BLOCK: 0 });

    // canary: one door and one window, hidden; an unknown --only id is refused before any write
    await expect(
      apply(db, { ...base, planSha256: first.planSha256, only: ['no-such-model'] }),
    ).rejects.toThrow('only_unknown_model');
    const canary = await apply(db, {
      ...base,
      planSha256: first.planSha256,
      only: OPENING_CANARY_MODEL_IDS,
    });
    expect(canary.batchId).toBeTruthy();
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(2);
    expect(await scalar("SELECT count(*)::int c FROM products WHERE status='INACTIVE'")).toBe(2);
    expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(2);
    expect(
      (
        await q(
          `SELECT p.slug, s.opening_type::text t, s.operation::text o, s.clear_width, s.clear_height, s.sill_height, s.slide_depth, s.stack_hint
             FROM product_opening_specs s JOIN products p ON p.id=s.product_id ORDER BY s.opening_type::text`,
        )
      ).rows.map(({ slug: _slug, ...row }) => row),
    ).toEqual([
      {
        t: 'DOOR',
        o: 'SINGLE_LEAF',
        clear_width: 0.9,
        clear_height: 2.1,
        sill_height: 0,
        slide_depth: null,
        stack_hint: null,
      },
      {
        t: 'WINDOW',
        o: 'DOUBLE_LEAF',
        clear_width: 1.2,
        clear_height: 1.3,
        sill_height: 0.9,
        slide_depth: null,
        stack_hint: null,
      },
    ]);
    // the DB CHECKs are the second line of defence
    await q('BEGIN');
    await expect(
      q("UPDATE product_opening_specs SET sill_height=0.3 WHERE opening_type='DOOR'"),
    ).rejects.toMatchObject({ code: '23514' });
    await q('ROLLBACK');
    await q('BEGIN');
    await expect(
      q("UPDATE product_opening_specs SET slide_depth=0.2 WHERE operation='SINGLE_LEAF'"),
    ).rejects.toMatchObject({ code: '23514' });
    await q('ROLLBACK');

    // the plan after the canary: 2 NOOP + 6 CREATE, and a different sha
    const second = await planNow();
    expect(second.counts).toEqual({ CREATE: 6, NOOP: 2, CONFLICT: 0, BLOCK: 0 });
    expect(second.planSha256).not.toBe(first.planSha256);
    // the canary's own sha is refused; a wrong canary batch is refused; the right one proceeds
    await expect(
      apply(db, {
        ...base,
        planSha256: first.planSha256,
        afterCanary: { batchId: canary.batchId!, modelIds: OPENING_CANARY_MODEL_IDS },
      }),
    ).rejects.toThrow('plan_stale');
    await expect(
      apply(db, {
        ...base,
        planSha256: second.planSha256,
        afterCanary: { batchId: 'nope', modelIds: OPENING_CANARY_MODEL_IDS },
      }),
    ).rejects.toThrow('canary_batch_mismatch');
    await expect(
      apply(db, {
        ...base,
        planSha256: second.planSha256,
        afterCanary: { batchId: canary.batchId!, modelIds: ['door-flat-oak-900x2100'] },
      }),
    ).rejects.toThrow('canary_batch_mismatch');
    const rest = await apply(db, {
      ...base,
      planSha256: second.planSha256,
      afterCanary: { batchId: canary.batchId!, modelIds: OPENING_CANARY_MODEL_IDS },
    });
    expect(rest.batchId).toBeTruthy();
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(8);
    expect(await scalar("SELECT count(*)::int c FROM products WHERE status='ACTIVE'")).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(8);
    expect(await scalar('SELECT count(*)::int c FROM product_images')).toBe(16);
    expect(await scalar('SELECT count(*)::int c FROM assets_3d')).toBe(8);
    expect(
      await scalar("SELECT count(*)::int c FROM catalog_import_vendors WHERE slug='renoda-studyo'"),
    ).toBe(1);

    // the batches say how many rows they wrote (the plan counts after a canary still say CREATE 8)
    const created = async (id: string) =>
      (await q("SELECT counts->>'created' AS c FROM catalog_import_batches WHERE id=$1", [id]))
        .rows[0].c;
    expect([await created(canary.batchId!), await created(rest.batchId!)]).toEqual(['2', '6']);
    // the stored price is the reviewed overlay price of each model, not the hash-derived one
    const prices = loadOpeningDefaults().productPrices;
    for (const s of delta.verified.selected)
      expect(
        Number(
          (await q('SELECT price FROM products WHERE id=$1', [s.ids.productId])).rows[0].price,
        ),
        s.record.modelId,
      ).toBe(prices[s.record.modelId]);

    // the third plan is 8 NOOP
    const third = await planNow();
    expect(third.counts).toEqual({ CREATE: 0, NOOP: 8, CONFLICT: 0, BLOCK: 0 });

    // reactivate = the ACTIVE flip, per batch; deactivate is the kill switch and reactivate brings it back
    const batchRow = async (id: string) =>
      (await q('SELECT plan_sha256 FROM catalog_import_batches WHERE id=$1', [id])).rows[0]
        .plan_sha256 as string;
    const ack = async (id: string) => ({
      batchId: id,
      planSha256: await batchRow(id),
      yes: true,
      target,
    });
    expect((await changeStatus(db, await ack(canary.batchId!), 'REACTIVATE')).changed).toBe(2);
    expect(await scalar("SELECT count(*)::int c FROM products WHERE status='ACTIVE'")).toBe(2);
    expect((await changeStatus(db, await ack(canary.batchId!), 'DEACTIVATE')).changed).toBe(2);
    expect((await changeStatus(db, await ack(canary.batchId!), 'REACTIVATE')).changed).toBe(2);
    expect((await changeStatus(db, await ack(rest.batchId!), 'REACTIVATE')).changed).toBe(6);
    expect(await scalar("SELECT count(*)::int c FROM products WHERE status='ACTIVE'")).toBe(8);

    // rollback removes every product and spec row (no design references them)
    // the canary batch first (it owns the importer vendor), then the rest
    for (const id of [canary.batchId!, rest.batchId!]) {
      const result = await rollback(db, await ack(id));
      expect(result.retained).toEqual([]);
    }
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM catalog_source_models')).toBe(0);
    expect((await planNow()).counts.CREATE).toBe(8);
  }, 180_000);
});
