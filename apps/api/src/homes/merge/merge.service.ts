import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { mergeRoomIntoZone, stairRoomEligible, type MergeSide, type MergeSummary } from '@keyif/scene-engine';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { ConnectionSource, Prisma, type Room } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RoomsService } from '../../rooms/rooms.service';
import { HomesService, LIVE_SPACE, notFound, type HomeDetailView, type LockedSpace } from '../homes.service';
import { designHasContent, mergeRefusalException, mergeTooLarge, openingIdMapWithMovedStructureOpenings, planMergeConnections, type MergeConnectionPlan } from './merge.rules';
import type { MergeSpaceDto } from './dto/merge.dto';

type Tx = Prisma.TransactionClient;

export interface MergeConnectionsView {
  removed: number;
  repointed: number;
  stale: number;
}
export type MergeSummaryView = MergeSummary & { connections: MergeConnectionsView };
export interface MergeSpaceView {
  home?: HomeDetailView;
  merge?: MergeSummaryView;
  replay?: true;
}

/** What `plan` decided, read from the stored state: nothing in it is written yet. */
interface MergePlan {
  summary: MergeSummaryView;
  a: LockedSpace;
  b: LockedSpace;
  aRoom: Room;
  bRoomId: string;
  bRoomName: string;
  /** The live designs of B the plan saw (all empty): the only ones the merge may soft-delete (spec §5 step 10). */
  bDesignIds: string[];
  prepared: ReturnType<RoomsService['prepareMergeDocument']>;
  connections: MergeConnectionPlan;
}

/**
 * P3-4d S2: "B becomes a zone of A" (docs/tasks/mobile/P3-4d-nested-rooms-to-zones.md §3, §5). A module of its own because it needs
 * both RoomsService (the document goes through its validators) and HomesService (the home lock and the room-side hooks).
 */
@Injectable()
export class HomeMergeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly homes: HomesService,
    private readonly rooms: RoomsService,
  ) {}

  /**
   * Replay check first (a retry after a lost response would meet HOME_CHANGED, the merge bumped the home), then, in one transaction,
   * lock order home (`HomesService.lock`, 409 HOME_CHANGED on a stale `baseUpdatedAt`) → both `home_spaces` rows → both `rooms` rows →
   * the live designs of both rooms (each set in id order, FOR NO KEY UPDATE: a design create reads the space FOR SHARE and a design
   * save the room FOR SHARE, so both wait) → `plan` on the locked rows → writes. A dry run takes no lock and writes nothing.
   */
  async merge(userId: string, homeId: string, spaceId: string, dto: MergeSpaceDto): Promise<MergeSpaceView> {
    if (dto.intoSpaceId === spaceId)
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'intoSpaceId must be another space than the one in the path.' });
    if (dto.dryRun === true) return { merge: (await this.plan(this.prisma, userId, homeId, spaceId, dto)).summary };
    if (dto.baseUpdatedAt === undefined)
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'baseUpdatedAt is required unless dryRun is true.' });
    if (await this.alreadyMerged(userId, homeId, spaceId, dto.intoSpaceId)) return { home: await this.homes.get(userId, homeId), replay: true };
    const done = await this.prisma.$transaction(async (tx) => {
      await this.homes.lock(tx, userId, homeId, dto.baseUpdatedAt);
      const spaces = await tx.$queryRaw<{ room_id: string }[]>`
        SELECT room_id FROM home_spaces WHERE id IN (${spaceId}, ${dto.intoSpaceId}) AND home_id = ${homeId} ORDER BY id FOR NO KEY UPDATE`;
      if (spaces.length === 2) {
        const roomIds = Prisma.join(spaces.map((s) => s.room_id).sort());
        await tx.$queryRaw`SELECT id FROM rooms WHERE id IN (${roomIds}) ORDER BY id FOR NO KEY UPDATE`;
        await tx.$queryRaw`SELECT id FROM designs WHERE room_id IN (${roomIds}) AND deleted_at IS NULL ORDER BY id FOR NO KEY UPDATE`;
      }
      const plan = await this.plan(tx, userId, homeId, spaceId, dto);
      await this.rooms.writeMergeInTx(tx, userId, plan.aRoom, plan.prepared);
      await tx.homeConnection.deleteMany({ where: { id: { in: plan.connections.deletes } } });
      for (const u of plan.connections.updates)
        await tx.homeConnection.update({ where: { id: u.id }, data: { ...u.data, source: ConnectionSource.USER } });
      // As RoomsService.remove, through the same helper: B's room (detection summary cleared) and the empty designs the plan saw are
      // soft-deleted, its space row stays. Spec §5 step 10: a live design of B the plan did not see (it cannot appear under the locks,
      // so this is a guard, not a path) rolls everything back as ROOM_HAS_DESIGN.
      const now = new Date();
      const removed = await this.rooms.softDeleteRoomInTx(tx, userId, plan.bRoomId, now, { onlyDesigns: plan.bDesignIds });
      if (!removed.deleted) throw new ConflictException({ code: 'ROOM_CHANGED', message: 'The room changed. Reload and try again.' });
      if (removed.remainingDesigns > 0)
        throw mergeRefusalException('ROOM_HAS_DESIGN', { roomId: plan.bRoomId, name: plan.bRoomName, count: removed.remainingDesigns }, new Map([[plan.bRoomId, removed.remainingDesigns]]));
      await this.homes.afterRoomDocument(tx, plan.a, plan.prepared.originShift, plan.prepared.document);
      await this.homes.afterRoomDeleted(tx, plan.b, now);
      return { plan, home: await this.homes.get(userId, homeId, tx) };
    });
    // After commit, like every capture write: a failed enqueue never fails the merge (the worker sweep recovers the PENDING row).
    // The same follow-ups as `RoomsService.update` (capture check and matcher for A) and `RoomsService.remove` (B's match runs).
    if (done.plan.prepared.changed) {
      await this.rooms.enqueueCapture(done.plan.aRoom.id);
      await this.rooms.enqueueMatch(done.plan.aRoom.id);
    }
    await this.rooms.afterRoomRemoved(userId, done.plan.bRoomId, { purgeObjectData: false });
    return { home: done.home, merge: done.plan.summary };
  }

  /**
   * Retry after a lost response: B's room is gone, A is live and carries the zone `zm_<B>` this merge made. No marker (the merge
   * made no zone) means no replay: the retry is a 404 for B and the client reloads. Another user's home never matches.
   * The marker cannot be hand-made (review 2 item 9): the `zm_` zone-id prefix is reserved, and every client write that sends a zone
   * with it is refused unless the room already stores that id (`RoomsService`, `assertNoForgedMergeZoneIds`). The replay itself writes
   * nothing and answers only the caller's own home, so even a forged marker would leak or change nothing.
   */
  private async alreadyMerged(userId: string, homeId: string, bSpaceId: string, aSpaceId: string): Promise<boolean> {
    const b = await this.prisma.homeSpace.findFirst({
      where: { id: bSpaceId, homeId, home: { userId, deletedAt: null }, room: { deletedAt: { not: null } } },
      select: { id: true },
    });
    if (!b) return false;
    const a = await this.prisma.homeSpace.findFirst({ where: { id: aSpaceId, homeId, ...LIVE_SPACE }, select: { room: { select: { document: true } } } });
    const zones = (a?.room.document as { zones?: { id?: unknown }[] } | null | undefined)?.zones;
    return Array.isArray(zones) && zones.some((z) => z?.id === `zm_${bSpaceId}`);
  }

  /** Everything the merge decides, from the rows `db` reads (the locked ones in a transaction); throws the refusals, writes nothing. */
  private async plan(db: Tx, userId: string, homeId: string, bSpaceId: string, dto: MergeSpaceDto): Promise<MergePlan> {
    const aSpaceId = dto.intoSpaceId;
    if (!(await db.home.count({ where: { id: homeId, userId, deletedAt: null } }))) throw notFound();
    const rows = await db.homeSpace.findMany({
      where: { id: { in: [bSpaceId, aSpaceId] }, homeId, ...LIVE_SPACE },
      include: { room: true, level: true },
    });
    const bRow = rows.find((s) => s.id === bSpaceId);
    const aRow = rows.find((s) => s.id === aSpaceId);
    for (const [row, id] of [[bRow, bSpaceId], [aRow, aSpaceId]] as const)
      if (!row || row.room.userId !== userId)
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Space not found.', details: { spaceId: id } });
    const a = aRow!;
    const b = bRow!;
    const notNested = (reason: string) => mergeRefusalException('MERGE_NOT_NESTED', { reason });
    if (!a.placed || !b.placed) throw notNested('NOT_PLACED');
    if (a.levelId !== b.levelId) throw notNested('DIFFERENT_LEVEL');
    // raw-room: the nesting check reads the facts of both rooms; designs are loaded separately below
    const aDoc = RoomDocumentSchema.safeParse(a.room.document);
    // raw-room: same facts-only read for B
    const bDoc = RoomDocumentSchema.safeParse(b.room.document);
    if (!aDoc.success || !bDoc.success) throw notNested('INVALID_DOCUMENT');

    const designs = await db.design.findMany({ where: { roomId: { in: [a.roomId, b.roomId] }, deletedAt: null }, select: { id: true, roomId: true, scene: true } });
    const withContent = new Map<string, number>();
    const bDesignIds = designs.filter((d) => d.roomId === b.roomId).map((d) => d.id);
    for (const d of designs) if (designHasContent(d.scene)) withContent.set(d.roomId, (withContent.get(d.roomId) ?? 0) + 1);

    const side = (s: typeof a, document: MergeSide['document']): MergeSide => ({
      spaceId: s.id,
      roomId: s.roomId,
      name: s.room.name,
      kind: s.kind,
      roomType: s.roomType,
      pose: { x: s.x, z: s.z, rotationY: s.rotationY, elevation: s.elevation },
      levelElevation: s.level.elevation,
      document,
      hasLiveItemsDesign: (withContent.get(s.roomId) ?? 0) > 0,
    });
    const merged = mergeRoomIntoZone(side(a, aDoc.data), side(b, bDoc.data), { ...(dto.zoneName !== undefined ? { zoneName: dto.zoneName } : {}), mint: randomUUID });
    if (!merged.ok) throw mergeRefusalException(merged.code, merged.details, withContent);

    // The same validators as a room update; a rejection is a 422 MERGE_INVALID (or 400 OPENING_ABOVE_CEILING) and nothing is written.
    const prepared = this.rooms.prepareMergeDocument(a.room, merged.document);
    // S4 (UNION): the union may reach negative coordinates, so A's frame moves (B4); designs holding floor or ceiling zones refuse it, as for a polygon edit.
    if (merged.summary.mode === 'UNION' && (prepared.originShift[0] !== 0 || prepared.originShift[1] !== 0)) await this.rooms.assertNoShiftingDesignZones(a.roomId);
    // The API's own cap guard (review 2 A4), whatever the engine build says: the merged room must stay editable by a later PATCH.
    const tooLarge = mergeTooLarge(aDoc.data, prepared.document);
    if (tooLarge) throw mergeRefusalException('MERGE_TOO_LARGE', tooLarge);

    const connectionRows = await db.homeConnection.findMany({ where: { homeId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    // B's interior-wall openings move with their id: a connection through one stays on it (it is not "dropped", spec §3.3).
    const openingIdMap = openingIdMapWithMovedStructureOpenings(merged.openingIdMap, bDoc.data, aDoc.data, prepared.document);
    const connections = planMergeConnections(connectionRows, a.id, b.id, openingIdMap);
    // Spec §3.3: B was the lower space of a stair, so A has to be a stair room (A's own kind, or a captured stair in the merged room).
    if (connections.bLowerStair && !stairRoomEligible({ kind: a.kind, room: { hasCapturedStairs: merged.summary.mergedHasCapturedStair } }))
      throw new UnprocessableEntityException({
        code: 'STAIR_ROOM_NOT_ELIGIBLE',
        message: 'A stair starts in a stair room: mark the merged room as a stair hall first.',
        details: { spaceId: a.id },
      });

    const locked = (s: typeof a): LockedSpace => ({ id: s.id, homeId: s.homeId, x: s.x, z: s.z, rotationY: s.rotationY, scanPose: s.scanPose, sessionPose: s.sessionPose });
    return {
      summary: { ...merged.summary, connections: { removed: connections.removed, repointed: connections.repointed, stale: connections.stale } },
      a: locked(a),
      b: locked(b),
      aRoom: a.room,
      bRoomId: b.roomId,
      bRoomName: b.room.name,
      bDesignIds,
      prepared,
      connections,
    };
  }
}
