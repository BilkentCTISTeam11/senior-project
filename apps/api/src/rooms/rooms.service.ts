import { redact } from '../capture/generated-models-purge';
import { InjectQueue } from '@nestjs/bullmq';
import { ROOM_CAPTURE_QUEUE, ROOM_CAPTURE_JOB_OPTIONS, type ValidateRoomCaptureJob } from '@keyif/jobs';
import { Queue } from 'bullmq';
import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, Optional, UnprocessableEntityException } from '@nestjs/common';
import {
  retypeCapturedObject,
  RetypeCapturedObjectError,
  kindAllowed,
  type RoomDocument,
  RoomDocumentSchema,
  SceneDocumentSchema,
  type SceneDocument,
  type RoomWall,
  CeilingAreaSchema,
  type CeilingArea,
  type CeilingFrame,
  CeilingFrameSchema,
  DESIGN_ID_PREFIX,
  RaisedAreaSchema,
  RoomStructureSchema,
  RoomZoneSchema,
  type RoomZone,
  SCHEMA_VERSION,
  WALL_ID_PATTERN,
  rectangularRoomPolygon,
  type Vec2,
} from '@keyif/scene-schema';
import {
  areasWithoutDisplayKeys,
  captureStatus,
  captureReportView,
  countedPlacements,
  deriveBandRegion,
  effectiveRoom,
  clipZonesToFloor,
  deriveSplitRegion,
  normalizeHoleWinding,
  footprintInsidePolygon,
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
  apertureRectanglesOverlap,
  reanchorStructures,
  reconcileWallIds,
  resolveZones,
  roomCaptureFingerprint,
  shiftZones,
  signedArea,
  validateCeilingAreas,
  validatePolygon,
  validateRaisedAreas,
  validateStructures,
  validateStructureOpenings,
  wallAttachmentOf,
  wallsOf,
  frameShiftZoneKinds,
} from '@keyif/scene-engine';
import { randomUUID } from 'node:crypto';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { HomesService } from '../homes/homes.service';
import { ConsentType, CapabilityClass, Prisma, type Room, RoomSource } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectCropsService } from '../capture/object-crops.service';
import { RoomMatchEnqueuer } from '../capture/room-match/room-match-enqueuer';
import { StorageService } from '../storage/storage.service';
import { DesignsService } from './designs.service';
import { DesignBakesService } from './design-bakes.service';
import { recountRoomPlacements } from './placement-count';
import { resolveDetectionSummary } from './detection-summary';
import { ConsentStateService } from '../users/consent-state.service';
import { AppConfigService } from '../config/app-config.service';
import { applyWallThickness, planWallThickness } from './wall-thickness';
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

import {
  areaCapIssue,
  captureAreaIssue,
  guardCeilingHoles,
  keepAreaOrigin,
  keepFrameOrigin,
  deriveFrameFromProfile,
  guardFrameProfile,
  keepStoredCeilingThickness,
  keepStoredFrameThickness,
  stripNullThickness,
  resolveAreaList,
  stripAreaOrigin,
  stripFrameOrigin,
  stripNullDisplay,
  stripNullSplit,
} from './room-area-guards';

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
    // LV-8a: `groupId` / `preset` are display-only; relabelling a group must not load every design of the room.
    JSON.stringify([
      r.ceilingHeight,
      areasWithoutDisplayKeys(r.ceilingAreas) ?? [],
      r.ceilingFrame ?? null,
      areasWithoutDisplayKeys(r.raisedAreas) ?? [],
      r.floorPolygon,
    ]);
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
  /** P3-0: the room's home and space; null for templates and legacy rooms without an owner. */
  homeId: string | null;
  spaceId: string | null;
  /** CV2-16d0b: PATCH only; the designs this edit rewrote (rails and curtains followed a moved window), with their new versions. */
  designVersions?: { id: string; version: number }[];
  /** P3-4: PATCH only, present only when above 0: how many stored zones a floor polygon edit dropped because they no longer fit. */
  zonesDropped?: number;
  createdAt: string;
  updatedAt: string;
}

/** Room row with the live design count and its home space (P3-0 §5.4). */
const ROOM_INCLUDE = {
  _count: { select: { designs: { where: { deletedAt: null } } } },
  space: { select: { id: true, homeId: true } },
} as const;
type RoomRow = Room & { _count: { designs: number }; space: { id: string; homeId: string } | null };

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
    private readonly homes: HomesService,
    @InjectQueue(ROOM_CAPTURE_QUEUE) private readonly captureQueue: Queue<ValidateRoomCaptureJob>,
    @Inject(CAPTURE_CONSENT_REQUIRED_VERSION) private readonly requiredConsentVersion: number,
    private readonly designs: DesignsService,
    private readonly objectCrops: ObjectCropsService,
    private readonly consentState: ConsentStateService,
    // M9-1c: builds generatedModel.url on the way out. Optional so positional test/dev constructions keep working.
    @Optional() private readonly storage?: StorageService,
    /** M9-4: queues the scan-to-editor matcher after a capture room was written. Absent in older positional test constructions. */
    @Optional() private readonly matcher?: RoomMatchEnqueuer,
    /** LV-8k: the `WALL_THICKNESS_ENABLED` flag; absent in positional test constructions, which reads as off. */
    @Optional() private readonly config?: AppConfigService,
    /** S7-03: purges design bake blobs when a room is deleted. Optional for positional test constructions. */
    @Optional() private readonly bakes?: DesignBakesService,
  ) {}

  async listMine(userId: string): Promise<RoomView[]> {
    const rooms = await this.prisma.room.findMany({
      // P3-2m review L2: an ARKit outline (garden, terrace) is not a room to open in the room editor; it stays in the home detail.
      where: { userId, deletedAt: null, source: { not: RoomSource.ARKIT } },
      orderBy: { updatedAt: 'desc' },
      include: ROOM_INCLUDE,
    });
    // Sequential: each sweep is a short interactive transaction; a list must not open one per room at once.
    const swept: RoomRow[] = [];
    for (const r of rooms) swept.push(await this.withSpace(r));
    return swept.map((r) => this.view(r, r._count.designs, false, true));
  }

  async listTemplates(): Promise<RoomView[]> {
    const rooms = await this.prisma.room.findMany({
      where: { isTemplate: true, deletedAt: null },
      orderBy: { name: 'asc' },
    });
    return rooms.map((r) => this.view(r, 0));
  }

  async getOwned(userId: string, id: string): Promise<RoomView> {
    const row = await this.prisma.room.findFirst({
      where: { id, userId, deletedAt: null },
      include: ROOM_INCLUDE,
    });
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
    const room = await this.withSpace(row);
    return this.view(room, room._count.designs, true);
  }

  /** §4.5 sweep: a room created without a home (old API, raw fixtures) gets one when it is read. */
  private async withSpace(room: RoomRow): Promise<RoomRow> {
    if (room.space || room.isTemplate || room.userId === null) return room;
    const created = await this.homes.ensureHomeNow(room.userId, room.id);
    return created ? { ...room, space: { id: created.spaceId, homeId: created.homeId } } : room;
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
      // LV-3s §4.0/§4.2: a client never sets `origin` on a create route.
      dto.raisedAreas === undefined ? [] : stripAreaOrigin(dto.raisedAreas),
      dto.ceilingAreas === undefined ? [] : stripAreaOrigin(dto.ceilingAreas),
      stripFrameOrigin(dto.ceilingFrame),
      dto.structures === undefined ? [] : dto.structures,
      [],
      { zonesInput: dto.zones },
    ).then((r) => r.room);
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
      // LV-3s §4.0/§4.2: a client never sets `origin` on a create route.
      dto.raisedAreas === undefined ? [] : stripAreaOrigin(dto.raisedAreas),
      dto.ceilingAreas === undefined ? [] : stripAreaOrigin(dto.ceilingAreas),
      stripFrameOrigin(dto.ceilingFrame),
      dto.structures === undefined ? [] : dto.structures,
      [],
      { zonesInput: dto.zones },
    ).then((r) => r.room);
  }

  async createFromTemplate(userId: string, dto: CreateFromTemplateDto): Promise<RoomView> {
    const template = await this.prisma.room.findFirst({
      where: { templateKey: dto.templateKey, isTemplate: true },
    });
    if (!template)
      throw new NotFoundException({ code: 'TEMPLATE_UNKNOWN', message: 'Template not found.' });
    // raw-room: a room template's facts, no design involved
    const doc = RoomDocumentSchema.parse(template.document);
    return this.create(
      userId,
      dto.name ?? template.name,
      RoomSource.TEMPLATE,
      dto.originClass ?? CapabilityClass.C,
      doc.floorPolygon,
      doc.ceilingHeight,
      // A template opening whose kind does not fit its type (a bad template row) loses the kind instead of a 400.
      doc.openings.map(({ id: _id, kind, ...o }) => (kind && kindAllowed(kind, o.type) ? { ...o, kind } : o)),
      stripAreaOrigin(doc.raisedAreas),
      stripAreaOrigin(doc.ceilingAreas),
      stripFrameOrigin(doc.ceilingFrame),
      doc.structures ?? [],
      [],
      { zonesInput: doc.zones },
    ).then((r) => r.room);
  }

  async createCapture(userId: string, dto: CaptureRoomDto): Promise<RoomView> {
    await this.entitlements.assertUser(userId, 'capture');
    // M9-4 P3 (review S1): the account gate reads the users table through the pool, so it is decided before the interactive transaction opens.
    const summaryGate = await this.decideSummaryGate(userId, dto);
    const result = await this.prisma.$transaction(async (tx) => (await this.createCaptureInTx(tx, userId, dto, { summaryGate })).room);
    await this.enqueueCapture(result.id);
    await this.enqueueMatch(result.id, { photoFallback: true });
    return result;
  }

  /**
   * The capture write shared by `POST /rooms/capture` and `POST /homes/capture/rooms` (P3-2 §5.2 step 1, 5): consent
   * checks, then quota and geometry (`create`), then the consent row, all in the caller's transaction. The caller has
   * checked the capture entitlement and enqueues the capture check after commit. `withHome: false` leaves the space
   * to the caller, which gets the origin shift of the re-anchored polygon to compensate its placement. `summaryGate` is the caller's
   * `decideSummaryGate` answer, taken before its transaction opened (never undecided for a body with a summary: that drops it).
   */
  async createCaptureInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    dto: CaptureRoomDto,
    options: { withHome?: boolean; summaryGate?: string | null } = {},
  ): Promise<{ room: RoomView; originShift: Vec2 }> {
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
    // M9-3b tripwire (§3.2, SHOULD 5; M9-2 §4.2: a detection never fails a scan). A detector box needs the DETECTOR consent. Without
    // it (and only while DETECTOR_CONSENT_ENFORCED) the DETECTOR boxes are dropped from the payload and counted, and the room is
    // saved without them; with enforcement off the gap is only counted and logged. Not a server guarantee: a modified client can
    // send the same boxes as MANUAL. It catches bugs of our own client, nothing more.
    let capturedObjects = dto.capturedObjects;
    const detected = capturedObjects.filter((o) => o.source === 'DETECTOR').length;
    if (detected > 0 && !(await this.consentState.allows(userId, 'DETECTOR', tx))) {
      capturedObjects = capturedObjects.filter((o) => o.source !== 'DETECTOR');
      this.consentState.count('detector_boxes_stripped', 'DETECTOR', detected);
    }
    const highest = Math.max(0, ...active.map((row) => row.textVersion ?? LEGACY_CAPTURE_CONSENT_VERSION));
    const effective = Math.max(highest, dto.consent === true ? consentVersion : 0);
    if ((dto.surfaceColors !== undefined || capturedObjects.some((o) => o.colorHex !== undefined))
      && effective < CAPTURE_COLOR_CONSENT_VERSION) {
      throw new BadRequestException({ code: 'CAPTURE_CONSENT_OUTDATED', message: 'Colour capture requires the updated consent text.', details: { requiredVersion: CAPTURE_COLOR_CONSENT_VERSION } });
    }
    // create checks quota before geometry. A failure rolls back both room and consent.
    // P3-2g-f §12 A1: capture-local structure ids must be unique too (which wall would an opening name?).
    assertUniqueStructureIds(dto.structures);
    const captureAreas = captureAreaIssue(dto.raisedAreas, dto.ceilingAreas, dto.ceilingFrame);
    if (captureAreas) throw new BadRequestException({ code: 'CAPTURE_AREAS_UNSUPPORTED', message: captureAreas });
    const captured = captureStructureIds(dto.structures, dto.structureOpenings ?? []);
    // LV-3s §5: the capture routes take `ceilingFrame` (validated with the other ceiling data in `buildDocument`). Its `origin`, like
    // the areas', is accepted here only: descriptive, never trusted.
    const created = await this.create(userId, dto.name, RoomSource.CAPTURE, CapabilityClass.A,
      dto.floorPolygon, dto.ceilingHeight, dto.openings, captureIds(dto.raisedAreas), captureIds(dto.ceilingAreas), dto.ceilingFrame, captured.structures, capturedObjects,
      { tx, surfaceColors: dto.surfaceColors, withHome: options.withHome, structureOpeningsInput: captured.structureOpenings, zonesInput: dto.zones });
    if (!current || (dto.consent === true && consentVersion > highest)) await tx.userConsent.create({ data: { userId, type: ConsentType.CAPTURE, textVersion: consentVersion } });
    // M9-4 P3: the lane summary rides on the room row (never in `document`); best effort, it never fails the scan.
    if (dto.detectionSummary !== undefined && dto.detectionSummary !== null) await this.storeDetectionSummary(tx, userId, dto, created.room, options.summaryGate);
    return created;
  }

  /**
   * P3-2m: an ARKit corner-tap outline (garden, terrace) as a room in the caller's transaction: `source` ARKIT, no openings, areas, structures or
   * capture data, so no consent and no capture check. It is a room of the room quota (S6 §4.5) and leaves its space to the caller
   * (`withHome: false`), which gets the origin shift of the re-anchored polygon. `ceilingHeight` is a nominal value (a yard has no ceiling).
   */
  async createOutlineInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    input: { name: string; floorPolygon: Vec2[]; ceilingHeight: number },
  ): Promise<{ room: RoomView; originShift: Vec2 }> {
    return this.create(userId, input.name, RoomSource.ARKIT, CapabilityClass.C, input.floorPolygon, input.ceilingHeight, [], [], [], undefined, [], [], {
      tx,
      withHome: false,
    });
  }

  /**
   * M9-4 P3 (review S1): may this body's `detectionSummary` be stored? Decided BEFORE the capture transaction opens, because the account gate
   * (`DetectorAccountGate.isFlagged`) reads through the pool and a second connection taken inside the transaction can starve it under load
   * (the capture would then fail, which the contract forbids). `undefined`: no summary sent; `null`: allowed; else the short code the write counts.
   */
  async decideSummaryGate(userId: string, dto: CaptureRoomDto): Promise<string | null | undefined> {
    if (dto.detectionSummary === undefined || dto.detectionSummary === null) return undefined;
    return this.matcher ? this.matcher.summaryGate(userId) : 'no_matcher';
  }

  /**
   * Stores the capture's `detectionSummary` in `rooms.detection_summary` (spec M9-4-P3 section 2). Gates, all required: the matcher is on, the
   * account holds ROOM_DETECTOR, an ACTIVE DETECTOR consent (`isCurrent`: `allows` is also true while enforcement is off), a CAPTURE room. Anything
   * else, a malformed or oversized summary or a payload whose object count does not match, drops it and counts `detection_summary_dropped`; the
   * capture saves. Raw SQL on purpose: the Prisma update would bump `updated_at`, and the response (already built) carries the old value.
   */
  private async storeDetectionSummary(tx: Prisma.TransactionClient, userId: string, dto: CaptureRoomDto, room: RoomView, gated: string | null | undefined): Promise<void> {
    const drop = (reason: string) => this.consentState.count('detection_summary_dropped', reason);
    if (gated === undefined) return drop('gate_undecided'); // a caller that skipped decideSummaryGate: fail closed
    if (gated) return drop(gated);
    if (room.source !== RoomSource.CAPTURE) return drop('not_capture');
    if (!(await this.consentState.isCurrent(userId, 'DETECTOR', tx))) return drop('no_consent');
    // Review S1 / N9: the gates above were read before this transaction (or without a lock). Re-check inside it WITH a row lock, so that a ROOM_DETECTOR
    // removal (the admin route holds `FOR UPDATE` on the users row until it has nulled the summaries) or a DETECTOR withdrawal (its transaction updates the
    // active consent row and nulls the summaries) either commits before this read, and the summary is not written, or waits for this transaction, and
    // its purge then runs after our write. `features` is a `"UserFeature"[]` column (the literal is coerced to the enum).
    const resolved = resolveDetectionSummary(dto.detectionSummary, room.document.capturedObjects, dto.capturedObjects.length);
    if ('reason' in resolved) return drop(resolved.reason);
    // Review S2 (and the advisor's scope note): every raw statement below can raise (a CHECK violation, a column missing in a deploy slip, an enum or
    // operator mismatch in the locking reads), and a failed statement aborts a Postgres transaction that a JS try/catch cannot repair. So the locking reads
    // AND the UPDATE all run inside one SAVEPOINT that is rolled back to on any error; the scan is saved without the summary and the error (whose DETAIL
    // carries the row) is not rethrown, so it never reaches the 5xx logger. (Writing after the commit instead would reopen the S1 race.)
    await tx.$executeRaw`SAVEPOINT lane_summary_sp`;
    try {
      const flagged = await tx.$queryRaw<unknown[]>`SELECT 1 FROM users WHERE id = ${userId} AND 'ROOM_DETECTOR' = ANY(features) FOR SHARE`;
      if (flagged.length === 0) { await tx.$executeRaw`RELEASE SAVEPOINT lane_summary_sp`; return drop('not_flagged'); }
      const consented = await tx.$queryRaw<unknown[]>`SELECT 1 FROM user_consents WHERE user_id = ${userId} AND type = 'DETECTOR' AND withdrawn_at IS NULL FOR SHARE`;
      if (consented.length === 0) { await tx.$executeRaw`RELEASE SAVEPOINT lane_summary_sp`; return drop('no_consent'); }
      await tx.$executeRaw`UPDATE rooms SET detection_summary = ${resolved.json}::jsonb WHERE id = ${room.id}`;
      await tx.$executeRaw`RELEASE SAVEPOINT lane_summary_sp`;
    } catch {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT lane_summary_sp`;
      return drop('write_failed');
    }
    // Visible geometry regressions: items whose carrier failed the check (stored without it) and items dropped for a 0 mm size.
    if (resolved.unlinked > 0) this.consentState.count('detection_summary_unlinked', 'carrier', resolved.unlinked);
    if (resolved.droppedItems > 0) this.consentState.count('detection_summary_items_dropped', 'size', resolved.droppedItems);
  }

  async update(
    userId: string,
    id: string,
    dtoSent: UpdateRoomDto,
    /** CV2-16d0c: extra writes that must land with the room or not at all; runs in the transaction after the fan-out (a throw rolls everything back). */
    inTransaction?: (
      tx: Prisma.TransactionClient,
      reconciled: { id: string; version: number; scene: SceneDocument }[],
      document: RoomDocument,
    ) => Promise<void>,
  ): Promise<RoomView> {
    // LV-3s §4.0: `origin` is server-owned on PATCH; it is removed from every incoming area and from the frame before anything
    // reads them (the stale-client guards, the schema parse). `keepAreaOrigin` / `keepFrameOrigin` set it from the stored document.
    const dto: UpdateRoomDto = {
      ...dtoSent,
      ...(dtoSent.raisedAreas !== undefined ? { raisedAreas: stripAreaOrigin(dtoSent.raisedAreas) } : {}),
      ...(dtoSent.ceilingAreas !== undefined ? { ceilingAreas: stripAreaOrigin(dtoSent.ceilingAreas) } : {}),
      ...(dtoSent.ceilingFrame !== undefined ? { ceilingFrame: stripFrameOrigin(dtoSent.ceilingFrame) } : {}),
    };
    // LV-8a: a marked list replaces the stored list as sent, so the 409 compare-and-set below is its only protection against
    // overwriting a list another client changed. `{name, shapes}` carries no list and stays a rename.
    const existing = await this.prisma.room.findFirst({ where: { id, userId, deletedAt: null } });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
    if (dto.shapes !== undefined && (dto.raisedAreas !== undefined || dto.ceilingAreas !== undefined) && dto.baseUpdatedAt === undefined)
      throw new BadRequestException({ code: 'BASE_REQUIRED', message: 'A list of areas sent with `shapes` needs baseUpdatedAt.' });
    if (dto.baseUpdatedAt !== undefined && Date.parse(dto.baseUpdatedAt) !== existing.updatedAt.getTime())
      throw new ConflictException({ code: 'ROOM_CHANGED', message: 'The room changed. Reload and try again.' });
    // CV3-01a: wall ids describe the edges of the polygon sent with them, one id per edge.
    if (dto.wallIds != null && dto.wallIds.length !== dto.floorPolygon?.length)
      throw new BadRequestException({ code: 'WALL_IDS_INVALID', message: 'Send one wall id per edge of floorPolygon.' });
    // Renames must work even for legacy documents and cannot overwrite geometry.
    if (dto.name !== undefined && Object.keys(dto).every((key) => key === 'name' || key === 'baseUpdatedAt' || key === 'shapes' || dto[key as keyof UpdateRoomDto] === undefined)) {
      // Review 2 item 6: a home without a name of its own shows its primary room's name, so a rename is a home write: the home lock bumps
      // `homes.updated_at` (the version every cache and the massing ETag are keyed by) and orders the rename against a merge or a move.
      const room = await this.prisma.$transaction(async (tx) => {
        await this.homes.lockRoomHome(tx, id);
        const result = await tx.room.updateMany({
          where: { id, userId, deletedAt: null },
          data: { name: dto.name },
        });
        if (result.count === 0)
          throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
        return tx.room.findFirst({
          where: { id, userId, deletedAt: null },
          include: ROOM_INCLUDE,
        });
      });
      if (!room) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
      return this.view(room, room._count.designs);
    }
    // raw-room: the room PATCH edits the facts (room lists); a design's layer never changes them
    const current = RoomDocumentSchema.parse(existing.document);
    // Reversing a clockwise ring would move every wall-keyed record (and wall id) to another wall.
    if (dto.floorPolygon && signedArea(dto.floorPolygon.map(([x, z]) => [round(x), round(z)] as Vec2)) < 0
      && hasWallKeyedData(current))
      throw new BadRequestException({ code: 'POLYGON_WINDING', message: 'The floor polygon must be counter-clockwise.' });
    // LV-8k: validated against the STORED room (never together with a polygon); a throw here is a 400 / 422 before anything is built.
    const wallThicknessPlan = dto.wallThickness !== undefined
      ? planWallThickness(current, dto.wallThickness, { withPolygon: dto.floorPolygon !== undefined, enabled: this.config?.get('WALL_THICKNESS_ENABLED') === true })
      : null;
    const polygon = dto.floorPolygon ?? current.floorPolygon;
    const ceilingHeight = dto.ceilingHeight ?? current.ceilingHeight;
    const openings = dto.openings
      ? this.buildOpenings(polygon, dto.openings, { existing: new Map(current.openings.map((o) => [o.id, o])) })
      : current.openings;
    // Existing areas are already origin-relative; move them into a new polygon input's frame
    // before buildDocument applies that input's origin shift.
    const newMinX = Math.min(...polygon.map(([x]) => x));
    const newMinZ = Math.min(...polygon.map(([, z]) => z));
    // LV-8 ADR-1 §6.1: a frame shift would leave the designs' floor/ceiling zones behind (their coordinates are in the room frame and
    // `shiftDesignZones` is not wired yet), so it is refused while any design holds such a zone. Wall-keyed zones are safe.
    if (dto.floorPolygon && (newMinX !== 0 || newMinZ !== 0)) await this.assertNoShiftingDesignZones(id);
    const shiftIntoNewFrame = <T extends ShiftableArea>(areas: T[]): T[] =>
      areas.map((area) => shiftArea(area, newMinX, newMinZ, false));
    const storedRaisedFrames = dto.floorPolygon
      ? [current.raisedAreas, shiftIntoNewFrame(current.raisedAreas)]
      : [current.raisedAreas];
    // LV-8a §9: a marked client (`shapes`) sends the full lists; an unmarked one holds at most one area per list and drops keys it
    // does not know. `resolveAreaList` applies the table; `buildDocument` then derives, validates and caps.
    const marked = dto.shapes !== undefined;
    const onUnmarkedFullList = () =>
      this.log.warn(`Room ${id}: more than one area list item without the shapes marker (a list-aware client forgot it).`);
    const raisedAreasInput =
      dto.raisedAreas !== undefined
        ? keepAreaOrigin(
            resolveAreaList(dto.raisedAreas, {
              kind: 'raised',
              marked,
              stored: current.raisedAreas,
              frames: storedRaisedFrames,
              onUnmarkedFullList,
            }),
            { stored: current.raisedAreas, frames: storedRaisedFrames },
          )
        : dto.floorPolygon
          ? shiftIntoNewFrame(current.raisedAreas)
          : current.raisedAreas;
    // LV-5c stale-client guard: stored areas in both frames a client may use (as stored, and shifted into the new polygon's frame).
    const storedCeilingFrames = dto.floorPolygon
      ? [current.ceilingAreas, shiftIntoNewFrame(current.ceilingAreas)]
      : [current.ceilingAreas];
    // An old web tab in frame mode sends `ceilingAreas: []` with a frame object (or `ceilingFrame: null` while a frame is stored):
    // that is not "delete the areas" when the room stores several. An old phone sends no `ceilingFrame` key at all.
    const emptyKeepsAll =
      dto.ceilingFrame !== undefined && (dto.ceilingFrame !== null || current.ceilingFrame !== undefined);
    const ceilingAreasInput =
      dto.ceilingAreas !== undefined
        ? keepAreaOrigin(
            // LV-8d-3: below `shapes: 5` an area sent without `thickness` keeps the stored one (before the origin compare).
            keepStoredCeilingThickness(
              keepStoredCeilingTransitions(
                resolveAreaList(dto.ceilingAreas, {
                  kind: 'ceiling',
                  marked,
                  stored: current.ceilingAreas,
                  frames: storedCeilingFrames,
                  emptyKeepsAll,
                  onUnmarkedFullList,
                }),
                current.ceilingAreas,
              ),
              current.ceilingAreas,
              dto.shapes,
            ),
            { stored: current.ceilingAreas, frames: storedCeilingFrames },
          )
        : dto.floorPolygon
          ? shiftIntoNewFrame(current.ceilingAreas)
          : current.ceilingAreas;
    // LV-8b §7: below `shapes: 3` a client can neither create nor change a ceiling ring; an unchanged one is restored by id.
    const ceilingHolesGuard =
      dto.ceilingAreas !== undefined
        ? guardCeilingHoles(ceilingAreasInput, { shapes: dto.shapes, frames: storedCeilingFrames })
        : { list: ceilingAreasInput };
    if (ceilingHolesGuard.refusedAreaId !== undefined) {
      const message = 'A client that does not send `shapes: 3` cannot create or change a ring-shaped ceiling area; update the editor.';
      throw new BadRequestException({
        code: 'CEILING_AREA_INVALID',
        message,
        details: [{ code: 'CEILING_HOLES_UNSUPPORTED', message, areaId: ceilingHolesGuard.refusedAreaId }],
      });
    }
    // No x/z of its own (it spans the whole room), so unlike raisedAreas/ceilingAreas it needs no
    // shift into a new polygon's frame when only the floor polygon changes.
    // LV-5e: a frame object sent without `transition` (old client) keeps the stored one.
    const ceilingFrameInput =
      dto.ceilingFrame !== undefined
        ? // LV-8d §10.10, in this order: stored transition, profile guard, derive width/elevation (before the schema parse and before
          // the origin compare), origin.
          // LV-8d-3: between the profile guard and the derive, the entries' stored `thickness` is kept for a client below `shapes: 5`.
          keepFrameOrigin(
            deriveFrameFromProfile(
              keepStoredFrameThickness(
                guardFrameProfile(keepStoredFrameTransition(dto.ceilingFrame, current.ceilingFrame), current.ceilingFrame, dto.shapes),
                current.ceilingFrame,
                dto.shapes,
              ),
            ),
            current.ceilingFrame,
          )
        : current.ceilingFrame;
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
    assertNoForgedMergeZoneIds(dto.zones, current.zones);
    // P3-4: zones sent with the request are the new set (validated against the new floor, never clipped); omitted ones are carried
    // over and follow a floor polygon edit (`buildZones`). Without zones in either place nothing is passed on.
    const zonesInput: ZonesInput =
      dto.zones !== undefined
        ? { zones: dto.zones }
        : current.zones?.length
          ? { zones: current.zones, carriedFrom: current.floorPolygon }
          : {};
    // Ids are unique across both opening lists: scene finishes and fitted products are keyed by them.
    const structureOpenings = dto.structureOpenings
      ? this.buildStructureOpenings(
          // An opening sent with a new interior wall follows that wall's minted id.
          dto.structureOpenings.map((o) => ({ ...o, structureId: structureIds.get(o.structureId) ?? o.structureId })),
          new Map((current.structureOpenings ?? []).map((o) => [o.id, o])),
          new Set(openings.map((o) => o.id)),
        )
      : (current.structureOpenings ?? []);
    // The stored polygon is anchored at (0,0); `originShift` is where the new polygon's minimum corner sits in that
    // frame, i.e. how far the room's local origin moves (P3-0 §5.3 B4).
    const { document, originShift, zonesDropped } = this.buildDocument(
      existing.source,
      existing.originClass,
      polygon,
      ceilingHeight,
      openings,
      // P3-2g-f §12 A2: object visibility rides on the same PATCH (one transaction, 409 guard, fingerprint, enqueue).
      withCapturedObjectVisibility(current.capturedObjects, dto.capturedObjectVisibility),
      raisedAreasInput,
      ceilingHolesGuard.list,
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
      // LV-8k: `reconcileWallIds` keeps each kept wall's other fields (the thickness) by id on EVERY PATCH; a `wallThickness` plan is applied after it.
      (input) => {
        const walls = reconcileWallIds(current.floorPolygon, current.walls, input, dto.wallIds ?? undefined).walls;
        return wallThicknessPlan ? applyWallThickness(walls, wallThicknessPlan) : walls;
      },
      zonesInput,
    );
    assertOpeningKinds(dto.openings ?? [], dto.structureOpenings ?? []);
    assertOpeningIdsNotReserved(dto.openings ?? []);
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
      // Q6 (P3-2f): a kind or confidence change is not a geometry change, so it does not re-queue the capture check.
      roomCaptureFingerprint(withoutOpeningKinds(current)) !== roomCaptureFingerprint(withoutOpeningKinds(document));
    const room = await this.prisma.$transaction(async (tx) => {
      // Home lock first (lock order home → room, P3-0 §5.1/§5.3).
      const space = await this.homes.lockRoomHome(tx, id);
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
            // S6 §4.5: the reconcile can drop an item whose opening went away.
            placementCount: countedPlacements(design.scene, effectiveRoom(document, design.scene)),
          },
        });
        if (written.count !== 1)
          throw new ConflictException({
            code: 'ROOM_DESIGNS_CHANGED',
            message: 'A design of this room was saved while the room was checked. Try again.',
          });
      }
      // S6 §4.5 review: a floor edit can change the default-spot cap, so the counted placements of the room's designs follow it
      // (column-only compare-and-set, after the reconciled designs above were written).
      if (JSON.stringify(current.floorPolygon) !== JSON.stringify(document.floorPolygon)) await recountRoomPlacements(tx, id, document);
      await inTransaction?.(tx, reconciled, document);
      if (space) await this.homes.afterRoomDocument(tx, space, originShift, document);
      return tx.room.findUniqueOrThrow({ where: { id }, include: ROOM_INCLUDE });
    });
    if (loaded && openingsDiffer)
      this.log.log({
        event: 'room.openings_reconcile',
        roomId: id,
        designs: loaded.total,
        rewritten: reconciled.length,
        durationMs: Date.now() - startedAt,
      });
    if (changed) {
      await this.enqueueCapture(room.id);
      await this.enqueueMatch(room.id);
    }
    return {
      ...this.view(room, room._count.designs),
      designVersions: reconciled.map((d) => ({ id: d.id, version: d.version + 1 })),
      ...(zonesDropped > 0 ? { zonesDropped } : {}),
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
    // raw-room: opening ids and kinds are facts of the room; zone openings are not applied through this route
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

  /** 409 `ROOM_HAS_DESIGN_ZONES` while a live design of the room holds a FLOOR_ZONE, CEILING_PRESET, NEW_WALL or CEILING_OPENING (WALL_ZONE, JOINERY and unknown kinds never block). */
  /** Also used by the UNION merge (S4): the merged room may move in its frame like a polygon edit. */
  async assertNoShiftingDesignZones(roomId: string): Promise<void> {
    const rows = await this.prisma.design.findMany({ where: { roomId, deletedAt: null }, select: { id: true, scene: true } });
    const blocked = rows.filter((row) => frameShiftZoneKinds((row.scene as { designZones?: unknown } | null)?.designZones).length > 0);
    if (blocked.length === 0) return;
    throw new ConflictException({
      code: 'ROOM_HAS_DESIGN_ZONES',
      message: 'Designs of this room hold floor or ceiling zones; the room cannot be moved in its frame until they are removed.',
      details: { designIds: blocked.slice(0, 20).map((row) => row.id) },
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
      include: ROOM_INCLUDE,
    });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
    // raw-room: room-editor route: lists are facts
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
    // raw-room: builds the facts document of a room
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
      return tx.room.findUniqueOrThrow({ where: { id }, include: ROOM_INCLUDE });
    });
    if (existing.source === RoomSource.CAPTURE) {
      await this.enqueueCapture(id);
      await this.enqueueMatch(id);
    }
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
        include: ROOM_INCLUDE,
      });
      if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
      // raw-room: mints wall ids on the facts
      const current = RoomDocumentSchema.parse(existing.document);
      if (current.walls) return this.view(existing, existing._count.designs);
      // raw-room: mints wall ids on the facts
      const document = RoomDocumentSchema.parse({ ...current, walls: mintWallIds(current.floorPolygon.length) });
      const room = await this.prisma.$transaction(async (tx) => {
        const result = await tx.room.updateMany({
          where: { id, userId, deletedAt: null, updatedAt: existing.updatedAt },
          data: { document: document as unknown as Prisma.InputJsonValue },
        });
        if (result.count === 0) return null;
        return tx.room.findUniqueOrThrow({
          where: { id },
          include: ROOM_INCLUDE,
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

  /** Queues the capture check of a committed room; never fails the request (the worker sweep recovers it). */
  async enqueueCapture(roomId: string): Promise<void> {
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

  /**
   * M9-4 §3.2: queues the matcher for a committed capture room (SIZE, and PHOTO when crops exist). A no-op unless ROOM_MATCH_ENABLED and
   * the owner has ROOM_DETECTOR; never fails the request. `photoFallback` is for a first Save (the delayed PHOTO job).
   */
  async enqueueMatch(roomId: string, opts: { photoFallback?: boolean } = {}): Promise<void> {
    await this.matcher?.onRoomSaved(roomId, opts);
  }

  async remove(userId: string, id: string): Promise<void> {
    const existing = await this.prisma.room.findFirst({ where: { id, userId, deletedAt: null } });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      // Home lock first (lock order home → designs/room, as in a move).
      const space = await this.homes.lockRoomHome(tx, id);
      const { deleted } = await this.softDeleteRoomInTx(tx, userId, id, now);
      if (!deleted) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
      if (space) await this.homes.afterRoomDeleted(tx, space, now);
    });
    await this.afterRoomRemoved(userId, id, { purgeObjectData: true });
  }

  /**
   * The in-transaction half of deleting a room, shared by `remove` and the P3-4d merge (review 2 item 8): the room's space row is
   * locked FOR NO KEY UPDATE first (a design create holds it FOR SHARE and re-reads the room under it, so none can commit after the
   * delete: review 2 A3), the room's live designs are soft-deleted (all of them, or only `onlyDesigns`), and the room is soft-deleted
   * with its M9 detection summary cleared (soft delete: nothing else would ever clear it). The caller holds the home lock and checks
   * the result: `deleted` false means the room was not live (nothing written for it); `remainingDesigns` is the number of live designs
   * of the room after the write (always 0 without `onlyDesigns`; with it, a design the caller did not know about).
   */
  async softDeleteRoomInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    roomId: string,
    now: Date,
    options: { onlyDesigns?: readonly string[] } = {},
  ): Promise<{ deleted: boolean; remainingDesigns: number }> {
    await tx.$queryRaw`SELECT id FROM home_spaces WHERE room_id = ${roomId} FOR NO KEY UPDATE`;
    await tx.design.updateMany({
      where: { roomId, deletedAt: null, ...(options.onlyDesigns ? { id: { in: [...options.onlyDesigns] } } : {}) },
      data: { deletedAt: now },
    });
    const result = await tx.room.updateMany({ where: { id: roomId, userId, deletedAt: null }, data: { deletedAt: now, detectionSummary: Prisma.DbNull } });
    const remainingDesigns = options.onlyDesigns ? await tx.design.count({ where: { roomId, deletedAt: null } }) : 0;
    return { deleted: result.count > 0, remainingDesigns };
  }

  /**
   * The follow-ups of a committed room delete, shared by `remove` and the merge: a deleted room keeps no match proposals (soft delete:
   * the foreign-key cascade does not fire; best effort, the retention sweep retries) and, with `purgeObjectData`, no crops or generated
   * models (M9-1b3: test-account object crops have no undo window; never fails the delete, the sweep retries). The merge keeps B's
   * object data (`purgeObjectData: false`, spec §5): its objects now live in A, whose generated models must stay; the crops of B
   * are swept with the rest of a deleted room's.
   */
  async afterRoomRemoved(userId: string, roomId: string, options: { purgeObjectData: boolean }): Promise<void> {
    if (options.purgeObjectData) await this.objectCrops.purgeRoomBestEffort(userId, roomId);
    await this.matcher?.dropRoomRuns(roomId);
    // S7-03 bakes of the room's designs (soft-deleted with the room): room delete and the P3-4d merge both end here (S9 audit).
    // Never fails the committed delete or merge: a lookup error is logged, the purge itself never throws.
    if (this.bakes) {
      try {
        const roomDesigns = await this.prisma.design.findMany({ where: { roomId, userId, deletedAt: { not: null } }, select: { id: true } });
        await this.bakes.purgeForDesignIds(roomDesigns.map((d) => d.id));
      } catch (error) {
        this.log.warn({ event: 'design_bakes.room_purge_failed', err: redact((error as Error).message) });
      }
    }
  }

  /**
   * P3-4d S2: the document of the room A that absorbs a nested room, as `mergeRoomIntoZone` made it (A's frame), put through the
   * same `buildDocument` a room update uses, with A's polygon and wall ids unchanged (CLIP) or A's new union polygon and the wall ids the
   * engine reconciled (UNION, S4: `merged.floorPolygon` / `merged.walls`; the polygon may reach negative coordinates, `buildDocument`
   * re-anchors it and the caller moves A's space by the returned `originShift`, B4). Pure (no database), so a dry run can use it.
   * A validator that rejects the document is a 422 `MERGE_INVALID` carrying the inner code, and nothing may be written; the one
   * exception is `OPENING_ABOVE_CEILING`, which keeps its 400 (a moved opening is taller than A's ceiling). `changed` says whether
   * the capture check has to run again (the fingerprint ignores zones, not moved objects or openings; the caller enqueues it after commit).
   */
  prepareMergeDocument(existing: Room, merged: RoomDocument): { document: RoomDocument; originShift: Vec2; changed: boolean } {
    // raw-room: the P3-4d merge works on room facts (zones, objects, openings), never a design's layer
    const current = RoomDocumentSchema.parse(existing.document);
    let built: { document: RoomDocument; originShift: Vec2 };
    try {
      built = this.buildDocument(
        existing.source,
        existing.originClass,
        merged.floorPolygon,
        current.ceilingHeight,
        merged.openings,
        merged.capturedObjects,
        merged.raisedAreas,
        merged.ceilingAreas,
        merged.ceilingFrame,
        merged.structures ?? [],
        merged.surfaceColors,
        merged.structureOpenings ?? [],
        false,
        // The engine reconciled the ids against the merged polygon (an unchanged edge keeps its id, UNION); a room without ids gets minted ones.
        (polygon) => (merged.walls && merged.walls.length === polygon.length ? merged.walls : reconcileWallIds(current.floorPolygon, current.walls, polygon).walls),
        { zones: merged.zones ?? [] },
      );
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
      const inner = error.getResponse() as { code?: string; message?: string; details?: unknown };
      throw new UnprocessableEntityException({
        code: 'MERGE_INVALID',
        message: `The merged room is not valid: ${inner.message ?? 'rejected by the room validators'}`,
        details: { code: inner.code, details: inner.details },
      });
    }
    this.assertOpeningsFit(current, built.document);
    // Review 2 item 7 (spec §7: "A is re-queued when objects or openings moved"). Unlike `update`, there is no `scannedByUser` guard:
    // what moves in IS scanned data, also into a CAPTURE room that has no status and no objects yet (a design copy, a pre-M8 scan). A
    // room whose source is not CAPTURE is never queued: the worker reads and writes `source = 'CAPTURE'` rows only
    // (apps/worker/src/room-capture.ts, room-capture-backfill.ts), so a PENDING status there would never clear.
    const changed =
      existing.source === RoomSource.CAPTURE &&
      roomCaptureFingerprint(withoutOpeningKinds(current)) !== roomCaptureFingerprint(withoutOpeningKinds(built.document));
    return { document: built.document, originShift: built.originShift, changed };
  }

  /**
   * P3-4d S2: writes `prepareMergeDocument`'s result into A in the caller's transaction (the caller holds the home lock and has read
   * `existing` under it): compare-and-set on A's `updatedAt` (409 `ROOM_CHANGED`), `captureStatus` PENDING when the check has to run
   * again, and A's `room_openings` rows replaced when A's openings changed (added, dropped, moved to another wall or offset; B's rows stay as they are, with the soft-deleted room).
   */
  async writeMergeInTx(tx: Prisma.TransactionClient, userId: string, existing: Room, prepared: { document: RoomDocument; changed: boolean }): Promise<void> {
    const { document } = prepared;
    const result = await tx.room.updateMany({
      where: { id: existing.id, userId, deletedAt: null, updatedAt: existing.updatedAt },
      data: {
        ...(prepared.changed ? { captureStatus: 'PENDING' as const } : {}),
        floorPolygon: document.floorPolygon,
        ceilingHeight: document.ceilingHeight,
        document: document as unknown as Prisma.InputJsonValue,
      },
    });
    if (result.count === 0) throw new ConflictException({ code: 'ROOM_CHANGED', message: 'The room changed. Reload and try again.' });
    // raw-room: only the stored facts' openings are compared (id, wall and offset: a re-attached door keeps its id but not its wall)
    const key = (o: { id: string; wallIndex: number; offset: number }) => `${o.id}:${o.wallIndex}:${o.offset}`;
    // raw-room: see above
    const before = RoomDocumentSchema.parse(existing.document).openings.map(key).sort();
    const after = document.openings.map(key).sort();
    if (before.length !== after.length || before.some((k, i) => k !== after[i])) {
      await tx.roomOpening.deleteMany({ where: { roomId: existing.id } });
      await tx.roomOpening.createMany({ data: document.openings.map((o) => ({ id: o.id, roomId: existing.id, ...openingRow(o) })) });
    }
    // S6 §4.5 review: the merged floor changes the default-spot cap of A's designs; their counted placements follow it.
    await recountRoomPlacements(tx, existing.id, document);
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
    options: {
      tx?: Prisma.TransactionClient;
      surfaceColors?: RoomDocument['surfaceColors'];
      withHome?: boolean;
      /** P3-2g §5.2: interior-wall openings of a capture; their `structureId`s already name the new structure ids. */
      structureOpeningsInput?: StructureOpeningInputDto[];
      /** P3-4: the zones of the new room, in the frame of `polygon`; a failing set is a 400 `ZONES_INVALID`. */
      zonesInput?: unknown;
    } = {},
  ): Promise<{ room: RoomView; originShift: Vec2 }> {
    const { tx, surfaceColors, withHome = true, structureOpeningsInput = [], zonesInput } = options;
    assertNoForgedMergeZoneIds(zonesInput);
    // P3-0 §5.2: the room and its one-room home are written together; a caller's transaction is reused.
    // P3-2 §5.2: `withHome: false` leaves the space to the caller (a multi-room capture places it in its home).
    // P3-quota §3 + S6 §4.5: the quota check (every room counts) opens the transaction and takes the user lock, so it still
    // answers before any geometry error and two parallel first-room creates cannot both pass. The geometry below is
    // pure computation, so the lock is held for a few milliseconds.
    const write = async (db: Prisma.TransactionClient) => {
      await this.entitlements.assertRoomCreate(userId, db); // FR-SUB-10/14, S6 §4.5
      // P3-2f: RoomPlan's opening confidence is kept only on the capture paths (`/rooms/capture`, `/homes/capture/rooms`).
      const acceptConfidence = source === RoomSource.CAPTURE;
      const openings = this.buildOpenings(polygon, openingsInput, { acceptConfidence });
      const structureOpenings = this.buildStructureOpenings(
        structureOpeningsInput,
        new Map(),
        new Set(openings.map((o) => o.id)),
        { acceptConfidence },
      );
      const { document, originShift } = this.buildDocument(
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
        structureOpenings,
        undefined,
        undefined,
        { zones: zonesInput },
      );
      assertOpeningKinds(openingsInput, structureOpeningsInput);
      assertOpeningIdsNotReserved(openingsInput);
      const room = await this.persistDocument(db, userId, name, document, source === RoomSource.CAPTURE);
      if (!withHome) return { room: { ...room, space: null }, originShift };
      const home = await this.homes.createForRoom(db, { id: room.id, userId });
      return { room: { ...room, space: { id: home.spaceId, homeId: home.homeId } }, originShift };
    };
    const written = tx ? await write(tx) : await this.prisma.$transaction(write);
    return { room: this.view(written.room, 0), originShift: written.originShift };
  }

  /**
   * Internal copy path: remap opening ids with the scene and omit captured object data. Wall ids are per room and kept.
   * Zones are never copied (P3-4 §11, review 2 A1): they are the owner's own naming of the owner's space and carry the id
   * `zm_<owner's home_space id>` after a merge. The only caller is the copy-invite accept, which refuses the owner's own design
   * (409 OWN_DESIGN), so a copy always crosses users; no same-user room copy exists. A future same-user copy has to opt in explicitly
   * and give its zones fresh ids. `createFromTemplate` keeps zones on purpose: they are platform-authored template content (global rows
   * with no owner), not a user's data; `toPublicRoom` (share view) never lists zones either.
   */
  async copyDocument(
    tx: Prisma.TransactionClient,
    userId: string,
    room: Room,
    openingIds: Map<string, string>,
  ): Promise<Room & { homeId: string }> {
    // raw-room: copyDocument keeps the facts (wall ids included); the layer travels in the scene
    const { zones: _ownersZones, ...document } = RoomDocumentSchema.parse(room.document);
    const copy = await this.persistDocument(tx, userId, room.name, {
      ...document,
      // LV-3s §4.7: provenance belongs to the scanned room, not to its copies.
      raisedAreas: document.raisedAreas.map(({ origin: _o, ...area }) => area),
      ceilingAreas: document.ceilingAreas.map(({ origin: _o, ...area }) => area),
      ...(document.ceilingFrame ? { ceilingFrame: (({ origin: _o, ...frame }) => frame)(document.ceilingFrame) } : {}),
      capturedObjects: [],
      openings: document.openings.map((o) => ({ ...o, id: openingIds.get(o.id)! })),
    });
    const home = await this.homes.createForRoom(tx, { id: copy.id, userId }); // P3-0 §5.2: a copy is a new one-room home
    return { ...copy, homeId: home.homeId };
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
    zonesInput: ZonesInput = {},
  ): { document: RoomDocument; originShift: Vec2; zonesDropped: number } {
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
        if (a.wallIndex === b.wallIndex && apertureRectanglesOverlap(a, b)) {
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
    // LV-8a §5: the caps are checked on the lists AS SENT, before any parse or derive (a refused 33-area list costs nothing).
    for (const [kind, list, code] of [
      ['raised', raisedAreasInput, 'RAISED_AREA_INVALID'],
      ['ceiling', ceilingAreasInput, 'CEILING_AREA_INVALID'],
    ] as const) {
      const over = areaCapIssue(kind, list);
      if (over) throw new BadRequestException({ code, message: over.message, details: [over] });
    }
    // LV-4m-2: `split: null` is the "plain rectangle" signal (stripped with any polygon, like `transition: null`; `update()` has
    // already kept the outline of a stored area without a split). LV-8a: `groupId: null` / `preset: null` detach and are stripped too.
    const parsedAreas = RaisedAreaSchema.array().safeParse(stripNullDisplay(stripNullSplit(raisedAreasInput)));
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
    // Shift outline and raised-side line with x/z, then re-derive the region from the room outline (client polygon
    // and rectangle are never trusted for a `split` area); a line that no longer cuts fails validateRaisedAreas.
    const raisedAreas = parsedAreas.data.map((input) =>
      rederiveSplitArea(normalizeAreaHoles(shiftArea(input, -minX, -minZ)), shifted),
    );
    // LV-5e: `transition: null` is the "clear" signal; the document never stores it (zod only accepts an object or absent).
    const parsedCeilingAreas = CeilingAreaSchema.array().safeParse(
      stripNullThickness(stripNullTransition(stripNullDisplay(stripNullSplit(ceilingAreasInput)))),
    );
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
    // LV-5c: shift outline and step line with x/z, then re-derive a step's region from the (shifted)
    // room outline: client polygon and bounding rectangle are never trusted for a `split` area. A
    // step that no longer fits keeps its line and fails validateCeilingAreas (CEILING_SPLIT_INVALID).
    const ceilingAreas = parsedCeilingAreas.data.map((input) =>
      rederiveSplitArea(normalizeAreaHoles(shiftArea(input, -minX, -minZ)), shifted),
    );
    // A client removes the frame by sending `null`; zod's `.optional()` only accepts `undefined`.
    const parsedCeilingFrame = CeilingFrameSchema.optional().safeParse(
      // LV-8d §10.10: create and capture derive width/elevation from a profile here (update already did, before the origin compare).
      ceilingFrameInput === null ? undefined : deriveFrameFromProfile(stripNullThickness(stripNullTransition(ceilingFrameInput))),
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
    const { zones, dropped: zonesDropped } = buildZones(zonesInput, shifted, minX, minZ);
    // Task 50-E: the doors/windows of an interior wall that was removed go with it. Their offsets
    // are along the wall itself, so moving the room needs no shift.
    const structureIds = new Set(structures.map((s) => s.id));
    const structureOpenings = dropOrphanOpenings
      ? structureOpeningsInput.filter((o) => structureIds.has(o.structureId))
      : structureOpeningsInput;
    // raw-room: validates a facts document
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
      ...(zones.length > 0 ? { zones } : {}),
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
    return { document, originShift: [minX, minZ], zonesDropped };
  }

  private buildOpenings(
    _polygon: readonly Vec2[],
    input: OpeningInputDto[],
    options: { existing?: ReadonlyMap<string, RoomDocument['openings'][number]>; acceptConfidence?: boolean } = {},
  ): RoomDocument['openings'] {
    const existing = options.existing ?? new Map<string, RoomDocument['openings'][number]>();
    // Preserving a client-supplied id (an unchanged opening re-sent as part of a full replace) keeps
    // its scene-level style/colour override (SceneDocument.openings, keyed by this id) attached — but
    // only when it actually names an opening already on THIS room; a new room (empty `existingIds`),
    // a foreign id, or a duplicate within this same request would otherwise let a client submit a
    // scene-level override for the wrong room, or a duplicate primary key that fails at the database
    // layer instead of validating cleanly.
    const usedIds = new Set<string>();
    return input.map((o) => {
      const id = o.id && existing.has(o.id) && !usedIds.has(o.id) ? o.id : randomUUID();
      usedIds.add(id);
      // P3-2f §3.4: a kept id keeps its stored kind while it still fits the type (old clients omit `kind`), and always
      // its stored confidence (PATCH input ignored); a new opening gets `kind` as sent and confidence only on capture.
      const stored = existing.get(id);
      const kind =
        o.kind !== undefined ? o.kind : stored?.kind && kindAllowed(stored.kind, o.type) ? stored.kind : undefined;
      const captureConfidence = stored
        ? stored.captureConfidence
        : options.acceptConfidence
          ? o.captureConfidence
          : undefined;
      return {
        id,
        wallIndex: o.wallIndex,
        type: o.type,
        width: o.width,
        height: o.height,
        sillHeight: o.sillHeight ?? stored?.sillHeight ?? 0,
        offset: o.offset,
        swing: o.swing ?? 'NONE',
        ...(kind !== undefined ? { kind } : {}),
        ...(captureConfidence !== undefined ? { captureConfidence } : {}),
      };
    });
  }

  /**
   * As `buildOpenings`, for interior-wall openings; `takenIds` are the outer-wall openings' ids. P3-2g §5.2: a kept id
   * keeps its stored kind while it fits the type when the input omits one (the web editor sends none), and always its
   * stored confidence; a new opening gets confidence only on capture.
   */
  private buildStructureOpenings(
    input: StructureOpeningInputDto[],
    existing: ReadonlyMap<string, NonNullable<RoomDocument['structureOpenings']>[number]>,
    takenIds: ReadonlySet<string>,
    options: { acceptConfidence?: boolean } = {},
  ): NonNullable<RoomDocument['structureOpenings']> {
    const usedIds = new Set(takenIds);
    return input.map((o) => {
      const id = o.id && existing.has(o.id) && !usedIds.has(o.id) ? o.id : randomUUID();
      usedIds.add(id);
      const stored = existing.get(id);
      const kind =
        o.kind !== undefined ? o.kind : stored?.kind && kindAllowed(stored.kind, o.type) ? stored.kind : undefined;
      const captureConfidence = stored
        ? stored.captureConfidence
        : options.acceptConfidence
          ? o.captureConfidence
          : undefined;
      return {
        id,
        structureId: o.structureId,
        type: o.type,
        width: o.width,
        height: o.height,
        sillHeight: o.sillHeight ?? stored?.sillHeight ?? 0,
        offset: o.offset,
        swing: o.swing ?? 'NONE',
        ...(kind !== undefined ? { kind } : {}),
        ...(captureConfidence !== undefined ? { captureConfidence } : {}),
      };
    });
  }

  /** M9-1c: the stored `generatedModel.key` becomes a fetchable `url` (ASSET_PUBLIC_URL + key); never persisted. */
  private withGeneratedUrls(document: RoomDocument): RoomDocument {
    const storage = this.storage;
    if (!document.capturedObjects.some((o) => o.generatedModel)) return document;
    if (!storage) {
      this.log.warn('generatedModel present but StorageService is not injected; url omitted, editor shows the proxy');
      return document;
    }
    return {
      ...document,
      capturedObjects: document.capturedObjects.map((o) =>
        o.generatedModel
          ? { ...o, generatedModel: { ...o.generatedModel, url: storage.publicUrlFor(o.generatedModel.key) } }
          : o,
      ),
    };
  }

  private view(
    room: Room & { space?: { id: string; homeId: string } | null },
    designCount: number,
    includeReport = false,
    slimDocument = false,
  ): RoomView {
    // raw-room: the room view returns facts, never merged
    const parsed = RoomDocumentSchema.parse(room.document);
    // Prod-A9: GET /rooms only renders the floor-plan thumbnail (floorPolygon + openings); heavy arrays load on GET /rooms/:id.
    const document: RoomDocument = slimDocument
      ? {
          schemaVersion: parsed.schemaVersion,
          source: parsed.source,
          originClass: parsed.originClass,
          ceilingHeight: parsed.ceilingHeight,
          floorPolygon: parsed.floorPolygon,
          openings: parsed.openings,
          capturedObjects: [],
          raisedAreas: [],
          ceilingAreas: [],
        }
      : this.withGeneratedUrls(parsed);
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
      homeId: room.space?.homeId ?? null,
      spaceId: room.space?.id ?? null,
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

/** P3-4: the zones `buildDocument` is given, in the frame of the polygon sent with them (a client's own frame, like `structures`). */
interface ZonesInput {
  zones?: unknown;
  /** Set when `zones` are the stored zones of an update that sent none: the stored floor they stood in. They follow the floor instead of failing it. */
  carriedFrom?: readonly Vec2[];
}

const zonesInvalid = (index: number, reason: string) =>
  new BadRequestException({ code: 'ZONES_INVALID', message: reason, details: { index, reason } });

/**
 * Review 2 item 9: `zm_<home_space id>` is the zone id the P3-4d merge writes, and the replay of a lost merge response recognises the
 * merge by it (B's room deleted, A holding `zm_<B>`). A client could write the same id by hand and "forge" a replay, so the prefix is
 * reserved: a zone sent with it is refused (400 ZONES_INVALID) unless the room already stores a zone with that id (an editor sends stored
 * ids back unchanged). Checked on every client write (update and every create path), not in `buildZones`: the merge builds its own document.
 */
export const MERGE_ZONE_ID_PREFIX = 'zm_';
function assertNoForgedMergeZoneIds(zones: unknown, stored: readonly { id: string }[] = []): void {
  if (!Array.isArray(zones)) return;
  const keep = new Set(stored.map((z) => z.id));
  zones.forEach((z: unknown, index) => {
    const id = (z as { id?: unknown } | null)?.id;
    if (typeof id === 'string' && id.startsWith(MERGE_ZONE_ID_PREFIX) && !keep.has(id))
      throw zonesInvalid(index, `id: zone ids starting with "${MERGE_ZONE_ID_PREFIX}" are reserved for merged rooms`);
  });
}

/**
 * Review 2 item 10: the same ring up to translation and a rotation of the start vertex, to a millimetre (the floor is rounded to mm).
 * A client may send the same floor from another corner (and, unanchored, at another origin); that is a moved room, not an edited one.
 */
export function sameRing(a: readonly Vec2[], b: readonly Vec2[], eps = 1e-3): boolean {
  const n = a.length;
  if (n !== b.length || n === 0) return false;
  for (let k = 0; k < n; k++) {
    const dx = b[k]![0] - a[0]![0];
    const dz = b[k]![1] - a[0]![1];
    if (a.every((p, i) => Math.abs(p[0] + dx - b[(i + k) % n]![0]) <= eps && Math.abs(p[1] + dz - b[(i + k) % n]![1]) <= eps)) return true;
  }
  return false;
}

/**
 * P3-4: the zones of a room document, in the stored frame, and how many carried zones were dropped.
 * - Sent zones (create, or an update with `zones`): moved by the polygon's origin shift like the other room records, then
 *   `resolveZones` against the NEW floor (split zones get a server-derived polygon). A failure is a 400 `ZONES_INVALID`; nothing is clipped.
 * - Carried zones (an update without `zones`): if the floor has the same shape they stay exactly as stored, also when the polygon
 *   was re-sent at another origin (the room moved, the zones go with it). If the shape changed, the walls that did not move did
 *   not move in the client's frame either, so the zones are shifted by the origin shift (they keep their place against those
 *   walls, so also in the home frame, where B4 moves the space by the same amount), then `clipZonesToFloor`: split zones are
 *   derived again, free polygons clipped, and a zone that no longer fits is dropped and counted.
 */
function buildZones(input: ZonesInput, floor: readonly Vec2[], minX: number, minZ: number): { zones: RoomZone[]; dropped: number } {
  if (input.zones === undefined) return { zones: [], dropped: 0 };
  const parsed = RoomZoneSchema.array().safeParse(input.zones);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const index = typeof issue.path[0] === 'number' ? issue.path[0] : 0;
    throw zonesInvalid(index, `${issue.path.slice(1).join('.') || 'zone'}: ${issue.message}`);
  }
  if (input.carriedFrom && sameRing(input.carriedFrom, floor)) return { zones: parsed.data, dropped: 0 };
  // Moved with the polygon; the cut lines are rounded to mm like the raised-area ones.
  const mm = ([x, z]: Vec2): Vec2 => [round(x), round(z)];
  const shifted = shiftZones(parsed.data, -minX, -minZ).map((z) => (z.split ? { ...z, split: { ...z.split, a: mm(z.split.a), b: mm(z.split.b) } } : z));
  if (input.carriedFrom) return clipZonesToFloor(floor, shifted);
  const resolved = resolveZones(floor, shifted);
  if (!resolved.ok) throw zonesInvalid(resolved.index, resolved.reason);
  return { zones: resolved.zones, dropped: 0 };
}

interface ShiftableArea {
  x: number;
  z: number;
  polygon?: Vec2[];
  split?: { a: Vec2; b: Vec2; side: 1 | -1 };
  /** LV-8a: the second carrier of a two-line step. */
  bandSplit?: { first: { a: Vec2; b: Vec2; side: 1 | -1 }; second: { a: Vec2; b: Vec2; side: 1 | -1 } };
  /** LV-8a: ring cut-outs (raised areas). */
  holes?: Vec2[][];
  /** LV-8a: display-only; the one point a preset may hold (`params.anchor`) moves with the area. */
  preset?: { kind: string; params: Record<string, unknown> };
}

const isVec2 = (v: unknown): v is Vec2 =>
  Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n));

/**
 * Moves an area, its outline, holes, step lines (`split`, both lines of a `bandSplit`) and a preset's anchor point by (dx, dz);
 * rounded to mm like the area rectangle unless `rounded` is false. Groups hold no coordinates, so `groupId` and every other
 * preset parameter stay as they are.
 */
function shiftArea<T extends ShiftableArea>(area: T, dx: number, dz: number, rounded = true): T {
  const r = (n: number) => (rounded ? round(n) : n);
  const move = ([x, z]: Vec2): Vec2 => [r(x + dx), r(z + dz)];
  const moveLine = <L extends { a: Vec2; b: Vec2 }>(line: L): L => ({ ...line, a: move(line.a), b: move(line.b) });
  const anchor = area.preset?.params?.anchor;
  return {
    ...area,
    x: r(area.x + dx),
    z: r(area.z + dz),
    ...(area.polygon ? { polygon: area.polygon.map(move) } : {}),
    ...(area.holes ? { holes: area.holes.map((hole) => hole.map(move)) } : {}),
    ...(area.split ? { split: moveLine(area.split) } : {}),
    ...(area.bandSplit ? { bandSplit: { first: moveLine(area.bandSplit.first), second: moveLine(area.bandSplit.second) } } : {}),
    ...(area.preset && isVec2(anchor)
      ? { preset: { ...area.preset, params: { ...area.preset.params, anchor: move(anchor) } } }
      : {}),
  };
}

/** LV-8a: holes are stored clockwise whichever winding the client used (the engine accepts both and normalises on read). */
function normalizeAreaHoles<T extends ShiftableArea>(area: T): T {
  return area.holes && area.holes.length > 0 ? { ...area, holes: normalizeHoleWinding(area.holes) } : area;
}

/**
 * Re-derives a split or band area's region (polygon and bounding rectangle) from the room outline, rounded to 1e-6 unless
 * that would push a vertex outside the room (a chord end sits on a wall). Shared by ceiling and raised areas. When
 * the line(s) no longer cut, the area keeps its lines, loses the client polygon and fails validation. A free polygon or ring
 * (no line) is only shifted, never derived.
 */
function rederiveSplitArea<T extends ShiftableArea & { width: number; depth: number }>(area: T, room: Vec2[]): T {
  if (!area.split && !area.bandSplit) return area;
  const derived = area.split ? deriveSplitRegion(room, area.split) : deriveBandRegion(room, area.bandSplit!);
  if (!derived.ok) {
    const { polygon: _clientPolygon, ...rest } = area;
    return rest as T;
  }
  const snap = (n: number) => Math.round(n * 1e6) / 1e6;
  const rounded = derived.polygon.map(([x, z]) => [snap(x), snap(z)] as Vec2);
  const polygon = footprintInsidePolygon(rounded, room) ? rounded : derived.polygon;
  const xs = polygon.map(([x]) => x);
  const zs = polygon.map(([, z]) => z);
  const x = Math.min(...xs);
  const z = Math.min(...zs);
  return { ...area, polygon, x, z, width: snap(Math.max(...xs) - x), depth: snap(Math.max(...zs) - z) };
}

/** LV-5e: drops a `transition: null` key from one ceiling area / frame object, or from every item of an array. */
function stripNullTransition(input: unknown): unknown {
  if (Array.isArray(input)) return input.map(stripNullTransition);
  if (typeof input !== 'object' || input === null) return input;
  const obj = input as Record<string, unknown>;
  if (obj.transition !== null) return input;
  const { transition: _cleared, ...rest } = obj;
  return rest;
}

/**
 * LV-5e stale-client guard for areas (separate from `resolveAreaList`, the key-restore guard of room-area-guards.ts, which returns
 * early for split/polygon payloads). An incoming area without a `transition` key keeps the stored one when a stored
 * area has the same id. Nothing else is compared: a missing key means the client does not know about slopes, and the
 * web editor rounds the rectangle to whole centimetres, so a geometry match would lose the slope on millimetre-precise
 * areas. Shape and `elevation` may differ: the incoming values win and validation decides (400
 * CEILING_TRANSITION_INVALID when the slope no longer fits). A sent `transition: null` clears it (stripped later).
 * A stale rectangle payload for a stored free-polygon area keeps the transition but not the polygon (LV-5c behaviour:
 * resolveAreaList restores a polygon only for stepped areas, or any raised area, or when several are stored).
 */
function keepStoredCeilingTransitions(incoming: unknown, stored: readonly CeilingArea[]): unknown {
  if (!Array.isArray(incoming)) return incoming;
  return incoming.map((item: unknown) => {
    if (typeof item !== 'object' || item === null || 'transition' in item) return item;
    const area = item as Record<string, unknown>;
    const match = stored.find((s) => s.transition !== undefined && s.id === area.id);
    return match ? { ...area, transition: match.transition } : item;
  });
}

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
 * LV-5e: a frame object without a `transition` key keeps the stored frame's transition whenever the stored frame has
 * one. Width and elevation are not compared (the web draft rounds them to whole centimetres); the incoming values win
 * and validation decides. `ceilingFrame: null` still removes the frame and `transition: null` clears the slope.
 */
function keepStoredFrameTransition(incoming: unknown, stored: CeilingFrame | undefined): unknown {
  if (typeof incoming !== 'object' || incoming === null || Array.isArray(incoming) || 'transition' in incoming) return incoming;
  // LV-8d: a frame that sends a profile is not the old slope frame (a profile and a transition exclude each other).
  if (Array.isArray((incoming as { profile?: unknown }).profile)) return incoming;
  if (stored?.transition === undefined) return incoming;
  return { ...(incoming as Record<string, unknown>), transition: stored.transition };
}

/**
 * P3-2f §3.4: a sent opening kind must be allowed for its type; runs after the geometry checks of `buildDocument`.
 * P3-2g §5.2: interior-wall openings are checked too; `list` names the array an issue's `index` refers to.
 */
export function assertOpeningKinds(
  input: readonly Pick<OpeningInputDto, 'kind' | 'type'>[],
  structureInput: readonly Pick<StructureOpeningInputDto, 'kind' | 'type'>[] = [],
): void {
  const invalid = (list: 'openings' | 'structureOpenings', items: readonly Pick<OpeningInputDto, 'kind' | 'type'>[]) =>
    items.flatMap((o, index) =>
      o.kind !== undefined && !kindAllowed(o.kind, o.type) ? [{ list, index, kind: o.kind, type: o.type }] : [],
    );
  const details = [...invalid('openings', input), ...invalid('structureOpenings', structureInput)];
  if (details.length > 0) {
    const first = details[0]!;
    const label = first.list === 'openings' ? 'Opening' : 'Interior-wall opening';
    throw new BadRequestException({
      code: 'OPENING_KIND_INVALID',
      message: `${label} ${first.index + 1}: kind ${first.kind} does not fit type ${first.type}.`,
      details,
    });
  }
}

/**
 * LV-8f-4 leak guard: `dz:` ids belong to the effective room of a design (designed wall openings); a room write that carries one would turn a
 * design-only opening into a room fact. The web never sends one (writers read the raw room); this is the server backstop.
 */
export function assertOpeningIdsNotReserved(input: readonly Pick<OpeningInputDto, 'id'>[]): void {
  const index = input.findIndex((o) => o.id?.startsWith(DESIGN_ID_PREFIX));
  if (index >= 0)
    throw new BadRequestException({
      code: 'OPENING_ID_RESERVED',
      message: `Opening ${index + 1}: ids starting with "${DESIGN_ID_PREFIX}" are reserved for designed openings.`,
      details: [{ list: 'openings', index }],
    });
}

/**
 * Q6 (P3-2f): the capture re-check compares geometry, so opening kind and confidence are left out here only, on the
 * outer openings and (P3-2g §5.2) on the interior-wall openings.
 */
export function withoutOpeningKinds(document: RoomDocument): RoomDocument {
  return {
    ...document,
    openings: document.openings.map(({ kind: _kind, captureConfidence: _confidence, ...o }) => o),
    ...(document.structureOpenings
      ? {
          structureOpenings: document.structureOpenings.map(
            ({ kind: _kind, captureConfidence: _confidence, ...o }) => o,
          ),
        }
      : {}),
  };
}

/**
 * P3-2g §5.2: capture structures get new ids like the areas, and each structure opening's capture-local `structureId`
 * is mapped old → new. An unknown local id, or any local structure id that is used twice (which wall would it be?),
 * maps to a fresh id no structure has, so `validateStructureOpenings` answers `STRUCTURE_OPENING_HOST` instead of
 * attaching an opening to the wrong wall. Malformed structure values pass through for the schema errors.
 * P3-2g-f: `createCaptureInTx` now refuses duplicate local ids first (400 STRUCTURE_ID_DUPLICATE), so the duplicate
 * fallback here is unreachable from the API; it stays as a guard for direct callers.
 */
export function captureStructureIds(
  structures: unknown,
  structureOpenings: readonly StructureOpeningInputDto[] = [],
): { structures: unknown; structureOpenings: StructureOpeningInputDto[] } {
  const remap = new Map<string, string>();
  const seen = new Set<string>();
  let duplicate = false;
  const mapped = captureIds(structures);
  if (Array.isArray(structures) && Array.isArray(mapped)) {
    structures.forEach((item: unknown, index) => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) return;
      const local = (item as { id?: unknown }).id;
      if (typeof local !== 'string') return;
      if (seen.has(local)) duplicate = true;
      seen.add(local);
      remap.set(local, (mapped[index] as { id: string }).id);
    });
  }
  return {
    structures: mapped,
    structureOpenings: structureOpenings.map((o) => ({
      ...o,
      structureId: (!duplicate && remap.get(o.structureId)) || randomUUID(),
    })),
  };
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

/** P3-2g-f §12 A1: 400 `STRUCTURE_ID_DUPLICATE` when two structures share an id; malformed input is left to the schema. */
export function assertUniqueStructureIds(structures: unknown): void {
  if (!Array.isArray(structures)) return;
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const item of structures as unknown[]) {
    const id = item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined;
    if (typeof id !== 'string') continue;
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  if (duplicates.size)
    throw new BadRequestException({
      code: 'STRUCTURE_ID_DUPLICATE',
      message: 'Two columns or interior walls share an id.',
      details: { ids: [...duplicates] },
    });
}

/**
 * P3-2g-f §12 A2: shows or hides captured objects by id (a later entry for the same id wins). An id the room does not
 * have is a 400 `CAPTURED_OBJECT_NOT_FOUND`. Objects are never deleted here.
 */
export function withCapturedObjectVisibility(
  objects: RoomDocument['capturedObjects'],
  visibility: readonly { id: string; visible: boolean }[] | undefined,
): RoomDocument['capturedObjects'] {
  if (!visibility?.length) return objects;
  const ids = new Set(objects.map((object) => object.id));
  const missing = [...new Set(visibility.filter((entry) => !ids.has(entry.id)).map((entry) => entry.id))];
  if (missing.length)
    throw new BadRequestException({
      code: 'CAPTURED_OBJECT_NOT_FOUND',
      message: 'Captured object not found.',
      details: { ids: missing },
    });
  const next = new Map(visibility.map((entry) => [entry.id, entry.visible]));
  return objects.map((object) => (next.has(object.id) ? { ...object, visible: next.get(object.id)! } : object));
}
