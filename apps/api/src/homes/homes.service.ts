import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  compensateOriginShift,
  externalProductId,
  externalProductUuid,
  isExternalProductId,
  RaisedAreaSchema,
  RoomOpeningSchema,
  RoomSourceSchema,
  RoomStructureSchema,
  RoomZoneSchema,
  spaceToHome,
  StairParamsSchema,
  StructureOpeningSchema,
  Vec2Schema,
  type HomeExterior,
  type RaisedArea,
  type RoomDocument,
  type RoomSource,
  type RoomZone,
  type Vec2,
} from '@keyif/scene-schema';
import { hasCapturedStairs, stairFootprintChanged, stairFootprintOutsideRoom, placementMoved, placementPoseChanged, placementStairRewrites, stairOverlapEntry, stairScanObjectsOf, type StairScanObject, stairPairOverlapArea, stairRoomEligible, STAIR_OVERLAP_MIN_AREA, type PlacementPose } from '@keyif/scene-engine';
import { z } from 'zod';
import {
  type ConnectionKind,
  ConnectionSource,
  type HomeConnection,
  type HomeLevel,
  type HomeSpace,
  Prisma,
  type RoomType,
  type SpaceKind,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { homeExteriorOf, parseHomeExteriorInput } from './homes.exterior';
import { buildingUnitOf, type BuildingUnitView } from './homes.villa';
import { assertPlacementSolids, assertStairSolids, readHomeSolidInput } from './homes.solids';
import { buildContents, CONTENTS_OBJECTS_PER_ROOM_READ_MAX, contentsEtag, type ContentsRoomInput, type ContentsSpaceRow, type HomeContentsBody } from './homes.contents';
import { planRoomOf, planRoomProductIds, planRoomsBody, type PlanRoomsBody } from './homes.plan-rooms';
import { etagMatches } from '../buildings/buildings.rules';
import {
  CONNECTION_PARAMS_MAX_BYTES,
  connectionShapeError,
  orderStairSpaces,
  stairParamsIssue,
  DEFAULT_LEVEL_NAME,
  HOME_LIMITS,
  HOME_OUTER_WALL_MAX,
  HOME_OUTER_WALL_MIN,
  openingIdsOf,
  prunedOpenings,
  reorderLevels,
  stairParamsDowngrade,
} from './homes.rules';

type Tx = Prisma.TransactionClient;

export interface HomeSummaryView {
  id: string;
  name: string;
  levelCount: number;
  spaceCount: number;
  primaryRoomId: string | null;
  updatedAt: string;
}

export interface HomeLevelView {
  id: string;
  name: string;
  sortOrder: number;
  elevation: number;
}

export interface HomeSpaceRoomView {
  id: string;
  name: string;
  floorPolygon: Vec2[];
  ceilingHeight: number;
  openings: RoomDocument['openings'];
  structureOpenings: NonNullable<RoomDocument['structureOpenings']>;
  /** P3-2g §5.1: the room's columns and interior walls (all kinds), the hosts of `structureOpenings`. */
  structures: NonNullable<RoomDocument['structures']>;
  /** P3-3c C0: raised floor areas (dollhouse); `[]` when none or unreadable. */
  raisedAreas: RaisedArea[];
  /** P3-4: the room's zones (open plan), room frame; the key is absent when the room has none or they are unreadable. */
  zones?: RoomZone[];
  /** P3-6k: RoomPlan saw a stair in this room (a visible captured `structure.stairs` object); false when none or unreadable. */
  hasCapturedStairs: boolean;
  /** P3-6l: the room's scanned stairs boxes, geometry and category only (room frame); `[]` when none or unreadable. */
  stairObjects: StairScanObject[];
  /** P3-2m: how the room was made (CONFIGURATOR_RECT, CONFIGURATOR_POLYGON, TEMPLATE, CAPTURE, ARKIT); absent when the document could not be read. */
  source?: RoomSource;
  /** True when the stored room document could not be read; geometry and openings are then empty. */
  invalid: boolean;
}

/** P3-3d: a space's pose in the home frame (metres, radians about +Y). */
export interface ScanPose {
  x: number;
  z: number;
  rotationY: number;
}
const ScanPoseSchema = z.object({ x: z.number().finite(), z: z.number().finite(), rotationY: z.number().finite() });
/** The stored `scan_pose` JSON as a pose; anything malformed reads as none. */
export const scanPoseOf = (value: unknown): ScanPose | null => {
  const parsed = ScanPoseSchema.safeParse(value);
  return parsed.success ? { x: parsed.data.x, z: parsed.data.z, rotationY: parsed.data.rotationY } : null;
};

/**
 * P3-5 5b (docs/tasks/mobile/P3-5-resume-later.md Rev 2 D1): where a resumed capture session put a still unplaced space, in that
 * session's own frame. `key` is the scan session's id; the unplaced spaces of one home that share a key form a block.
 */
export interface SessionPose {
  key: string;
  x: number;
  z: number;
  rotationY: number;
}
const SessionPoseSchema = z.object({ key: z.string().min(1), x: z.number().finite(), z: z.number().finite(), rotationY: z.number().finite() });
/** The stored `session_pose` JSON as a session pose; anything malformed reads as none. */
export const sessionPoseOf = (value: unknown): SessionPose | null => {
  const parsed = SessionPoseSchema.safeParse(value);
  return parsed.success ? { key: parsed.data.key, x: parsed.data.x, z: parsed.data.z, rotationY: parsed.data.rotationY } : null;
};

export interface HomeSpaceView {
  id: string;
  levelId: string;
  kind: SpaceKind;
  roomType: RoomType | null;
  x: number;
  z: number;
  rotationY: number;
  elevation: number;
  /** P3-3: false while a capture upload's `placed: false` space still sits at the home origin (no layout placed it). */
  placed: boolean;
  /** P4: true while scans place this space; false once the user placed it by hand (the stored `capture_managed`). */
  captureManaged: boolean;
  /**
   * P3-3d: where the capture put the space before the user placed it by hand; null while the capture still manages it (or never
   * placed it). Sending it back through PUT /homes/:id/placements restores it.
   */
  scanPose: ScanPose | null;
  /**
   * P3-5 5b: the pose a resumed capture session gave this space in its own frame; non-null only while the space is unplaced (every
   * placement clears it). Clients group the unplaced spaces by `sessionPose.key` into a block and place it through
   * PUT /homes/:id/capture-blocks/:sessionKey/placement. `x`/`z` of the space stay the origin while it is unplaced.
   */
  sessionPose: SessionPose | null;
  room: HomeSpaceRoomView;
}

export interface HomeConnectionView {
  id: string;
  kind: ConnectionKind;
  spaceAId: string;
  spaceBId: string | null;
  openingAId: string | null;
  openingBId: string | null;
  stale: boolean;
  params: Record<string, unknown> | null;
  /** P3-2: USER rows are never touched by a capture layout; CAPTURE rows are diffed by it. */
  source: ConnectionSource;
}

/** B7: the client project this home is linked to, if any. */
export interface HomeProjectView {
  id: string;
  name: string;
}

export interface HomeDetailView {
  id: string;
  name: string;
  customName: string | null;
  /** P3-8c: the user's estimate of the outer wall thickness, metres; null = not entered. */
  outerWallThickness: number | null;
  /** P3-8a/8c: the plan's north direction, radians; null = not set. */
  northAngle: number | null;
  /** P3-9 S5: the exterior settings (roof, facade, ground, plot), validated by `HomeExteriorSchema`; null = not set (derived defaults). Detail only: never in the list or a public view. */
  exterior: HomeExterior | null;
  /** P3-7 S11a: the building this home is a unit of (the caller's own, live) with its live-unit count; null = not a unit of any. Detail only. */
  buildingUnit: BuildingUnitView | null;
  /** B7: the client project this home is linked to, if any. */
  project: HomeProjectView | null;
  levels: HomeLevelView[];
  spaces: HomeSpaceView[];
  connections: HomeConnectionView[];
  createdAt: string;
  updatedAt: string;
}

/** AI-31 section 3: what the layout engine needs to know about a room's place in its home (one read, see `contextForRoom`). */
export interface RoomHomeContext {
  roomType: RoomType | null;
  spaceId: string;
  connections: {
    kind: ConnectionKind;
    /** The opening id in OUR room's document (`openingAId` if our space is side A, `openingBId` if B); null when the link has none. */
    ourOpeningId: string | null;
    otherRoomType: RoomType | null;
    /** `spaceBId = null`: the connection leads outside (entrance, balcony). */
    outside: boolean;
    stale: boolean;
  }[];
}

/** What a room-side hook needs about the room's space, taken under the home lock (§5.3). */
export interface LockedSpace {
  id: string;
  homeId: string;
  x: number;
  z: number;
  rotationY: number;
  /** P3-3d: the stored `scan_pose` JSON (see `scanPoseOf`); undefined when the caller did not read it. */
  scanPose?: unknown;
  /** P3-5 5b: the stored `session_pose` JSON (see `sessionPoseOf`); undefined when the caller did not read it. */
  sessionPose?: unknown;
}

/** `HomesService.contents`: 304 carries no body (the ETag still goes out). */
export type ContentsResult = { status: 304; etag: string } | { status: 200; etag: string; body: HomeContentsBody };

export const notFound = (what = 'Home') => new NotFoundException({ code: 'NOT_FOUND', message: `${what} not found.` });
export const limit = (what: string, max: number) =>
  new UnprocessableEntityException({ code: 'HOME_LIMIT', message: `A home holds at most ${max} ${what}.`, details: { what, limit: max } });
/** A space is live while its room is (§3 invariants: limits and level emptiness count live spaces only). */
export const LIVE_SPACE = { room: { deletedAt: null } } as const;

/**
 * The slice of a room document a home read needs, read with JSON operators instead of loading and parsing every
 * full document (captured objects, areas, …). A malformed slice degrades that one space, never the whole home.
 */
const RoomGeometrySchema = z.object({
  floorPolygon: z.array(Vec2Schema).min(3),
  openings: z.array(RoomOpeningSchema).nullish().transform((v) => v ?? []),
  structureOpenings: z.array(StructureOpeningSchema).nullish().transform((v) => v ?? []),
  // P3-2g §5.1: read leniently; a malformed array degrades to none instead of making the whole space invalid.
  structures: RoomStructureSchema.array().nullish().transform((v) => v ?? []).catch([]),
  // P3-3c C0: raised floor areas for the dollhouse, read leniently like `structures`.
  // LV-8a: per area, so one malformed area (or a newer shape) drops only itself, never the whole list.
  raisedAreas: z
    .array(z.unknown())
    .nullish()
    .transform((v) => (v ?? []).flatMap((area) => { const parsed = RaisedAreaSchema.safeParse(area); return parsed.success ? [parsed.data] : []; }))
    .catch([]),
  // P3-4: the zones of an open-plan room, read leniently like `structures`.
  zones: RoomZoneSchema.array().nullish().transform((v) => v ?? []).catch([]),
  // P3-2m: how the room was made (the document's `source`); an unknown or missing value reads as absent.
  source: RoomSourceSchema.nullish().transform((v) => v ?? undefined).catch(undefined),
  // P3-6k: only the captured objects whose category mentions a stair (see the query); the engine decides what counts.
  stairObjects: z.array(z.unknown()).nullish().transform((v) => v ?? []).catch([]),
}).transform(({ stairObjects, ...geometry }) => ({ ...geometry, hasCapturedStairs: hasCapturedStairs(stairObjects), stairObjects: stairScanObjectsOf(stairObjects) }));
export type RoomGeometry = z.infer<typeof RoomGeometrySchema>;

export async function roomGeometries(db: Tx, roomIds: string[]): Promise<Map<string, RoomGeometry | null>> {
  if (roomIds.length === 0) return new Map();
  const rows = await db.$queryRaw<{ id: string; floor_polygon: unknown; openings: unknown; structure_openings: unknown; structures: unknown; raised_areas: unknown; zones: unknown; stair_objects: unknown; source: unknown }[]>`
    SELECT id, document->'floorPolygon' AS floor_polygon, document->'openings' AS openings,
           document->'structureOpenings' AS structure_openings, document->'structures' AS structures,
           document->'raisedAreas' AS raised_areas, document->'zones' AS zones, source::text AS source,
           (SELECT COALESCE(jsonb_agg(jsonb_build_object('category', o->'category', 'rawCategory', o->'rawCategory', 'visible', o->'visible', 'width', o->'width', 'depth', o->'depth', 'height', o->'height', 'position', o->'position', 'rotationY', o->'rotationY')), '[]'::jsonb)
              FROM jsonb_array_elements(CASE WHEN jsonb_typeof(document->'capturedObjects') = 'array' THEN document->'capturedObjects' ELSE '[]'::jsonb END) AS o
             WHERE jsonb_typeof(o) = 'object' AND lower(COALESCE(o->>'category', '')) LIKE '%stair%') AS stair_objects
      FROM rooms WHERE id = ANY(${roomIds}::text[])`;
  return new Map(rows.map((r) => {
    const parsed = RoomGeometrySchema.safeParse({
      floorPolygon: r.floor_polygon,
      openings: r.openings,
      structureOpenings: r.structure_openings,
      structures: r.structures,
      raisedAreas: r.raised_areas,
      zones: r.zones,
      source: r.source,
      stairObjects: r.stair_objects,
    });
    return [r.id, parsed.success ? parsed.data : null];
  }));
}

/** The view of one live space with its room geometry (null = unreadable document); shared with the capture layout's stair seeding. */
export function homeSpaceView(
  s: Pick<HomeSpace, 'id' | 'levelId' | 'kind' | 'roomType' | 'x' | 'z' | 'rotationY' | 'elevation' | 'placed' | 'captureManaged' | 'scanPose' | 'sessionPose'> & {
    room: { id: string; name: string; ceilingHeight: number };
  },
  doc: RoomGeometry | null,
): HomeSpaceView {
  return {
    id: s.id,
    levelId: s.levelId,
    kind: s.kind,
    roomType: s.roomType,
    x: s.x,
    z: s.z,
    rotationY: s.rotationY,
    elevation: s.elevation,
    placed: s.placed,
    captureManaged: s.captureManaged,
    scanPose: scanPoseOf(s.scanPose),
    sessionPose: sessionPoseOf(s.sessionPose),
    room: {
      id: s.room.id,
      name: s.room.name,
      floorPolygon: doc?.floorPolygon ?? [],
      ceilingHeight: s.room.ceilingHeight,
      openings: doc?.openings ?? [],
      structureOpenings: doc?.structureOpenings ?? [],
      structures: doc?.structures ?? [],
      raisedAreas: doc?.raisedAreas ?? [],
      ...(doc?.zones.length ? { zones: doc.zones } : {}),
      ...(doc?.source ? { source: doc.source } : {}),
      hasCapturedStairs: doc?.hasCapturedStairs ?? false,
      stairObjects: doc?.stairObjects ?? [],
      invalid: doc === null,
    },
  };
}

/**
 * P3-0 home model (docs/tasks/mobile/P3-0-home-model.md). Every home write starts with the same row-locking
 * statement on the home (§5.1); the room-side hooks (§5.3) take that lock inside the room's own transaction.
 */
@Injectable()
export class HomesService {
  private readonly logger = new Logger(HomesService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ───────────────────────── creation and sweep ─────────────────────────

  /** A fresh one-room home for a room just created in `tx` (§5.2). */
  async createForRoom(tx: Tx, room: { id: string; userId: string; createdAt?: Date }): Promise<{ homeId: string; spaceId: string }> {
    const home = await tx.home.create({ data: { userId: room.userId } });
    const level = await tx.homeLevel.create({ data: { homeId: home.id, name: DEFAULT_LEVEL_NAME, sortOrder: 0, elevation: 0 } });
    const space = await tx.homeSpace.create({ data: { homeId: home.id, levelId: level.id, roomId: room.id } });
    return { homeId: home.id, spaceId: space.id };
  }

  /**
   * Idempotent sweep (§4.5): returns the room's space, creating a one-room home when a live, non-template room of
   * `userId` has none (rooms written by the old API during a deploy, or inserted directly by fixtures). It acts only on
   * the caller's own rooms (another user's or an unknown room returns null). The space row is read FOR SHARE so a
   * concurrent move (which updates it) is waited for. Designs of the room still without a home (written by the old API
   * during the deploy window) get its home in both branches. Returns null for templates, orphans and deleted rooms (in both branches: the existing branch re-reads the room under the space lock).
   */
  async ensureHome(tx: Tx, userId: string, roomId: string): Promise<{ homeId: string; spaceId: string } | null> {
    const existing = await this.spaceForShare(tx, userId, roomId);
    if (existing) {
      // Review 2 A3: the space lock above may have waited for a merge or a room delete that committed meanwhile (the space row stays,
      // only the room is soft-deleted). The caller's own liveness check ran BEFORE that wait, so the room is read again here, in a new
      // statement (READ COMMITTED: it sees the commit), while the space lock is held: a writer that soft-deletes the room holds that
      // lock (the merge, `RoomsService.softDeleteRoomInTx`), so no delete can commit between this read and the caller's insert.
      const live = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM rooms WHERE id = ${roomId} AND user_id = ${userId} AND deleted_at IS NULL AND is_template = false`;
      if (live.length === 0) return null;
      await tx.design.updateMany({ where: { roomId, homeId: null }, data: { homeId: existing.homeId } });
      return existing;
    }
    const rooms = await tx.$queryRaw<{ user_id: string | null; is_template: boolean; deleted_at: Date | null }[]>`
      SELECT user_id, is_template, deleted_at FROM rooms WHERE id = ${roomId} AND user_id = ${userId} FOR UPDATE`;
    const room = rooms[0];
    if (!room || room.is_template || room.user_id !== userId || room.deleted_at !== null) return null;
    const again = await this.spaceForShare(tx, userId, roomId);
    const result = again ?? (await this.createForRoom(tx, { id: roomId, userId }));
    await tx.design.updateMany({ where: { roomId, homeId: null }, data: { homeId: result.homeId } });
    return result;
  }

  /** `ensureHome` in its own transaction. */
  ensureHomeNow(userId: string, roomId: string): Promise<{ homeId: string; spaceId: string } | null> {
    return this.prisma.$transaction((tx) => this.ensureHome(tx, userId, roomId));
  }

  private async spaceForShare(tx: Tx, userId: string, roomId: string): Promise<{ homeId: string; spaceId: string } | null> {
    const rows = await tx.$queryRaw<{ id: string; home_id: string }[]>`
      SELECT s.id, s.home_id FROM home_spaces s JOIN rooms r ON r.id = s.room_id
       WHERE s.room_id = ${roomId} AND r.user_id = ${userId} FOR SHARE OF s`;
    return rows[0] ? { homeId: rows[0].home_id, spaceId: rows[0].id } : null;
  }

  /**
   * Sweeps the user's rooms without a space into one-room homes (sequentially: one short transaction at a time), and
   * soft-deletes live homes left without any live space (e.g. a room soft-deleted around the API), so reads never
   * show an empty home.
   */
  async sweepUser(userId: string): Promise<void> {
    const missing = await this.prisma.room.findMany({
      where: { userId, isTemplate: false, deletedAt: null, space: null },
      select: { id: true },
    });
    for (const room of missing) await this.ensureHomeNow(userId, room.id);
    const now = new Date();
    await this.prisma.home.updateMany({
      where: { userId, deletedAt: null, spaces: { none: LIVE_SPACE } },
      data: { deletedAt: now },
    });
    // P3-7 Rev 4: the sets of the homes it deleted go with them (idempotent: also heals a set whose home was deleted around the API).
    await this.prisma.homeDesign.updateMany({ where: { userId, deletedAt: null, home: { deletedAt: { not: null } } }, data: { deletedAt: now } });
  }

  // ───────────────────────── lock (§5.1) ─────────────────────────

  /**
   * The first statement of every home write. Count 0 means 404, or 409 HOME_CHANGED when `baseUpdatedAt` was given
   * and the home exists but changed. The row lock it takes serialises the check-then-insert rules.
   */
  async lock(tx: Tx, userId: string, homeId: string, baseUpdatedAt?: string): Promise<void> {
    const base = baseUpdatedAt === undefined ? undefined : new Date(baseUpdatedAt);
    if (base && Number.isNaN(base.getTime()))
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'baseUpdatedAt is not a date.' });
    const result = await tx.home.updateMany({
      where: { id: homeId, userId, deletedAt: null, ...(base ? { updatedAt: base } : {}) },
      data: { updatedAt: new Date() },
    });
    if (result.count === 1) return;
    if (base) {
      const exists = await tx.home.count({ where: { id: homeId, userId, deletedAt: null } });
      if (exists) throw new ConflictException({ code: 'HOME_CHANGED', message: 'The home changed. Reload and try again.' });
    }
    throw notFound();
  }

  // ───────────────────────── room-side hooks (§5.3) ─────────────────────────

  /**
   * Takes the home lock for a room write, before the room row is written (lock order home → room, as in every home
   * write). Returns null when the room has no space yet (nothing to keep consistent).
   */
  async lockRoomHome(tx: Tx, roomId: string): Promise<LockedSpace | null> {
    const space = await tx.homeSpace.findUnique({ where: { roomId }, select: { homeId: true } });
    if (!space) return null;
    await tx.home.updateMany({ where: { id: space.homeId }, data: { updatedAt: new Date() } });
    const locked = await tx.homeSpace.findUnique({
      where: { roomId },
      select: { id: true, homeId: true, x: true, z: true, rotationY: true, scanPose: true, sessionPose: true },
    });
    // A concurrent move switched the space to another home between the read and the lock.
    if (!locked || locked.homeId !== space.homeId)
      throw new ConflictException({ code: 'ROOM_CHANGED', message: 'The room changed. Reload and try again.' });
    return locked;
  }

  /**
   * After a room's document was rebuilt: B4 moves the space so the room stays still in the home frame when the
   * polygon was re-anchored, B5 clears (and marks stale) connection openings that no longer exist.
   */
  async afterRoomDocument(tx: Tx, space: LockedSpace, originShift: Vec2, document: RoomDocument): Promise<void> {
    if (originShift[0] !== 0 || originShift[1] !== 0) {
      const moved = compensateOriginShift(space, [0, 0], originShift);
      // P3-3d: the scan pose is where the scan put the same local origin, so it moves with it: R(its own rotation)(shift) is added.
      const scan = scanPoseOf(space.scanPose);
      const scanMoved = scan ? compensateOriginShift(scan, [0, 0], originShift) : null;
      // P3-5 5b: the session pose is where the session put the same local origin, in the session's frame: the same compensation, key kept.
      const session = sessionPoseOf(space.sessionPose);
      const sessionMoved = session ? compensateOriginShift(session, [0, 0], originShift) : null;
      // The capture anchor (P3-2 §5.3) follows the room's local origin, so a later capture layout given in the
      // originally submitted frame still lands on the same home-frame corners.
      await tx.homeSpace.update({
        where: { id: space.id },
        data: {
          x: moved.x,
          z: moved.z,
          ...(scanMoved ? { scanPose: { x: scanMoved.x, z: scanMoved.z, rotationY: scanMoved.rotationY } } : {}),
          ...(session && sessionMoved ? { sessionPose: { key: session.key, x: sessionMoved.x, z: sessionMoved.z, rotationY: sessionMoved.rotationY } } : {}),
          captureAnchorX: { increment: originShift[0] },
          captureAnchorZ: { increment: originShift[1] },
        },
      });
    }
    const connections = await tx.homeConnection.findMany({
      where: { OR: [{ spaceAId: space.id }, { spaceBId: space.id }] },
      select: { id: true, spaceAId: true, spaceBId: true, openingAId: true, openingBId: true },
    });
    for (const p of prunedOpenings(space.id, connections, openingIdsOf(document))) {
      await tx.homeConnection.update({
        where: { id: p.id },
        data: { stale: true, ...(p.clearA ? { openingAId: null } : {}), ...(p.clearB ? { openingBId: null } : {}) },
      });
    }
  }

  /**
   * Room delete (§5.3): the room's connections are hard-deleted; its space stays with the soft-deleted room; the
   * home is soft-deleted when no other live space remains. Call after `lockRoomHome`, in the same transaction.
   */
  async afterRoomDeleted(tx: Tx, space: LockedSpace, now: Date): Promise<void> {
    await tx.homeConnection.deleteMany({ where: { OR: [{ spaceAId: space.id }, { spaceBId: space.id }] } });
    const others = await tx.homeSpace.count({ where: { homeId: space.homeId, id: { not: space.id }, ...LIVE_SPACE } });
    if (others === 0) {
      await tx.home.update({ where: { id: space.homeId }, data: { deletedAt: now } });
      // P3-7 Rev 4: the home's design sets go with it (home row first, then the set rows: the lock order of the set endpoints). Their
      // members are designs of this room, soft-deleted with it by the caller.
      await tx.homeDesign.updateMany({ where: { homeId: space.homeId, deletedAt: null }, data: { deletedAt: now } });
    }
  }

  // ───────────────────────── read (§5.4) ─────────────────────────

  /**
   * AI-31 section 3: the room's function and its connections, seen from this room. A constant number of queries (Prisma resolves the nested selects per
   * relation level), the neighbours' room types come with it (no per-connection read). Null when the room has no HomeSpace (a standalone room). Interpreting the rows (door vs
   * stair, stale, which openings are in the document) is `room-context.ts`'s job; this only reads.
   */
  async contextForRoom(roomId: string): Promise<RoomHomeContext | null> {
    const space = await this.prisma.homeSpace.findUnique({
      where: { roomId },
      select: {
        id: true,
        roomType: true,
        connectionsA: { orderBy: { id: 'asc' }, select: { kind: true, stale: true, openingAId: true, spaceBId: true, spaceB: { select: { roomType: true } } } },
        connectionsB: { orderBy: { id: 'asc' }, select: { kind: true, stale: true, openingBId: true, spaceA: { select: { roomType: true } } } },
      },
    });
    if (!space) return null;
    return {
      roomType: space.roomType,
      spaceId: space.id,
      connections: [
        ...space.connectionsA.map((c) => ({
          kind: c.kind, ourOpeningId: c.openingAId, otherRoomType: c.spaceB?.roomType ?? null, outside: c.spaceBId === null, stale: c.stale,
        })),
        ...space.connectionsB.map((c) => ({
          kind: c.kind, ourOpeningId: c.openingBId, otherRoomType: c.spaceA.roomType, outside: false, stale: c.stale,
        })),
      ],
    };
  }

  async list(userId: string): Promise<HomeSummaryView[]> {
    await this.sweepUser(userId);
    const homes = await this.prisma.home.findMany({
      where: { userId, deletedAt: null, spaces: { some: LIVE_SPACE } },
      orderBy: { updatedAt: 'desc' },
      include: {
        _count: { select: { levels: true, spaces: { where: LIVE_SPACE } } },
        spaces: {
          where: LIVE_SPACE,
          select: { createdAt: true, level: { select: { sortOrder: true } }, room: { select: { id: true, name: true } } },
        },
      },
    });
    return homes.map((h) => {
      const primary = [...h.spaces].sort(
        (a, b) => a.level.sortOrder - b.level.sortOrder || a.createdAt.getTime() - b.createdAt.getTime(),
      )[0];
      return {
        id: h.id,
        name: h.name ?? primary?.room.name ?? '',
        levelCount: h._count.levels,
        spaceCount: h._count.spaces,
        primaryRoomId: primary?.room.id ?? null,
        updatedAt: h.updatedAt.toISOString(),
      };
    });
  }

  // Read-only: unlike `list`, GET /homes/:id never calls `sweepUser` (P3-3a: reading a home must not change any state).
  async get(userId: string, id: string, db: Tx = this.prisma): Promise<HomeDetailView> {
    const home = await db.home.findFirst({
      where: { id, userId, deletedAt: null, spaces: { some: LIVE_SPACE } },
      include: {
        levels: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
        spaces: {
          where: LIVE_SPACE,
          orderBy: { createdAt: 'asc' },
          include: { level: { select: { sortOrder: true } }, room: { select: { id: true, name: true, ceilingHeight: true } } },
        },
        connections: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!home) throw notFound();
    const spaces = [...home.spaces].sort(
      (a, b) => a.level.sortOrder - b.level.sortOrder || a.createdAt.getTime() - b.createdAt.getTime(),
    );
    const geometry = await roomGeometries(db, spaces.map((s) => s.room.id));
    // P3-7 S11a: one PK lookup of the unit row (own building only), then one indexed count of the building's live units.
    const unit = await db.buildingUnit.findFirst({ where: { homeId: id, building: { userId } }, select: { buildingId: true } });
    const liveUnitCount = unit
      ? await db.buildingUnit.count({ where: { buildingId: unit.buildingId, home: { deletedAt: null, spaces: { some: LIVE_SPACE } } } })
      : 0;
    // B7: look up the project this home is linked to, if any.
    const projectHome = await db.projectHome.findUnique({
      where: { homeId: id },
      select: { project: { select: { id: true, name: true } } },
    });
    return {
      id: home.id,
      name: home.name ?? spaces[0]?.room.name ?? '',
      customName: home.name,
      outerWallThickness: home.outerWallThickness,
      northAngle: home.northAngle,
      exterior: homeExteriorOf(home.exterior),
      buildingUnit: buildingUnitOf(unit && { buildingId: unit.buildingId, liveUnitCount }),
      project: projectHome ? { id: projectHome.project.id, name: projectHome.project.name } : null,
      levels: home.levels.map(levelView),
      spaces: spaces.map((s) => homeSpaceView(s, geometry.get(s.room.id) ?? null)),
      connections: home.connections.map(connectionView),
      createdAt: home.createdAt.toISOString(),
      updatedAt: home.updatedAt.toISOString(),
    };
  }

  // ───────────────────────── contents (P3-3e-3 S2) ─────────────────────────

  /**
   * GET /homes/:id/contents?levelId= (docs/tasks/mobile/P3-3e3-furniture-boxes.md §2): the furniture boxes of the placed live rooms of ONE
   * level, the scan's captured objects after the LATEST live design's edits. Read-only. The ETag comes from a light query (room and
   * design versions, no document and no scene), so an unchanged level answers 304 without reading a single object. A home or level that
   * is not the caller's answers 404 alike.
   */
  async contents(userId: string, id: string, levelId: string, ifNoneMatch?: string): Promise<ContentsResult> {
    const home = await this.prisma.home.findFirst({ where: { id, userId, deletedAt: null, spaces: { some: LIVE_SPACE } }, select: { id: true } });
    if (!home) throw notFound();
    const level = await this.prisma.homeLevel.findFirst({ where: { id: levelId, homeId: id }, select: { id: true } });
    if (!level) throw notFound('Level');
    const spaces = await this.readContentsSpaces(userId, id, levelId);
    const etag = contentsEtag(id, levelId, spaces);
    if (etagMatches(ifNoneMatch, etag)) return { status: 304, etag };
    return { status: 200, etag, body: buildContents(levelId, await this.readContentsRooms(spaces)) };
  }

  /**
   * The light read: placed spaces of the level whose room is live, each with `rooms.updated_at` and its LATEST live design (newest
   * `updated_at`, ties by id; the caller's own designs, as `listMine` and the editor's open rule). Timestamps as text keep microseconds
   * (the generated-models purge sets `updated_at` by hand). Never touches `rooms.document` or `designs.scene`.
   */
  private async readContentsSpaces(userId: string, homeId: string, levelId: string): Promise<ContentsSpaceRow[]> {
    const rows = await this.prisma.$queryRaw<{ space_id: string; room_id: string; room_updated_at: string; design_id: string | null; design_version: number | null; design_updated_at: string | null }[]>`
      SELECT s.id AS space_id, r.id AS room_id, r.updated_at::text AS room_updated_at,
             d.id AS design_id, d.version AS design_version, d.updated_at::text AS design_updated_at
        FROM home_spaces s
        JOIN rooms r ON r.id = s.room_id AND r.deleted_at IS NULL
        LEFT JOIN LATERAL (
          SELECT d.id, d.version, d.updated_at FROM designs d
           WHERE d.room_id = r.id AND d.deleted_at IS NULL AND d.user_id = ${userId}
           ORDER BY d.updated_at DESC, d.id DESC LIMIT 1
        ) d ON true
       WHERE s.home_id = ${homeId} AND s.level_id = ${levelId} AND s.placed
       ORDER BY s.created_at ASC, s.id ASC`;
    return rows.map((r) => ({
      spaceId: r.space_id,
      roomId: r.room_id,
      roomUpdatedAt: r.room_updated_at,
      designId: r.design_id,
      designVersion: r.design_version === null ? null : Number(r.design_version),
      designUpdatedAt: r.design_updated_at,
    }));
  }

  /**
   * The heavy read, by the ids the light read named (so the data and the ETag come from the same "latest design" decision): per room only
   * the eleven fields of each captured object the views use (no `generatedModel`, `textureUrl`, `source`), the floor polygon and ceiling
   * height columns; per design only `capturedEdits` and the ids of its items (and only when there is at least one edit).
   */
  async readContentsRooms(spaces: readonly ContentsSpaceRow[]): Promise<ContentsRoomInput[]> {
    if (spaces.length === 0) return [];
    const roomIds = spaces.map((s) => s.roomId);
    const designIds = spaces.flatMap((s) => (s.designId ? [s.designId] : []));
    const rooms = await this.prisma.$queryRaw<{ id: string; floor_polygon: unknown; ceiling_height: number; objects: unknown }[]>`
      SELECT r.id, r.floor_polygon, r.ceiling_height,
             (SELECT COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', t.o->'id', 'category', t.o->'category', 'rawCategory', t.o->'rawCategory', 'anchor', t.o->'anchor',
                                                            'width', t.o->'width', 'depth', t.o->'depth', 'height', t.o->'height', 'position', t.o->'position',
                                                            'rotationY', t.o->'rotationY', 'visible', t.o->'visible', 'colorHex', t.o->'colorHex')) ORDER BY t.n), '[]'::jsonb)
                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.document->'capturedObjects') = 'array' THEN r.document->'capturedObjects' ELSE '[]'::jsonb END) WITH ORDINALITY AS t(o, n)
               WHERE jsonb_typeof(t.o) = 'object' AND t.n <= ${CONTENTS_OBJECTS_PER_ROOM_READ_MAX}) AS objects
        FROM rooms r WHERE r.id = ANY(${roomIds}::text[])`;
    const designs = designIds.length === 0 ? [] : await this.prisma.$queryRaw<{ id: string; edits: unknown; item_ids: unknown }[]>`
      SELECT d.id, d.scene->'capturedEdits' AS edits,
             CASE WHEN jsonb_typeof(d.scene->'capturedEdits') = 'array' AND jsonb_array_length(d.scene->'capturedEdits') > 0
                  THEN (SELECT COALESCE(jsonb_agg(it->'id'), '[]'::jsonb)
                          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.scene->'items') = 'array' THEN d.scene->'items' ELSE '[]'::jsonb END) AS it
                         WHERE jsonb_typeof(it) = 'object')
                  ELSE '[]'::jsonb END AS item_ids
        FROM designs d WHERE d.id = ANY(${designIds}::text[])`;
    const roomById = new Map(rooms.map((r) => [r.id, r]));
    const designById = new Map(designs.map((d) => [d.id, d]));
    return spaces.flatMap((s) => {
      const room = roomById.get(s.roomId);
      if (!room) return []; // deleted between the two reads: the next ETag differs, the client revalidates
      const design = s.designId ? designById.get(s.designId) : undefined;
      return [{
        spaceId: s.spaceId,
        objects: room.objects,
        floorPolygon: room.floor_polygon,
        ceilingHeight: Number(room.ceiling_height),
        hasDesign: design !== undefined,
        edits: design?.edits ?? [],
        itemIds: design?.item_ids ?? [],
      }];
    });
  }

  // ───────────────────────── plan rooms (PRO-V2-11) ─────────────────────────

  /**
   * GET /homes/:id/plan-rooms (docs/tasks/pro/PRO-V2-11-ceiling-plan.md §2): what a ceiling plan needs of every placed room, as the rooms are.
   * A home or level that is not the caller's answers 404 alike.
   */
  async planRooms(userId: string, id: string, levelId?: string): Promise<PlanRoomsBody> {
    return this.inSnapshot(async (tx) => {
      const home = await tx.home.findFirst({ where: { id, userId, deletedAt: null, spaces: { some: LIVE_SPACE } }, select: { id: true } });
      if (!home) throw notFound();
      return this.planRoomsIn(tx, userId, id, null, levelId);
    });
  }

  /** One snapshot for all the reads of `run` (the default isolation has one per statement), so rooms, designs and products are of the same moment. */
  inSnapshot<T>(run: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(run, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  /**
   * The rooms of a home the caller has checked, with the designs of `setId` or without any. Four reads at most, whatever the number of rooms:
   * the level, the rooms with their designs, the products, the off-platform products. Only slices leave the database. Of the items those on the
   * ceiling, and those without a readable anchor: they make the scene invalid instead of vanishing.
   */
  async planRoomsIn(tx: Tx, userId: string, homeId: string, setId: string | null, levelId?: string): Promise<PlanRoomsBody> {
    if (levelId !== undefined && !(await tx.homeLevel.findFirst({ where: { id: levelId, homeId }, select: { id: true } }))) throw notFound('Level');
    const rows = await tx.$queryRaw<{ space_id: string; room_id: string; document: unknown; design_id: string | null; scene: unknown }[]>`
      SELECT s.id AS space_id, r.id AS room_id,
             jsonb_build_object(
               'schemaVersion', r.document->'schemaVersion', 'source', r.document->'source', 'originClass', r.document->'originClass',
               'floorPolygon', r.document->'floorPolygon', 'ceilingHeight', r.document->'ceilingHeight', 'walls', r.document->'walls',
               'openings', r.document->'openings', 'structures', r.document->'structures', 'structureOpenings', r.document->'structureOpenings',
               'raisedAreas', r.document->'raisedAreas', 'ceilingAreas', r.document->'ceilingAreas', 'ceilingFrame', r.document->'ceilingFrame',
               'capturedObjects', r.document->'capturedObjects') AS document,
             d.id AS design_id,
             CASE WHEN d.id IS NOT NULL THEN jsonb_build_object(
               'schemaVersion', d.scene->'schemaVersion', 'designZones', d.scene->'designZones', 'capturedEdits', d.scene->'capturedEdits',
               'items', CASE WHEN jsonb_typeof(d.scene->'items') = 'array'
                             THEN (SELECT COALESCE(jsonb_agg(t.it ORDER BY t.n), '[]'::jsonb) FROM jsonb_array_elements(d.scene->'items') WITH ORDINALITY AS t(it, n)
                                    WHERE COALESCE(t.it->>'anchor', '') NOT IN ('FLOOR', 'WALL', 'SURFACE'))
                             ELSE d.scene->'items' END,
               'itemIds', CASE WHEN jsonb_typeof(d.scene->'items') = 'array'
                               THEN (SELECT COALESCE(jsonb_agg(t.it->'id' ORDER BY t.n), '[]'::jsonb) FROM jsonb_array_elements(d.scene->'items') WITH ORDINALITY AS t(it, n)) END) END AS scene
        FROM home_spaces s
        JOIN rooms r ON r.id = s.room_id AND r.deleted_at IS NULL AND r.user_id = ${userId} AND NOT r.is_template
        LEFT JOIN designs d ON d.room_id = r.id AND d.home_design_id = ${setId}::text AND d.deleted_at IS NULL AND d.user_id = ${userId}
       WHERE s.home_id = ${homeId} AND s.placed AND (${levelId ?? null}::text IS NULL OR s.level_id = ${levelId ?? null}::text)
       ORDER BY s.created_at ASC, s.id ASC`;
    const rooms = rows.map((r) => planRoomOf({ spaceId: r.space_id, roomId: r.room_id, document: r.document, designId: r.design_id, scene: r.scene }));
    const ids = planRoomProductIds(rooms);
    const catalogueIds = ids.filter((id) => !isExternalProductId(id));
    const externalIds = ids.flatMap((id) => externalProductUuid(id) ?? []);
    // No name, price, vendor, supplier, link or picture is read, so none can be in the answer.
    const products = catalogueIds.length === 0 ? [] : await tx.product.findMany({
      where: { id: { in: catalogueIds }, deletedAt: null },
      select: { id: true, width: true, depth: true, height: true, fixtureType: true, category: { select: { slug: true } }, paramSpec: true },
    });
    const external = externalIds.length === 0 ? [] : await tx.externalProduct.findMany({
      where: { id: { in: externalIds }, project: { userId } },
      select: { id: true, width: true, depth: true, height: true },
    });
    return planRoomsBody(rooms, products, new Map(external.map(({ id, ...size }) => [externalProductId(id), size])));
  }

  // ───────────────────────── write (§5.5) ─────────────────────────

  /**
   * PATCH /homes/:id. Fields left undefined stay as they are; `name: null` follows the primary room, `null` clears the others.
   * `exterior` (P3-9 S5): an object replaces the stored one (never merged), validated as a whole by `HomeExteriorSchema` and stored as
   * its parse, before the lock (400 EXTERIOR_INVALID, nothing is locked or written); `null` clears it. Opening ids named inside it
   * are NOT checked against the home's rooms here: the engine reports a stale one.
   */
  async updateHome(
    userId: string,
    id: string,
    input: { name?: string | null; outerWallThickness?: number | null; northAngle?: number | null; exterior?: unknown; baseUpdatedAt?: string },
  ): Promise<HomeDetailView> {
    const { name, outerWallThickness, northAngle, exterior } = input;
    if (name === undefined && outerWallThickness === undefined && northAngle === undefined && exterior === undefined)
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Nothing to update.' });
    if (outerWallThickness != null && !(outerWallThickness >= HOME_OUTER_WALL_MIN && outerWallThickness <= HOME_OUTER_WALL_MAX))
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: `outerWallThickness must be ${HOME_OUTER_WALL_MIN}..${HOME_OUTER_WALL_MAX} m.` });
    const parsedExterior = exterior === undefined || exterior === null ? exterior : parseHomeExteriorInput(exterior);
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, userId, id, input.baseUpdatedAt);
      await tx.home.update({
        where: { id },
        data: {
          ...(name !== undefined ? { name } : {}),
          ...(outerWallThickness !== undefined ? { outerWallThickness } : {}),
          ...(northAngle !== undefined ? { northAngle } : {}),
          ...(parsedExterior !== undefined ? { exterior: parsedExterior === null ? Prisma.DbNull : (parsedExterior as Prisma.InputJsonValue) } : {}),
        },
      });
      return this.get(userId, id, tx);
    });
  }

  async addLevel(userId: string, id: string, input: { name: string; elevation: number; baseUpdatedAt?: string }): Promise<HomeDetailView> {
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, userId, id, input.baseUpdatedAt);
      const levels = await tx.homeLevel.findMany({ where: { homeId: id }, select: { sortOrder: true } });
      if (levels.length >= HOME_LIMITS.levels) throw limit('levels', HOME_LIMITS.levels);
      const next = levels.reduce((max, l) => Math.max(max, l.sortOrder + 1), 0);
      await tx.homeLevel.create({ data: { homeId: id, name: input.name, elevation: input.elevation, sortOrder: next } });
      return this.get(userId, id, tx);
    });
  }

  async updateLevel(
    userId: string,
    id: string,
    levelId: string,
    input: { name?: string; elevation?: number; sortOrder?: number; baseUpdatedAt?: string },
  ): Promise<HomeDetailView> {
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, userId, id, input.baseUpdatedAt);
      const levels = await tx.homeLevel.findMany({ where: { homeId: id } });
      if (!levels.some((l) => l.id === levelId)) throw notFound('Level');
      await tx.homeLevel.update({
        where: { id: levelId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.elevation !== undefined ? { elevation: input.elevation } : {}),
          // P3-2 R4: moving a level's floor takes it and its rooms out of the capture layout's hands; a rename or a
          // reorder does not (the layout never renames a level, and re-ranking follows elevation).
          ...(input.elevation !== undefined ? { captureManaged: false } : {}),
        },
      });
      if (input.elevation !== undefined)
        await tx.homeSpace.updateMany({ where: { levelId, captureManaged: true }, data: { captureManaged: false } });
      if (input.sortOrder !== undefined) await this.writeOrder(tx, levels, reorderLevels(levels, levelId, input.sortOrder));
      return this.get(userId, id, tx);
    });
  }

  async removeLevel(userId: string, id: string, levelId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, userId, id);
      const levels = await tx.homeLevel.findMany({ where: { homeId: id } });
      if (!levels.some((l) => l.id === levelId)) throw notFound('Level');
      const live = await tx.homeSpace.count({ where: { levelId, ...LIVE_SPACE } });
      if (live > 0) throw new ConflictException({ code: 'LEVEL_NOT_EMPTY', message: 'Move or delete the rooms on this level first.' });
      const rest = levels.filter((l) => l.id !== levelId).sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
      if (rest.length === 0) throw new ConflictException({ code: 'LAST_LEVEL', message: 'A home keeps at least one level.' });
      // Spaces of deleted rooms stay with their rooms (§5.3); they follow to the lowest remaining level so the
      // NoAction foreign key allows the delete.
      // P3-2 R4: they were moved by a user edit, so a later capture layout leaves them alone.
      await tx.homeSpace.updateMany({ where: { levelId }, data: { levelId: rest[0]!.id, captureManaged: false } });
      await tx.homeLevel.delete({ where: { id: levelId } });
      await this.writeOrder(tx, rest, rest.map((l, i) => ({ id: l.id, sortOrder: i })));
    });
  }

  private async writeOrder(tx: Tx, levels: readonly HomeLevel[], order: { id: string; sortOrder: number }[]): Promise<void> {
    const current = new Map(levels.map((l) => [l.id, l.sortOrder]));
    for (const { id, sortOrder } of order)
      if (current.get(id) !== sortOrder) await tx.homeLevel.update({ where: { id }, data: { sortOrder } });
  }

  async updateSpace(
    userId: string,
    id: string,
    spaceId: string,
    input: {
      levelId?: string;
      kind?: SpaceKind;
      roomType?: RoomType | null;
      x?: number;
      z?: number;
      rotationY?: number;
      elevation?: number;
      baseUpdatedAt?: string;
    },
  ): Promise<HomeDetailView> {
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, userId, id, input.baseUpdatedAt);
      const space = await tx.homeSpace.findFirst({ where: { id: spaceId, homeId: id, ...LIVE_SPACE } });
      if (!space) throw notFound('Space');
      if (input.levelId !== undefined && !(await tx.homeLevel.count({ where: { id: input.levelId, homeId: id } })))
        throw notFound('Level');
      // P3-2m: a terrace or garden is an OUTDOOR space; the other kinds would give it walls and a ceiling (a garden is never indoor).
      const nextType = input.roomType !== undefined ? input.roomType : space.roomType;
      const nextKind = input.kind ?? space.kind;
      if ((nextType === 'TERRACE' || nextType === 'GARDEN') && nextKind !== 'OUTDOOR')
        throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'A terrace or garden must be an OUTDOOR space.' });
      await tx.homeSpace.update({
        where: { id: spaceId },
        data: {
          ...(input.levelId !== undefined ? { levelId: input.levelId } : {}),
          ...(input.kind !== undefined ? { kind: input.kind } : {}),
          ...(input.roomType !== undefined ? { roomType: input.roomType } : {}),
          ...(input.x !== undefined ? { x: input.x } : {}),
          ...(input.z !== undefined ? { z: input.z } : {}),
          ...(input.rotationY !== undefined ? { rotationY: input.rotationY } : {}),
          ...(input.elevation !== undefined ? { elevation: input.elevation } : {}),
          // P3-3: an explicit position is a placement. An edit of levelId/elevation/kind alone keeps placed:false on
          // purpose; P3-3d places such a space manually.
          ...(input.x !== undefined || input.z !== undefined || input.rotationY !== undefined ? { placed: true, ...scanPoseToKeep(space), ...sessionPoseToClear(space) } : {}),
          // P3-2 R4: a user placement edit takes the space out of the capture layout's hands. A change of kind / roomType alone
          // ("Merdiven odası yap") is not one: layouts never set the kind, so the later scans keep moving the room.
          ...(input.levelId !== undefined || input.x !== undefined || input.z !== undefined || input.rotationY !== undefined || input.elevation !== undefined
            ? { captureManaged: false }
            : {}),
        },
      });
      return this.get(userId, id, tx);
    });
  }

  /**
   * P3-3d: places several spaces by hand in one atomic write (docs/tasks/mobile/P3-3d-manual-placement.md section 6, "Save").
   * `baseUpdatedAt` is required. A write that moves nothing (every pose equals the stored one within 1e-6, rotations compared as
   * angles; an unplaced space always counts) takes no lock and bumps nothing, whatever the base: a retry after a lost response
   * succeeds. Otherwise, all under the home lock (409 HOME_CHANGED on a stale base): (1) every moved space is updated (`placed`,
   * `captureManaged: false`, the scan pose kept the first time); a space put back on its scan pose (within 1e-6) gets exactly that
   * pose, `scanPose: null` and `captureManaged: true` again, since scans manage it once more; (2) every STAIR whose LOWER space
   * moved, placed before or not, is re-based with the engine's `placementStairRewrites` (the stair keeps its source); (3) only the
   * overlap rule of the stair checks runs, only for the rewritten stairs and not between two stairs of the same lower space (they
   * moved rigidly together), on the state after (1) and (2); overlaps elsewhere do not block, eligibility is not re-checked.
   * The deltas are computed here from the locked rows; the client sends poses, never deltas.
   * P3-5 5b: every space it places also forgets its `session_pose` (the pending pose of a resumed capture session).
   * Throws 404 (home or space), 409 HOME_CHANGED / STAIR_OVERLAP, 422 STAIR_PARAMS (a re-based stair would leave the valid range).
   */
  async updatePlacements(userId: string, id: string, input: { baseUpdatedAt: string; spaces: { id: string; x: number; z: number; rotationY: number }[] }): Promise<HomeDetailView> {
    if (new Set(input.spaces.map((s) => s.id)).size !== input.spaces.length)
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'A space is listed twice in spaces.' });
    if (Number.isNaN(new Date(input.baseUpdatedAt).getTime()))
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'baseUpdatedAt is not a date.' });
    return this.prisma.$transaction(async (tx) => {
      // Early exit before the lock: nothing to write (also with a stale base) answers the current home.
      if (!(await tx.home.count({ where: { id, userId, deletedAt: null } }))) throw notFound();
      if ((await placementPlan(tx, id, input.spaces)).writes.length === 0) return this.get(userId, id, tx);
      await this.lock(tx, userId, id, input.baseUpdatedAt);
      await this.updatePlacementsInTx(tx, id, input.spaces);
      return this.get(userId, id, tx);
    });
  }

  /**
   * The writes of `updatePlacements` (steps 1 to 3 of its description) inside a transaction whose home lock the caller already holds
   * (the §5.1 lock statement, with the base check where one applies); it takes no lock and opens no transaction itself, so the capture
   * module can place a block of spaces in its own transaction without `HomesService` knowing about it. The rows are read here, under
   * the caller's lock. Returns the ids of the spaces it wrote (empty when nothing moved). Throws 404 (a space that is not a live
   * space of the home), 422 STAIR_PARAMS, STAIR_OVERLAP and the solid-conflict refusals, exactly as `updatePlacements`.
   */
  async updatePlacementsInTx(tx: Tx, id: string, spaces: readonly { id: string; x: number; z: number; rotationY: number }[]): Promise<string[]> {
    // The rows are read again under the lock: this is the state the base was checked against.
    const { rows, draft, writes } = await placementPlan(tx, id, spaces);
    if (writes.length === 0) return [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    // E22d: the geometry before the move, only read when the home has a stair that could be affected (see assertPlacementSolids).
    const before = await readHomeSolidInput(tx, id);
    for (const w of writes) {
      const row = byId.get(w.spaceId)!;
      await tx.homeSpace.update({
        where: { id: w.spaceId },
        data: w.restore
          ? { x: w.to.x, z: w.to.z, rotationY: w.to.rotationY, placed: true, captureManaged: true, scanPose: Prisma.DbNull, ...sessionPoseToClear(row) }
          : { x: w.to.x, z: w.to.z, rotationY: w.to.rotationY, placed: true, captureManaged: false, ...scanPoseToKeep(row), ...sessionPoseToClear(row) },
      });
    }
    const stairs = await tx.homeConnection.findMany({ where: { homeId: id, kind: 'STAIR' }, select: { id: true, kind: true, spaceAId: true, spaceBId: true, params: true } });
    const { rewrites, invalid, unreadable } = placementStairRewrites(rows, draft, stairs);
    if (invalid.length > 0)
      throw new UnprocessableEntityException({
        code: 'STAIR_PARAMS',
        message: 'A stair would leave the valid range of the home frame after this move.',
        details: { connectionId: invalid[0] },
      });
    if (unreadable && unreadable.length > 0)
      this.logger.warn(`Home ${id}: ${unreadable.length} stair(s) of a moved space have params that do not pass StairParamsSchema and were not re-based: ${unreadable.join(', ')}`);
    for (const r of rewrites) await tx.homeConnection.update({ where: { id: r.connectionId }, data: { params: r.params as Prisma.InputJsonValue } });
    if (rewrites.length > 0) await assertRewrittenStairsDoNotOverlap(tx, id, new Set(rewrites.map((r) => r.connectionId)));
    await assertPlacementSolids(tx, id, before, new Set(writes.map((w) => w.spaceId)));
    return writes.map((w) => w.spaceId);
  }

  /**
   * Moves a single-room home's room into home `id` (§5.5). Both home rows are locked FOR UPDATE in id order, then the
   * target takes the usual lock statement (with `baseUpdatedAt`).
   */
  async moveSpace(
    userId: string,
    id: string,
    input: { roomId: string; levelId: string; x?: number; z?: number; rotationY?: number; elevation?: number; baseUpdatedAt?: string },
  ): Promise<HomeDetailView> {
    const room = await this.prisma.room.findFirst({
      where: { id: input.roomId, userId, isTemplate: false, deletedAt: null },
      select: { id: true },
    });
    if (!room) throw notFound('Room');
    // Target ownership before any row lock, so another user's home row is never locked (the lock re-checks it).
    // A live home without a live space is hidden (list/get) and swept; it is not a valid target either.
    if (!(await this.prisma.home.findFirst({ where: { id, userId, deletedAt: null, spaces: { some: LIVE_SPACE } }, select: { id: true } })))
      throw notFound();
    // Own transaction first: the sweep locks the room row, a home write must not hold a home lock while it does.
    const swept = await this.ensureHomeNow(userId, room.id);
    if (!swept) throw notFound('Room');
    return this.prisma.$transaction(async (tx) => {
      const source = swept.homeId;
      if (source === id)
        throw new ConflictException({ code: 'ALREADY_IN_HOME', message: 'The room is already in this home.' });
      const [first, second] = [source, id].sort();
      // FOR NO KEY UPDATE, not FOR UPDATE: a design insert (create/duplicate) holds its space FOR SHARE and then takes
      // FOR KEY SHARE on the home through the designs.home_id foreign key. FOR UPDATE conflicts with KEY SHARE, so the
      // move would wait on the design insert while that insert waits on the move's later space update (deadlock,
      // 40P01). NO KEY UPDATE is what the §5.1 lock statement (an UPDATE of non-key columns) takes anyway.
      await tx.$queryRaw`SELECT id FROM homes WHERE id IN (${first}, ${second}) AND user_id = ${userId} ORDER BY id FOR NO KEY UPDATE`;
      await this.lock(tx, userId, id, input.baseUpdatedAt);
      const space = await tx.homeSpace.findUnique({ where: { roomId: room.id }, include: { room: { select: { deletedAt: true, userId: true } } } });
      if (!space || space.homeId !== source || space.room.deletedAt !== null || space.room.userId !== userId)
        throw new ConflictException({ code: 'ROOM_CHANGED', message: 'The room changed. Reload and try again.' });
      const sourceHome = await tx.home.findFirst({ where: { id: source, userId, deletedAt: null } });
      if (!sourceHome) throw notFound('Room');
      const sourceLive = await tx.homeSpace.count({ where: { homeId: source, ...LIVE_SPACE } });
      if (sourceLive !== 1)
        throw new ConflictException({ code: 'SOURCE_HOME_NOT_SINGLE', message: 'The room’s home has other rooms.' });
      if (!(await tx.homeLevel.count({ where: { id: input.levelId, homeId: id } }))) throw notFound('Level');
      const targetLive = await tx.homeSpace.count({ where: { homeId: id, ...LIVE_SPACE } });
      // Re-checked under the lock: sweepUser soft-deletes empty homes without the per-home lock.
      if (targetLive === 0) throw notFound();
      // P3-quota §2: the cap on the target is 30 rooms (S6 §4.5: a move neither uses nor frees a room of the quota).
      if (targetLive >= HOME_LIMITS.rooms) throw limit('rooms', HOME_LIMITS.rooms);
      if (targetLive >= HOME_LIMITS.spaces) throw limit('spaces', HOME_LIMITS.spaces);
      const now = new Date();
      // The source home's connections (an entrance) cannot follow: they belong to the old home.
      await tx.homeConnection.deleteMany({ where: { homeId: source } });
      // Space first, designs second: a concurrent design create holding the space FOR SHARE is waited for (§5.2).
      await tx.homeSpace.update({
        where: { id: space.id },
        data: {
          homeId: id,
          levelId: input.levelId,
          x: input.x ?? 0,
          z: input.z ?? 0,
          rotationY: input.rotationY ?? 0,
          elevation: input.elevation ?? 0,
          // Only a given position is a placement; otherwise the space keeps its current flag (an unplaced one stays so).
          placed: input.x !== undefined || input.z !== undefined || input.rotationY !== undefined ? true : space.placed,
          // P3-2 R4/R6: the row keeps its captureKey, but a later capture layout leaves it alone.
          captureManaged: false,
          // P3-3d: the scan pose is in the old home's frame; it means nothing here.
          scanPose: Prisma.DbNull,
          // P3-5 5b: the session pose is in the old home's capture session; a space that stays unplaced here is not a block member.
          sessionPose: Prisma.DbNull,
        },
      });
      // P3-7 Rev 4: the room leaves its home, so its designs leave the source home's sets (the composite foreign key to the set needs the
      // set id null before the home id changes).
      await tx.design.updateMany({ where: { roomId: room.id }, data: { homeId: id, homeDesignId: null } });
      await tx.home.update({ where: { id: source }, data: { deletedAt: now } });
      // ... and the source home's sets die with the source home (it held this one room, so no live member remains).
      await tx.homeDesign.updateMany({ where: { homeId: source, deletedAt: null }, data: { deletedAt: now } });
      // Levels left without any space (dead ones included) are removed; the rest stay with the soft-deleted home.
      await tx.homeLevel.deleteMany({ where: { homeId: source, spaces: { none: {} } } });
      return this.get(userId, id, tx);
    });
  }

  async addConnection(
    userId: string,
    id: string,
    input: {
      kind: ConnectionKind;
      spaceAId: string;
      spaceBId?: string | null;
      openingAId?: string | null;
      openingBId?: string | null;
      params?: Record<string, unknown> | null;
      baseUpdatedAt?: string;
      acknowledgeConflicts?: boolean;
    },
  ): Promise<HomeDetailView> {
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, userId, id, input.baseUpdatedAt);
      const ids = [input.spaceAId, ...(input.spaceBId ? [input.spaceBId] : [])];
      const spaces = await tx.homeSpace.findMany({
        where: { id: { in: ids }, homeId: id, ...LIVE_SPACE },
        select: { id: true, roomId: true, kind: true, elevation: true, level: { select: { elevation: true } } },
      });
      if (new Set(spaces.map((s) => s.id)).size !== new Set(ids).size) throw notFound('Space');
      assertConnectionInput(input);
      if (input.kind === 'STAIR') {
        const [a, b] = ordered(spaces, input.spaceAId, input.spaceBId!);
        input = { ...input, spaceAId: a, spaceBId: b, openingAId: input.openingAId, openingBId: input.openingBId };
        await assertStairPlacement(tx, id, null, spaces, a, b, input.params);
        await assertStairSolids(tx, id, input.params ? [{ id: '__draft__', spaceAId: a, spaceBId: b, params: input.params }] : [], input.acknowledgeConflicts === true);
      }
      const count = await tx.homeConnection.count({ where: { homeId: id } });
      if (count >= HOME_LIMITS.connections) throw limit('connections', HOME_LIMITS.connections);
      const sides: [string, string][] = [];
      if (input.openingAId) sides.push([input.spaceAId, input.openingAId]);
      if (input.spaceBId && input.openingBId) sides.push([input.spaceBId, input.openingBId]);
      const geometry = await roomGeometries(tx, spaces.map((s) => s.roomId));
      for (const [spaceId, openingId] of sides) {
        const doc = geometry.get(spaces.find((s) => s.id === spaceId)!.roomId);
        if (!doc || !openingIdsOf(doc).has(openingId))
          throw new UnprocessableEntityException({ code: 'OPENING_UNKNOWN', message: 'The opening does not exist in that room.', details: { spaceId, openingId } });
        const used = await tx.homeConnection.count({
          where: { OR: [{ spaceAId: spaceId, openingAId: openingId }, { spaceBId: spaceId, openingBId: openingId }] },
        });
        if (used > 0)
          throw new ConflictException({ code: 'OPENING_IN_USE', message: 'The opening already belongs to a connection.', details: { spaceId, openingId } });
      }
      await tx.homeConnection.create({
        data: {
          homeId: id,
          kind: input.kind,
          spaceAId: input.spaceAId,
          spaceBId: input.spaceBId ?? null,
          openingAId: input.openingAId ?? null,
          openingBId: input.spaceBId ? (input.openingBId ?? null) : null,
          ...(input.params ? { params: input.params as Prisma.InputJsonValue } : {}),
        },
      });
      return this.get(userId, id, tx);
    });
  }

  /**
   * P3-6 R8: edits a STAIR connection (params and/or its two spaces). The row becomes a USER row so a later capture
   * layout never overwrites it. The spaces are re-ordered lower → A / upper → B.
   */
  async updateConnection(
    userId: string,
    id: string,
    connectionId: string,
    input: { params?: Record<string, unknown> | null; spaceAId?: string; spaceBId?: string; baseUpdatedAt?: string; acknowledgeConflicts?: boolean },
  ): Promise<HomeDetailView> {
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, userId, id, input.baseUpdatedAt);
      const row = await tx.homeConnection.findFirst({ where: { id: connectionId, homeId: id } });
      if (!row) throw notFound('Connection');
      if (row.kind !== 'STAIR')
        throw new BadRequestException({ code: 'CONNECTION_INVALID', message: 'Only STAIR connections can be updated.' });
      const next = {
        kind: row.kind,
        spaceAId: input.spaceAId ?? row.spaceAId,
        spaceBId: input.spaceBId ?? row.spaceBId,
        openingAId: row.openingAId,
        openingBId: row.openingBId,
        params: input.params === undefined ? (row.params as Record<string, unknown> | null) : input.params,
      };
      const ids = [next.spaceAId, ...(next.spaceBId ? [next.spaceBId] : [])];
      const spaces = await tx.homeSpace.findMany({
        where: { id: { in: ids }, homeId: id, ...LIVE_SPACE },
        select: { id: true, roomId: true, kind: true, elevation: true, level: { select: { elevation: true } } },
      });
      if (new Set(spaces.map((s) => s.id)).size !== new Set(ids).size) throw notFound('Space');
      assertConnectionInput(next);
      // P3-6e R4 / P3-6f: an old client must not overwrite newer params with older ones (it would silently drop newer fields).
      const downgrade = stairParamsDowngrade(row.params, input.params);
      if (downgrade)
        throw new ConflictException({ code: 'STAIR_VERSION_DOWNGRADE', message: `The stored stair uses params version ${downgrade.stored}; version ${downgrade.sent} params would drop its newer fields.` });
      const [a, b] = ordered(spaces, next.spaceAId, next.spaceBId!);
      await assertStairPlacement(tx, id, connectionId, spaces, a, b, next.params, { params: row.params, lowerSpaceId: row.spaceAId });
      await assertStairSolids(tx, id, next.params ? [{ id: connectionId, spaceAId: a, spaceBId: b, params: next.params }] : [], input.acknowledgeConflicts === true);
      await tx.homeConnection.update({
        where: { id: connectionId },
        data: {
          spaceAId: a,
          spaceBId: b,
          ...(input.params !== undefined ? { params: input.params === null ? Prisma.DbNull : (input.params as Prisma.InputJsonValue) } : {}),
          source: ConnectionSource.USER,
        },
      });
      return this.get(userId, id, tx);
    });
  }

  async removeConnection(userId: string, id: string, connectionId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, userId, id);
      const result = await tx.homeConnection.deleteMany({ where: { id: connectionId, homeId: id } });
      if (result.count === 0) throw notFound('Connection');
    });
  }
}

/** Throws 422 STAIR_PARAMS (with the zod field path) or 400 CONNECTION_INVALID for a connection that breaks the rules. */
function assertConnectionInput(input: Parameters<typeof connectionShapeError>[0]): void {
  if (input.kind === 'STAIR' && input.params !== undefined && input.params !== null) {
    const size = Buffer.byteLength(JSON.stringify(input.params), 'utf8');
    const issue = size <= CONNECTION_PARAMS_MAX_BYTES ? stairParamsIssue(input.params) : null;
    if (issue)
      throw new UnprocessableEntityException({
        code: 'STAIR_PARAMS',
        message: `Invalid stair params at ${issue.path || '(root)'}: ${issue.message}`,
        details: { path: issue.path },
      });
  }
  const shape = connectionShapeError(input);
  if (shape) throw new BadRequestException({ code: 'CONNECTION_INVALID', message: shape });
}

/**
 * P3-6k: the placement rules of a STAIR write, with the same engine functions the editors use.
 * - 422 STAIR_ROOM_NOT_ELIGIBLE: the lower space is neither a STAIR_HALL nor a room with a captured stair (also without params).
 * - 409 STAIR_OVERLAP (`details.otherId`): the stair's footprint (or its foot in another's stairwell opening) overlaps another
 *   STAIR of the home; only checked once the params parse and the two floors are placed. Existing overlapping rows stay
 *   readable: the rule applies to the write, so any later PATCH of such a row has to resolve it.
 * `lowerId` / `upperId` are already ordered lower -> A / upper -> B.
 */
async function assertStairPlacement(
  tx: Tx,
  homeId: string,
  connectionId: string | null,
  spaces: readonly { id: string; roomId: string; kind: SpaceKind; elevation: number; level: { elevation: number } }[],
  lowerId: string,
  upperId: string,
  params: unknown,
  stored?: { params: unknown; lowerSpaceId: string },
): Promise<void> {
  const lower = spaces.find((s) => s.id === lowerId)!;
  const geometry = await roomGeometries(tx, [lower.roomId]);
  if (!stairRoomEligible({ kind: lower.kind, room: { hasCapturedStairs: geometry.get(lower.roomId)?.hasCapturedStairs ?? false } }))
    throw new UnprocessableEntityException({
      code: 'STAIR_ROOM_NOT_ELIGIBLE',
      message: 'A stair starts in a stair room: mark the room as a stair hall, or use a room where a stair was scanned.',
      details: { spaceId: lowerId },
    });
  if (params === null || params === undefined) return;
  const others = await tx.homeConnection.findMany({
    where: { homeId, kind: 'STAIR', ...(connectionId ? { id: { not: connectionId } } : {}), spaceBId: { not: null } },
    select: { id: true, spaceAId: true, spaceBId: true, params: true },
  });
  if (others.length > 0) {
    const plan = await overlapPlan(tx, homeId);
    assertNoStairOverlap(plan, { id: connectionId ?? '__draft__', spaceAId: lowerId, spaceBId: upperId, params }, others);
  }
  await assertStairFootprintInRoom(tx, lower, spaces.find((s) => s.id === upperId)!, params, stored, geometry.get(lower.roomId)?.floorPolygon ?? []);
}

/**
 * P3-6n: 422 STAIR_FOOTPRINT_OUTSIDE_ROOM when the stair footprint (home frame) is not inside the lower space's room polygon
 * (the engine's `stairFits` rule, 2 cm). On a PATCH (`stored`) only when the footprint changed, the lower space differs or the stored
 * params cannot be read, so a legacy stair stays editable (railing or note changes). Floor Y = level elevation + space elevation.
 */
async function assertStairFootprintInRoom(
  tx: Tx,
  lower: { id: string; elevation: number; level: { elevation: number } },
  upper: { elevation: number; level: { elevation: number } },
  params: unknown,
  stored: { params: unknown; lowerSpaceId: string } | undefined,
  polygon: readonly Vec2[],
): Promise<void> {
  const parsed = StairParamsSchema.safeParse(params);
  if (!parsed.success || polygon.length < 3) return;
  const lowerY = lower.level.elevation + lower.elevation;
  const upperY = upper.level.elevation + upper.elevation;
  if (stored && stored.lowerSpaceId === lower.id) {
    const old = StairParamsSchema.safeParse(stored.params);
    if (old.success && !stairFootprintChanged(old.data, parsed.data, lowerY, upperY)) return;
  }
  const pose = await tx.homeSpace.findUnique({ where: { id: lower.id }, select: { x: true, z: true, rotationY: true } });
  if (!pose) return;
  const ring = polygon.map((p) => {
    const h = spaceToHome({ ...pose, elevation: lower.elevation }, lower.level.elevation, [p[0], p[1]]);
    return [h.x, h.z] as Vec2;
  });
  let outside: boolean;
  try {
    outside = stairFootprintOutsideRoom(parsed.data, ring, lowerY, upperY);
  } catch {
    return; // a stair that has no layout is left to the other rules
  }
  if (outside)
    throw new UnprocessableEntityException({
      code: 'STAIR_FOOTPRINT_OUTSIDE_ROOM',
      message: 'The stair footprint must lie inside its lower room.',
      details: { spaceId: lower.id },
    });
}

type OverlapPlan = Parameters<typeof stairOverlapEntry>[0];
type OverlapStair = { id: string; spaceAId: string; spaceBId: string | null; params: unknown };

/** Levels and live spaces of a home, as `stairOverlapEntry` reads them. */
async function overlapPlan(tx: Tx, homeId: string): Promise<OverlapPlan> {
  const [levels, homeSpaces] = await Promise.all([
    tx.homeLevel.findMany({ where: { homeId }, select: { id: true, sortOrder: true, elevation: true } }),
    tx.homeSpace.findMany({ where: { homeId, ...LIVE_SPACE }, select: { id: true, levelId: true, elevation: true, placed: true } }),
  ]);
  return { levels, spaces: homeSpaces };
}

/** The overlap rule of the stair checks: 409 STAIR_OVERLAP (`details.otherId`) when `stair` overlaps one of `others`. */
function assertNoStairOverlap(plan: OverlapPlan, stair: OverlapStair, others: readonly OverlapStair[]): void {
  const draft = stairOverlapEntry(plan, stair);
  if (!draft) return;
  for (const o of others) {
    const entry = stairOverlapEntry(plan, o);
    if (entry && stairPairOverlapArea(draft, entry) > STAIR_OVERLAP_MIN_AREA)
      throw new ConflictException({ code: 'STAIR_OVERLAP', message: 'The stair overlaps another stair of the home.', details: { otherId: o.id } });
  }
}

/**
 * P3-3d: after a placement write, every re-written stair must not overlap another stair of the home (read from the new state).
 * Two re-written stairs with the same lower space moved together with that space (one rigid move), so their relative position did
 * not change and an overlap between them is not this write's doing.
 */
async function assertRewrittenStairsDoNotOverlap(tx: Tx, homeId: string, rewritten: ReadonlySet<string>): Promise<void> {
  const stairs = await tx.homeConnection.findMany({
    where: { homeId, kind: 'STAIR', spaceBId: { not: null } },
    select: { id: true, spaceAId: true, spaceBId: true, params: true },
  });
  const plan = await overlapPlan(tx, homeId);
  for (const stair of stairs) {
    if (rewritten.has(stair.id)) assertNoStairOverlap(plan, stair, stairs.filter((o) => o.id !== stair.id && !(rewritten.has(o.id) && o.spaceAId === stair.spaceAId)));
  }
}

interface PlacementWrite {
  spaceId: string;
  to: PlacementPose;
  /** The pose is the space's scan pose: it goes back to it and to the capture's hands. */
  restore: boolean;
}

/**
 * P3-3d: what `PUT /homes/:id/placements` really writes, from the live rows of the home. The draft is normalised first: a pose equal
 * to a space's scan pose within 1e-6 (rotation as an angle) becomes exactly that pose. A write is a move (`placementMoved`), or a
 * restore of a space that already sits on its scan pose (it still has to forget it and be capture-managed again). Throws 404 for a
 * space that is not a live space of the home.
 */
async function placementPlan(
  tx: Tx,
  homeId: string,
  spaces: readonly { id: string; x: number; z: number; rotationY: number }[],
) {
  const rows = await tx.homeSpace.findMany({
    where: { homeId, ...LIVE_SPACE },
    select: { id: true, x: true, z: true, rotationY: true, placed: true, captureManaged: true, scanPose: true, sessionPose: true },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const unknown = spaces.find((s) => !byId.has(s.id));
  if (unknown) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Space not found.', details: { spaceId: unknown.id } });
  const restores = new Set<string>();
  const draft: Record<string, PlacementPose> = {};
  for (const s of spaces) {
    const pose: PlacementPose = { x: s.x, z: s.z, rotationY: s.rotationY };
    const scan = scanPoseOf(byId.get(s.id)!.scanPose);
    if (scan && !placementPoseChanged(pose, scan)) {
      restores.add(s.id);
      draft[s.id] = { x: scan.x, z: scan.z, rotationY: scan.rotationY };
    } else draft[s.id] = pose;
  }
  const writes: PlacementWrite[] = placementMoved(rows, draft).map((m) => ({ spaceId: m.spaceId, to: m.to, restore: restores.has(m.spaceId) }));
  for (const id of restores) if (!writes.some((w) => w.spaceId === id)) writes.push({ spaceId: id, to: draft[id]!, restore: true });
  return { rows, draft, writes };
}

/** P3-3d: the scan pose to remember when a placed, capture-managed space is placed by hand; nothing once it is kept (or when no capture placed it). */
function scanPoseToKeep(row: Pick<HomeSpace, 'x' | 'z' | 'rotationY' | 'placed' | 'captureManaged' | 'scanPose'>): { scanPose?: Prisma.InputJsonValue } {
  if (!row.captureManaged || !row.placed || scanPoseOf(row.scanPose) !== null) return {};
  return { scanPose: { x: row.x, z: row.z, rotationY: row.rotationY } };
}

/** P3-5 5b D4: every write that places a space forgets its session pose (it only describes a space that is still unplaced). */
function sessionPoseToClear(row: { sessionPose?: unknown }): { sessionPose?: typeof Prisma.DbNull } {
  return (row.sessionPose ?? null) === null ? {} : { sessionPose: Prisma.DbNull };
}

/** P3-6 R7: floor height = level.elevation + space.elevation. Returns [lowerId, upperId]; 422 when they are too close. */
function ordered(
  spaces: readonly { id: string; elevation: number; level: { elevation: number } }[],
  aId: string,
  bId: string,
): [string, string] {
  const height = (id: string) => {
    const s = spaces.find((x) => x.id === id)!;
    return { id, floorHeight: s.level.elevation + s.elevation };
  };
  const pair = orderStairSpaces(height(aId), height(bId));
  if (!pair)
    throw new UnprocessableEntityException({
      code: 'STAIR_FLOOR_HEIGHT',
      message: 'The two spaces of a stair need floor heights at least 0.10 m apart.',
    });
  return [pair.lower.id, pair.upper.id];
}

function levelView(l: HomeLevel): HomeLevelView {
  return { id: l.id, name: l.name, sortOrder: l.sortOrder, elevation: l.elevation };
}

export function connectionView(c: HomeConnection): HomeConnectionView {
  return {
    id: c.id,
    kind: c.kind,
    spaceAId: c.spaceAId,
    spaceBId: c.spaceBId,
    openingAId: c.openingAId,
    openingBId: c.openingBId,
    stale: c.stale,
    params: (c.params as Record<string, unknown> | null) ?? null,
    source: c.source,
  };
}
