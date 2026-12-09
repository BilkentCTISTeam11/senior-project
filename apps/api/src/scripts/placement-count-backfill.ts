import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from '../generated/prisma/client';
import { recount, roomDocumentOf, writePlacementCount } from '../rooms/placement-count';

/**
 * S6-3 (docs/tasks/plans/S6-00-plans-credits.md §4.5, §5 deploy runbook): sets `designs.placement_count` to the exact counted placements
 * of every live design. The migration backfilled it from `item_count` (an approximation: exempt default spots and matcher items count
 * there, a kitchen run's modules too); this replaces that with `countedPlacements(scene, effectiveRoom(room, scene))`. Idempotent.
 *
 *   placement-count-backfill --expect-database NAME [--apply] [--user <userId>]
 *
 * Same guard pattern as crops-purge: no .env file is read (DATABASE_URL is set explicitly), `--expect-database` is required and compared
 * with current_database(), and without `--apply` it is a dry run that writes nothing. A write touches only `placement_count`, compare-and-set
 * on the version it counted (never `version` or `updated_at`, so the editor's autosave compare-and-set is untouched; a save in between
 * wrote its own exact count and wins). A design whose scene or room does not parse is left as it is and reported.
 * Exit codes: 0 done or dry run, 1 refused or failed, 2 usage.
 */
export interface CliArgs { expectDatabase: string; apply: boolean; userId: string | null }
export class UsageError extends Error {}
const USAGE = 'usage: placement-count-backfill --expect-database NAME [--apply] [--user <userId>]';
const BATCH = 200;

export function parseArgs(argv: readonly string[]): CliArgs {
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  let expectDatabase: string | undefined;
  let userId: string | null = null;
  let apply = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--apply') apply = true;
    else if (arg === '--expect-database' || arg === '--user') {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new UsageError(`${arg} needs a value`);
      if (arg === '--user') userId = value;
      else expectDatabase = value;
    } else throw new UsageError(arg === '--help' || arg === '-h' ? 'help' : `unknown option ${arg}`);
  }
  if (!expectDatabase) throw new UsageError('--expect-database NAME is required');
  return { expectDatabase, apply, userId };
}

export interface BackfillResult { scanned: number; stale: number; written: number; skipped: number }

/**
 * The pass itself, on any Prisma client (the CLI's own; the e2e suite's). Pages through the live designs by id; for each, the exact count
 * against its room's stored document; a differing row is counted as stale and, with `apply`, written (column-only compare-and-set).
 */
export async function backfillPlacementCounts(
  db: Prisma.TransactionClient,
  options: { apply: boolean; userId?: string | null },
): Promise<BackfillResult> {
  const result: BackfillResult = { scanned: 0, stale: 0, written: 0, skipped: 0 };
  let cursor: string | undefined;
  for (;;) {
    const rows = await db.design.findMany({
      where: { deletedAt: null, ...(options.userId ? { userId: options.userId } : {}), ...(cursor ? { id: { gt: cursor } } : {}) },
      select: { id: true, version: true, placementCount: true, scene: true, room: { select: { document: true } } },
      orderBy: { id: 'asc' },
      take: BATCH,
    });
    if (rows.length === 0) return result;
    cursor = rows[rows.length - 1]!.id;
    for (const row of rows) {
      result.scanned++;
      const room = roomDocumentOf(row.room.document);
      const count = room ? recount(row, room) : null;
      if (count === null) {
        result.skipped++;
        continue;
      }
      if (count === row.placementCount) continue;
      result.stale++;
      if (options.apply && (await writePlacementCount(db, row, count))) result.written++;
    }
  }
}

export interface BackfillDb {
  currentDatabase(): Promise<string>;
  run(options: { apply: boolean; userId: string | null }): Promise<BackfillResult>;
  close(): Promise<void>;
}

export function openDb(url: string): BackfillDb {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  return {
    async currentDatabase() {
      const [row] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
      return row!.db;
    },
    run: (options) => backfillPlacementCounts(prisma as unknown as Prisma.TransactionClient, options),
    close: () => prisma.$disconnect(),
  };
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
  open: (url: string) => BackfillDb = openDb,
  out: (line: string) => void = (line) => console.log(line),
  err: (line: string) => void = (line) => console.error(line),
): Promise<number> {
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    err(`placement-count-backfill: ${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  const url = env.DATABASE_URL?.trim();
  if (!url) {
    err('placement-count-backfill: refused: set DATABASE_URL explicitly in the environment (no .env file is read)');
    return 1;
  }
  const db = open(url);
  try {
    const database = await db.currentDatabase();
    if (database !== args.expectDatabase) {
      err(`placement-count-backfill: refused: connected to database "${database}", expected "${args.expectDatabase}"`);
      return 1;
    }
    const r = await db.run({ apply: args.apply, userId: args.userId });
    out(`placement-count-backfill: database ${database}${args.userId ? ` user ${args.userId}` : ''}: ${r.scanned} live designs, ${r.stale} with a stale placement_count, ${r.skipped} skipped (scene or room does not parse)`);
    out(args.apply ? `done: ${r.written} rows written (${r.stale - r.written} changed by a save meanwhile and left to it)` : 'dry run: nothing written; run again with --apply to write');
    return 0;
  } catch (error) {
    err(`placement-count-backfill: failed: ${(error as Error).message}`);
    return 1;
  } finally {
    await db.close();
  }
}

if (require.main === module) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
