#!/usr/bin/env node
/**
 * Reviewed runner for the production bootstrap (src/bootstrap/cli.ts, `pnpm --filter @keyif/api seed:bootstrap`).
 *
 *   node apps/api/test/run-bootstrap.cjs
 *
 * Targets ONE fresh scratch database created (and dropped) by this process, on the local server named by DATABASE_URL
 * (host local, port 5432, database keyif_catalog or keyif_catalog_e2e: only to derive the credentials). It connects to
 * keyif_catalog_e2e solely to issue CREATE/DROP DATABASE; it reads and writes no row of keyif_catalog, keyif_catalog_e2e,
 * keyif_mobile* or keyif_editor, runs no migration against them, no `prisma generate`, no HTTP server, no Redis and no storage
 * client (the child gets no S3_* / REDIS_* variables), and records (never owns) the dev listeners 3100 / 5273.
 *
 * Proves, on a database that has only had `migrate deploy` applied (every migration SQL in order, as a fresh live DB):
 *  1. before: no plans, no users, no vendors, no products, no rooms; what migrations DO provide (categories, leaves,
 *     placement rules, placement types, policies) is recorded; system_settings and home_modules are empty;
 *  2. the bootstrap (NODE_ENV=production, placeholder ADMIN_* present but no --create-admin) exits 0, changes ONLY plan_definitions, rooms and room_openings,
 *     leaves users / vendor_profiles / products / product_images / asset3d untouched, and registration prerequisites hold
 *     (exactly one default plan per audience, vendor_free present; P7: the VENDOR default is vendor_application);
 *  3. a second run changes nothing (whole-database fingerprint equal) and reports every plan as kept;
 *  4. admin guards: the default password in production, a lone ADMIN_EMAIL, a short password and a non-admin e-mail
 *     are refused with exit 1 and zero writes; a good pair creates one ADMIN + one SUPER_ADMIN member; a re-run (with a
 *     DIFFERENT password) changes nothing, the stored hash included; an existing END_USER is not promoted;
 *  5. plan edits survive a default re-run; --sync-plans restores the code values; --no-rooms skips the templates.
 *  6. every refusal (wrong --expect-database, a non-admin target, a bad admin pair) happens before the first write, on a
 *     fresh database; ADMIN_* is ignored without --create-admin; two or zero default plans per audience fail the run;
 *     --sync-plans demotes the extra default.
 * The first real run and one re-run use the COMPILED output (tsc, build config, into the evidence directory laid out like
 * the image: <dir>/app/api/dist, <dir>/app/api/assets/rooms; never apps/api/dist), the rest use the TypeScript through tsx.
 * Evidence goes to a private 0700 directory.
 */
const { randomUUID, randomBytes } = require('node:crypto');
const { spawnSync, execFileSync } = require('node:child_process');
const {
  mkdirSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
  cpSync,
  existsSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const { createRequire } = require('node:module');
const { resolve, join } = require('node:path');
const { readMigrationDirectories } = require('./migration-history.cjs');

const apiRoot = resolve(__dirname, '..');
const repoRoot = resolve(apiRoot, '../..');
const req = createRequire(join(apiRoot, 'package.json'));
const { Client } = req('pg');
const migrationRoot = join(apiRoot, 'prisma/migrations');
const tsx = join(apiRoot, 'node_modules/.bin/tsx');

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
)
  throw new Error('Catalogue local database required');
const urlFor = (name) => {
  const u = new URL(base.href);
  u.pathname = `/${name}`;
  u.search = '';
  u.port = '5432';
  return u.href;
};
const scratch = `cv2_bootstrap_${randomBytes(8).toString('hex')}`;
let compiledRoot;
const GOOD_PASSWORD = 'a-long-enough-password-1';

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

/** Per-table `count:md5` of ordered jsonb text (volatile search vector dropped). */
async function fingerprint(db) {
  const tables = (
    await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")
  ).rows
    .map((r) => r.tablename)
    .filter((t) => t !== '_prisma_migrations');
  const out = {};
  for (const t of tables) {
    if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(t)) throw new Error('Unsafe table name');
    const expr = `(to_jsonb(x) - 'search_vector' - 'searchVector')`;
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
const count = async (db, table, where = 'true') =>
  (await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`)).rows[0].n;

function bootstrap(url, extraEnv = {}, args = [], compiled = false) {
  // A minimal environment on purpose: no S3_*, REDIS_*, JWT_* and no ambient ADMIN_*.
  const env = {
    PATH: input.PATH,
    HOME: input.HOME,
    TMPDIR: input.TMPDIR,
    DATABASE_URL: url,
    NODE_ENV: 'production',
    ...extraEnv,
  };
  // `compiled`: the tsc output laid out like the image (<tmp>/app/api/dist, <tmp>/app/api/assets/rooms), run with plain node.
  const [cmd, argv] = compiled
    ? [process.execPath, [join(compiledRoot, 'api/dist/bootstrap/cli.js'), ...args]]
    : [tsx, ['src/bootstrap/cli.ts', ...args]];
  const r = spawnSync(cmd, argv, {
    cwd: compiled ? join(compiledRoot, 'api') : apiRoot,
    env,
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { exit: r.status, stdout: r.stdout, stderr: r.stderr };
}

(async () => {
  const dir = join(tmpdir(), `cv2-bootstrap-${randomUUID()}`);
  mkdirSync(dir, { mode: 0o700 });
  const live = () => ({ api3100: listeners(3100), web5273: listeners(5273) });
  const evidence = { dir, scratch, before: live(), steps: {}, scratchDropped: false };
  const checks = [];
  const check = (name, ok, detail) => {
    checks.push({ name, ok: !!ok, ...(detail === undefined ? {} : { detail }) });
    if (!ok)
      throw new Error(
        `check failed: ${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`,
      );
  };
  let admin;
  let db;
  let failure;
  try {
    admin = new Client({
      connectionString: urlFor('keyif_catalog_e2e'),
      connectionTimeoutMillis: 5000,
    });
    await admin.connect();
    const su = (await admin.query('SELECT rolsuper FROM pg_roles WHERE rolname = current_user'))
      .rows[0].rolsuper;
    if (!su)
      throw new Error('Superuser required to create the scratch database with its extensions');
    await admin.query(`CREATE DATABASE "${scratch}"`);
    db = new Client({ connectionString: urlFor(scratch) });
    await db.connect();
    const id = (await db.query('SELECT current_database() AS db')).rows[0].db;
    if (id !== scratch) throw new Error('Unexpected connected target');
    const migrations = readMigrationDirectories(migrationRoot)
      .map((d) => d.name)
      .sort();
    for (const m of migrations)
      await db.query(readFileSync(join(migrationRoot, m, 'migration.sql'), 'utf8'));
    evidence.migrationsApplied = migrations.length;

    // ---- 1. a database that only had migrations -------------------------------------------------------------------
    const before = {
      plans: await count(db, 'plan_definitions'),
      users: await count(db, 'users'),
      vendors: await count(db, 'vendor_profiles'),
      products: await count(db, 'products'),
      rooms: await count(db, 'rooms'),
      settings: await count(db, 'system_settings'),
      homeModules: await count(db, 'home_modules'),
      categories: await count(db, 'categories'),
      activeLeaves: await count(
        db,
        'categories c',
        "c.status='ACTIVE' AND NOT EXISTS (SELECT 1 FROM categories x WHERE x.parent_id=c.id)",
      ),
      placementRules: await count(db, 'category_placement_rules'),
      placementTypes: await count(db, 'placement_types'),
      policies: await count(db, 'policies'),
      policyVersionsActive: await count(db, 'policy_versions', "status='ACTIVE'"),
    };
    evidence.steps.afterMigrationsOnly = before;
    check(
      'fresh: no plans/users/vendors/products/rooms/settings/home modules',
      [
        before.plans,
        before.users,
        before.vendors,
        before.products,
        before.rooms,
        before.settings,
        before.homeModules,
      ].every((n) => n === 0),
      before,
    );
    check(
      'migrations provide categories, leaves, placement rules, placement types and policies',
      before.categories > 0 &&
        before.activeLeaves > 0 &&
        before.placementRules > 0 &&
        before.placementTypes > 0 &&
        before.policies > 0,
      before,
    );

    // ---- compiled output, laid out like the API image ----------------------------------------------------------------
    // tsc with the build config (rootDir ./src) into a temp dir, never apps/api/dist; node_modules is a symlink to the
    // workspace one and assets/rooms is copied to <root>/app/api/assets/rooms, so the upward directory walk is exercised.
    compiledRoot = join(dir, 'app');
    mkdirSync(join(compiledRoot, 'api'), { recursive: true });
    symlinkSync(join(apiRoot, 'node_modules'), join(compiledRoot, 'api/node_modules'));
    cpSync(join(apiRoot, 'assets/rooms'), join(compiledRoot, 'api/assets/rooms'), { recursive: true });
    const build = spawnSync(
      join(apiRoot, 'node_modules/.bin/tsc'),
      [
        '-p',
        'tsconfig.build.json',
        '--outDir',
        join(compiledRoot, 'api/dist'),
        '--incremental',
        'false',
      ],
      { cwd: apiRoot, encoding: 'utf8' },
    );
    evidence.steps.compile = {
      exit: build.status,
      tail: (build.stdout + build.stderr).slice(-400),
    };
    check(
      'tsc emits dist/bootstrap/cli.js outside apps/api/dist',
      build.status === 0 && existsSync(join(compiledRoot, 'api/dist/bootstrap/cli.js')),
      evidence.steps.compile,
    );

    // ---- 2. refusals before the first write (fresh database) ---------------------------------------------------------
    const fp0 = await fingerprint(db);
    const zeroWrites = async () => JSON.stringify(await fingerprint(db)) === JSON.stringify(fp0);
    const wrongDb = bootstrap(urlFor(scratch), {}, ['--expect-database', 'keyif']);
    evidence.steps.wrongDatabase = wrongDb;
    check(
      '--expect-database mismatch: exit 1, names both databases, zero writes',
      wrongDb.exit === 1 &&
        wrongDb.stderr.includes(`"${scratch}"`) &&
        wrongDb.stderr.includes('expected "keyif"') &&
        (await zeroWrites()),
      wrongDb,
    );
    await db.query(
      "INSERT INTO users (id, email, password_hash, role, name, updated_at) VALUES ('scratch-end-user', 'person@example.com', 'x', 'END_USER', 'P', now())",
    );
    const fpUser = await fingerprint(db);
    const promote = bootstrap(
      urlFor(scratch),
      { ADMIN_EMAIL: 'person@example.com', ADMIN_PASSWORD: GOOD_PASSWORD },
      ['--create-admin'],
    );
    evidence.steps.promoteRefused = promote;
    check(
      'an existing END_USER is not promoted: exit 1 and NO plan or room was written before the refusal',
      promote.exit === 1 &&
        /non-admin/.test(promote.stderr) &&
        JSON.stringify(await fingerprint(db)) === JSON.stringify(fpUser),
      promote,
    );
    await db.query("DELETE FROM users WHERE id = 'scratch-end-user'");
    check('fixture user removed, database back to the fresh fingerprint', await zeroWrites());
    for (const [name, env, pattern, nodeEnv] of [
      [
        'adminWeakPasswordRefused',
        { ADMIN_EMAIL: 'boss@renoda.app', ADMIN_PASSWORD: 'weak-pw' },
        /at least 12/,
        'production',
      ],
      [
        'adminWeakPasswordRefusedWithoutNodeEnv',
        { ADMIN_EMAIL: 'boss@renoda.app', ADMIN_PASSWORD: 'weak-pw' },
        /at least 12/,
        undefined,
      ],
      ['adminLoneEmailRefused', { ADMIN_EMAIL: 'boss@renoda.app' }, /both/, 'production'],
      ['adminLonePasswordRefused', { ADMIN_PASSWORD: GOOD_PASSWORD }, /both/, 'production'],
      [
        'adminShortPasswordRefused',
        { ADMIN_EMAIL: 'boss@renoda.app', ADMIN_PASSWORD: 'short-pw' },
        /at least 12/,
        undefined,
      ],
      [
        'adminPlaceholderRefused',
        { ADMIN_EMAIL: 'boss@renoda.app', ADMIN_PASSWORD: '<random, 16+ characters>' },
        /placeholder/,
        'development',
      ],
      [
        'adminBadEmailRefused',
        { ADMIN_EMAIL: 'not-an-email', ADMIN_PASSWORD: GOOD_PASSWORD },
        /e-mail/,
        'production',
      ],
    ]) {
      const e = { ...env };
      const r = bootstrap(
        urlFor(scratch),
        nodeEnv ? { ...e, NODE_ENV: nodeEnv } : { ...e, NODE_ENV: '' },
        ['--create-admin'],
      );
      evidence.steps[name] = r;
      check(
        `${name}: exit 1, message, zero writes`,
        r.exit === 1 && pattern.test(r.stderr) && (await zeroWrites()),
        r,
      );
      check(
        `${name}: the password never appears in the output`,
        !r.stdout.includes(GOOD_PASSWORD) && !r.stderr.includes(GOOD_PASSWORD),
      );
    }

    // ---- 3. first real run: ADMIN_* present but half-set / placeholder, no --create-admin => ignored ----------------
    const run1 = bootstrap(
      urlFor(scratch),
      { ADMIN_EMAIL: 'info@renoda.app', ADMIN_PASSWORD: '<random, 16+ characters>' },
      ['--expect-database', scratch],
      true,
    );
    evidence.steps.run1 = run1;
    check(
      'run 1 (COMPILED output, placeholder ADMIN_* ignored, --expect-database ok) exits 0',
      run1.exit === 0 && /admin: not requested/.test(run1.stdout),
      run1,
    );
    const fp1 = await fingerprint(db);
    const changed1 = changedTables(fp0, fp1);
    evidence.steps.run1Changed = changed1;
    check(
      'run 1 changes only plan_definitions, rooms, room_openings',
      JSON.stringify(changed1) === JSON.stringify(['plan_definitions', 'room_openings', 'rooms']),
      changed1,
    );
    const after1 = {
      plans: await count(db, 'plan_definitions'),
      rooms: await count(db, 'rooms', 'is_template AND user_id IS NULL'),
      users: await count(db, 'users'),
      vendors: await count(db, 'vendor_profiles'),
      products: await count(db, 'products'),
      productImages: await count(db, 'product_images'),
      assets: await count(db, 'assets_3d'),
      userSubscriptions: await count(db, 'user_subscriptions'),
      defaultsEndUser: await count(db, 'plan_definitions', "audience='END_USER' AND is_default"),
      defaultsVendor: await count(db, 'plan_definitions', "audience='VENDOR' AND is_default"),
      vendorFree: await count(db, 'plan_definitions', "code='vendor_free'"),
      categories: await count(db, 'categories'),
    };
    evidence.steps.afterRun1 = after1;
    check(
      '7 plans, 6 room templates, nothing else',
      after1.plans === 7 &&
        after1.rooms === 6 &&
        after1.users === 0 &&
        after1.vendors === 0 &&
        after1.products === 0 &&
        after1.productImages === 0 &&
        after1.assets === 0 &&
        after1.userSubscriptions === 0,
      after1,
    );
    check(
      'registration prerequisites: one default plan per audience, vendor_free present',
      after1.defaultsEndUser === 1 && after1.defaultsVendor === 1 && after1.vendorFree === 1,
      after1,
    );
    check('categories untouched by the bootstrap', after1.categories === before.categories);
    check('run 1 stdout names the scratch database', run1.stdout.includes(`database=${scratch}`));

    // ---- 4. idempotent (compiled and tsx) ---------------------------------------------------------------------------
    for (const compiled of [true, false]) {
      const r = bootstrap(urlFor(scratch), {}, [], compiled);
      evidence.steps[compiled ? 'run2Compiled' : 'run2Tsx'] = r;
      check(
        `re-run (${compiled ? 'compiled' : 'tsx'}) exits 0, fingerprint equal, all plans kept`,
        r.exit === 0 &&
          JSON.stringify(await fingerprint(db)) === JSON.stringify(fp1) &&
          /created \[\] updated \[\] kept \[user_free, user_premium_monthly/.test(r.stdout),
        r,
      );
    }

    // ---- 5. --create-admin ------------------------------------------------------------------------------------------
    const created = bootstrap(
      urlFor(scratch),
      { ADMIN_EMAIL: 'Boss@Renoda.App', ADMIN_PASSWORD: GOOD_PASSWORD },
      ['--create-admin'],
    );
    evidence.steps.adminCreated = created;
    const fp3 = await fingerprint(db);
    check(
      'admin created: exit 0, only users + admin_members changed',
      created.exit === 0 &&
        JSON.stringify(changedTables(fp1, fp3)) === JSON.stringify(['admin_members', 'users']),
      { exit: created.exit, changed: changedTables(fp1, fp3) },
    );
    const adminRows = (
      await db.query(
        "SELECT u.email, u.role, u.email_verified, m.role AS member_role, m.status, u.password_hash LIKE '$argon2id$%' AS hashed FROM users u JOIN admin_members m ON m.user_id=u.id",
      )
    ).rows;
    evidence.steps.adminRows = adminRows;
    check(
      'one ADMIN, lower-cased e-mail, SUPER_ADMIN, ACTIVE, argon2id hash',
      adminRows.length === 1 &&
        adminRows[0].email === 'boss@renoda.app' &&
        adminRows[0].role === 'ADMIN' &&
        adminRows[0].member_role === 'SUPER_ADMIN' &&
        adminRows[0].status === 'ACTIVE' &&
        adminRows[0].email_verified &&
        adminRows[0].hashed,
      adminRows,
    );
    check(
      'no subscription, vendor or product was created',
      (await count(db, 'user_subscriptions')) === 0 &&
        (await count(db, 'vendor_profiles')) === 0 &&
        (await count(db, 'products')) === 0,
    );
    const again = bootstrap(
      urlFor(scratch),
      { ADMIN_EMAIL: 'boss@renoda.app', ADMIN_PASSWORD: 'a-different-long-password-2' },
      ['--create-admin'],
    );
    evidence.steps.adminRerun = again;
    check(
      'admin re-run (different password): exit 0, nothing changed, hash kept',
      again.exit === 0 && JSON.stringify(await fingerprint(db)) === JSON.stringify(fp3),
      { exit: again.exit },
    );
    const ignored = bootstrap(urlFor(scratch), {
      ADMIN_EMAIL: 'other@renoda.app',
      ADMIN_PASSWORD: GOOD_PASSWORD,
    });
    check(
      'without --create-admin a valid ADMIN_* pair creates nothing',
      ignored.exit === 0 &&
        /admin: not requested/.test(ignored.stdout) &&
        JSON.stringify(await fingerprint(db)) === JSON.stringify(fp3),
      ignored,
    );

    // ---- 6. plan edits, defaults, --sync-plans, --no-rooms ----------------------------------------------------------
    await db.query(
      "UPDATE plan_definitions SET room_quota = 77, name = 'Edited by admin' WHERE code = 'user_free'",
    );
    const fp5 = await fingerprint(db);
    const keep = bootstrap(urlFor(scratch));
    check(
      'a default re-run keeps an admin edit of a plan',
      keep.exit === 0 && JSON.stringify(await fingerprint(db)) === JSON.stringify(fp5),
    );
    await db.query(
      "UPDATE plan_definitions SET is_default = true WHERE code = 'vendor_pro_monthly'",
    );
    const two = bootstrap(urlFor(scratch));
    evidence.steps.twoDefaults = two;
    check(
      'two VENDOR defaults: create-only run exits 1 naming them (registration would be ambiguous)',
      two.exit === 1 &&
        /VENDOR: 2 default plans \[vendor_application, vendor_pro_monthly\]/.test(two.stderr),
      two,
    );
    const demote = bootstrap(urlFor(scratch), {}, ['--sync-plans']);
    evidence.steps.demote = demote;
    const defaults = (
      await db.query(
        'SELECT audience, array_agg(code ORDER BY code) AS codes FROM plan_definitions WHERE is_default GROUP BY audience ORDER BY audience::text',
      )
    ).rows;
    check(
      '--sync-plans demotes the other default: exactly one per audience',
      demote.exit === 0 &&
        JSON.stringify(defaults.map((r) => r.codes)) ===
          JSON.stringify([['user_free'], ['vendor_application']]),
      { demote, defaults },
    );
    const restored = (
      await db.query("SELECT room_quota, name FROM plan_definitions WHERE code='user_free'")
    ).rows[0];
    check(
      '--sync-plans also restores the code values',
      restored.room_quota === 1 && restored.name === 'Ücretsiz',
      restored,
    );
    await db.query("UPDATE plan_definitions SET is_default = false WHERE code = 'user_free'");
    const none = bootstrap(urlFor(scratch));
    check(
      'no END_USER default: create-only run exits 1 instead of reporting success',
      none.exit === 1 && /END_USER: 0 default plans/.test(none.stderr),
      none,
    );
    check(
      '--sync-plans repairs it',
      bootstrap(urlFor(scratch), {}, ['--sync-plans']).exit === 0 &&
        (await count(db, 'plan_definitions', "audience='END_USER' AND is_default")) === 1,
    );
    await db.query('DELETE FROM room_openings; DELETE FROM rooms WHERE is_template');
    const noRooms = bootstrap(urlFor(scratch), {}, ['--no-rooms']);
    check(
      '--no-rooms writes no template',
      noRooms.exit === 0 &&
        (await count(db, 'rooms')) === 0 &&
        /room templates: skipped/.test(noRooms.stdout),
      noRooms,
    );
    const bad = bootstrap(urlFor(scratch), {}, ['--everything']);
    check('an unknown flag exits 2', bad.exit === 2, bad);
    const noUrl = spawnSync(tsx, ['src/bootstrap/cli.ts'], {
      cwd: apiRoot,
      env: { PATH: input.PATH, HOME: input.HOME },
      encoding: 'utf8',
    });
    check('no DATABASE_URL exits 1', noUrl.status === 1, noUrl.stderr);
  } catch (error) {
    failure = error;
    evidence.failure = error.stack || error.message;
  } finally {
    if (db) await db.end().catch(() => undefined);
    if (admin) {
      try {
        await admin.query(`DROP DATABASE "${scratch}" WITH (FORCE)`);
        evidence.scratchDropped = true;
      } catch (e) {
        evidence.dropError = e.message;
      }
      await admin.end().catch(() => undefined);
    }
  }
  evidence.checks = checks;
  evidence.after = live();
  evidence.devListenersUnchanged =
    JSON.stringify(evidence.before) === JSON.stringify(evidence.after);
  writeFileSync(join(dir, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, {
    mode: 0o600,
  });
  console.log(JSON.stringify({ ...evidence, steps: Object.keys(evidence.steps) }, null, 2));
  console.log(`evidence: ${join(dir, 'evidence.json')}`);
  // devListenersUnchanged is informational: `nest start --watch` restarts the dev API whenever a source file changes.
  process.exitCode = !failure && evidence.scratchDropped ? 0 : 1;
})().catch((error) => {
  console.error(`RUNNER FAILURE: ${error.message}`);
  process.exit(1);
});
