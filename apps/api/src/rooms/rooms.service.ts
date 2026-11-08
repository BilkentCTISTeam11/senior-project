import { InjectQueue } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE, ROOM_CAPTURE_JOB_OPTIONS, type ValidateRoomCaptureJob } from '@keyif/jobs';
import { Queue } from 'bullmq';
import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  retypeCapturedObject,
  RetypeCapturedObjectError,
  type RoomDocument,
  RoomDocumentSchema,
  SceneDocumentSchema,
  type SceneDocument,
  type RoomWall,
  CeilingAreaSchema,
  CeilingFrameSchema,
  RaisedAreaSchema,
  RoomStructureSchema,
  SCHEMA_VERSION,
  WALL_ID_PATTERN,
  rectangularRoomPolygon,
  type Vec2,
} from '@keyif/scene-schema';
import {
  captureStatus,
  captureReportView,
  type CaptureReport,
  type CaptureStatus,
  ensureCounterClockwise,
  newCeilingOffenders,
  openingsAboveCeiling,
  openingsChanged,
  openingProductRuleIssues,
  previousOpeningProductsOf,
  reconcileOpeningBindings,
  mintWallIds,
  openingsOverlap,
  reanchorStructures,
  reconcileWallIds,
  roomCaptureFingerprint,
  signedArea,
  validateCeilingAreas,
  validatePolygon,
  validateRaisedAreas,
  validateStructures,
  validateStructureOpenings,
  wallAttachmentOf,
  wallsOf,
} from '@keyif/scene-engine';
import { randomUUID } from 'node:crypto';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { ConsentType, CapabilityClass, type Prisma, type Room, RoomSource } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DesignsService } from './designs.service';
import { type ApplyOpeningProductDto } from './dto/opening-product.dto';
import { CAPTURE_COLOR_CONSENT_VERSION, CAPTURE_CONSENT_LATEST_VERSION, CAPTURE_CONSENT_REQUIRED_VERSION, isCurrentConsent, LEGACY_CAPTURE_CONSENT_VERSION } from '../users/consent';
import {
  type CaptureRoomDto,
  type CapturedObjectInputDto,
  type CreateFromTemplateDto,
  type CreatePolygonRoomDto,
  type CreateRectRoomDto,
  type OpeningInputDto,
  type StructureOpeningInputDto,
  type UpdateRoomDto,
} from './dto/room.dto';

/** 61-H: at most this many designs are named in a `ROOM_ITEMS_ABOVE_CEILING` error (`count` has the total). */
const MAX_LISTED_DESIGNS = 10;
/** CV2-16d0b: a room PATCH that changes its openings rewrites every live design of the room; above this many it is refused. */
export const MAX_RECONCILED_DESIGNS = 50;

/** The live designs of a room as one check or fan-out sees them (loaded once, outside the transaction). */
interface LoadedRoomDesigns {
  /** `designsStamp` at load time: the race guard compares it again inside the transaction. */
  stamp: number;
  /** Every live row, parsed or not; the cap counts these. */
  total: number;
  designs: { id: string; name: string; version: number; scene: SceneDocument }[];
  /** One catalogue snapshot for all designs, built on first use. */
  catalog: () => Promise<Awaited<ReturnType<DesignsService['catalogFor']>>>;
}

/** 61-H: whether an edit changes anything the ceiling check depends on (ceiling, dropped areas, frame, floor shape). */
function ceilingShapeChanged(a: RoomDocument, b: RoomDocument): boolean {
  const shape = (r: RoomDocument) =>
    JSON.stringify([r.ceilingHeight, r.ceilingAreas ?? [], r.ceilingFrame ?? null, r.raisedAreas ?? [], r.floorPolygon]);
  return shape(a) !== shape(b);
}

export interface RoomView {
  id: string;
  name: string;
  source: RoomSource;
  originClass: CapabilityClass;
  isTemplate: boolean;
  templateKey: string | null;
  area: number;
  ceilingHeight: number;
  document: RoomDocument;
  captureStatus: CaptureStatus | null;
  captureReport?: CaptureReport | null;
  designCount: number;
  /** CV2-16d0b: PATCH only; the designs this edit rewrote (rails and curtains followed a moved window), with their new versions. */
  designVersions?: { id: string; version: number }[];
  createdAt: string;
  updatedAt: string;
}

/**
 * FR-ROOM-01/02/04/05/06/07/08: rooms are stored as one client-independent document
 * (NFR-MNT-01) plus a few indexed columns; openings are also rows for reporting.
 */
/** The largest room extent (m) on either axis; far beyond any real room, small enough for exact float geometry. */
export const ROOM_EXTENT_MAX = 1000;

@Injectable()
export class RoomsService {
  private readonly log = new Logger(RoomsService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    @InjectQueue(ROOM_CAPTURE_QUEUE) private readonly captureQueue: Queue<ValidateRoomCaptureJob>,
    @Inject(CAPTURE_CONSENT_REQUIRED_VERSION) private readonly requiredConsentVersion: number,
    private readonly designs: DesignsService,
  ) {}

  async listMine(userId: string): Promise<RoomView[]> {
    const rooms = await this.prisma.room.findMany({
      where: { userId, deletedAt: null },
      orderBy: { updatedAt: 'desc' },
      include: { _count: { select: { designs: { where: { deletedAt: null } } } } },
    });
    return rooms.map((r) => this.view(r, r._count.designs));
  }

  async listTemplates(): Promise<RoomView[]> {
    const rooms = await this.prisma.room.findMany({
      where: { isTemplate: true, deletedAt: null },
      orderBy: { name: 'asc' },
    });
    return rooms.map((r) => this.view(r, 0));
  }

  async getOwned(userId: string, id: string): Promise<RoomView> {
    const room = await this.prisma.room.findFirst({
      where: { id, userId, deletedAt: null },
      include: { _count: { select: { designs: { where: { deletedAt: null } } } } },
    });
    if (!room) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
    return this.view(room, room._count.designs, true);
  }

  async createRect(userId: string, dto: CreateRectRoomDto): Promise<RoomView> {
    assertCreateStructureIds(dto.structures);
    const polygon = rectangularRoomPolygon(dto.width, dto.depth);
    return this.create(
      userId,
      dto.name,
      RoomSource.CONFIGURATOR_RECT,
      dto.originClass ?? CapabilityClass.C,
      polygon,
      dto.ceilingHeight,
      dto.openings ?? [],
      dto.raisedAreas === undefined ? [] : dto.raisedAreas,
      dto.ceilingAreas === undefined ? [] : dto.ceilingAreas,
      dto.ceilingFrame,
      dto.structures === undefined ? [] : dto.structures,
    );
  }

  async createPolygon(userId: string, dto: CreatePolygonRoomDto): Promise<RoomView> {
    assertCreateStructureIds(dto.structures);
    return this.create(
      userId,
      dto.name,
      RoomSource.CONFIGURATOR_POLYGON,
      dto.originClass ?? CapabilityClass.C,
      dto.floorPolygon,
      dto.ceilingHeight,
      dto.openings ?? [],
      dto.raisedAreas === undefined ? [] : dto.raisedAreas,
      dto.ceilingAreas === undefined ? [] : dto.ceilingAreas,
      dto.ceilingFrame,
      dto.structures === undefined ? [] : dto.structures,
    );
  }

  async createFromTemplate(userId: string, dto: CreateFromTemplateDto): Promise<RoomView> {
    const template = await this.prisma.room.findFirst({
      where: { templateKey: dto.templateKey, isTemplate: true },
    });
    if (!template)
      throw new NotFoundException({ code: 'TEMPLATE_UNKNOWN', message: 'Template not found.' });
    const doc = RoomDocumentSchema.parse(template.document);
    return this.create(
      userId,
      dto.name ?? template.name,
      RoomSource.TEMPLATE,
      dto.originClass ?? CapabilityClass.C,
      doc.floorPolygon,
      doc.ceilingHeight,
      doc.openings.map(({ id: _id, ...o }) => o),
      doc.raisedAreas,
      doc.ceilingAreas,
      doc.ceilingFrame,
      doc.structures ?? [],
    );
  }

  async createCapture(userId: string, dto: CaptureRoomDto): Promise<RoomView> {
    await this.entitlements.assertUser(userId, 'capture');
    const result = await this.prisma.$transaction(async (tx) => {
      if (dto.consentVersion !== undefined && dto.consentVersion > CAPTURE_CONSENT_LATEST_VERSION) {
        throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Unknown capture consent text version.' });
      }
      const active = await tx.userConsent.findMany({ where: { userId, type: ConsentType.CAPTURE, withdrawnAt: null } });
      const current = active.some((row) => isCurrentConsent(row, this.requiredConsentVersion));
      const consentVersion = dto.consentVersion ?? LEGACY_CAPTURE_CONSENT_VERSION;
      if (!current && dto.consent !== true) {
        throw new BadRequestException({ code: 'CAPTURE_CONSENT_REQUIRED', message: 'Room capture consent is required.', details: { requiredVersion: this.requiredConsentVersion } });
      }
      if (!current && consentVersion < this.requiredConsentVersion) {
        throw new BadRequestException({ code: 'CAPTURE_CONSENT_OUTDATED', message: 'The room capture consent text is outdated.', details: { requiredVersion: this.requiredConsentVersion } });
      }
      const highest = Math.max(0, ...active.map((row) => row.textVersion ?? LEGACY_CAPTURE_CONSENT_VERSION));
      const effective = Math.max(highest, dto.consent === true ? consentVersion : 0);
      if ((dto.surfaceColors !== undefined || dto.capturedObjects.some((o) => o.colorHex !== undefined))
        && effective < CAPTURE_COLOR_CONSENT_VERSION) {
        throw new BadRequestException({ code: 'CAPTURE_CONSENT_OUTDATED', message: 'Colour capture requires the updated consent text.', details: { requiredVersion: CAPTURE_COLOR_CONSENT_VERSION } });
      }
      // create checks quota before geometry. A failure rolls back both room and consent.
      const room = await this.create(userId, dto.name, RoomSource.CAPTURE, CapabilityClass.A,
        dto.floorPolygon, dto.ceilingHeight, dto.openings, captureIds(dto.raisedAreas), captureIds(dto.ceilingAreas), undefined, captureIds(dto.structures), dto.capturedObjects, tx, dto.surfaceColors);
      if (!current || (dto.consent === true && consentVersion > highest)) await tx.userConsent.create({ data: { userId, type: ConsentType.CAPTURE, textVersion: consentVersion } });
      return room;
    });
    await this.enqueueCapture(result.id);
    return result;
  }

  async update(
    userId: string,
    id: string,
    dto: UpdateRoomDto,
    /** CV2-16d0c: extra writes that must land with the room or not at all; runs in the transaction after the fan-out (a throw rolls everything back). */
    inTransaction?: (
      tx: Prisma.TransactionClient,
      reconciled: { id: string; version: number; scene: SceneDocument }[],
      document: RoomDocument,
    ) => Promise<void>,
  ): Promise<RoomView> {
    const existing = await this.prisma.room.findFirst({ where: { id, userId, deletedAt: null } });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
    if (dto.baseUpdatedAt !== undefined && Date.parse(dto.baseUpdatedAt) !== existing.updatedAt.getTime())
      throw new ConflictException({ code: 'ROOM_CHANGED', message: 'The room changed. Reload and try again.' });
    // CV3-01a: wall ids describe the edges of the polygon sent with them, one id per edge.
    if (dto.wallIds != null && dto.wallIds.length !== dto.floorPolygon?.length)
      throw new BadRequestException({ code: 'WALL_IDS_INVALID', message: 'Send one wall id per edge of floorPolygon.' });
    // Renames must work even for legacy documents and cannot overwrite geometry.
    if (dto.name !== undefined && Object.keys(dto).every((key) => key === 'name' || key === 'baseUpdatedAt' || dto[key as keyof UpdateRoomDto] === undefined)) {
      const result = await this.prisma.room.updateMany({
        where: { id, userId, deletedAt: null },
        data: { name: dto.name },
      });
      if (result.count === 0)
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
      const room = await this.prisma.room.findFirst({
        where: { id, userId, deletedAt: null },
        include: { _count: { select: { designs: { where: { deletedAt: null } } } } },
      });
      if (!room) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
      return this.view(room, room._count.designs);
    }
    const current = RoomDocumentSchema.parse(existing.document);
    // Reversing a clockwise ring would move every wall-keyed record (and wall id) to another wall.
    if (dto.floorPolygon && signedArea(dto.floorPolygon.map(([x, z]) => [round(x), round(z)] as Vec2)) < 0
      && hasWallKeyedData(current))
      throw new BadRequestException({ code: 'POLYGON_WINDING', message: 'The floor polygon must be counter-clockwise.' });
    const polygon = dto.floorPolygon ?? current.floorPolygon;
    const ceilingHeight = dto.ceilingHeight ?? current.ceilingHeight;
    const openings = dto.openings
      ? this.buildOpenings(polygon, dto.openings, new Set(current.openings.map((o) => o.id)))
      : current.openings;
    // Existing areas are already origin-relative; move them into a new polygon input's frame
    // before buildDocument applies that input's origin shift.
    const shiftIntoNewFrame = <T extends { x: number; z: number }>(areas: T[]): T[] =>
      areas.map((area) => ({
        ...area,
        x: area.x + Math.min(...polygon.map(([x]) => x)),
        z: area.z + Math.min(...polygon.map(([, z]) => z)),
      }));
    const raisedAreasInput =
      dto.raisedAreas !== undefined
        ? dto.raisedAreas
        : dto.floorPolygon
          ? shiftIntoNewFrame(current.raisedAreas)
          : current.raisedAreas;
    const ceilingAreasInput =
      dto.ceilingAreas !== undefined
        ? dto.ceilingAreas
        : dto.floorPolygon
          ? shiftIntoNewFrame(current.ceilingAreas)
          : current.ceilingAreas;
    // No x/z of its own (it spans the whole room), so unlike raisedAreas/ceilingAreas it needs no
    // shift into a new polygon's frame when only the floor polygon changes.
    const ceilingFrameInput = dto.ceilingFrame !== undefined ? dto.ceilingFrame : current.ceilingFrame;
    // When only the polygon is re-sent, columns keep their place like the areas, and an interior
    // wall attached to a room wall moves with that wall (re-checked in buildDocument either way).
    // Structure ids follow the opening-id rule: kept only when they name a structure of this room.
    const structureIds = new Map<string, string>();
    const structuresInput =
      dto.structures !== undefined
        ? keepRoomIds(dto.structures, new Set((current.structures ?? []).map((s) => s.id)), structureIds)
        : dto.floorPolygon
          ? reanchorStructures(current.structures ?? [], current.floorPolygon, dto.floorPolygon)
          : (current.structures ?? []);
    // Ids are unique across both opening lists: scene finishes and fitted products are keyed by them.
    const structureOpenings = dto.structureOpenings
      ? this.buildStructureOpenings(
          // An opening sent with a new interior wall follows that wall's minted id.
          dto.structureOpenings.map((o) => ({ ...o, structureId: structureIds.get(o.structureId) ?? o.structureId })),
          new Set((current.structureOpenings ?? []).map((o) => o.id)),
          new Set(openings.map((o) => o.id)),
        )
      : (current.structureOpenings ?? []);
    const document = this.buildDocument(
      existing.source,
      existing.originClass,
      polygon,
      ceilingHeight,
      openings,
      current.capturedObjects,
      raisedAreasInput,
      ceilingAreasInput,
      ceilingFrameInput,
      structuresInput,
      dto.floorPolygon
        ? current.surfaceColors?.floor || current.surfaceColors?.ceiling
          ? { floor: current.surfaceColors.floor, ceiling: current.surfaceColors.ceiling }
          : undefined
        : current.surfaceColors,
      structureOpenings,
      // Carried-over openings follow their wall out; ones the client just sent must be valid.
      dto.structureOpenings === undefined,
      (input) => reconcileWallIds(current.floorPolygon, current.walls, input, dto.wallIds ?? undefined).walls,
    );
    // A design-share copy (`copyDocument`) keeps source CAPTURE but has no scanned objects and no capture status: nothing was scanned
    // by this user, so its geometry edits are not queued for capture checks (they would only raise a "check" badge). A scanned room
    // always has a status from creation on; a pre-M8 scan without one is still checked while it has scanned objects.
    // Task 61-H: nothing may end up above the ceiling. Doors/windows (room walls, `ceilingHeight` only) for every PATCH;
    // the room's designs when the ceiling or floor shape changed (owner Q1).
    this.assertOpeningsFit(current, document);
    // 61-H: the designs are checked when the ceiling or floor shape changed. CV2-16d0b: they are also followed (rails and curtains move
    // with their window) when the openings changed. Both need the same load and the same race guard, so `designsStamp` exists for either.
    const ceilingChanged = ceilingShapeChanged(current, document);
    const openingsDiffer = openingsChanged(current, document);
    const startedAt = Date.now();
    const loaded = ceilingChanged || openingsDiffer ? await this.loadRoomDesigns(id) : undefined;
    if (loaded && openingsDiffer && loaded.total > MAX_RECONCILED_DESIGNS)
      throw new UnprocessableEntityException({
        code: 'ROOM_TOO_MANY_DESIGNS',
        message: 'This room has too many designs to update them all. Delete some designs and try again.',
        details: { count: loaded.total, limit: MAX_RECONCILED_DESIGNS },
      });
    if (loaded && ceilingChanged) await this.assertDesignsFit(id, current, document, loaded);
    const designsStamp = loaded?.stamp;
    const reconciled = loaded && openingsDiffer ? await this.reconcileDesigns(current, document, loaded) : [];
    const scannedByUser = existing.captureStatus !== null || current.capturedObjects.length > 0;
    const changed =
      existing.source === RoomSource.CAPTURE &&
      scannedByUser &&
      roomCaptureFingerprint(current) !== roomCaptureFingerprint(document);
    const room = await this.prisma.$transaction(async (tx) => {
      const result = await tx.room.updateMany({
        where: { id, userId, deletedAt: null, updatedAt: existing.updatedAt },
        data: {
          ...(changed ? { captureStatus: 'PENDING' as const } : {}),
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          floorPolygon: document.floorPolygon,
          ceilingHeight,
          document: document as unknown as Prisma.InputJsonValue,
        },
      });
      if (result.count === 0)
        throw new ConflictException({ code: 'ROOM_CHANGED', message: 'The room changed. Reload and try again.' });
      // 61-H (architect 3, review 5): a design saved since the check was not checked; refuse with its own code (the room
      // itself did not change, so the client does not reload it, it asks to try again).
      if (designsStamp !== undefined && (await this.designsStamp(id, tx)) !== designsStamp)
        throw new ConflictException({
          code: 'ROOM_DESIGNS_CHANGED',
          message: 'A design of this room was saved while the room was checked. Try again.',
        });
      if (dto.openings) {
        await tx.roomOpening.deleteMany({ where: { roomId: id } });
        await tx.roomOpening.createMany({
          data: document.openings.map((o) => ({ id: o.id, roomId: id, ...openingRow(o) })),
        });
      }
      // CV2-16d0b: only the writes run here. Each reconciled design is a compare-and-set on the version it was loaded at; a design
      // saved in between (the stamp above also catches a new one) rolls the whole PATCH back as ROOM_DESIGNS_CHANGED.
      for (const design of reconciled) {
        const written = await tx.design.updateMany({
          where: { id: design.id, version: design.version, deletedAt: null },
          data: {
            scene: design.scene as unknown as Prisma.InputJsonValue,
            version: { increment: 1 },
            itemCount: design.scene.items.length,
          },
        });
        if (written.count !== 1)
          throw new ConflictException({
            code: 'ROOM_DESIGNS_CHANGED',
            message: 'A design of this room was saved while the room was checked. Try again.',
          });
      }
      await inTransaction?.(tx, reconciled, document);
      return tx.room.findUniqueOrThrow({
        where: { id },
        include: { _count: { select: { designs: { where: { deletedAt: null } } } } },
      });
    });
    if (loaded && openingsDiffer)
      this.log.log({
        event: 'room.openings_reconcile',
        roomId: id,
        designs: loaded.total,
        rewritten: reconciled.length,
        durationMs: Date.now() - startedAt,
      });
    if (changed) await this.enqueueCapture(room.id);
    return {
      ...this.view(room, room._count.designs),
      designVersions: reconciled.map((d) => ({ id: d.id, version: d.version + 1 })),
    };
  }

  /**
   * CV2-16d0c (spec §2.5 item 4): the atomic pick. One transaction applies the room patch (with the fan-out to every design of the
   * room, the same stamp and compare-and-set as `PATCH /rooms/:id`) and sets the opening's product on this design (compare-and-set
   * on `baseVersion`). A failure anywhere (a refused patch, a stale version, a changed room, a product that is not valid) leaves the
   * room and every design as they were.
   */
  async applyOpeningProduct(
    userId: string,
    designId: string,
    dto: ApplyOpeningProductDto,
  ): Promise<{ design: Awaited<ReturnType<DesignsService['get']>>; room: RoomView }> {
    const design = await this.prisma.design.findFirst({ where: { id: designId, userId, deletedAt: null } });
    if (!design) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' });
    if (design.version !== dto.baseVersion)
      throw new ConflictException({
        code: 'VERSION_CONFLICT',
        message: 'This design was changed elsewhere. Reload to continue.',
        details: { currentVersion: design.version },
      });
    const roomRow = await this.prisma.room.findFirst({ where: { id: design.roomId, userId, deletedAt: null } });
    if (!roomRow) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
    const roomDoc = RoomDocumentSchema.parse(roomRow.document);
    const outer = roomDoc.openings.find((o) => o.id === dto.openingId);
    const inner = outer ? undefined : (roomDoc.structureOpenings ?? []).find((o) => o.id === dto.openingId);
    const target = outer ?? inner;
    if (!target || target.type === 'OPENING')
      throw new UnprocessableEntityException({
        code: 'OPENING_PRODUCT_INVALID',
        field: dto.openingId,
        message: 'Choose a door or window of this room.',
      });
    const storedScene = SceneDocumentSchema.parse(design.scene);
    const stored = (storedScene.openings ?? []).find((f) => f.openingId === dto.openingId);
    // Same rule as a save: only a new or changed reference is checked, so clearing always works.
    if (dto.productId && (stored?.productId !== dto.productId || stored?.variantId !== dto.variantId))
      await this.designs.assertOpeningProducts(
        [{ openingId: dto.openingId, productId: dto.productId, ...(dto.variantId ? { variantId: dto.variantId } : {}) }],
        roomDoc,
      );
    const patch = dto.productId ? dto.patch : undefined;
    const merge = <T extends { id: string; swing: string }>(o: T): T => (o.id === dto.openingId && patch ? { ...o, ...patch, swing: patch.swing ?? o.swing } : o);
    const roomDto: UpdateRoomDto = {
      baseUpdatedAt: dto.baseUpdatedAt ?? roomRow.updatedAt.toISOString(),
      ...(outer
        ? { openings: roomDoc.openings.map((o) => merge(o)) as UpdateRoomDto['openings'] }
        : { structureOpenings: (roomDoc.structureOpenings ?? []).map((o) => merge(o)) as UpdateRoomDto['structureOpenings'] }),
    };
    const room = await this.update(userId, design.roomId, roomDto, async (tx, reconciled, document) => {
      // The fan-out may already have rewritten this design (a rail followed the window): build on that scene and version.
      const fanned = reconciled.find((d) => d.id === designId);
      // The fan-out loaded this design after the check at the top; if a save landed in between, its version is no longer the one the client based on.
      if (fanned && fanned.version !== dto.baseVersion)
        throw new ConflictException({
          code: 'VERSION_CONFLICT',
          message: 'This design was changed elsewhere. Reload to continue.',
          details: { currentVersion: fanned.version },
        });
      const row = await tx.design.findFirst({ where: { id: designId, deletedAt: null } });
      const expected = fanned ? fanned.version + 1 : dto.baseVersion;
      if (!row || row.version !== expected)
        throw new ConflictException({
          code: 'VERSION_CONFLICT',
          message: 'This design was changed elsewhere. Reload to continue.',
          details: { currentVersion: row?.version ?? null },
        });
      const base = fanned ? fanned.scene : SceneDocumentSchema.parse(row.scene);
      const existing = base.openings ?? [];
      const { productId: _p, variantId: _v, ...rest } = existing.find((f) => f.openingId === dto.openingId) ?? { openingId: dto.openingId };
      const next = {
        ...rest,
        openingId: dto.openingId,
        ...(dto.productId ? { productId: dto.productId, ...(dto.variantId ? { variantId: dto.variantId } : {}) } : {}),
      };
      const others = existing.filter((f) => f.openingId !== dto.openingId);
      // A finish left with nothing but its id is dropped, as the editor's `setOpeningProduct` does.
      const openings = Object.keys(next).length > 1 ? [...others, next] : others;
      if (JSON.stringify(openings) === JSON.stringify(existing)) return;
      // Only the door/window product rules run here, not a full `validateScene` (the next save does that): a sliding door that is new
      // or changed on this opening must not block an item. Rolled back with the room patch.
      if (dto.productId) {
        const scene = { ...base, openings };
        const { dims } = await this.designs.catalogFor(scene, undefined, { templates: true });
        const blocks = openingProductRuleIssues(document, scene, dims, previousOpeningProductsOf(storedScene)).filter((i) => i.severity === 'BLOCK');
        if (blocks.length)
          throw new UnprocessableEntityException({
            code: 'OPENING_PRODUCT_BLOCKED',
            message: blocks[0]!.message,
            details: { issues: blocks },
          });
      }
      const written = await tx.design.updateMany({
        where: { id: designId, version: expected, deletedAt: null },
        data: {
          scene: { ...base, openings } as unknown as Prisma.InputJsonValue,
          version: { increment: 1 },
        },
      });
      if (written.count !== 1)
        throw new ConflictException({
          code: 'VERSION_CONFLICT',
          message: 'This design was changed elsewhere. Reload to continue.',
          details: { currentVersion: null },
        });
    });
    return { design: await this.designs.get(userId, designId), room };
  }

  /** The room's live designs, parsed; an unparsable scene is skipped and logged (the cap still counts it). */
  private async loadRoomDesigns(roomId: string): Promise<LoadedRoomDesigns> {
    const stamp = await this.designsStamp(roomId);
    const rows = await this.prisma.design.findMany({
      where: { roomId, deletedAt: null },
      select: { id: true, name: true, version: true, scene: true },
      orderBy: { updatedAt: 'desc' },
    });
    const designs = rows.flatMap((row) => {
      const parsed = SceneDocumentSchema.safeParse(row.scene);
      if (!parsed.success) {
        this.log.warn({ event: 'room.ceiling_check.unparsed_design', roomId, designId: row.id });
        return [];
      }
      return [{ id: row.id, name: row.name, version: row.version, scene: parsed.data }];
    });
    let catalog: ReturnType<LoadedRoomDesigns['catalog']> | undefined;
    return {
      stamp,
      total: rows.length,
      designs,
      // Merge with CV3: the template catalogue too, so kitchen runs are derived under each room as the save derives them.
      catalog: () => {
        if (!catalog) {
          const items = designs.flatMap((d) => d.scene.items);
          catalog = this.designs.catalogFor(
            { ...(designs[0]!.scene as SceneDocument), items },
            new Set(items.map((i) => i.productId)),
            { templates: true },
          );
        }
        return catalog;
      },
    };
  }

  /**
   * CV2-16d0b (spec §2.3): the pure `reconcileOpeningBindings` for every live design of the room, so a rail in another design is not
   * stranded. Runs outside the transaction; returns only the designs whose scene changed. It writes no new scene key, so no
   * `X-Scene-Capabilities` check is needed.
   */
  private async reconcileDesigns(
    current: RoomDocument,
    next: RoomDocument,
    loaded: LoadedRoomDesigns,
  ): Promise<{ id: string; version: number; scene: SceneDocument }[]> {
    if (loaded.designs.length === 0) return [];
    // Curtains are the only items it moves: the catalogue is read only when some design has a rail to follow.
    const needsProducts = loaded.designs.some((d) => (d.scene.curtainRails?.length ?? 0) > 0 && d.scene.items.length > 0);
    const dims = needsProducts ? (await loaded.catalog()).dims : new Map();
    return loaded.designs.flatMap((d) => {
      const { scene } = reconcileOpeningBindings(current, next, d.scene, dims);
      return scene === d.scene ? [] : [{ id: d.id, version: d.version, scene }];
    });
  }

  /** 61-H: refuses a room-wall door/window that this edit puts above the ceiling (`openingsAboveCeiling`). */
  private assertOpeningsFit(current: RoomDocument, next: RoomDocument): void {
    const openings = openingsAboveCeiling(current, next);
    if (openings.length === 0) return;
    throw new BadRequestException({
      code: 'OPENING_ABOVE_CEILING',
      message: 'A door or window would be taller than the ceiling. Lower it or raise the ceiling.',
      details: {
        ceilingCm: Math.round(next.ceilingHeight * 100),
        openings: openings.map((o) => ({
          id: o.id,
          type: o.type,
          wallIndex: o.wallIndex,
          headCm: Math.round((o.sillHeight + o.height) * 100),
        })),
      },
    });
  }

  /** The newest `updatedAt` of the room's live designs (ms), or 0 without any (61-H race guard). */
  private async designsStamp(roomId: string, client: Pick<PrismaService, 'design'> = this.prisma): Promise<number> {
    const result = await client.design.aggregate({ where: { roomId, deletedAt: null }, _max: { updatedAt: true } });
    return result._max.updatedAt?.getTime() ?? 0;
  }

  /**
   * 61-H (owner Q1/Q2): refuses a room edit that puts an item or a visible scanned object of any live design of this room
   * above the ceiling, or further above it (`newCeilingOffenders`: the validator's predicate on the editor's load
   * pipeline), and (CV2-04g S2b) one that leaves a recessed ceiling spot without its drop (`recessSpotIds`; nothing is clamped). One catalogue query for all designs (architect 2); the caller loads them once (`loadRoomDesigns`) and holds the race guard.
   */
  private async assertDesignsFit(
    roomId: string,
    current: RoomDocument,
    next: RoomDocument,
    loaded: LoadedRoomDesigns,
  ): Promise<void> {
    const designs = loaded.designs;
    if (designs.length === 0) return;
    const { dims, templates } = await loaded.catalog();
    const offenders = designs
      .map((d) => ({ id: d.id, name: d.name, ...newCeilingOffenders(current, next, d.scene, dims, undefined, templates) }))
      .filter((d) => d.items.length > 0 || d.captured.length > 0 || d.recessSpots.length > 0);
    if (offenders.length === 0) return;
    this.log.log({ event: 'room.ceiling_check.refused', roomId, designs: offenders.length });
    throw new BadRequestException({
      code: 'ROOM_ITEMS_ABOVE_CEILING',
      message: 'Designs of this room have products that would not fit under the new ceiling.',
      details: {
        count: offenders.length,
        designs: offenders
          .slice(0, MAX_LISTED_DESIGNS)
          .map((d) => ({ id: d.id, name: d.name, itemIds: d.items, capturedIds: d.captured, recessSpotIds: d.recessSpots })),
      },
    });
  }

  async retypeCapturedObject(
    userId: string,
    id: string,
    objectId: string,
    key: string,
  ): Promise<RoomView> {
    const existing = await this.prisma.room.findFirst({
      where: { id, userId, deletedAt: null },
      include: { _count: { select: { designs: { where: { deletedAt: null } } } } },
    });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
    const current = RoomDocumentSchema.parse(existing.document);
    const object = current.capturedObjects.find((candidate) => candidate.id === objectId);
    if (!object)
      throw new NotFoundException({
        code: 'CAPTURED_NOT_FOUND',
        message: 'Captured object not found.',
      });
    let next;
    try {
      next = retypeCapturedObject(object, key);
    } catch (error) {
      if (error instanceof RetypeCapturedObjectError)
        throw new BadRequestException({ code: error.code, message: error.message });
      throw error;
    }
    if (next === object) return this.view(existing, existing._count.designs);
    // Do not rebuild geometry: older rooms may fail today's geometry checks.
    const document = RoomDocumentSchema.parse({
      ...current,
      capturedObjects: current.capturedObjects.map((candidate) =>
        candidate.id === objectId ? next : candidate,
      ),
    });
    const room = await this.prisma.$transaction(async (tx) => {
      const result = await tx.room.updateMany({
        where: { id, userId, deletedAt: null, updatedAt: existing.updatedAt },
        data: { document: document as unknown as Prisma.InputJsonValue, ...(existing.source === RoomSource.CAPTURE ? { captureStatus: 'PENDING' as const } : {}) },
      });
      if (result.count === 0)
        throw new ConflictException({
          code: 'ROOM_CHANGED',
          message: 'The room changed. Reload and try again.',
        });
      return tx.room.findUniqueOrThrow({
        where: { id },
        include: { _count: { select: { designs: { where: { deletedAt: null } } } } },
      });
    });
    if (existing.source === RoomSource.CAPTURE) await this.enqueueCapture(id);
    this.log.log({
      event: 'captured_object.retyped',
      roomId: id,
      objectId,
      from: object.category,
      to: key,
    });
    return this.view(room, room._count.designs);
  }

  /**
   * CV3-01a: gives a room saved before wall ids its ids, without touching its geometry (an older room
   * may fail today's geometry checks). Idempotent: a room that has them is returned unchanged. Uses the
   * same `updatedAt` compare-and-set as `update`, so an open editor tab sees ROOM_CHANGED and reloads.
   */
  async ensureWallIds(userId: string, id: string): Promise<RoomView> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const existing = await this.prisma.room.findFirst({
        where: { id, userId, deletedAt: null },
        include: { _count: { select: { designs: { where: { deletedAt: null } } } } },
      });
      if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
      const current = RoomDocumentSchema.parse(existing.document);
      if (current.walls) return this.view(existing, existing._count.designs);
      const document = RoomDocumentSchema.parse({ ...current, walls: mintWallIds(current.floorPolygon.length) });
      const room = await this.prisma.$transaction(async (tx) => {
        const result = await tx.room.updateMany({
          where: { id, userId, deletedAt: null, updatedAt: existing.updatedAt },
          data: { document: document as unknown as Prisma.InputJsonValue },
        });
        if (result.count === 0) return null;
        return tx.room.findUniqueOrThrow({
          where: { id },
          include: { _count: { select: { designs: { where: { deletedAt: null } } } } },
        });
      });
      // A lost race is retried once: the other write has usually minted the ids already.
      if (room) return this.view(room, room._count.designs);
    }
    throw new ConflictException({ code: 'ROOM_CHANGED', message: 'The room changed. Reload and try again.' });
  }

  async confirmCaptureCheck(userId: string, id: string, key: string, checkedAt: string): Promise<RoomView> {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ source: string; capture_status: CaptureStatus | null; capture_report: CaptureReport | null }[]>`
        SELECT source, capture_status, capture_report FROM rooms
        WHERE id = ${id} AND user_id = ${userId} AND deleted_at IS NULL FOR UPDATE`;
      const row = rows[0];
      if (!row || row.source !== 'CAPTURE') throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
      const report = row.capture_report;
      if (row.capture_status === 'PENDING' || !report || report.checkedAt !== checkedAt)
        throw new ConflictException({ code: 'CAPTURE_REPORT_CHANGED', message: 'Reload the capture checks and try again.' });
      const item = report.items.find(item => item.key === key);
      if (!item) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Capture check not found.' });
      if (item.severity !== 'ASK' || item.confirmedAt) return;
      item.confirmedAt = new Date().toISOString();
      const status = captureStatus(report.items);
      // Row lock serializes confirmations. A worker's report CAS loses to this write and re-reads.
      // Raw SQL deliberately leaves updated_at alone (list order and retype guard).
      await tx.$executeRaw`UPDATE rooms SET capture_status = ${status}::"RoomCaptureStatus",
        capture_report = ${JSON.stringify(report)}::jsonb WHERE id = ${id}`;
    });
    const room = await this.getOwned(userId, id);
    delete room.captureReport; // Reports are only exposed by GET /rooms/:id.
    return room;
  }

  private async enqueueCapture(roomId: string): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.captureQueue.add('validate-room-capture', { type: 'validate-room-capture', roomId }, {
          ...ROOM_CAPTURE_JOB_OPTIONS, jobId: `room-capture-${roomId}-${randomUUID()}`,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Capture enqueue timed out')), 1_500);
        }),
      ]);
    } catch {
      // Saving succeeded. The worker sweep recovers this PENDING row.
      this.log.warn({ event: 'room_capture.enqueue_failed', roomId });
    } finally {
      clearTimeout(timer);
    }
  }

  async remove(userId: string, id: string): Promise<void> {
    const existing = await this.prisma.room.findFirst({ where: { id, userId, deletedAt: null } });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.design.updateMany({
        where: { roomId: id, deletedAt: null },
        data: { deletedAt: now },
      }),
      this.prisma.room.update({ where: { id }, data: { deletedAt: now } }),
    ]);
  }

  // ───────────────────────── internals ─────────────────────────

  private async create(
    userId: string,
    name: string,
    source: RoomSource,
    originClass: CapabilityClass,
    polygon: Vec2[],
    ceilingHeight: number,
    openingsInput: OpeningInputDto[],
    raisedAreasInput: unknown,
    ceilingAreasInput: unknown,
    ceilingFrameInput: unknown,
    structuresInput: unknown,
    capturedObjectsInput: CapturedObjectInputDto[] = [],
    tx: Prisma.TransactionClient = this.prisma,
    surfaceColors?: RoomDocument['surfaceColors'],
  ): Promise<RoomView> {
    await this.entitlements.assertUser(userId, 'room.create'); // FR-SUB-10/14
    const openings = this.buildOpenings(polygon, openingsInput);
    const document = this.buildDocument(
      source,
      originClass,
      polygon,
      ceilingHeight,
      openings,
      capturedObjectsInput.map((o) => ({ ...o, id: randomUUID(), userCorrected: o.userCorrected ?? false })),
      raisedAreasInput,
      ceilingAreasInput,
      ceilingFrameInput,
      structuresInput,
      surfaceColors,
    );
    const room = await this.persistDocument(tx, userId, name, document, source === RoomSource.CAPTURE);
    return this.view(room, 0);
  }

  /** Internal copy path: remap opening ids with the scene and omit captured object data. Wall ids are per room and kept. */
  async copyDocument(
    tx: Prisma.TransactionClient,
    userId: string,
    room: Room,
    openingIds: Map<string, string>,
  ): Promise<Room> {
    const document = RoomDocumentSchema.parse(room.document);
    return this.persistDocument(tx, userId, room.name, {
      ...document,
      capturedObjects: [],
      openings: document.openings.map((o) => ({ ...o, id: openingIds.get(o.id)! })),
    });
  }

  private persistDocument(
    db: Prisma.TransactionClient,
    userId: string,
    name: string,
    document: RoomDocument,
    pendingCapture = false,
  ) {
    // Opening ids are globally unique rows; copied documents need new ids (remapped in the scene).
    return db.room.create({
      data: {
        userId,
        name,
        source: document.source,
        ...(pendingCapture ? { captureStatus: 'PENDING' as const } : {}),
        originClass: document.originClass,
        floorPolygon: document.floorPolygon,
        ceilingHeight: document.ceilingHeight,
        document: document as unknown as Prisma.InputJsonValue,
        schemaVersion: SCHEMA_VERSION,
        openings: { create: document.openings.map((o) => ({ id: o.id, ...openingRow(o) })) },
      },
    });
  }

  /** Normalises winding, validates the polygon (FR-ROOM-02) and produces the frozen v1 document. */
  private buildDocument(
    source: RoomSource,
    originClass: CapabilityClass,
    polygonInput: readonly Vec2[],
    ceilingHeight: number,
    openings: RoomDocument['openings'],
    capturedObjects: RoomDocument['capturedObjects'],
    raisedAreasInput: unknown,
    ceilingAreasInput: unknown,
    ceilingFrameInput: unknown,
    structuresInput: unknown,
    surfaceColors?: RoomDocument['surfaceColors'],
    structureOpeningsInput: NonNullable<RoomDocument['structureOpenings']> = [],
    dropOrphanOpenings = false,
    // CV3-01a: gets the normalised polygon before re-anchoring (the stored frame); new rooms mint.
    wallIdsFor: (polygon: readonly Vec2[]) => RoomWall[] = (polygon) => mintWallIds(polygon.length),
  ): RoomDocument {
    const polygon = ensureCounterClockwise(
      polygonInput.map(([x, z]) => [round(x), round(z)] as Vec2),
    );
    const issues = validatePolygon(polygon);
    if (issues.length > 0) {
      throw new BadRequestException({
        code: 'POLYGON_INVALID',
        message: issues[0]!.message,
        details: issues,
      });
    }
    // CV3-04b security review (CWE-835 defence in depth): the room's extent is capped, so every coordinate after the
    // origin shift below is at most ROOM_EXTENT_MAX m. Interior walls and columns must lie inside the room and are
    // size-capped, so they inherit the bound.
    const extentX = Math.max(...polygon.map((p) => p[0])) - Math.min(...polygon.map((p) => p[0]));
    const extentZ = Math.max(...polygon.map((p) => p[1])) - Math.min(...polygon.map((p) => p[1]));
    if (!(extentX <= ROOM_EXTENT_MAX && extentZ <= ROOM_EXTENT_MAX))
      throw new BadRequestException({
        code: 'POLYGON_INVALID',
        message: `A room may be at most ${ROOM_EXTENT_MAX} m across.`,
        details: [{ code: 'POLYGON_TOO_LARGE', message: `A room may be at most ${ROOM_EXTENT_MAX} m across.`, extent: Math.max(extentX, extentZ) }],
      });
    // Re-anchoring and rounding never touch wall ids; any future simplification must go through reconcileWallIds.
    const roomWalls = wallIdsFor(polygon);
    // Re-anchor at the origin so every room starts at (0,0): keeps templates and configurator rooms comparable.
    const minX = Math.min(...polygon.map((p) => p[0]));
    const minZ = Math.min(...polygon.map((p) => p[1]));
    const shifted = polygon.map(([x, z]) => [round(x - minX), round(z - minZ)] as Vec2);
    const walls = wallsOf(shifted);
    for (const o of openings) {
      const wall = walls[o.wallIndex];
      if (!wall)
        throw new BadRequestException({
          code: 'OPENING_WALL',
          message: `Opening refers to wall ${o.wallIndex} which does not exist.`,
        });
      if (o.offset + o.width > wall.length + 1e-6) {
        throw new BadRequestException({
          code: 'OPENING_TOO_WIDE',
          message: `An opening on wall ${o.wallIndex + 1} does not fit on that wall (${wall.length.toFixed(2)} m).`,
        });
      }
    }
    // Two doors/windows on the same wall may not overlap each other (touching edge-to-edge is fine).
    for (let i = 0; i < openings.length; i++) {
      for (let j = i + 1; j < openings.length; j++) {
        const a = openings[i]!,
          b = openings[j]!;
        if (a.wallIndex === b.wallIndex && openingsOverlap(a, b)) {
          throw new BadRequestException({
            code: 'OPENING_OVERLAP',
            message: `Two openings on wall ${a.wallIndex + 1} overlap each other.`,
          });
        }
      }
    }
    const shiftedCaptured = capturedObjects.map((c) => ({
      ...c,
      position: { ...c.position, x: c.position.x - minX, z: c.position.z - minZ },
    }));
    const parsedAreas = RaisedAreaSchema.array().safeParse(raisedAreasInput);
    if (!parsedAreas.success) {
      const details = parsedAreas.error.issues.map((issue) => ({
        code: 'RAISED_AREA_SCHEMA',
        path: issue.path.join('.'),
        message: issue.message,
      }));
      throw new BadRequestException({
        code: 'RAISED_AREA_INVALID',
        message: details[0]!.message,
        details,
      });
    }
    const raisedAreas = parsedAreas.data.map((area) => ({
      ...area,
      x: round(area.x - minX),
      z: round(area.z - minZ),
    }));
    const parsedCeilingAreas = CeilingAreaSchema.array().safeParse(ceilingAreasInput);
    if (!parsedCeilingAreas.success) {
      const details = parsedCeilingAreas.error.issues.map((issue) => ({
        code: 'CEILING_AREA_SCHEMA',
        path: issue.path.join('.'),
        message: issue.message,
      }));
      throw new BadRequestException({
        code: 'CEILING_AREA_INVALID',
        message: details[0]!.message,
        details,
      });
    }
    const ceilingAreas = parsedCeilingAreas.data.map((area) => ({
      ...area,
      x: round(area.x - minX),
      z: round(area.z - minZ),
    }));
    // A client removes the frame by sending `null`; zod's `.optional()` only accepts `undefined`.
    const parsedCeilingFrame = CeilingFrameSchema.optional().safeParse(
      ceilingFrameInput === null ? undefined : ceilingFrameInput,
    );
    if (!parsedCeilingFrame.success) {
      const details = parsedCeilingFrame.error.issues.map((issue) => ({
        code: 'CEILING_FRAME_SCHEMA',
        path: issue.path.join('.'),
        message: issue.message,
      }));
      throw new BadRequestException({
        code: 'CEILING_AREA_INVALID',
        message: details[0]!.message,
        details,
      });
    }
    const parsedStructures = RoomStructureSchema.array().safeParse(structuresInput);
    if (!parsedStructures.success) {
      const details = parsedStructures.error.issues.map((issue) => ({
        code: 'STRUCTURE_SCHEMA',
        path: issue.path.join('.'),
        message: issue.message,
      }));
      throw new BadRequestException({
        code: 'STRUCTURE_INVALID',
        message: details[0]!.message,
        details,
      });
    }
    // Not rounded like the areas: a wall attached at an angle must stay exactly on its room wall.
    const structures = parsedStructures.data.map((s) => ({ ...s, x: s.x - minX, z: s.z - minZ }));
    // Task 50-E: the doors/windows of an interior wall that was removed go with it. Their offsets
    // are along the wall itself, so moving the room needs no shift.
    const structureIds = new Set(structures.map((s) => s.id));
    const structureOpenings = dropOrphanOpenings
      ? structureOpeningsInput.filter((o) => structureIds.has(o.structureId))
      : structureOpeningsInput;
    const parsed = RoomDocumentSchema.safeParse({
      schemaVersion: SCHEMA_VERSION,
      source,
      originClass,
      floorPolygon: shifted,
      ceilingHeight,
      openings,
      capturedObjects: shiftedCaptured,
      raisedAreas,
      ceilingAreas,
      ceilingFrame: parsedCeilingFrame.data,
      // Omitted when empty, so a room without any stays byte-for-byte what it was before task 40.
      ...(structures.length > 0 ? { structures } : {}),
      ...(surfaceColors === undefined ? {} : { surfaceColors }),
      ...(structureOpenings.length > 0 ? { structureOpenings } : {}),
      walls: roomWalls,
    });
    if (!parsed.success) throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Invalid room document.', details: parsed.error.issues });
    const document = parsed.data;
    const raisedIssues = validateRaisedAreas(document);
    if (raisedIssues.length > 0) {
      throw new BadRequestException({
        code: 'RAISED_AREA_INVALID',
        message: raisedIssues[0]!.message,
        details: raisedIssues,
      });
    }
    const ceilingIssues = validateCeilingAreas(document);
    if (ceilingIssues.length > 0) {
      throw new BadRequestException({
        code: 'CEILING_AREA_INVALID',
        message: ceilingIssues[0]!.message,
        details: ceilingIssues,
      });
    }
    const structureIssues = validateStructures(document);
    if (structureIssues.length > 0) {
      throw new BadRequestException({
        code: 'STRUCTURE_INVALID',
        message: structureIssues[0]!.message,
        details: structureIssues,
      });
    }
    const structureOpeningIssues = validateStructureOpenings(document);
    if (structureOpeningIssues.length > 0) {
      throw new BadRequestException({
        code: 'STRUCTURE_OPENING_INVALID',
        message: structureOpeningIssues[0]!.message,
        details: structureOpeningIssues,
      });
    }
    return document;
  }

  private buildOpenings(
    _polygon: readonly Vec2[],
    input: OpeningInputDto[],
    existingIds: ReadonlySet<string> = new Set(),
  ): RoomDocument['openings'] {
    // Preserving a client-supplied id (an unchanged opening re-sent as part of a full replace) keeps
    // its scene-level style/colour override (SceneDocument.openings, keyed by this id) attached — but
    // only when it actually names an opening already on THIS room; a new room (empty `existingIds`),
    // a foreign id, or a duplicate within this same request would otherwise let a client submit a
    // scene-level override for the wrong room, or a duplicate primary key that fails at the database
    // layer instead of validating cleanly.
    const usedIds = new Set<string>();
    return input.map((o) => {
      const id = o.id && existingIds.has(o.id) && !usedIds.has(o.id) ? o.id : randomUUID();
      usedIds.add(id);
      return {
        id,
        wallIndex: o.wallIndex,
        type: o.type,
        width: o.width,
        height: o.height,
        sillHeight: o.sillHeight ?? 0,
        offset: o.offset,
        swing: o.swing ?? 'NONE',
      };
    });
  }

  /** As `buildOpenings`, for interior-wall openings; `takenIds` are the outer-wall openings' ids. */
  private buildStructureOpenings(
    input: StructureOpeningInputDto[],
    existingIds: ReadonlySet<string>,
    takenIds: ReadonlySet<string>,
  ): NonNullable<RoomDocument['structureOpenings']> {
    const usedIds = new Set(takenIds);
    return input.map((o) => {
      const id = o.id && existingIds.has(o.id) && !usedIds.has(o.id) ? o.id : randomUUID();
      usedIds.add(id);
      return {
        id,
        structureId: o.structureId,
        type: o.type,
        width: o.width,
        height: o.height,
        sillHeight: o.sillHeight ?? 0,
        offset: o.offset,
        swing: o.swing ?? 'NONE',
      };
    });
  }

  private view(room: Room, designCount: number, includeReport = false): RoomView {
    const document = RoomDocumentSchema.parse(room.document);
    const poly = document.floorPolygon;
    const area =
      Math.abs(
        poly.reduce((s, [x1, z1], i) => {
          const [x2, z2] = poly[(i + 1) % poly.length]!;
          return s + x1 * z2 - x2 * z1;
        }, 0),
      ) / 2;
    return {
      id: room.id,
      name: room.name,
      source: room.source,
      originClass: room.originClass,
      isTemplate: room.isTemplate,
      templateKey: room.templateKey,
      area: Math.round(area * 100) / 100,
      ceilingHeight: room.ceilingHeight,
      document,
      captureStatus: room.captureStatus ?? null,
      ...(includeReport ? { captureReport: room.captureReport ? captureReportView(room.captureReport as unknown as CaptureReport) : null } : {}),
      designCount,
      createdAt: room.createdAt.toISOString(),
      updatedAt: room.updatedAt.toISOString(),
    };
  }
}

function openingRow(o: RoomDocument['openings'][number]) {
  return {
    wallIndex: o.wallIndex,
    type: o.type,
    width: o.width,
    height: o.height,
    sillHeight: o.sillHeight,
    offset: o.offset,
    swing: o.swing,
  };
}

const round = (n: number): number => Math.round(n * 1000) / 1000;

/** Openings, wall colours, attached interior walls or wall ids: data that names a wall by its index or id. */
function hasWallKeyedData(room: RoomDocument): boolean {
  return room.walls !== undefined
    || room.openings.length > 0
    || (room.surfaceColors?.walls?.length ?? 0) > 0
    || (room.structures ?? []).some((s) => s.kind === 'WALL' && wallAttachmentOf(s, room.floorPolygon) !== null);
}

/**
 * The opening-id rule for client-sent records (`structures`): an id is kept only when it names a record
 * of this room and is not repeated, else minted. `minted` maps a new client id (first use) to its
 * minted id. Malformed values pass through for the schema errors.
 */
function keepRoomIds(value: unknown, existing: ReadonlySet<string>, minted: Map<string, string>): unknown {
  if (!Array.isArray(value)) return value;
  const used = new Set<string>();
  return value.map((item: unknown) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
    const sent = (item as { id?: unknown }).id;
    // A missing or non-string id is malformed: the schema answers STRUCTURE_SCHEMA, as on create.
    if (typeof sent !== 'string') return item;
    if (existing.has(sent) && !used.has(sent)) {
      used.add(sent);
      return item;
    }
    const id = randomUUID();
    if (!existing.has(sent) && !minted.has(sent)) minted.set(sent, id);
    return { ...item, id };
  });
}

/**
 * Create keeps the client's structure ids (capture replaces them), and CV3 stores `{structureId, side}`
 * references, so a client id gets the wall-id charset and length. Stored rooms are not re-checked; a
 * non-string id is left to the schema (STRUCTURE_SCHEMA).
 */
function assertCreateStructureIds(value: unknown): void {
  if (!Array.isArray(value)) return;
  const details = value.flatMap((item: unknown, index) => {
    const id = item !== null && typeof item === 'object' ? (item as { id?: unknown }).id : undefined;
    return typeof id === 'string' && !WALL_ID_PATTERN.test(id)
      ? [{ code: 'STRUCTURE_SCHEMA', path: `${index}.id`, message: 'A structure id is 1–64 characters of A–Z, a–z, 0–9, _ or -.' }]
      : [];
  });
  if (details.length > 0)
    throw new BadRequestException({ code: 'STRUCTURE_INVALID', message: details[0]!.message, details });
}

/** Capture ids are local indices. Preserve malformed values for the existing schema errors. */
function captureIds(value: unknown): unknown {
  if (value === undefined) return [];
  return Array.isArray(value) ? value.map((item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? { ...item, id: randomUUID() } : item) : value;
}
