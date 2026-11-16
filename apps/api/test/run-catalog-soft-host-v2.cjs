#!/usr/bin/env node
'use strict';
/**
 * Reviewed runner for CV2-24 step 2 (soft-host rules v2, migration 20261112120000_catalog_soft_host_v2; spec CV2-24-bedding-guests.md 3.2).
 *
 *   DATABASE_URL=postgresql://...@localhost:<port>/<any> node apps/api/test/run-catalog-soft-host-v2.cjs
 *
 * CV2-24 step 4i0 note: the migration 20261119120000_catalog_carsaf_leaf runs AFTER v2 and widens yatak and cocuk-karyolasi, so the head-built database (A) holds the
 * carsaf `to` rows there; this runner still proves v2 on the chain truncated before both (B, C, D) and checks that head = pre-carsaf + carsaf (A0).
 *
 * Writes ONLY scratch databases named `shv2_<8 hex>` that this process creates and drops (it refuses any other name). DATABASE_URL only
 * supplies a local host, port and credentials; no named database is ever opened. No HTTP server, Redis or storage client.
 *
 *  A  head-built: empty scratch -> `prisma migrate deploy` (the full chain incl. CV2-22 M2/M3 before v2): exactly the six hosts hold the frozen
 *     `to` rules; a second `migrate deploy` applies nothing; the v2 body re-run changes nothing (written 0, already 6, kept 0); the dev seed's
 *     merged rules (softHostRulesMerged) equal the migrated state.
 *  B  pre-v2 (the chain without v2): the six `from` rules are present (cocuk-karyolasi empty); v2 -> `to`; the inverse restores the pre state
 *     exactly (updated_at excepted); the head-built database equals the pre-v2 database + v2 (rule fingerprint without updated_at).
 *  C  admin-safe, each on the pre-v2 database: an admin-edited yatak row is kept with a NOTICE and the other five are written; an edited
 *     cocuk-karyolasi row is kept; the inverse leaves an admin-edited row alone.
 *  D  fail closed, each in a rolled-back transaction on the pre-v2 database: a missing bedding guest leaf, a host slug that is no longer a leaf,
 *     a host without a rule row; each raises the documented message and nothing stays applied.
 */
const { randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { createRequire } = require('node:module');
const { resolve, join } = require('node:path');

const V2 = '20261112120000_catalog_soft_host_v2';
const V3 = '20261119120000_catalog_carsaf_leaf'; // CV2-24 step 4i0 (run-catalog-carsaf.cjs): sorts after v2 and widens yatak / cocuk-karyolasi by `carsaf`
const apiRoot = resolve(__dirname, '..');
const repoRoot = resolve(apiRoot, '../..');
const req = createRequire(join(apiRoot, 'package.json'));
const { Client } = req('pg');
const migrationRoot = join(apiRoot, 'prisma/migrations');
const prismaBin = join(apiRoot, 'node_modules/.bin/prisma');
const tsxBin = join(apiRoot, 'node_modules/.bin/tsx');
const SCRATCH = /^shv2_[0-9a-f]{8}$/;

const input = { ...process.env };
req('dotenv').config({ path: [join(apiRoot, '.env'), join(repoRoot, '.env')], processEnv: input, quiet: true });
const base = new URL(input.DATABASE_URL || 'x:');
if (!['postgres:', 'postgresql:'].includes(base.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))
  throw new Error('A local Postgres DATABASE_URL is required (only its host, port and credentials are used)');
const urlFor = (name) => { const u = new URL(base.href); u.pathname = `/${name}`; u.search = ''; return u.href; };
const must = (ok, message) => { if (!ok) throw new Error(message); };
const created = [];
const tmpDirs = [];
const clients = [];
const log = (m) => console.log(m);

async function admin(text) {
  const c = new Client({ connectionString: urlFor('postgres') });
  await c.connect();
  try { await c.query(text); } finally { await c.end(); }
}
async function scratch() {
  const name = `shv2_${randomBytes(4).toString('hex')}`;
  must(SCRATCH.test(name), 'bad scratch name');
  await admin(`CREATE DATABASE ${name}`);
  created.push(name);
  const db = new Client({ connectionString: urlFor(name) });
  await db.connect();
  clients.push(db);
  db.notices = [];
  db.on('notice', (n) => db.notices.push(n.message));
  return { name, db };
}
function deploy(name, migrations) {
  const dir = mkdtempSync(join(tmpdir(), 'shv2-cfg-'));
  tmpDirs.push(dir);
  const file = join(dir, 'prisma.shv2.config.mjs');
  writeFileSync(file, `export default ${JSON.stringify({ schema: join(apiRoot, 'prisma/schema.prisma'), migrations: { path: migrations }, datasource: { url: urlFor(name) } })};\n`);
  const r = spawnSync(prismaBin, ['migrate', 'deploy', '--config', file], { cwd: apiRoot, env: { PATH: input.PATH, HOME: input.HOME, DATABASE_URL: base.href }, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
const rows = async (db, text) => (await db.query(text)).rows;
const RULES = `SELECT c.slug, r.soft_host_guests AS guests, r.soft_host_seat_fraction AS fraction FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE r.soft_host_guests <> '{}' OR r.soft_host_seat_fraction IS NOT NULL ORDER BY c.slug`;
const FP = `SELECT count(*)::int AS n, md5(coalesce(string_agg(c.slug || '|' || r.soft_host_guests::text || '|' || coalesce(r.soft_host_seat_fraction::text, '-') || '|' || r.allowed_anchors::text || '|' || r.default_anchor::text || '|' || r.carries_items::text, ';' ORDER BY c.slug), '')) AS h FROM category_placement_rules r JOIN categories c ON c.id = r.category_id`;
const sql = readFileSync(join(migrationRoot, V2, 'migration.sql'), 'utf8');
const inverse = sql.split('\n').filter((l) => l.startsWith('--| ')).map((l) => l.slice(4)).join('\n');
const frozen = JSON.parse(readFileSync(join(apiRoot, 'prisma/seed/category-soft-host-v2.json'), 'utf8')).hosts;
const TO = Object.fromEntries(Object.entries(frozen).map(([s, h]) => [s, { guests: h.to.guests, fraction: h.to.seatFraction }]));
// after 4i0 the head-built database holds the carsaf `to` rows on the two bed hosts; the v2 `to` rows stay the contract of the pre-carsaf state
const CARSAF_TO = Object.fromEntries(Object.entries(JSON.parse(readFileSync(join(apiRoot, 'prisma/seed/catalog-cv224-carsaf-v1.json'), 'utf8')).softHosts).map(([s, h]) => [s, { guests: h.to.guests, fraction: h.to.seatFraction }]));
const HEAD_TO = { ...TO, ...CARSAF_TO };
const FROM = Object.fromEntries(Object.entries(frozen).map(([s, h]) => [s, h.from ? { guests: h.from.guests, fraction: h.from.seatFraction } : { guests: [], fraction: null }]));
// CV2-22 M2 (before v2 in the chain) gives its own leaves soft hosts (today `banket`, kirlent 0.45): they are expected beside the six hosts and are never touched by v2.
const cv222 = JSON.parse(readFileSync(join(apiRoot, 'prisma/seed/catalog-cv222-tree-v1.json'), 'utf8')).categories.filter((c) => c.leaf && c.leaf.softHost);
const OTHER = Object.fromEntries(cv222.map((c) => [c.slug, { guests: c.leaf.softHost.guests, fraction: c.leaf.softHost.seatFraction }]));
const sortObj = (o) => JSON.stringify(Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]])));
const toObj = (rs) => Object.fromEntries(rs.map((r) => [r.slug, { guests: r.guests, fraction: r.fraction }]));
async function tx(db, text) { // one transaction, as `prisma migrate deploy` applies a migration
  db.notices.length = 0;
  await db.query('BEGIN');
  try { await db.query(text); await db.query('COMMIT'); } catch (e) { await db.query('ROLLBACK'); throw e; }
}
const summary = (db) => db.notices.find((n) => n.startsWith('catalog_soft_host_v2: written'));

async function main() {
  const pre = mkdtempSync(join(tmpdir(), 'shv2-mig-'));
  tmpDirs.push(pre);
  for (const d of readdirSync(migrationRoot, { withFileTypes: true })) {
    if (d.name === V2 || d.name === V3) continue;
    cpSync(join(migrationRoot, d.name), join(pre, d.name), { recursive: true });
  }
  const preCarsaf = mkdtempSync(join(tmpdir(), 'shv2-mig2-'));
  tmpDirs.push(preCarsaf);
  for (const d of readdirSync(migrationRoot, { withFileTypes: true })) {
    if (d.name === V3) continue;
    cpSync(join(migrationRoot, d.name), join(preCarsaf, d.name), { recursive: true });
  }
  // A: head-built
  const A = await scratch();
  const dA = deploy(A.name, migrationRoot);
  must(dA.status === 0, `A: migrate deploy failed:\n${dA.out.slice(-1500)}`);
  must(sortObj(toObj(await rows(A.db, RULES))) === sortObj({ ...HEAD_TO, ...OTHER }), `A: soft-host rules are not the frozen to rules: ${JSON.stringify(await rows(A.db, RULES))}`);
  log('PASS A1 empty -> head: exactly the six hosts hold the frozen `to` rules, yatak and cocuk-karyolasi the carsaf `to` rules (plus the CV2-22 leaves\' own soft hosts)');
  const A0 = await scratch();
  const dA0 = deploy(A0.name, preCarsaf);
  must(dA0.status === 0, `A0: the chain without carsaf failed:\n${dA0.out.slice(-1500)}`);
  must(sortObj(toObj(await rows(A0.db, RULES))) === sortObj({ ...TO, ...OTHER }), 'A0: the chain without carsaf does not hold the v2 `to` rules');
  const fpA0 = (await rows(A0.db, FP))[0];
  log('PASS A0 the chain without 4i0 holds exactly the v2 `to` rules');
  const again = deploy(A.name, migrationRoot);
  must(again.status === 0 && /No pending migrations to apply/.test(again.out), `A: the second migrate deploy is not a no-op:\n${again.out.slice(-600)}`);
  log('PASS A2 second `prisma migrate deploy` applies nothing');
  const fpA = (await rows(A.db, FP))[0];
  const ts0 = JSON.stringify(await rows(A.db, 'SELECT category_id, updated_at FROM category_placement_rules ORDER BY category_id'));
  await tx(A.db, sql);
  must(summary(A.db) === 'catalog_soft_host_v2: written 0, already 4, kept 2', `A: the v2 body re-run on head is not a no-op: ${summary(A.db)}`);
  must(JSON.stringify((await rows(A.db, FP))[0]) === JSON.stringify(fpA), 'A: the re-run changed rules');
  must(JSON.stringify(await rows(A.db, 'SELECT category_id, updated_at FROM category_placement_rules ORDER BY category_id')) === ts0, 'A: the re-run touched updated_at');
  log('PASS A3 the v2 body re-run on head: written 0, already 4, kept 2 (the two bed hosts now hold the later carsaf rules); rules and updated_at unchanged');
  const merged = spawnSync(tsxBin, ['-e', "import('./prisma/seed/catalog.ts').then((m) => process.stdout.write(JSON.stringify(m.softHostRulesMerged())))"], { cwd: apiRoot, encoding: 'utf8' });
  must(merged.status === 0, `A: cannot load softHostRulesMerged: ${merged.stderr}`);
  const seedRules = JSON.parse(merged.stdout);
  must(sortObj(Object.fromEntries(Object.entries(seedRules).map(([s, r]) => [s, { guests: r.guests, fraction: r.seatFraction }]))) === sortObj(HEAD_TO), 'A: softHostRulesMerged differs from the six migrated hosts');
  const migrated = toObj(await rows(A.db, RULES));
  for (const s of Object.keys(HEAD_TO)) must(JSON.stringify(migrated[s]) === JSON.stringify(HEAD_TO[s]), `A: ${s} differs`);
  log('PASS A4 softHostRulesMerged (dev seed) equals the migrated state');

  // B: pre-v2
  const B = await scratch();
  const dB = deploy(B.name, pre);
  must(dB.status === 0, `B: pre-v2 deploy failed:\n${dB.out.slice(-1500)}`);
  must(sortObj(toObj(await rows(B.db, RULES))) === sortObj({ ...Object.fromEntries(Object.keys(FROM).filter((s) => FROM[s].guests.length).map((s) => [s, FROM[s]])), ...OTHER }), `B: the pre-v2 rules are not the v1 rules: ${JSON.stringify(await rows(B.db, RULES))}`);
  const ck = await rows(B.db, "SELECT r.soft_host_guests, r.soft_host_seat_fraction FROM category_placement_rules r JOIN categories c ON c.id = r.category_id WHERE c.slug = 'cocuk-karyolasi'");
  must(ck.length === 1 && ck[0].soft_host_guests.length === 0 && ck[0].soft_host_seat_fraction === null, 'B: cocuk-karyolasi is not empty before v2');
  const fpPre = (await rows(B.db, FP))[0];
  log('PASS B1 pre-v2: the five v1 hosts hold their v1 rules (plus the CV2-22 leaves), cocuk-karyolasi has a rule row with both columns empty');
  await tx(B.db, sql);
  must(summary(B.db) === 'catalog_soft_host_v2: written 6, already 0, kept 0', `B: first run: ${summary(B.db)}`);
  must(JSON.stringify((await rows(B.db, FP))[0]) === JSON.stringify(fpA0), 'B: pre-v2 + v2 differs from the chain without carsaf');
  log('PASS B2 pre-v2 + v2 -> written 6; equals the chain-without-carsaf database (S6-style parity)');
  await tx(B.db, inverse);
  must(JSON.stringify((await rows(B.db, FP))[0]) === JSON.stringify(fpPre), 'B: the inverse did not restore the pre state');
  await tx(B.db, inverse);
  must(JSON.stringify((await rows(B.db, FP))[0]) === JSON.stringify(fpPre), 'B: a second inverse changed rules');
  log('PASS B3 inverse restores the pre-v2 rules exactly (and is idempotent)');

  // C: admin-safe, on B (pre state)
  await B.db.query("UPDATE category_placement_rules r SET soft_host_guests = ARRAY['kirlent','yastik']::text[], soft_host_seat_fraction = 0.5 FROM categories c WHERE c.id = r.category_id AND c.slug = 'yatak'");
  await B.db.query("UPDATE category_placement_rules r SET soft_host_guests = ARRAY['kirlent']::text[], soft_host_seat_fraction = 0.4 FROM categories c WHERE c.id = r.category_id AND c.slug = 'cocuk-karyolasi'");
  await tx(B.db, sql);
  must(summary(B.db) === 'catalog_soft_host_v2: written 4, already 0, kept 2', `C: ${summary(B.db)}`);
  must(B.db.notices.some((n) => n.includes('rule for yatak was edited')) && B.db.notices.some((n) => n.includes('rule for cocuk-karyolasi was edited')), 'C: no NOTICE for the kept rules');
  const afterC = toObj(await rows(B.db, RULES));
  must(JSON.stringify(afterC.yatak) === JSON.stringify({ guests: ['kirlent', 'yastik'], fraction: 0.5 }), 'C: the admin-edited yatak row was overwritten');
  must(JSON.stringify(afterC['cocuk-karyolasi']) === JSON.stringify({ guests: ['kirlent'], fraction: 0.4 }), 'C: the admin-edited cocuk-karyolasi row was overwritten');
  for (const s of ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer']) must(JSON.stringify(afterC[s]) === JSON.stringify(TO[s]), `C: ${s} not written`);
  log('PASS C1 admin-edited yatak and cocuk-karyolasi are kept with a NOTICE; the other four are written');
  await tx(B.db, inverse);
  const afterInv = toObj(await rows(B.db, RULES));
  must(JSON.stringify(afterInv.yatak) === JSON.stringify({ guests: ['kirlent', 'yastik'], fraction: 0.5 }), 'C: the inverse touched the admin-edited row');
  for (const s of ['kanepe', 'koltuk']) must(JSON.stringify(afterInv[s]) === JSON.stringify(FROM[s]), `C: inverse did not restore ${s}`);
  log('PASS C2 the inverse leaves an admin-edited row alone and restores the written ones');

  // D: fail closed, each rolled back, on a fresh pre-v2 database
  const D = await scratch();
  const dD = deploy(D.name, pre);
  must(dD.status === 0, `D: pre-v2 deploy failed:\n${dD.out.slice(-800)}`);
  const fpD = JSON.stringify((await rows(D.db, FP))[0]);
  const refuse = async (label, mutation, message) => {
    await D.db.query('BEGIN');
    let err = null;
    try { await D.db.query(mutation); await D.db.query('SAVEPOINT s'); await D.db.query(sql); } catch (e) { err = e; }
    await D.db.query('ROLLBACK');
    must(err && err.message === message, `D ${label}: expected "${message}", got "${err && err.message}"`);
    must(JSON.stringify((await rows(D.db, FP))[0]) === fpD, `D ${label}: something stayed applied`);
    log(`PASS D ${label}: raises "${message}"`);
  };
  await refuse('missing bedding leaf', "UPDATE categories SET slug = 'yastik-x' WHERE slug = 'yastik'", 'catalog_soft_host_v2: guest leaf yastik missing');
  await refuse('bedding slug no longer a leaf', "INSERT INTO categories (id, slug, name, parent_id, depth) SELECT 'x-child', 'x-child', 'x', id, depth + 1 FROM categories WHERE slug = 'battaniye'", 'catalog_soft_host_v2: guest leaf battaniye missing');
  await refuse('missing host leaf', "UPDATE categories SET slug = 'cocuk-karyolasi-x' WHERE slug = 'cocuk-karyolasi'", 'catalog_soft_host_v2: host leaf cocuk-karyolasi missing');
  await refuse('host without a rule row', "DELETE FROM category_placement_rules WHERE category_id = (SELECT id FROM categories WHERE slug = 'cocuk-karyolasi')", 'catalog_soft_host_v2: host cocuk-karyolasi has no placement rule');
  log('ALL OK');
}

(async () => {
  let failure = null;
  try { await main(); } catch (e) { failure = e; }
  for (const c of clients) { try { await c.end(); } catch { /* already closed */ } }
  for (const name of created) { try { must(SCRATCH.test(name), 'refusing'); await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); } catch (e) { console.error(`could not drop ${name}: ${e.message}`); } }
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
  if (failure) { console.error(`FAIL ${failure.message}`); process.exit(1); }
})();
