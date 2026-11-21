import { BadRequestException, ConflictException, GoneException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { intersectMulti, isOutdoorSpace, multiArea, seedStairParams, unionMulti, type MultiPoly2 } from '@keyif/scene-engine';
import { HomeExteriorSchema, spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { EntitlementsService, QuotaExceededException } from '../../entitlements/entitlements.service';
import { ConnectionSource, Prisma, type HomeLevel } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RoomsService, type RoomView } from '../../rooms/rooms.service';
import { connectionShapeError, HOME_LIMITS, openingIdsOf, orderStairSpaces } from '../homes.rules';
import { HomesService, homeSpaceView, limit, LIVE_SPACE, roomGeometries, sessionPoseOf, type HomeDetailView } from '../homes.service';
import type { CaptureHomeRoomDto, CaptureLayoutDto, CreateOutlineSpaceDto } from './dto/home-capture.dto';
import { capturePlacement, connectionsInScope, diffConnections, LEVEL_MATCH_TOLERANCE, matchLevel, rankByElevation, stairSeedUpdate, unorderedPair, type LevelLike } from './home-capture.rules';

type Tx = Prisma.TransactionClient;

export interface CaptureHomeRoomView {
  homeId: string;
  levelId: string;
  spaceId: string;
  room: RoomView;
  home: { updatedAt: string };
}

export interface CaptureSkippedView {
  kind: 'connection' | 'space';
  ref: string;
  code: 'OPENING_IN_USE' | 'OPENING_UNKNOWN' | 'USER_EDITED' | 'STAIR_FLOOR_HEIGHT';
}

export type CaptureLayoutView = HomeDetailView & { skipped: CaptureSkippedView[] };

const isCaptureKeyRace = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** QUOTA_EXCEEDED (room quota) or HOME_LIMIT (30 rooms): the refusals a saved-meanwhile duplicate can run into. */
const isQuotaOrLimit = (error: unknown) => {
  if (error instanceof QuotaExceededException) return true;
  if (!(error instanceof HttpException)) return false;
  const body = error.getResponse();
  return typeof body === 'object' && body !== null && (body as { code?: unknown }).code === 'HOME_LIMIT';
};

/** A yard has no ceiling; the room row needs a positive value (m). */
const OUTLINE_CEILING_HEIGHT = 2.4;
/** A garden may cover this much of the house outline (m2) before it is refused: ARKit corner taps on the outer wall face carry centimetres of noise. */
export const OUTLINE_OVERLAP_TOLERANCE = 0.01;

const homeNotFound = () => new NotFoundException({ code: 'HOME_NOT_FOUND', message: 'Home not found.' });

/**
 * P3-2 multi-room capture (docs/tasks/mobile/P3-2-multi-room-capture.md §5): one idempotent POST per scanned room and
 * one declarative layout PUT. Every write takes the home lock (P3-0 §5.1, an UPDATE, i.e. FOR NO KEY UPDATE) first.
 */
@Injectable()
export class HomeCaptureService {
  private readonly logger = new Logger(HomeCaptureService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly homes: HomesService,
    private readonly rooms: RoomsService,
    private readonly entitlements: EntitlementsService,
  ) {}

  // ───────────────────────── POST /homes/capture/rooms (§5.2) ─────────────────────────

  /** `created: false` is a replay of an already saved `captureKey`: the original result, nothing written. */
  async captureRoom(userId: string, dto: CaptureHomeRoomDto): Promise<{ created: boolean; view: CaptureHomeRoomView }> {
    // Idempotency first: a replay checks neither quota nor consent.
    const replay = await this.replay(userId, dto.captureKey);
    if (replay) return { created: false, view: replay };
    await this.entitlements.assertUser(userId, 'capture');
    let view: CaptureHomeRoomView;
    // M9-4 P3 (review S1): the detection-summary account gate is decided before the transaction (it reads through the pool).
    const summaryGate = await this.rooms.decideSummaryGate(userId, dto);
    try {
      view = await this.prisma.$transaction((tx) => this.writeRoom(tx, userId, dto, summaryGate));
    } catch (error) {
      // A concurrent duplicate lost the unique race on capture_key; its transaction rolled back. Answer as a replay.
      // So does a duplicate that waited on the user lock behind the request that saved the room: it then counts that
      // room against the quota (QUOTA_EXCEEDED, or HOME_LIMIT on a full home) although it is a replay, not a new room.
      if (isCaptureKeyRace(error) || isQuotaOrLimit(error)) {
        const again = await this.replay(userId, dto.captureKey);
        if (again) return { created: false, view: again };
      }
      throw error;
    }
    await this.rooms.enqueueCapture(view.room.id);
    // M9-4 §7: home rooms get the SIZE pass (and PHOTO if crops exist); a no-op unless the matcher is on for this account.
    await this.rooms.enqueueMatch(view.room.id);
    return { created: true, view };
  }

  // ───────────────────────── POST /homes/:id/spaces/outline (P3-2m) ─────────────────────────

  /**
   * An ARKit corner-tap outline (garden or terrace) as an OUTDOOR space of a live home, in one transaction: the home lock (owner only; unknown,
   * foreign or hidden home 404 HOME_NOT_FOUND), the room (`Room.source` ARKIT, through `RoomsService.createOutlineInTx`: no consent, no
   * entitlement, and no unit of the room quota because it joins a live home) and its space. A GARDEN that overlaps the house outline (the union of the
   * indoor rooms of the GROUND level, i.e. the lowest level of the home, inner faces) by more than `OUTLINE_OVERLAP_TOLERANCE` m2 is refused 400 GARDEN_OVERLAPS_HOUSE and nothing is written.
   * A garden lies at the ground: it is stored on the lowest level (the requested `levelId` only has to be a level of the home) and its elevation is the ground (the lowest level minus the exterior's `ground.floorAboveGround`) relative to its level.
   * Not idempotent by a key (the capture step is native and not built yet): a replay writes another outline.
   */
  async createOutline(userId: string, homeId: string, dto: CreateOutlineSpaceDto): Promise<CaptureHomeRoomView> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockHome(tx, userId, homeId, dto.baseUpdatedAt);
      const live = await tx.homeSpace.count({ where: { homeId, ...LIVE_SPACE } });
      if (live === 0) throw homeNotFound(); // a home without a live space is hidden (and swept)
      if (live >= HOME_LIMITS.rooms) throw limit('rooms', HOME_LIMITS.rooms);
      const levels = await tx.homeLevel.findMany({ where: { homeId } });
      const level = levels.find((l) => l.id === dto.levelId);
      if (!level) throw new NotFoundException({ code: 'LEVEL_NOT_FOUND', message: 'Level not found.' });

      // A garden lies at the ground: it is stored on the lowest level whatever `levelId` says, and checked against that level's house.
      // `levelId` must still be a level of the home (404 above). A terrace keeps the level it was asked for.
      const lowestLevel = levels.reduce((a, b) => (b.elevation < a.elevation ? b : a));
      const target = dto.roomType === 'GARDEN' ? lowestLevel : level;

      const { room, originShift } = await this.rooms.createOutlineInTx(tx, userId, { name: dto.name, floorPolygon: dto.floorPolygon, ceilingHeight: OUTLINE_CEILING_HEIGHT });
      const placement = dto.placement ?? { x: 0, z: 0, rotationY: 0 };
      const p = capturePlacement(placement, originShift);

      let elevation = dto.elevation ?? 0;
      if (dto.roomType === 'GARDEN') {
        const home = await tx.home.findUniqueOrThrow({ where: { id: homeId }, select: { exterior: true } });
        const exterior = home.exterior === null ? null : HomeExteriorSchema.safeParse(home.exterior);
        const above = exterior?.success ? (exterior.data.ground?.floorAboveGround ?? 0) : 0;
        elevation = lowestLevel.elevation - Math.max(0, above) - target.elevation;
        await this.assertGardenOutsideHouse(tx, homeId, target, dto.floorPolygon, placement);
      }
      const space = await tx.homeSpace.create({
        data: { homeId, levelId: target.id, roomId: room.id, kind: dto.kind, roomType: dto.roomType, x: p.x, z: p.z, rotationY: p.rotationY, elevation, placed: true },
      });
      const updated = await tx.home.findUniqueOrThrow({ where: { id: homeId }, select: { updatedAt: true } });
      return { homeId, levelId: target.id, spaceId: space.id, room: { ...room, homeId, spaceId: space.id }, home: { updatedAt: updated.updatedAt.toISOString() } };
    });
  }

  /** 400 GARDEN_OVERLAPS_HOUSE when the garden covers more than the tolerance of the union of the level's indoor rooms (inner faces, home frame). */
  private async assertGardenOutsideHouse(tx: Tx, homeId: string, level: HomeLevel, polygon: readonly Vec2[], placement: { x: number; z: number; rotationY: number }): Promise<void> {
    const spaces = await tx.homeSpace.findMany({
      where: { homeId, levelId: level.id, placed: true, ...LIVE_SPACE },
      select: { id: true, roomId: true, kind: true, roomType: true, x: true, z: true, rotationY: true, elevation: true },
    });
    const indoor = spaces.filter((s) => !isOutdoorSpace(s));
    if (indoor.length === 0) return;
    const geometry = await roomGeometries(tx, indoor.map((s) => s.roomId));
    const rings: MultiPoly2[] = [];
    for (const s of indoor) {
      const floor = geometry.get(s.roomId)?.floorPolygon;
      if (!floor) continue;
      rings.push([[floor.map((v) => { const h = spaceToHome(s, level.elevation, v); return [h.x, h.z] as Vec2; })]]);
    }
    if (rings.length === 0) return;
    const garden: Vec2[] = polygon.map((v) => { const h = spaceToHome({ ...placement, elevation: 0 }, level.elevation, v); return [h.x, h.z] as Vec2; });
    let overlap: number;
    try {
      overlap = multiArea(intersectMulti([[garden]], unionMulti(rings)));
    } catch {
      // the clipper failed on a degenerate ring: the polygon check of the room write has the say; logged without user data (ids only)
      this.logger.warn({ code: 'GARDEN_OVERLAP_CLIPPER_FAILED', homeId, levelId: level.id });
      return;
    }
    if (overlap > OUTLINE_OVERLAP_TOLERANCE)
      throw new BadRequestException({
        code: 'GARDEN_OVERLAPS_HOUSE',
        message: 'The garden overlaps the house outline.',
        details: { overlapArea: Math.round(overlap * 100) / 100, tolerance: OUTLINE_OVERLAP_TOLERANCE },
      });
  }

  private async replay(userId: string, captureKey: string): Promise<CaptureHomeRoomView | null> {
    const space = await this.prisma.homeSpace.findUnique({
      where: { captureKey },
      select: {
        id: true,
        homeId: true,
        levelId: true,
        room: { select: { id: true, userId: true, deletedAt: true } },
        home: { select: { userId: true, updatedAt: true, deletedAt: true } },
      },
    });
    if (!space) return null;
    if (space.room.userId !== userId || space.home.userId !== userId)
      throw new ConflictException({ code: 'CAPTURE_KEY_CONFLICT', message: 'This capture key is already in use.' });
    // A live room in a soft-deleted home cannot happen through the API (a move takes the space along, a delete of the
    // last room deletes both); should it ever, the key is answered as gone, so the uploader drops it instead of looping.
    if (space.room.deletedAt !== null || space.home.deletedAt !== null)
      throw new GoneException({ code: 'CAPTURE_ROOM_DELETED', message: 'The room saved under this capture key was deleted.' });
    const room = await this.rooms.getOwned(userId, space.room.id);
    delete room.captureReport; // as on create: reports are only exposed by GET /rooms/:id
    return {
      homeId: space.homeId,
      levelId: space.levelId,
      spaceId: space.id,
      room,
      home: { updatedAt: space.home.updatedAt.toISOString() },
    };
  }

  private async writeRoom(tx: Tx, userId: string, dto: CaptureHomeRoomDto, summaryGate: string | null | undefined): Promise<CaptureHomeRoomView> {
    let homeId: string;
    // P3-quota §2: a room joining a home that already has a live room uses no unit of the room quota (the home is the
    // unit); a new home, or a locked home with no live room, pays one. Lock order: the home lock, then the user lock.
    let intoLiveHome = false;
    if (dto.homeId) {
      homeId = dto.homeId;
      await this.lockHome(tx, userId, homeId);
      const live = await tx.homeSpace.count({ where: { homeId, ...LIVE_SPACE } });
      if (live >= HOME_LIMITS.rooms) throw limit('rooms', HOME_LIMITS.rooms);
      intoLiveHome = live > 0;
    } else {
      homeId = (await tx.home.create({ data: { userId, name: dto.homeName ?? null } })).id;
    }
    const levels = await tx.homeLevel.findMany({ where: { homeId } });
    const level = await this.upsertLevels(tx, homeId, levels, [{ elevation: dto.levelElevation, name: dto.levelName }]);
    const levelId = matchLevel(level.levels, dto.levelElevation)!.id;
    if (level.created) await writeOrder(tx, level.levels, rankByElevation(level.levels));
    // Consent, quota and geometry; the room's space is ours to create (withHome: false).
    const { room, originShift } = await this.rooms.createCaptureInTx(tx, userId, dto, { withHome: false, intoLiveHome, summaryGate });
    const placed = dto.placed !== false;
    // `placed: false` is stored at the home origin on its level (§5.2) until a layout places it.
    const p = placed ? capturePlacement({ x: dto.x!, z: dto.z!, rotationY: dto.rotationY! }, originShift) : { x: 0, z: 0, rotationY: 0 };
    const space = await tx.homeSpace.create({
      data: {
        homeId,
        levelId,
        roomId: room.id,
        kind: dto.kind,
        roomType: dto.roomType ?? null,
        x: p.x,
        z: p.z,
        rotationY: p.rotationY,
        elevation: placed ? dto.elevation! : 0,
        captureKey: dto.captureKey,
        captureManaged: true,
        placed,
        captureAnchorX: originShift[0],
        captureAnchorZ: originShift[1],
      },
    });
    const home = await tx.home.findUniqueOrThrow({ where: { id: homeId }, select: { updatedAt: true } });
    return {
      homeId,
      levelId,
      spaceId: space.id,
      room: { ...room, homeId, spaceId: space.id },
      home: { updatedAt: home.updatedAt.toISOString() },
    };
  }

  // ───────────────────────── PUT /homes/:id/capture-layout (§5.3) ─────────────────────────

  async captureLayout(userId: string, homeId: string, dto: CaptureLayoutDto): Promise<CaptureLayoutView> {
    const spaceKeys = dto.spaces.map((s) => s.captureKey);
    if (new Set(spaceKeys).size !== spaceKeys.length)
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'A captureKey is listed twice in spaces.' });
    // P3-5a review: a connection is only diffed (and an opening-in-use guard only applies) for a space the body names; one that
    // names none of its two spaces would be inserted again by every PUT, so it is refused.
    const named = new Set(spaceKeys);
    const stray = dto.connections.findIndex((c) => !named.has(c.a.captureKey) && !named.has(c.b.captureKey));
    if (stray >= 0)
      throw new BadRequestException({ code: 'CONNECTION_SPACE_NOT_NAMED', message: 'A connection must have at least one of its spaces named in spaces.', details: { ref: `connections[${stray}]` } });
    return this.prisma.$transaction(async (tx) => {
      await this.lockHome(tx, userId, homeId);
      const skipped: CaptureSkippedView[] = [];

      // Spaces by captureKey: only live spaces of this (the caller's, just locked) home; anything else is 404.
      const keys = [...new Set([...spaceKeys, ...dto.connections.flatMap((c) => [c.a.captureKey, c.b.captureKey])])];
      const rows = keys.length === 0 ? [] : await tx.homeSpace.findMany({
        where: { homeId, captureKey: { in: keys }, ...LIVE_SPACE },
        select: { id: true, roomId: true, captureKey: true, captureManaged: true, captureAnchorX: true, captureAnchorZ: true, levelId: true, x: true, z: true, rotationY: true, elevation: true, placed: true, scanPose: true, sessionPose: true },
      });
      const byKey = new Map(rows.map((r) => [r.captureKey!, r]));
      const missing = keys.find((k) => !byKey.has(k));
      if (missing)
        throw new NotFoundException({ code: 'CAPTURE_SPACE_NOT_FOUND', message: 'No live space of this home has that captureKey.', details: { captureKey: missing } });

      // 1. Levels by elevation; an existing level keeps its name and elevation (R2).
      // Only levels a placed, capture-managed space of the body lands on (or a still unplaced, capture-managed one that names its level,
      // P3-5 5b D3): a level wanted only by user-edited or unplaced spaces without a level would be created and removed again (step 4)
      // on every retry, churning level ids.
      const landing = dto.spaces.filter((s) => {
        const row = byKey.get(s.captureKey)!;
        return row.captureManaged && (s.placed !== false || (!row.placed && s.levelElevation !== undefined));
      });
      const wanted = dto.levels.filter((l) => landing.some((s) => Math.abs(s.levelElevation! - l.elevation) <= LEVEL_MATCH_TOLERANCE + 1e-9));
      const before = await tx.homeLevel.findMany({ where: { homeId } });
      const upserted = await this.upsertLevels(tx, homeId, before, wanted);
      let levels = upserted.levels;

      // 2. Placements; a space the user edited is left alone (R4). `placed: false` keeps the stored placement.
      for (const s of dto.spaces) {
        const row = byKey.get(s.captureKey)!;
        if (!row.captureManaged) {
          skipped.push({ kind: 'space', ref: s.captureKey, code: 'USER_EDITED' });
          continue;
        }
        if (s.placed === false) {
          // P3-5 5b D3: a still unplaced, capture-managed space of a resumed session may get its level, elevation and session pose;
          // never x, z or `placed`. A space that is already placed (by hand, by a block, by an earlier layout) is left exactly as it is.
          if (!row.placed) {
            const data = this.unplacedUpdate(s, row, levels);
            if (Object.keys(data).length > 0) await tx.homeSpace.update({ where: { id: row.id }, data });
          }
          continue;
        }
        const level = matchLevel(levels, s.levelElevation!);
        if (!level)
          throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'A space’s levelElevation matches no level of the home or the body.', details: { captureKey: s.captureKey } });
        const p = capturePlacement({ x: s.x!, z: s.z!, rotationY: s.rotationY! }, [row.captureAnchorX, row.captureAnchorZ]);
        // P3-3d: placing a capture-managed space again forgets the scan pose of an earlier manual placement. (Unreachable in normal flow:
        // a space is capture-managed only while it has no scan pose, since a manual placement clears captureManaged and putting it back on
        // its scan pose, the only way to hand it back, clears the pose. Kept as a guard for rows edited otherwise.)
        const hasScanPose = (row.scanPose ?? null) !== null;
        // P3-5 5b D4: and forgets the session pose of its unplaced days.
        const hasSessionPose = (row.sessionPose ?? null) !== null;
        const next = {
          levelId: level.id, x: p.x, z: p.z, rotationY: p.rotationY, elevation: s.elevation!, placed: true,
          ...(hasScanPose ? { scanPose: Prisma.DbNull } : {}),
          ...(hasSessionPose ? { sessionPose: Prisma.DbNull } : {}),
        };
        if (!row.placed || hasScanPose || hasSessionPose || next.levelId !== row.levelId || !same(next.x, row.x) || !same(next.z, row.z) || !same(next.rotationY, row.rotationY) || !same(next.elevation, row.elevation))
          await tx.homeSpace.update({ where: { id: row.id }, data: next });
      }

      // 3. Diff CAPTURE connections; USER rows are never touched and keep their openings in use.
      const allDesired = dto.connections.map((c, index) => ({
        index,
        kind: c.kind,
        spaceAId: byKey.get(c.a.captureKey)!.id,
        openingAId: c.a.openingId ?? null,
        spaceBId: byKey.get(c.b.captureKey)!.id as string | null,
        openingBId: c.b.openingId ?? null,
      }));
      for (const d of allDesired) {
        const shape = connectionShapeError(d);
        if (shape) throw new BadRequestException({ code: 'CONNECTION_INVALID', message: shape, details: { ref: `connections[${d.index}]` } });
      }
      // P3-6 R5: a stair the user edited (or added) between the same two spaces is never replaced; the layout's one is skipped.
      const userStairs = allDesired.some((d) => d.kind === 'STAIR')
        ? await tx.homeConnection.findMany({
            where: { homeId, source: ConnectionSource.USER, kind: 'STAIR' },
            select: { spaceAId: true, spaceBId: true },
          })
        : [];
      const userPairs = new Set(userStairs.map((c) => unorderedPair(c.spaceAId, c.spaceBId)));
      const desired = allDesired.filter((d) => {
        if (d.kind !== 'STAIR' || !userPairs.has(unorderedPair(d.spaceAId, d.spaceBId))) return true;
        skipped.push({ kind: 'connection', ref: `connections[${d.index}]`, code: 'USER_EDITED' });
        return false;
      });
      // P3-5a G1: only CAPTURE links of spaces this body names are diffed, so a later session (which names its own rooms
      // only) cannot delete the door links of an earlier one. A single session names all its rooms: unchanged for it.
      const namedIds = new Set(dto.spaces.map((s) => byKey.get(s.captureKey)!.id));
      const existing = connectionsInScope(
        await tx.homeConnection.findMany({
          where: { homeId, source: ConnectionSource.CAPTURE },
          select: { id: true, kind: true, spaceAId: true, spaceBId: true, openingAId: true, openingBId: true },
        }),
        namedIds,
      );
      const diff = diffConnections(existing, desired);
      if (diff.remove.length > 0) await tx.homeConnection.deleteMany({ where: { id: { in: diff.remove } } });
      if (diff.insert.length > 0) {
        const remaining = await tx.homeConnection.findMany({
          where: { homeId },
          select: { spaceAId: true, spaceBId: true, openingAId: true, openingBId: true },
        });
        let count = remaining.length;
        const used = new Set<string>();
        for (const c of remaining) {
          if (c.openingAId) used.add(`${c.spaceAId}|${c.openingAId}`);
          if (c.spaceBId && c.openingBId) used.add(`${c.spaceBId}|${c.openingBId}`);
        }
        const roomOf = new Map(rows.map((r) => [r.id, r.roomId]));
        const geometry = await roomGeometries(tx, [...new Set(diff.insert.flatMap((d) => [roomOf.get(d.spaceAId)!, roomOf.get(d.spaceBId!)!]))]);
        const create: Prisma.HomeConnectionCreateManyInput[] = [];
        // P3-6 R7: floor heights after step 2 (the placements above may have moved a space to another level).
        const floorHeight = new Map<string, number>();
        const stairSpaces = [...new Set(diff.insert.filter((d) => d.kind === 'STAIR').flatMap((d) => [d.spaceAId, d.spaceBId!]))];
        if (stairSpaces.length > 0)
          for (const sp of await tx.homeSpace.findMany({ where: { id: { in: stairSpaces } }, select: { id: true, elevation: true, level: { select: { elevation: true } } } }))
            floorHeight.set(sp.id, sp.level.elevation + sp.elevation);
        for (const d of diff.insert) {
          let spaceAId = d.spaceAId;
          let spaceBId = d.spaceBId;
          if (d.kind === 'STAIR') {
            const pair = orderStairSpaces({ id: d.spaceAId, floorHeight: floorHeight.get(d.spaceAId)! }, { id: d.spaceBId!, floorHeight: floorHeight.get(d.spaceBId!)! });
            if (!pair) {
              skipped.push({ kind: 'connection', ref: `connections[${d.index}]`, code: 'STAIR_FLOOR_HEIGHT' });
              continue;
            }
            spaceAId = pair.lower.id;
            spaceBId = pair.upper.id;
          }
          const sides = ([[d.spaceAId, d.openingAId], [d.spaceBId!, d.openingBId]] as const)
            .filter((side): side is readonly [string, string] => side[1] !== null);
          let code: CaptureSkippedView['code'] | null = null;
          for (const [spaceId, openingId] of sides) {
            const doc = geometry.get(roomOf.get(spaceId)!);
            if (!doc || !openingIdsOf(doc).has(openingId)) code = 'OPENING_UNKNOWN';
            else if (used.has(`${spaceId}|${openingId}`)) code = 'OPENING_IN_USE';
            if (code) break;
          }
          // R1: a link the home cannot take any more is skipped and reported; the rest of the layout applies.
          if (code) {
            skipped.push({ kind: 'connection', ref: `connections[${d.index}]`, code });
            continue;
          }
          if (count >= HOME_LIMITS.connections) throw limit('connections', HOME_LIMITS.connections);
          for (const [spaceId, openingId] of sides) used.add(`${spaceId}|${openingId}`);
          count += 1;
          create.push({
            homeId,
            kind: d.kind,
            spaceAId,
            spaceBId,
            openingAId: d.openingAId,
            openingBId: d.openingBId,
            source: ConnectionSource.CAPTURE,
          });
        }
        if (create.length > 0) await tx.homeConnection.createMany({ data: create });
      }

      // 3b. P3-6i i3: seed the params of CAPTURE stairs (kept or just inserted); never fails the layout.
      const stairPairs = new Set(desired.filter((d) => d.kind === 'STAIR').map((d) => unorderedPair(d.spaceAId, d.spaceBId)));
      if (stairPairs.size > 0) await this.seedStairs(tx, homeId, levels, stairPairs);

      // 4. Capture levels left without a live space go; a level the user added is never deleted here (R6).
      const live = new Set((await tx.homeSpace.findMany({ where: { homeId, ...LIVE_SPACE }, select: { levelId: true } })).map((s) => s.levelId));
      const doomed = levels.filter((l) => l.captureManaged && !live.has(l.id));
      const rest = levels.filter((l) => !doomed.includes(l)).sort(byStack);
      if (doomed.length > 0 && rest.length > 0) {
        const ids = doomed.map((l) => l.id);
        // Spaces of deleted rooms stay with their rooms; they follow to the lowest remaining level (NoAction FK).
        await tx.homeSpace.updateMany({ where: { levelId: { in: ids } }, data: { levelId: rest[0]!.id } });
        await tx.homeLevel.deleteMany({ where: { id: { in: ids } } });
        levels = rest;
      }
      if (upserted.created) await writeOrder(tx, upserted.levels, rankByElevation(levels));
      else if (doomed.length > 0 && rest.length > 0) await writeOrder(tx, upserted.levels, rest.map((l, i) => ({ id: l.id, sortOrder: i })));

      return { ...(await this.homes.get(userId, homeId, tx)), skipped };
    });
  }

  /**
   * P3-5 5b D3: the columns a layout item with `placed: false` writes for a still unplaced, capture-managed row, only where they differ
   * from the stored ones: `levelId` (from `levelElevation`), `elevation` and `sessionPose` (the submitted-frame pose re-anchored by the
   * row's capture anchor, exactly as a placed item's pose is). Never x, z, rotationY or placed.
   */
  private unplacedUpdate(
    s: CaptureLayoutDto['spaces'][number],
    row: { captureKey: string | null; captureAnchorX: number; captureAnchorZ: number; levelId: string; elevation: number; sessionPose: unknown },
    levels: readonly HomeLevel[],
  ): Prisma.HomeSpaceUncheckedUpdateInput {
    const data: Prisma.HomeSpaceUncheckedUpdateInput = {};
    if (s.levelElevation !== undefined) {
      const level = matchLevel(levels, s.levelElevation);
      if (!level)
        throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'A space’s levelElevation matches no level of the home or the body.', details: { captureKey: s.captureKey } });
      if (level.id !== row.levelId) data.levelId = level.id;
    }
    if (s.elevation !== undefined && !same(s.elevation, row.elevation)) data.elevation = s.elevation;
    if (s.sessionPose) {
      const p = capturePlacement({ x: s.sessionPose.x, z: s.sessionPose.z, rotationY: s.sessionPose.rotationY }, [row.captureAnchorX, row.captureAnchorZ]);
      const stored = sessionPoseOf(row.sessionPose);
      if (!stored || stored.key !== s.sessionPose.key || !same(stored.x, p.x) || !same(stored.z, p.z) || !same(stored.rotationY, p.rotationY))
        data.sessionPose = { key: s.sessionPose.key, x: p.x, z: p.z, rotationY: p.rotationY };
    }
    return data;
  }

  // ───────────────────────── PUT /homes/:id/capture-blocks/:sessionKey/placement (P3-5 5b D5, D7) ─────────────────────────

  /**
   * Places a block (the live, unplaced spaces of the home whose `session_pose.key` is `sessionKey`) with explicit poses, in one
   * transaction: the home lock with `baseUpdatedAt` (404 HOME_NOT_FOUND, 409 HOME_CHANGED), then the set check, then the shared core of
   * `PUT /placements` (`HomesService.updatePlacementsInTx`: the writes with `placed: true`, `captureManaged: false` and the session pose
   * cleared, the stair re-basing and the stair overlap and solid checks), then the seed of the CAPTURE stairs whose two ends are both
   * members. The set must be exactly the block: a listed space that is not a member (placed, another session's, unknown, another home's)
   * or a member left out is 409 BLOCK_CHANGED with `details: { missing, unexpected }` and nothing is written.
   */
  async placeCaptureBlock(
    userId: string,
    homeId: string,
    sessionKey: string,
    input: { baseUpdatedAt: string; spaces: { id: string; x: number; z: number; rotationY: number }[] },
  ): Promise<HomeDetailView> {
    if (new Set(input.spaces.map((s) => s.id)).size !== input.spaces.length)
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'A space is listed twice in spaces.' });
    if (Number.isNaN(new Date(input.baseUpdatedAt).getTime()))
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'baseUpdatedAt is not a date.' });
    return this.prisma.$transaction(async (tx) => {
      await this.lockHome(tx, userId, homeId, input.baseUpdatedAt);
      // At most 200 spaces per home: the block is found in memory (no index on the json).
      const rows = await tx.homeSpace.findMany({ where: { homeId, ...LIVE_SPACE }, select: { id: true, placed: true, sessionPose: true } });
      const members = new Set(rows.filter((r) => !r.placed && sessionPoseOf(r.sessionPose)?.key === sessionKey).map((r) => r.id));
      const named = new Set(input.spaces.map((sp) => sp.id));
      const unexpected = input.spaces.map((sp) => sp.id).filter((id) => !members.has(id));
      const missing = [...members].filter((id) => !named.has(id)).sort();
      if (unexpected.length > 0 || missing.length > 0)
        throw new ConflictException({
          code: 'BLOCK_CHANGED',
          message: 'The pending scan changed. Reload the home and try again.',
          details: { missing, unexpected },
        });
      await this.homes.updatePlacementsInTx(tx, homeId, input.spaces);
      const stairs = await tx.homeConnection.findMany({
        where: { homeId, source: ConnectionSource.CAPTURE, kind: 'STAIR' },
        select: { spaceAId: true, spaceBId: true },
      });
      const pairs = new Set(
        stairs.filter((c) => c.spaceBId !== null && members.has(c.spaceAId) && members.has(c.spaceBId)).map((c) => unorderedPair(c.spaceAId, c.spaceBId)),
      );
      if (pairs.size > 0) await this.seedStairs(tx, homeId, await tx.homeLevel.findMany({ where: { homeId } }), pairs);
      return this.homes.get(userId, homeId, tx);
    });
  }

  /**
   * P3-6i i3 (Rev 2 "Seeding"): for every CAPTURE STAIR row between the layout's stair pairs, re-reads the home's spaces
   * (placement, level, elevation) and the two rooms' geometry in the same shapes GET /homes/:id returns, computes the
   * engine's `seedStairParams` and writes the params only when they differ from the stored ones (clearing to null when
   * there is no seed any more; a CAPTURE row only ever holds a seed, because a PATCH makes it a USER row). USER rows are
   * not read. Runs inside a savepoint: any failure rolls it back, is logged without geometry and leaves the layout alone.
   */
  private async seedStairs(tx: Tx, homeId: string, levels: readonly HomeLevel[], pairs: ReadonlySet<string>): Promise<void> {
    await tx.$executeRaw`SAVEPOINT stair_seed`;
    try {
      const rows = (
        await tx.homeConnection.findMany({
          where: { homeId, source: ConnectionSource.CAPTURE, kind: 'STAIR' },
          select: { id: true, spaceAId: true, spaceBId: true, params: true },
        })
      ).filter((r) => r.spaceBId !== null && pairs.has(unorderedPair(r.spaceAId, r.spaceBId)));
      if (rows.length > 0) {
        const spaces = await tx.homeSpace.findMany({
          where: { homeId, ...LIVE_SPACE },
          select: { id: true, levelId: true, kind: true, roomType: true, x: true, z: true, rotationY: true, elevation: true, placed: true, captureManaged: true, scanPose: true, sessionPose: true, room: { select: { id: true, name: true, ceilingHeight: true } } },
        });
        // Only the stairs' own rooms are read; the other spaces matter by level and elevation alone (floor mismatch check).
        const ends = new Set(rows.flatMap((r) => [r.spaceAId, r.spaceBId!]));
        const geometry = await roomGeometries(tx, spaces.filter((s) => ends.has(s.id)).map((s) => s.room.id));
        const input = {
          levels: levels.map((l) => ({ id: l.id, sortOrder: l.sortOrder, elevation: l.elevation })),
          spaces: spaces.map((s) => homeSpaceView(s, ends.has(s.id) ? (geometry.get(s.room.id) ?? null) : null)),
        };
        for (const row of rows) {
          const change = stairSeedUpdate(row.params, seedStairParams(input, { spaceAId: row.spaceAId, spaceBId: row.spaceBId! }));
          if (change) await tx.homeConnection.update({ where: { id: row.id }, data: { params: change.params === null ? Prisma.DbNull : (change.params as Prisma.InputJsonValue) } });
        }
      }
      await tx.$executeRaw`RELEASE SAVEPOINT stair_seed`;
    } catch (error) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT stair_seed`;
      // Error class and code only: messages of database errors can quote values, and no geometry belongs in a log.
      const kind = error instanceof Prisma.PrismaClientKnownRequestError ? `${error.name} ${error.code}` : error instanceof Error ? error.name : typeof error;
      this.logger.warn(`Stair seeding skipped for home ${homeId}: ${kind}`);
    }
  }

  // ───────────────────────── shared ─────────────────────────

  /** The P3-0 home lock; an unknown, foreign or soft-deleted home answers 404 HOME_NOT_FOUND (§5.2, §5.3). */
  private async lockHome(tx: Tx, userId: string, homeId: string, baseUpdatedAt?: string): Promise<void> {
    try {
      if (baseUpdatedAt === undefined) await this.homes.lock(tx, userId, homeId);
      else await this.homes.lock(tx, userId, homeId, baseUpdatedAt);
    } catch (error) {
      if (error instanceof NotFoundException) throw homeNotFound();
      throw error;
    }
  }

  /**
   * Server-side level reuse (§5.2 step 4, §5.3 step 1, R2): an existing level within ±0.5 m is reused and keeps its
   * name and elevation; otherwise a capture-managed level is created with the given name. Re-ranking is the caller's.
   */
  private async upsertLevels(
    tx: Tx,
    homeId: string,
    existing: readonly HomeLevel[],
    wanted: readonly { elevation: number; name: string }[],
  ): Promise<{ levels: HomeLevel[]; created: boolean }> {
    const levels = [...existing];
    let created = false;
    for (const w of wanted) {
      if (matchLevel(levels, w.elevation)) continue;
      if (levels.length >= HOME_LIMITS.levels) throw limit('levels', HOME_LIMITS.levels);
      const sortOrder = levels.reduce((max, l) => Math.max(max, l.sortOrder + 1), 0);
      levels.push(await tx.homeLevel.create({ data: { homeId, name: w.name, elevation: w.elevation, sortOrder, captureManaged: true } }));
      created = true;
    }
    return { levels, created };
  }
}

/** Placements equal within 1e-9 m / rad are not rewritten (float noise must not turn a retry into a write). */
const same = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9;

function byStack(a: LevelLike, b: LevelLike): number {
  return a.sortOrder - b.sortOrder || a.id.localeCompare(b.id);
}

/** Writes only the sort orders that differ from the stored ones in `stored`. */
async function writeOrder(tx: Tx, stored: readonly LevelLike[], order: { id: string; sortOrder: number }[]): Promise<void> {
  const current = new Map(stored.map((l) => [l.id, l.sortOrder]));
  for (const { id, sortOrder } of order)
    if (current.get(id) !== sortOrder) await tx.homeLevel.update({ where: { id }, data: { sortOrder } });
}
