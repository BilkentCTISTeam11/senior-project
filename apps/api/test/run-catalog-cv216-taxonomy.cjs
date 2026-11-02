#!/usr/bin/env node
/**
 * Reviewed runner for CV2-16a release W0a (spec CV2-16a-taxonomy.md rev 3, §9.2): migrations
 * 20261102120000_catalog_cv216_fixture_enum (M1) and 20261102120100_catalog_cv216_tree (M2). The M3 retype is release W0b and
 * is not in this migration chain; its phases are reported as `skipped (W0b)`.
 *
 *   DATABASE_URL=postgresql://…@localhost:5432/keyif_catalog node apps/api/test/run-catalog-cv216-taxonomy.cjs
 *
 * Writes ONLY scratch databases named `cv216_<8 hex>` that this process creates and drops (it refuses any other name and checks
 * that none is left). DATABASE_URL only supplies the local host and credentials (port 5432, database keyif_catalog or
 * keyif_catalog_e2e; neither is opened for writing). Phase B reads its source (default keyif_catalog; CV216_B_SOURCE may name
 * keyif_restore_rehearsal, the 05h restore-rehearsal copy that is the authoritative gate) only through `pg_dump` and a read-only
 * session. Never touches keyif_catalog_e2e, keyif_mobile*, keyif_editor; runs no HTTP server, Redis or storage client.
 *
 * Phases
 *  A1 chain-built: empty scratch → `prisma migrate deploy` (head): 15 frozen categories under their parents, 18 rules with the
 *     frozen anchors and NONE fixture, PANEL/LINEAR in the enum, no PANEL/LINEAR placement type yet (W0b), clean history; the M2
 *     body re-run changes nothing.
 *  A2 SQL-built to M1: fingerprint → M2 → M2 again (no change) → the documented M2 inverse restores the pre-M2 fingerprint.
 *  C  guards, each in a rolled-back transaction on A2 (pre-M2 state): misplaced slug, leaf with a child, foreign child of the new
 *     root, a parent root that is not a root (all raise); dev-seed hali-kaplama filled; edited name and set room types kept with a
 *     NOTICE; a differing admin rule on parke kept; the inverse keeps a category a product uses.
 *  B  clone of the source: STOPS unless it holds an APPLIED BULK_ABO batch and the 05b SEED batch. Row fingerprints by primary key
 *     of the catalogue tables before/after M1+M2: only the whitelisted additions and the dev-seed room-type fill; M2 again: no
 *     change. CV216_B_EXERCISE=1 runs the diff without the batch precondition (recorded; never a gate pass).
 * CV216_PHASES=A,C skips B (default A,B,C). The database password reaches pg_dump only through the environment, never argv.
 * Evidence goes to a private 0700 directory.
 */
const { randomBytes, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { mkdirSync, writeFileSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { createRequire } = require('node:module');
const { resolve, join } = require('node:path');
const {
  migrationHistoryProblems,
  readMigrationDirectories,
  HISTORY_SQL,
} = require('./migration-history.cjs');

const M1 = '20261102120000_catalog_cv216_fixture_enum';
const M2 = '20261102120100_catalog_cv216_tree';
const apiRoot = resolve(__dirname, '..');
const repoRoot = resolve(apiRoot, '../..');
const req = createRequire(join(apiRoot, 'package.json'));
const { Client } = req('pg');
const migrationRoot = join(apiRoot, 'prisma/migrations');
const frozen = JSON.parse(
  readFileSync(join(apiRoot, 'prisma/seed/catalog-cv216-tree-v1.json'), 'utf8'),
);
const FROZEN_PARENT = new Map(frozen.categories.map((c) => [c.slug, c.parentSlug]));
const FROZEN_ROOMS = new Map(frozen.categories.map((c) => [c.slug, c.roomTypes]));
const RULES = new Map([
  ...frozen.categories.filter((c) => c.leaf).map((c) => [c.slug, c.leaf.anchors]),
  ...frozen.existingLeafRules.map((r) => [r.slug, r.anchors]),
]);
const DEV_SEED = frozen.devSeedNames;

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
  throw new Error('Catalogue local database URL required (only its host and credentials are used)');
}
const urlFor = (name) => {
  const u = new URL(base.href);
  u.pathname = `/${name}`;
  u.search = '';
  u.port = '5432';
  return u.href;
};
const SCRATCH = /^cv216_[0-9a-f]{8}$/;
const scratchName = () => `cv216_${randomBytes(4).toString('hex')}`;
const assertScratch = (name) => {
  if (!SCRATCH.test(name)) throw new Error(`Refusing a non-scratch database: ${name}`);
  return name;
};
const B_SOURCES = new Set(['keyif_catalog', 'keyif_restore_rehearsal']);
const bSource = input.CV216_B_SOURCE || 'keyif_catalog';
if (!B_SOURCES.has(bSource))
  throw new Error(`CV216_B_SOURCE must be one of ${[...B_SOURCES].join(', ')}`);
const bExercise = input.CV216_B_EXERCISE === '1';
// CV216_PHASES=A,C skips phase B (default A,B,C). A is always needed: C runs on the A2 database.
const PHASES = new Set(
  (input.CV216_PHASES || 'A,B,C').split(',').map((p) => p.trim().toUpperCase()),
);
if (![...PHASES].every((p) => ['A', 'B', 'C'].includes(p)) || !PHASES.has('A'))
  throw new Error('CV216_PHASES must list A and optionally B and C');

const sql = (name) => readFileSync(join(migrationRoot, name, 'migration.sql'), 'utf8');
const allMigrations = readMigrationDirectories(migrationRoot)
  .map((d) => d.name)
  .sort();
for (const m of [M1, M2])
  if (!allMigrations.includes(m)) throw new Error(`Migration directory missing: ${m}`);
if (allMigrations.some((m) => m.includes('cv216_fixture_retype')))
  throw new Error('M3 (W0b) is in the chain: this runner covers W0a only');
const upToM1 = allMigrations.filter((m) => m <= M1);
const m2Sql = sql(M2);
const INVERSE_SQL = m2Sql
  .split('\n')
  .filter((l) => l.startsWith('--| '))
  .map((l) => l.slice(4))
  .join('\n');

/* ----------------------------------------------------------------------------------------------------- helpers */

const rows = async (db, text, params) => (await db.query(text, params)).rows;
const must = (ok, message) => {
  if (!ok) throw new Error(message);
};
const STRIP = ['search_vector', 'searchVector'];
/** Per-table `count:md5` of the ordered jsonb rows (whole database except `_prisma_migrations`). */
async function fingerprint(db) {
  const tables = (
    await rows(db, "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")
  )
    .map((r) => r.tablename)
    .filter((t) => t !== '_prisma_migrations');
  const out = {};
  for (const t of tables) {
    must(/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(t), 'Unsafe table name');
    const expr = `(to_jsonb(x)${STRIP.map((c) => ` - '${c}'`).join('')})`;
    const r = (
      await rows(
        db,
        `SELECT count(*)::int AS n, md5(coalesce(jsonb_agg(${expr} ORDER BY ${expr}::text)::text,'[]')) AS hash FROM "${t}" x`,
      )
    )[0];
    out[t] = `${r.n}:${r.hash}`;
  }
  return out;
}
const changedTables = (a, b) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((t) => a[t] !== b[t]);

/** Row fingerprints by primary key: { table: Map(pkJson -> md5(row)) } for the catalogue tables of spec §9.2 B. */
async function rowFingerprints(db) {
  const tables = (
    await rows(
      db,
      `SELECT tablename FROM pg_tables WHERE schemaname='public' AND (tablename IN ('categories','category_placement_rules','placement_types',
         'products','product_images','product_variants','product_surface_specs','product_opening_specs','assets_3d','vendor_profiles')
         OR tablename LIKE 'catalog\\_%') ORDER BY tablename`,
    )
  ).map((r) => r.tablename);
  const out = {};
  for (const t of tables) {
    must(/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(t), 'Unsafe table name');
    const pk = (
      await rows(
        db,
        `SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
          WHERE i.indrelid = $1::regclass AND i.indisprimary ORDER BY array_position(i.indkey::int2[], a.attnum)`,
        [`public."${t}"`],
      )
    ).map((r) => r.attname);
    must(pk.length > 0, `No primary key: ${t}`);
    const key = `jsonb_build_array(${pk.map((c) => `x."${c.replaceAll('"', '""')}"`).join(', ')})::text`;
    const map = new Map();
    for (const r of await rows(
      db,
      `SELECT ${key} AS k, md5((to_jsonb(x)${STRIP.map((c) => ` - '${c}'`).join('')})::text) AS h FROM "${t}" x`,
    ))
      map.set(r.k, r.h);
    out[t] = map;
  }
  return out;
}
function rowDiff(before, after) {
  const diff = {};
  for (const t of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[t] ?? new Map();
    const b = after[t] ?? new Map();
    const added = [...b.keys()].filter((k) => !a.has(k));
    const removed = [...a.keys()].filter((k) => !b.has(k));
    const changed = [...b.keys()].filter((k) => a.has(k) && a.get(k) !== b.get(k));
    if (added.length || removed.length || changed.length) diff[t] = { added, removed, changed };
  }
  return diff;
}

async function frozenState(db) {
  const cats = await rows(
    db,
    `SELECT c.slug, p.slug AS parent, c.depth, c.status::text AS status, c.room_types::text[] AS rooms, c.name, c.name_en
       FROM categories c LEFT JOIN categories p ON p.id = c.parent_id WHERE c.slug = ANY($1::text[])`,
    [[...FROZEN_PARENT.keys()]],
  );
  const rules = await rows(
    db,
    `SELECT c.slug, r.default_anchor::text AS "default", r.allowed_anchors::text[] AS allowed, r.default_fixture::text AS fixture,
            r.carries_items, r.accepts_recessed, r.default_recess_depth
       FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug = ANY($1::text[])`,
    [[...RULES.keys()]],
  );
  return { cats, rules };
}
function checkFrozen({ cats, rules }) {
  const problems = [];
  for (const [slug, parent] of FROZEN_PARENT) {
    const c = cats.find((x) => x.slug === slug);
    if (!c) problems.push(`missing category ${slug}`);
    else {
      if (c.parent !== parent) problems.push(`${slug} under ${c.parent}, expected ${parent}`);
      if (c.status !== 'ACTIVE') problems.push(`${slug} not ACTIVE`);
      if (c.depth !== (parent === null ? 0 : 1)) problems.push(`${slug} depth ${c.depth}`);
      if (c.rooms.join() !== FROZEN_ROOMS.get(slug).join())
        problems.push(`${slug} room types ${c.rooms.join()}`);
    }
  }
  for (const [slug, anchors] of RULES) {
    const r = rules.find((x) => x.slug === slug);
    if (!r) problems.push(`missing rule ${slug}`);
    else if (
      r.default !== anchors[0] ||
      r.allowed.join() !== anchors.join() ||
      r.fixture !== 'NONE' ||
      r.carries_items ||
      r.accepts_recessed ||
      r.default_recess_depth !== null
    )
      problems.push(`rule ${slug} = ${r.default}/${r.allowed.join()}/${r.fixture}`);
  }
  return problems;
}

/** Runs SQL inside a transaction that is always rolled back; returns { error, notices, probe }. */
async function rolledBack(db, statements, probe) {
  const notices = [];
  const onNotice = (n) => notices.push(n.message);
  db.on('notice', onNotice);
  await db.query('BEGIN');
  try {
    for (const s of statements.slice(0, -1)) await db.query(s);
    let error = null;
    try {
      await db.query('SAVEPOINT m2');
      await db.query(statements[statements.length - 1]);
    } catch (e) {
      error = e.message;
      await db.query('ROLLBACK TO SAVEPOINT m2');
    }
    return {
      error,
      notices: notices.filter((n) => n.startsWith('catalog_cv216_tree')),
      probe: probe ? await probe(db) : undefined,
    };
  } finally {
    await db.query('ROLLBACK');
    db.off('notice', onNotice);
  }
}
const idOf = async (db, slug) =>
  (await rows(db, 'SELECT id FROM categories WHERE slug = $1', [slug]))[0]?.id;

function dumpRestore(source, target) {
  assertScratch(target);
  const user = decodeURIComponent(base.username || 'postgres');
  const local = spawnSync('which', ['pg_dump'], { encoding: 'utf8' }).status === 0;
  const env = { ...process.env, PGPASSWORD: decodeURIComponent(base.password || '') };
  // pg_dump only reads the source (a read-only snapshot); pg_restore writes only the scratch target.
  const pipeline = `pg_dump -h ${local ? base.hostname : 'localhost'} -p 5432 -U ${user} -Fc --no-owner ${source} | pg_restore -h ${local ? base.hostname : 'localhost'} -p 5432 -U ${user} --no-owner --exit-on-error -d ${target}`;
  must(
    B_SOURCES.has(source) &&
      /^[a-zA-Z0-9_.-]+$/.test(user) &&
      /^[a-zA-Z0-9.-]+$/.test(base.hostname),
    'Unsafe dump command',
  );
  const result = local
    ? spawnSync('sh', ['-c', pipeline], { encoding: 'utf8', env })
    : spawnSync(
        'docker',
        [
          'exec',
          // The name only: docker copies the value from this process's environment (never in argv / the process list).
          '-e',
          'PGPASSWORD',
          input.CV216_PG_CONTAINER || 'keyif-postgres-1',
          'sh',
          '-c',
          pipeline,
        ],
        { encoding: 'utf8', env },
      );
  if (result.status !== 0)
    throw new Error(`pg_dump | pg_restore failed: ${(result.stderr || '').slice(0, 400)}`);
  return local ? 'local pg_dump' : `docker exec ${input.CV216_PG_CONTAINER || 'keyif-postgres-1'}`;
}

/* -------------------------------------------------------------------------------------------------------- main */

(async () => {
  const dir = join(tmpdir(), `cv216-taxonomy-${randomUUID()}`);
  mkdirSync(dir, { mode: 0o700 });
  const evidence = { dir, m1: M1, m2: M2, inverseSql: INVERSE_SQL, scratch: [], dropped: [] };
  const admin = new Client({ connectionString: urlFor('postgres'), connectionTimeoutMillis: 5000 });
  const open = [];
  let failure;
  const createScratch = async () => {
    const name = assertScratch(scratchName());
    await admin.query(`CREATE DATABASE "${name}"`);
    evidence.scratch.push(name);
    const db = new Client({ connectionString: urlFor(name) });
    await db.connect();
    open.push(db);
    const id = (await rows(db, 'SELECT current_database() AS db, inet_server_port() AS port'))[0];
    must(id.db === name && id.port === 5432, 'Unexpected connected scratch target');
    return { name, db };
  };
  try {
    await admin.connect();
    const su = (await rows(admin, 'SELECT rolsuper FROM pg_roles WHERE rolname = current_user'))[0];
    must(su?.rolsuper, 'Superuser required (scratch databases and pg_restore)');

    /* ---- A1: chain-built head ---------------------------------------------------------------------------------- */
    const a1 = await createScratch();
    const deploy = spawnSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
      cwd: apiRoot,
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: `${urlFor(a1.name)}?schema=public` },
    });
    must(
      deploy.status === 0,
      `prisma migrate deploy failed: ${(deploy.stderr || deploy.stdout).slice(-600)}`,
    );
    const headState = await frozenState(a1.db);
    const enumValues = (
      await rows(a1.db, `SELECT unnest(enum_range(NULL::"FixtureType"))::text AS v`)
    ).map((r) => r.v);
    const placementTypes = await rows(
      a1.db,
      `SELECT code FROM placement_types WHERE kind = 'fixture' AND code IN ('PANEL','LINEAR')`,
    );
    const fpHead = await fingerprint(a1.db);
    await a1.db.query(m2Sql);
    const fpRerun = await fingerprint(a1.db);
    evidence.a1 = {
      database: a1.name,
      frozenProblems: checkFrozen(headState),
      categories: headState.cats.length,
      rules: headState.rules.length,
      enumHasPanelLinear: enumValues.includes('PANEL') && enumValues.includes('LINEAR'),
      placementTypesPanelLinear: placementTypes.length,
      placementTypesNote: 'the PANEL/LINEAR placement_types rows come with M3 (W0b); W0a expects 0',
      historyProblems: migrationHistoryProblems(
        await rows(a1.db, HISTORY_SQL),
        readMigrationDirectories(migrationRoot),
      ),
      m2RerunChangedTables: changedTables(fpHead, fpRerun),
      totals: {
        categories: Number((await rows(a1.db, 'SELECT count(*)::int AS n FROM categories'))[0].n),
        rules: Number(
          (await rows(a1.db, 'SELECT count(*)::int AS n FROM category_placement_rules'))[0].n,
        ),
      },
    };
    must(
      evidence.a1.frozenProblems.length === 0,
      `A1 frozen state: ${evidence.a1.frozenProblems.join('; ')}`,
    );
    must(
      evidence.a1.categories === 15 && evidence.a1.rules === 18,
      'A1: expected 15 categories and 18 rules',
    );
    must(evidence.a1.enumHasPanelLinear, 'A1: enum lacks PANEL/LINEAR');
    must(
      evidence.a1.placementTypesPanelLinear === 0,
      'A1: W0a must not create PANEL/LINEAR placement types',
    );
    must(
      evidence.a1.historyProblems.length === 0,
      `A1 history: ${evidence.a1.historyProblems.join('; ')}`,
    );
    must(
      evidence.a1.m2RerunChangedTables.length === 0,
      `A1: M2 re-run changed ${evidence.a1.m2RerunChangedTables.join(', ')}`,
    );

    /* ---- A2: SQL-built to M1, M2 forward, again, inverse -------------------------------------------------------- */
    const a2 = await createScratch();
    for (const m of upToM1) await a2.db.query(sql(m));
    const fp0 = await fingerprint(a2.db);
    const notices = [];
    a2.db.on('notice', (n) => notices.push(n.message));
    await a2.db.query(m2Sql);
    const fp1 = await fingerprint(a2.db);
    const forwardState = await frozenState(a2.db);
    await a2.db.query(m2Sql);
    const fp2 = await fingerprint(a2.db);
    await a2.db.query(`BEGIN; ${INVERSE_SQL} COMMIT;`);
    const fp3 = await fingerprint(a2.db);
    a2.db.removeAllListeners('notice');
    evidence.a2 = {
      database: a2.name,
      migrationsApplied: upToM1.length,
      forwardChangedTables: changedTables(fp0, fp1),
      forwardProblems: checkFrozen(forwardState),
      secondRunChangedTables: changedTables(fp1, fp2),
      inverseRestoresPreM2: changedTables(fp0, fp3).length === 0,
      inverseDiff: changedTables(fp0, fp3),
      notices,
    };
    must(
      JSON.stringify(evidence.a2.forwardChangedTables) ===
        JSON.stringify(['categories', 'category_placement_rules']),
      `A2: M2 changed ${evidence.a2.forwardChangedTables.join(', ')}`,
    );
    must(evidence.a2.forwardProblems.length === 0, `A2: ${evidence.a2.forwardProblems.join('; ')}`);
    must(evidence.a2.secondRunChangedTables.length === 0, 'A2: M2 is not idempotent');
    must(
      notices.filter((n) => n.includes('kept')).length === 0,
      'A2: a fresh run or re-run raised a keep NOTICE',
    );
    must(
      evidence.a2.inverseRestoresPreM2,
      `A2: inverse left ${evidence.a2.inverseDiff.join(', ')}`,
    );

    if (PHASES.has('C')) {
      /* ---- C: guards in rolled-back transactions (A2 is back at the pre-M2 state) ---------------------------------- */
      const db = a2.db;
      const insertCategory = (slug, parentSlug, extra = {}) =>
        `INSERT INTO categories (id, parent_id, name, name_en, slug, depth, sort_order, room_types) VALUES (gen_random_uuid()::text, ${
          parentSlug ? `(SELECT id FROM categories WHERE slug = '${parentSlug}')` : 'NULL'
        }, '${extra.name ?? slug}', ${extra.nameEn ? `'${extra.nameEn}'` : 'NULL'}, '${slug}', ${parentSlug ? 1 : 0}, 99, '${extra.rooms ?? '{}'}'::"RoomType"[])`;
      const catRow = (slug) => async (d) =>
        (
          await rows(
            d,
            `SELECT name, name_en, room_types::text[] AS rooms FROM categories WHERE slug = $1`,
            [slug],
          )
        )[0];
      const guards = {};
      guards.misplacedSlugRaises = await rolledBack(db, [
        insertCategory('cam-bolme', 'aydinlatma'),
        m2Sql,
      ]);
      guards.leafWithChildRaises = await rolledBack(db, [
        insertCategory('lineer-armatur', 'aydinlatma'),
        insertCategory('lineer-alt', 'lineer-armatur'),
        m2Sql,
      ]);
      guards.foreignChildOfRootRaises = await rolledBack(db, [
        insertCategory('tasarim-uygulamalari', null),
        insertCategory('yabanci', 'tasarim-uygulamalari'),
        m2Sql,
      ]);
      guards.parentNotRootRaises = await rolledBack(db, [
        `UPDATE categories SET parent_id = (SELECT id FROM categories WHERE slug = 'aydinlatma') WHERE slug = 'yuzey-malzemeleri'`,
        m2Sql,
      ]);
      guards.devSeedRowFilled = await rolledBack(
        db,
        [
          insertCategory('hali-kaplama', 'yuzey-malzemeleri', {
            name: DEV_SEED['hali-kaplama'].name,
            nameEn: DEV_SEED['hali-kaplama'].nameEn,
          }),
          m2Sql,
        ],
        catRow('hali-kaplama'),
      );
      guards.editedNameKept = await rolledBack(
        db,
        [
          insertCategory('hali-kaplama', 'yuzey-malzemeleri', {
            name: 'Halı (admin)',
            nameEn: DEV_SEED['hali-kaplama'].nameEn,
          }),
          m2Sql,
        ],
        catRow('hali-kaplama'),
      );
      guards.setRoomTypesKept = await rolledBack(
        db,
        [
          insertCategory('tas', 'yuzey-malzemeleri', {
            name: DEV_SEED.tas.name,
            nameEn: DEV_SEED.tas.nameEn,
            rooms: '{BATHROOM}',
          }),
          m2Sql,
        ],
        catRow('tas'),
      );
      guards.adminRuleOnParkeKept = await rolledBack(
        db,
        [
          `INSERT INTO category_placement_rules (category_id, default_anchor, default_fixture, allowed_anchors, updated_at) VALUES ((SELECT id FROM categories WHERE slug = 'parke'), 'WALL', 'NONE', '{WALL}', CURRENT_TIMESTAMP)`,
          m2Sql,
        ],
        async (d) =>
          (
            await rows(
              d,
              `SELECT r.default_anchor::text AS d, r.allowed_anchors::text[] AS a FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug = 'parke'`,
            )
          )[0],
      );
      // A category that something still references (here a category field; a product works the same way) survives the inverse.
      guards.inverseKeepsUsedCategory = await rolledBack(
        db,
        [
          m2Sql,
          `INSERT INTO category_fields (id, category_id, key, label, type) VALUES ('cv216-guard-field', (SELECT id FROM categories WHERE slug = 'tavan-kaplama'), 'cv216_guard', 'guard', 'TEXT')`,
          INVERSE_SQL,
        ],
        async (d) => ({
          tavan: Boolean(await idOf(d, 'tavan-kaplama')),
          zemin: Boolean(await idOf(d, 'zemin-kaplama')),
          root: Boolean(await idOf(d, 'tasarim-uygulamalari')),
          tavanRule: (
            await rows(
              d,
              `SELECT count(*)::int AS n FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug = 'tavan-kaplama'`,
            )
          )[0].n,
          zeminRule: (
            await rows(
              d,
              `SELECT count(*)::int AS n FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug = 'zemin-kaplama'`,
            )
          )[0].n,
        }),
      );
      // A rule with the frozen anchors but another carries_items is a differing admin rule: kept, with a NOTICE.
      guards.carriesItemsRuleNotice = await rolledBack(
        db,
        [
          `INSERT INTO category_placement_rules (category_id, default_anchor, default_fixture, allowed_anchors, carries_items, updated_at) VALUES ((SELECT id FROM categories WHERE slug = 'fayans'), 'FLOOR', 'NONE', '{FLOOR,WALL}', true, CURRENT_TIMESTAMP)`,
          m2Sql,
        ],
        async (d) =>
          (
            await rows(
              d,
              `SELECT r.carries_items FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug = 'fayans'`,
            )
          )[0],
      );
      evidence.c = guards;
      const raised = (g, text) => g.error && g.error.includes(text);
      must(
        raised(guards.misplacedSlugRaises, 'under another parent'),
        'C: misplaced slug did not raise',
      );
      must(
        raised(guards.leafWithChildRaises, 'children outside the frozen tree'),
        'C: leaf with a child did not raise',
      );
      must(
        raised(guards.foreignChildOfRootRaises, 'children outside the frozen tree'),
        'C: foreign child did not raise',
      );
      must(
        raised(guards.parentNotRootRaises, 'missing or not a root'),
        'C: parent root check did not raise',
      );
      must(
        !guards.devSeedRowFilled.error &&
          guards.devSeedRowFilled.probe.rooms.join() === FROZEN_ROOMS.get('hali-kaplama').join(),
        'C: dev-seed row not filled',
      );
      must(
        !guards.editedNameKept.error &&
          guards.editedNameKept.probe.rooms.length === 0 &&
          guards.editedNameKept.notices.some((n) => n.includes('hali-kaplama')),
        'C: edited row changed or no NOTICE',
      );
      must(
        !guards.setRoomTypesKept.error && guards.setRoomTypesKept.probe.rooms.join() === 'BATHROOM',
        'C: set room types overwritten',
      );
      must(
        !guards.adminRuleOnParkeKept.error &&
          guards.adminRuleOnParkeKept.probe.d === 'WALL' &&
          guards.adminRuleOnParkeKept.notices.some((n) => n.includes('parke')),
        'C: admin rule not kept',
      );
      must(
        !guards.inverseKeepsUsedCategory.error &&
          guards.inverseKeepsUsedCategory.probe.tavan &&
          !guards.inverseKeepsUsedCategory.probe.zemin &&
          !guards.inverseKeepsUsedCategory.probe.root &&
          guards.inverseKeepsUsedCategory.probe.tavanRule === 1 &&
          guards.inverseKeepsUsedCategory.probe.zeminRule === 0,
        'C: inverse removed a used category or its rule, or kept an unused one',
      );
      must(
        !guards.carriesItemsRuleNotice.error &&
          guards.carriesItemsRuleNotice.probe.carries_items === true &&
          guards.carriesItemsRuleNotice.notices.some((n) => n.includes('fayans')),
        'C: a rule differing only in carries_items was not kept with a NOTICE',
      );
      evidence.cW0b =
        'skipped (W0b): admin SCONCE in panel-armatur kept; full inverse with a LINEAR product and a PANEL rule default';
    } else evidence.c = 'skipped (CV216_PHASES)';

    if (PHASES.has('B')) {
      /* ---- B: clone of the source --------------------------------------------------------------------------------- */
      const source = new Client({
        connectionString: urlFor(bSource),
        connectionTimeoutMillis: 5000,
      });
      await source.connect();
      await source.query('SET default_transaction_read_only = on');
      const batches = await rows(
        source,
        `SELECT kind::text AS kind, status::text AS status, count(*)::int AS n FROM catalog_import_batches GROUP BY 1, 2 ORDER BY 1, 2`,
      );
      const sourceMigrations = (
        await rows(
          source,
          `SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
        )
      ).map((r) => r.migration_name);
      await source.end();
      const has = (kind) => batches.some((b) => b.kind === kind && b.status === 'APPLIED');
      evidence.b = {
        source: bSource,
        batches,
        sourceHasM2: sourceMigrations.includes(M2),
        exercise: bExercise,
      };
      if (!has('BULK_ABO') || !has('SEED')) {
        evidence.b.stopped = `source ${bSource} has no APPLIED ${!has('BULK_ABO') ? 'BULK_ABO' : 'SEED'} batch (spec §9.2 B stops; the authoritative gate is the 05h restore-rehearsal copy)`;
      }
      if (!evidence.b.stopped || bExercise) {
        const b = await createScratch();
        evidence.b.clone = { database: b.name, via: dumpRestore(bSource, b.name) };
        const before = await rowFingerprints(b.db);
        await b.db.query(sql(M1));
        await b.db.query(m2Sql);
        const after = await rowFingerprints(b.db);
        const diff = rowDiff(before, after);
        const slugsOf = async (keys) =>
          keys.length
            ? (
                await rows(
                  b.db,
                  `SELECT slug FROM categories WHERE jsonb_build_array(id)::text = ANY($1::text[])`,
                  [keys],
                )
              )
                .map((r) => r.slug)
                .sort()
            : [];
        const ruleSlugsOf = async (keys) =>
          keys.length
            ? (
                await rows(
                  b.db,
                  `SELECT c.slug FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE jsonb_build_array(r.category_id)::text = ANY($1::text[])`,
                  [keys],
                )
              )
                .map((r) => r.slug)
                .sort()
            : [];
        const problems = [];
        for (const [t, d] of Object.entries(diff)) {
          if (d.removed.length) problems.push(`${t}: ${d.removed.length} removed`);
          if (t === 'categories') {
            for (const slug of await slugsOf(d.added))
              if (!FROZEN_PARENT.has(slug)) problems.push(`categories: unexpected ${slug}`);
            for (const slug of await slugsOf(d.changed))
              if (!Object.hasOwn(DEV_SEED, slug)) problems.push(`categories: changed ${slug}`);
          } else if (t === 'category_placement_rules') {
            if (d.changed.length) problems.push(`rules: ${d.changed.length} changed`);
            for (const slug of await ruleSlugsOf(d.added))
              if (!RULES.has(slug)) problems.push(`rules: unexpected ${slug}`);
          } else problems.push(`${t}: ${d.added.length} added, ${d.changed.length} changed`);
        }
        const after2 = await rowFingerprints(b.db);
        await b.db.query(m2Sql);
        const again = rowDiff(after2, await rowFingerprints(b.db));
        evidence.b.diff = Object.fromEntries(
          Object.entries(diff).map(([t, d]) => [
            t,
            { added: d.added.length, removed: d.removed.length, changed: d.changed.length },
          ]),
        );
        evidence.b.addedCategories = await slugsOf(diff.categories?.added ?? []);
        evidence.b.changedCategories = await slugsOf(diff.categories?.changed ?? []);
        evidence.b.addedRules = await ruleSlugsOf(diff.category_placement_rules?.added ?? []);
        evidence.b.problems = problems;
        evidence.b.secondRunDiff = Object.keys(again);
        evidence.b.frozenProblems = checkFrozen(await frozenState(b.db)).filter(
          (p) => !p.includes('room types') && !p.startsWith('rule '),
        );
        must(problems.length === 0, `B: ${problems.join('; ')}`);
        must(evidence.b.secondRunDiff.length === 0, 'B: M2 re-run changed rows');
        evidence.b.gate = evidence.b.stopped
          ? 'exercise only (precondition overridden); not a gate pass'
          : 'pass';
      }
    } else evidence.b = { skipped: 'CV216_PHASES' };
    evidence.bW0b = 'skipped (W0b): M3 retype diff and the full M3 inverse';
  } catch (error) {
    failure = error;
    evidence.failure = String(error.stack || error);
  } finally {
    for (const db of open) await db.end().catch(() => {});
    for (const name of evidence.scratch) {
      assertScratch(name);
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).then(
        () => evidence.dropped.push(name),
        (e) => (evidence.dropFailure = String(e)),
      );
    }
    const left = await rows(
      admin,
      `SELECT datname FROM pg_database WHERE datname = ANY($1::text[])`,
      [evidence.scratch],
    ).catch(() => []);
    evidence.scratchLeft = left.map((r) => r.datname);
    await admin.end().catch(() => {});
    writeFileSync(join(dir, 'evidence.json'), JSON.stringify(evidence, null, 2), { mode: 0o600 });
    console.log(
      JSON.stringify({
        ok: !failure && evidence.scratchLeft.length === 0,
        evidence: join(dir, 'evidence.json'),
      }),
    );
    if (failure || evidence.scratchLeft.length) {
      console.error(failure ? failure.message : 'scratch databases left behind');
      process.exitCode = 1;
    }
  }
})();
