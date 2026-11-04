import { pathToFileURL } from 'node:url';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { mintWallIds, type MintWallId } from '@keyif/scene-engine';

/**
 * CV3-01a §3.3 rule 8: gives rooms saved before wall ids their ids (`document.walls`), one per floor
 * polygon edge, without touching anything else in the document. Idempotent, dry run by default;
 * templates and deleted rooms are skipped. Walks every eligible room in id order, `--batch` rows at a
 * time, so rows it cannot fix never block the rest. A live run needs the owner's go and a backup.
 *
 *   pnpm --filter @keyif/worker wall-ids:backfill [--dry-run | --apply] [--batch N] [--yes]
 */
export interface WallIdsBackfillOptions {
  apply: boolean;
  yes: boolean;
  batch: number;
}
export function parseWallIdsBackfillArgs(args: string[]): WallIdsBackfillOptions {
  const options: WallIdsBackfillOptions = { apply: false, yes: false, batch: 200 };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--apply') options.apply = true;
    else if (arg === '--dry-run') options.apply = false;
    else if (arg === '--yes') options.yes = true;
    else if (arg === '--batch') {
      const value = Number(args[++i]);
      if (!Number.isSafeInteger(value) || value < 1) throw Error(`${arg} needs a positive integer`);
      options.batch = value;
    } else throw Error(`Unknown argument: ${arg}`);
  }
  if (args.includes('--apply') && args.includes('--dry-run'))
    throw Error('Choose --dry-run or --apply');
  return options;
}
export function assertWallIdsBackfillAllowed(options: WallIdsBackfillOptions, nodeEnv?: string) {
  if (nodeEnv === 'production' && options.apply && !options.yes)
    throw Error('Production requires --yes');
}

interface RoomRow {
  id: string;
  document: unknown;
  // Kept as text: the compare-and-set needs the stored value exactly.
  updated_at: string;
}
export interface WallIdsBackfillDb {
  query<T>(sql: string, values: unknown[]): Promise<{ rows: T[]; rowCount: number | null }>;
  end(): Promise<unknown>;
}

const ELIGIBLE = `deleted_at IS NULL AND is_template = false AND NOT (document ? 'walls')`;
export const WALL_IDS_COUNT_SQL = `SELECT count(*)::int AS count FROM rooms WHERE ${ELIGIBLE}`;
/** Keyset paging: `$2` is the last id of the previous batch ('' before the first). */
export const WALL_IDS_SELECT_SQL = `SELECT id, document, updated_at::text AS updated_at FROM rooms
  WHERE ${ELIGIBLE} AND id > $2
  ORDER BY id LIMIT $1`;
/**
 * The same compare-and-set as the API's room writes (`updatedAt`). The timestamp moves by one
 * millisecond, not to now(): an open editor still sees ROOM_CHANGED, but "my rooms" keeps its order.
 */
export const WALL_IDS_UPDATE_SQL = `UPDATE rooms
  SET document = jsonb_set(document, '{walls}', $2::jsonb), updated_at = updated_at + interval '1 millisecond'
  WHERE id = $1 AND updated_at = $3::timestamp AND ${ELIGIBLE}`;

export interface WallIdsBackfillResult {
  /** Eligible rooms when the run started. */
  eligible: number;
  batches: number;
  selected: number;
  updated: number;
  skipped: number;
  invalid: number;
  /** Eligible rooms when the run ended (in a dry run, the same as `eligible` unless others wrote). */
  remaining: number;
}

/** Owner-only operation. Tests supply stubs; importing this module never opens a connection. */
export async function backfillWallIds(
  options: WallIdsBackfillOptions,
  db: WallIdsBackfillDb,
  environment: { databaseUrl: string; nodeEnv?: string },
  print: (message: string) => void = console.log,
  mint?: MintWallId,
): Promise<WallIdsBackfillResult> {
  try {
    assertWallIdsBackfillAllowed(options, environment.nodeEnv);
    const database = new URL(environment.databaseUrl);
    print(`Database ${database.hostname}:${database.port || '5432'}${database.pathname}`);
    const count = async () =>
      (await db.query<{ count: number }>(WALL_IDS_COUNT_SQL, [])).rows[0]?.count ?? 0;
    const eligible = await count();
    let batches = 0;
    let selected = 0;
    let updated = 0;
    let skipped = 0;
    let invalid = 0;
    for (let cursor = ''; ;) {
      const { rows } = await db.query<RoomRow>(WALL_IDS_SELECT_SQL, [options.batch, cursor]);
      if (rows.length === 0) break;
      batches++;
      selected += rows.length;
      cursor = rows[rows.length - 1]!.id;
      for (const row of rows) {
        const parsed = RoomDocumentSchema.safeParse(row.document);
        if (!parsed.success) {
          // A document that no longer parses is left for a person to look at; nothing is written.
          invalid++;
          print(`Invalid document, skipped: ${row.id}`);
          continue;
        }
        if (!options.apply) continue;
        const walls = mintWallIds(parsed.data.floorPolygon.length, mint);
        const result = await db.query(WALL_IDS_UPDATE_SQL, [
          row.id,
          JSON.stringify(walls),
          row.updated_at,
        ]);
        // A room written since the select lost nothing: that write minted its ids, or the next run does.
        if (result.rowCount === 1) updated++;
        else skipped++;
      }
      if (rows.length < options.batch) break;
    }
    const remaining = await count();
    print(
      `${options.apply ? 'Apply' : 'Dry run'}: eligible ${eligible}, batches ${batches} of ${options.batch}, selected ${selected}, updated ${updated}, skipped ${skipped}, invalid ${invalid}, remaining ${remaining}`,
    );
    return { eligible, batches, selected, updated, skipped, invalid, remaining };
  } finally {
    await db.end();
  }
}

async function main() {
  const options = parseWallIdsBackfillArgs(process.argv.slice(2));
  const { config } = await import('./config.js');
  assertWallIdsBackfillAllowed(options, config.NODE_ENV);
  const { Pool } = await import('pg');
  const db = new Pool({ connectionString: config.DATABASE_URL });
  await backfillWallIds(options, db as unknown as WallIdsBackfillDb, {
    databaseUrl: config.DATABASE_URL,
    nodeEnv: config.NODE_ENV,
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
