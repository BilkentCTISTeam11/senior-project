import { pathToFileURL } from 'node:url';
import type { Queue } from 'bullmq';
import {
  ROOM_CAPTURE_JOB_OPTIONS,
  ROOM_CAPTURE_QUEUE,
  type ValidateRoomCaptureJob,
} from '@keyif/jobs';
import { freshCaptureRoomIds } from './room-capture.js';

export interface BackfillOptions {
  apply: boolean;
  yes: boolean;
  limit: number;
  rulesVersion?: number;
}
export function parseBackfillArgs(args: string[]): BackfillOptions {
  const options: BackfillOptions = { apply: false, yes: false, limit: 200 };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--apply') options.apply = true;
    else if (arg === '--dry-run') options.apply = false;
    else if (arg === '--yes') options.yes = true;
    else if (arg === '--limit' || arg === '--rules-version') {
      const value = Number(args[++i]);
      if (!Number.isSafeInteger(value) || value < 1) throw Error(`${arg} needs a positive integer`);
      if (arg === '--limit') options.limit = value;
      else options.rulesVersion = value;
    } else throw Error(`Unknown argument: ${arg}`);
  }
  if (args.includes('--apply') && args.includes('--dry-run'))
    throw Error('Choose --dry-run or --apply');
  return options;
}
interface BackfillDb {
  query(sql: string, values: number[]): Promise<{ rows: { id: string }[] }>;
  end(): Promise<unknown>;
}
type BackfillQueue = Pick<Queue<ValidateRoomCaptureJob>, 'getJobs' | 'getJob' | 'addBulk' | 'close'>;
export function assertBackfillAllowed(options: BackfillOptions, nodeEnv?: string) {
  if (nodeEnv === 'production' && options.apply && !options.yes) throw Error('Production requires --yes');
}

/** Owner-only operation. Tests supply stubs; importing this module never opens a connection. */
export async function backfillRoomCaptures(
  options: BackfillOptions,
  db: BackfillDb,
  queue: BackfillQueue,
  environment: { databaseUrl: string; redisUrl: string; nodeEnv?: string },
  print: (message: string) => void = console.log,
): Promise<{ selected: number; skipped: number; enqueued: number }> {
  try {
    assertBackfillAllowed(options, environment.nodeEnv);
    const database = new URL(environment.databaseUrl);
    const redis = new URL(environment.redisUrl);
    print(
      `Database ${database.hostname}:${database.port || '5432'}${database.pathname}; Redis ${redis.hostname}:${redis.port || '6379'} db ${redis.pathname.slice(1) || '0'}`,
    );
    const predicate =
      options.rulesVersion === undefined
        ? 'capture_status IS NULL'
        : `capture_status <> 'PENDING' AND (CASE WHEN capture_report->>'rulesVersion' ~ '^[0-9]{1,9}$' THEN (capture_report->>'rulesVersion')::int ELSE 0 END) < $2`;
    const { rows } = await db.query(
      `SELECT id FROM rooms WHERE source = 'CAPTURE' AND deleted_at IS NULL AND ${predicate} ORDER BY id LIMIT $1`,
      options.rulesVersion === undefined ? [options.limit] : [options.limit, options.rulesVersion],
    );
    const fresh = await freshCaptureRoomIds(queue);
    const eligible: { id: string }[] = [];
    let skipped = 0;
    for (const row of rows) {
      if (fresh.has(row.id)) { skipped++; continue; }
      const previous = await queue.getJob(`room-capture-backfill-${row.id}`);
      if (previous) {
        const state = await previous.getState();
        if (state !== 'completed' && state !== 'failed') { skipped++; continue; }
        if (options.apply) await previous.remove();
      }
      eligible.push(row);
    }
    let enqueued = 0;
    print(
      `${options.apply ? 'Apply' : 'Dry run'}: selected ${rows.length}, fresh jobs ${skipped}, eligible ${eligible.length}, limit ${options.limit}`,
    );
    if (options.apply) {
      for (let start = 0; start < eligible.length; start += 50) {
        const added = await queue.addBulk(
          eligible.slice(start, start + 50).map(({ id }) => ({
            name: 'validate-room-capture',
            data: { type: 'validate-room-capture' as const, roomId: id },
            // Live jobs have no priority and run ahead of these low-priority jobs.
            opts: {
              ...ROOM_CAPTURE_JOB_OPTIONS,
              priority: 10,
              jobId: `room-capture-backfill-${id}`,
            },
          })),
        );
        enqueued += added.length;
        skipped += Math.max(0, Math.min(50, eligible.length - start) - added.length);
      }
    }
    print(`Result: selected ${rows.length}, enqueued ${enqueued}, skipped ${skipped}`);
    return { selected: rows.length, skipped, enqueued };
  } finally {
    await Promise.allSettled([queue.close(), db.end()]);
  }
}

async function main() {
  const options = parseBackfillArgs(process.argv.slice(2));
  const { config } = await import('./config.js');
  assertBackfillAllowed(options, config.NODE_ENV);
  const { Pool } = await import('pg');
  const { Queue } = await import('bullmq');
  const db = new Pool({ connectionString: config.DATABASE_URL });
  const redis = new URL(config.REDIS_URL);
  const queue = new Queue<ValidateRoomCaptureJob>(ROOM_CAPTURE_QUEUE, {
    connection: {
      host: redis.hostname,
      port: Number(redis.port || 6379),
      username: decodeURIComponent(redis.username) || undefined,
      password: decodeURIComponent(redis.password) || undefined,
      db: Number(redis.pathname.slice(1) || 0),
      ...(redis.protocol === 'rediss:' ? { tls: {} } : {}),
    },
  });
  await backfillRoomCaptures(options, db, queue, {
    databaseUrl: config.DATABASE_URL,
    redisUrl: config.REDIS_URL,
    nodeEnv: config.NODE_ENV,
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
