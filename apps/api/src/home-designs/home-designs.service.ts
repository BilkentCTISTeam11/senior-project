import { BadRequestException, ConflictException, HttpException, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { emptyScene, RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { applyHomeDesignOp, effectiveRoom, type CostSummary, type HomeDesignOp, type HomeDesignOpKind, type HomeDesignPrevious, type VendorSubtotal } from '@keyif/scene-engine';
import { Prisma, type Design, type HomeDesign } from '../generated/prisma/client';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { etagMatches } from '../buildings/buildings.rules';
import { HomesService, LIVE_SPACE, limit, notFound } from '../homes/homes.service';
import { buildContents, type ContentsSpaceRow, type HomeContentsBody } from '../homes/homes.contents';
import { DesignsService, type PreparedSave } from '../rooms/designs.service';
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

type Tx = Prisma.TransactionClient;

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
}

export interface HomeDesignApplyView {
  homeDesignId: string;
  op: HomeDesignOpKind;
  rooms: HomeDesignApplyRoom[];
  zonesKept: number;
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

  /** Soft-deletes the set and its live member designs (they would otherwise stay as orphans no list shows). */
  async remove(userId: string, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockSet(tx, userId, id);
      const now = new Date();
      await tx.design.updateMany({ where: { homeDesignId: id, deletedAt: null }, data: { deletedAt: now } });
      await tx.homeDesign.update({ where: { id }, data: { deletedAt: now } });
    });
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
      },
    });
    return { design, spaceId: home.spaceId };
  }

  // ───────────────────────── apply (S6) ─────────────────────────

  /**
   * POST /home-designs/:id/apply: ONE finish op on several rooms of the set, all or nothing (docs/tasks/mobile/P3-7-home-wide-design.md §5.2).
   * One transaction; LOCK ORDER home FOR SHARE, set FOR NO KEY UPDATE (`lockSet`), the members that do not exist yet are created (space FOR SHARE,
   * no quota unit), the target room rows FOR SHARE in id order, then the member designs are read and written by compare-and-set in id order.
   * Every target design runs the FULL per-design path (`DesignsService.prepareSave`: capability and feature gates, product rules, validation, the
   * placement quota) and is written by `commitPrepared`, exactly as a single save would. Any stale base version is 409 VERSION_CONFLICT
   * {designIds}; any BLOCK is 400 PLACEMENT_BLOCKED {perRoom}; either way nothing is written (the transaction rolls back, created members included).
   * `restore` (the inverse) is the same call with the previous values of the earlier answer and the versions it reported.
   */
  async apply(userId: string, setId: string, dto: ApplyHomeDesignDto, capabilities: ReadonlySet<string> = new Set()): Promise<HomeDesignApplyView> {
    const input = this.parseApply(dto);
    return this.prisma.$transaction(
      async (tx) => {
        const set = await this.lockSet(tx, userId, setId);
        const roomIds = await this.applyTargets(tx, userId, set, input.target);
        if (input.restore) {
          const missing = roomIds.filter((id) => !input.restore!.has(id));
          if (missing.length > 0) throw badApply('`restore` needs a previous value for every target room.', { roomIds: missing });
        }
        // Members that do not exist yet are created first (space lock, then insert), so the room rows are locked after every space lock.
        const have = new Set((await tx.design.findMany({ where: { homeDesignId: set.id, roomId: { in: roomIds }, deletedAt: null, userId }, select: { roomId: true } })).map((d) => d.roomId));
        const created = new Set<string>();
        for (const roomId of roomIds) {
          if (have.has(roomId)) continue;
          created.add((await this.ensureMemberRow(tx, userId, set, roomId)).design.id);
        }
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM rooms WHERE id = ANY(${roomIds}::text[]) AND user_id = ${userId} AND deleted_at IS NULL ORDER BY id FOR SHARE`;
        if (locked.length !== roomIds.length) throw notFound('Room');
        const members = await tx.design.findMany({ where: { homeDesignId: set.id, roomId: { in: roomIds }, deletedAt: null, userId }, orderBy: { id: 'asc' } });
        if (members.length !== roomIds.length) throw notFound('Room');
        // Stale base versions, all of them listed (a member created by this call has none to be stale).
        const stale = members.filter((m) => !created.has(m.id) && input.baseVersions.get(m.id) !== m.version).map((m) => m.id);
        if (stale.length > 0)
          throw new ConflictException({ code: 'VERSION_CONFLICT', message: 'A design was changed elsewhere. Reload to continue.', details: { designIds: stale } });

        const allowColorHex = Boolean(this.config.get('MATERIAL_COLOR_ENABLED'));
        const prepared: { member: Design; save: PreparedSave; previous: HomeDesignPrevious; zonesKept: number }[] = [];
        const blocked: { roomId: string; designId: string; code: string; message: string; details?: unknown }[] = [];
        for (const member of members) {
          const op: HomeDesignOp = input.restore
            ? { kind: input.kind, restore: input.restore.get(member.roomId) as HomeDesignPrevious }
            : ({ kind: input.kind, value: input.value } as HomeDesignOp);
          const result = applyHomeDesignOp(SceneDocumentSchema.parse(member.scene), op, { allowColorHex });
          if (!result.ok) {
            if (result.code === 'COLOR_NOT_ALLOWED' && input.kind !== 'SET_BASEBOARD')
              throw new UnprocessableEntityException({ code: 'FEATURE_DISABLED', message: 'Free colours are not available yet.', details: { feature: 'material-color-v1', flag: 'MATERIAL_COLOR_ENABLED' } });
            throw badApply(result.message, { roomId: member.roomId, reason: result.code });
          }
          try {
            const save = await this.designs.prepareSave(userId, member, { scene: result.scene, baseVersion: member.version }, capabilities);
            prepared.push({ member, save, previous: result.previous, zonesKept: result.zonesKept });
          } catch (error) {
            // A refusal of THIS room's scene (a BLOCK, or any 400 of the save path) is collected so the owner sees every room that cannot take the finish.
            if (!(error instanceof HttpException) || error.getStatus() !== 400) throw error;
            const response = error.getResponse() as { code?: string; message?: string; details?: unknown };
            blocked.push({ roomId: member.roomId, designId: member.id, code: response.code ?? 'PLACEMENT_BLOCKED', message: response.message ?? error.message, details: response.details });
          }
        }
        if (blocked.length > 0)
          throw new BadRequestException({
            code: 'PLACEMENT_BLOCKED',
            message: blocked.length === 1 ? blocked[0]!.message : `${blocked.length} rooms cannot take this finish.`,
            details: { perRoom: blocked },
          });

        const rooms: HomeDesignApplyRoom[] = [];
        for (const { member, save, previous, zonesKept } of prepared) {
          let row: Design;
          try {
            row = await this.designs.commitPrepared(tx, userId, save, { baseVersion: member.version });
          } catch (error) {
            if (error instanceof ConflictException) throw new ConflictException({ code: 'VERSION_CONFLICT', message: 'A design was changed elsewhere. Reload to continue.', details: { designIds: [member.id] } });
            throw error;
          }
          rooms.push({ roomId: member.roomId, designId: member.id, version: row.version, created: created.has(member.id), previous, zonesKept });
        }
        return { homeDesignId: set.id, op: input.kind, rooms, zonesKept: rooms.reduce((n, r) => n + r.zonesKept, 0) };
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  }

  /** The body checks that need no database (one error shape, 400 VALIDATION_FAILED): target, versions, value xor restore, and the value itself. */
  private parseApply(dto: ApplyHomeDesignDto) {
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
            throw new UnprocessableEntityException({ code: 'FEATURE_DISABLED', message: 'Free colours are not available yet.', details: { feature: 'material-color-v1', flag: 'MATERIAL_COLOR_ENABLED' } });
          throw new ApplyBodyError(probe.message);
        }
      }
      return { kind, target, baseVersions, value: dto.value, restore: dto.restore !== undefined ? parseRestore(dto.restore) : undefined };
    } catch (error) {
      if (error instanceof ApplyBodyError) throw new BadRequestException({ code: 'VALIDATION_FAILED', message: error.message });
      throw error;
    }
  }

  /** The target rooms, in id order: a level's placed live designable rooms, or the named rooms (each a live room of the set's home, else 404). */
  private async applyTargets(tx: Tx, userId: string, set: HomeDesign, target: ApplyTarget): Promise<string[]> {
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
    const catalogue = await this.designs.catalogForScenes(loaded.map((l) => l.scene));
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

const badApply = (message: string, details: Record<string, unknown>) => new BadRequestException({ code: 'VALIDATION_FAILED', message, details });

const emptyCost = (currency: string): CostSummary => ({ currency, surfaceLines: [], lines: [], configuredLines: [], runLines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] });
