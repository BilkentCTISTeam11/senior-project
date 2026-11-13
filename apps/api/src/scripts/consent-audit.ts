import { PrismaPg } from '@prisma/adapter-pg';
import { z } from 'zod';
import { Prisma, PrismaClient } from '../generated/prisma/client';

/**
 * M9-3b (SHOULD 3): READ-ONLY audit to run once before DETECTOR_CONSENT_ENFORCED is switched on for an environment. It lists the
 * accounts that hold object crops or generated 3D models without an active OBJECT_PHOTOS row (crops) or OBJECT_PHOTOS_GEN row
 * (GEN crops and models), i.e. data stored while nothing enforced the consent. It deletes nothing and writes nothing (it opens a
 * read-only session). Purge what it lists with `purge-user` (dry run first), after the owner decides.
 *
 *   consent-audit --expect-database NAME [--list]
 *
 * DATABASE_URL must be set explicitly (no .env file is read). Output is counts; `--list` adds the account ids (operator only).
 */
export interface AuditRow {
  userId: string;
  cropRows: number;
  genCropRows: number;
  roomsWithModels: number;
  hasPhotos: boolean;
  hasGen: boolean;
}
export interface AuditSummary {
  accounts: number;
  cropRows: number;
  genCropRows: number;
  roomsWithModels: number;
}

/** Which accounts need a purge: crops without OBJECT_PHOTOS, or GEN crops / models without OBJECT_PHOTOS_GEN. */
export function needsPurge(rows: readonly AuditRow[]): AuditRow[] {
  return rows.filter((r) => (r.cropRows > 0 && !r.hasPhotos) || ((r.genCropRows > 0 || r.roomsWithModels > 0) && !r.hasGen));
}
export function summarise(rows: readonly AuditRow[]): AuditSummary {
  return rows.reduce<AuditSummary>(
    (s, r) => ({ accounts: s.accounts + 1, cropRows: s.cropRows + r.cropRows, genCropRows: s.genCropRows + r.genCropRows, roomsWithModels: s.roomsWithModels + r.roomsWithModels }),
    { accounts: 0, cropRows: 0, genCropRows: 0, roomsWithModels: 0 },
  );
}

export interface AuditDb {
  currentDatabase(): Promise<string>;
  rows(): Promise<AuditRow[]>;
  close(): Promise<void>;
}

export function openDb(url: string): AuditDb {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  return {
    async currentDatabase() {
      const [row] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
      return row!.db;
    },
    async rows() {
      return prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const found = await tx.$queryRaw<{ user_id: string; crops: bigint; gen_crops: bigint; models: bigint; photos: boolean; gen: boolean }[]>(Prisma.sql`
          WITH owners AS (
            SELECT user_id FROM room_object_crops
            UNION
            SELECT user_id FROM rooms WHERE user_id IS NOT NULL AND jsonb_path_exists(document, '$.capturedObjects[*].generatedModel')
          )
          SELECT o.user_id,
            (SELECT count(*) FROM room_object_crops c WHERE c.user_id = o.user_id) AS crops,
            (SELECT count(*) FROM room_object_crops c WHERE c.user_id = o.user_id AND c.kind = 'GEN') AS gen_crops,
            (SELECT count(*) FROM rooms r WHERE r.user_id = o.user_id AND jsonb_path_exists(r.document, '$.capturedObjects[*].generatedModel')) AS models,
            EXISTS (SELECT 1 FROM user_consents u WHERE u.user_id = o.user_id AND u.type = 'OBJECT_PHOTOS' AND u.withdrawn_at IS NULL) AS photos,
            EXISTS (SELECT 1 FROM user_consents u WHERE u.user_id = o.user_id AND u.type = 'OBJECT_PHOTOS_GEN' AND u.withdrawn_at IS NULL) AS gen
          FROM owners o ORDER BY o.user_id`);
        return found.map((r) => ({ userId: r.user_id, cropRows: Number(r.crops), genCropRows: Number(r.gen_crops), roomsWithModels: Number(r.models), hasPhotos: r.photos, hasGen: r.gen }));
      });
    },
    close: () => prisma.$disconnect(),
  };
}

export class UsageError extends Error {}
const USAGE = 'usage: consent-audit --expect-database NAME [--list]';
export function parseArgs(argv: readonly string[]): { expectDatabase: string; list: boolean } {
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  let list = false;
  let expectDatabase: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--list') list = true;
    else if (arg === '--expect-database') {
      expectDatabase = args[++i];
      if (!expectDatabase || expectDatabase.startsWith('--')) throw new UsageError('--expect-database needs a value');
    } else throw new UsageError(`unknown option ${arg}`);
  }
  if (!expectDatabase) throw new UsageError('--expect-database NAME is required');
  return { expectDatabase, list };
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
  open: (url: string) => AuditDb = openDb,
  out: (line: string) => void = console.log,
  err: (line: string) => void = console.error,
): Promise<number> {
  let args: ReturnType<typeof parseArgs>;
  try {
    args = parseArgs(argv);
  } catch (error) {
    err(`consent-audit: ${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  if (!z.string().min(1).safeParse(env.DATABASE_URL?.trim()).success) {
    err('consent-audit: refused: set DATABASE_URL explicitly in the environment (no .env file is read)');
    return 1;
  }
  const db = open(env.DATABASE_URL!.trim());
  try {
    const database = await db.currentDatabase();
    if (database !== args.expectDatabase) {
      err(`consent-audit: refused: connected to database "${database}", expected "${args.expectDatabase}"`);
      return 1;
    }
    const due = needsPurge(await db.rows());
    const s = summarise(due);
    out(`consent-audit: database ${database}: ${s.accounts} account(s) hold data without the consent: ${s.cropRows} crop rows (${s.genCropRows} GEN), ${s.roomsWithModels} rooms with generated models. Nothing was changed.`);
    if (args.list) for (const r of due) out(`  ${r.userId} crops=${r.cropRows} gen=${r.genCropRows} models=${r.roomsWithModels} photosConsent=${r.hasPhotos} genConsent=${r.hasGen}`);
    return 0;
  } finally {
    await db.close();
  }
}

if (require.main === module) {
  void main().then((code) => process.exit(code));
}
