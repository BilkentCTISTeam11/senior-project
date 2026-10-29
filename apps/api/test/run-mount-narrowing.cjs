#!/usr/bin/env node
/**
 * Reviewed runner for CV2-12a (migration 20261028150000_catalog_mount_narrowing).
 *
 *   node apps/api/test/run-mount-narrowing.cjs
 *
 * Targets: keyif_catalog_e2e and TWO scratch databases created (and dropped) by this process. It forces the e2e URL
 * (local host, port 5432, schema public) whatever DATABASE_URL says; it READS keyif_catalog (SELECT only, to clone the
 * real catalogue into a scratch DB) and never writes to it, never touches keyif_mobile* / keyif_editor, never resets or
 * seeds, runs no HTTP server / Redis / storage client and does not run `prisma generate`.
 *
 * Phases
 *  1. e2e preflight (read-only): every migration except the new one has exactly one successful row with the file checksum;
 *     the new one is pending or already applied with its file checksum.
 *  2. scratch A (clone of e2e + five bed fixtures): fingerprints, apply, only the expected rows changed, idempotent re-run,
 *     guard cases (admin-edited rule, reordered rule, shallow product, other category, real wall panel) each in a rolled
 *     back transaction, documented inverse restores the pre-migration state.
 *  3. scratch B (clone of the real local catalogue, read only): real-data counts before/after, the mountable listing
 *     (SQL twin of apps/api/src/catalog/placement.ts) before/after, "no bed-category product has WALL" acceptance query.
 *  4. e2e: fingerprint, `prisma migrate deploy` ONLY if the migration is pending, fingerprint again, only the expected
 *     rule rows changed, history check.
 * Evidence goes to a private 0700 directory.
 *
 *   --reset-e2e-migration  owner-authorised re-cut of the UNRELEASED migration: on e2e only, run its documented guarded inverse and
 *                          delete its `_prisma_migrations` row, then continue as above (so `migrate deploy` applies the new text).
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

const MIGRATION = '20261028150000_catalog_mount_narrowing';
const apiRoot = resolve(__dirname, '..');
const repoRoot = resolve(apiRoot, '../..');
const req = createRequire(join(apiRoot, 'package.json'));
const { Client } = req('pg');
const migrationRoot = join(apiRoot, 'prisma/migrations');
const snapshot = JSON.parse(
  readFileSync(join(apiRoot, 'prisma/seed/category-mount-narrowing-v2.json'), 'utf8'),
);
const BED_IDS = snapshot.move.productIds;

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
const scratchA = `cv2_12a_a_${suffix}`;
const scratchB = `cv2_12a_b_${suffix}`;

const sql = (name) => readFileSync(join(migrationRoot, name, 'migration.sql'), 'utf8');
const digest = (text) => createHash('sha256').update(text).digest('hex');
const allMigrations = readMigrationDirectories(migrationRoot)
  .map((d) => d.name)
  .sort();
if (!allMigrations.includes(MIGRATION)) throw new Error('Migration directory missing');
const prior = allMigrations.filter((m) => m !== MIGRATION);
const migrationSql = sql(MIGRATION);

// The inverse lives in the migration header comment; the runner executes exactly those lines.
const resetE2e = process.argv.slice(2).includes('--reset-e2e-migration');
const INVERSE_SQL = (() => {
  const lines = migrationSql.split('\n').filter((l) => l.startsWith('--| '));
  return lines.map((l) => l.slice(4)).join('\n');
})();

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

// `strip` also drops what the products triggers derive from a category change: content_updated_at / content_version
// (the customer-visible change counter) and the search vector.
/** Per-table `count:md5` of ordered jsonb text; `strip` removes volatile columns so an inverse can be compared. */
async function fingerprint(db, { strip = false } = {}) {
  const tables = (
    await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")
  ).rows
    .map((r) => r.tablename)
    .filter((t) => t !== '_prisma_migrations');
  const out = {};
  for (const t of tables) {
    if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(t)) throw new Error('Unsafe table name');
    const expr = strip
      ? `(to_jsonb(x) - 'updated_at' - 'content_updated_at' - 'content_version' - 'moderated_version' - 'search_vector' - 'searchVector')`
      : `(to_jsonb(x) - 'search_vector' - 'searchVector')`;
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

async function rows(db, text, params) {
  return (await db.query(text, params)).rows;
}
const ruleRows = (db) =>
  rows(
    db,
    `SELECT c.slug, r.allowed_anchors::text AS allowed, r.default_anchor::text AS "default"
  FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug IN ('yatak-basligi','televizyon','yatak') ORDER BY c.slug`,
  );
const categoryCounts = (db) =>
  rows(
    db,
    `SELECT c.slug, count(p.id)::int AS products FROM categories c LEFT JOIN products p ON p.category_id = c.id AND p.deleted_at IS NULL
  WHERE c.slug IN ('yatak-basligi','yatak','televizyon','ranza') GROUP BY c.slug ORDER BY c.slug`,
  );

/** SQL twin of apps/api/src/catalog/placement.ts mountableSql(), alias p, anchors inlined. */
const allows = (a) =>
  `(p.anchor_type IS NOT DISTINCT FROM '${a}'::"AnchorType" OR EXISTS (SELECT 1 FROM category_placement_rules r WHERE r.category_id = p.category_id AND '${a}'::"AnchorType" = ANY (coalesce(r.allowed_anchors, '{}'::"AnchorType"[]))))`;
const MOUNTABLE = `(p.kind = 'OBJECT' AND NOT p.is_bundle AND ${allows('WALL')} AND (${allows('FLOOR')} OR ${allows('SURFACE')}))`;
const mountableList = (db) =>
  rows(
    db,
    `SELECT p.id, p.name, c.slug AS category FROM products p JOIN categories c ON c.id = p.category_id
  WHERE p.status = 'ACTIVE' AND p.deleted_at IS NULL AND ${MOUNTABLE} ORDER BY c.slug, p.name`,
  );
const bedWallCount = (db) =>
  rows(
    db,
    `SELECT count(*)::int AS n FROM products p JOIN categories c ON c.id = p.category_id
  WHERE p.status = 'ACTIVE' AND p.deleted_at IS NULL AND c.slug IN ('yatak','yatak-basligi','ranza') AND ${allows('WALL')}`,
  ).then((r) => r[0].n);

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
        `SELECT coalesce(jsonb_agg(to_jsonb(x) - 'search_vector' - 'searchVector'), '[]'::jsonb) AS j FROM "${t}" x`,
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
  const dir = join(tmpdir(), `cv2-12a-mount-narrowing-${randomUUID()}`);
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
    if (resetE2e) {
      // Only on e2e (database name checked above); the inverse is guarded on the narrowed state, the row delete is by name.
      await e2e.query('BEGIN');
      try {
        await e2e.query(INVERSE_SQL);
        evidence.e2eReset = {
          inverseApplied: true,
          deletedRows: (
            await e2e.query('DELETE FROM "_prisma_migrations" WHERE migration_name = $1', [
              MIGRATION,
            ])
          ).rowCount,
        };
        await e2e.query('COMMIT');
      } catch (error) {
        await e2e.query('ROLLBACK').catch(() => undefined);
        throw new Error(`e2e reset refused: ${error.message}`, { cause: error });
      }
    }
    const pre = await historyCheck(e2e, true);
    if (pre.problems.length)
      throw new Error(`E2E migration history not acceptable: ${pre.problems.join('; ')}`);
    evidence.preflight = {
      database: id.db,
      priorMigrationsVerified: prior.length,
      newMigrationAlreadyApplied: pre.newMigrationApplied,
    };
    evidence.e2eRulesBefore = await ruleRows(e2e);
    evidence.e2eCategoryCountsBefore = await categoryCounts(e2e);

    // ---- Phase 2: scratch A = e2e clone + bed fixtures -----------------------------------------------------------------
    a = await createScratch(e2e, scratchA);
    created.push(scratchA);
    // The new migration may already be applied on e2e (second run): the clone must be pre-migration, so undo the rule rows.
    evidence.scratchACopiedRows = await copyData(e2e, a);
    if (pre.newMigrationApplied) await a.query(INVERSE_SQL);
    // Fixtures: five whole-bed products in the headboard category (clones of an existing floor product), one real wall panel.
    await a.query("SET session_replication_role = 'replica'");
    const template = (
      await a.query(
        "SELECT p.id FROM products p JOIN categories c ON c.id = p.category_id WHERE c.slug <> 'yatak-basligi' AND p.kind = 'OBJECT' AND NOT p.is_bundle AND p.deleted_at IS NULL ORDER BY p.id LIMIT 1",
      )
    ).rows[0];
    if (!template) throw new Error('No template product on e2e to clone fixtures from');
    const headboard = (await a.query("SELECT id FROM categories WHERE slug = 'yatak-basligi'"))
      .rows[0].id;
    const fixture = async (fid, depth, categoryId = headboard, moderated = null) => {
      await a.query(
        `INSERT INTO products SELECT * FROM jsonb_populate_recordset(NULL::products,
        jsonb_build_array((to_jsonb((SELECT p FROM products p WHERE p.id = $1)) - 'search_vector' - 'searchVector')
        || jsonb_build_object('id', $2::text, 'slug', $2::text, 'name', $2::text, 'category_id', $3::text, 'depth', $4::float8, 'anchor_type', 'FLOOR', 'sku', NULL, 'status', 'ACTIVE', 'deleted_at', NULL, 'content_version', 3, 'moderated_version', $5::int)))`,
        [template.id, fid, categoryId, depth, moderated],
      );
    };
    // Moderation state: beds 0-1 moderated on their current version, bed 2 on an OLDER one, beds 3-4 never moderated.
    const moderation = [3, 3, 2, null, null];
    for (const [i, bid] of BED_IDS.entries()) await fixture(bid, 2.0, headboard, moderation[i]);
    await fixture('11111111-1111-4111-8111-111111111111', 0.04); // a real wall panel headboard: depth far below the guard
    await a.query("SET session_replication_role = 'origin'");
    const bedJson0 = await rows(
      a,
      "SELECT id, to_jsonb(p) - 'search_vector' - 'searchVector' AS j FROM products p WHERE id = ANY($1::text[]) ORDER BY id",
      [BED_IDS],
    );
    const versions = (db) =>
      rows(
        db,
        'SELECT id, content_version, moderated_version FROM products WHERE id = ANY($1::text[]) ORDER BY id',
        [BED_IDS],
      );
    const versions0 = await versions(a);
    const fp0 = await fingerprint(a);
    const fp0stable = await fingerprint(a, { strip: true });
    const rules0 = await ruleRows(a);
    const counts0 = await categoryCounts(a);
    const bedWall0 = await bedWallCount(a);
    evidence.scratchA = {
      template: template.id,
      rulesBefore: rules0,
      countsBefore: counts0,
      bedCategoryProductsWithWallBefore: bedWall0,
    };

    // guard cases, each rolled back
    const restoreRule = (slug, allowed, def) =>
      `UPDATE category_placement_rules r SET allowed_anchors = ARRAY[${allowed.map((x) => `'${x}'`).join(',')}]::"AnchorType"[], default_anchor = '${def}' FROM categories c WHERE c.id = r.category_id AND c.slug = '${slug}'`;
    const guardCases = {};
    guardCases.adminEditedRuleUntouched = await rolledBack(
      a,
      [restoreRule('yatak-basligi', ['FLOOR', 'WALL', 'CEILING'], 'WALL'), migrationSql],
      async (db) => (await ruleRows(db)).find((r) => r.slug === 'yatak-basligi'),
    );
    guardCases.adminEditedDefaultUntouched = await rolledBack(
      a,
      [restoreRule('yatak-basligi', ['WALL', 'FLOOR'], 'FLOOR'), migrationSql],
      async (db) => (await ruleRows(db)).find((r) => r.slug === 'yatak-basligi'),
    );
    guardCases.reorderedRuleStillMatches = await rolledBack(
      a,
      [restoreRule('yatak-basligi', ['FLOOR', 'WALL'], 'WALL'), migrationSql],
      async (db) => (await ruleRows(db)).find((r) => r.slug === 'yatak-basligi'),
    );
    guardCases.shallowProductStays = await rolledBack(
      a,
      [`UPDATE products SET depth = 1.2 WHERE id = '${BED_IDS[0]}'`, migrationSql],
      async (db) =>
        (
          await db.query(
            `SELECT c.slug, (SELECT count(*)::int FROM products x JOIN categories cc ON cc.id = x.category_id WHERE cc.slug = 'yatak') AS in_yatak FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = '${BED_IDS[0]}'`,
          )
        ).rows[0],
    );
    guardCases.productInOtherCategoryStays = await rolledBack(
      a,
      [
        `UPDATE products SET category_id = (SELECT id FROM categories WHERE slug = 'televizyon') WHERE id = '${BED_IDS[1]}'`,
        migrationSql,
      ],
      async (db) =>
        (
          await db.query(
            `SELECT c.slug FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = '${BED_IDS[1]}'`,
          )
        ).rows[0],
    );
    guardCases.wallPanelStays = await rolledBack(
      a,
      [migrationSql],
      async (db) =>
        (
          await db.query(
            "SELECT c.slug, p.depth FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = '11111111-1111-4111-8111-111111111111'",
          )
        ).rows[0],
    );
    evidence.scratchA.guardCases = guardCases;
    const fpAfterGuards = await fingerprint(a);
    if (JSON.stringify(fpAfterGuards) !== JSON.stringify(fp0))
      throw new Error('Rolled back guard cases left a trace');

    await a.query(migrationSql);
    const fp1 = await fingerprint(a);
    const rules1 = await ruleRows(a);
    const counts1 = await categoryCounts(a);
    const changed = changedTables(fp0, fp1);
    const movedRows = await rows(
      a,
      `SELECT p.id, c.slug FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = ANY($1::text[]) ORDER BY p.id`,
      [BED_IDS],
    );
    evidence.scratchA.moderation = { before: versions0, after: await versions(a) };
    // F5: a bed moderated on its current version stays moderated on the bumped one; the others keep their moderated_version.
    const afterVersions = new Map(evidence.scratchA.moderation.after.map((r) => [r.id, r]));
    for (const [i, bid] of BED_IDS.entries()) {
      const r = afterVersions.get(bid);
      const expected = moderation[i] === 3 ? r.content_version : moderation[i];
      if (r.content_version !== 4 || r.moderated_version !== expected)
        throw new Error(`moderation state wrong for bed ${i}: ${JSON.stringify(r)}`);
    }
    evidence.scratchA.afterFirstApply = {
      changedTables: changed,
      rules: rules1,
      counts: counts1,
      bedRows: movedRows,
      bedCategoryProductsWithWall: await bedWallCount(a),
      mountableAfter: (await mountableList(a)).length,
      wallPanelCategory: (
        await rows(
          a,
          "SELECT c.slug FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = '11111111-1111-4111-8111-111111111111'",
        )
      )[0].slug,
    };
    if (JSON.stringify(changed) !== JSON.stringify(['category_placement_rules', 'products']))
      throw new Error(`Unexpected changed tables: ${changed.join(',')}`);
    await a.query(migrationSql);
    const fp2 = await fingerprint(a);
    evidence.scratchA.idempotent = JSON.stringify(fp2) === JSON.stringify(fp1);
    if (!evidence.scratchA.idempotent) throw new Error('Second apply changed data');
    await a.query(INVERSE_SQL);
    const fp3 = await fingerprint(a, { strip: true });
    evidence.scratchA.inverseRestoresState = JSON.stringify(fp3) === JSON.stringify(fp0stable);
    evidence.scratchA.rulesAfterInverse = await ruleRows(a);
    evidence.scratchA.inverseDiffTables = changedTables(fp0stable, fp3);
    const bedJson3 = await rows(
      a,
      "SELECT id, to_jsonb(p) - 'search_vector' - 'searchVector' AS j FROM products p WHERE id = ANY($1::text[]) ORDER BY id",
      [BED_IDS],
    );
    evidence.scratchA.inverseRowDiff = bedJson0.map((r, i) =>
      Object.keys(r.j)
        .filter((k) => JSON.stringify(r.j[k]) !== JSON.stringify(bedJson3[i].j[k]))
        .map((k) => `${k}: ${JSON.stringify(r.j[k])} -> ${JSON.stringify(bedJson3[i].j[k])}`),
    );
    if (!evidence.scratchA.inverseRestoresState)
      throw new Error('Inverse did not restore the pre-migration state');
    await a.query(migrationSql);
    evidence.scratchA.reapplyAfterInverse =
      JSON.stringify(await fingerprint(a)) !== JSON.stringify(fp0);
    await a.end();
    a = undefined;

    // ---- Phase 3: scratch B = read-only clone of the real local catalogue ---------------------------------------------
    localDb = new Client({ connectionString: localCatalogUrl, connectionTimeoutMillis: 5000 });
    await localDb.connect();
    await localDb.query('SET default_transaction_read_only = on');
    b = await createScratch(e2e, scratchB);
    created.push(scratchB);
    evidence.scratchBCopiedRows = await copyData(localDb, b);
    const localMigrated = (
      await rows(localDb, 'SELECT 1 FROM _prisma_migrations WHERE migration_name = $1', [MIGRATION])
    ).length;
    evidence.localKeyifCatalogHasMigration = localMigrated === 1; // expected false: this runner never applies it there
    const bPre = {
      rules: await ruleRows(b),
      counts: await categoryCounts(b),
      mountable: await mountableList(b),
      bedWall: await bedWallCount(b),
      activeProducts: (
        await rows(
          b,
          "SELECT count(*)::int n FROM products WHERE status='ACTIVE' AND deleted_at IS NULL",
        )
      )[0].n,
    };
    await b.query(migrationSql);
    const bPost = {
      rules: await ruleRows(b),
      counts: await categoryCounts(b),
      mountable: await mountableList(b),
      bedWall: await bedWallCount(b),
      beds: await rows(
        b,
        `SELECT p.id, c.slug, p.depth FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = ANY($1::text[]) ORDER BY p.id`,
        [BED_IDS],
      ),
    };
    evidence.scratchB = {
      pre: {
        ...bPre,
        mountable: bPre.mountable.length,
        mountableNames: bPre.mountable.map((m) => `${m.category}: ${m.name}`),
      },
      post: {
        ...bPost,
        mountable: bPost.mountable.length,
        mountableNames: bPost.mountable.map((m) => `${m.category}: ${m.name}`),
      },
    };
    const bedsInMountable = bPost.mountable.filter((m) => BED_IDS.includes(m.id)).length;
    evidence.scratchB.bedsStillMountableAfter = bedsInMountable;
    if (bedsInMountable !== 0 || bPost.bedWall !== 0)
      throw new Error('A bed is still mountable / has WALL after the migration');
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
    const e2eAfter = await fingerprint(e2e);
    evidence.e2e = {
      changedTables: changedTables(e2eBefore, e2eAfter),
      rulesAfter: await ruleRows(e2e),
      countsAfter: await categoryCounts(e2e),
      bedCategoryProductsWithWall: await bedWallCount(e2e),
    };
    const post = await historyCheck(e2e, false);
    evidence.e2eHistoryAfter = post;
    if (post.problems.length)
      throw new Error(
        `E2E migration history not acceptable after apply: ${post.problems.join('; ')}`,
      );
    const wanted = evidence.e2e.rulesAfter;
    const yb = wanted.find((r) => r.slug === 'yatak-basligi');
    const tvr = wanted.find((r) => r.slug === 'televizyon');
    if (
      yb.allowed !== '{FLOOR}' ||
      yb.default !== 'FLOOR' ||
      tvr.allowed !== '{WALL,SURFACE}' ||
      tvr.default !== 'SURFACE'
    )
      throw new Error('E2E rules not narrowed');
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
