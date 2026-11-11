#!/usr/bin/env node
/**
 * Reviewed runner for CV2-22 release W0b (spec CV2-22-detector-expansion-categories.md rev 3.1, section 8 and 4.2/4.3): migrations
 * 20261110120100_catalog_cv222_tree (M2) and 20261110120200_catalog_cv222_widening (M3), on top of M1 (20261110120000, W0a, live).
 *
 *   DATABASE_URL=postgresql://...@localhost:5432/<any> node apps/api/test/run-catalog-cv222-taxonomy.cjs
 *
 * Writes ONLY scratch databases named `cv222_<8 hex>` that this process creates and drops (it refuses any other name and checks that
 * none is left). DATABASE_URL only supplies the local host and credentials; no named database is ever opened. Runs no HTTP server,
 * Redis or storage client. Clones of a named database are not made here (the live rehearsal in ops/cv222-w0b-deploy.sh is the
 * clone-based gate); phase B diffs row fingerprints of a SQL-built scratch database before/after M2+M3 instead.
 *
 * Phases
 *  A1 chain-built: empty scratch -> `prisma migrate deploy` (head): 28 frozen categories under their parents at the frozen depth, 20 rules
 *     (frozen anchors, fixture, carries_items, soft host), groups/roots without rules, roots +2, bedding leaves under dekorasyon, the two
 *     widened rules, clean history; the M2 and M3 bodies re-run change nothing.
 *  A2 SQL-built to M1 (pre-M2): fingerprint -> M2 -> M3 -> both again (no change) -> the documented inverses (M3 first, then M2) restore it.
 *  B  row-level diff on A2 (before/after M2+M3): categories +28 (nothing changed), rules +20 added and exactly the 2 widened rules changed,
 *     every other table identical.
 *  C  guards, each in a rolled-back transaction on A2 (pre-M2) or on a pre-M1 scratch: slug under another parent, foreign child of a new root,
 *     child under a frozen leaf, parent that is not a depth-0 root, RoomType values missing (all raise); postcondition (wrong depth,
 *     rule on a root) raises; a pre-existing HIDDEN frozen slug passes and stays HIDDEN; a differing admin rule is kept with a NOTICE; a
 *     sort-order collision under dekorasyon is a NOTICE; a re-run after an admin-created child of a group raises; inverse keeps an
 *     admin-created leaf with a reference, its group and the root, and a referenced HIDDEN frozen slug; M3 keeps an edited rule with a NOTICE
 *     and its inverse keeps an edited widened rule.
 * Evidence goes to a private 0700 directory (path printed).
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

const M1 = '20261110120000_catalog_cv222_room_types';
const M2 = '20261110120100_catalog_cv222_tree';
const M3 = '20261110120200_catalog_cv222_widening';
const SCRATCH_PREFIX = process.env.CV222_SCRATCH_PREFIX || 'cv222_';
const SCRATCH = new RegExp(`^${SCRATCH_PREFIX}[0-9a-f]{8}$`);
if (!/^[a-z0-9_]{3,40}_$/.test(SCRATCH_PREFIX))
  throw new Error('CV222_SCRATCH_PREFIX must look like cv222_');
const apiRoot = resolve(__dirname, '..');
const repoRoot = resolve(apiRoot, '../..');
const req = createRequire(join(apiRoot, 'package.json'));
const { Client } = req('pg');
const migrationRoot = join(apiRoot, 'prisma/migrations');
const frozen = JSON.parse(
  readFileSync(join(apiRoot, 'prisma/seed/catalog-cv222-tree-v1.json'), 'utf8'),
);
const widening = JSON.parse(
  readFileSync(join(apiRoot, 'prisma/seed/catalog-cv222-widening-v1.json'), 'utf8'),
);
const FROZEN = new Map(frozen.categories.map((c) => [c.slug, c]));
const LEAVES = frozen.categories.filter((c) => c.leaf);
const GROUP_OR_ROOT = frozen.categories.filter((c) => !c.leaf);
const WIDENED = new Map(widening.rows.map((r) => [r.slug, r]));

const input = { ...process.env };
req('dotenv').config({
  path: [join(apiRoot, '.env'), join(repoRoot, '.env')],
  processEnv: input,
  quiet: true,
});
const base = new URL(input.DATABASE_URL || 'x:');
if (
  !['postgres:', 'postgresql:'].includes(base.protocol) ||
  !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) ||
  (base.port || '5432') !== '5432'
)
  throw new Error(
    'A local Postgres DATABASE_URL on port 5432 is required (only its host and credentials are used)',
  );
const urlFor = (name) => {
  const u = new URL(base.href);
  u.pathname = `/${name}`;
  u.search = '';
  return u.href;
};
const scratchName = () => `${SCRATCH_PREFIX}${randomBytes(4).toString('hex')}`;
const assertScratch = (name) => {
  if (!SCRATCH.test(name)) throw new Error(`Refusing a non-scratch database: ${name}`);
  return name;
};

const sql = (name) => readFileSync(join(migrationRoot, name, 'migration.sql'), 'utf8');
const allMigrations = readMigrationDirectories(migrationRoot)
  .map((d) => d.name)
  .sort();
for (const m of [M1, M2, M3])
  if (!allMigrations.includes(m)) throw new Error(`Migration directory missing: ${m}`);
if (!(M1 < M2 && M2 < M3)) throw new Error('M1 < M2 < M3 violated');
const upToM1 = allMigrations.filter((m) => m <= M1);
const beforeM1 = allMigrations.filter((m) => m < M1);
const m2Sql = sql(M2);
const m3Sql = sql(M3);
const inverseOf = (text) =>
  text
    .split('\n')
    .filter((l) => l.startsWith('--| '))
    .map((l) => l.slice(4))
    .join('\n');
const M2_INVERSE = inverseOf(m2Sql);
const M3_INVERSE = inverseOf(m3Sql);

const rows = async (db, text, params) => (await db.query(text, params)).rows;
const must = (ok, message) => {
  if (!ok) throw new Error(message);
};
const STRIP = ['search_vector', 'searchVector'];
/** Per-table `count:md5` of the ordered jsonb rows; `ignore` lists per-table columns that are left out (rules: updated_at). */
async function fingerprint(db, ignore = {}) {
  const tables = (
    await rows(db, "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")
  )
    .map((r) => r.tablename)
    .filter((t) => t !== '_prisma_migrations');
  const out = {};
  for (const t of tables) {
    must(/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(t), 'Unsafe table name');
    const expr = `(to_jsonb(x)${[...STRIP, ...(ignore[t] ?? [])].map((c) => ` - '${c}'`).join('')})`;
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
const IGNORE_RULE_TS = { category_placement_rules: ['updated_at'] };
const changedTables = (a, b) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((t) => a[t] !== b[t]);

/** Row fingerprints by primary key for the tables a catalogue release could touch. */
async function rowFingerprints(db) {
  const tables = (
    await rows(
      db,
      "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations' ORDER BY tablename",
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
    if (pk.length === 0) continue;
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
    `SELECT c.slug, p.slug AS parent, c.depth, c.status::text AS status, c.sort_order, c.room_types::text[] AS rooms, c.name, c.name_en
       FROM categories c LEFT JOIN categories p ON p.id = c.parent_id WHERE c.slug = ANY($1::text[])`,
    [[...FROZEN.keys()]],
  );
  const rules = await rows(
    db,
    `SELECT c.slug, r.default_anchor::text AS "default", r.allowed_anchors::text[] AS allowed, r.default_fixture::text AS fixture, r.carries_items,
            r.accepts_recessed, r.default_recess_depth, r.soft_host_guests, r.soft_host_seat_fraction
       FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug = ANY($1::text[])`,
    [frozen.categories.map((c) => c.slug)],
  );
  return { cats, rules };
}
function checkFrozen({ cats, rules }, depths) {
  const problems = [];
  for (const f of frozen.categories) {
    const c = cats.find((x) => x.slug === f.slug);
    if (!c) {
      problems.push(`missing category ${f.slug}`);
      continue;
    }
    if (c.parent !== f.parentSlug)
      problems.push(`${f.slug} under ${c.parent}, expected ${f.parentSlug}`);
    if (c.status !== 'ACTIVE') problems.push(`${f.slug} not ACTIVE`);
    if (c.depth !== depths.get(f.slug)) problems.push(`${f.slug} depth ${c.depth}`);
    if (c.sort_order !== f.sortOrder) problems.push(`${f.slug} sort ${c.sort_order}`);
    if (c.name !== f.name || c.name_en !== f.nameEn) problems.push(`${f.slug} names differ`);
    if ([...c.rooms].sort().join() !== [...f.roomTypes].sort().join())
      problems.push(`${f.slug} room types ${c.rooms.join()}`);
  }
  for (const f of LEAVES) {
    const r = rules.find((x) => x.slug === f.slug);
    const l = f.leaf;
    if (!r) problems.push(`missing rule ${f.slug}`);
    else if (
      r.default !== l.anchors[0] ||
      r.allowed.join() !== l.anchors.join() ||
      r.fixture !== l.defaultFixture ||
      r.carries_items !== l.carriesItems ||
      r.accepts_recessed ||
      r.default_recess_depth !== null ||
      (r.soft_host_guests ?? []).join() !== (l.softHost?.guests ?? []).join() ||
      (r.soft_host_seat_fraction ?? null) !== (l.softHost?.seatFraction ?? null)
    )
      problems.push(
        `rule ${f.slug} = ${r.default}/${r.allowed.join()}/${r.fixture}/${r.carries_items}`,
      );
  }
  for (const g of GROUP_OR_ROOT)
    if (rules.some((x) => x.slug === g.slug)) problems.push(`rule on ${g.slug}`);
  return problems;
}
function frozenDepths() {
  const parent = new Map(frozen.categories.map((c) => [c.slug, c.parentSlug]));
  const depth = new Map();
  const of = (slug) => {
    if (depth.has(slug)) return depth.get(slug);
    const p = parent.get(slug);
    const d = p === null ? 0 : parent.has(p) ? of(p) + 1 : 1; // an existing root parent has depth 0
    depth.set(slug, d);
    return d;
  };
  for (const slug of parent.keys()) of(slug);
  return depth;
}
const DEPTHS = frozenDepths();

async function wideningState(db) {
  const out = {};
  for (const slug of WIDENED.keys())
    out[slug] = (
      await rows(
        db,
        `SELECT r.default_anchor::text AS d, r.allowed_anchors::text[] AS a FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug = $1`,
        [slug],
      )
    )[0];
  return out;
}

/** Runs SQL inside a transaction that is always rolled back; the last statement is the one under test. */
async function rolledBack(db, statements, probe) {
  const notices = [];
  const onNotice = (n) => notices.push(n.message);
  db.on('notice', onNotice);
  await db.query('BEGIN');
  try {
    for (const s of statements.slice(0, -1)) await db.query(s);
    notices.length = 0;
    let error = null;
    try {
      await db.query('SAVEPOINT under_test');
      await db.query(statements[statements.length - 1]);
    } catch (e) {
      error = e.message;
      await db.query('ROLLBACK TO SAVEPOINT under_test');
    }
    return {
      error,
      notices: notices.filter((n) => n.startsWith('catalog_cv222_')),
      probe: probe ? await probe(db) : undefined,
    };
  } finally {
    await db.query('ROLLBACK');
    db.off('notice', onNotice);
  }
}
const idOf = async (db, slug) =>
  (await rows(db, 'SELECT id FROM categories WHERE slug = $1', [slug]))[0]?.id;
const insertCategory = (slug, parentSlug, extra = {}) =>
  `INSERT INTO categories (id, parent_id, name, name_en, slug, depth, sort_order, room_types, status)
   VALUES (gen_random_uuid()::text, ${parentSlug ? `(SELECT id FROM categories WHERE slug = '${parentSlug}')` : 'NULL'}, '${slug}', NULL, '${slug}',
           ${extra.depth ?? (parentSlug ? `(SELECT depth + 1 FROM categories WHERE slug = '${parentSlug}')` : 0)}, ${extra.sort ?? 99}, '{}'::"RoomType"[], '${extra.status ?? 'ACTIVE'}')`;
const insertRule = (slug, anchors, extra = {}) =>
  `INSERT INTO category_placement_rules (category_id, default_anchor, default_fixture, allowed_anchors, carries_items, updated_at)
   VALUES ((SELECT id FROM categories WHERE slug = '${slug}'), '${anchors[0]}', 'NONE', ARRAY[${anchors.map((a) => `'${a}'`).join(',')}]::"AnchorType"[], ${extra.carries ?? false}, CURRENT_TIMESTAMP)`;
const referenceField = (slug) =>
  `INSERT INTO category_fields (id, category_id, key, label, type) VALUES ('cv222-guard-field-${slug}', (SELECT id FROM categories WHERE slug = '${slug}'), 'cv222_guard', 'guard', 'TEXT')`;
const existsProbe =
  (...slugs) =>
  async (d) =>
    Object.fromEntries(await Promise.all(slugs.map(async (s) => [s, Boolean(await idOf(d, s))])));

/* -------------------------------------------------------------------------------------------------------- main */

(async () => {
  const dir = join(tmpdir(), `cv222-taxonomy-${randomUUID()}`);
  mkdirSync(dir, { mode: 0o700 });
  const evidence = { dir, m1: M1, m2: M2, m3: M3, scratch: [], dropped: [] };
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
  const count = async (db, table) =>
    Number((await rows(db, `SELECT count(*)::int AS n FROM ${table}`))[0].n);
  try {
    await admin.connect();
    const su = (await rows(admin, 'SELECT rolsuper FROM pg_roles WHERE rolname = current_user'))[0];
    must(su?.rolsuper, 'Superuser required (scratch databases)');

    /* ---- A2 first: SQL-built to M1 gives the base counts ---------------------------------------------------------- */
    const a2 = await createScratch();
    for (const m of upToM1) await a2.db.query(sql(m));
    const baseCats = await count(a2.db, 'categories');
    const baseRules = await count(a2.db, 'category_placement_rules');
    const baseRoots = Number(
      (await rows(a2.db, 'SELECT count(*)::int AS n FROM categories WHERE parent_id IS NULL'))[0].n,
    );
    const dekChildren0 = Number(
      (
        await rows(
          a2.db,
          "SELECT count(*)::int AS n FROM categories WHERE parent_id = (SELECT id FROM categories WHERE slug = 'dekorasyon')",
        )
      )[0].n,
    );
    const widenedBefore = await wideningState(a2.db);
    for (const [slug, w] of WIDENED) {
      must(
        JSON.stringify(widenedBefore[slug]) ===
          JSON.stringify({ d: w.pre.default, a: w.pre.allowed }),
        `A2: ${slug} pre state ${JSON.stringify(widenedBefore[slug])}`,
      );
    }
    const fp0 = await fingerprint(a2.db, IGNORE_RULE_TS);
    const rf0 = await rowFingerprints(a2.db);
    const notices = [];
    a2.db.on('notice', (n) => notices.push(n.message));
    await a2.db.query(m2Sql);
    await a2.db.query(m3Sql);
    a2.db.removeAllListeners('notice');
    const fp1 = await fingerprint(a2.db, IGNORE_RULE_TS);
    const rf1 = await rowFingerprints(a2.db);
    const forwardState = await frozenState(a2.db);
    const widenedAfter = await wideningState(a2.db);
    notices.push('--- second run');
    a2.db.on('notice', (n) => notices.push(n.message));
    await a2.db.query(m2Sql);
    await a2.db.query(m3Sql);
    a2.db.removeAllListeners('notice');
    const fp2 = await fingerprint(a2.db, IGNORE_RULE_TS);
    const afterCats = await count(a2.db, 'categories');
    const afterRules = await count(a2.db, 'category_placement_rules');
    const afterRoots = Number(
      (await rows(a2.db, 'SELECT count(*)::int AS n FROM categories WHERE parent_id IS NULL'))[0].n,
    );
    const dekChildren1 = Number(
      (
        await rows(
          a2.db,
          "SELECT count(*)::int AS n FROM categories WHERE parent_id = (SELECT id FROM categories WHERE slug = 'dekorasyon')",
        )
      )[0].n,
    );
    evidence.a2 = {
      database: a2.name,
      migrationsApplied: upToM1.length,
      base: { categories: baseCats, rules: baseRules, roots: baseRoots },
      after: { categories: afterCats, rules: afterRules, roots: afterRoots },
      forwardChangedTables: changedTables(fp0, fp1),
      forwardProblems: checkFrozen(forwardState, DEPTHS),
      widened: widenedAfter,
      secondRunChangedTables: changedTables(fp1, fp2),
      notices,
    };
    must(
      afterCats === baseCats + 28 && afterRules === baseRules + 20 && afterRoots === baseRoots + 2,
      `A2: counts ${baseCats}/${baseRules}/${baseRoots} -> ${afterCats}/${afterRules}/${afterRoots}`,
    );
    must(
      dekChildren1 === dekChildren0 + 4,
      `A2: dekorasyon children ${dekChildren0} -> ${dekChildren1}`,
    );
    must(
      JSON.stringify(evidence.a2.forwardChangedTables) ===
        JSON.stringify(['categories', 'category_placement_rules']),
      `A2: M2+M3 changed ${evidence.a2.forwardChangedTables.join(', ')}`,
    );
    must(evidence.a2.forwardProblems.length === 0, `A2: ${evidence.a2.forwardProblems.join('; ')}`);
    for (const [slug, w] of WIDENED)
      must(
        widenedAfter[slug].d === w.pre.default &&
          JSON.stringify(widenedAfter[slug].a) === JSON.stringify([...w.pre.allowed, w.append]),
        `A2: ${slug} widened to ${JSON.stringify(widenedAfter[slug])}`,
      );
    must(evidence.a2.secondRunChangedTables.length === 0, 'A2: M2/M3 are not idempotent');
    must(
      !notices
        .slice(notices.indexOf('--- second run'))
        .some((n) => n.includes('kept') || n.includes('left as it is')),
      'A2: a re-run raised a keep NOTICE',
    );
    must(
      !notices
        .slice(0, notices.indexOf('--- second run'))
        .some((n) => n.includes('kept') || n.includes('skipped') || n.includes('left as it is')),
      'A2: a fresh run raised a keep/skip NOTICE',
    );
    must(
      notices.some((n) => n.includes('inserted 28 of 28 categories and 20 of 20 rules')),
      'A2: M2 NOTICE counts',
    );

    /* ---- B: row-level diff before/after ---------------------------------------------------------------------------- */
    const diff = rowDiff(rf0, rf1);
    const slugOf = async (table, keys) =>
      keys.length
        ? (
            await rows(
              a2.db,
              table === 'categories'
                ? 'SELECT slug FROM categories WHERE jsonb_build_array(id)::text = ANY($1::text[])'
                : 'SELECT c.slug FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE jsonb_build_array(r.category_id)::text = ANY($1::text[])',
              [keys],
            )
          )
            .map((r) => r.slug)
            .sort()
        : [];
    const bProblems = [];
    for (const [t, d] of Object.entries(diff)) {
      if (d.removed.length) bProblems.push(`${t}: ${d.removed.length} removed`);
      if (t === 'categories') {
        if (d.changed.length) bProblems.push(`categories: ${d.changed.length} changed`);
        const added = await slugOf(t, d.added);
        if (JSON.stringify(added) !== JSON.stringify([...FROZEN.keys()].sort()))
          bProblems.push('categories: added set differs from the frozen slugs');
      } else if (t === 'category_placement_rules') {
        const added = await slugOf(t, d.added);
        if (JSON.stringify(added) !== JSON.stringify(LEAVES.map((c) => c.slug).sort()))
          bProblems.push('rules: added set differs from the 20 frozen leaves');
        const changed = await slugOf(t, d.changed);
        if (JSON.stringify(changed) !== JSON.stringify([...WIDENED.keys()].sort()))
          bProblems.push(`rules: changed ${changed.join()}`);
      } else bProblems.push(`${t}: ${d.added.length} added, ${d.changed.length} changed`);
    }
    evidence.b = { problems: bProblems, tables: Object.keys(diff) };
    must(bProblems.length === 0, `B: ${bProblems.join('; ')}`);

    /* ---- inverse: M3 first, then M2, restores the pre state --------------------------------------------------------- */
    await a2.db.query(`BEGIN; ${M3_INVERSE} COMMIT;`);
    const widenedInv = await wideningState(a2.db);
    await a2.db.query(`BEGIN; ${M2_INVERSE} COMMIT;`);
    const fp3 = await fingerprint(a2.db, IGNORE_RULE_TS);
    evidence.a2.inverseDiff = changedTables(fp0, fp3);
    evidence.a2.widenedAfterInverse = widenedInv;
    must(
      evidence.a2.inverseDiff.length === 0,
      `A2: inverse left ${evidence.a2.inverseDiff.join(', ')}`,
    );
    must(
      JSON.stringify(widenedInv) === JSON.stringify(widenedBefore),
      'A2: M3 inverse did not restore the rules',
    );

    /* ---- A1: chain-built head -------------------------------------------------------------------------------------- */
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
    const fpHead = await fingerprint(a1.db, IGNORE_RULE_TS);
    await a1.db.query(m2Sql);
    await a1.db.query(m3Sql);
    const fpRerun = await fingerprint(a1.db, IGNORE_RULE_TS);
    evidence.a1 = {
      database: a1.name,
      frozenProblems: checkFrozen(headState, DEPTHS),
      totals: {
        categories: await count(a1.db, 'categories'),
        rules: await count(a1.db, 'category_placement_rules'),
      },
      widened: await wideningState(a1.db),
      historyProblems: migrationHistoryProblems(
        await rows(a1.db, HISTORY_SQL),
        readMigrationDirectories(migrationRoot),
      ),
      rerunChangedTables: changedTables(fpHead, fpRerun),
      maxDepth: Number((await rows(a1.db, 'SELECT max(depth)::int AS n FROM categories'))[0].n),
      emptyGroups: (
        await rows(
          a1.db,
          `SELECT c.slug FROM categories c WHERE c.slug = ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = c.id)`,
          [GROUP_OR_ROOT.map((g) => g.slug)],
        )
      ).map((r) => r.slug),
    };
    must(
      evidence.a1.frozenProblems.length === 0,
      `A1 frozen state: ${evidence.a1.frozenProblems.join('; ')}`,
    );
    must(
      evidence.a1.totals.categories === afterCats && evidence.a1.totals.rules === afterRules,
      'A1: chain-built totals differ from the SQL-built head',
    );
    must(
      JSON.stringify(evidence.a1.widened) === JSON.stringify(widenedAfter),
      'A1: widened rules differ',
    );
    must(
      evidence.a1.historyProblems.length === 0,
      `A1 history: ${evidence.a1.historyProblems.join('; ')}`,
    );
    must(
      evidence.a1.rerunChangedTables.length === 0,
      `A1: re-run changed ${evidence.a1.rerunChangedTables.join(', ')}`,
    );
    must(evidence.a1.maxDepth <= 2, `A1: max depth ${evidence.a1.maxDepth}`);
    must(
      evidence.a1.emptyGroups.length === 0,
      `A1: empty groups ${evidence.a1.emptyGroups.join()}`,
    );

    /* ---- C: guards ------------------------------------------------------------------------------------------------- */
    const db = a2.db; // back at the pre-M2 state
    const g = {};
    g.misplacedSlugRaises = await rolledBack(db, [insertCategory('kepenk', 'ofis'), m2Sql]);
    g.foreignChildOfNewRootRaises = await rolledBack(db, [
      insertCategory('ticari-mekan', null),
      insertCategory('yabanci-grup', 'ticari-mekan'),
      m2Sql,
    ]);
    g.childUnderFrozenLeafRaises = await rolledBack(db, [
      insertCategory('kepenk', 'yapi-elemanlari'),
      insertCategory('kepenk-alt', 'kepenk'),
      m2Sql,
    ]);
    g.parentNotRootRaises = await rolledBack(db, [
      "UPDATE categories SET parent_id = (SELECT id FROM categories WHERE slug = 'ofis'), depth = 1 WHERE slug = 'depolama'",
      m2Sql,
    ]);
    g.parentWrongDepthRaises = await rolledBack(db, [
      "UPDATE categories SET depth = 1 WHERE slug = 'dekorasyon'",
      m2Sql,
    ]);
    g.postconditionWrongDepthRaises = await rolledBack(db, [
      insertCategory('kepenk', 'yapi-elemanlari', { depth: 5 }),
      m2Sql,
    ]);
    g.postconditionRuleOnRootRaises = await rolledBack(db, [
      insertCategory('ticari-mekan', null),
      insertRule('ticari-mekan', ['FLOOR']),
      m2Sql,
    ]);
    g.hiddenFrozenSlugPasses = await rolledBack(
      db,
      [insertCategory('kepenk', 'yapi-elemanlari', { status: 'HIDDEN' }), m2Sql],
      async (d) => ({
        status: (await rows(d, "SELECT status::text AS s FROM categories WHERE slug = 'kepenk'"))[0]
          .s,
        rule: (
          await rows(
            d,
            "SELECT count(*)::int AS n FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug = 'kepenk'",
          )
        )[0].n,
        categories: await count(d, 'categories'),
      }),
    );
    g.differingRuleKept = await rolledBack(
      db,
      [
        insertCategory('kepenk', 'yapi-elemanlari'),
        insertRule('kepenk', ['WALL', 'FLOOR'], { carries: true }),
        m2Sql,
      ],
      async (d) =>
        (
          await rows(
            d,
            "SELECT r.allowed_anchors::text[] AS a, r.carries_items AS c FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug = 'kepenk'",
          )
        )[0],
    );
    g.beddingSortCollisionNotice = await rolledBack(
      db,
      [insertCategory('admin-yastik-benzeri', 'dekorasyon', { sort: 10 }), m2Sql],
      existsProbe('yastik'),
    );
    g.rerunAfterAdminChildRaises = await rolledBack(db, [
      m2Sql,
      insertCategory('admin-grup-cocugu', 'kafe-restoran'),
      m2Sql,
    ]);
    g.inverseKeepsReferenced = await rolledBack(
      db,
      [
        m2Sql,
        insertCategory('admin-leaf', 'kafe-restoran'),
        referenceField('admin-leaf'),
        insertCategory('kepenk-x', 'yapi-elemanlari'),
        M2_INVERSE,
      ],
      existsProbe(
        'admin-leaf',
        'kafe-restoran',
        'ticari-mekan',
        'banket',
        'karsilama-banko',
        'muzik',
        'piyano',
        'yastik',
        'kepenk',
        'depo-lojistik',
      ),
    );
    g.inverseKeepsReferencedHiddenFrozen = await rolledBack(
      db,
      [
        insertCategory('kepenk', 'yapi-elemanlari', { status: 'HIDDEN' }),
        m2Sql,
        referenceField('kepenk'),
        M2_INVERSE,
      ],
      async (d) => ({
        ...(await existsProbe('kepenk', 'priz-anahtar', 'ticari-mekan')(d)),
        keptRule: (
          await rows(
            d,
            "SELECT count(*)::int AS n FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug = 'kepenk'",
          )
        )[0].n,
      }),
    );
    // M2 and M3 are forward-only and ordered: M3 without a category leaves a NOTICE only.
    g.m3EditedRuleKept = await rolledBack(
      db,
      [
        "UPDATE category_placement_rules SET allowed_anchors = ARRAY['SURFACE','WALL']::\"AnchorType\"[] WHERE category_id = (SELECT id FROM categories WHERE slug = 'bilgisayar-yazici')",
        m3Sql,
      ],
      async (d) => (await wideningState(d))['bilgisayar-yazici'],
    );
    g.m3InverseKeepsEdited = await rolledBack(
      db,
      [
        m3Sql,
        "UPDATE category_placement_rules SET allowed_anchors = ARRAY['SURFACE','WALL','FLOOR']::\"AnchorType\"[] WHERE category_id = (SELECT id FROM categories WHERE slug = 'lavabo')",
        M3_INVERSE,
      ],
      wideningState,
    );
    // RoomType values missing: a pre-M1 scratch (M1 not applied).
    const pre = await createScratch();
    for (const m of beforeM1) await pre.db.query(sql(m));
    g.roomTypeMissingRaises = await rolledBack(pre.db, [m2Sql]);
    evidence.c = g;

    const raised = (x, text) => Boolean(x.error && x.error.includes(text));
    must(
      raised(g.misplacedSlugRaises, 'under another parent'),
      'C: a slug under another parent did not raise',
    );
    must(
      raised(g.foreignChildOfNewRootRaises, 'children outside the frozen set'),
      'C: a foreign child of a new root did not raise',
    );
    must(
      raised(g.childUnderFrozenLeafRaises, 'children outside the frozen set'),
      'C: a child under a frozen leaf did not raise',
    );
    must(
      raised(g.parentNotRootRaises, 'not a root, or not at depth 0'),
      'C: a parent that is not a root did not raise',
    );
    must(
      raised(g.parentWrongDepthRaises, 'not a root, or not at depth 0'),
      'C: a parent at the wrong depth did not raise',
    );
    must(
      raised(g.postconditionWrongDepthRaises, 'postcondition failed'),
      'C: the depth postcondition did not raise',
    );
    must(
      raised(g.postconditionRuleOnRootRaises, 'a root or group has a placement rule'),
      'C: the rule-on-root postcondition did not raise',
    );
    must(
      raised(g.roomTypeMissingRaises, 'RoomType lacks'),
      'C: missing RoomType values did not raise',
    );
    must(
      !g.hiddenFrozenSlugPasses.error &&
        g.hiddenFrozenSlugPasses.probe.status === 'HIDDEN' &&
        g.hiddenFrozenSlugPasses.probe.rule === 1 &&
        g.hiddenFrozenSlugPasses.probe.categories === baseCats + 28,
      'C: a pre-existing HIDDEN frozen slug did not pass and stay HIDDEN',
    );
    must(
      !g.differingRuleKept.error &&
        g.differingRuleKept.probe.a.join() === 'WALL,FLOOR' &&
        g.differingRuleKept.probe.c === true &&
        g.differingRuleKept.notices.some((n) =>
          n.includes('kept the differing existing rule of kepenk'),
        ),
      'C: a differing admin rule was not kept with a NOTICE',
    );
    must(
      !g.beddingSortCollisionNotice.error &&
        g.beddingSortCollisionNotice.notices.some(
          (n) => n.includes('ordering only') && n.includes('yastik'),
        ),
      'C: a bedding sort collision was not a NOTICE',
    );
    must(
      raised(g.rerunAfterAdminChildRaises, 'children outside the frozen set'),
      'C: a re-run after an admin-created group child did not raise',
    );
    const k = g.inverseKeepsReferenced;
    must(
      !k.error &&
        k.probe['admin-leaf'] &&
        k.probe['kafe-restoran'] &&
        k.probe['ticari-mekan'] &&
        !k.probe.banket &&
        !k.probe['karsilama-banko'] &&
        !k.probe.muzik &&
        !k.probe.piyano &&
        !k.probe.yastik &&
        !k.probe.kepenk &&
        !k.probe['depo-lojistik'],
      `C: the inverse kept or removed the wrong rows: ${JSON.stringify(k)}`,
    );
    const h = g.inverseKeepsReferencedHiddenFrozen;
    must(
      !h.error &&
        h.probe.kepenk &&
        !h.probe['priz-anahtar'] &&
        !h.probe['ticari-mekan'] &&
        h.probe.keptRule === 1,
      `C: the inverse and a referenced HIDDEN frozen slug: ${JSON.stringify(h)}`,
    );
    must(
      !g.m3EditedRuleKept.error &&
        g.m3EditedRuleKept.probe.a.join() === 'SURFACE,WALL' &&
        g.m3EditedRuleKept.notices.some((n) => n.includes('left as it is')),
      'C: M3 changed an edited rule or gave no NOTICE',
    );
    must(
      !g.m3InverseKeepsEdited.error &&
        g.m3InverseKeepsEdited.probe.lavabo.a.join() === 'SURFACE,WALL,FLOOR' &&
        g.m3InverseKeepsEdited.probe['bilgisayar-yazici'].a.join() === 'SURFACE',
      'C: the M3 inverse removed an anchor from an edited rule or missed an exact one',
    );
    evidence.verdict = 'CV222 W0b RUNNER: OK';
  } catch (error) {
    failure = error;
    evidence.verdict = 'CV222 W0b RUNNER: FAIL';
    evidence.error = String(error?.stack || error);
  } finally {
    for (const c of open) await c.end().catch(() => undefined);
    for (const name of [...evidence.scratch].reverse()) {
      try {
        await admin.query(`DROP DATABASE IF EXISTS "${assertScratch(name)}" WITH (FORCE)`);
        evidence.dropped.push(name);
      } catch (e) {
        evidence.dropError = String(e);
      }
    }
    const left = (
      await admin
        .query('SELECT datname FROM pg_database WHERE datname ~ $1', [
          `^${SCRATCH_PREFIX}[0-9a-f]{8}$`,
        ])
        .catch(() => ({ rows: [] }))
    ).rows.filter((r) => evidence.scratch.includes(r.datname));
    evidence.leftBehind = left.map((r) => r.datname);
    await admin.end().catch(() => undefined);
    writeFileSync(join(dir, 'evidence.json'), JSON.stringify(evidence, null, 2), { mode: 0o600 });
    console.log(
      JSON.stringify(
        { ...evidence, c: undefined, a2: evidence.a2 && { ...evidence.a2, notices: undefined } },
        null,
        2,
      ),
    );
    console.log(evidence.verdict);
    console.log(`evidence: ${join(dir, 'evidence.json')}`);
  }
  if (failure || evidence.leftBehind.length) {
    console.error(failure ? failure.message : `left behind: ${evidence.leftBehind.join()}`);
    process.exit(1);
  }
})();
