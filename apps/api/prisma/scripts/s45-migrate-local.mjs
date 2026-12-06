#!/usr/bin/env node
// S4.5 Phase B guarded migration runner (modelled on apps/web/e2e/support/s34-seed.mjs): runs `prisma migrate status` or `migrate deploy`
// ONLY against the isolated local database `keyif_ai_rules`. It refuses any other host or database name. DATABASE_URL must come from the
// environment (run through `node --env-file=<repo .env>`); the value is validated here and handed unchanged to prisma, and is never printed.
//   node --env-file=.env apps/api/prisma/scripts/s45-migrate-local.mjs status|deploy
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const action = process.argv[2];
if (action !== 'status' && action !== 'deploy') throw Error('usage: s45-migrate-local.mjs status|deploy');
let db;
try { db = new URL(process.env.DATABASE_URL ?? ''); } catch { throw Error('DATABASE_URL is missing or not a URL'); }
// Query keys can redirect libpq/prisma elsewhere (host, hostaddr, service, options ...): only `schema` is allowed, and it must be `public`.
const ALLOWED_QUERY_KEYS = new Set(['schema']);
for (const [key, value] of db.searchParams) {
  if (!ALLOWED_QUERY_KEYS.has(key)) throw Error(`Refusing DATABASE_URL query key '${key}' (only: ${[...ALLOWED_QUERY_KEYS].join(', ')})`);
  if (key === 'schema' && value !== 'public') throw Error("Refusing DATABASE_URL schema other than 'public'");
}
// This repo's local Postgres listens on the default 5432 (the one port assumed here; change it deliberately if the local port ever moves).
const port = db.port === '' ? '5432' : db.port;
if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(db.hostname) || db.pathname !== '/keyif_ai_rules' || port !== '5432') {
  throw Error('Unexpected DB (expected a local keyif_ai_rules on port 5432)');
}
console.log(`target: local database ${db.pathname.slice(1)} (host is local); action: migrate ${action}`);
const cwd = fileURLToPath(new URL('../../', import.meta.url));
const r = spawnSync('pnpm', ['exec', 'prisma', 'migrate', action], { cwd, env: { ...process.env }, encoding: 'utf8' });
// prisma never echoes the URL, but be defensive: strip anything shaped like one
const clean = (s) => s.replaceAll(/postgres(ql)?:\/\/\S+/g, 'postgres://<omitted>');
process.stdout.write(clean(r.stdout ?? ''));
process.stderr.write(clean(r.stderr ?? ''));
process.exit(r.status ?? 1);
