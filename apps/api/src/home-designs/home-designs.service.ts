import { BadRequestException, ConflictException, HttpException, Injectable, Optional, UnprocessableEntityException } from '@nestjs/common';
import { emptyScene, RoomDocumentSchema, SceneDocumentSchema, type SceneDocument } from '@keyif/scene-schema';
import { applyHomeDesignOp, effectiveRoom, type CostSummary, type HomeDesignKept, type HomeDesignOp, type HomeDesignOpKind, type HomeDesignPrevious, type VendorSubtotal } from '@keyif/scene-engine';
import { Prisma, type Design, type HomeDesign } from '../generated/prisma/client';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { etagMatches } from '../buildings/buildings.rules';
import { HomesService, LIVE_SPACE, limit, notFound } from '../homes/homes.service';
import { buildContents, type ContentsSpaceRow, type HomeContentsBody } from '../homes/homes.contents';
import type { PlanRoomsBody } from '../homes/homes.plan-rooms';
import { DesignsService, type PreparedSave } from '../rooms/designs.service';
import { DesignBakesService } from '../rooms/design-bakes.service';
import {
  ApplyBodyError,
  HOME_DESIGN_LIMITS,
  homeDesignContentsEtag,
  mergeCosts,
  newestPerRoom,
  parseApplyTarget,
  parseBaseVersions,
  parseRestore,
  type ApplyTarget,
  type HomeCostMerged,
  type SetContentsSpaceRow,
} from './home-designs.rules';
import type { AdoptMode, ApplyHomeDesignDto } from './dto/home-design.dto';
import { buildFurniture, type FurnitureResult } from './home-designs.furniture';

type Tx = Prisma.TransactionClient;
interface ParsedApply {
  kind: HomeDesignOpKind;
  target: ApplyTarget;
  baseVersions: Map<string, number>;
  value: Record<string, unknown> | undefined;
  restore: Map<string, unknown> | undefined;
  dryRun: boolean;
}

export interface HomeDesignMemberView {
  roomId: string;
  spaceId: string;
  designId: string;
  version: number;
  itemCount: number;
  updatedAt: string;
  thumbnailUrl: string | null;
}

export interface HomeDesignView {
  id: string;
  homeId: string;
  name: string;
  members: HomeDesignMemberView[];
  createdAt: string;
  updatedAt: string;
}

export interface HomeDesignRoomCost {
  roomId: string;
  spaceId: string;
  designId: string;
  itemCount: number;
  total: number;
  /** The member's own cost, as `GET /designs/:id` answers it (vendors carry `acceptsInquiries`). */
  cost: CostSummary;
}

export interface HomeDesignCostView extends Omit<HomeCostMerged, 'vendors'> {
  homeDesignId: string;
  rooms: HomeDesignRoomCost[];
  vendors: (VendorSubtotal & { acceptsInquiries: boolean })[];
}

export interface HomeDesignApplyRoom {
  roomId: string;
  designId: string;
  version: number;
  created: boolean;
  previous: HomeDesignPrevious;
  zonesKept: number;
  kept: HomeDesignKept;
}

export interface HomeDesignApplyPreviewRoom {
  roomId: string;
  designId: string | null;
  changed: boolean;
  created: boolean;
  kept: HomeDesignKept;
  block: { code: string; message: string } | null;
}

export interface HomeDesignApplyView {
  homeDesignId: string;
  op: HomeDesignOpKind;
  /** The rooms that were written (a dry run: none). */
  rooms: HomeDesignApplyRoom[];
  zonesKept: number;
  /** Target rooms whose value would not change: not written, no version bump. */
  unchanged: string[];
  dryRun: boolean;
  preview?: HomeDesignApplyPreviewRoom[];
}

export type SetContentsResult = { status: 304; etag: string } | { status: 200; etag: string; body: HomeContentsBody };

/** A live set of a live home. */
const LIVE_SET = { deletedAt: null, home: { deletedAt: null } } as const;

/**
 * P3-7 S1/S2 (docs/tasks/mobile/P3-7-home-wide-design.md Rev 4): named sets of per-room designs of one home. Owner only; foreign or dead ids are 404.
 *
 * LOCK ORDER (Rev 4 item 3), the only order any code path here may take, and the order of `RoomsService.remove` and `HomesService.moveSpace` extended
 * by the set row (home first, so a set write and a room delete / move queue behind each other instead of crossing):
 *  - create: home row FOR NO KEY UPDATE (no `updated_at` bump: it is not `HomesService.lock`), then the user lock (`assertDesignUnitCreate`), the
 *    per-home set cap, the adopted designs FOR NO KEY UPDATE in id order, then the inserts.
 *  - rename, delete, ensure-member and S6 `apply`: home row FOR SHARE, then the set row FOR NO KEY UPDATE (a member insert takes KEY SHARE on it
 *    through the composite foreign key), then ensure-member continues through `HomesService.ensureHome` (space FOR SHARE) and the design insert.
 *    `apply` continues the same way for each target room WITHOUT a member (space FOR SHARE, insert), then locks the target room rows FOR SHARE in id
 *    order (the space-before-room order of `RoomsService.softDeleteRoomInTx`), then writes the designs by compare-and-set, in id order.
 *  - reads take no row locks.
 */
@Injectable()
export class HomeDesignsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly homes: HomesService,
    private readonly designs: DesignsService,
    private readonly config: AppConfigService,
    @Optional() private readonly bakes?: DesignBakesService,
  ) {}

  // ───────────────────────── reads ─────────────────────────

  async list(userId: string, homeId: string): Promise<HomeDesignView[]> {
    await this.liveHome(userId, homeId);
    const sets = await this.prisma.homeDesign.findMany({
      where: { homeId, userId, ...LIVE_SET },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const members = await this.membersOf(this.prisma, sets.map((s) => s.id));
    return sets.map((s) => this.view(s, members.get(s.id) ?? []));
  }

  async get(userId: string, id: string): Promise<HomeDesignView> {
    const set = await this.liveSet(this.prisma, userId, id);
    return this.view(set, (await this.membersOf(this.prisma, [id])).get(id) ?? []);
  }

  // ───────────────────────── writes ─────────────────────────

  async create(userId: string, homeId: string, input: { name: string; adopt?: AdoptMode }): Promise<HomeDesignView> {
    await this.liveHome(userId, homeId); // 404 before any row lock: another user's home row is never locked
    return this.prisma.$transaction(async (tx) => {
      // 1. Home row, the same strength as `moveSpace` and `lock` take (an UPDATE of a non-key column), without the `updated_at` bump.
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM homes WHERE id = ${homeId} AND user_id = ${userId} AND deleted_at IS NULL FOR NO KEY UPDATE`;
      if (locked.length === 0 || (await tx.homeSpace.count({ where: { homeId, ...LIVE_SPACE } })) === 0) throw notFound();
      // 2. User lock + quota; 3. set cap and the adopted designs, under it.
      let adopted: string[] = [];
      await this.entitlements.assertDesignUnitCreate(userId, tx, async () => {
        const sets = await tx.homeDesign.count({ where: { homeId, deletedAt: null } });
        if (sets >= HOME_DESIGN_LIMITS.setsPerHome) throw limit('design sets', HOME_DESIGN_LIMITS.setsPerHome);
        adopted = input.adopt === 'LATEST' ? await this.lockAdoptable(tx, userId, homeId) : [];
        return adopted.length;
      });
      const set = await tx.homeDesign.create({ data: { userId, homeId, name: input.name } });
      // Raw, so the adopted designs keep their `updated_at` (their content did not change; "latest design of a room" must not flip).
      if (adopted.length > 0) await tx.$executeRaw`UPDATE designs SET home_design_id = ${set.id} WHERE id = ANY(${adopted}::text[])`;
      return this.view(set, (await this.membersOf(tx, [set.id])).get(set.id) ?? []);
    });
  }

  async rename(userId: string, id: string, name: string): Promise<HomeDesignView> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockSet(tx, userId, id);
      const set = await tx.homeDesign.update({ where: { id }, data: { name } });
      return this.view(set, (await this.membersOf(tx, [id])).get(id) ?? []);
    });
  }

  /**
   * Soft-deletes the set and its live member designs (they would otherwise stay as orphans no list shows), then removes the
   * members' S7-03 bake objects, best effort as on a design or room delete (S9 audit).
   */
  async remove(userId: string, id: string): Promise<void> {
    const memberIds = await this.prisma.$transaction(async (tx) => {
      await this.lockSet(tx, userId, id);
      const now = new Date();
      const members = await tx.design.findMany({ where: { homeDesignId: id, deletedAt: null }, select: { id: true } });
      await tx.design.updateMany({ where: { homeDesignId: id, deletedAt: null }, data: { deletedAt: now } });
      await tx.homeDesign.update({ where: { id }, data: { deletedAt: now } });
      return members.map((m) => m.id);
    });
    await this.bakes?.purgeForDesignIds(memberIds);
  }

  /**
   * Idempotent: the room's live member design in this set, created empty when there is none. A member adds no quota unit (the set is the unit).
   * Two racing calls give one member (the set row lock serialises them; the partial unique index is the backstop, P2002 re-reads once).
   */
  async ensureMember(userId: string, setId: string, roomId: string): Promise<HomeDesignMemberView> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction((tx) => this.ensureMemberIn(tx, userId, setId, roomId));
      } catch (error) {
        if (attempt === 0 && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') continue;
        throw error;
      }
    }
  }

  private async ensureMemberIn(tx: Tx, userId: string, setId: string, roomId: string): Promise<HomeDesignMemberView> {
    const set = await this.lockSet(tx, userId, setId);
    const { design, spaceId } = await this.ensureMemberRow(tx, userId, set, roomId);
    return this.memberView(design, spaceId);
  }

  /** The body of ensure-member once the home and set rows are locked: the room's live member of the set, created empty when there is none. */
  private async ensureMemberRow(tx: Tx, userId: string, set: HomeDesign, roomId: string): Promise<{ design: Design; spaceId: string }> {
    const space = await tx.homeSpace.findFirst({
      where: { roomId, homeId: set.homeId, room: { userId, deletedAt: null, isTemplate: false } },
      select: { id: true, room: { select: { source: true } } },
    });
    if (!space) throw notFound('Room');
    // P3-2m review L2: an ARKit outline has no walls or ceiling to design.
    if (space.room.source === 'ARKIT') throw new BadRequestException({ code: 'ROOM_NOT_DESIGNABLE', message: 'This area is an outline and cannot be designed.' });
    const existing = await tx.design.findFirst({ where: { homeDesignId: set.id, roomId, deletedAt: null }, orderBy: { id: 'asc' } });
    if (existing) return { design: existing, spaceId: space.id };
    // The shared create path: space FOR SHARE and a re-read of the room's liveness under it (a merge or delete that committed meanwhile).
    const home = await this.homes.ensureHome(tx, userId, roomId);
    if (!home || home.homeId !== set.homeId) throw notFound('Room');
    const design = await tx.design.create({
      data: {
        userId,
        roomId,
        homeId: home.homeId,
        homeDesignId: set.id,
        name: set.name,
        scene: emptyScene(roomId) as unknown as Prisma.InputJsonValue,
        itemCount: 0,
        placementCount: 0,
      },
    });
    return { design, spaceId: home.spaceId };
  }

  // ───────────────────────── apply (S6) ─────────────────────────

  /**
   * POST /home-designs/:id/apply: ONE finish op on several rooms of the set, all or nothing (docs/tasks/mobile/P3-7-home-wide-design.md §5.2).
   * Phase 1 (no transaction, plain reads): the target rooms, the members, the op on each room's scene, and for every room whose value changes the
   * FULL per-design path (`DesignsService.prepareSave`: capability and feature gates, product rules, validation, the placement quota) against ONE
   * shared catalogue load. A room whose value would not change is neither prepared nor written (`unchanged`, no version bump).
   * Phase 2 (one short transaction that only locks and writes): LOCK ORDER home FOR SHARE, set FOR NO KEY UPDATE (`lockSet`), the members that do
   * not exist yet are created (space FOR SHARE, no quota unit), the changed rooms' rows FOR SHARE in id order, then every member is re-checked by
   * version (a move since phase 1 is 409) and written by `commitPrepared` (compare-and-set; it re-validates when the room moved).
   * Every per-room refusal is `400 PLACEMENT_BLOCKED {perRoom: [{roomId, code, message}]}`; a stale base version is 409 VERSION_CONFLICT
   * {designIds}; either way nothing is written. `dryRun` answers `preview` after phase 1 and writes nothing. `restore` (the inverse) is the same
   * call with the previous values of the earlier answer and the versions it reported; restoring stored content is allowed even when setting
   * the same content (a free colour) is not.
   */
  async apply(userId: string, setId: string, dto: ApplyHomeDesignDto, capabilities: ReadonlySet<string> = new Set()): Promise<HomeDesignApplyView> {
    const input = this.parseApply(dto);
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.applyOnce(userId, setId, input, capabilities);
      } catch (error) {
        // A member inserted by a racing path between phase 1 and 2: plan again, the live member is then the one that is read.
        if (attempt === 0 && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') continue;
        throw error;
      }
    }
  }

  private async applyOnce(userId: string, setId: string, input: ParsedApply, capabilities: ReadonlySet<string>): Promise<HomeDesignApplyView> {
    const set = await this.liveSet(this.prisma, userId, setId);
    const roomIds = await this.applyTargets(this.prisma, userId, set, input.target);
    if (input.restore) {
      const missing = roomIds.filter((id) => !input.restore!.has(id));
      if (missing.length > 0) throw badApply('`restore` needs a previous value for every target room.', { roomIds: missing });
    }
    const members = await this.prisma.design.findMany({ where: { homeDesignId: set.id, roomId: { in: roomIds }, deletedAt: null, userId }, orderBy: { id: 'asc' } });
    const memberOf = new Map<string, Design>();
    for (const m of members) if (!memberOf.has(m.roomId)) memberOf.set(m.roomId, m);
    const stale = [...memberOf.values()].filter((m) => input.baseVersions.get(m.id) !== m.version).map((m) => m.id);
    if (stale.length > 0) throw versionConflict(stale);

    const allowColorHex = Boolean(this.config.get('MATERIAL_COLOR_ENABLED'));
    type Plan = { roomId: string; member: Design | null; design: Design; scene: SceneDocument; next: SceneDocument; previous: HomeDesignPrevious; kept: HomeDesignKept; zonesKept: number; changed: boolean; featureBaseline?: SceneDocument };
    const plans: Plan[] = [];
    const blocks = new Map<string, { roomId: string; designId: string | null; code: string; message: string; details?: unknown }>();
    const block = (roomId: string, designId: string | null, code: string, message: string, details?: unknown) => blocks.set(roomId, { roomId, designId, code, message, ...(details !== undefined ? { details } : {}) });
    for (const roomId of roomIds) {
      const member = memberOf.get(roomId) ?? null;
      const design = member ?? placeholderDesign(userId, set, roomId);
      const scene = SceneDocumentSchema.parse(design.scene);
      const op: HomeDesignOp = input.restore
        ? { kind: input.kind, restore: input.restore.get(roomId) as HomeDesignPrevious }
        : ({ kind: input.kind, value: input.value } as HomeDesignOp);
      const result = applyHomeDesignOp(scene, op, { allowColorHex });
      if (!result.ok) {
        if (result.code === 'COLOR_NOT_ALLOWED' && input.kind !== 'SET_BASEBOARD') throw colourDisabled();
        block(roomId, member?.id ?? null, result.code, result.message);
        continue;
      }
      // A restore puts stored content back: the feature flags judge it against the scene with that field already restored (no change), so
      // an honest undo of a free colour still lands after the flag was turned off; setting a NEW colour never does (`colourDisabled`).
      plans.push({
        roomId, member, design, scene, next: result.scene, previous: result.previous, kept: result.kept, zonesKept: result.zonesKept, changed: result.changed,
        ...(input.restore ? { featureBaseline: result.scene } : {}),
      });
    }

    const changed = plans.filter((p) => p.changed);
    const saves = new Map<string, PreparedSave>();
    if (changed.length > 0 && blocks.size === 0) {
      // ONE catalogue load for every changed room (the new and the stored scenes), outside any transaction.
      const catalogue = await this.designs.catalogForScenes([...changed.map((p) => p.next), ...changed.map((p) => p.scene)], undefined, { ownerId: userId });
      for (const plan of changed) {
        try {
          saves.set(plan.roomId, await this.designs.prepareSave(userId, plan.design, { scene: plan.next, baseVersion: plan.design.version }, capabilities, { catalogue, featureBaseline: plan.featureBaseline }));
        } catch (error) {
          const refusal = refusalOf(error);
          if (!refusal) throw error;
          block(plan.roomId, plan.member?.id ?? null, refusal.code, refusal.message, refusal.details);
        }
      }
    }

    if (input.dryRun) {
      const preview: HomeDesignApplyPreviewRoom[] = roomIds.map((roomId) => {
        const plan = plans.find((p) => p.roomId === roomId);
        const refused = blocks.get(roomId);
        return {
          roomId,
          designId: memberOf.get(roomId)?.id ?? null,
          changed: plan?.changed ?? false,
          created: Boolean(plan?.changed && !plan.member),
          kept: plan?.kept ?? { zones: 0, walls: 0, structures: 0, baseboardOverrides: 0 },
          block: refused ? { code: refused.code, message: refused.message } : null,
        };
      });
      return {
        homeDesignId: set.id, op: input.kind, rooms: [], dryRun: true, preview,
        unchanged: plans.filter((p) => !p.changed).map((p) => p.roomId),
        zonesKept: plans.filter((p) => p.changed).reduce((n, p) => n + p.zonesKept, 0),
      };
    }
    if (blocks.size > 0) throw placementBlocked([...blocks.values()]);
    const unchanged = plans.filter((p) => !p.changed).map((p) => p.roomId);
    if (changed.length === 0) return { homeDesignId: set.id, op: input.kind, rooms: [], zonesKept: 0, unchanged, dryRun: false };

    const rooms = await this.prisma.$transaction(
      async (tx) => {
        const locked = await this.lockSet(tx, userId, setId);
        // The target list is read again under the locks: a level's rooms (or a deleted room) that moved since phase 1 are a conflict, not a partial write.
        const again = await this.applyTargets(tx, userId, locked, input.target);
        if (again.length !== roomIds.length || again.some((id, i) => id !== roomIds[i])) throw versionConflict([]);
        const have = new Map((await tx.design.findMany({ where: { homeDesignId: set.id, roomId: { in: changed.map((p) => p.roomId) }, deletedAt: null, userId }, select: { id: true, roomId: true } })).map((d) => [d.roomId, d.id]));
        const createdIds = new Set<string>();
        for (const plan of changed) {
          if (plan.member) {
            if (!have.has(plan.roomId)) throw versionConflict([plan.member.id]);
            continue;
          }
          // Prepared against an empty scene: a member that appeared since is a change this plan did not see.
          if (have.has(plan.roomId)) throw versionConflict([have.get(plan.roomId)!]);
          createdIds.add((await this.ensureMemberRow(tx, userId, locked, plan.roomId)).design.id);
        }
        const targetIds = changed.map((p) => p.roomId).sort();
        const roomRows = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM rooms WHERE id = ANY(${targetIds}::text[]) AND user_id = ${userId} AND deleted_at IS NULL ORDER BY id FOR SHARE`;
        if (roomRows.length !== targetIds.length) throw notFound('Room');
        const rows = await tx.design.findMany({ where: { homeDesignId: set.id, roomId: { in: targetIds }, deletedAt: null, userId }, orderBy: { id: 'asc' } });
        const rowOf = new Map(rows.map((r) => [r.roomId, r]));
        const moved = changed.filter((p) => p.member && rowOf.get(p.roomId)?.version !== p.member.version).map((p) => p.member!.id);
        if (moved.length > 0) throw versionConflict(moved);
        const written: HomeDesignApplyRoom[] = [];
        for (const plan of [...changed].sort((x, y) => (rowOf.get(x.roomId)?.id ?? '').localeCompare(rowOf.get(y.roomId)?.id ?? ''))) {
          const row = rowOf.get(plan.roomId);
          if (!row) throw notFound('Room');
          let saved: Design;
          try {
            saved = await this.designs.commitPrepared(tx, userId, { ...saves.get(plan.roomId)!, design: row }, { baseVersion: row.version });
          } catch (error) {
            if (error instanceof ConflictException) throw versionConflict([row.id]);
            const refusal = refusalOf(error);
            if (refusal) throw placementBlocked([{ roomId: plan.roomId, designId: row.id, ...refusal }]);
            throw error;
          }
          written.push({ roomId: plan.roomId, designId: row.id, version: saved.version, created: createdIds.has(row.id), previous: plan.previous, zonesKept: plan.zonesKept, kept: plan.kept });
        }
        return written;
      },
      { timeout: 30_000, maxWait: 10_000 },
    );
    return { homeDesignId: set.id, op: input.kind, rooms, zonesKept: rooms.reduce((n, r) => n + r.zonesKept, 0), unchanged, dryRun: false };
  }

  /** The body checks that need no database (one error shape, 400 VALIDATION_FAILED): target, versions, value xor restore, and the value itself. */
  private parseApply(dto: ApplyHomeDesignDto): ParsedApply {
    try {
      const target = parseApplyTarget(dto.target);
      const baseVersions = parseBaseVersions(dto.baseVersions);
      if ((dto.value === undefined) === (dto.restore === undefined)) throw new ApplyBodyError('Send exactly one of `value` and `restore`.');
      const kind = dto.op as HomeDesignOpKind;
      if (dto.value !== undefined) {
        // One pass on a blank scene refuses a bad material before any lock (the engine runs it again per room).
        const probe = applyHomeDesignOp(emptyScene('probe'), { kind, value: dto.value } as HomeDesignOp, { allowColorHex: Boolean(this.config.get('MATERIAL_COLOR_ENABLED')) });
        if (!probe.ok) {
          if (probe.code === 'COLOR_NOT_ALLOWED' && kind !== 'SET_BASEBOARD')
            throw colourDisabled();
          throw new ApplyBodyError(probe.message);
        }
      }
      return { kind, target, baseVersions, value: dto.value, restore: dto.restore !== undefined ? parseRestore(dto.restore) : undefined, dryRun: dto.dryRun === true } satisfies ParsedApply;
    } catch (error) {
      if (error instanceof ApplyBodyError) throw new BadRequestException({ code: 'VALIDATION_FAILED', message: error.message });
      throw error;
    }
  }

  /** The target rooms, in id order: a level's placed live designable rooms, or the named rooms (each a live room of the set's home, else 404). */
  private async applyTargets(tx: Tx | PrismaService, userId: string, set: HomeDesign, target: ApplyTarget): Promise<string[]> {
    if ('levelId' in target) {
      const level = await tx.homeLevel.findFirst({ where: { id: target.levelId, homeId: set.homeId }, select: { id: true } });
      if (!level) throw notFound('Level');
      const spaces = await tx.homeSpace.findMany({
        where: { homeId: set.homeId, levelId: target.levelId, placed: true, room: { userId, deletedAt: null, isTemplate: false, source: { not: 'ARKIT' } } },
        select: { roomId: true },
      });
      if (spaces.length === 0) throw new BadRequestException({ code: 'NO_TARGET_ROOMS', message: 'This level has no placed room to design.' });
      return spaces.map((s) => s.roomId).sort();
    }
    const spaces = await tx.homeSpace.findMany({
      where: { homeId: set.homeId, roomId: { in: target.roomIds }, room: { userId, deletedAt: null, isTemplate: false } },
      select: { roomId: true, room: { select: { source: true } } },
    });
    if (spaces.length !== target.roomIds.length) throw notFound('Room');
    if (spaces.some((s) => s.room.source === 'ARKIT')) throw new BadRequestException({ code: 'ROOM_NOT_DESIGNABLE', message: 'An outline cannot be designed.' });
    return spaces.map((s) => s.roomId).sort();
  }

  // ───────────────────────── contents (scan boxes + the members' design items) ─────────────────────────

  /**
   * GET /home-designs/:id/contents?levelId=: the boxes of the placed live rooms of ONE level of the set's home: the scan's furniture boxes with the
   * SET's member design's `capturedEdits` applied (a hidden or replaced scanned object is not drawn; a room without a member shows the raw scan,
   * never another design of the room) plus the member design's placed items as boxes (`homeItemBoxesOf`: the editor's `itemDims` sizes, `y` the
   * bottom), all under ONE per-level cap (400, largest volume first, `truncated` counted). One catalogue load serves the whole level.
   * The ETag covers the room and member versions of this set and the newest `products.updated_at` of the products its items use, so a vendor
   * changing a product's size moves it; the 304 path reads no scene and loads no catalogue.
   */
  async contents(userId: string, setId: string, levelId: string, ifNoneMatch?: string): Promise<SetContentsResult> {
    const set = await this.liveSet(this.prisma, userId, setId);
    const level = await this.prisma.homeLevel.findFirst({ where: { id: levelId, homeId: set.homeId }, select: { id: true } });
    if (!level) throw notFound('Level');
    const spaces = await this.readSpaces(userId, set, levelId);
    const memberIds = spaces.flatMap((s) => (s.memberId ? [s.memberId] : []));
    const etag = homeDesignContentsEtag(setId, levelId, spaces, await this.productsStamp(memberIds));
    if (etagMatches(ifNoneMatch, etag)) return { status: 304, etag };
    const rows: ContentsSpaceRow[] = spaces.map((s) => ({
      spaceId: s.spaceId, roomId: s.roomId, roomUpdatedAt: s.roomUpdatedAt,
      designId: s.memberId, designVersion: s.memberVersion, designUpdatedAt: s.memberUpdatedAt,
    }));
    const [rooms, items] = await Promise.all([this.homes.readContentsRooms(rows), this.readItems(memberIds)]);
    const withItems = rooms.map((r) => {
      const memberId = spaces.find((s) => s.spaceId === r.spaceId)?.memberId;
      return memberId ? { ...r, items: items.get(memberId) ?? [] } : r;
    });
    const productIds = new Set<string>();
    for (const list of items.values()) for (const it of list) if (typeof it?.productId === 'string') productIds.add(it.productId);
    const { dims } = await this.designs.catalogForProductIds(productIds);
    return { status: 200, etag, body: buildContents(levelId, withItems, undefined, dims) };
  }

  /** The newest `updated_at` (Postgres text, full precision) of the products the members' items use; null without items. */
  private async productsStamp(memberIds: string[]): Promise<string | null> {
    if (memberIds.length === 0) return null;
    const rows = await this.prisma.$queryRaw<{ stamp: string | null }[]>`
      SELECT max(p.updated_at)::text AS stamp FROM products p
       WHERE p.id IN (
         SELECT it->>'productId' FROM designs d,
                jsonb_array_elements(CASE WHEN jsonb_typeof(d.scene->'items') = 'array' THEN d.scene->'items' ELSE '[]'::jsonb END) AS it
          WHERE d.id = ANY(${memberIds}::text[]) AND jsonb_typeof(it) = 'object')`;
    return rows[0]?.stamp ?? null;
  }

  /** The members' stored `scene.items` (unvalidated; `buildContents` parses each on its own). */
  private async readItems(memberIds: string[]): Promise<Map<string, { productId?: unknown }[]>> {
    const out = new Map<string, { productId?: unknown }[]>();
    if (memberIds.length === 0) return out;
    const rows = await this.prisma.$queryRaw<{ id: string; items: unknown }[]>`
      SELECT d.id, CASE WHEN jsonb_typeof(d.scene->'items') = 'array' THEN d.scene->'items' ELSE '[]'::jsonb END AS items
        FROM designs d WHERE d.id = ANY(${memberIds}::text[])`;
    for (const r of rows) out.set(r.id, (Array.isArray(r.items) ? r.items : []).filter((i): i is { productId?: unknown } => i !== null && typeof i === 'object'));
    return out;
  }

  private async readSpaces(userId: string, set: HomeDesign, levelId: string): Promise<SetContentsSpaceRow[]> {
    const rows = await this.prisma.$queryRaw<{ space_id: string; room_id: string; room_updated_at: string; member_id: string | null; member_version: number | null; member_updated_at: string | null }[]>`
      SELECT s.id AS space_id, r.id AS room_id, r.updated_at::text AS room_updated_at,
             d.id AS member_id, d.version AS member_version, d.updated_at::text AS member_updated_at
        FROM home_spaces s
        JOIN rooms r ON r.id = s.room_id AND r.deleted_at IS NULL
        LEFT JOIN designs d ON d.room_id = r.id AND d.home_design_id = ${set.id} AND d.deleted_at IS NULL AND d.user_id = ${userId}
       WHERE s.home_id = ${set.homeId} AND s.level_id = ${levelId} AND s.placed
       ORDER BY s.created_at ASC, s.id ASC`;
    return rows.map((r) => ({
      spaceId: r.space_id,
      roomId: r.room_id,
      roomUpdatedAt: r.room_updated_at,
      memberId: r.member_id,
      memberVersion: r.member_version === null ? null : Number(r.member_version),
      memberUpdatedAt: r.member_updated_at,
    }));
  }

  // ───────────────────────── furniture (PRO-V1-3) ─────────────────────────

  /**
   * GET /home-designs/:id/furniture: the member designs' placed items of every placed live room of the set's home, for the furniture layout plan.
   * Rooms are filtered like `cost()` (owner's, live, not a template); the member must be the owner's live design of THIS set. One catalogue load.
   */
  async furniture(userId: string, setId: string): Promise<{ homeDesignId: string } & FurnitureResult> {
    const set = await this.liveSet(this.prisma, userId, setId);
    const rows = await this.prisma.$queryRaw<{ space_id: string; floor_polygon: unknown; ceiling_height: number; items: unknown }[]>`
      SELECT s.id AS space_id, r.floor_polygon, r.ceiling_height,
             CASE WHEN jsonb_typeof(d.scene->'items') = 'array' THEN d.scene->'items' ELSE '[]'::jsonb END AS items
        FROM home_spaces s
        JOIN rooms r ON r.id = s.room_id AND r.deleted_at IS NULL AND r.user_id = ${userId} AND NOT r.is_template
        JOIN designs d ON d.room_id = r.id AND d.home_design_id = ${set.id} AND d.deleted_at IS NULL AND d.user_id = ${userId}
       WHERE s.home_id = ${set.homeId} AND s.placed
       ORDER BY s.created_at ASC, s.id ASC`;
    const productIds = new Set<string>();
    for (const r of rows) for (const it of Array.isArray(r.items) ? r.items : []) if (typeof (it as { productId?: unknown })?.productId === 'string') productIds.add((it as { productId: string }).productId);
    // `fixtures` carries each OBJECT product's listed (catalogue) width/depth/height: the plan draws those, not the measured model bounds.
    const [{ dims, priced, fixtures }, external] = await Promise.all([this.designs.catalogForProductIds(productIds), this.designs.externalProductsOf(userId, productIds)]);
    const result = buildFurniture(rows.map((r) => ({ spaceId: r.space_id, floorPolygon: r.floor_polygon, ceilingHeight: Number(r.ceiling_height), items: r.items })), dims, priced, fixtures, external);
    return { homeDesignId: setId, ...result };
  }

  /** GET /home-designs/:id/plan-rooms (PRO-V2-11 §2): the placed rooms of the set's home with the designs of THIS set. */
  async planRooms(userId: string, setId: string, levelId?: string): Promise<PlanRoomsBody> {
    return this.homes.inSnapshot(async (tx) => {
      const set = await this.liveSet(tx, userId, setId);
      return this.homes.planRoomsIn(tx, userId, set.homeId, set.id, levelId);
    });
  }

  // ───────────────────────── cost (S4) ─────────────────────────

  /**
   * GET /home-designs/:id/cost?rooms=: the cost of the set's member designs, per room and together. `roomIds` (optional) narrows it to those
   * rooms; each must be a live room of the set's home (else 404, whether or not it has a member); a home room WITHOUT a member is simply omitted.
   * One catalogue load for all the members (`catalogForScenes`), the rooms in one `findMany`, `effectiveRoom` per member, `costOf` per member (the
   * same figures as `GET /designs/:id`, no validation pass), the inquiry flags read once for all vendors.
   */
  async cost(userId: string, setId: string, roomIds?: string[]): Promise<HomeDesignCostView> {
    const set = await this.liveSet(this.prisma, userId, setId);
    const homeRooms = await this.prisma.homeSpace.findMany({
      where: { homeId: set.homeId, room: { userId, deletedAt: null, isTemplate: false } },
      select: { roomId: true },
    });
    const inHome = new Set(homeRooms.map((r) => r.roomId));
    const wanted = roomIds ? [...new Set(roomIds)] : [...inHome];
    if (wanted.some((id) => !inHome.has(id))) throw notFound('Room');
    const members = await this.prisma.design.findMany({
      where: { homeDesignId: setId, userId, deletedAt: null, roomId: { in: wanted } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const rooms = await this.prisma.room.findMany({ where: { id: { in: members.map((m) => m.roomId) }, userId, deletedAt: null } });
    const roomOf = new Map(rooms.map((r) => [r.id, r]));
    const loaded = members.flatMap((m) => {
      const room = roomOf.get(m.roomId);
      return room ? [{ member: m, room, scene: SceneDocumentSchema.parse(m.scene) }] : [];
    });
    const catalogue = await this.designs.catalogForScenes(loaded.map((l) => l.scene), undefined, { ownerId: userId });
    const spaces = await this.prisma.homeSpace.findMany({ where: { homeId: set.homeId, roomId: { in: loaded.map((l) => l.room.id) } }, select: { id: true, roomId: true } });
    const spaceOf = new Map(spaces.map((s) => [s.roomId, s.id]));
    const costs = loaded.map(({ member, room, scene }) => ({
      roomId: room.id,
      spaceId: spaceOf.get(room.id) ?? '',
      designId: member.id,
      cost: this.designs.costOf(effectiveRoom(RoomDocumentSchema.parse(room.document), scene), scene, catalogue),
    }));
    const merged = mergeCosts(costs);
    // The inquiry flags once, on the merged vendors, then onto each room's own vendor list.
    const flagged = await this.designs.withInquiryFlags({ ...emptyCost(merged.currency), vendors: merged.vendors });
    const accepts = new Map(flagged.vendors.map((v) => [v.vendorId, (v as { acceptsInquiries?: boolean }).acceptsInquiries ?? true]));
    const withFlags = (vendors: VendorSubtotal[]) => vendors.map((v) => Object.assign({}, v, { acceptsInquiries: accepts.get(v.vendorId) ?? true }));
    return {
      ...merged,
      homeDesignId: setId,
      vendors: withFlags(merged.vendors),
      rooms: costs.map((c) => ({
        roomId: c.roomId,
        spaceId: c.spaceId,
        designId: c.designId,
        itemCount: c.cost.itemCount,
        total: c.cost.total,
        cost: { ...c.cost, vendors: withFlags(c.cost.vendors) } as CostSummary,
      })),
    };
  }

  // ───────────────────────── internals ─────────────────────────

  private async liveHome(userId: string, homeId: string): Promise<void> {
    const home = await this.prisma.home.findFirst({ where: { id: homeId, userId, deletedAt: null, spaces: { some: LIVE_SPACE } }, select: { id: true } });
    if (!home) throw notFound();
  }

  private async liveSet(db: Tx | PrismaService, userId: string, id: string): Promise<HomeDesign> {
    const set = await db.homeDesign.findFirst({ where: { id, userId, ...LIVE_SET } });
    if (!set) throw notFound('Home design');
    return set;
  }

  /** Home row FOR SHARE, then the set row FOR NO KEY UPDATE (Rev 4 item 3). The set is re-read under the locks. */
  private async lockSet(tx: Tx, userId: string, id: string): Promise<HomeDesign> {
    const pre = await this.liveSet(tx, userId, id);
    const home = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM homes WHERE id = ${pre.homeId} AND user_id = ${userId} AND deleted_at IS NULL FOR SHARE`;
    if (home.length === 0) throw notFound('Home design');
    const set = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM home_designs WHERE id = ${id} AND user_id = ${userId} AND deleted_at IS NULL FOR NO KEY UPDATE`;
    if (set.length === 0) throw notFound('Home design');
    return pre;
  }

  /** The newest live standalone design of each live room of the home, locked FOR NO KEY UPDATE in id order and re-checked under the lock. */
  private async lockAdoptable(tx: Tx, userId: string, homeId: string): Promise<string[]> {
    const rows = await tx.$queryRaw<{ id: string; room_id: string }[]>`
      SELECT d.id, d.room_id FROM designs d
        JOIN rooms r ON r.id = d.room_id AND r.deleted_at IS NULL
        JOIN home_spaces s ON s.room_id = r.id AND s.home_id = ${homeId}
       WHERE d.user_id = ${userId} AND d.home_id = ${homeId} AND d.deleted_at IS NULL AND d.home_design_id IS NULL
       ORDER BY d.updated_at DESC, d.id DESC`;
    const ids = newestPerRoom(rows.map((r) => ({ id: r.id, roomId: r.room_id }))).map((r) => r.id);
    if (ids.length === 0) return [];
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM designs WHERE id = ANY(${ids}::text[]) AND user_id = ${userId} AND home_id = ${homeId} AND deleted_at IS NULL AND home_design_id IS NULL
       ORDER BY id FOR NO KEY UPDATE`;
    return locked.map((r) => r.id);
  }

  private async membersOf(db: Tx | PrismaService, setIds: string[]): Promise<Map<string, HomeDesignMemberView[]>> {
    const out = new Map<string, HomeDesignMemberView[]>();
    if (setIds.length === 0) return out;
    const designs = await db.design.findMany({
      where: { homeDesignId: { in: setIds }, deletedAt: null, room: { deletedAt: null } },
      select: { id: true, roomId: true, homeDesignId: true, version: true, itemCount: true, updatedAt: true, thumbnailUrl: true, room: { select: { space: { select: { id: true } } } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    for (const d of designs) {
      const spaceId = d.room.space?.id;
      if (!spaceId || !d.homeDesignId) continue;
      const list = out.get(d.homeDesignId) ?? [];
      list.push(this.memberView(d, spaceId));
      out.set(d.homeDesignId, list);
    }
    return out;
  }

  private memberView(d: { id: string; roomId: string; version: number; itemCount: number; updatedAt: Date; thumbnailUrl: string | null }, spaceId: string): HomeDesignMemberView {
    return { roomId: d.roomId, spaceId, designId: d.id, version: d.version, itemCount: d.itemCount, updatedAt: d.updatedAt.toISOString(), thumbnailUrl: d.thumbnailUrl };
  }

  private view(set: HomeDesign, members: HomeDesignMemberView[]): HomeDesignView {
    return { id: set.id, homeId: set.homeId, name: set.name, members, createdAt: set.createdAt.toISOString(), updatedAt: set.updatedAt.toISOString() };
  }
}

const colourDisabled = () =>
  new UnprocessableEntityException({ code: 'FEATURE_DISABLED', message: 'Free colours are not available yet.', details: { feature: 'material-color-v1', flag: 'MATERIAL_COLOR_ENABLED' } });
const versionConflict = (designIds: string[]) =>
  new ConflictException({ code: 'VERSION_CONFLICT', message: 'A design was changed elsewhere. Reload to continue.', details: { designIds } });
const placementBlocked = (perRoom: { roomId: string; designId: string | null; code: string; message: string; details?: unknown }[]) =>
  new BadRequestException({
    code: 'PLACEMENT_BLOCKED',
    message: perRoom.length === 1 ? perRoom[0]!.message : `${perRoom.length} rooms cannot take this finish.`,
    details: { perRoom },
  });
/** A per-room refusal of the save path (any 4xx HttpException: BLOCK, quota, capability, 422 rules) as {code, message, details}; null for anything else (a bug stays a 5xx). */
function refusalOf(error: unknown): { code: string; message: string; details?: unknown } | null {
  if (!(error instanceof HttpException) || error.getStatus() >= 500) return null;
  const response = error.getResponse();
  const body = (typeof response === 'object' && response !== null ? response : {}) as { code?: unknown; message?: unknown; details?: unknown };
  return {
    code: typeof body.code === 'string' ? body.code : 'PLACEMENT_BLOCKED',
    message: typeof body.message === 'string' ? body.message : error.message,
    ...(body.details !== undefined ? { details: body.details } : {}),
  };
}
/** The design a room WITHOUT a member would get (an empty scene), so it can be prepared before the member row exists. Never written as is. */
function placeholderDesign(userId: string, set: HomeDesign, roomId: string): Design {
  const now = new Date();
  return {
    id: `new:${roomId}`, userId, roomId, homeId: set.homeId, homeDesignId: set.id, name: set.name, scene: emptyScene(roomId) as unknown as Prisma.JsonValue,
    version: 1, itemCount: 0, placementCount: 0, deletedAt: null, createdAt: now, updatedAt: now,
  } as unknown as Design;
}
const badApply = (message: string, details: Record<string, unknown>) => new BadRequestException({ code: 'VALIDATION_FAILED', message, details });

const emptyCost = (currency: string): CostSummary => ({ currency, surfaceLines: [], lines: [], configuredLines: [], runLines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] });
