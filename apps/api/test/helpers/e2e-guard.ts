import { Client } from 'pg';

/**
 * M9: the e2e suites write real rows and objects, so they run only against an isolated target: a database whose name ends in
 * `_e2e`, a public bucket ending in `-e2e`, a private bucket ending in `-e2e-private`, and Redis DB 12 (set by
 * test/run-e2e-m9.cjs from test/m9-e2e.env). Any other target is refused before a test runs. Pure checks first, then the live
 * `current_database()` (the URL could point through a pooler or alias).
 */
export function e2eTargetProblems(env: NodeJS.ProcessEnv): string[] {
  const problems: string[] = [];
  let database = '';
  try {
    database = new URL(env.DATABASE_URL ?? '').pathname.slice(1);
  } catch {
    problems.push('DATABASE_URL is not a URL');
  }
  if (!database.endsWith('_e2e')) problems.push('DATABASE_URL must name a database ending in _e2e');
  if (!(env.S3_BUCKET ?? '').endsWith('-e2e')) problems.push('S3_BUCKET must end in -e2e');
  if (!(env.S3_PRIVATE_BUCKET ?? '').endsWith('-e2e-private')) problems.push('S3_PRIVATE_BUCKET must end in -e2e-private');
  if (!/\/12$/.test(env.REDIS_URL ?? '')) problems.push('REDIS_URL must use DB 12');
  return problems;
}

/**
 * What a guard scope refuses.
 *  - `global` (every e2e suite): enforced only when the M9 runner sets KEYIF_E2E_REQUIRE_ISOLATED=1, so main's CI (database
 *    `keyif`, buckets `keyif` / `keyif-private` in a throwaway service) and other worktrees are not affected.
 *  - `suite` (a suite that runs an unscoped sweep, e.g. object-data-purge): always enforced, unless CI=true (ephemeral CI services).
 */
export type GuardScope = 'global' | 'suite';
export function e2eGuardProblems(env: NodeJS.ProcessEnv, scope: GuardScope): string[] {
  if (scope === 'global' ? env.KEYIF_E2E_REQUIRE_ISOLATED !== '1' : env.CI === 'true') return [];
  return e2eTargetProblems(env);
}

export async function assertE2eTarget(env: NodeJS.ProcessEnv = process.env, scope: GuardScope = 'global'): Promise<void> {
  const problems = e2eGuardProblems(env, scope);
  const enforced = scope === 'global' ? env.KEYIF_E2E_REQUIRE_ISOLATED === '1' : env.CI !== 'true';
  if (enforced && !problems.length) {
    const db = new Client({ connectionString: env.DATABASE_URL });
    await db.connect();
    try {
      const { rows } = await db.query<{ db: string }>('SELECT current_database() AS db');
      if (!rows[0]!.db.endsWith('_e2e')) problems.push('current_database() does not end in _e2e');
    } finally {
      await db.end();
    }
  }
  if (problems.length) throw new Error(`e2e refused (run: node test/run-e2e-m9.cjs <files>): ${problems.join('; ')}`);
}
