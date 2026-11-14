import {
  ROOM_MATCH_ERROR_CODES,
  ROOM_MATCH_JOB_OPTIONS,
  ROOM_MATCH_STUCK_AFTER_MS,
  MATCHER_VERSION,
  roomMatchJobId,
  type RoomMatchJob,
} from '@keyif/jobs';
import type { Queue } from 'bullmq';
import { failRun, reopenRun, stuckRuns, type MatchDb, type StuckRun } from './db.js';

/** A run is opened again this many times before it ends FAILED / STUCK. */
export const SWEEP_MAX_REOPENS = 3;

type SweepQueue = Pick<Queue<RoomMatchJob>, 'add' | 'getJob'>;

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
    if (run.attempts >= SWEEP_MAX_REOPENS) {
      await failRun(db, run.id, ROOM_MATCH_ERROR_CODES.STUCK);
      continue;
    }
    if (!(await reopenRun(db, run.id))) continue;
    await requeue(queue, run);
    queued++;
  }
  return queued;
}

async function requeue(queue: SweepQueue, run: StuckRun): Promise<void> {
  const jobId = roomMatchJobId({ roomId: run.room_id, pass: run.pass, docHash: run.doc_hash, cropHash: run.crop_hash, version: run.matcher_version });
  const existing = await queue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (state === 'failed') { await existing.retry(); return; }
    if (state !== 'completed') return;
    await existing.remove();
  }
  await queue.add('match-room', { type: 'match-room', roomId: run.room_id, pass: run.pass, runId: run.id }, { ...ROOM_MATCH_JOB_OPTIONS, jobId });
}
