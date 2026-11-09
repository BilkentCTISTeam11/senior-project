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
 * CV2-16g1a (spec rev 2 section 7): verify -> plan -> apply (canary, then rest, hidden) -> reactivate -> NOOP -> rollback on a scratch
 * database, with ZERO edits to any shared pin. Opt-in (`CV216_SCRATCH_DB=1`): it creates `keyif_cv216_scratch_<8hex>` on the local Postgres
 * (credentials from the repo `.env` or the file named by `CV216_SCRATCH_ENV`, never printed), applies every migration, and drops the
 * database. It never touches any other database.
 */
const enabled = process.env.CV216_SCRATCH_DB === '1';
const repo = join(__dirname, '../../../..');

describe.skipIf(!enabled)('CV2-16g1a opening delta on a scratch database', () => {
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

  it('verify -> plan -> canary (1 hidden) -> rest (14 hidden, 5 families of 3) -> reactivate -> 15 NOOP -> rollback', async () => {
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
      descriptions: delta.descriptions,
      families: delta.families,
    };

    const first = await planNow();
    expect(first.counts).toEqual({ CREATE: 15, NOOP: 0, CONFLICT: 0, BLOCK: 0 });

    // canary: one door, hidden; an unknown --only id is refused before any write
    await expect(
      apply(db, { ...base, planSha256: first.planSha256, only: ['no-such-model'] }),
    ).rejects.toThrow('only_unknown_model');
    const canary = await apply(db, {
      ...base,
      planSha256: first.planSha256,
      only: OPENING_CANARY_MODEL_IDS,
    });
    expect(canary.batchId).toBeTruthy();
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(1);
    expect(await scalar("SELECT count(*)::int c FROM products WHERE status='INACTIVE'")).toBe(1);
    expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(1);
    // the canary completes no family (its siblings do not exist yet), so none is written
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM catalog_source_families')).toBe(0);
    expect(
      (
        await q(
          `SELECT s.opening_type::text t, s.operation::text o, s.clear_width, s.clear_height, s.sill_height, s.slide_depth, s.stack_hint, s.slide_mode::text sm
             FROM product_opening_specs s`,
        )
      ).rows,
    ).toEqual([
      {
        t: 'DOOR',
        o: 'SINGLE_LEAF',
        clear_width: 0.842,
        clear_height: 2.019,
        sill_height: 0,
        slide_depth: null,
        stack_hint: null,
        sm: null,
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

    // the plan after the canary: 1 NOOP + 14 CREATE, and a different sha
    const second = await planNow();
    expect(second.counts).toEqual({ CREATE: 14, NOOP: 1, CONFLICT: 0, BLOCK: 0 });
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
        afterCanary: { batchId: canary.batchId!, modelIds: ['kapi-duz-mese-76'] },
      }),
    ).rejects.toThrow('canary_batch_mismatch');
    const rest = await apply(db, {
      ...base,
      planSha256: second.planSha256,
      afterCanary: { batchId: canary.batchId!, modelIds: OPENING_CANARY_MODEL_IDS },
    });
    expect(rest.batchId).toBeTruthy();
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(15);
    expect(await scalar("SELECT count(*)::int c FROM products WHERE status='ACTIVE'")).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(15);
    expect(await scalar('SELECT count(*)::int c FROM product_images')).toBe(30);
    expect(await scalar('SELECT count(*)::int c FROM assets_3d')).toBe(15);
    expect(
      await scalar("SELECT count(*)::int c FROM catalog_import_vendors WHERE slug='renoda-studyo'"),
    ).toBe(1);

    // 5 SIZE families of 3, written by the rest batch (the canary's family completes there)
    await expectFamilies(rest.batchId!);

    // the batches say how many rows they wrote (the plan counts after a canary still say CREATE 15)
    const created = async (id: string) =>
      (await q("SELECT counts->>'created' AS c FROM catalog_import_batches WHERE id=$1", [id]))
        .rows[0].c;
    expect([await created(canary.batchId!), await created(rest.batchId!)]).toEqual(['1', '14']);
    // the stored price, name and description are the reviewed ones, not the hash-derived ones
    const prices = loadOpeningDefaults().productPrices;
    for (const s of delta.verified.selected) {
      const row = (
        await q('SELECT price, name, description FROM products WHERE id=$1', [s.ids.productId])
      ).rows[0];
      expect(Number(row.price), s.record.modelId).toBe(prices[s.record.modelId]);
      expect(row.name).toBe(s.record.nameTr);
      expect(row.description).toBe(delta.descriptions[s.modelKey]);
      expect(row.description).toContain('Açılım yönü editörde seçilir.');
    }

    // the third plan is 15 NOOP and a re-apply writes nothing (no second family row either)
    const third = await planNow();
    expect(third.counts).toEqual({ CREATE: 0, NOOP: 15, CONFLICT: 0, BLOCK: 0 });
    expect((await apply(db, { ...base, planSha256: third.planSha256 })).batchId).toBeNull();
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(5);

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
    expect((await changeStatus(db, await ack(canary.batchId!), 'REACTIVATE')).changed).toBe(1);
    expect(await scalar("SELECT count(*)::int c FROM products WHERE status='ACTIVE'")).toBe(1);
    expect((await changeStatus(db, await ack(canary.batchId!), 'DEACTIVATE')).changed).toBe(1);
    expect((await changeStatus(db, await ack(canary.batchId!), 'REACTIVATE')).changed).toBe(1);
    expect((await changeStatus(db, await ack(rest.batchId!), 'REACTIVATE')).changed).toBe(14);
    expect(await scalar("SELECT count(*)::int c FROM products WHERE status='ACTIVE'")).toBe(15);

    // rollback. The canary's product is a member of a family the REST batch owns, so rolling the canary back first keeps it (nothing is lost);
    // the rest batch then drops the families and its 14 products, and the canary batch finishes.
    const early = await rollback(db, await ack(canary.batchId!));
    expect(early.retained).toHaveLength(1);
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(15);
    const restResult = await rollback(db, await ack(rest.batchId!));
    expect(restResult.retained).toEqual([]);
    expect(restResult.removed).toHaveLength(14);
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM product_family_members')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM catalog_source_families')).toBe(0);
    const last = await rollback(db, await ack(canary.batchId!));
    expect(last.retained).toEqual([]);
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM product_opening_specs')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM catalog_source_models')).toBe(0);
    expect((await planNow()).counts.CREATE).toBe(15);
  }, 180_000);

  it('a single hidden run of all 15 writes the 5 families in its own batch, and rollback leaves no family row', async () => {
    const { delta } = await verifiedOpeningScenario();
    const planInput: PlanInput = { verified: delta.verified, imageFormats: delta.imageFormats };
    const plan = planSeedImport({
      ...planInput,
      snapshot: requireVendorFreePlan(
        await snapshot(db, false, scopeOfSource(planSourceOf(planInput))),
      ),
    });
    const result = await apply(db, {
      plan: planInput,
      target,
      yes: true,
      toolCommit: 'abcdef1',
      planSha256: plan.planSha256,
      staged: delta.staged as ApplyInput['staged'],
      verifyPublicObject: async ({ bytes }) => ({ status: 200, bytes }),
      initialStatus: 'INACTIVE',
      descriptions: delta.descriptions,
      families: delta.families,
    });
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(15);
    await expectFamilies(result.batchId!);
    const ackAll = {
      batchId: result.batchId!,
      planSha256: plan.planSha256,
      yes: true,
      target,
    };
    const someMember = delta.verified.selected[0]!.ids.productId;
    // 1. a foreign member in a family: the rollback refuses (fail closed) and changes nothing
    await q(
      `INSERT INTO products (id,kind,vendor_id,category_id,name,slug,description,price,currency,width,depth,height,anchor_type,fixture_type,materials,colours,style_tags,status,is_bundle,updated_at)
       SELECT 'foreign-extra',kind,vendor_id,category_id,'Foreign','foreign-extra','',price,currency,width,depth,height,anchor_type,fixture_type,materials,colours,style_tags,status,is_bundle,updated_at
         FROM products WHERE id=$1`,
      [someMember],
    );
    await q(
      `INSERT INTO product_family_members (product_id,family_id,label,axis,is_default,sort_order)
       SELECT 'foreign-extra',family_id,'Foreign','SIZE',false,9 FROM product_family_members WHERE product_id=$1`,
      [someMember],
    );
    await expect(rollback(db, ackAll)).rejects.toThrow('opening_family_foreign_member');
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(16);
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(5);
    await q("DELETE FROM product_family_members WHERE product_id='foreign-extra'");
    await q("DELETE FROM products WHERE id='foreign-extra'");
    // 2. the keep branch: a member referenced from outside (a favourite) keeps its family whole and every product of the batch
    await q(
      "INSERT INTO users (id,email,password_hash,role,name,email_verified,updated_at) VALUES ('fav-user','fav@example.invalid','x','END_USER','Fav',true,(now() AT TIME ZONE 'UTC'))",
    );
    await q("INSERT INTO favorites (id,user_id,product_id) VALUES ('fav-1','fav-user',$1)", [
      someMember,
    ]);
    const kept = await rollback(db, ackAll);
    // only the favourited member's family (3 products) is kept whole; the other four families and their 12 products go
    expect(kept.retained).toHaveLength(3);
    expect(kept.removed).toHaveLength(12);
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(1);
    expect(await scalar('SELECT count(*)::int c FROM catalog_source_families')).toBe(1);
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(3);
    await q("DELETE FROM favorites WHERE id='fav-1'");
    await q("DELETE FROM users WHERE id='fav-user'");
    // 3. unreferenced again: the retried rollback (the batch stays APPLIED while something is retained) removes the rest
    const rolled = await rollback(db, ackAll);
    expect(rolled.retained).toEqual([]);
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM product_family_members')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM catalog_source_families')).toBe(0);
    expect(await scalar('SELECT count(*)::int c FROM products')).toBe(0);
  }, 180_000);

  async function expectFamilies(batchId: string) {
    expect(await scalar('SELECT count(*)::int c FROM product_families')).toBe(5);
    expect(await scalar('SELECT count(*)::int c FROM product_family_members')).toBe(15);
    const provenance = await q(
      'SELECT batch_id, source, product_key, family_id, anchor_product_id FROM catalog_source_families ORDER BY family_id',
    );
    expect(provenance.rows).toHaveLength(5);
    for (const row of provenance.rows) expect(row.source).toBe('renoda-fixture');
    const members = await q(
      `SELECT m.family_id, m.label, m.axis::text axis, m.is_default, m.sort_order, p.name, p.vendor_id, f.vendor_id AS family_vendor
         FROM product_family_members m JOIN products p ON p.id=m.product_id JOIN product_families f ON f.id=m.family_id
        ORDER BY m.family_id, m.sort_order`,
    );
    const byFamily = new Map<string, typeof members.rows>();
    for (const row of members.rows)
      byFamily.set(row.family_id, [...(byFamily.get(row.family_id) ?? []), row]);
    expect(byFamily.size).toBe(5);
    for (const rows of byFamily.values()) {
      expect(rows.map((r) => r.label)).toEqual(['76 cm', '86 cm', '96 cm']);
      expect(rows.map((r) => r.sort_order)).toEqual([0, 1, 2]);
      expect(rows.map((r) => r.axis)).toEqual(['SIZE', 'SIZE', 'SIZE']);
      expect(rows.map((r) => r.is_default)).toEqual([false, true, false]);
      expect(rows.every((r) => r.vendor_id === r.family_vendor)).toBe(true);
    }
    // the provenance anchor is the default (86) member of its family
    for (const row of provenance.rows) {
      const anchor = (
        await q('SELECT label, is_default FROM product_family_members WHERE product_id=$1', [
          row.anchor_product_id,
        ])
      ).rows[0];
      expect(anchor).toEqual({ label: '86 cm', is_default: true });
      expect(row.batch_id).toBe(batchId);
    }
  }
});
