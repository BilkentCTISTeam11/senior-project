'use strict';
/**
 * The one migration-history rule shared by the reviewed runners (test/run-bootstrap.cjs and the promotion-locks
 * db-check's beforeAll, enforced before any fixture write). Pure and DB-free, so it is unit-tested (src/catalog/migration-history.spec.ts).
 *
 * Rows come from `_prisma_migrations` (migration_name, checksum, finished_at, rolled_back_at). A failed migration that
 * was recovered with `prisma migrate resolve --rolled-back` has rolled_back_at set and is simply ignored; a successful
 * retry is a separate row. Rules:
 *  1. no row may be unfinished AND unresolved (a failed or in-progress apply), whatever its name;
 *  2. every migration directory has exactly one successful (finished, not rolled back) row;
 *  3. that row's checksum equals the SHA-256 of the directory's migration.sql.
 * Applied migrations that have no directory in this checkout are tolerated (other branches); unresolved ones are not.
 *
 * @param {{migration_name: string, checksum: string, finished_at: unknown, rolled_back_at: unknown}[]} rows
 * @param {{name: string, checksum: string}[]} directories
 * @returns {string[]} problems; empty means the history is acceptable
 */
function migrationHistoryProblems(rows, directories) {
  const problems = [];
  for (const row of rows) {
    if (!row.finished_at && !row.rolled_back_at) problems.push(`unresolved failed or in-progress migration row: ${row.migration_name}`);
  }
  for (const dir of directories) {
    const successful = rows.filter((r) => r.migration_name === dir.name && r.finished_at && !r.rolled_back_at);
    if (successful.length === 0) problems.push(`pending migration (no successful row): ${dir.name}`);
    else if (successful.length > 1) problems.push(`duplicate successful rows (${successful.length}): ${dir.name}`);
    else if (successful[0].checksum !== dir.checksum) problems.push(`checksum mismatch: ${dir.name}`);
  }
  return problems;
}

/** Loads the repository migration directories with their SHA-256 checksums. */
function readMigrationDirectories(migrationRoot) {
  const { createHash } = require('node:crypto');
  const { readdirSync, readFileSync } = require('node:fs');
  const { join } = require('node:path');
  return readdirSync(migrationRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^\d/.test(e.name))
    .map((e) => ({ name: e.name, checksum: createHash('sha256').update(readFileSync(join(migrationRoot, e.name, 'migration.sql'))).digest('hex') }));
}

const HISTORY_SQL = 'SELECT migration_name, checksum, finished_at, rolled_back_at, applied_steps_count FROM _prisma_migrations';

module.exports = { migrationHistoryProblems, readMigrationDirectories, HISTORY_SQL };
