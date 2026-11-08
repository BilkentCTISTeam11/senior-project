import { BadRequestException, Injectable, Logger, NotFoundException, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { Prisma, UserFeature } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PrivateStorageService } from '../storage/private-storage.service';
import { DetectorAccountGate } from './detector-account-gate';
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
} from './object-crops';

/** Arbitrary constant: the lock id of the retention sweep (one process sweeps at a time). */
const SWEEP_LOCK_KEY = 90_001_001;
const CROP_KEY = /^u\/[^/]+\/rooms\/[^/]+\/crops\//;
type Db = Prisma.TransactionClient | PrismaService;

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

  constructor(
    private readonly prisma: PrismaService,
    private readonly gate: DetectorAccountGate,
    private readonly storage: PrivateStorageService,
  ) {}

  /** Retention: one sweep shortly after boot and then daily (the API runs one replica). The script runs it on demand. */
  onApplicationBootstrap(): void {
    if (!this.storage.enabled) return;
    const run = () =>
      void this.sweepExclusive().then(
        (r) => r && (r.removed || r.failed) && this.log.log({ event: 'object_crops.swept', ...r }),
        (err: Error) => this.log.warn({ event: 'object_crops.sweep_failed', err: err.message }),
      );
    setTimeout(run, 60_000).unref();
    this.timer = setInterval(run, 86_400_000);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async assertRoom(userId: string, roomId: string): Promise<void> {
    if (!this.storage.enabled || !(await this.gate.isAllowed(userId))) throw disabled();
    await this.assertOwnedRoom(userId, roomId);
  }

  /** The caller owns the (not deleted) room. No flag or plan check: an owner can always delete their own crops. */
  private async assertOwnedRoom(userId: string, roomId: string): Promise<void> {
    const room = await this.prisma.room.findFirst({ where: { id: roomId, userId, deletedAt: null }, select: { id: true } });
    if (!room) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
  }

  async putCrop(userId: string, roomId: string, objectRef: string, index: number, azimuthBin: number, body: Buffer, kind: CropKind = 'MATCH'): Promise<ObjectCropStoredResponse> {
    await this.assertRoom(userId, roomId);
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
      this.log.warn({ event: 'object_crops.rollback_failed', roomId, err: (error as Error).message });
      await this.prisma.roomObjectCrop.deleteMany({ where: { roomId, objectRef, kind, index } }).catch(() => undefined);
      await this.storage.delete(key).catch(() => undefined);
    }
  }

  async setManifest(userId: string, roomId: string, dto: ObjectCropManifestDto): Promise<{ updated: number }> {
    await this.assertRoom(userId, roomId);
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
    return { updated };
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
    return { deleted: await this.purgeRoom(userId, roomId) };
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
    if (failed.length) throw new Error(`${failed.length} crop objects could not be deleted under ${prefix}`);
    return removed;
  }

  /** Deletes every object under the room's prefix (also orphans without a row), then the rows. Returns the row count. */
  async purgeRoom(userId: string, roomId: string): Promise<number> {
    return this.purgeScope(roomCropPrefix(userId, roomId), () => true, { roomId });
  }

  /** Room delete: crops have no undo window. Never fails the delete; the retention sweep removes what this could not. */
  async purgeRoomBestEffort(userId: string, roomId: string): Promise<void> {
    try {
      await this.purgeRoom(userId, roomId);
    } catch (error) {
      this.log.warn({ event: 'object_crops.purge_failed', roomId, err: (error as Error).message });
    }
  }

  /**
   * Flag removal and account deletion: every crop of the account, objects first. No account-deletion path exists in the API
   * yet; whoever adds one must call this (the retention sweep removes crops of soft-deleted accounts as the backstop).
   */
  async purgeUser(userId: string): Promise<number> {
    return this.purgeScope(`u/${userId}/rooms/`, (key) => CROP_KEY.test(key), { userId });
  }

  /** Every crop of every account (the purge script's `--all`): objects under `u/` first, then all rows. */
  async purgeAll(): Promise<number> {
    return this.purgeScope('u/', (key) => CROP_KEY.test(key), {});
  }

  async purgeUserBestEffort(userId: string): Promise<void> {
    try {
      await this.purgeUser(userId);
    } catch (error) {
      this.log.warn({ event: 'object_crops.purge_failed', userId, err: (error as Error).message });
    }
  }

  /**
   * Retention sweep: crops older than 30 days, crops of deleted rooms or accounts, and crops of accounts that no longer have
   * ROOM_DETECTOR (the catch-all for a flag removed outside the admin route). Rows are visited in id order in batches of 200;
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
          this.log.warn({ event: 'object_crops.sweep_row_failed', id: row.id, err: (error as Error).message });
        }
      }
      if (done.length) removed += (await db.roomObjectCrop.deleteMany({ where: { id: { in: done } } })).count;
    }
  }

  /** The scheduled sweep: only the process that gets the database advisory lock runs it (null: another one does). */
  async sweepExclusive(now = new Date()): Promise<{ removed: number; failed: number } | null> {
    return this.prisma.$transaction(
      async (tx) => {
        const [row] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(${SWEEP_LOCK_KEY}::bigint) AS locked`;
        return row?.locked ? this.sweep(now, tx) : null;
      },
      { timeout: 600_000, maxWait: 5_000 },
    );
  }
}
