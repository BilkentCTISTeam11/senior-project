import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadNamedSurfaceSet, surfaceIds } from '@keyif/catalog-manifest/surface-import';
import { importerRefoldPairs, legacySeedSlug } from '@keyif/catalog-manifest/slug-refold';
import { run } from '../src/catalog-import/cli.js';

/**
 * CV2-17 DB-check / rehearsal (spec §6.2, §7). Runs ONLY against a scratch database `keyif_cv216_scratch_<8 hex>` that the operator created
 * with `prisma migrate deploy` + `seed:bootstrap` and drops afterwards; the check refuses any other name. It seeds the committed W1a/W1b
 * records as live-shaped fixture rows (ids, names and pre-CV2-17 slugs of the frozen sets, bound in catalog_source_products; kind OBJECT,
 * because the refold never reads the kind) plus synthetic vendor products for every D3 case, then drives `refold-slugs` through the real
 * CLI (`--kind slug-refold`, profile `scratch`): plan, canary, revert of the canary only, the full run, the vendor scope, faults, and the
 * revert of every run. No object storage, no network.
 *
 *   CV217_DB_REVIEWED=1 CV217_SCRATCH_URL=postgresql://keyif:keyif@localhost:5432/keyif_cv216_scratch_<hex>?schema=public \
 *     [CV217_EVIDENCE=/abs/path.json] npx vitest run --config vitest.slug-refold.config.ts
 */
const SCRATCH = /^keyif_cv216_scratch_[a-f0-9]{8}$/;
const MARK = 'c217abc';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;
let db: pg.Client;
let env: Record<string, string>;
const evidence: Record<string, unknown> = {};
const DOT = String.fromCharCode(0x307);
const ts = Date.UTC(2026, 9, 1).toString(36);

async function cli(argv: string[]): Promise<{ code: number | string; out: Loose[] }> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    const code = await run(argv, env);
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
const base = ['--kind', 'slug-refold', '--profile', 'scratch'];
const plan = async (scope: string, only?: string) => {
  const r = await cli(['plan', ...base, '--scope', scope, ...(only ? ['--only', only] : [])]);
  expect(r.code).toBe(0);
  return last(r);
};
const apply = (scope: string, sha: string, only?: string, ack = sha.slice(0, 12)) =>
  cli([
    'apply',
    ...base,
    '--scope',
    scope,
    ...(only ? ['--only', only] : []),
    '--plan-sha256',
    sha,
    '--ack',
    ack,
    '--yes',
    '--tool-commit',
    MARK,
  ]);
const revert = (runId: string, rows: string, ack = `${runId}:${rows.slice(0, 12)}`) =>
  cli(['revert', ...base, '--run', runId, '--rows-sha256', rows, '--ack', ack, '--yes']);
const one = async (sql: string, args: unknown[] = []) =>
  (await db.query(sql, args)).rows[0] as Loose;
const slugFingerprint = async () =>
  (await one(`SELECT md5(string_agg(id || '=' || slug, ',' ORDER BY id)) AS h FROM products`))
    .h as string;

const pairs = importerRefoldPairs();
const tiles = pairs.find((p) => p.productKey === 'ambientcg:tiles071')!;
const ids = {
  vendor: randomUUID(),
  user: randomUUID(),
  category: randomUUID(),
  batch: randomUUID(),
};
/** [id, name, slug, extra] — every D3 case of spec §6.2. */
const VENDOR: [string, string, string, Loose?][] = [
  ['cv217-v01', 'İç Mekan Lambası', 'i-c-mekan-lambasi'],
  ['cv217-v02', 'Kâse', 'k-se'],
  ['cv217-v03', 'Café', 'caf'],
  ['cv217-v04', `Bi${DOT}r Masa`, 'bi-r-masa'],
  ['cv217-v05', 'Kâse', 'k-se-2'],
  ['cv217-v06', 'Îmaj Ûmit Sehpa', 'maj-mit-sehpa-73'],
  ['cv217-v07', `${'a'.repeat(69)} İ`, `${'a'.repeat(69)}-`],
  ['cv217-v08', 'Kâse Büyük', `k-se-buyuk-${ts}`],
  ['cv217-v09', 'Kâse (yeni ad)', 'eski-ad'],
  ['cv217-v10', 'Plain Chair', 'plain-chair'],
  ['cv217-v11', 'Kâse Taken Down', 'k-se-taken-down', { taken_down_at: new Date() }],
  ['cv217-v12', 'Kâse Deleted', 'k-se-deleted', { deleted_at: new Date() }],
];

beforeAll(async () => {
  expect(process.env.CV217_DB_REVIEWED).toBe('1');
  const url = new URL(process.env.CV217_SCRATCH_URL ?? '');
  const name = url.pathname.slice(1);
  expect(SCRATCH.test(name)).toBe(true);
  expect(['localhost', '127.0.0.1']).toContain(url.hostname);
  env = {
    DATABASE_URL: url.href,
    CATALOG_IMPORT_SCRATCH_DB: name,
    S3_BUCKET: 'keyif-catalog',
    ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog',
  };
  db = new pg.Client({ connectionString: url.href });
  await db.connect();
  expect((await one('SELECT current_database() AS d')).d).toBe(name);
  evidence.database = name;

  // Fixtures: one approved vendor, one leaf, one BULK_SURFACE batch, the 143 W1a/W1b records bound, the synthetic vendor products.
  // One transaction: a failed fixture step leaves nothing behind.
  await db.query('BEGIN');
  await db.query(
    `INSERT INTO users (id,email,password_hash,role,name,updated_at) VALUES ($1,'cv217-vendor@test.local','x','VENDOR_USER','CV217',now())`,
    [ids.user],
  );
  await db.query(
    `INSERT INTO vendor_profiles (id,user_id,company_name,slug,tax_id,status,plan_id,updated_at)
     VALUES ($1,$2,'CV217 Vendor','cv217-vendor','1234567890','APPROVED',(SELECT id FROM plan_definitions WHERE code='vendor_free'),now())`,
    [ids.vendor, ids.user],
  );
  await db.query(`INSERT INTO categories (id,name,slug,depth) VALUES ($1,'CV217','cv217-leaf',0)`, [
    ids.category,
  ]);
  const sha = (c: string) => c.repeat(64);
  await db.query(
    `INSERT INTO catalog_import_batches (id,kind,status,profile,tool_commit,plan_sha256,upload_plan_sha256,manifests_sha256,registry_sha256,
       report_sha256,selection_sha256,counts) VALUES ($1,'BULK_SURFACE','APPLIED','scratch','c217abc',$2,$2,$2,$2,$2,$2,'{}')`,
    [ids.batch, sha('a')],
  );
  const product = (id: string, name: string, slug: string, extra: Loose = {}) =>
    db.query(
      `INSERT INTO products (id,vendor_id,category_id,name,slug,price,width,depth,height,status,updated_at,taken_down_at,deleted_at)
       VALUES ($1,$2,$3,$4,$5,100,1,1,0.01,'ACTIVE',now(),$6,$7)`,
      [
        id,
        ids.vendor,
        ids.category,
        name,
        slug,
        extra.taken_down_at ?? null,
        extra.deleted_at ?? null,
      ],
    );
  let records = 0;
  for (const set of ['w1a', 'w1b'] as const)
    for (const r of loadNamedSurfaceSet(set).set.records) {
      const productId = surfaceIds(r).productId;
      await product(productId, r.nameTr, legacySeedSlug(r.nameTr, r.productKey));
      await db.query(
        `INSERT INTO catalog_source_products (id,batch_id,source,product_key,product_id) VALUES ($1,$2,$3,$4,$5)`,
        [randomUUID(), ids.batch, r.source, r.productKey, productId],
      );
      records++;
    }
  expect(records).toBe(143);
  for (const [id, name, slug, extra] of VENDOR) await product(id, name, slug, extra);
  await db.query('COMMIT');
  evidence.fixtures = { importerRecords: records, vendorProducts: VENDOR.length };
});

afterAll(async () => {
  if (process.env.CV217_EVIDENCE)
    writeFileSync(process.env.CV217_EVIDENCE, `${JSON.stringify(evidence, null, 2)}\n`);
  await db?.end();
});

describe('CV2-17 refold-slugs on a scratch database', () => {
  let D0 = '';
  let canary: Loose = {};
  let full: Loose = {};
  let vendorCanary: Loose = {};
  let vendorFull: Loose = {};
  let preApply = '';

  it('A: plan --scope importer → 104 RENAME (W1a 60 + W1b 44); B: plan --scope vendor counted by the command', async () => {
    preApply = await slugFingerprint();
    const a = await plan('importer');
    expect(a.counts).toMatchObject({ RENAME: 104, SKIP: 0, CONFLICT: 0 });
    D0 = a.planSha256;
    const b = await plan('vendor');
    const by = Object.fromEntries(
      b.rows.map((r: Loose) => [r.productId, [r.class, r.code, r.new]]),
    );
    expect(by).toEqual({
      'cv217-v01': ['RENAME', null, 'ic-mekan-lambasi'],
      'cv217-v02': ['RENAME', null, 'kase'],
      'cv217-v03': ['RENAME', null, 'cafe'],
      'cv217-v04': ['RENAME', null, 'bir-masa'],
      'cv217-v05': ['RENAME', null, 'kase-2'],
      'cv217-v06': ['RENAME', null, 'imaj-umit-sehpa-73'],
      'cv217-v07': ['RENAME', null, 'a'.repeat(69)],
      'cv217-v08': ['SKIP', 'legacy_fallback_tail', null],
      'cv217-v09': ['SKIP', 'name_changed', null],
      'cv217-v11': ['RENAME', null, 'kase-taken-down'],
    });
    evidence.planA = { counts: a.counts, planSha256: D0 };
    evidence.planB = { counts: b.counts, planSha256: b.planSha256 };
  });

  it('refuses a wrong ack, a stale digest (exit 4) and a non-scratch profile before writing', async () => {
    expect((await apply('importer', D0, undefined, 'deadbeef0000')).code).toBe(
      'mutation_ack_required',
    );
    expect((await apply('importer', 'f'.repeat(64))).code).toBe('plan_stale');
    const live = await cli([
      'plan',
      '--kind',
      'slug-refold',
      '--profile',
      'e2e',
      '--scope',
      'importer',
    ]);
    expect(live.code).toBe('unexpected_target');
    expect(await slugFingerprint()).toBe(preApply);
  });

  it('canary: one row, then revert of the canary only restores the pre-canary digest', async () => {
    const c = await plan('importer', 'ambientcg:tiles071');
    expect(c.rows).toHaveLength(1);
    const r = await apply('importer', c.planSha256, 'ambientcg:tiles071');
    expect(r.code).toBe(0);
    canary = last(r);
    expect(canary.renamed).toBe(1);
    expect((await one('SELECT slug FROM products WHERE id=$1', [tiles.productId])).slug).toBe(
      tiles.new,
    );
    expect(
      await one('SELECT new_slug, run_id, reason FROM product_slug_redirects WHERE old_slug=$1', [
        tiles.old,
      ]),
    ).toEqual({ new_slug: tiles.new, run_id: canary.runId, reason: 'tr_fold_import' });
    const afterCanary = await plan('importer');
    expect(afterCanary.counts).toMatchObject({
      RENAME: 103,
      SKIP: 1,
      skipped: { already_refolded: 1 },
    });
    expect(afterCanary.planSha256).not.toBe(D0);
    // wrong revert ack, then the right one
    expect(
      (await revert(canary.runId, canary.rowsSha256, `${canary.runId}:000000000000`)).code,
    ).toBe('refold_ack_mismatch');
    const rv = await revert(canary.runId, canary.rowsSha256);
    expect(rv.code).toBe(0);
    expect(last(rv)).toMatchObject({ status: 'REVERTED', reverted: 1, skipped: [] });
    expect(
      await one('SELECT status, reverted_at IS NOT NULL AS r FROM slug_refold_runs WHERE id=$1', [
        canary.runId,
      ]),
    ).toEqual({
      status: 'REVERTED',
      r: true,
    });
    expect((await plan('importer')).planSha256).toBe(D0);
    expect(await slugFingerprint()).toBe(preApply);
    evidence.canaryRevert = {
      runId: canary.runId,
      rowsSha256: canary.rowsSha256,
      canaryDigest: c.planSha256,
    };
  });

  it('canary again, then the full importer run: 104 slugs, 104 redirects in two runs, re-plan only SKIP', async () => {
    const c = await plan('importer', 'ambientcg:tiles071');
    canary = last(await apply('importer', c.planSha256, 'ambientcg:tiles071'));
    const p = await plan('importer');
    expect(p.counts).toMatchObject({ RENAME: 103, SKIP: 1 });
    const r = await apply('importer', p.planSha256);
    expect(r.code).toBe(0);
    full = last(r);
    expect(full.renamed).toBe(103);
    expect(
      (
        await db.query(
          `SELECT reason, count(*)::int AS n FROM product_slug_redirects GROUP BY reason`,
        )
      ).rows,
    ).toEqual([{ reason: 'tr_fold_import', n: 104 }]);
    expect(
      (
        await one(
          `SELECT count(*)::int AS n FROM products p JOIN product_slug_redirects r ON r.product_id=p.id WHERE p.slug<>r.new_slug`,
        )
      ).n,
    ).toBe(0);
    expect((await plan('importer')).counts).toMatchObject({
      RENAME: 0,
      SKIP: 104,
      skipped: { already_refolded: 104 },
    });
    // re-apply of an all-SKIP plan writes nothing (no run row)
    const again = await plan('importer');
    expect(last(await apply('importer', again.planSha256))).toMatchObject({
      runId: null,
      renamed: 0,
    });
    evidence.importer = {
      canary: { runId: canary.runId, rowsSha256: canary.rowsSha256, digest: c.planSha256 },
      full: {
        runId: full.runId,
        rowsSha256: full.rowsSha256,
        digest: p.planSha256,
        renamed: full.renamed,
      },
    };
  });

  it('a refold set back by hand is SKIP slug_reverted_manually (plan exit 0, apply writes nothing for it)', async () => {
    await db.query('UPDATE products SET slug=$2 WHERE id=$1', [tiles.productId, tiles.old]);
    try {
      const p = await plan('importer', 'ambientcg:tiles071');
      expect(p.rows[0]).toMatchObject({ class: 'SKIP', code: 'slug_reverted_manually' });
      expect(last(await apply('importer', p.planSha256, 'ambientcg:tiles071'))).toMatchObject({
        runId: null,
        renamed: 0,
      });
    } finally {
      await db.query('UPDATE products SET slug=$2 WHERE id=$1', [tiles.productId, tiles.new]);
    }
  });

  it('S5: a unique violation during apply is exit 3 slug_taken and writes nothing', async () => {
    const b = await plan('vendor', 'cv217-v03');
    const before = await slugFingerprint();
    await db.query(
      `CREATE FUNCTION cv217_fault() RETURNS trigger AS $$ BEGIN RAISE unique_violation USING MESSAGE = 'cv217 fault'; END $$ LANGUAGE plpgsql`,
    );
    await db.query(
      `CREATE TRIGGER cv217_fault BEFORE INSERT ON product_slug_redirects FOR EACH ROW EXECUTE FUNCTION cv217_fault()`,
    );
    try {
      expect((await apply('vendor', b.planSha256, 'cv217-v03')).code).toBe('slug_taken');
    } finally {
      await db.query('DROP TRIGGER cv217_fault ON product_slug_redirects');
      await db.query('DROP FUNCTION cv217_fault()');
    }
    expect(await slugFingerprint()).toBe(before);
    expect(
      (await one(`SELECT count(*)::int AS n FROM slug_refold_runs WHERE scope='vendor'`)).n,
    ).toBe(0);
  });

  it('vendor scope: canary + full run; content_version and status untouched; taken-down included, deleted not scanned', async () => {
    const versions = async () =>
      (
        await db.query(
          `SELECT id, content_version, status FROM products WHERE id LIKE 'cv217-v%' ORDER BY id`,
        )
      ).rows;
    const v0 = await versions();
    const c = await plan('vendor', 'cv217-v01');
    vendorCanary = last(await apply('vendor', c.planSha256, 'cv217-v01'));
    expect(vendorCanary.renamed).toBe(1);
    const p = await plan('vendor');
    expect(p.counts).toMatchObject({ RENAME: 7, SKIP: 3, CONFLICT: 0 });
    vendorFull = last(await apply('vendor', p.planSha256));
    expect(vendorFull.renamed).toBe(7);
    expect(await versions()).toEqual(v0);
    expect((await one(`SELECT slug FROM products WHERE id='cv217-v12'`)).slug).toBe('k-se-deleted');
    expect((await one(`SELECT slug FROM products WHERE id='cv217-v11'`)).slug).toBe(
      'kase-taken-down',
    );
    expect(
      (
        await db.query(
          `SELECT reason, count(*)::int AS n FROM product_slug_redirects GROUP BY reason ORDER BY reason`,
        )
      ).rows,
    ).toEqual([
      { reason: 'tr_fold_import', n: 104 },
      { reason: 'tr_fold_vendor', n: 8 },
    ]);
    evidence.vendor = {
      canary: {
        runId: vendorCanary.runId,
        rowsSha256: vendorCanary.rowsSha256,
        digest: c.planSha256,
      },
      full: {
        runId: vendorFull.runId,
        rowsSha256: vendorFull.rowsSha256,
        digest: p.planSha256,
        renamed: vendorFull.renamed,
      },
      counts: p.counts,
    };
  });

  it('revert skips a row whose slug changed since (PARTIALLY_REVERTED, exit 3, redirect kept), then all runs revert byte-equal', async () => {
    await db.query(`UPDATE products SET slug='cafe-edited' WHERE id='cv217-v03'`);
    const partial = await revert(vendorFull.runId, vendorFull.rowsSha256);
    expect(partial.code).toBe(3);
    expect(last(partial)).toMatchObject({ status: 'PARTIALLY_REVERTED', reverted: 6 });
    expect(last(partial).skipped).toEqual([
      { productId: 'cv217-v03', oldSlug: 'caf', newSlug: 'cafe', code: 'slug_changed' },
    ]);
    expect(
      (
        await one(`SELECT count(*)::int AS n FROM product_slug_redirects WHERE run_id=$1`, [
          vendorFull.runId,
        ])
      ).n,
    ).toBe(1);
    // put it back as the run left it and finish the revert of that run
    await db.query(`UPDATE products SET slug='cafe' WHERE id='cv217-v03'`);
    expect(last(await revert(vendorFull.runId, vendorFull.rowsSha256))).toMatchObject({
      status: 'REVERTED',
      reverted: 1,
    });
    for (const r of [vendorCanary, full, canary])
      expect((await revert(r.runId, r.rowsSha256)).code).toBe(0);
    expect((await revert(canary.runId, canary.rowsSha256)).code).toBe('refold_run_reverted');
    expect(await slugFingerprint()).toBe(preApply);
    expect((await one(`SELECT count(*)::int AS n FROM product_slug_redirects`)).n).toBe(0);
    expect((await db.query(`SELECT DISTINCT status FROM slug_refold_runs`)).rows).toEqual([
      { status: 'REVERTED' },
    ]);
    evidence.revertAll = {
      fingerprintEqualsPreApply: true,
      runsReverted: (await one(`SELECT count(*)::int AS n FROM slug_refold_runs`)).n,
    };
  });

  it('final state: both scopes applied again (importer digest equals D0 before its canary)', async () => {
    const a = await plan('importer');
    expect(a.planSha256).toBe(D0);
    const ar = last(await apply('importer', a.planSha256));
    const b = await plan('vendor');
    const br = last(await apply('vendor', b.planSha256));
    expect([ar.renamed, br.renamed]).toEqual([104, 8]);
    expect((await one(`SELECT count(*)::int AS n FROM product_slug_redirects`)).n).toBe(112);
    // invariant: no former slug equals a live slug
    expect(
      (
        await one(
          `SELECT count(*)::int AS n FROM product_slug_redirects r JOIN products p ON p.slug=r.old_slug`,
        )
      ).n,
    ).toBe(0);
    evidence.final = {
      importer: { runId: ar.runId, rowsSha256: ar.rowsSha256, digest: a.planSha256 },
      vendor: { runId: br.runId, rowsSha256: br.rowsSha256, digest: b.planSha256 },
    };
  });
});
