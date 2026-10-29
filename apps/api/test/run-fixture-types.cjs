#!/usr/bin/env node
/**
 * Reviewed runner for CV2-14 14a (migration 20261028160000_catalog_fixture_types). Modelled on run-mount-narrowing.cjs.
 *
 *   node apps/api/test/run-fixture-types.cjs
 *
 * Targets: keyif_catalog_e2e and TWO scratch databases created (and dropped) by this process. It forces the e2e URL
 * (local host, port 5432, schema public) whatever DATABASE_URL says; it READS keyif_catalog (SELECT only, in a read-only
 * session, to clone the real local catalogue into a scratch DB) and never writes to it, never touches keyif_mobile* /
 * keyif_editor, never resets or seeds, runs no HTTP server / Redis / storage client and does not run `prisma generate`.
 * `prisma migrate deploy` runs ONLY against keyif_catalog_e2e and ONLY when the migration is pending there.
 *
 * Phases
 *  1. e2e preflight (read-only): every migration except the new one has exactly one successful row with the file checksum.
 *  2. scratch A (clone of e2e): a FRESH database is untouched by the migration (the live case); then ten fixture products
 *     (3 plafonyer + 2 fans at NONE, 5 beds in yatak at the seeded prices, three moderation states) and guard cases each in
 *     a rolled back transaction (admin-typed, moved product, admin-edited price, bed still in the headboard category); apply:
 *     only products change, exactly the ten rows, the moderation rule holds; idempotent; the documented inverse restores.
 *  3. scratch B (read-only clone of the real local catalogue): the CV2-12a migration, then this one; the ten real products
 *     end with the values of the pinned metadata; only products and category rules change.
 *  4. e2e: fingerprint, `prisma migrate deploy` ONLY if pending, fingerprint again (no change: no row matches), history check.
 * Evidence goes to a private 0700 directory.
 */
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { spawnSync, execFileSync } = require('node:child_process');
const { mkdirSync, writeFileSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { createRequire } = require('node:module');
const { resolve, join } = require('node:path');
const {
  migrationHistoryProblems,
  readMigrationDirectories,
  HISTORY_SQL,
} = require('./migration-history.cjs');

const MIGRATION = '20261028160000_catalog_fixture_types';
const MOUNT_MIGRATION = '20261028150000_catalog_mount_narrowing';
const apiRoot = resolve(__dirname, '..');
const repoRoot = resolve(apiRoot, '../..');
const req = createRequire(join(apiRoot, 'package.json'));
const { Client } = req('pg');
const migrationRoot = join(apiRoot, 'prisma/migrations');
const snapshot = JSON.parse(
  readFileSync(join(apiRoot, 'prisma/seed/catalog-fixture-types-v1.json'), 'utf8'),
);
const metadata = JSON.parse(
  readFileSync(join(repoRoot, 'packages/catalog-manifest/data/seed-v2-metadata.json'), 'utf8'),
);
const FIXTURE_IDS = snapshot.fixtureTypes.map((f) => f.id);
const BED_IDS = snapshot.beds.products.map((b) => b.id);
const ALL_IDS = [...FIXTURE_IDS, ...BED_IDS];
const OLD_PRICE = new Map(snapshot.beds.products.map((b) => [b.id, b.fromPrice]));
const NEW_PRICE = new Map(snapshot.beds.products.map((b) => [b.id, b.toPrice]));

const input = { ...process.env };
req('dotenv').config({
  path: [join(apiRoot, '.env'), join(repoRoot, '.env')],
  processEnv: input,
  quiet: true,
});
const base = new URL(input.DATABASE_URL || 'x:');
const local = (u) => ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
if (
  !['postgres:', 'postgresql:'].includes(base.protocol) ||
  !local(base) ||
  (base.port || '5432') !== '5432' ||
  !['/keyif_catalog', '/keyif_catalog_e2e'].includes(base.pathname) ||
  base.hash ||
  [...base.searchParams].some(([k, v]) => k !== 'schema' || v !== 'public')
) {
  throw new Error('Catalogue local database required');
}
const urlFor = (name) => {
  const u = new URL(base.href);
  u.pathname = `/${name}`;
  u.search = '';
  u.port = '5432';
  return u.href;
};
const e2eUrl = urlFor('keyif_catalog_e2e');
const localCatalogUrl = urlFor('keyif_catalog');
const suffix = randomBytes(8).toString('hex');
const scratchA = `cv2_14a_a_${suffix}`;
const scratchB = `cv2_14a_b_${suffix}`;

const sql = (name) => readFileSync(join(migrationRoot, name, 'migration.sql'), 'utf8');
const digest = (text) => createHash('sha256').update(text).digest('hex');
const allMigrations = readMigrationDirectories(migrationRoot)
  .map((d) => d.name)
  .sort();
if (!allMigrations.includes(MIGRATION)) throw new Error('Migration directory missing');
const prior = allMigrations.filter((m) => m !== MIGRATION);
const migrationSql = sql(MIGRATION);
const mountSql = sql(MOUNT_MIGRATION);
// The inverse lives in the migration header comment; the runner executes exactly those lines.
const INVERSE_SQL = migrationSql
  .split('\n')
  .filter((l) => l.startsWith('--| '))
  .map((l) => l.slice(4))
  .join('\n');

function listeners(port) {
  try {
    return execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'], {
      encoding: 'utf8',
    })
      .split('\n')
      .filter((l) => l.startsWith('p'))
      .map((l) => Number(l.slice(1)))
      .sort((a, b) => a - b);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}

const VOLATILE = ['search_vector', 'searchVector'];
const STRIP = [
  'updated_at',
  'content_updated_at',
  'content_version',
  'moderated_version',
  ...VOLATILE,
];
/** Per-table `count:md5` of ordered jsonb text; `strip` removes the columns the products triggers derive. */
async function fingerprint(db, { strip = false } = {}) {
  const tables = (
    await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")
  ).rows
    .map((r) => r.tablename)
    .filter((t) => t !== '_prisma_migrations');
  const out = {};
  for (const t of tables) {
    if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(t)) throw new Error('Unsafe table name');
    const expr = `(to_jsonb(x)${(strip ? STRIP : VOLATILE).map((c) => ` - '${c}'`).join('')})`;
    const row = (
      await db.query(
        `SELECT count(*)::int AS n, md5(coalesce(jsonb_agg(${expr} ORDER BY ${expr}::text)::text,'[]')) AS hash FROM "${t}" x`,
      )
    ).rows[0];
    out[t] = `${row.n}:${row.hash}`;
  }
  return out;
}
const changedTables = (a, b) => Object.keys(a).filter((t) => a[t] !== b[t]);
const rows = async (db, text, params) => (await db.query(text, params)).rows;

/** The ten products: category, fixture type, price and the moderation counters. */
const tenRows = (db, ids = ALL_IDS) =>
  rows(
    db,
    `SELECT p.id, c.slug AS category, p.fixture_type::text AS fixture_type, p.price::float8 AS price,
            p.content_version, p.moderated_version
       FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = ANY($1::text[]) ORDER BY p.id`,
    [ids],
  );
/** Every product row except the ten, as one digest (proves nothing else moved). */
const othersDigest = async (db) =>
  (
    await rows(
      db,
      `SELECT count(*)::int AS n, md5(coalesce(jsonb_agg(to_jsonb(p)${VOLATILE.map((c) => ` - '${c}'`).join('')} ORDER BY p.id)::text,'[]')) AS hash
         FROM products p WHERE NOT (p.id = ANY($1::text[]))`,
      [ALL_IDS],
    )
  )[0];

async function createScratch(admin, name) {
  await admin.query(`CREATE DATABASE "${name}"`);
  const db = new Client({ connectionString: urlFor(name) });
  await db.connect();
  for (const m of prior) await db.query(sql(m));
  return db;
}
async function copyData(from, to) {
  const target = (
    await to.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations'",
    )
  ).rows.map((r) => r.tablename);
  const source = new Set(
    (
      await from.query(
        "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations'",
      )
    ).rows.map((r) => r.tablename),
  );
  await to.query("SET session_replication_role = 'replica'");
  await to.query(`TRUNCATE ${target.map((t) => `"${t}"`).join(', ')}`);
  const copied = {};
  for (const t of target.filter((x) => source.has(x))) {
    if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(t)) throw new Error('Unsafe table name');
    const data = (
      await from.query(
        `SELECT coalesce(jsonb_agg(to_jsonb(x)${VOLATILE.map((c) => ` - '${c}'`).join('')}), '[]'::jsonb) AS j FROM "${t}" x`,
      )
    ).rows[0].j;
    if (data.length)
      await to.query(
        `INSERT INTO "${t}" SELECT * FROM jsonb_populate_recordset(NULL::"${t}", $1::jsonb)`,
        [JSON.stringify(data)],
      );
    copied[t] = data.length;
  }
  await to.query("SET session_replication_role = 'origin'");
  return copied;
}
async function historyCheck(client, allowPending) {
  const found = (await client.query(HISTORY_SQL)).rows;
  const problems = migrationHistoryProblems(found, readMigrationDirectories(migrationRoot));
  const expected = `pending migration (no successful row): ${MIGRATION}`;
  return {
    problems: allowPending ? problems.filter((p) => p !== expected) : problems,
    newMigrationApplied: !problems.includes(expected),
  };
}
/** Apply SQL inside a transaction and roll it back; returns what `probe` saw inside. */
async function rolledBack(db, statements, probe) {
  await db.query('BEGIN');
  try {
    for (const s of statements) await db.query(s);
    return await probe(db);
  } finally {
    await db.query('ROLLBACK');
  }
}

(async () => {
  const dir = join(tmpdir(), `cv2-14a-fixture-types-${randomUUID()}`);
  mkdirSync(dir, { mode: 0o700 });
  const live = () => ({ api3100: listeners(3100), web5273: listeners(5273) });
  const evidence = {
    dir,
    scratchA,
    scratchB,
    before: live(),
    migrationSha256: digest(migrationSql),
    inverseSql: INVERSE_SQL,
    scratchDropped: [],
  };
  let e2e;
  let a;
  let b;
  let localDb;
  const created = [];
  let failure;
  try {
    e2e = new Client({ connectionString: e2eUrl, connectionTimeoutMillis: 5000 });
    await e2e.connect();
    const id = (
      await e2e.query(
        'SELECT current_database() AS db, current_schema() AS schema, inet_server_port() AS port, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS su',
      )
    ).rows[0];
    if (id.db !== 'keyif_catalog_e2e' || id.schema !== 'public' || id.port !== 5432)
      throw new Error('Unexpected connected target');
    if (!id.su) throw new Error('Superuser required for the scratch data copy');
    const pre = await historyCheck(e2e, true);
    if (pre.problems.length)
      throw new Error(`E2E migration history not acceptable: ${pre.problems.join('; ')}`);
    evidence.preflight = {
      database: id.db,
      priorMigrationsVerified: prior.length,
      newMigrationAlreadyApplied: pre.newMigrationApplied,
    };

    // ---- Phase 2: scratch A = e2e clone --------------------------------------------------------------------------------
    a = await createScratch(e2e, scratchA);
    created.push(scratchA);
    evidence.scratchACopiedRows = await copyData(e2e, a);
    // The migration may already be applied on e2e (second run): it is data only, so a clone with no matching row is the
    // "fresh database" state either way.
    const freshBefore = await fingerprint(a);
    await a.query(migrationSql);
    evidence.scratchA = {
      freshDatabaseNoOp: JSON.stringify(await fingerprint(a)) === JSON.stringify(freshBefore),
    };
    if (!evidence.scratchA.freshDatabaseNoOp)
      throw new Error('The migration changed a fresh database');

    const categoryId = async (slug) => {
      const r = await rows(a, 'SELECT id FROM categories WHERE slug = $1', [slug]);
      if (r.length !== 1) throw new Error(`category missing on e2e: ${slug}`);
      return r[0].id;
    };
    const cat = {
      plafonyer: await categoryId('plafonyer'),
      'tavan-vantilatoru': await categoryId('tavan-vantilatoru'),
      yatak: await categoryId('yatak'),
      'yatak-basligi': await categoryId('yatak-basligi'),
      sehpa: await categoryId('sehpa'),
    };
    const template = (
      await a.query(
        "SELECT p.id FROM products p JOIN categories c ON c.id = p.category_id WHERE p.kind = 'OBJECT' AND NOT p.is_bundle AND p.deleted_at IS NULL ORDER BY p.id LIMIT 1",
      )
    ).rows[0];
    if (!template) throw new Error('No template product on e2e to clone fixtures from');
    await a.query("SET session_replication_role = 'replica'");
    const fixture = async (fid, categoryIdValue, fixtureType, price, moderated) => {
      await a.query(
        `INSERT INTO products SELECT * FROM jsonb_populate_recordset(NULL::products,
        jsonb_build_array((to_jsonb((SELECT p FROM products p WHERE p.id = $1)) - 'search_vector' - 'searchVector')
        || jsonb_build_object('id', $2::text, 'slug', $2::text, 'name', $2::text, 'category_id', $3::text, 'fixture_type', $4::text,
             'price', $5::float8, 'sku', NULL, 'status', 'ACTIVE', 'deleted_at', NULL, 'content_version', 3, 'moderated_version', $6::int)))`,
        [template.id, fid, categoryIdValue, fixtureType, price, moderated],
      );
    };
    // Moderation state: item 0-1 moderated on their current version, item 2 on an OLDER one, items 3-4 never moderated.
    const moderation = [3, 3, 2, null, null];
    for (const [i, f] of snapshot.fixtureTypes.entries())
      await fixture(f.id, cat[f.category], 'NONE', 100, moderation[i]);
    for (const [i, bed] of snapshot.beds.products.entries())
      await fixture(bed.id, cat.yatak, 'NONE', bed.fromPrice, moderation[i]);
    // Two extra rows that must NEVER be touched: they are not in the frozen list.
    const decoy = (n) => `0000000${n}-0000-4000-8000-000000000000`;
    await fixture(decoy(1), cat.plafonyer, 'NONE', 100, 3); // a plafonyer that is not in the seed
    await fixture(decoy(2), cat.yatak, 'NONE', 2550, 3); // a bed at a seeded price that is not in the seed
    await a.query("SET session_replication_role = 'origin'");
    const decoys = [decoy(1), decoy(2)];
    const fp0 = await fingerprint(a);
    const fp0stable = await fingerprint(a, { strip: true });
    const ten0 = await tenRows(a);
    const decoys0 = await tenRows(a, decoys);
    evidence.scratchA.before = ten0;

    // guard cases, each rolled back
    const guard = {};
    guard.adminTypedStays = await rolledBack(
      a,
      [
        `UPDATE products SET fixture_type = 'CHANDELIER' WHERE id = '${FIXTURE_IDS[0]}'`,
        migrationSql,
      ],
      async (db) => (await tenRows(db, [FIXTURE_IDS[0]]))[0].fixture_type,
    );
    guard.movedProductStays = await rolledBack(
      a,
      [
        `UPDATE products SET category_id = '${cat.sehpa}' WHERE id = '${FIXTURE_IDS[1]}'`,
        migrationSql,
      ],
      async (db) => (await tenRows(db, [FIXTURE_IDS[1]]))[0],
    );
    guard.editedPriceStays = await rolledBack(
      a,
      [`UPDATE products SET price = 12345 WHERE id = '${BED_IDS[0]}'`, migrationSql],
      async (db) => (await tenRows(db, [BED_IDS[0]]))[0].price,
    );
    guard.bedStillInHeadboardStays = await rolledBack(
      a,
      [
        `UPDATE products SET category_id = '${cat['yatak-basligi']}' WHERE id = '${BED_IDS[1]}'`,
        migrationSql,
      ],
      async (db) => (await tenRows(db, [BED_IDS[1]]))[0],
    );
    evidence.scratchA.guardCases = guard;
    if (guard.adminTypedStays !== 'CHANDELIER')
      throw new Error('Admin-typed fixture was overwritten');
    if (guard.movedProductStays.fixture_type !== 'NONE')
      throw new Error('A product moved to another category was typed');
    if (guard.editedPriceStays !== 12345) throw new Error('Admin-edited price was overwritten');
    if (guard.bedStillInHeadboardStays.price !== OLD_PRICE.get(BED_IDS[1]))
      throw new Error('A bed outside the price category was repriced');
    if (JSON.stringify(await fingerprint(a)) !== JSON.stringify(fp0))
      throw new Error('Rolled back guard cases left a trace');

    const others0 = await othersDigest(a);
    await a.query(migrationSql);
    const fp1 = await fingerprint(a);
    const ten1 = await tenRows(a);
    evidence.scratchA.after = ten1;
    evidence.scratchA.changedTables = changedTables(fp0, fp1);
    if (JSON.stringify(evidence.scratchA.changedTables) !== JSON.stringify(['products']))
      throw new Error(`Unexpected changed tables: ${evidence.scratchA.changedTables.join(',')}`);
    if (JSON.stringify(await othersDigest(a)) !== JSON.stringify(others0))
      throw new Error('A product outside the ten changed');
    if (JSON.stringify(await tenRows(a, decoys)) !== JSON.stringify(decoys0))
      throw new Error('A decoy product changed');
    for (const [i, row] of ten1.entries()) {
      const prev = ten0[i];
      const index = [...FIXTURE_IDS, ...BED_IDS].indexOf(row.id) % 5;
      const wasModerated = moderation[index] === 3;
      const expectedModerated = wasModerated ? row.content_version : moderation[index];
      if (
        row.content_version !== prev.content_version + 1 ||
        row.moderated_version !== expectedModerated
      )
        throw new Error(`moderation state wrong for ${row.id}: ${JSON.stringify([prev, row])}`);
      if (FIXTURE_IDS.includes(row.id) && row.fixture_type !== 'PENDANT')
        throw new Error(`fixture not typed: ${row.id}`);
      if (BED_IDS.includes(row.id) && row.price !== NEW_PRICE.get(row.id))
        throw new Error(`bed price not updated: ${row.id}`);
    }
    await a.query(migrationSql);
    evidence.scratchA.idempotent = JSON.stringify(await fingerprint(a)) === JSON.stringify(fp1);
    if (!evidence.scratchA.idempotent) throw new Error('Second apply changed data');
    await a.query(INVERSE_SQL);
    const fp3 = await fingerprint(a, { strip: true });
    evidence.scratchA.inverseRestoresState = JSON.stringify(fp3) === JSON.stringify(fp0stable);
    evidence.scratchA.afterInverse = await tenRows(a);
    if (!evidence.scratchA.inverseRestoresState)
      throw new Error('Inverse did not restore the pre-migration state');
    await a.query(migrationSql);
    evidence.scratchA.reapplyAfterInverse =
      JSON.stringify(await fingerprint(a, { strip: true })) !== JSON.stringify(fp0stable);
    await a.end();
    a = undefined;

    // ---- Phase 3: scratch B = read-only clone of the real local catalogue ---------------------------------------------
    localDb = new Client({ connectionString: localCatalogUrl, connectionTimeoutMillis: 5000 });
    await localDb.connect();
    await localDb.query('SET default_transaction_read_only = on');
    b = await createScratch(e2e, scratchB);
    created.push(scratchB);
    evidence.scratchBCopiedRows = await copyData(localDb, b);
    evidence.localKeyifCatalogHas = {
      mountNarrowing:
        (
          await rows(localDb, 'SELECT 1 FROM _prisma_migrations WHERE migration_name = $1', [
            MOUNT_MIGRATION,
          ])
        ).length === 1,
      fixtureTypes:
        (
          await rows(localDb, 'SELECT 1 FROM _prisma_migrations WHERE migration_name = $1', [
            MIGRATION,
          ])
        ).length === 1, // expected false: this runner never applies it there
    };
    await b.query(mountSql); // the CV2-12a migration comes first in the real deploy order (idempotent)
    const bFp0 = await fingerprint(b);
    const bOthers0 = await othersDigest(b);
    const bTen0 = await tenRows(b);
    await b.query(migrationSql);
    const bTen1 = await tenRows(b);
    evidence.scratchB = {
      before: bTen0,
      after: bTen1,
      changedTables: changedTables(bFp0, await fingerprint(b)),
      othersUnchanged: JSON.stringify(await othersDigest(b)) === JSON.stringify(bOthers0),
    };
    const byKey = new Map(metadata.records.map((r) => [r.ids.productId, r]));
    for (const row of bTen1) {
      const m = byKey.get(row.id);
      if (
        !m ||
        m.categorySlug !== row.category ||
        m.fixtureType !== row.fixture_type ||
        m.price !== row.price
      )
        throw new Error(
          `real product does not equal the pinned metadata: ${JSON.stringify([row, m && [m.categorySlug, m.fixtureType, m.price]])}`,
        );
    }
    if (
      JSON.stringify(evidence.scratchB.changedTables) !== JSON.stringify(['products']) ||
      !evidence.scratchB.othersUnchanged
    )
      throw new Error('Unexpected change on the real-data clone');
    await b.query(migrationSql);
    evidence.scratchB.idempotent = JSON.stringify(await tenRows(b)) === JSON.stringify(bTen1);
    await b.end();
    b = undefined;
    await localDb.end();
    localDb = undefined;

    // ---- Phase 4: e2e ---------------------------------------------------------------------------------------------------
    const e2eBefore = await fingerprint(e2e);
    if (!pre.newMigrationApplied) {
      const env = {
        PATH: input.PATH,
        HOME: input.HOME,
        TMPDIR: input.TMPDIR,
        DATABASE_URL: e2eUrl,
        PRISMA_HIDE_UPDATE_MESSAGE: '1',
        CHECKPOINT_DISABLE: '1',
      };
      const migrate = spawnSync(
        'pnpm',
        ['--filter', '@keyif/api', 'exec', 'prisma', 'migrate', 'deploy'],
        { cwd: repoRoot, env, encoding: 'utf8' },
      );
      writeFileSync(join(dir, 'migrate-deploy-e2e.log'), migrate.stdout + migrate.stderr, {
        mode: 0o600,
      });
      evidence.e2eMigrateDeployExit = migrate.status;
      if (migrate.status !== 0)
        throw new Error(
          `E2E migration failed (exit ${migrate.status}); see migrate-deploy-e2e.log`,
        );
    } else evidence.e2eMigrateDeployExit = 'skipped (already applied)';
    evidence.e2e = { changedTables: changedTables(e2eBefore, await fingerprint(e2e)) };
    if (evidence.e2e.changedTables.length)
      throw new Error('The migration changed the e2e database');
    const post = await historyCheck(e2e, false);
    evidence.e2eHistoryAfter = post;
    if (post.problems.length)
      throw new Error(
        `E2E migration history not acceptable after apply: ${post.problems.join('; ')}`,
      );
  } catch (error) {
    failure = error;
    evidence.failure = error.stack || error.message;
  } finally {
    for (const c of [a, b, localDb]) if (c) await c.end().catch(() => undefined);
    if (e2e) {
      for (const name of created) {
        try {
          await e2e.query(`DROP DATABASE "${name}" WITH (FORCE)`);
          evidence.scratchDropped.push(name);
        } catch (e) {
          evidence.dropError = e.message;
        }
      }
      await e2e.end().catch(() => undefined);
    }
  }
  evidence.after = live();
  evidence.devListenersUnchanged =
    JSON.stringify(evidence.before) === JSON.stringify(evidence.after);
  writeFileSync(join(dir, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, {
    mode: 0o600,
  });
  console.log(JSON.stringify(evidence, null, 2));
  process.exitCode = !failure && evidence.scratchDropped.length === created.length ? 0 : 1;
})().catch((error) => {
  console.error(`RUNNER FAILURE: ${error.message}`);
  process.exit(1);
});
