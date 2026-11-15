import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';

/**
 * The REAL matcher role of infra/matcher-db-role.sql, created in the isolated e2e cluster under a test-only name (a role is cluster-level, so the name must never be
 * `keyif_matcher`, which could be somebody's live role) and dropped again. The file is applied exactly as an operator would (psql, one session, ON_ERROR_STOP), with
 * the role name substituted textually; a test that needs the role FAILS when it cannot be created (never skips).
 */
export const MATCHER_E2E_ROLE = 'keyif_matcher_e2e';
const SQL_FILE = resolve(__dirname, '../../../../infra/matcher-db-role.sql');

function psqlCommand(): { cmd: string; args: string[] } {
  const local = spawnSync('psql', ['--version'], { encoding: 'utf8' });
  if (local.status === 0) return { cmd: 'psql', args: [] };
  // No local client: the Postgres container of the dev stack (the one publishing 5432), reached through docker.
  const name = process.env.KEYIF_PSQL_CONTAINER ?? spawnSync('docker', ['ps', '--filter', 'publish=5432', '--format', '{{.Names}}'], { encoding: 'utf8' }).stdout.split('\n')[0]?.trim();
  if (!name) throw new Error('matcher role: neither psql nor a Postgres container publishing 5432 was found (set KEYIF_PSQL_CONTAINER)');
  return { cmd: 'docker', args: ['exec', '-i', name, 'psql'] };
}

/** Drops anything the role holds in THIS database and the role itself (idempotent: also clears a crashed earlier run). */
export async function dropMatcherRole(admin: pg.Pool): Promise<void> {
  const exists = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [MATCHER_E2E_ROLE]);
  if (!exists.rowCount) return;
  await admin.query(`DROP OWNED BY ${MATCHER_E2E_ROLE}`);
  await admin.query(`DROP ROLE ${MATCHER_E2E_ROLE}`);
}

/** Creates the role from the real file and returns a pool that logs in AS it (its own `ALTER ROLE ... SET statement_timeout` and CONNECTION LIMIT apply). */
export async function createMatcherRole(admin: pg.Pool, databaseUrl: string): Promise<{ pool: pg.Pool; password: string }> {
  const url = new URL(databaseUrl);
  const dbname = url.pathname.slice(1);
  if (!dbname.endsWith('_e2e') || !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('matcher role: refusing a database that is not a local *_e2e one');
  await dropMatcherRole(admin);
  const password = randomBytes(12).toString('hex');
  const sql = readFileSync(SQL_FILE, 'utf8').replace(/\bkeyif_matcher\b/g, MATCHER_E2E_ROLE);
  if (!sql.includes(MATCHER_E2E_ROLE)) throw new Error('matcher role: the SQL file no longer names keyif_matcher');
  const { cmd, args } = psqlCommand();
  // Inside docker the client reaches the server on its own socket, so connect as the admin user without a host; the password goes in as a psql variable, never in argv of a shared host.
  const isDocker = cmd === 'docker';
  const conn = isDocker ? ['-U', decodeURIComponent(url.username), '-d', dbname] : [databaseUrl.replace(/\?.*$/, '')];
  const run = spawnSync(cmd, [...args, ...conn, '-v', 'ON_ERROR_STOP=1', '-v', `dbname=${dbname}`, '-v', `matcher_password=${password}`, '-f', '-'], {
    input: sql, encoding: 'utf8', env: { ...process.env, PGPASSWORD: decodeURIComponent(url.password) },
  });
  if (run.status !== 0) throw new Error(`matcher role: applying infra/matcher-db-role.sql failed (${run.status}): ${run.stderr.slice(0, 600)}`);
  const login = new URL(databaseUrl);
  login.username = MATCHER_E2E_ROLE;
  login.password = password;
  return { pool: new pg.Pool({ connectionString: login.toString(), max: 2 }), password };
}
