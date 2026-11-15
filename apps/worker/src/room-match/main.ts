import { MATCHER_EMBEDDING, MATCHER_VERSION, ROOM_MATCH_QUEUE, ROOM_MATCH_SWEEP_MS, type RoomMatchJob } from '@keyif/jobs';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import pg from 'pg';
import pino from 'pino';
import { withTimeout } from '../timeout.js';
import { loadMatcherConfig } from './config.js';
import { makeCatalogueReader } from './catalogue.js';
import { createCropReader } from './crop-reader.js';
import { runMatch } from './engine.js';
import { databaseRoleProblem, detectionSummaryGrantMissing, gateFunctionsMissing, openingSpecGrantMissing, thresholdConfigGrantMissing } from './role-check.js';
import { markExhausted, processMatchJob } from './run.js';
import { backfillRoomsWithoutRun, rerunAfterVersionBump, sweepStuckRuns } from './sweep.js';
import type { ImageEmbedder } from './vectors.js';

/**
 * The `matcher` process (M9-4 §3.1): the `room-match` queue consumer, concurrency 1, in its own container with its own database role, its own
 * read-only bucket key and none of the other services' secrets. It imports nothing of the asset worker (no `../config`, `../db`,
 * `../storage`: eslint enforces it). ROOM_MATCH_ENABLED off (the default): it idles and touches neither Redis nor the database.
 */
const RUN_DEADLINE_MS = 110_000;
const config = loadMatcherConfig(process.env);
const log = pino({
  level: config.LOG_LEVEL,
  transport: config.NODE_ENV === 'production' ? undefined : { target: 'pino-pretty', options: { singleLine: true, colorize: true } },
});

if (!config.ROOM_MATCH_ENABLED) {
  log.info('ROOM_MATCH_ENABLED is off: the matcher idles and consumes nothing');
  const idle = setInterval(() => undefined, 3_600_000);
  const stop = () => { clearInterval(idle); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} else {
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 3, connectionTimeoutMillis: 5_000, query_timeout: 30_000, idleTimeoutMillis: 60_000 });
  // A database restart emits 'error' on an idle client; unhandled it would crash the process.
  pool.on('error', () => log.error('matcher database connection failure'));
  const problem = await databaseRoleProblem(pool);
  if (problem) {
    log.error(`matcher refuses to start: ${problem}`);
    await pool.end().catch(() => undefined);
    process.exit(1);
  }
  if (await openingSpecGrantMissing(pool)) log.warn('matcher role cannot read product_opening_specs: runs carry no door/window proposals until infra/matcher-db-role.sql is re-applied');
  if (await gateFunctionsMissing(pool)) log.error({ gateFunctionsMissing: true }, 'matcher role cannot call matcher_room_allowed / matcher_photo_allowed: every run job fails (and is retried) until the API migration 20261114170000 is applied and infra/matcher-db-role.sql is re-applied');
  if (await detectionSummaryGrantMissing(pool)) log.warn({ detectionSummaryGrantMissing: true }, 'matcher role cannot read rooms.detection_summary: runs end PARTIAL without table and shelf proposals until the API migration is applied and infra/matcher-db-role.sql is re-applied');
  if (await thresholdConfigGrantMissing(pool)) log.warn({ thresholdConfigGrantMissing: true }, 'matcher role cannot read room_match_threshold_configs: runs carry no AUTO tier until the API migration 20261114150000 is applied and infra/matcher-db-role.sql is re-applied');
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  const queue = new Queue<RoomMatchJob>(ROOM_MATCH_QUEUE, { connection });
  const crops = createCropReader(config);
  const catalogue = makeCatalogueReader(pool, MATCHER_EMBEDDING);
  // The ONNX embedder is loaded once per process; a pinned file that is missing or whose sha256 differs is a configuration error, not a quiet downgrade.
  let embedder: ImageEmbedder | undefined;
  if (config.ROOM_MATCH_EMBEDDER_MODEL && config.ROOM_MATCH_EMBEDDER_SHA256) {
    try {
      // Imported here, not at the top: a disabled or SIZE-only matcher never loads the native ONNX binding.
      const { createOnnxEmbedder } = await import('./onnx-embedder.js');
      embedder = await createOnnxEmbedder({ modelPath: config.ROOM_MATCH_EMBEDDER_MODEL, sha256: config.ROOM_MATCH_EMBEDDER_SHA256, threads: config.ROOM_MATCH_EMBEDDER_THREADS });
    } catch (e) {
      log.error({ err: (e as Error).message }, 'matcher refuses to start: the image embedder could not be loaded');
      await pool.end().catch(() => undefined);
      process.exit(1);
    }
  } else log.warn('no embedder model configured: PHOTO passes end PARTIAL with the SIZE result');
  if (!crops) log.warn('no private bucket settings: PHOTO passes run without crop bytes');

  const worker = new Worker<RoomMatchJob>(
    ROOM_MATCH_QUEUE,
    (job) => // The per-job deadline sits inside the 2 min lock: an aborted run throws and is retried instead of holding the lock.
    processMatchJob(job.data, { db: pool, runMatch, ctx: { crops, catalogue, embedder, signal: AbortSignal.timeout(RUN_DEADLINE_MS) }, log, queue, sizeAuto: config.ROOM_MATCH_SIZE_AUTO, sizeAutoAmbiguous: config.ROOM_MATCH_SIZE_AUTO_AMBIGUOUS }),
    // A long CPU-bound pass must yield to the event loop (P1b), or the 2 min lock expires and BullMQ runs the job again.
    { connection, concurrency: 1, lockDuration: 120_000 },
  );
  worker.on('ready', () => log.info({ queue: ROOM_MATCH_QUEUE, version: MATCHER_VERSION, crops: !!crops, embedder: !!embedder, sizeAuto: config.ROOM_MATCH_SIZE_AUTO, sizeAutoAmbiguous: config.ROOM_MATCH_SIZE_AUTO && config.ROOM_MATCH_SIZE_AUTO_AMBIGUOUS }, 'matcher ready'));
  worker.on('error', () => log.error('matcher queue connection failure'));
  worker.on('completed', (job, outcome) => log.info({ jobId: job.id, outcome }, 'match job done'));
  worker.on('failed', (job, err) => {
    // Never the error text: it may carry a connection string or a path. The run keeps a code only.
    log.error({ jobId: job?.id, attemptsMade: job?.attemptsMade, err: err.name }, 'match job failed');
    if (job) void markExhausted(pool, job).catch(() => log.error('could not mark the exhausted run FAILED; the sweep will retry it'));
  });

  let sweeping: Promise<unknown> | undefined;
  let shuttingDown = false;
  const sweep = () => {
    if (shuttingDown || sweeping) return;
    // Each step on its own: a failing stuck sweep must not skip the re-run, nor the other way round.
    const pending = Promise.allSettled([
      sweepStuckRuns(pool, queue).then((n) => { if (n) log.info({ requeued: n }, 'stuck match runs queued again'); }),
      // One after the other (each checks the queue back-pressure first, so together they never queue more than one tick's worth)
      rerunAfterVersionBump(pool, queue)
        .then((n) => { if (n) log.info({ queued: n, version: MATCHER_VERSION }, 'match runs queued for rooms of an older matcher version'); })
        .then(() => backfillRoomsWithoutRun(pool, queue))
        .then((n) => { if (n) log.info({ queued: n, version: MATCHER_VERSION }, 'match runs queued for rooms that had none'); }),
    ])
      .then((results) => { if (results.some((r) => r.status === 'rejected')) log.error('match sweep failed; will retry next interval'); })
      .finally(() => { sweeping = undefined; });
    sweeping = pending;
  };
  const sweepTimer = setInterval(sweep, ROOM_MATCH_SWEEP_MS);
  sweepTimer.unref();
  sweep();

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(sweepTimer);
    log.info({ signal }, 'matcher shutting down');
    const deadline = setTimeout(() => { connection.disconnect(); process.exit(0); }, 5_000);
    try {
      await withTimeout(worker.close(), 3_000).catch(() => log.error('matcher close timed out; disconnecting'));
      await withTimeout(queue.close(), 1_000).catch(() => undefined);
      connection.disconnect();
      await withTimeout(pool.end(), 500).catch(() => undefined);
    } finally {
      clearTimeout(deadline);
      process.exit(0);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}
