import { Injectable, Logger } from '@nestjs/common';
import { GENERATED_MODEL_KEY } from '@keyif/scene-schema';
import { type ConsentType, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { UUID_LOWER } from './object-crops';

/** Counts only, never ids. `failed > 0` means the job is `pending`: the failed objects (and their document fields) are still there. */
export interface GeneratedPurgeResult {
  /** Objects deleted from the asset bucket. */
  objects: number;
  /** `generatedModel` fields removed from room documents. */
  cleared: number;
  /** Keys left alone: still referenced by a room outside the purge scope, or not under one of the account's own room prefixes. */
  kept: number;
  failed: number;
}

export const noGeneratedPurge = (): GeneratedPurgeResult => ({ objects: 0, cleared: 0, kept: 0, failed: 0 });
export const addGeneratedPurge = (a: GeneratedPurgeResult, b: GeneratedPurgeResult): GeneratedPurgeResult => ({
  objects: a.objects + b.objects,
  cleared: a.cleared + b.cleared,
  kept: a.kept + b.kept,
  failed: a.failed + b.failed,
});

/** A message safe to log or print: every UUID (user, room, key part) is replaced, so no account or room id leaks through an error. */
export const redact = (message: string): string => message.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>');

/** `gen/<roomId>/<uuid>.glb`: the only place a generated model lives (`gen place`, M9-1c). */
export const generatedPrefix = (roomId: string): string => `gen/${roomId}/`;
/** The room segment of a valid generated-model key, or null for any other shape. */
export const generatedKeyRoom = (key: string): string | null => {
  if (!GENERATED_MODEL_KEY.test(key)) return null;
  const room = key.split('/')[1]!;
  return UUID_LOWER.test(room) ? room : null;
};

/**
 * The account withdrew a consent and did not grant it again. (Accounts that never granted it are not touched: crops and models
 * written before the consent API existed stay until the owner decides what to do with them.)
 */
export const withdrawnConsent = (type: ConsentType) =>
  ({
    consents: {
      some: { type, withdrawnAt: { not: null } },
      none: { type, withdrawnAt: null },
    },
  }) satisfies Prisma.UserWhereInput;

/** The account's CAPTURE consent was withdrawn and not granted again. */
export const withdrawnCapture = withdrawnConsent('CAPTURE');

interface RoomDoc {
  capturedObjects?: unknown[];
}
const objectKey = (o: unknown): string | null => {
  const key = (o as { generatedModel?: { key?: unknown } } | null)?.generatedModel?.key;
  return typeof key === 'string' ? key : null;
};
const BATCH = 200;

/**
 * M9-3W (§7, D11): removes generated 3D models (GLB objects in the public asset bucket and the `generatedModel` fields of
 * room documents). Called on CAPTURE withdrawal, room delete, flag removal and by the retention sweep.
 *
 * Safety rules:
 *  - a key is deleted only if it has the exact `gen/<uuid>/<uuid>.glb` shape AND its room segment is one of the account's
 *    own rooms (so nothing outside the account's own prefixes can ever be deleted, whatever a document claims);
 *  - a key that a room outside the purge scope still references (another room of the account on a room purge, any room of
 *    another account) is kept; the field of the purged room is still cleared;
 *  - order: objects first, then the document fields. A field whose object could not be deleted stays: it is the retry marker
 *    the next sweep finds (rooms of deleted accounts, deleted rooms, withdrawn accounts). Unreferenced objects under the
 *    room's own prefix (left by a re-place) are found by listing the prefix;
 *  - idempotent: a second run finds nothing and returns zeros.
 * A document edit keeps the row lock and bumps `updated_at`, so clients refetch and a stale edit is refused.
 */
@Injectable()
export class GeneratedModelsPurge {
  private readonly log = new Logger(GeneratedModelsPurge.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** One room (`roomId`, which must belong to the account) or every room of the account, deleted ones included. */
  async purgeGenerated(userId: string, roomId?: string): Promise<GeneratedPurgeResult> {
    if (!UUID_LOWER.test(userId) || (roomId !== undefined && !UUID_LOWER.test(roomId))) throw new Error('purgeGenerated: ids must be lower-case UUIDs');
    const own = new Set((await this.prisma.room.findMany({ where: { userId }, select: { id: true } })).map((r) => r.id));
    const targets = roomId === undefined ? [...own] : own.has(roomId) ? [roomId] : [];
    let total = noGeneratedPurge();
    const gone = new Set<string>(); // deleted earlier in this call (an account purge visits every room)
    for (const id of targets) total = addGeneratedPurge(total, await this.purgeRoomModels(userId, id, own, roomId === undefined, gone));
    if (total.objects || total.cleared || total.failed) this.log.log({ event: 'generated_models.purged', ...total });
    return total;
  }

  private async purgeRoomModels(userId: string, roomId: string, own: ReadonlySet<string>, wholeAccount: boolean, gone: Set<string>): Promise<GeneratedPurgeResult> {
    const result = noGeneratedPurge();
    const room = await this.prisma.room.findFirst({ where: { id: roomId, userId }, select: { document: true } });
    if (!room) return result;
    const referenced = new Set<string>();
    for (const o of (room.document as RoomDoc | null)?.capturedObjects ?? []) {
      const key = objectKey(o);
      if (key) referenced.add(key);
    }
    let listed: string[];
    try {
      listed = await this.storage.listKeys(generatedPrefix(roomId));
    } catch {
      // Cannot see what is under the prefix: change nothing (no field is cleared), so the marker stays and the next run retries.
      result.failed++;
      return result;
    }
    const clear = new Set<string>();
    const all = new Set([...referenced, ...listed]);
    const shared = await this.referencedOutside(
      [...all].filter((key) => { const owner = generatedKeyRoom(key); return owner !== null && own.has(owner); }),
      userId, roomId, wholeAccount,
    );
    for (const key of all) {
      const owner = generatedKeyRoom(key);
      if (owner === null || !own.has(owner)) {
        // Not a generated-model shape, or not under this account's own rooms: never delete. A bad reference is just dropped.
        result.kept++;
        if (referenced.has(key)) clear.add(key);
        continue;
      }
      if (gone.has(key)) {
        if (referenced.has(key)) clear.add(key);
        continue;
      }
      if (shared.has(key)) {
        result.kept++;
        if (referenced.has(key)) clear.add(key);
        continue;
      }
      try {
        await this.storage.deleteStrict(key);
        result.objects++;
        gone.add(key);
        if (referenced.has(key)) clear.add(key);
      } catch {
        result.failed++;
      }
    }
    if (clear.size) result.cleared += await this.clearFields(roomId, userId, clear);
    return result;
  }

  /**
   * Which of `keys` another room (outside the purge scope) still references, in one query. Note: there is no index on the
   * document; this scans `rooms` once per purged room. Fine for the test-account scale; add a GIN index (a migration) first if
   * the purge ever runs on many rooms.
   */
  private async referencedOutside(keys: string[], userId: string, roomId: string, wholeAccount: boolean): Promise<Set<string>> {
    if (!keys.length) return new Set();
    const outside = wholeAccount ? Prisma.sql`r.user_id IS DISTINCT FROM ${userId}` : Prisma.sql`r.id <> ${roomId}`;
    const rows = await this.prisma.$queryRaw<{ key: string }[]>(Prisma.sql`
      SELECT DISTINCT k.key FROM unnest(${keys}::text[]) AS k(key)
      JOIN rooms r ON r.document @> jsonb_build_object('capturedObjects', jsonb_build_array(jsonb_build_object('generatedModel', jsonb_build_object('key', k.key))))
      WHERE ${outside}`);
    return new Set(rows.map((r) => r.key));
  }

  /** Removes `generatedModel` from the objects whose key is in `keys`, under the room's row lock. Returns the number removed. */
  private async clearFields(roomId: string, userId: string, keys: ReadonlySet<string>): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ document: RoomDoc }[]>`SELECT document FROM rooms WHERE id = ${roomId} AND user_id = ${userId} FOR UPDATE`;
      const doc = rows[0]?.document;
      if (!doc || !Array.isArray(doc.capturedObjects)) return 0;
      let removed = 0;
      const capturedObjects = doc.capturedObjects.map((o) => {
        const key = objectKey(o);
        if (key === null || !keys.has(key)) return o;
        removed++;
        const { generatedModel: _gone, ...rest } = o as Record<string, unknown>;
        return rest;
      });
      if (!removed) return 0;
      await tx.$executeRaw`UPDATE rooms SET document = ${JSON.stringify({ ...doc, capturedObjects })}::jsonb,
        updated_at = GREATEST(date_trunc('milliseconds', now() AT TIME ZONE 'UTC'), updated_at + interval '1 millisecond') WHERE id = ${roomId}`;
      return removed;
    });
  }

  /**
   * Retry pass of the retention sweep. Targets: rooms that still carry a `generatedModel` and are deleted, belong to a deleted
   * account, a withdrawn-CAPTURE account or an account without ROOM_DETECTOR; plus (to find orphan objects) rooms deleted in
   * the last `recentDays` days, rooms of withdrawn-CAPTURE accounts and rooms updated in the last `recentDays` days of accounts without
   * ROOM_DETECTOR. `purgeGenerated` is per account and room.
   */
  async sweepGenerated(now = new Date(), recentDays = 30): Promise<GeneratedPurgeResult> {
    const withGenerated = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM rooms WHERE user_id IS NOT NULL AND jsonb_path_exists(document, '$.capturedObjects[*].generatedModel')`;
    const outOfScope = {
      OR: [
        { deletedAt: { not: null } },
        { user: { deletedAt: { not: null } } },
        { user: withdrawnCapture },
        // M9-3b: generation consent withdrawn (OBJECT_PHOTOS and DETECTOR withdrawals withdraw it too).
        { user: withdrawnConsent('OBJECT_PHOTOS_GEN') },
        { user: { NOT: { features: { has: 'ROOM_DETECTOR' as const } } } },
      ],
    } satisfies Prisma.RoomWhereInput;
    const targets = new Map<string, string>();
    for (let i = 0; i < withGenerated.length; i += BATCH) {
      const rooms = await this.prisma.room.findMany({ where: { id: { in: withGenerated.slice(i, i + BATCH).map((r) => r.id) }, ...outOfScope }, select: { id: true, userId: true } });
      for (const r of rooms) if (r.userId) targets.set(r.id, r.userId);
    }
    const cutoff = new Date(now.getTime() - recentDays * 86_400_000);
    const orphanCandidates = await this.prisma.room.findMany({
      where: {
        userId: { not: null },
        OR: [
          { deletedAt: { gte: cutoff } },
          { user: withdrawnCapture },
          { user: withdrawnConsent('OBJECT_PHOTOS_GEN') },
          // Flag removed: bounded by recent activity so the daily listing does not walk every room of every account.
          { updatedAt: { gte: cutoff }, user: { NOT: { features: { has: 'ROOM_DETECTOR' as const } } } },
        ],
      },
      select: { id: true, userId: true },
    });
    for (const r of orphanCandidates) if (r.userId) targets.set(r.id, r.userId);
    let total = noGeneratedPurge();
    for (const [roomId, userId] of targets) {
      try {
        total = addGeneratedPurge(total, await this.purgeGenerated(userId, roomId));
      } catch (error) {
        total.failed++;
        this.log.warn({ event: 'generated_models.sweep_room_failed', err: redact((error as Error).message) });
      }
    }
    return total;
  }
}
