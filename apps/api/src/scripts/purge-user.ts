import { hostname } from 'node:os';
import { PrismaPg } from '@prisma/adapter-pg';
import { z } from 'zod';
import { type DetectorAccountGate } from '../capture/detector-account-gate';
import { purgeDetectionSummaries } from '../capture/room-match/surface-purge';
import { GeneratedModelsPurge, redact } from '../capture/generated-models-purge';
import { ObjectCropsService } from '../capture/object-crops.service';
import { privateBucketCredentials, privateStorageProblems, type PrivateS3Options } from '../config/private-storage.config';
import { type AppConfigService } from '../config/app-config.service';
import { Prisma, PrismaClient } from '../generated/prisma/client';
import { type PrismaService } from '../prisma/prisma.service';
import { PrivateStorageService } from '../storage/private-storage.service';
import { StorageService } from '../storage/storage.service';

/**
 * M9-3W: the operator's purge of one account's object data on the server: every object crop (private bucket + rows) and every
 * generated 3D model (GLB in the asset bucket + `generatedModel` fields), plus the stored detection summaries (`rooms.detection_summary`) and their copies
 * (`room_match_runs.proposal.surface`, the `s-` keys of `room_match_design_state.entries`), or those of one room.
 *
 *   purge-user --user <userId> [--room <roomId>] --expect-database NAME --expect-bucket NAME --expect-private-bucket NAME
 *              [--allow-remote] [--yes]
 *
 * Same guard pattern as crops-purge: no .env file is read (DATABASE_URL, S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID,
 * S3_SECRET_ACCESS_KEY, S3_PRIVATE_BUCKET are set explicitly), `--expect-database` is compared with current_database(),
 * `--expect-bucket` / `--expect-private-bucket` with the bucket names from the environment, and an S3_ENDPOINT that is not this
 * machine is refused unless `--allow-remote` is given (live R2). Without `--yes` it is a dry run that deletes nothing. Output is counts only. Idempotent: run it again after `pending`.
 * Exit codes: 0 done or dry run, 1 refused, failed or pending (something could not be deleted; run again), 2 usage.
 * It does not touch the operator's own copies (tools/m9-match data, fal.ai): see docs/tasks/mobile/M9-3W-purge-runbook.md.
 */
export interface CliArgs {
  userId: string;
  roomId?: string;
  yes: boolean;
  expectDatabase: string;
  expectBucket: string;
  expectPrivateBucket: string;
  allowRemote: boolean;
}

export class UsageError extends Error {}
const USAGE = 'usage: purge-user --user <userId> [--room <roomId>] --expect-database NAME --expect-bucket NAME --expect-private-bucket NAME [--allow-remote] [--yes]';
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

export function parseArgs(argv: readonly string[]): CliArgs {
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  let yes = false;
  let allowRemote = false;
  const values: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--yes') yes = true;
    else if (arg === '--allow-remote') allowRemote = true;
    else if (['--user', '--room', '--expect-database', '--expect-bucket', '--expect-private-bucket'].includes(arg)) {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new UsageError(`${arg} needs a value`);
      values[arg] = value;
    } else throw new UsageError(arg === '--help' || arg === '-h' ? 'help' : `unknown option ${arg}`);
  }
  if (!values['--user']) throw new UsageError('--user <userId> is required');
  if (!values['--expect-database']) throw new UsageError('--expect-database NAME is required');
  if (!values['--expect-bucket']) throw new UsageError('--expect-bucket NAME is required');
  if (!values['--expect-private-bucket']) throw new UsageError('--expect-private-bucket NAME is required');
  if (!uuid.safeParse(values['--user']).success) throw new UsageError('--user must be a lower-case UUID');
  if (values['--room'] !== undefined && !uuid.safeParse(values['--room']).success) throw new UsageError('--room must be a lower-case UUID');
  return {
    userId: values['--user'], roomId: values['--room'], yes, expectDatabase: values['--expect-database'],
    expectBucket: values['--expect-bucket'], expectPrivateBucket: values['--expect-private-bucket'], allowRemote,
  };
}

export interface PurgeDb {
  currentDatabase(): Promise<string>;
  /** The account exists (deleted or not) and, with `roomId`, owns that room. */
  owns(userId: string, roomId?: string): Promise<boolean>;
  counts(userId: string, roomId?: string): Promise<{ cropRows: number; roomsWithModels: number; summaries: number; surfaceRuns: number }>;
  /** Review N7: null the summaries and strip their copies from the proposals and the review answers (one transaction). */
  purgeSummaries(userId: string, roomId?: string): Promise<void>;
  close(): Promise<void>;
}
export type PurgeService = Pick<ObjectCropsService, 'purgeObjectData'>;
export interface Deps {
  open: (url: string, target: Target) => { db: PurgeDb; service: PurgeService };
  out: (line: string) => void;
  err: (line: string) => void;
}
export interface Target {
  url: string;
  asset: { endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string; forcePathStyle: boolean };
  private: PrivateS3Options;
}

export const defaultDeps: Deps = {
  open(url, target) {
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const asset = new StorageService({ s3: { ...target.asset, publicUrl: 'http://localhost/unused' }, corsOrigins: [], assetCorsOrigins: [] } as unknown as AppConfigService);
    const service = new ObjectCropsService(
      prisma as unknown as PrismaService,
      null as unknown as DetectorAccountGate, // an operator tool: no account gate
      new PrivateStorageService(target.private),
      new GeneratedModelsPurge(prisma as unknown as PrismaService, asset),
    );
    const db: PurgeDb = {
      async currentDatabase() {
        const [row] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
        return row!.db;
      },
      async owns(userId, roomId) {
        if (roomId) return (await prisma.room.count({ where: { id: roomId, userId } })) === 1;
        return (await prisma.user.count({ where: { id: userId } })) === 1;
      },
      async counts(userId, roomId) {
        const cropRows = await prisma.roomObjectCrop.count({ where: { userId, ...(roomId ? { roomId } : {}) } });
        const scope = roomId ? Prisma.sql`AND id = ${roomId}` : Prisma.empty;
        const rows = await prisma.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM rooms WHERE user_id = ${userId} ${scope}
          AND jsonb_path_exists(document, '$.capturedObjects[*].generatedModel')`);
        const summaries = await prisma.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM rooms WHERE user_id = ${userId} ${scope} AND detection_summary IS NOT NULL`);
        const runScope = roomId ? Prisma.sql`AND room_id = ${roomId}` : Prisma.empty;
        const runs = await prisma.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM room_match_runs WHERE user_id = ${userId} ${runScope} AND proposal -> 'surface' IS NOT NULL`);
        return { cropRows, roomsWithModels: Number(rows[0]?.n ?? 0), summaries: Number(summaries[0]?.n ?? 0), surfaceRuns: Number(runs[0]?.n ?? 0) };
      },
      purgeSummaries: (userId, roomId) => prisma.$transaction((tx) => purgeDetectionSummaries(tx, userId, roomId)),
      close: () => prisma.$disconnect(),
    };
    return { db, service };
  },
  out: (line) => console.log(line),
  err: (line) => console.error(line),
};

/** This machine: localhost, a loopback address or the machine's own host name (the dev MinIO). Anything else is remote (R2). */
export function isLocalEndpoint(endpoint: string): boolean {
  let host: string;
  try {
    host = new URL(endpoint).hostname.toLowerCase();
  } catch {
    return false;
  }
  const own = hostname().toLowerCase();
  return host === 'localhost' || host === '::1' || host === '[::1]' || /^127\./.test(host) || host === own;
}

export function resolveTarget(env: NodeJS.ProcessEnv): Target | { refusal: string } {
  const missing = ['DATABASE_URL', 'S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_PRIVATE_BUCKET'].filter((name) => !env[name]?.trim());
  if (missing.length) return { refusal: `set ${missing.join(', ')} explicitly in the environment (no .env file is read)` };
  const problems = privateStorageProblems(env);
  if (problems.length) return { refusal: problems.map((p) => `${p.path}: ${p.message}`).join('; ') };
  const endpoint = env.S3_ENDPOINT!.trim();
  const region = env.S3_REGION?.trim() || 'auto';
  const forcePathStyle = !['false', '0'].includes(env.S3_FORCE_PATH_STYLE?.trim() ?? '');
  return {
    url: env.DATABASE_URL!.trim(),
    asset: { endpoint, region, forcePathStyle, bucket: env.S3_BUCKET!.trim(), accessKeyId: env.S3_ACCESS_KEY_ID!.trim(), secretAccessKey: env.S3_SECRET_ACCESS_KEY!.trim() },
    private: { ...privateBucketCredentials(env)!, endpoint, region, forcePathStyle, production: env.NODE_ENV === 'production' },
  };
}

export async function main(argv: readonly string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env, deps: Deps = defaultDeps): Promise<number> {
  const { out, err } = deps;
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    err(`purge-user: ${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  const target = resolveTarget(env);
  if ('refusal' in target) {
    err(`purge-user: refused: ${target.refusal}`);
    return 1;
  }
  if (target.asset.bucket !== args.expectBucket || target.private.bucket !== args.expectPrivateBucket) {
    err(`purge-user: refused: the buckets in the environment ("${target.asset.bucket}", "${target.private.bucket}") are not the expected ones`);
    return 1;
  }
  if (!args.allowRemote && !isLocalEndpoint(target.asset.endpoint)) {
    err('purge-user: refused: S3_ENDPOINT is not this machine; add --allow-remote only for a live purge the owner approved');
    return 1;
  }
  const { db, service } = deps.open(target.url, target);
  try {
    const database = await db.currentDatabase();
    if (database !== args.expectDatabase) {
      err(`purge-user: refused: connected to database "${database}", expected "${args.expectDatabase}"`);
      return 1;
    }
    out(`purge-user: database current_database=${database} asset bucket ${target.asset.bucket} private bucket ${target.private.bucket}`);
    if (!(await db.owns(args.userId, args.roomId))) {
      err(`purge-user: refused: ${args.roomId ? 'room not found for that account' : 'account not found'}`);
      return 1;
    }
    const before = await db.counts(args.userId, args.roomId);
    out(`plan: ${before.cropRows} crop rows, ${before.roomsWithModels} rooms with generated models, ${before.summaries} detection summaries and ${before.surfaceRuns} match runs with surface rows, ${args.roomId ? 'one room' : 'whole account'}`);
    if (!args.yes) {
      out('dry run: nothing deleted; run again with --yes to apply');
      return 0;
    }
    await db.purgeSummaries(args.userId, args.roomId); // database only, idempotent; before the object purge so a `pending` retry never leaves it behind
    const result = await service.purgeObjectData(args.userId, args.roomId);
    const g = result.generated;
    out(`${result.purge}: ${result.crops} crop rows removed; models: ${g.objects} objects deleted, ${g.cleared} fields cleared, ${g.kept} kept, ${g.failed} failed`);
    if (result.purge === 'pending') err('purge-user: something could not be deleted; the leftovers are kept as retry markers, run again or wait for the sweep');
    return result.purge === 'done' ? 0 : 1;
  } catch (error) {
    err(`purge-user: failed: ${redact((error as Error).message)}`);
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
