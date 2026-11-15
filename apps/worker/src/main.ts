import { ASSET_QUEUE, ASSET_JOB_OPTIONS, repairJobId, ROOM_CAPTURE_QUEUE, type ValidateRoomCaptureJob, type AssetJob } from '@keyif/jobs';
import { isPhotoModelJobType, type PhotoModelJob } from '@keyif/jobs/photo-model';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import pino from 'pino';
import { withTimeout } from './timeout.js';
import { config } from './config.js';
import { pool, pendingRepairJobs } from './db.js';
import { ROOM_CAPTURE_SWEEP_MS, sweepPendingCaptures, validateRoomCapture } from './room-capture.js';
import { handleJob, enqueueRepairJob, setRepairEnqueuer } from './pipeline.js';
import { handlePhotoModelJob } from './photo-model-jobs.js';
import { photoModelJobDeps } from './photo-model-wiring.js';
import { reviewBucket } from './storage.js';

const log = pino({
  level: config.LOG_LEVEL,
  transport:
    config.NODE_ENV === 'production'
      ? undefined
      : { target: 'pino-pretty', options: { singleLine: true, colorize: true } },
});

await mkdir(resolve(config.WORKER_TMP_DIR), { recursive: true });

if (config.BLENDER_MODE === 'runner') {
  // OC-02: bind the Blender socket now so the runner container connects before the first job (jobs bind it lazily too).
  // Imported only in runner mode: nothing else in this process needs the socket.
  void import('./convert.js').then(({ startBlenderRunner }) => startBlenderRunner(message => log.info(message)))
    .then(() => log.info({ socket: config.BLENDER_SOCKET_PATH }, 'Blender runner socket listening'))
    .catch((err: unknown) => log.error({ err: (err as Error).message }, 'Blender runner socket unavailable; Blender jobs will fail and be retried'));
}

if (config.BLENDER_MODE !== 'off' && !reviewBucket()) {
  log.warn('S3_REVIEW_BUCKET is not set: scan analysis still runs, but before/after review previews are skipped (they never go to the public bucket)');
}

const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

const assetQueue = new Queue<AssetJob>(ASSET_QUEUE, { connection });
setRepairEnqueuer(async job => {
  const jobId = repairJobId(job.assetId, job.algorithmVersion);
  const existing = await assetQueue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (state === 'failed') { await existing.retry(); return; }
    if (state !== 'completed') return;
    await existing.remove();
  }
  await assetQueue.add(job.type, job, { ...ASSET_JOB_OPTIONS, jobId });
});
let repairSweeping: Promise<void> | undefined;
const sweepRepairs = () => {
  if (shuttingDown || repairSweeping) return;
  const pending = (async () => {
    for (const job of await pendingRepairJobs(20)) await enqueueRepairJob(job);
  })();
  repairSweeping = pending;
  void pending.catch(() => log.error('repair reconciliation failed; will retry next interval'))
    .finally(() => { if (repairSweeping === pending) repairSweeping = undefined; });
};

const worker = new Worker<AssetJob | PhotoModelJob>(
  ASSET_QUEUE,
  async (job) => {
    // OC-10a part 3c: the photo-model run's two jobs share this queue (and so the one Blender); they name no asset.
    if (isPhotoModelJobType(job.data.type)) {
      log.info({ jobId: job.id, type: job.data.type }, 'job started');
      return handlePhotoModelJob(job.data, log.child({ jobId: job.id }), photoModelJobDeps);
    }
    const data = job.data as AssetJob;
    log.info({ jobId: job.id, type: data.type, assetId: data.assetId }, 'job started');
    return handleJob(data, log.child({ jobId: job.id }));
  },
  { connection, concurrency: config.WORKER_CONCURRENCY },
);

worker.on('error', () => log.error('asset worker connection failure'));
worker.on('ready', () => log.info({ queue: ASSET_QUEUE, blender: config.BLENDER_MODE }, 'worker ready'));
worker.on('completed', (job, result) => log.info({ jobId: job.id, status: (result as { status?: string })?.status }, 'job completed'));
worker.on('failed', (job, err) => log.error({ jobId: job?.id, err: err.message }, 'job failed'));

const captureQueue = new Queue<ValidateRoomCaptureJob>(ROOM_CAPTURE_QUEUE, { connection });
const captureWorker = new Worker<ValidateRoomCaptureJob>(ROOM_CAPTURE_QUEUE,
  job => validateRoomCapture(job.data, pool, log),
  { connection, concurrency: config.ROOM_CAPTURE_CONCURRENCY });
captureWorker.on('ready', () => log.info({ queue: ROOM_CAPTURE_QUEUE }, 'worker ready'));
captureWorker.on('failed', job => log.error({ roomId: job?.data.roomId }, 'room capture DB failure; will retry'));
captureWorker.on('error', () => log.error('room capture worker connection failure'));
let sweeping: Promise<void> | undefined;
let shuttingDown = false;
const sweep = () => {
  if (shuttingDown || sweeping) return;
  const pending = sweepPendingCaptures(pool, captureQueue);
  sweeping = pending;
  // Retain the in-flight latch after a timeout until Redis actually settles, avoiding overlaps.
  void pending.finally(() => { if (sweeping === pending) sweeping = undefined; }).catch(() => {});
  void withTimeout(pending, 3_000).catch(() => {
    log.error('room capture sweep failed or timed out; will retry next interval');
  });
};

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(sweepTimer);
  clearInterval(repairSweepTimer);
  log.info({ signal }, 'shutting down');
  // Redis can also stall close()/quit(), so bound the whole shutdown as well as the sweep wait.
  const deadline = setTimeout(() => { connection.disconnect(); process.exit(0); }, 4_000);
  try {
    await withTimeout(sweeping ?? Promise.resolve(), 1_000).catch(() => {});
    await withTimeout(Promise.all([worker.close(), captureWorker.close(), captureQueue.close(), assetQueue.close()]), 2_000)
      .catch(() => { log.error('worker close timed out; disconnecting'); });
    connection.disconnect();
    await withTimeout(pool.end(), 500).catch(() => {});
  } finally {
    clearTimeout(deadline);
    connection.disconnect();
    process.exit(0);
  }
}
// Install handlers before starting any Redis-dependent sweep; startup never awaits Redis.
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
const sweepTimer = setInterval(() => void sweep(), ROOM_CAPTURE_SWEEP_MS);
sweepTimer.unref();
void sweep();

const repairSweepTimer = setInterval(sweepRepairs, 30_000);
repairSweepTimer.unref();
sweepRepairs();
