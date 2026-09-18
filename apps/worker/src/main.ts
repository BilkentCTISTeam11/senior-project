import { ASSET_QUEUE, type AssetJob } from '@keyif/jobs';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import pino from 'pino';
import { config } from './config.js';
import { pool } from './db.js';
import { handleJob } from './pipeline.js';

const log = pino({
  level: config.LOG_LEVEL,
  transport:
    config.NODE_ENV === 'production'
      ? undefined
      : { target: 'pino-pretty', options: { singleLine: true, colorize: true } },
});

await mkdir(resolve(config.WORKER_TMP_DIR), { recursive: true });

const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

const worker = new Worker<AssetJob>(
  ASSET_QUEUE,
  async (job) => {
    log.info({ jobId: job.id, type: job.data.type, assetId: job.data.assetId }, 'job started');
    return handleJob(job.data, log.child({ jobId: job.id }));
  },
  { connection, concurrency: config.WORKER_CONCURRENCY },
);

worker.on('ready', () => log.info({ queue: ASSET_QUEUE, blender: config.BLENDER_MODE }, 'worker ready'));
worker.on('completed', (job, result) => log.info({ jobId: job.id, status: (result as { status?: string })?.status }, 'job completed'));
worker.on('failed', (job, err) => log.error({ jobId: job?.id, err: err.message }, 'job failed'));

async function shutdown(signal: string): Promise<void> {
  log.info({ signal }, 'shutting down');
  await worker.close();
  await connection.quit();
  await pool.end();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
