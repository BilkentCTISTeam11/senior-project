import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  type RoomDocument,
  RoomDocumentSchema,
  RaisedAreaSchema,
  SCHEMA_VERSION,
  rectangularRoomPolygon,
  type Vec2,
} from '@keyif/scene-schema';
import {
  ensureCounterClockwise,
  validatePolygon,
  validateRaisedAreas,
  wallsOf,
} from '@keyif/scene-engine';
import { randomUUID } from 'node:crypto';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { ConsentType, CapabilityClass, type Prisma, type Room, RoomSource } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CAPTURE_COLOR_CONSENT_VERSION, CAPTURE_CONSENT_LATEST_VERSION, CAPTURE_CONSENT_REQUIRED_VERSION, isCurrentConsent, LEGACY_CAPTURE_CONSENT_VERSION } from '../users/consent';
import {
  type CaptureRoomDto,
  type CapturedObjectInputDto,
  type CreateFromTemplateDto,
  type CreatePolygonRoomDto,
  type CreateRectRoomDto,
  type OpeningInputDto,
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
    @Inject(CAPTURE_CONSENT_REQUIRED_VERSION) private readonly requiredConsentVersion: number,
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
      [],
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
      [],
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
      [],
    );
  }

  async createCapture(userId: string, dto: CaptureRoomDto): Promise<RoomView> {
    await this.entitlements.assertUser(userId, 'capture');
    return this.prisma.$transaction(async (tx) => {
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
        dto.floorPolygon, dto.ceilingHeight, dto.openings, [], dto.capturedObjects, tx, dto.surfaceColors);
      if (!current || (dto.consent === true && consentVersion > highest)) await tx.userConsent.create({ data: { userId, type: ConsentType.CAPTURE, textVersion: consentVersion } });
      return room;
    });
  }

  async update(userId: string, id: string, dto: UpdateRoomDto): Promise<RoomView> {
    const existing = await this.prisma.room.findFirst({ where: { id, userId, deletedAt: null } });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
    const current = RoomDocumentSchema.parse(existing.document);
    const polygon = dto.floorPolygon ?? current.floorPolygon;
    const ceilingHeight = dto.ceilingHeight ?? current.ceilingHeight;
    const openings = dto.openings ? this.buildOpenings(polygon, dto.openings) : current.openings;
    // Existing areas are already origin-relative; move them into a new polygon input's frame
    // before buildDocument applies that input's origin shift.
    const raisedAreasInput =
      dto.raisedAreas !== undefined
        ? dto.raisedAreas
        : dto.floorPolygon
          ? current.raisedAreas.map((area) => ({
              ...area,
              x: area.x + Math.min(...polygon.map(([x]) => x)),
              z: area.z + Math.min(...polygon.map(([, z]) => z)),
            }))
          : current.raisedAreas;
    const document = this.buildDocument(
      existing.source,
      existing.originClass,
      polygon,
      ceilingHeight,
      openings,
      current.capturedObjects,
      raisedAreasInput,
      dto.floorPolygon
        ? current.surfaceColors?.floor || current.surfaceColors?.ceiling
          ? { floor: current.surfaceColors.floor, ceiling: current.surfaceColors.ceiling }
          : undefined
        : current.surfaceColors,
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
    capturedObjectsInput: CapturedObjectInputDto[],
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
      surfaceColors,
    );
    const room = await tx.room.create({
      data: {
        userId,
        name,
        source,
        originClass,
        floorPolygon: document.floorPolygon,
        ceilingHeight,
        document: document as unknown as Prisma.InputJsonValue,
        schemaVersion: SCHEMA_VERSION,
        openings: { create: document.openings.map((o) => ({ id: o.id, ...openingRow(o) })) },
      },
    });
    return this.view(room, 0);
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
    surfaceColors?: RoomDocument['surfaceColors'],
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
    const parsed = RoomDocumentSchema.safeParse({
      schemaVersion: SCHEMA_VERSION,
      source,
      originClass,
      floorPolygon: shifted,
      ceilingHeight,
      openings,
      capturedObjects: shiftedCaptured,
      raisedAreas,
      ...(surfaceColors === undefined ? {} : { surfaceColors }),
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
    return document;
  }

  private buildOpenings(
    _polygon: readonly Vec2[],
    input: OpeningInputDto[],
  ): RoomDocument['openings'] {
    return input.map((o) => ({
      id: randomUUID(),
      wallIndex: o.wallIndex,
      type: o.type,
      width: o.width,
      height: o.height,
      sillHeight: o.sillHeight ?? 0,
      offset: o.offset,
      swing: o.swing ?? 'NONE',
    }));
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
