import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import {
  MATCHER_VERSION,
  ROOM_MATCH_JOB_OPTIONS,
  ROOM_MATCH_NO_CROPS,
  ROOM_MATCH_PHOTO_FALLBACK_DELAY_MS,
  ROOM_MATCH_QUEUE,
  ROOM_MATCH_RETRYABLE_CODES,
  roomMatchCropSetHash,
  roomMatchFallbackJobId,
  roomMatchJobId,
  type RoomMatchJob,
  type RoomMatchPass,
} from '@keyif/jobs';
import { type Queue } from 'bullmq';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { DetectorAccountGate } from '../detector-account-gate';

const ENQUEUE_TIMEOUT_MS = 1_500;
/** Run retention (spec 3.3): per room, FAILED and SUPERSEDED rows beyond the newest few or older than this are deleted. READY, PARTIAL, QUEUED and RUNNING are never pruned. */
export const RUN_KEEP_PER_ROOM = 8;
export const RUN_PRUNE_AFTER_DAYS = 30;

/**
 * M9-4 §3.2: the one place that turns "a room was saved / its crops arrived" into a matcher run. Every entry point is a no-op unless
 * ROOM_MATCH_ENABLED is on and the room's owner has the ROOM_DETECTOR feature, and none of them ever throws: saving a room or a crop
 * manifest must not depend on the matcher (the matcher sweep re-queues a run row whose job was lost).
 *
 * The run row is written first (QUEUED, unique per room, pass, document hash, crop hash and matcher version), then the job with the
 * deterministic id. A duplicate enqueue therefore changes nothing, whatever Redis still remembers. `doc_hash` is Postgres' own
 * `md5(document::text)`, the value the capture worker uses, so the API and the matcher always agree on it.
 */
@Injectable()
export class RoomMatchEnqueuer {
  private readonly log = new Logger(RoomMatchEnqueuer.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly gate: DetectorAccountGate,
    @InjectQueue(ROOM_MATCH_QUEUE) private readonly queue: Queue<RoomMatchJob>,
  ) {}

  get enabled(): boolean {
    return this.config.get('ROOM_MATCH_ENABLED');
  }

  /**
   * M9-4 P3: may a capture's `detectionSummary` be stored for this account? Only while the matcher is on and the account holds ROOM_DETECTOR
   * (nothing reads the summary otherwise, so storing it would break minimisation). `null` means yes; else the short code the caller counts. Never throws.
   */
  async summaryGate(userId: string): Promise<null | 'matcher_off' | 'not_flagged'> {
    if (!this.enabled) return 'matcher_off';
    try {
      return (await this.gate.isFlagged(userId)) ? null : 'not_flagged';
    } catch {
      return 'not_flagged';
    }
  }

  /**
   * The room document was written (Save, a geometry edit, a retype). SIZE always; PHOTO too when the room already has crops (the
   * document changed under them). `photoFallback` (Save only) adds the delayed PHOTO job that covers a crop manifest that never arrives.
   * Each pass has its own failure scope: a Redis blip on SIZE must not stop the PHOTO row or the fallback from being written.
   */
  async onRoomSaved(roomId: string, opts: { photoFallback?: boolean } = {}): Promise<void> {
    if (!this.enabled) return;
    await this.guarded(roomId, async () => {
      const room = await this.openRoom(roomId);
      if (!room) return;
      const steps: (() => Promise<void>)[] = [() => this.enqueue(room, 'SIZE'), () => this.enqueue(room, 'PHOTO')];
      if (opts.photoFallback) steps.push(() => this.enqueueFallback(room));
      const results = await Promise.allSettled(steps.map((step) => step()));
      await this.pruneRoomRuns(roomId);
      const failed = results.find((r) => r.status === 'rejected');
      if (failed) throw (failed as PromiseRejectedResult).reason;
    });
  }

  /** The crop manifest PUT is the completion signal of the crop upload (§3.2): the PHOTO run for the crops stored now. */
  async onCropManifest(roomId: string): Promise<void> {
    if (!this.enabled) return;
    await this.guarded(roomId, async () => {
      const room = await this.openRoom(roomId);
      if (room) await this.enqueue(room, 'PHOTO');
      await this.pruneRoomRuns(roomId);
    });
  }

  /**
   * Retention of one room's run rows. The matcher's database role has no DELETE (by design), so the API prunes, at the moment it adds a run:
   * the newest `RUN_KEEP_PER_ROOM` rows stay whatever their status, and of the rest only FAILED and SUPERSEDED rows go (and any of those older than
   * `RUN_PRUNE_AFTER_DAYS`). A proposal (READY, PARTIAL) and a run in flight are never deleted here. Never throws.
   */
  async pruneRoomRuns(roomId: string): Promise<number> {
    try {
      return await this.prisma.$executeRaw`
        DELETE FROM room_match_runs r
        WHERE r.room_id = ${roomId} AND r.status IN ('FAILED', 'SUPERSEDED')
          AND (r.created_at < now() - make_interval(days => ${RUN_PRUNE_AFTER_DAYS})
            OR r.id NOT IN (SELECT n.id FROM room_match_runs n WHERE n.room_id = ${roomId} ORDER BY n.created_at DESC, n.id DESC LIMIT ${RUN_KEEP_PER_ROOM}))`;
    } catch (error) {
      this.log.warn({ event: 'room_match.prune_failed', err: (error as Error).name });
      return 0;
    }
  }

  /**
   * PHOTO runs of rooms that no longer have a MATCH crop row (crops purged by a withdrawal, a flag removal, the retention sweep or the owner):
   * their proposals were made from photos that are gone, so they go too. Only `kind = 'MATCH'` crops count (audit 2026-11-15 S3): a GEN photo (3D generation, its own
   * consent) is not what a PHOTO run reads, so a room that keeps only GEN crops keeps no PHOTO proposal either. SIZE runs hold geometry and colour only and stay.
   */
  async dropPhotoRunsWithoutCrops(scope: { roomId?: string; userId?: string } = {}): Promise<number> {
    try {
      // M9-4 P1c: the review choices (products picked from a photo-derived proposal) go with those photos; the apply claim stays.
      await this.prisma.$executeRaw`
        UPDATE room_match_design_state s SET entries = '{}'::jsonb
        WHERE s.entries <> '{}'::jsonb
          AND (${scope.roomId ?? null}::text IS NULL OR s.room_id = ${scope.roomId ?? null})
          AND (${scope.userId ?? null}::text IS NULL OR s.user_id = ${scope.userId ?? null})
          AND NOT EXISTS (SELECT 1 FROM room_object_crops c WHERE c.room_id = s.room_id AND c.kind = 'MATCH')`;
      return await this.prisma.$executeRaw`
        DELETE FROM room_match_runs r WHERE r.pass = 'PHOTO'
          AND (${scope.roomId ?? null}::text IS NULL OR r.room_id = ${scope.roomId ?? null})
          AND (${scope.userId ?? null}::text IS NULL OR r.user_id = ${scope.userId ?? null})
          AND NOT EXISTS (SELECT 1 FROM room_object_crops c WHERE c.room_id = r.room_id AND c.kind = 'MATCH')`;
    } catch (error) {
      this.log.warn({ event: 'room_match.drop_photo_runs_failed', err: (error as Error).name });
      return 0;
    }
  }

  /** A deleted room keeps no proposals or review state (rooms are soft-deleted, so the foreign-key cascade does not fire). */
  async dropRoomRuns(roomId: string): Promise<void> {
    try {
      await this.prisma.roomMatchRun.deleteMany({ where: { roomId } });
      await this.prisma.roomMatchDesignState.deleteMany({ where: { roomId } });
    } catch (error) {
      this.log.warn({ event: 'room_match.drop_runs_failed', err: (error as Error).name });
    }
  }

  private async guarded(roomId: string, work: () => Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        work(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Match enqueue timed out')), ENQUEUE_TIMEOUT_MS * 3);
        }),
      ]);
    } catch (error) {
      // Saving succeeded. The matcher sweep recovers a QUEUED run row whose job never reached Redis. No ids beyond the room in the log.
      this.log.warn({ event: 'room_match.enqueue_failed', roomId, err: (error as Error).name });
    } finally {
      clearTimeout(timer);
    }
  }

  /** A live capture room of a flagged account, with its document hash. `null` means "nothing to match" (never an error). */
  private async openRoom(roomId: string): Promise<{ id: string; userId: string; docHash: string } | null> {
    // The cheap lookup and the gate first: the document hash is only computed for an account the matcher is on for.
    const owner = await this.prisma.$queryRaw<{ user_id: string }[]>`
      SELECT user_id FROM rooms WHERE id = ${roomId} AND deleted_at IS NULL AND source = 'CAPTURE' AND user_id IS NOT NULL`;
    const userId = owner[0]?.user_id;
    if (!userId || !(await this.gate.isFlagged(userId))) return null;
    const rows = await this.prisma.$queryRaw<{ doc_hash: string }[]>`SELECT md5(document::text) AS doc_hash FROM rooms WHERE id = ${roomId}`;
    return rows[0] ? { id: roomId, userId, docHash: rows[0].doc_hash } : null;
  }

  /**
   * SIZE: `none`. PHOTO: the hash of the room's MATCH crops (GEN photos exist for 3D generation under another consent and are not read),
   * or null when there are none or the owner no longer holds the photo consent (a withdrawal whose purge is still pending).
   */
  private async cropHash(room: { id: string; userId: string }, pass: RoomMatchPass): Promise<string | null> {
    if (pass === 'SIZE') return ROOM_MATCH_NO_CROPS;
    const crops = await this.prisma.roomObjectCrop.findMany({
      where: { roomId: room.id, kind: 'MATCH' },
      select: { storageKey: true, sha256: true, azimuthBin: true, meta: true },
    });
    if (!crops.length) return null;
    const consented = await this.gate.assertConsent(room.userId, 'OBJECT_PHOTOS').then(() => true, () => false);
    return consented ? roomMatchCropSetHash(crops) : null;
  }

  private async enqueue(room: { id: string; userId: string; docHash: string }, pass: RoomMatchPass): Promise<void> {
    const cropHash = await this.cropHash(room, pass);
    if (cropHash === null) return; // PHOTO without usable crops: nothing to look at
    const key = { roomId: room.id, pass, docHash: room.docHash, cropHash, matcherVersion: MATCHER_VERSION };
    await this.prisma.roomMatchRun.createMany({ data: [{ ...key, userId: room.userId }], skipDuplicates: true });
    const where = { roomId_pass_docHash_cropHash_matcherVersion: key };
    const run = await this.prisma.roomMatchRun.findUnique({ where, select: { id: true, status: true, errorCode: true } });
    if (!run) return;
    // QUEUED: waits for its job. SUPERSEDED: the room is back at this exact input (an undo). FAILED for an infrastructure reason: the same
    // input may succeed now. All others (RUNNING, READY, PARTIAL, FAILED for a deterministic reason) are left alone.
    const reopen = run.status === 'SUPERSEDED' || (run.status === 'FAILED' && (ROOM_MATCH_RETRYABLE_CODES as readonly string[]).includes(run.errorCode ?? ''));
    if (reopen) {
      const opened = await this.prisma.roomMatchRun.updateMany({
        where: { id: run.id, status: run.status },
        data: { status: 'QUEUED', errorCode: null, finishedAt: null, attempts: 0, updatedAt: new Date() },
      });
      if (opened.count !== 1) return;
    } else if (run.status !== 'QUEUED') {
      return;
    }
    await this.add({ type: 'match-room', roomId: room.id, pass, runId: run.id }, { jobId: roomMatchJobId({ roomId: room.id, pass, docHash: room.docHash, cropHash }) });
  }

  private async enqueueFallback(room: { id: string; docHash: string }): Promise<void> {
    await this.add(
      { type: 'match-room', roomId: room.id, pass: 'PHOTO' },
      { jobId: roomMatchFallbackJobId({ roomId: room.id, docHash: room.docHash }), delay: ROOM_MATCH_PHOTO_FALLBACK_DELAY_MS },
    );
  }

  /**
   * BullMQ keeps a finished job under its deterministic id for 1 to 7 days and ignores a second `add` of that id, so a retained completed or
   * failed job is removed first (a job that still waits, is delayed or active is left alone: it will run).
   */
  private async add(job: RoomMatchJob, opts: { jobId: string; delay?: number }): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          const existing = await this.queue.getJob(opts.jobId);
          if (existing) {
            const state = await existing.getState();
            if (state !== 'failed' && state !== 'completed') return;
            await existing.remove();
          }
          await this.queue.add('match-room', job, { ...ROOM_MATCH_JOB_OPTIONS, ...opts });
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Queue add timed out')), ENQUEUE_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
