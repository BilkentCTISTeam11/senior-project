import { PrismaPg } from '@prisma/adapter-pg';
import { z } from 'zod';
import { CROP_RETENTION_DAYS } from '../capture/object-crops';
import { ObjectCropsService } from '../capture/object-crops.service';
import { privateBucketCredentials, privateStorageProblems, type PrivateS3Options } from '../config/private-storage.config';
import { PrismaClient } from '../generated/prisma/client';
import { type PrismaService } from '../prisma/prisma.service';
import { type DetectorAccountGate } from '../capture/detector-account-gate';
import { PrivateStorageService } from '../storage/private-storage.service';

/**
 * M9-1b3 §C2: purges object crops (test accounts, CON-12 exception) from the private bucket and `room_object_crops`.
 *
 *   crops-purge --room <roomId> | --all | --sweep --expect-database NAME [--yes]
 *
 * Local: `pnpm --filter @keyif/api crops:purge -- --sweep --expect-database keyif_m9`. Same guard pattern as detector-register:
 * no .env file is loaded (DATABASE_URL, S3_ENDPOINT, S3_PRIVATE_BUCKET and the private token are set explicitly), `--expect-database`
 * is required and is compared with current_database() (any other database is refused), and without `--yes` it is a dry run that writes and deletes nothing.
 *   --room   every crop of one room (objects under its prefix, then rows)
 *   --all    every crop of every account
 *   --sweep  the retention sweep: older than 30 days, deleted rooms or accounts, accounts without ROOM_DETECTOR
 * Exit codes: 0 done or dry run, 1 refused or failed, 2 usage.
 */
export type CliArgs = { mode: 'room'; roomId: string; yes: boolean; expectDatabase: string } | { mode: 'all' | 'sweep'; yes: boolean; expectDatabase: string };

export class UsageError extends Error {}
const USAGE = 'usage: crops-purge --room <roomId> | --all | --sweep --expect-database NAME [--yes]';

export function parseArgs(argv: readonly string[]): CliArgs {
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  let yes = false;
  let expectDatabase: string | undefined;
  let room: string | undefined;
  const modes: ('all' | 'sweep')[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--yes') yes = true;
    else if (arg === '--all') modes.push('all');
    else if (arg === '--sweep') modes.push('sweep');
    else if (arg === '--room' || arg === '--expect-database') {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new UsageError(`${arg} needs a value`);
      if (arg === '--room') room = value;
      else expectDatabase = value;
    } else throw new UsageError(arg === '--help' || arg === '-h' ? 'help' : `unknown option ${arg}`);
  }
  if (modes.length + (room ? 1 : 0) !== 1) throw new UsageError('give exactly one of --room <roomId>, --all, --sweep');
  if (!expectDatabase) throw new UsageError('--expect-database NAME is required');
  if (room) {
    if (!z.string().uuid().safeParse(room).success) throw new UsageError('--room must be a UUID');
    return { mode: 'room', roomId: room, yes, expectDatabase };
  }
  return { mode: modes[0]!, yes, expectDatabase };
}

/** What the CLI needs from a database (Prisma in production; a fake in the unit tests). */
export interface CropsDb {
  currentDatabase(): Promise<string>;
  roomOwner(roomId: string): Promise<string | null>;
  countRows(): Promise<number>;
  countRowsOfRoom(roomId: string): Promise<number>;
  close(): Promise<void>;
}
export type PurgeService = Pick<ObjectCropsService, 'purgeRoom' | 'purgeAll' | 'sweep'>;

export interface Deps {
  open: (url: string, storage: PrivateS3Options) => { db: CropsDb; service: PurgeService };
  out: (line: string) => void;
  err: (line: string) => void;
}

export const defaultDeps: Deps = {
  open(url, options) {
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const storage = new PrivateStorageService(options);
    // Only the crop table and the bucket are used; the account gate is not (this is an operator tool).
    const service = new ObjectCropsService(prisma as unknown as PrismaService, null as unknown as DetectorAccountGate, storage);
    const db: CropsDb = {
      async currentDatabase() {
        const [row] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
        return row!.db;
      },
      roomOwner: async (roomId) => (await prisma.room.findUnique({ where: { id: roomId }, select: { userId: true } }))?.userId ?? null,
      countRows: () => prisma.roomObjectCrop.count(),
      countRowsOfRoom: (roomId) => prisma.roomObjectCrop.count({ where: { roomId } }),
      close: () => prisma.$disconnect(),
    };
    return { db, service };
  },
  out: (line) => console.log(line),
  err: (line) => console.error(line),
};

export function resolveTarget(env: NodeJS.ProcessEnv): { url: string; storage: PrivateS3Options } | { refusal: string } {
  const missing = ['DATABASE_URL', 'S3_ENDPOINT', 'S3_PRIVATE_BUCKET'].filter((name) => !env[name]?.trim());
  if (missing.length) return { refusal: `set ${missing.join(', ')} explicitly in the environment (no .env file is read)` };
  const problems = privateStorageProblems(env);
  if (problems.length) return { refusal: problems.map((p) => `${p.path}: ${p.message}`).join('; ') };
  const credentials = privateBucketCredentials(env)!;
  return {
    url: env.DATABASE_URL!.trim(),
    storage: {
      ...credentials,
      endpoint: env.S3_ENDPOINT!.trim(),
      region: env.S3_REGION?.trim() || 'auto',
      forcePathStyle: !['false', '0'].includes(env.S3_FORCE_PATH_STYLE?.trim() ?? ''),
      production: env.NODE_ENV === 'production',
    },
  };
}

export async function main(argv: readonly string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env, deps: Deps = defaultDeps): Promise<number> {
  const { out, err } = deps;
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    err(`crops-purge: ${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  const target = resolveTarget(env);
  if ('refusal' in target) {
    err(`crops-purge: refused: ${target.refusal}`);
    return 1;
  }
  const { db, service } = deps.open(target.url, target.storage);
  try {
    const database = await db.currentDatabase();
    if (database !== args.expectDatabase) {
      err(`crops-purge: refused: connected to database "${database}", expected "${args.expectDatabase}"`);
      return 1;
    }
    out(`crops-purge: database current_database=${database} private bucket ${target.storage.bucket}`);
    let userId: string | null = null;
    if (args.mode === 'room') {
      userId = await db.roomOwner(args.roomId);
      if (!userId) {
        err(`crops-purge: refused: room ${args.roomId} not found`);
        return 1;
      }
      out(`plan: delete the ${await db.countRowsOfRoom(args.roomId)} crop rows of room ${args.roomId} and every object under its prefix`);
    } else if (args.mode === 'all') {
      out(`plan: delete all ${await db.countRows()} crop rows and every crop object in the bucket`);
    } else {
      out(`plan: retention sweep (older than ${CROP_RETENTION_DAYS} days, deleted rooms or accounts, accounts without ROOM_DETECTOR); ${await db.countRows()} rows in total`);
    }
    if (!args.yes) {
      out('dry run: nothing deleted; run again with --yes to apply');
      return 0;
    }
    if (args.mode === 'sweep') {
      const { removed, failed } = await service.sweep();
      out(`done: ${removed} crop rows removed, ${failed} kept because their object could not be deleted`);
      return failed ? 1 : 0;
    }
    const removed = args.mode === 'room' ? await service.purgeRoom(userId!, args.roomId) : await service.purgeAll();
    out(`done: ${removed} crop rows removed`);
    return 0;
  } catch (error) {
    err(`crops-purge: failed: ${(error as Error).message}`);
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
