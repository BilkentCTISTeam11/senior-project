import { BadRequestException, Injectable, Logger, NotFoundException, Optional, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { Prisma, UserFeature } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PrivateStorageService } from '../storage/private-storage.service';
import { RoomMatchEnqueuer } from './room-match/room-match-enqueuer';
import { sweepDeletedRoomMatchData, sweepSurfaceData } from './room-match/surface-purge';
import { DetectorAccountGate } from './detector-account-gate';
import { observeGenManifest, type StoredCrop } from './gen-meta-observe';
import { addGeneratedPurge, GeneratedModelsPurge, type GeneratedPurgeResult, noGeneratedPurge, redact, withdrawnCapture, withdrawnConsent } from './generated-models-purge';
import { type ObjectCropListResponse, type ObjectCropManifestDto, type ObjectCropStoredResponse } from './dto/object-crops.dto';
import {
  CROP_MAX_SIDE,
  CROP_RETENTION_DAYS,
  type CropKind,
  cropLimits,
  cropStorageKey,
  inspectJpeg,
  roomCropPrefix,
  sha256Hex,
  UUID_LOWER,
} from './object-crops';

/** Arbitrary constant: the lock id of the retention sweep (one process sweeps at a time). */
const SWEEP_LOCK_KEY = 90_001_001;
const CROP_KEY = /^u\/[^/]+\/rooms\/[^/]+\/crops\//;
/** A GEN crop's object key ends in `gen-<index>.jpg` (cropStorageKey); a MATCH crop's in `<index>.jpg`. */
const GEN_CROP_KEY = /\/gen-\d+\.jpg$/;
type Db = Prisma.TransactionClient | PrismaService;

/** Ids are interpolated into object-key prefixes, so they must be real UUIDs (never a path fragment). */
function assertUuids(...ids: string[]): void {
  for (const id of ids) if (!UUID_LOWER.test(id)) throw new Error('purge: ids must be lower-case UUIDs');
}

const disabled = () => new NotFoundException({ code: 'CROPS_DISABLED', message: 'Object crops are not enabled for this account.' });
const badCrop = (message: string) => new BadRequestException({ code: 'INVALID_CROP', message });

/**
 * M9-1b3 (§C2): object crops of ROOM_DETECTOR test accounts. The JPEG goes to the private bucket, a `room_object_crops` row
 * describes it. Every call re-reads the account through the shared gate, then checks the caller owns the (not deleted) room.
 * Purges (room delete, flag removal, retention sweep, script) delete the bucket objects first and the rows second, so a
 * failed purge leaves rows the next sweep still finds; they never leave an object without a row after a success.
 */
@Injectable()
export class ObjectCropsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(ObjectCropsService.name);
  private timer: NodeJS.Timeout | undefined;
  private readonly inflight = new Map<string, Promise<{ purge: 'done' | 'pending' } | undefined>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly gate: DetectorAccountGate,
    private readonly storage: PrivateStorageService,
    /** M9-3W: generated 3D models (D11). Absent in the purge script of crops and in older tests: then only crops are purged. */
    @Optional() private readonly generated?: GeneratedModelsPurge,
    /** M9-4: the manifest PUT queues the PHOTO match pass. Absent in the purge scripts and in older tests: then nothing is queued. */
    @Optional() private readonly matcher?: RoomMatchEnqueuer,
  ) {}

  /** Retention: one sweep shortly after boot and then daily (the API runs one replica). The script runs it on demand. */
  onApplicationBootstrap(): void {
    if (!this.storage.enabled) return;
    const run = () =>
      void this.sweepExclusive().then(
        (r) => r && (r.removed || r.failed || r.generated?.objects || r.generated?.cleared || r.generated?.failed) && this.log.log({ event: 'object_crops.swept', ...r }),
        (err: Error) => this.log.warn({ event: 'object_crops.sweep_failed', err: redact(err.message) }),
      );
    setTimeout(run, 60_000).unref();
    this.timer = setInterval(run, 86_400_000);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * The flag/plan gate (404, hides the feature), then the consents (403, M9-3b): OBJECT_PHOTOS for every crop, OBJECT_PHOTOS_GEN
   * as well for GEN photos (the ones that may go to fal.ai). Re-read on every call.
   */
  private async assertRoom(userId: string, roomId: string, kinds: readonly CropKind[] = ['MATCH']): Promise<void> {
    if (!this.storage.enabled || !(await this.gate.isAllowed(userId))) throw disabled();
    // OBJECT_PHOTOS_GEN's chain includes OBJECT_PHOTOS (and DETECTOR).
    await this.gate.assertConsent(userId, kinds.includes('GEN') ? 'OBJECT_PHOTOS_GEN' : 'OBJECT_PHOTOS');
    await this.assertOwnedRoom(userId, roomId);
  }

  /** The caller owns the (not deleted) room. No flag or plan check: an owner can always delete their own crops. */
  private async assertOwnedRoom(userId: string, roomId: string): Promise<void> {
    const room = await this.prisma.room.findFirst({ where: { id: roomId, userId, deletedAt: null }, select: { id: true } });
    if (!room) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
  }

  async putCrop(userId: string, roomId: string, objectRef: string, index: number, azimuthBin: number, body: Buffer, kind: CropKind = 'MATCH'): Promise<ObjectCropStoredResponse> {
    await this.assertRoom(userId, roomId, [kind]);
    const limits = cropLimits(kind);
    const label = kind === 'GEN' ? '1 MB' : '200 KB';
    if (!Number.isInteger(index) || index < 0 || index >= limits.maxPerObject) throw badCrop(`index must be 0-${limits.maxPerObject - 1}`);
    if (!Number.isInteger(azimuthBin) || azimuthBin < 0 || azimuthBin >= limits.bins) throw badCrop(`azimuth bin must be an integer 0-${limits.bins - 1}`);
    if (body.length < 1 || body.length > limits.maxBytes) throw badCrop(`the crop is empty or larger than ${label}`);
    const size = inspectJpeg(body);
    if (!size) throw badCrop('the body is not a JPEG');
    if (size.width > CROP_MAX_SIDE || size.height > CROP_MAX_SIDE) throw badCrop(`a crop side is longer than ${CROP_MAX_SIDE} px`);
    const sha256 = sha256Hex(body);

    const where = { roomId_objectRef_kind_index: { roomId, objectRef, kind, index } };
    const existing = await this.prisma.roomObjectCrop.findUnique({ where });
    if (existing?.sha256 === sha256) {
      // An idempotent retry; only a changed azimuth bin is written (the image is the same).
      if (existing.azimuthBin !== azimuthBin) await this.prisma.roomObjectCrop.update({ where: { id: existing.id }, data: { azimuthBin } });
      return { objectRef, kind, index, sha256, bytes: body.length, status: 'unchanged' };
    }

    const key = cropStorageKey(userId, roomId, objectRef, index, kind);
    const data = { userId, sha256, bytes: body.length, width: size.width, height: size.height, azimuthBin, storageKey: key, createdAt: new Date() };
    // The row first, under a lock on the room's row: the cap count, the "room not deleted" check and the write are one unit, so
    // concurrent uploads cannot pass the cap together and a room deleted meanwhile is refused. A crop that lands after a
    // later room delete is removed by the retention sweep (rows of deleted rooms).
    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM rooms WHERE id = ${roomId} AND user_id = ${userId} AND deleted_at IS NULL FOR UPDATE`;
      if (!locked.length) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
      const current = await tx.roomObjectCrop.findUnique({ where, select: { id: true } });
      if (!current && (await tx.roomObjectCrop.count({ where: { roomId, kind } })) >= limits.maxPerRoom) {
        throw badCrop(`a room keeps at most ${limits.maxPerRoom} ${kind} crops`);
      }
      await tx.roomObjectCrop.upsert({
        where,
        create: { roomId, objectRef, kind, index, ...data },
        // A different image invalidates the old selection metadata.
        update: { ...data, meta: Prisma.DbNull },
      });
    });
    try {
      await this.storage.put(key, body, 'image/jpeg', { metadata: { sha256 } });
    } catch (error) {
      await this.rollback(roomId, objectRef, kind, index, key, existing);
      throw error;
    }
    return { objectRef, kind, index, sha256, bytes: body.length, status: 'stored' };
  }

  /** The object write failed after the row was written: put the row back as it was (the old object is untouched) or drop it. */
  private async rollback(roomId: string, objectRef: string, kind: CropKind, index: number, key: string, previous: Awaited<ReturnType<PrismaService['roomObjectCrop']['findUnique']>>): Promise<void> {
    const where = { roomId_objectRef_kind_index: { roomId, objectRef, kind, index } };
    try {
      if (!previous) {
        await this.prisma.roomObjectCrop.deleteMany({ where: { roomId, objectRef, kind, index } });
        return;
      }
      const { id: _id, roomId: _r, objectRef: _o, kind: _k, index: _i, meta, ...rest } = previous;
      await this.prisma.roomObjectCrop.update({ where, data: { ...rest, meta: (meta ?? Prisma.DbNull) as Prisma.InputJsonValue } });
    } catch (error) {
      // Cannot restore: fail closed, no row that describes bytes the bucket does not hold.
      this.log.warn({ event: 'object_crops.rollback_failed', roomId, err: redact((error as Error).message) });
      await this.prisma.roomObjectCrop.deleteMany({ where: { roomId, objectRef, kind, index } }).catch(() => undefined);
      await this.storage.delete(key).catch(() => undefined);
    }
  }

  async setManifest(userId: string, roomId: string, dto: ObjectCropManifestDto): Promise<{ updated: number }> {
    await this.assertRoom(userId, roomId, dto.objects.some((o) => o.crops.some((c) => c.kind === 'GEN')) ? ['MATCH', 'GEN'] : ['MATCH']);
    let updated = 0;
    for (const object of dto.objects) {
      for (const crop of object.crops) {
        const kind: CropKind = crop.kind ?? 'MATCH';
        const limits = cropLimits(kind);
        if (crop.index >= limits.maxPerObject) throw badCrop(`${kind} crop index must be 0-${limits.maxPerObject - 1}`);
        if (Buffer.byteLength(JSON.stringify(crop.meta)) > limits.metaMaxBytes) throw badCrop(`crop metadata is larger than ${kind === 'GEN' ? '8' : '4'} KB`);
        const result = await this.prisma.roomObjectCrop.updateMany({
          where: { roomId, userId, objectRef: object.objectRef.toLowerCase(), kind, index: crop.index },
          data: { meta: crop.meta as Prisma.InputJsonValue },
        });
        updated += result.count;
      }
    }
    // RS-01: GEN metadata quality, observation only (counts in the log; never rejects, never changes a row).
    if (dto.objects.some((o) => o.crops.some((c) => c.kind === 'GEN'))) await this.observeGenMeta(userId, roomId, dto);
    // M9-4 §3.2: the manifest is the completion signal of the crop upload. After the writes, never failing the request.
    await this.matcher?.onCropManifest(roomId);
    return { updated };
  }

  /** RS-01 observation mode: DQ rule counts of the manifest's GEN metadata. Logs counts only (no ids, no values); never throws. */
  private async observeGenMeta(userId: string, roomId: string, dto: ObjectCropManifestDto): Promise<void> {
    try {
      const rows = await this.prisma.roomObjectCrop.findMany({
        where: { roomId, userId, kind: 'GEN' },
        select: { objectRef: true, index: true, width: true, height: true, bytes: true },
      });
      const stored = new Map<string, StoredCrop>(rows.map((r) => [`${r.objectRef.toLowerCase()}/${r.index}`, { width: r.width, height: r.height, bytes: r.bytes }]));
      this.log.log({ event: 'object_crops.gen_meta_observed', mode: 'observe', ...observeGenManifest(dto.objects, stored) });
    } catch (error) {
      this.log.warn({ event: 'object_crops.gen_meta_observe_failed', err: redact(String((error as Error | undefined)?.message ?? error)) });
    }
  }

  async list(userId: string, roomId: string): Promise<ObjectCropListResponse> {
    await this.assertRoom(userId, roomId);
    const rows = await this.prisma.roomObjectCrop.findMany({
      where: { roomId, userId },
      orderBy: [{ objectRef: 'asc' }, { kind: 'asc' }, { index: 'asc' }],
    });
    return {
      crops: rows.map((r) => ({
        objectRef: r.objectRef,
        kind: r.kind as CropKind,
        index: r.index,
        sha256: r.sha256,
        bytes: r.bytes,
        width: r.width,
        height: r.height,
        azimuthBin: r.azimuthBin,
        meta: (r.meta as Record<string, unknown> | null) ?? null,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  async deleteAll(userId: string, roomId: string): Promise<{ deleted: number }> {
    await this.assertOwnedRoom(userId, roomId);
    const deleted = await this.purgeRoom(userId, roomId);
    await this.matcher?.dropPhotoRunsWithoutCrops({ roomId, userId }); // M9-4: proposals made from photos that are gone
    return { deleted };
  }

  /**
   * Deletes the objects under `prefix` that pass `filter` (the complete listing, no cap), then the rows in `rowWhere` whose
   * object was deleted or was never there. A row whose object could not be deleted stays (the next purge or sweep retries it)
   * and the call throws after the clean-up, so a partial purge is never reported as done.
   */
  private async purgeScope(prefix: string, filter: (key: string) => boolean, rowWhere: Prisma.RoomObjectCropWhereInput): Promise<number> {
    const failed: string[] = [];
    if (this.storage.enabled) {
      for (const key of await this.storage.list(prefix)) {
        if (!filter(key)) continue;
        try {
          await this.storage.delete(key);
        } catch {
          failed.push(key);
        }
      }
    }
    const where: Prisma.RoomObjectCropWhereInput = failed.length ? { AND: [rowWhere, { storageKey: { notIn: failed } }] } : rowWhere;
    const removed = (await this.prisma.roomObjectCrop.deleteMany({ where })).count;
    if (failed.length) throw new Error(`${failed.length} crop objects could not be deleted`); // no prefix: it holds the account and room ids
    return removed;
  }

  /** Deletes every object under the room's prefix (also orphans without a row), then the rows. Returns the row count. */
  async purgeRoom(userId: string, roomId: string, kinds?: readonly CropKind[]): Promise<number> {
    assertUuids(userId, roomId);
    if (kinds && !kinds.includes('MATCH')) {
      return this.purgeScope(roomCropPrefix(userId, roomId), (key) => GEN_CROP_KEY.test(key), { roomId, userId, kind: { in: [...kinds] } });
    }
    return this.purgeScope(roomCropPrefix(userId, roomId), () => true, { roomId, userId });
  }

  /**
   * M9-3W: crops (all kinds, or only `opts.kinds`: a GEN-only withdrawal keeps the MATCH crops) and generated models (D11) of one
   * room (`roomId`) or of the whole account. Both parts always run;
   * a failure in one never stops the other. `purge` is `pending` when something could not be deleted: the rows (crops) and the
   * `generatedModel` fields (models) that are left are the retryable marker, and the retention sweep finishes the job.
   * Idempotent. Never throws for a storage failure; counts only, no ids, in the log.
   */
  async purgeObjectData(userId: string, roomId?: string, opts: { kinds?: readonly CropKind[] } = {}): Promise<{ purge: 'done' | 'pending'; crops: number; generated: GeneratedPurgeResult }> {
    assertUuids(userId, ...(roomId ? [roomId] : []));
    let failed = 0;
    let crops = 0;
    try {
      crops = roomId ? await this.purgeRoom(userId, roomId, opts.kinds) : await this.purgeUser(userId, opts.kinds);
    } catch (error) {
      failed++;
      this.log.warn({ event: 'object_crops.purge_failed', scope: roomId ? 'room' : 'account', err: redact((error as Error).message) });
    }
    let generated = noGeneratedPurge();
    if (this.generated) {
      try {
        generated = await this.generated.purgeGenerated(userId, roomId);
      } catch (error) {
        failed++;
        this.log.warn({ event: 'generated_models.purge_failed', scope: roomId ? 'room' : 'account', err: redact((error as Error).message) });
      }
    }
    // M9-4: PHOTO match runs whose crops are gone go with them (the rows that remain after a failed purge keep their runs: the sweep retries).
    await this.matcher?.dropPhotoRunsWithoutCrops(roomId ? { roomId, userId } : { userId });
    const pending = failed > 0 || generated.failed > 0;
    this.log.log({ event: 'object_data.purged', scope: roomId ? 'room' : 'account', purge: pending ? 'pending' : 'done', crops, ...generated });
    return { purge: pending ? 'pending' : 'done', crops, generated };
  }

  /** Room delete: crops and generated models have no undo window. Never fails the delete; the retention sweep removes what this could not. */
  async purgeRoomBestEffort(userId: string, roomId: string): Promise<void> {
    await this.purgeObjectData(userId, roomId).catch((error: Error) => this.log.warn({ event: 'object_data.purge_failed', err: redact(error.message) }));
  }

  /**
   * Flag removal, CAPTURE withdrawal and account deletion: every crop and generated model of the account, objects first.
   * Account deletion (users/account-deletion.service.ts, M9-3D) calls `purgeObjectData`, which wraps this; the retention sweep
   * removes crops and models of soft-deleted accounts as the backstop.
   */
  async purgeUser(userId: string, kinds?: readonly CropKind[]): Promise<number> {
    assertUuids(userId);
    const prefix = `u/${userId}/rooms/`;
    // M9-3b: `kinds` without MATCH (a generation-consent withdrawal) removes only the GEN photos; anything else removes all.
    if (kinds && !kinds.includes('MATCH')) {
      return this.purgeScope(prefix, (key) => key.startsWith(prefix) && CROP_KEY.test(key) && GEN_CROP_KEY.test(key), { userId, kind: { in: [...kinds] } });
    }
    return this.purgeScope(prefix, (key) => key.startsWith(prefix) && CROP_KEY.test(key), { userId });
  }

  /** Every crop of every account (the purge script's `--all`): objects under `u/` first, then all rows. */
  async purgeAll(): Promise<number> {
    return this.purgeScope('u/', (key) => CROP_KEY.test(key), {});
  }

  async purgeUserBestEffort(userId: string, opts: { kinds?: readonly CropKind[] } = {}): Promise<{ purge: 'done' | 'pending' } | undefined> {
    // Concurrent withdrawals of one account share one purge (a retry storm must not list the buckets many times over).
    const slot = `${userId}:${opts.kinds?.join(',') ?? 'all'}`;
    const running = this.inflight.get(slot);
    if (running) return running;
    const job = this.purgeObjectData(userId, undefined, opts).then(
      (r) => ({ purge: r.purge }),
      (error: Error) => {
        this.log.warn({ event: 'object_data.purge_failed', err: redact(error.message) });
        return undefined;
      },
    );
    this.inflight.set(slot, job);
    void job.finally(() => this.inflight.delete(slot));
    return job;
  }

  /**
   * Retention sweep: crops older than 30 days, crops of deleted rooms or accounts, crops of accounts that no longer have
   * ROOM_DETECTOR (the catch-all for a flag removed outside the admin route) and crops of accounts that withdrew CAPTURE. Rows are visited in id order in batches of 200;
   * each object delete is tried on its own, a row whose delete failed is kept (and counted) and never blocks the rows after it.
   */
  async sweep(now = new Date(), db: Db = this.prisma): Promise<{ removed: number; failed: number }> {
    const cutoff = new Date(now.getTime() - CROP_RETENTION_DAYS * 86_400_000);
    const due: Prisma.RoomObjectCropWhereInput = {
      OR: [
        { createdAt: { lt: cutoff } },
        { room: { deletedAt: { not: null } } },
        { user: { deletedAt: { not: null } } },
        { user: { NOT: { features: { has: UserFeature.ROOM_DETECTOR } } } },
        // M9-3W: CAPTURE withdrawn and not granted again (the catch-all for a withdrawal whose purge failed).
        { user: withdrawnCapture },
        // M9-3b: photo consent withdrawn and not granted again (DETECTOR and OBJECT_PHOTOS withdrawals withdraw it), and the
        // generation photos alone when only the generation consent was withdrawn.
        { user: withdrawnConsent('OBJECT_PHOTOS') },
        { kind: 'GEN', user: withdrawnConsent('OBJECT_PHOTOS_GEN') },
      ],
    };
    let removed = 0;
    let failed = 0;
    let cursor: string | undefined;
    for (;;) {
      const rows = await db.roomObjectCrop.findMany({
        where: cursor ? { AND: [due, { id: { gt: cursor } }] } : due,
        select: { id: true, storageKey: true },
        take: 200,
        orderBy: { id: 'asc' },
      });
      if (!rows.length) return { removed, failed };
      cursor = rows[rows.length - 1]!.id;
      const done: string[] = [];
      for (const row of rows) {
        try {
          if (this.storage.enabled) await this.storage.delete(row.storageKey);
          done.push(row.id);
        } catch (error) {
          failed++;
          this.log.warn({ event: 'object_crops.sweep_row_failed', id: row.id, err: redact((error as Error).message) });
        }
      }
      if (done.length) removed += (await db.roomObjectCrop.deleteMany({ where: { id: { in: done } } })).count;
    }
  }

  /** The scheduled sweep: only the process that gets the database advisory lock runs it (null: another one does). */
  async sweepExclusive(now = new Date()): Promise<{ removed: number; failed: number; generated?: GeneratedPurgeResult } | null> {
    const result = await this.prisma.$transaction(
      async (tx) => {
        const [row] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(${SWEEP_LOCK_KEY}::bigint) AS locked`;
        if (!row?.locked) return null;
        const crops = await this.sweep(now, tx);
        // M9-4 P3 (review S1/N4): the detection summaries and their copies in the match proposals of deleted rooms and accounts, and of accounts without ROOM_DETECTOR.
        await sweepSurfaceData(tx);
        // Audit 2026-11-15: runs and review state of soft-deleted rooms (a best-effort `dropRoomRuns` that failed leaves them).
        await sweepDeletedRoomMatchData(tx);
        // M9-3W: the D11 pass (generated models). It uses its own connections; the lock is held until this returns.
        const generated = this.generated ? addGeneratedPurge(noGeneratedPurge(), await this.generated.sweepGenerated(now)) : undefined;
        return generated ? { ...crops, generated } : crops;
      },
      { timeout: 600_000, maxWait: 5_000 },
    );
    // M9-4: after the commit (the crop rows are gone for every connection), the PHOTO runs of rooms without crops go too.
    if (result) await this.matcher?.dropPhotoRunsWithoutCrops();
    return result;
  }
}
