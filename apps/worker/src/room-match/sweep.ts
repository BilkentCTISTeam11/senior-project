import {
  ROOM_MATCH_ERROR_CODES,
  ROOM_MATCH_JOB_OPTIONS,
  ROOM_MATCH_STUCK_AFTER_MS,
  MATCHER_VERSION,
  roomMatchJobId,
  type RoomMatchJob,
} from '@keyif/jobs';
import type { Queue } from 'bullmq';
import { failRun, reopenRun, roomsNeedingRerun, stuckRuns, type MatchDb, type RunRow } from './db.js';
import { openRunForCurrentRoom } from './run.js';

/** A run is opened again this many times before it ends FAILED / STUCK. */
export const SWEEP_MAX_REOPENS = 3;

type SweepQueue = Pick<Queue<RoomMatchJob>, 'add' | 'getJob' | 'getJobCounts'>;

/**
 * Re-queues runs stuck QUEUED or RUNNING for more than ROOM_MATCH_STUCK_AFTER_MS (§3.2): a job lost with Redis, a crashed matcher, a producer
 * whose enqueue failed after the run row was written. BullMQ keeps a finished job under its deterministic id for 1 to 7 days and silently
 * ignores a second `add` with the same id, so a retained job is retried (failed) or removed (completed) first; a job that is still waiting,
 * delayed or active is left alone. Returns how many runs were queued again.
 */
export async function sweepStuckRuns(db: MatchDb, queue: SweepQueue, opts: { version?: string; stuckAfterMs?: number } = {}): Promise<number> {
  const version = opts.version ?? MATCHER_VERSION;
  const rows = await stuckRuns(db, version, opts.stuckAfterMs ?? ROOM_MATCH_STUCK_AFTER_MS);
  let queued = 0;
  for (const run of rows) {
    const jobId = roomMatchJobId({ roomId: run.room_id, pass: run.pass, docHash: run.doc_hash, cropHash: run.crop_hash, version: run.matcher_version });
    const existing = await queue.getJob(jobId);
    const state = existing ? await existing.getState() : undefined;
    // A job that waits (a backlog), is delayed or is active is healthy: re-opening its run would flip it under the running job and drop the
    // result, and ending it STUCK would be wrong. Only a run with no live job is stuck.
    if (existing && state !== 'failed' && state !== 'completed') continue;
    if (run.attempts >= SWEEP_MAX_REOPENS) {
      await failRun(db, run.id, ROOM_MATCH_ERROR_CODES.STUCK);
      continue;
    }
    if (!(await reopenRun(db, run.id))) continue;
    await requeue(queue, run, jobId, existing);
    queued++;
  }
  return queued;
}

async function requeue(queue: SweepQueue, run: RunRow, jobId: string, existing: Awaited<ReturnType<SweepQueue['getJob']>>, extra: { priority?: number } = {}): Promise<void> {
  if (existing) {
    // A failed job keeps its attempts: reset them, or it gets one more try only. A completed one is removed so the same id can be added.
    if ((await existing.getState()) === 'failed') { await existing.retry('failed', { resetAttemptsMade: true }); return; }
    await existing.remove();
  }
  await queue.add('match-room', { type: 'match-room', roomId: run.room_id, pass: run.pass, runId: run.id }, { ...ROOM_MATCH_JOB_OPTIONS, ...extra, jobId });
}

/** At most this many (room, pass) pairs are opened per sweep tick, so a version bump over thousands of rooms is spread out and never floods the queue. */
export const RERUN_PER_TICK = 20;
/** BullMQ priority of a re-run job (a higher number runs later than the default 0 of a user's Save), and the backlog above which a tick queues none. */
export const RERUN_PRIORITY = 10;
export const RERUN_MAX_WAITING = 5;

/**
 * The re-run trigger after a MATCHER_VERSION bump (spec 3.2; P1a hand-off item 4). Runs are made on Save and on a crop manifest only, so a room that
 * was matched by an older version would keep its old proposal forever. Each tick opens the run of this version for the room's CURRENT document and
 * crops (a QUEUED row, then the job with the deterministic id); the new run replaces the old proposal when it is READY, never before. Returns how
 * many runs were queued. Never creates a run for a room that has none from an older version.
 */
export async function rerunAfterVersionBump(db: MatchDb, queue: SweepQueue, opts: { version?: string; limit?: number } = {}): Promise<number> {
  const version = opts.version ?? MATCHER_VERSION;
  // Back-pressure: a re-run is background work behind a single-concurrency consumer. While a backlog waits, queue nothing more.
  // BullMQ keeps jobs that carry a priority in their own `prioritized` set, outside `wait`: count both, or the re-runs (all prioritized) never see their own backlog.
  const counts = await queue.getJobCounts('wait', 'prioritized');
  if ((counts.wait ?? 0) + (counts.prioritized ?? 0) > RERUN_MAX_WAITING) return 0;
  const pairs = await roomsNeedingRerun(db, version, opts.limit ?? RERUN_PER_TICK);
  let queued = 0;
  for (const pair of pairs) {
    // One poisoned pair (a failed add, a vanished room) must not stop the rest of the tick; its QUEUED row, if any, is recovered by the stuck sweep.
    try {
      const run = await openRunForCurrentRoom(db, { roomId: pair.room_id, pass: pair.pass }, version);
      if (!run || run.status !== 'QUEUED') continue;
      const jobId = roomMatchJobId({ roomId: run.room_id, pass: run.pass, docHash: run.doc_hash, cropHash: run.crop_hash, version: run.matcher_version });
      const existing = await queue.getJob(jobId);
      const state = existing ? await existing.getState() : undefined;
      if (existing && state !== 'failed' && state !== 'completed') continue;
      await requeue(queue, run, jobId, existing, { priority: RERUN_PRIORITY });
      queued++;
    } catch {
      continue;
    }
  }
  return queued;
}
