import { ASSET_QUEUE, ASSET_JOB_OPTIONS, repairJobId, ROOM_CAPTURE_QUEUE, type ValidateRoomCaptureJob, type AssetJob } from '@keyif/jobs';
import { PHOTO_MODEL_QUEUE, PHOTO_MODEL_SCULPT_QUEUE, REFINE_JOB_OPTIONS, refineJobId, type PhotoModelJob } from '@keyif/jobs/photo-model';
import { handleRefineJob } from './refine-jobs.js';
import { markRefineEnqueued, staleRefineRuns } from './refine-store.js';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import pino from 'pino';
import { withTimeout } from './timeout.js';
import { startChatRetention } from './chat-retention.js';
import { config } from './config.js';
import { pool, pendingRepairJobs } from './db.js';
import { ROOM_CAPTURE_SWEEP_MS, sweepPendingCaptures, validateRoomCapture } from './room-capture.js';
import { handleJob, enqueueRepairJob, setRepairEnqueuer } from './pipeline.js';
import { handlePhotoModelJob } from './photo-model-jobs.js';
import { photoModelJobDeps, sculptJobDeps } from './photo-model-wiring.js';
import { sculptQueueProcessor } from './photo-model-sculpt-queue.js';
import { assetQueueProcessor, photoModelQueueProcessor, QueueGate } from './photo-model-queue.js';
import { BLENDER_LINE_WAIT_MS } from './convert.js';
import { reviewBucket } from './storage.js';
import { startBlenderBootCheck } from './blender-boot-check.js';

const execFileAsync = promisify(execFile);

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

// OC-27 0.4: the Blender boot check per BLENDER_MODE, in the background (never awaited, never stops the process). In runner
// mode it shares the socket bound above (`startBlenderRunner` binds once) and only waits for the runner's connection.
void startBlenderBootCheck({
  mode: config.BLENDER_MODE,
  dockerImage: config.BLENDER_DOCKER_IMAGE,
  exec: (file, args, options) => execFileAsync(file, args, { ...options, maxBuffer: 1024 * 1024 }),
  runnerHost: () => import('./convert.js').then(({ startBlenderRunner }) => startBlenderRunner(message => log.info(message))),
}, log);

if (config.BLENDER_MODE !== 'off' && !reviewBucket()) {
  log.warn('S3_REVIEW_BUCKET is not set (or is the public S3_BUCKET): scan analysis still runs, but before/after review previews are skipped (they never go to the public bucket)');
}

const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

const assetQueue = new Queue<AssetJob>(ASSET_QUEUE, { connection });
// OC-11 slice 2a: the worker's own producer on the photo-model queue, for the refine sweep's FINALISE jobs only.
const photoModelQueue = new Queue(PHOTO_MODEL_QUEUE, { connection });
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
    // Each enqueue on its own: one Redis error does not drop the rest of the batch (the next sweep finds it again).
    for (const job of await pendingRepairJobs(20)) {
      try { await enqueueRepairJob(job); }
      catch { log.warn({ assetId: job.assetId }, 'repair job not enqueued; retried next interval'); }
    }
    // OC-11 slice 2a: refinement runs past their deadline (the API down) or whose job is lost are finalised with what they
    // have; a job whose earlier enqueue failed is enqueued again with its nonce. A job's enqueue time is written only once it
    // is in the queue, so a failed enqueue costs no try (`refine-store.ts`).
    for (const job of await staleRefineRuns(10)) {
      try {
        await photoModelQueue.add(job.type, job, { ...REFINE_JOB_OPTIONS, jobId: refineJobId(job) });
        await markRefineEnqueued(job.runId, job.nonce);
      } catch { log.warn({ runId: job.runId, type: job.type }, 'refine job not enqueued; retried next interval'); }
    }
  })();
  repairSweeping = pending;
  void pending.catch(() => log.error('repair reconciliation failed; will retry next interval'))
    .finally(() => { if (repairSweeping === pending) repairSweeping = undefined; });
};

// OC-10a: the photo-model jobs have a queue of their own; both queues share this process's one Blender, and the gate keeps a
// photo-model job from starting while an asset job is in flight (photo-model-queue.ts).
const gate = new QueueGate();
const queueDeps = {
  gate, log,
  handleAsset: (data: AssetJob, jobLog: typeof log) => handleJob(data, jobLog),
  handlePhotoModel: (payload: unknown, jobLog: typeof log) => handlePhotoModelJob(payload, jobLog, photoModelJobDeps),
  handleRefine: (payload: unknown, jobLog: typeof log) => handleRefineJob(payload, jobLog),
  assetMaxWaitMs: BLENDER_LINE_WAIT_MS,
  photoModelMaxWaitMs: config.REPAIR_TASK_TIMEOUT_MS,
};

// The asset queue still runs the photo-model jobs an API from before the split left in it (drained, then that branch can go).
const worker = new Worker<AssetJob | PhotoModelJob>(ASSET_QUEUE, assetQueueProcessor(queueDeps, ASSET_QUEUE), { connection, concurrency: config.WORKER_CONCURRENCY });
const photoModelWorker = new Worker<PhotoModelJob>(PHOTO_MODEL_QUEUE, photoModelQueueProcessor(queueDeps, PHOTO_MODEL_QUEUE),
  { connection, concurrency: config.PHOTO_MODEL_WORKER_CONCURRENCY });

function observe(consumer: Worker, queue: string, concurrency: number): void {
  consumer.on('error', () => log.error({ queue }, `${queue} worker connection failure`));
  consumer.on('ready', () => log.info({ queue, concurrency, blender: config.BLENDER_MODE }, 'worker ready'));
  consumer.on('completed', (job, result) => log.info({ jobId: job.id, queue, status: (result as { status?: string })?.status }, 'job completed'));
  consumer.on('failed', (job, err) => log.error({ jobId: job?.id, queue, err: err.message }, 'job failed'));
}
observe(worker, ASSET_QUEUE, config.WORKER_CONCURRENCY);
observe(photoModelWorker, PHOTO_MODEL_QUEUE, config.PHOTO_MODEL_WORKER_CONCURRENCY);

// OC-17: the DETAILED engine's build job, on a queue and a Worker of its own. It takes no part in the gate above: it runs no
// Blender, so a build never waits behind a conversion or a render, and neither waits behind it. With SCULPT_MODE=off (the
// default) the queue is not consumed at all.
const sculptStop = new AbortController();
// Local mode runs one job at a time: its sandbox takes one step at a time, and a second job would only wait in it.
const sculptConcurrency = config.SCULPT_MODE === 'local' ? 1 : config.PHOTO_MODEL_SCULPT_CONCURRENCY;
const sculptDeps = config.SCULPT_MODE !== 'local' && config.SCULPT_MODE !== 'runner' ? undefined : sculptJobDeps(log);
const sculptWorker = !sculptDeps ? undefined
  : new Worker(PHOTO_MODEL_SCULPT_QUEUE, sculptQueueProcessor({ log, deps: sculptDeps, signal: sculptStop.signal }, PHOTO_MODEL_SCULPT_QUEUE),
    { connection, concurrency: sculptConcurrency });
// The boot check (the pinned forma binary, docker, the pinned images, one test build), now and not at the first job. It never
// stops the process: a sandbox that is not there makes the build jobs answer SCULPT_UNAVAILABLE, and every other queue runs.
if (sculptDeps) {
  void sculptDeps.runner(sculptStop.signal).then(() => log.info({ mode: config.SCULPT_MODE }, 'sculpt boot check passed'),
    (err: unknown) => log.error({ mode: config.SCULPT_MODE, err: (err as Error).message }, 'sculpt boot check failed; build jobs answer SCULPT_UNAVAILABLE'));
}
if (sculptWorker) observe(sculptWorker, PHOTO_MODEL_SCULPT_QUEUE, sculptConcurrency);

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
  const chatRetentionStopped = chatRetention.stop();
  log.info({ signal }, 'shutting down');
  // A sculpt step in flight is stopped now, so its container is killed and removed inside the shutdown's bound.
  sculptStop.abort(new Error('the worker is shutting down'));
  // Redis can also stall close()/quit(), so bound the whole shutdown as well as the sweep wait.
  const deadline = setTimeout(() => { connection.disconnect(); process.exit(0); }, 4_000);
  try {
    await withTimeout(Promise.all([sweeping ?? Promise.resolve(), chatRetentionStopped]), 1_000).catch(() => {});
    await withTimeout(Promise.all([worker.close(), photoModelWorker.close(), sculptWorker?.close(), captureWorker.close(), captureQueue.close(), assetQueue.close(), photoModelQueue.close()]), 2_000)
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

const chatRetention = startChatRetention(pool, log);
