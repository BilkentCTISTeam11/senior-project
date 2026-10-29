import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  type RoomDocument,
  RoomDocumentSchema,
  CeilingAreaSchema,
  CeilingFrameSchema,
  RaisedAreaSchema,
  RoomStructureSchema,
  SCHEMA_VERSION,
  rectangularRoomPolygon,
  type Vec2,
} from '@keyif/scene-schema';
import {
  ensureCounterClockwise,
  openingsOverlap,
  reanchorStructures,
  validateCeilingAreas,
  validatePolygon,
  validateRaisedAreas,
  validateStructures,
  validateStructureOpenings,
  wallsOf,
} from '@keyif/scene-engine';
import { randomUUID } from 'node:crypto';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { ConsentType, CapabilityClass, type Prisma, type Room, RoomSource } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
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
  designCount: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * FR-ROOM-01/02/04/05/06/07/08: rooms are stored as one client-independent document
 * (NFR-MNT-01) plus a few indexed columns; openings are also rows for reporting.
 */
@Injectable()
export class RoomsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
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
    return this.view(room, room._count.designs);
  }

  async createRect(userId: string, dto: CreateRectRoomDto): Promise<RoomView> {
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
    return this.prisma.$transaction(async (tx) => {
      const active = await tx.userConsent.findFirst({ where: { userId, type: ConsentType.CAPTURE, withdrawnAt: null } });
      if (!active && dto.consent !== true) {
        throw new BadRequestException({ code: 'CAPTURE_CONSENT_REQUIRED', message: 'Room capture consent is required.' });
      }
      // create checks quota before geometry. A failure rolls back both room and consent.
      const room = await this.create(userId, dto.name, RoomSource.CAPTURE, CapabilityClass.A,
        dto.floorPolygon, dto.ceilingHeight, dto.openings, [], [], undefined, [], dto.capturedObjects, tx);
      if (!active) await tx.userConsent.create({ data: { userId, type: ConsentType.CAPTURE } });
      return room;
    });
  }

  async update(userId: string, id: string, dto: UpdateRoomDto): Promise<RoomView> {
    const existing = await this.prisma.room.findFirst({ where: { id, userId, deletedAt: null } });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
    const current = RoomDocumentSchema.parse(existing.document);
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
    const structuresInput =
      dto.structures !== undefined
        ? dto.structures
        : dto.floorPolygon
          ? reanchorStructures(current.structures ?? [], current.floorPolygon, dto.floorPolygon)
          : (current.structures ?? []);
    // Ids are unique across both opening lists: scene finishes and fitted products are keyed by them.
    const structureOpenings = dto.structureOpenings
      ? this.buildStructureOpenings(
          dto.structureOpenings,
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
      structureOpenings,
      // Carried-over openings follow their wall out; ones the client just sent must be valid.
      dto.structureOpenings === undefined,
    );
    const room = await this.prisma.$transaction(async (tx) => {
      if (dto.openings) {
        await tx.roomOpening.deleteMany({ where: { roomId: id } });
        await tx.roomOpening.createMany({
          data: document.openings.map((o) => ({ id: o.id, roomId: id, ...openingRow(o) })),
        });
      }
      return tx.room.update({
        where: { id },
        data: {
          name: dto.name ?? existing.name,
          floorPolygon: document.floorPolygon,
          ceilingHeight,
          document: document as unknown as Prisma.InputJsonValue,
        },
        include: { _count: { select: { designs: { where: { deletedAt: null } } } } },
      });
    });
    return this.view(room, room._count.designs);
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
    );
    const room = await this.persistDocument(tx, userId, name, document);
    return this.view(room, 0);
  }

  /** Internal copy path: remap opening ids with the scene and omit captured object data. */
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
  ) {
    // Opening ids are globally unique rows; copied documents need new ids (remapped in the scene).
    return db.room.create({
      data: {
        userId,
        name,
        source: document.source,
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
    structureOpeningsInput: NonNullable<RoomDocument['structureOpenings']> = [],
    dropOrphanOpenings = false,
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
    const document = RoomDocumentSchema.parse({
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
      ...(structureOpenings.length > 0 ? { structureOpenings } : {}),
    });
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

  private view(room: Room, designCount: number): RoomView {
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
