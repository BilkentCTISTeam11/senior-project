import { Controller, ForbiddenException, Get, Header, HttpCode, NotFoundException, Param, ParseIntPipe, ParseUUIDPipe, Post, Res, ServiceUnavailableException, UseFilters } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiProperty, ApiTags } from '@nestjs/swagger';
import { type Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { type AuthUser } from '../auth/auth.types';
import { CaptureJudgeService } from '../capture-ai/capture-judge.service';
import { judgeEvidence } from '../capture-ai/judge-rules';
import { CaptureEvidenceService, EVIDENCE_UNAVAILABLE, type EvidenceSet } from '../capture-evidence/capture-evidence.service';
import { isObjectProduct } from '../catalog/object-product';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PrivateImageErrorFilter, sendPrivateImage } from '../common/private-image.response';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ThrottlePerUser } from '../rate-limit/per-user-throttle';
import { AdminAreas, adminMayWrite, type AdminArea } from './admin-access';

/** The audit action of an admin's first look at a photo set (owner answer 2 of OC-09). */
export const EVIDENCE_VIEW_ACTION = 'evidence.view';
export const EVIDENCE_VIEW_TARGET = 'capture_evidence';
/** The console area whose write right opens the photos: who may approve or reject a model. */
const EVIDENCE_AREAS: readonly AdminArea[] = ['catalog'];
/** Frames a minute per admin (a set has at most 12; the page loads four at a time). */
export const EVIDENCE_FRAMES_PER_MINUTE = 60;
/** "Show photos" presses a minute per admin. */
export const EVIDENCE_VIEWS_PER_MINUTE = 20;

const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });

class AdminEvidenceSet {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['SCAN_FRAMES'], description: 'What the photos are: frames kept beside a scan. (A product photo set has no asset and is not listed here.)' })
  purpose!: 'SCAN_FRAMES';
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time', description: 'When the set stops being readable (30 days after the upload, or earlier: approval, withdrawal)' }) expiresAt!: string;
  @ApiProperty({ minimum: 1, maximum: 12 }) frameCount!: number;
  @ApiProperty({ description: 'The OBJECT_CAPTURE consent text version the uploader accepted' }) consentVersion!: number;
  @ApiProperty({ description: 'Whether the AI judge may use this set (its consent version reaches the required one)' }) aiUsable!: boolean;
  @ApiProperty({ description: 'Whether the calling admin has opened this set (their audited first look exists)' }) viewedByMe!: boolean;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, description: 'When the calling admin first opened it' }) viewedAt!: string | null;
}

export class AdminAssetEvidenceResponse {
  @ApiProperty({ enum: ['ON', 'OFF'], description: 'OFF: photo storage is switched off or not ready; no frame can be read' }) storage!: 'ON' | 'OFF';
  @ApiProperty({ description: 'Whether the calling admin\'s role may open the photos (the roles that may approve or reject a model)' }) canViewFrames!: boolean;
  @ApiProperty({ type: [AdminEvidenceSet], description: 'The live sets of the scan (of the root scan for a repaired version), newest first; today at most one' }) sets!: AdminEvidenceSet[];
}

class AdminEvidenceFrame {
  @ApiProperty({ minimum: 0, maximum: 11, description: 'The frame number in `…/frames/:index`' }) index!: number;
  @ApiProperty() width!: number;
  @ApiProperty() height!: number;
  @ApiProperty({ description: 'Size of the stored JPEG' }) bytes!: number;
}

export class AdminEvidenceViewResponse {
  @ApiProperty({ format: 'uuid' }) evidenceId!: string;
  @ApiProperty({ description: 'True when this call wrote the audit record (the calling admin\'s first look at this set)' }) firstView!: boolean;
  @ApiProperty({ format: 'date-time', description: 'When the calling admin first opened the set' }) viewedAt!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ type: [AdminEvidenceFrame], description: 'The frames, in order. Each is the stored photo (at most 1280 px); there is no smaller rendition.' }) frames!: AdminEvidenceFrame[];
}

/**
 * OC-09 A2: the shoot photos of a scan, for the admin who reviews it. The one place a capture-evidence frame is sent to a
 * client (OC-05 left "links or a proxy" to OC-09): bytes through the API, never a storage link.
 *
 *  - Every route: admins of the catalog area. The metadata GET is open to its read-only role (ANALYST) too.
 *  - Photos only for the roles that may decide on a model (SUPER_ADMIN, MODERATOR, VENDOR_OPS): the POST is a non-safe
 *    method, so `RolesGuard` refuses a read-only role; the frame GET applies the same rule itself (`adminMayWrite`), and so does
 *    the POST, so neither depends on the other check alone.
 *  - Owner decision: each admin's first look at a set is written to the audit log. `POST …/view` writes it (once per admin and
 *    set on the root scan it is kept beside: after a size re-check moves the set to a new version, the next look writes a new
 *    record naming that version, review m2); the frame GET answers 403 EVIDENCE_VIEW_REQUIRED without that admin's own record
 *    for the set's current root, so the audit cannot be skipped.
 *  - The set must be live at read time and belong to the asset in the path (a repaired version resolves to its root scan):
 *    expired, withdrawn, approved, product deleted, or another asset's set → 404 for the POST and every frame.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('catalog')
@Controller('admin/assets/:id/evidence')
export class AdminAssetEvidenceController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly evidence: CaptureEvidenceService,
    private readonly audit: AuditService,
    private readonly judgements: CaptureJudgeService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'OC-09: the live shoot-photo sets of a version (metadata only: no photo, no link). Readable by every catalog admin role.' })
  @ApiOkResponse({ type: AdminAssetEvidenceResponse })
  async sets(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser): Promise<AdminAssetEvidenceResponse> {
    await this.asset(id);
    const sets = await this.evidence.forAsset(id);
    const views = await this.views(admin.id, sets);
    const required = this.judgements.requiredConsentVersion;
    return {
      storage: this.evidence.enabled ? 'ON' : 'OFF',
      canViewFrames: adminMayWrite(admin.adminRole, EVIDENCE_AREAS),
      sets: sets.map((set) => ({
        id: set.id,
        purpose: 'SCAN_FRAMES' as const,
        createdAt: set.createdAt.toISOString(),
        expiresAt: set.expiresAt.toISOString(),
        frameCount: set.frameCount,
        consentVersion: set.consentVersion,
        aiUsable: judgeEvidence([set], required) !== null,
        viewedByMe: views.has(set.id),
        viewedAt: views.get(set.id)?.toISOString() ?? null,
      })),
    };
  }

  @Post(':evidenceId/view')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @ThrottlePerUser(EVIDENCE_VIEWS_PER_MINUTE, 60_000)
  @ApiOperation({
    summary:
      'OC-09: open a photo set ("Show photos"). Writes the audit record `evidence.view` the first time the calling admin opens this set and returns ' +
      'the frame list; later calls write nothing. Only for roles that may approve or reject a model: 403 ADMIN_AREA_FORBIDDEN / EVIDENCE_ROLE_FORBIDDEN ' +
      'for a read-only role. 404 when the set is not live (expired, withdrawn, approved, product deleted) or is not this version\'s; 503 ' +
      'EVIDENCE_STORAGE_UNAVAILABLE while photo storage is off; 429 above 20 a minute per admin.',
  })
  @ApiOkResponse({ type: AdminEvidenceViewResponse })
  async view(@Param('id', ParseUUIDPipe) id: string, @Param('evidenceId', ParseUUIDPipe) evidenceId: string, @CurrentUser() admin: AuthUser): Promise<AdminEvidenceViewResponse> {
    this.assertMayView(admin);
    const asset = await this.asset(id);
    const set = await this.liveSet(id, evidenceId);
    // Nothing can be shown while storage is off, so no look is recorded.
    if (!this.evidence.enabled) throw new ServiceUnavailableException(EVIDENCE_UNAVAILABLE);
    const look = await this.prisma.$transaction(async (tx) => {
      // Two presses at once (a double click, two tabs) must not write two records: one admin's looks at one set are serialised.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`evidence-view:${admin.id}:${set.id}`}, 0))`;
      // Read again under the lock: a set that died since the check above (approved, withdrawn, expired) is 404 and no look
      // at it is recorded. The frames returned below are the ones of this read.
      const current = await this.liveSet(id, evidenceId);
      // Review m2: a look is the admin's at this set ON the root scan it is kept beside now. After a size re-check moved the
      // set to a new version, the record of the old version does not count: a new record names the version looked at.
      const earlier = (await this.views(admin.id, [current], tx)).get(current.id);
      if (earlier) return { set: current, firstView: false, viewedAt: earlier };
      // The record names the set, the version looked at, its root scan and the product; never a key, a link or a frame.
      const row = await this.audit.record({
        actorId: admin.id, action: EVIDENCE_VIEW_ACTION, targetType: EVIDENCE_VIEW_TARGET, targetId: current.id, targetLabel: `${asset.product.name} · v${asset.version}`,
        metadata: { assetId: asset.id, rootAssetId: current.assetId, productId: asset.productId, frameCount: current.frameCount },
      }, tx);
      return { set: current, firstView: true, viewedAt: row.createdAt };
    });
    return {
      evidenceId: look.set.id,
      firstView: look.firstView,
      viewedAt: look.viewedAt.toISOString(),
      expiresAt: look.set.expiresAt.toISOString(),
      frames: look.set.frames.map((frame, index) => ({ index, width: frame.width, height: frame.height, bytes: frame.bytes })),
    };
  }

  @Get(':evidenceId/frames/:index')
  // Errors of this route (thrown here, by a pipe or by a guard) are private no-store and carry no ETag either.
  @UseFilters(PrivateImageErrorFilter)
  @ThrottlePerUser(EVIDENCE_FRAMES_PER_MINUTE, 60_000)
  @ApiProduces('image/jpeg')
  @ApiOperation({
    summary:
      'OC-09: one photo of an opened set, as JPEG bytes through the API (never a storage link). `Cache-Control: private, no-store` and no ETag, on errors too. ' +
      '403 EVIDENCE_ROLE_FORBIDDEN for a read-only role (although this is a GET); 403 EVIDENCE_VIEW_REQUIRED until the calling admin has opened the set ' +
      'with `POST …/view`; 404 when the set is not live any more, is not this version\'s, or has no such frame (then drop every photo of the set); ' +
      '503 EVIDENCE_STORAGE_UNAVAILABLE; 429 above 60 a minute per admin.',
  })
  @ApiOkResponse({ description: 'The stored frame (JPEG, at most 1280 px)', content: { 'image/jpeg': { schema: { type: 'string', format: 'binary' } } } })
  async frame(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('evidenceId', ParseUUIDPipe) evidenceId: string,
    @Param('index', ParseIntPipe) index: number,
    @CurrentUser() admin: AuthUser,
    @Res() res: Response,
  ): Promise<void> {
    this.assertMayView(admin);
    await this.asset(id);
    const set = await this.liveSet(id, evidenceId);
    if (!(await this.views(admin.id, [set])).has(set.id)) {
      throw new ForbiddenException({ code: 'EVIDENCE_VIEW_REQUIRED', message: 'Open the photo set first; the first look is recorded.' });
    }
    // One object, checked against its hash, with the set looked at before and after the read (`readFrame`).
    sendPrivateImage(res, await this.evidence.readFrame(set.id, index));
  }

  /** The rule of a write in the catalog area, read from the live membership `RolesGuard` put on the request. No role: refused. */
  private assertMayView(admin: AuthUser): void {
    if (!adminMayWrite(admin.adminRole, EVIDENCE_AREAS)) {
      throw new ForbiddenException({ code: 'EVIDENCE_ROLE_FORBIDDEN', message: 'Your admin role cannot view shoot photos.' });
    }
  }

  /** The version in the path: of an object product, as the admin detail requires. */
  private async asset(id: string) {
    const asset = await this.prisma.asset3D.findUnique({
      where: { id },
      select: { id: true, version: true, productId: true, product: { select: { kind: true, name: true } } },
    });
    if (!asset || !isObjectProduct(asset.product)) throw notFound();
    return asset;
  }

  /** The set, only if it is live now and belongs to this version's scan (`forAsset` resolves a repaired version to its root). */
  private async liveSet(assetId: string, evidenceId: string): Promise<EvidenceSet> {
    const set = (await this.evidence.forAsset(assetId)).find((candidate) => candidate.id === evidenceId);
    if (!set) throw notFound();
    return set;
  }

  /**
   * The calling admin's first look at each set on the root scan it is kept beside now (the audit log is the record; index
   * `(targetType, targetId, createdAt)`; the record's `metadata.rootAssetId` names that root, review m2).
   */
  private async views(actorId: string, sets: readonly Pick<EvidenceSet, 'id' | 'assetId'>[], db: Pick<PrismaService, 'adminAuditLog'> = this.prisma): Promise<Map<string, Date>> {
    const views = new Map<string, Date>();
    if (sets.length === 0) return views;
    const rootOf = new Map(sets.map((set) => [set.id, set.assetId]));
    const rows = await db.adminAuditLog.findMany({ where: viewWhere(actorId, [...rootOf.keys()]), orderBy: { createdAt: 'asc' }, select: { targetId: true, createdAt: true, metadata: true } });
    for (const row of rows) {
      const metadata = row.metadata !== null && typeof row.metadata === 'object' && !Array.isArray(row.metadata) ? row.metadata as { rootAssetId?: unknown } : {};
      if (metadata.rootAssetId !== rootOf.get(row.targetId)) continue;
      if (!views.has(row.targetId)) views.set(row.targetId, row.createdAt);
    }
    return views;
  }
}

const viewWhere = (actorId: string, evidenceIds: readonly string[]) =>
  ({ actorId, action: EVIDENCE_VIEW_ACTION, targetType: EVIDENCE_VIEW_TARGET, targetId: { in: [...evidenceIds] } });
