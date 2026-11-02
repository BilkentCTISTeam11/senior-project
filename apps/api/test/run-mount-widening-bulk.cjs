#!/usr/bin/env node
'use strict';
/**
 * Reviewed runner for CV2-05f3a (migration 20261031090000_catalog_mount_widening_bulk), pattern of run-mount-narrowing.cjs.
 *
 *   node apps/api/test/run-mount-widening-bulk.cjs                       local rehearsal on scratch databases (below)
 *   node apps/api/test/run-mount-widening-bulk.cjs compare BEFORE AFTER SECOND SECOND_NOTICES
 *                                                                       compare the fingerprint files of a live-copy rehearsal (no database)
 *   node apps/api/test/run-mount-widening-bulk.cjs anchors-check MANIFEST.jsonl [SELECTION_R4_BULK.json]
 *                                                                       spec 7.0: anchors outside the expected post-05f3a live rules (no database)
 *
 * Local mode targets ONLY databases created (and dropped) by this process, named keyif_cv2_05f3a_scratch_<hex>. DATABASE_URL supplies host,
 * port and credentials and must name the catalogue e2e database on local port 5432 (it is read for the migration-history report and nothing else:
 * no write, no migrate, no seed; the e2e database of the catalogue branch carries migrations that main does not, so it is NOT deployed here).
 * It never touches keyif, keyif_catalog, keyif_mobile*, keyif_editor or any other database, starts no server and uses no Redis or storage.
 *
 *  1. scratch A = empty -> main's 45 migrations with the real `prisma migrate deploy` (the new directory is left out through a temporary
 *     migrations folder), fixtures (the 10 live seed products of spec 3.10, two bulk-like products, four control products), fingerprints F0-F8
 *     BEFORE; guard cases, each in a rolled-back transaction (admin-edited rule with CEILING, default changed, rule already holding the
 *     anchor, rule row missing, category non-leaf, category missing, carries/recess flags); then the real `migrate deploy` of the full folder,
 *     fingerprints AFTER; the body a second time inside BEGIN ... ROLLBACK (F9) with its NOTICE; compare -> G-M GO; then the documented inverse
 *     (restores the four rules exactly, nothing else changes; guarded: an edited rule is not touched), re-apply, idempotence.
 *  2. scratch B = empty -> head in one `migrate deploy`: the four rules are exactly the widened sets (fresh == upgraded).
 *
 * The same fingerprint file (mount-widening-bulk-fingerprints.sql) is what the operator runs with psql on the restored live copy
 * (runbook CV2-05h 1.3-1.5) before and after `migrate deploy` against that scratch URL only; `compare` then prints the verdict.
 * Evidence goes to a private 0700 directory.
 */
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  copyFileSync,
  writeFileSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const { createRequire } = require('node:module');
const { resolve, join } = require('node:path');
const {
  MIGRATION,
  ADDED,
  WIDENED,
  parseFingerprints,
  compareFingerprints,
  inverseSqlFrom,
} = require('./mount-widening-bulk-compare.cjs');
const {
  migrationHistoryProblems,
  readMigrationDirectories,
  HISTORY_SQL,
} = require('./migration-history.cjs');

const apiRoot = resolve(__dirname, '..');
const repoRoot = resolve(apiRoot, '../..');
const migrationRoot = join(apiRoot, 'prisma/migrations');
const migrationSql = readFileSync(join(migrationRoot, MIGRATION, 'migration.sql'), 'utf8');
const fingerprintSql = readFileSync(
  join(__dirname, 'mount-widening-bulk-fingerprints.sql'),
  'utf8',
);
const INVERSE_SQL = inverseSqlFrom(migrationSql);
const digest = (text) => createHash('sha256').update(text).digest('hex');

// ---- compare mode: no database -------------------------------------------------------------------------------------------------------
if (process.argv[2] === 'compare') {
  const [, , , beforePath, afterPath, secondPath, noticesPath] = process.argv;
  if (!beforePath || !afterPath) {
    console.error(
      'usage: run-mount-widening-bulk.cjs compare BEFORE.txt AFTER.txt SECOND.txt SECOND_NOTICES.txt',
    );
    process.exit(2);
  }
  const result = compareFingerprints(
    parseFingerprints(readFileSync(beforePath, 'utf8')),
    parseFingerprints(readFileSync(afterPath, 'utf8')),
    {
      second: secondPath ? parseFingerprints(readFileSync(secondPath, 'utf8')) : null,
      secondNotices: noticesPath ? readFileSync(noticesPath, 'utf8') : null,
      migrationChecksum: digest(migrationSql),
    },
  );
  for (const row of result.rows)
    console.log(
      `${row.ok ? 'ok  ' : 'FAIL'} ${row.fp}: expected ${row.expected}; got ${row.actual}`,
    );
  console.log(`products that became mountable: ${result.mountableGained}`);
  console.log(result.verdict);
  process.exit(result.ok ? 0 : 1);
}

// ---- anchors-check mode (spec 7.0): no database ---------------------------------------------------------------------------------------
// Input: the additions manifest (JSONL, one record per line with `categorySlug`, `mount`, `modelId`, `status`) and, once frozen, the r4 bulk selection
// (`selection-r4-bulk.json`, records `{source, modelId}`): then ONLY the selected ABO models are checked (the anchors); without it every `accepted`
// record is checked, which is a superset of the anchors (a proxy before the r4 freeze).
if (process.argv[2] === 'anchors-check') {
  const [, , , manifestPath, selectionPath] = process.argv;
  if (!manifestPath) {
    console.error(
      'usage: run-mount-widening-bulk.cjs anchors-check MANIFEST.jsonl [SELECTION_R4_BULK.json]',
    );
    process.exit(2);
  }
  const manifestApi = createRequire(join(apiRoot, 'package.json'))('@keyif/catalog-manifest');
  const bulkBytes = readFileSync(
    join(repoRoot, 'packages/catalog-manifest/data/category-roles-bulk-r1.json'),
  );
  if (digest(bulkBytes) !== manifestApi.BULK_ROLES_SHA256)
    throw new Error('bulk_roles_sha_mismatch');
  const rules = manifestApi.expectedLiveRules(
    manifestApi.CategoryRolesSchema.parse(JSON.parse(bulkBytes.toString('utf8'))),
  );
  const selected = selectionPath
    ? new Set(
        JSON.parse(readFileSync(selectionPath, 'utf8'))
          .records.filter((r) => r.source === 'abo')
          .map((r) => r.modelId),
      )
    : null;
  const anchors = [];
  for (const line of readFileSync(manifestPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const record = JSON.parse(line);
    if (selected ? !selected.has(record.modelId) : record.status !== 'accepted') continue;
    anchors.push({
      category: record.categorySlug,
      mount: record.mount,
      id: record.sourceId ?? record.modelId,
    });
  }
  const report = manifestApi.anchorsOutside(anchors, rules);
  console.log(
    JSON.stringify(
      {
        input: digest(readFileSync(manifestPath)),
        selection: selectionPath ? digest(readFileSync(selectionPath)) : null,
        scope: selected ? 'selected r4 anchors' : 'all accepted records (superset of the anchors)',
        checked: report.checked,
        outside: report.outside.length,
        outsideByCategoryAnchor: report.outsideByCategoryAnchor,
        widenedMountsUsed: Object.fromEntries(
          Object.entries(report.checkedByCategoryAnchor).filter(([k]) =>
            [
              'klima|FLOOR',
              'dolap|WALL',
              'vantilator|SURFACE',
              'vazo-obje|FLOOR',
              'vazo-obje|WALL',
            ].includes(k),
          ),
        ),
        firstOutside: report.outside.slice(0, 20),
      },
      null,
      2,
    ),
  );
  process.exit(report.outside.length === 0 ? 0 : 1);
}

const req = createRequire(join(apiRoot, 'package.json'));
const { Client } = req('pg');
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
  base.pathname !== '/keyif_catalog_e2e' ||
  base.hash ||
  [...base.searchParams].some(([k, v]) => k !== 'schema' || v !== 'public')
)
  throw new Error('The catalogue e2e database on local port 5432 is required (DATABASE_URL)');
const urlFor = (name) => {
  const u = new URL(base.href);
  u.pathname = `/${name}`;
  u.search = '';
  u.port = '5432';
  return u.href;
};
const PREFIX = 'keyif_cv2_05f3a_scratch_';
const suffix = randomBytes(6).toString('hex');
const scratchA = `${PREFIX}${suffix}_a`;
const scratchB = `${PREFIX}${suffix}_b`;
const SCRATCH_RE = /^keyif_cv2_05f3a_scratch_[0-9a-f]{12}_[ab]$/;

/** Same session formats as the PGOPTIONS of the live-copy capture commands (fingerprint rows render timestamps and floats by session). */
const pinFormats = (db) =>
  db.query("SET TimeZone = 'UTC'; SET DateStyle = 'ISO,MDY'; SET extra_float_digits = 1");
const must = (condition, message) => {
  if (!condition) throw new Error(message);
};
const rows = async (db, text, params) => (await db.query(text, params)).rows;

/** Runs the fingerprint file on one connection (simple protocol, statement after statement) and returns its lines. */
async function fingerprints(db) {
  const results = await db.query(fingerprintSql);
  const lines = [];
  for (const result of Array.isArray(results) ? results : [results])
    for (const row of result.rows ?? []) {
      const value = Object.values(row)[0];
      if (typeof value === 'string' && /^(F\d|FX|CTX)/.test(value)) lines.push(value);
    }
  return `${lines.join('\n')}\n`;
}

/** `prisma migrate deploy` against ONE scratch URL, optionally from a migrations folder that leaves the new migration out. */
function migrateDeploy(name, { withoutNew }) {
  must(SCRATCH_RE.test(name), 'migrate refused: not a scratch database name');
  const env = {
    PATH: input.PATH,
    HOME: input.HOME,
    TMPDIR: input.TMPDIR,
    DATABASE_URL: urlFor(name),
    PRISMA_HIDE_UPDATE_MESSAGE: '1',
    CHECKPOINT_DISABLE: '1',
  };
  let args = ['--filter', '@keyif/api', 'exec', 'prisma', 'migrate', 'deploy'];
  if (withoutNew) {
    const dir = mkdtempSync(join(tmpdir(), 'cv2-05f3a-migrations-'));
    mkdirSync(join(dir, 'migrations'));
    for (const entry of readdirSync(migrationRoot, { withFileTypes: true })) {
      if (entry.name === MIGRATION) continue;
      if (entry.isDirectory()) {
        mkdirSync(join(dir, 'migrations', entry.name));
        copyFileSync(
          join(migrationRoot, entry.name, 'migration.sql'),
          join(dir, 'migrations', entry.name, 'migration.sql'),
        );
      } else copyFileSync(join(migrationRoot, entry.name), join(dir, 'migrations', entry.name));
    }
    const config = join(dir, 'prisma.config.mjs');
    writeFileSync(
      config,
      `export default { schema: ${JSON.stringify(join(apiRoot, 'prisma/schema.prisma'))}, migrations: { path: ${JSON.stringify(join(dir, 'migrations'))} }, datasource: { url: process.env.DATABASE_URL } };\n`,
    );
    args = [...args, '--config', config];
  }
  const result = spawnSync('pnpm', args, { cwd: repoRoot, env, encoding: 'utf8' });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

const FIXTURE_VENDOR = 'cv2-05f3a-vendor';
const SEED = {
  klima: [
    ['a54f04f5-8a20-51cd-977c-f2d0bb819093', 'WALL'],
    ['0340618b-5d8d-5499-83f1-71cd48b730a8', 'WALL'],
  ],
  dolap: [
    ['1b7bcbda-707e-56bb-a8a3-18c9e88a3684', 'FLOOR'],
    ['d4a4f47d-1d00-5214-ac4b-b827cdf04a29', 'FLOOR'],
    ['09be0eb3-45cb-5ca2-a93a-2bdb4d6dd3f2', 'FLOOR'],
  ],
  vantilator: [
    ['20352d4a-334c-5374-950a-d45949f0bc46', 'FLOOR'],
    ['09da03b8-f0c2-55fb-a674-03079f06e9ca', 'FLOOR'],
  ],
  'vazo-obje': [
    ['e8101af2-76ab-54d2-a3f4-26b063d2776a', 'SURFACE'],
    ['a65db66c-5f38-53af-8b6f-f2e03acd1611', 'SURFACE'],
    ['395a0700-a379-5ed8-aa2a-0d3c1f2f62fc', 'SURFACE'],
  ],
};
/** Two bulk-like products (own anchor already outside the live rule) and control products of categories the migration must not change. */
const EXTRA = [
  ['cv2-05f3a-bulk-klima-floor', 'klima', 'FLOOR'],
  ['cv2-05f3a-bulk-vazo-wall', 'vazo-obje', 'WALL'],
  ['cv2-05f3a-control-sandalye', 'sandalye', 'FLOOR'],
  ['cv2-05f3a-control-tablo', 'tablo', 'WALL'],
  ['cv2-05f3a-control-yatak-basligi', 'yatak-basligi', 'FLOOR'],
  ['cv2-05f3a-control-televizyon', 'televizyon', 'WALL'],
];

async function insertFixtures(db) {
  await db.query(
    "INSERT INTO plan_definitions (id, audience, code, name) VALUES ('cv2-05f3a-plan', 'VENDOR', 'cv2-05f3a', 'cv2-05f3a')",
  );
  await db.query(
    "INSERT INTO users (id, email, password_hash, name, role, updated_at) VALUES ('cv2-05f3a-user', 'cv2-05f3a@example.invalid', 'x', 'cv2-05f3a', 'VENDOR_USER', now())",
  );
  await db.query(`INSERT INTO vendor_profiles (id, user_id, company_name, slug, tax_id, status, plan_id, updated_at)
    VALUES ('${FIXTURE_VENDOR}', 'cv2-05f3a-user', 'cv2-05f3a', 'cv2-05f3a', '0000000000', 'APPROVED', 'cv2-05f3a-plan', now())`);
  const all = [
    ...Object.entries(SEED).flatMap(([slug, items]) =>
      items.map(([id, anchor]) => [id, slug, anchor]),
    ),
    ...EXTRA,
  ];
  for (const [id, slug, anchor] of all) {
    const category = (await rows(db, 'SELECT id FROM categories WHERE slug = $1', [slug]))[0];
    must(category, `fixture category missing: ${slug}`);
    await db.query(
      `INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, anchor_type, status, updated_at)
       VALUES ($1, $2, $3, $1, $1, 100, 1, 1, 1, $4::"AnchorType", 'ACTIVE', now())`,
      [id, FIXTURE_VENDOR, category.id, anchor],
    );
  }
  return all.length;
}

const ruleOf = async (db, slug) =>
  (
    await rows(
      db,
      `SELECT r.allowed_anchors::text AS allowed, r.default_anchor::text AS "default", r.default_fixture::text AS fixture, r.carries_items, r.accepts_recessed, r.default_recess_depth, r.updated_at::text AS updated_at
       FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug = $1`,
      [slug],
    )
  )[0];

/** Runs statements in a transaction that is always rolled back; returns what `probe` saw plus the NOTICEs raised. */
async function rolledBack(db, statements, probe) {
  const notices = [];
  const onNotice = (n) => notices.push(n.message);
  db.on('notice', onNotice);
  await db.query('BEGIN');
  try {
    for (const statement of statements) await db.query(statement);
    return { ...(await probe(db)), notices };
  } finally {
    await db.query('ROLLBACK');
    db.off('notice', onNotice);
  }
}

(async () => {
  const dir = join(tmpdir(), `cv2-05f3a-mount-widening-bulk-${randomUUID()}`);
  mkdirSync(dir, { mode: 0o700 });
  const evidence = {
    dir,
    scratchA,
    scratchB,
    migrationSha256: digest(migrationSql),
    inverseSql: INVERSE_SQL,
    scratchDropped: [],
  };
  let admin;
  let a;
  let b;
  let failure;
  const created = [];
  const save = (name, text) => writeFileSync(join(dir, name), text, { mode: 0o600 });
  try {
    admin = new Client({ connectionString: base.href, connectionTimeoutMillis: 5000 });
    await admin.connect();
    const id = (
      await rows(
        admin,
        'SELECT current_database() AS db, current_schema() AS schema, inet_server_port() AS port, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS su',
      )
    )[0];
    must(
      id.db === 'keyif_catalog_e2e' && id.schema === 'public' && id.port === 5432,
      'Unexpected connected target',
    );
    must(id.su, 'Superuser required to create scratch databases');
    // informational: the e2e history (read only). It diverges from main's chain on purpose, so it is reported, never migrated.
    const e2eHistory = await rows(admin, HISTORY_SQL);
    evidence.e2eHistory = {
      rows: e2eHistory.length,
      newMigrationApplied: e2eHistory.some((r) => r.migration_name === MIGRATION && r.finished_at),
      problemsAgainstThisBranch: migrationHistoryProblems(
        e2eHistory,
        readMigrationDirectories(migrationRoot),
      ).length,
      deployed: false,
    };
    must(
      readMigrationDirectories(migrationRoot).some((d) => d.name === MIGRATION),
      'Migration directory missing',
    );

    // ---- scratch A -------------------------------------------------------------------------------------------------------------------
    await admin.query(`CREATE DATABASE "${scratchA}"`);
    created.push(scratchA);
    const pre = migrateDeploy(scratchA, { withoutNew: true });
    save('migrate-deploy-a-pre.log', pre.output);
    must(pre.status === 0, `scratch A pre-state migrate deploy failed (exit ${pre.status})`);
    a = new Client({ connectionString: urlFor(scratchA) });
    await a.connect();
    await pinFormats(a);
    evidence.scratchA = { fixtures: await insertFixtures(a) };
    const rulesBefore = {};
    for (const slug of Object.keys(ADDED)) rulesBefore[slug] = await ruleOf(a, slug);
    evidence.scratchA.rulesBefore = rulesBefore;
    must(
      rulesBefore.klima.allowed === '{WALL}' &&
        rulesBefore.dolap.allowed === '{FLOOR}' &&
        rulesBefore.vantilator.allowed === '{FLOOR}' &&
        rulesBefore['vazo-obje'].allowed === '{SURFACE}',
      'Pre-state differs from spec 3.5',
    );
    const fpBefore = await fingerprints(a);
    save('fingerprints-before.txt', fpBefore);
    must(
      /^F0\|new\|absent$/m.test(fpBefore),
      'F0: the new migration is already applied on scratch A',
    );

    // guard cases, each rolled back: nothing may leak out of them
    const guard = {};
    const setRule = (slug, allowed, def, extra = '') =>
      `UPDATE category_placement_rules r SET allowed_anchors = ARRAY[${allowed.map((x) => `'${x}'`).join(',')}]::"AnchorType"[], default_anchor = '${def}'::"AnchorType"${extra} FROM categories c WHERE c.id = r.category_id AND c.slug = '${slug}'`;
    const probeRule = (slug) => async (db) => ({ rule: await ruleOf(db, slug) });
    guard.adminExtraCeilingKept = await rolledBack(
      a,
      [setRule('klima', ['WALL', 'CEILING'], 'WALL'), migrationSql],
      probeRule('klima'),
    );
    must(
      guard.adminExtraCeilingKept.rule.allowed === '{WALL,CEILING,FLOOR}' &&
        guard.adminExtraCeilingKept.rule.default === 'WALL',
      'admin CEILING not kept / FLOOR not appended',
    );
    must(
      guard.adminExtraCeilingKept.notices.some((n) =>
        n.includes('kept the differing admin rule of klima'),
      ),
      'no NOTICE for the differing admin rule',
    );
    guard.adminDefaultKept = await rolledBack(
      a,
      [setRule('dolap', ['CEILING'], 'CEILING'), migrationSql],
      probeRule('dolap'),
    );
    must(
      guard.adminDefaultKept.rule.allowed === '{CEILING,WALL}' &&
        guard.adminDefaultKept.rule.default === 'CEILING',
      'admin default not kept',
    );
    const untouched = await rolledBack(
      a,
      [
        setRule('klima', ['WALL', 'FLOOR'], 'WALL', ", updated_at = '2020-01-01 00:00:00'"),
        migrationSql,
      ],
      async (db) => ({ rule: await ruleOf(db, 'klima') }),
    );
    must(
      untouched.rule.allowed === '{WALL,FLOOR}' &&
        untouched.rule.updated_at.startsWith('2020-01-01'),
      'a rule that already holds the anchor was touched',
    );
    guard.alreadyHasAnchor = { ...untouched, appendedLine: untouched.notices.at(-1) };
    guard.ruleRowDeleted = await rolledBack(
      a,
      [
        "DELETE FROM category_placement_rules WHERE category_id = (SELECT id FROM categories WHERE slug = 'vazo-obje')",
        migrationSql,
      ],
      probeRule('vazo-obje'),
    );
    must(
      guard.ruleRowDeleted.rule.allowed === '{SURFACE,FLOOR,WALL}' &&
        guard.ruleRowDeleted.rule.default === 'SURFACE' &&
        guard.ruleRowDeleted.notices.at(-1) ===
          'catalog_mount_widening_bulk: 3 anchor(s) appended, 1 rule(s) inserted',
      'a missing rule row was not inserted with the full widened set',
    );
    guard.nonLeaf = await rolledBack(
      a,
      [
        "INSERT INTO categories (id, name, slug, depth, parent_id) SELECT 'cv2-05f3a-child', 'child', 'cv2-05f3a-child', depth + 1, id FROM categories WHERE slug = 'klima'",
        migrationSql,
      ],
      probeRule('klima'),
    );
    must(
      guard.nonLeaf.rule.allowed === '{WALL}' &&
        guard.nonLeaf.notices.some((n) => n.includes('skipped missing or non-leaf category klima')),
      'a non-leaf category was not skipped',
    );
    guard.categoryMissing = await rolledBack(
      a,
      ["UPDATE categories SET slug = 'klima-renamed' WHERE slug = 'klima'", migrationSql],
      async (db) => ({ rule: await ruleOf(db, 'klima-renamed') }),
    );
    must(
      guard.categoryMissing.rule.allowed === '{WALL}' &&
        guard.categoryMissing.notices.some((n) =>
          n.includes('skipped missing or non-leaf category klima'),
        ),
      'a missing category was not skipped',
    );
    const flags = await rolledBack(
      a,
      [
        setRule(
          'klima',
          ['WALL'],
          'WALL',
          ', carries_items = true, accepts_recessed = true, default_recess_depth = 0.07',
        ),
        migrationSql,
      ],
      probeRule('klima'),
    );
    must(
      flags.rule.carries_items === true &&
        flags.rule.accepts_recessed === true &&
        Number(flags.rule.default_recess_depth) === 0.07 &&
        flags.rule.default === 'WALL' &&
        flags.rule.allowed === '{WALL,FLOOR}',
      'carries/recess flags or default changed',
    );
    guard.flagsKept = flags;
    evidence.scratchA.guardCases = guard;
    const fpAfterGuards = await fingerprints(a);
    must(fpAfterGuards === fpBefore, 'Rolled back guard cases left a trace');

    // the real deploy of the full folder (7.2: migrate deploy against the scratch URL only)
    const deploy = migrateDeploy(scratchA, { withoutNew: false });
    save('migrate-deploy-a-full.log', deploy.output);
    must(
      deploy.status === 0,
      `scratch A migrate deploy of ${MIGRATION} failed (exit ${deploy.status})`,
    );
    evidence.scratchA.deployApplied = deploy.output.includes(MIGRATION);
    const fpAfter = await fingerprints(a);
    save('fingerprints-after.txt', fpAfter);
    // F9: the body a second time inside BEGIN ... ROLLBACK
    const second = await rolledBack(a, [migrationSql], async (db) => ({
      fingerprints: await fingerprints(db),
    }));
    save('fingerprints-second-run.txt', second.fingerprints);
    evidence.scratchA.secondRunNotices = second.notices;
    save('second-run-notices.txt', `${second.notices.join('\n')}\n`);
    must(
      second.notices.at(-1) ===
        'catalog_mount_widening_bulk: 0 anchor(s) appended, 0 rule(s) inserted',
      'second run changed rows',
    );
    const verdict = compareFingerprints(parseFingerprints(fpBefore), parseFingerprints(fpAfter), {
      second: parseFingerprints(second.fingerprints),
      secondNotices: second.notices.join('\n'),
      migrationChecksum: digest(migrationSql),
    });
    save(
      'compare.txt',
      `${verdict.rows.map((r) => `${r.ok ? 'ok  ' : 'FAIL'} ${r.fp}: expected ${r.expected}; got ${r.actual}`).join('\n')}\n${verdict.verdict}\n`,
    );
    evidence.scratchA.verdict = verdict.verdict;
    evidence.scratchA.checks = verdict.rows.length;
    evidence.scratchA.productsBecameMountable = verdict.mountableGained;
    must(verdict.ok, `fingerprint comparison: ${verdict.verdict}`);
    must(
      verdict.mountableGained === 8,
      'expected klima 2, dolap 3 and vazo-obje 3 seed products (plus the bulk-like pair is already mountable) to become mountable',
    );
    const rulesAfter = {};
    for (const slug of Object.keys(ADDED)) rulesAfter[slug] = await ruleOf(a, slug);
    evidence.scratchA.rulesAfter = rulesAfter;
    for (const slug of Object.keys(ADDED))
      must(
        rulesAfter[slug].allowed === `{${WIDENED[slug].allowed.join(',')}}` &&
          rulesAfter[slug].default === WIDENED[slug].default,
        `rule after migration wrong for ${slug}`,
      );
    // the body again on the real database: idempotent (0 rows, no timestamp moved)
    const reapply = await rolledBack(a, [migrationSql], async () => ({}));
    must(
      reapply.notices.at(-1) ===
        'catalog_mount_widening_bulk: 0 anchor(s) appended, 0 rule(s) inserted',
      'idempotence: second apply changed rows',
    );

    // the documented inverse restores the four rules; an edited rule is not touched by it
    const inverseEdited = await rolledBack(
      a,
      [setRule('klima', ['WALL', 'FLOOR', 'CEILING'], 'WALL'), INVERSE_SQL],
      probeRule('klima'),
    );
    must(
      inverseEdited.rule.allowed === '{WALL,FLOOR,CEILING}',
      'the guarded inverse touched an admin-edited rule',
    );
    const inverse = await rolledBack(a, [INVERSE_SQL], async (db) => ({
      fingerprints: await fingerprints(db),
    }));
    const inverseCmp = parseFingerprints(inverse.fingerprints);
    const beforeMap = parseFingerprints(fpBefore);
    for (const slug of Object.keys(ADDED)) {
      const bef = beforeMap
        .get(`F2c|${slug}`)
        .split('|')
        .filter((p) => !p.startsWith('updated_at='));
      const inv = inverseCmp
        .get(`F2c|${slug}`)
        .split('|')
        .filter((p) => !p.startsWith('updated_at='));
      must(bef.join('|') === inv.join('|'), `inverse did not restore ${slug}`);
    }
    for (const key of [...beforeMap.keys()].filter((k) =>
      /^(F1|F2a|F2b|F3|F4|F5|F6|F7|F8a|F8b)/.test(k),
    ))
      must(beforeMap.get(key) === inverseCmp.get(key), `inverse changed ${key}`);
    evidence.scratchA.inverseRestoresRulesAndChangesNothingElse = true;
    await a.end();
    a = undefined;

    // ---- scratch B: empty -> head in one deploy ----------------------------------------------------------------------------------------
    await admin.query(`CREATE DATABASE "${scratchB}"`);
    created.push(scratchB);
    const full = migrateDeploy(scratchB, { withoutNew: false });
    save('migrate-deploy-b.log', full.output);
    must(full.status === 0, `scratch B migrate deploy failed (exit ${full.status})`);
    b = new Client({ connectionString: urlFor(scratchB) });
    await b.connect();
    await pinFormats(b);
    const fresh = {};
    for (const slug of Object.keys(ADDED)) fresh[slug] = await ruleOf(b, slug);
    evidence.scratchB = { freshRules: fresh, migrationRows: (await rows(b, HISTORY_SQL)).length };
    for (const slug of Object.keys(ADDED))
      must(
        fresh[slug].allowed === `{${WIDENED[slug].allowed.join(',')}}` &&
          fresh[slug].default === WIDENED[slug].default,
        `fresh database rule wrong for ${slug}`,
      );
    // every live rule of a fresh database equals expectedLiveRules() (the pure check's table): one rule per object/opening category, same anchors in the same order, same default.
    // CV2-16a: the comparison covers the 93 legacy slugs of the role table only; the 18 rules of 20261102120100_catalog_cv216_tree (new leaves and the
    // four surface leaves) are outside it and are listed as evidence, never compared here (run-catalog-cv216-taxonomy.cjs owns them).
    const manifestApi = req('@keyif/catalog-manifest');
    const bulkBytes = readFileSync(
      join(repoRoot, 'packages/catalog-manifest/data/category-roles-bulk-r1.json'),
    );
    must(digest(bulkBytes) === manifestApi.BULK_ROLES_SHA256, 'bulk roles sha mismatch');
    const expectedRules = manifestApi.expectedLiveRules(
      manifestApi.CategoryRolesSchema.parse(JSON.parse(bulkBytes.toString('utf8'))),
    );
    const liveRules = await rows(
      b,
      `SELECT c.slug, r.allowed_anchors::text[] AS allowed, r.default_anchor::text AS "default"
       FROM category_placement_rules r JOIN categories c ON c.id = r.category_id`,
    );
    const mismatches = [];
    for (const [slug, rule] of expectedRules) {
      const live = liveRules.find((r) => r.slug === slug);
      if (!live || live.allowed.join() !== rule.allowed.join() || live.default !== rule.default)
        mismatches.push(
          `${slug}: expected ${rule.allowed.join()}/${rule.default}, live ${live ? `${live.allowed.join()}/${live.default}` : 'none'}`,
        );
    }
    evidence.scratchB.expectedLiveRules = {
      expected: expectedRules.size,
      liveRulesInRoleTable: liveRules.filter((r) => expectedRules.has(r.slug)).length,
      liveRulesTotal: liveRules.length,
      liveRulesOutsideRoleTable: liveRules.filter((r) => !expectedRules.has(r.slug)).map((r) => r.slug).sort(),
      mismatches,
    };
    must(
      mismatches.length === 0,
      `expectedLiveRules differs from the migrated rules: ${mismatches.slice(0, 5).join('; ')}`,
    );
    const historyProblems = migrationHistoryProblems(
      await rows(b, HISTORY_SQL),
      readMigrationDirectories(migrationRoot),
    );
    evidence.scratchB.historyProblems = historyProblems;
    must(historyProblems.length === 0, `scratch B history: ${historyProblems.join('; ')}`);
    await b.end();
    b = undefined;
  } catch (error) {
    failure = error;
    evidence.failure = error.stack || error.message;
  } finally {
    for (const c of [a, b]) if (c) await c.end().catch(() => undefined);
    if (admin) {
      for (const name of created) {
        try {
          must(SCRATCH_RE.test(name), 'drop refused: not a scratch database name');
          await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
          evidence.scratchDropped.push(name);
        } catch (e) {
          evidence.dropError = e.message;
        }
      }
      await admin.end().catch(() => undefined);
    }
  }
  writeFileSync(join(dir, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, {
    mode: 0o600,
  });
  console.log(JSON.stringify(evidence, null, 2));
  process.exitCode = !failure && evidence.scratchDropped.length === created.length ? 0 : 1;
})().catch((error) => {
  console.error(`RUNNER FAILURE: ${error.message}`);
  process.exit(1);
});
