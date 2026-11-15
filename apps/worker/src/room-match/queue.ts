import { ROOM_MATCH_JOB_OPTIONS, roomMatchJobId, type RoomMatchJob } from '@keyif/jobs';
import type { Queue } from 'bullmq';
import type { RunRow } from './db.js';

export type RunQueue = Pick<Queue<RoomMatchJob>, 'add' | 'getJob'>;

/**
 * Puts the job of a QUEUED run on the queue under its deterministic id. BullMQ keeps a finished job under its id for 1 to 7 days and silently ignores a second
 * `add` with the same id, so a retained failed job is retried (attempts reset) and a completed one removed first; a job that is still waiting, delayed or active is
 * healthy and left alone (returns false). True: a job was added or retried.
 */
export async function queueRunJob(queue: RunQueue, run: RunRow, extra: { priority?: number } = {}): Promise<boolean> {
  const jobId = roomMatchJobId({ roomId: run.room_id, pass: run.pass, docHash: run.doc_hash, cropHash: run.crop_hash, version: run.matcher_version });
  const existing = await queue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    // 'unknown': the job was evicted between getJob and getState: it is gone, add it
    if (state !== 'failed' && state !== 'completed' && state !== 'unknown') return false;
    if (state === 'failed') { await existing.retry('failed', { resetAttemptsMade: true }); return true; }
    if (state !== 'unknown') await existing.remove();
  }
  await queue.add('match-room', { type: 'match-room', roomId: run.room_id, pass: run.pass, runId: run.id }, { ...ROOM_MATCH_JOB_OPTIONS, ...extra, jobId });
  return true;
}
