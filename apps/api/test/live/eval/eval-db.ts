import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { adminUrlFor, assertCurrentDatabase, parseEvalDatabaseUrl } from './db-guard';
import { seedCatalogue } from './seed-catalogue';

/**
 * `pnpm --filter @keyif/api eval:db` - the only way the eval database is created.
 *
 * Reads `AI_EVAL_DATABASE_URL`, refuses unless the database name matches `keyif_ai_eval*` and the host is local, then:
 * DROP DATABASE IF EXISTS / CREATE DATABASE / `prisma migrate deploy` (child process, `DATABASE_URL` set explicitly to the
 * checked URL) / seed from `catalogue.fixture.json`, and finally re-checks `current_database()`. Every other database is out of
 * reach: the URL is the only input and it is validated before the first connection.
 */
const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;

export async function buildEvalDatabase(rawUrl: string | undefined): Promise<{ name: string; products: number; hash: string }> {
  const db = parseEvalDatabaseUrl(rawUrl);

  const admin = new Client({ connectionString: adminUrlFor(db) });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${quote(db.name)} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${quote(db.name)}`);
  } finally {
    await admin.end();
  }

  // The child gets the checked URL explicitly; `prisma.config.ts` loads dotenv, which never overrides a variable that is set.
  const migrate = spawnSync('pnpm', ['--config.verify-deps-before-run=false', 'exec', 'prisma', 'migrate', 'deploy'], {
    cwd: resolve(__dirname, '../../..'), env: { ...process.env, DATABASE_URL: db.url }, encoding: 'utf8',
  });
  if (migrate.status !== 0) throw new Error(`prisma migrate deploy failed (exit ${migrate.status ?? 'signal'})`);

  const seeded = await seedCatalogue(db.url);

  const check = new Client({ connectionString: db.url });
  await check.connect();
  try {
    const current = await check.query<{ current_database: string }>('SELECT current_database() AS current_database');
    assertCurrentDatabase(current.rows[0]?.current_database);
  } finally {
    await check.end();
  }
  return { name: db.name, ...seeded };
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  buildEvalDatabase(process.env.AI_EVAL_DATABASE_URL)
    .then((r) => process.stdout.write(`eval database ${r.name} ready: ${r.products} products, catalogue hash ${r.hash}\n`))
    .catch((error: unknown) => { process.stderr.write(`${error instanceof Error ? error.message : 'failed'}\n`); process.exit(1); });
}
