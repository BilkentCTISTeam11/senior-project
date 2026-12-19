import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ASSET_QUEUE, type AssetJob } from '@keyif/jobs';
import { type Queue } from 'bullmq';
import { IsBoolean, IsOptional } from 'class-validator';
import { type Request } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { isObjectProduct } from '../catalog/object-product';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { AuditService } from '../audit/audit.service';
import { AppConfigService } from '../config/app-config.service';
import { AssetSourceFormat, AssetStatus, AssetTier, Prisma, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CaptureJudgeService } from '../capture-ai/capture-judge.service';
import { reviewManifestEntries } from '../storage/review-keys';
import { StorageService } from '../storage/storage.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';

import { CAPTURE_FACTS_MAX_CHARS, parseCaptureFacts } from './capture-facts';
import { isPhoneScanUpload, objectCaptureScanOff } from './object-capture-scan';
import { closedSideReview } from './closed-side-review';
import { createAssetVersion, enqueueAssetJob, type EnqueueRefusalText, MAX_RAW_UPLOAD, processAssetJob, putRawModel, rawModelFormat, UPLOAD_ENQUEUE_REFUSAL } from './asset-intake';
import { IN_PROGRESS_STATUSES, listingOf, sameScanRoot, sizeCheckRunning, sizeOnlyRejection, sizeRecheckBlock, type SizeRecheckBlock } from './size-recheck';
import { detectFormat } from './detect-format';
import { vendorRefinement } from '../capture-ai/refine-projection';
import { assertDrapePreserved, assertNotDrapeProduct, assertRecessPromotable, editAssetRecess, lockObjectProduct, PromotionTargetError, RecessMetadataError, setCurrent } from './object-promotion';
import { AssetRecessDto, AssetRecessResponse } from './recess-metadata.dto';

const jsonObject = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** What `sizeRecheckBlock` reads of the product's other versions (review M4: `reviewedAt` of a repair child). */
const RECHECK_VERSION_FIELDS = { id: true, version: true, status: true, rawObjectKey: true, repairSourceAssetId: true, reviewedAt: true } as const;

/** Only authenticated owner/admin handlers call this; internal keys and lease tokens never leave it. */
export async function repairReviewMetadata(
  asset: { id: string; repairSourceAssetId?: string | null; repairMetadata?: unknown },
  storage: Pick<StorageService, 'presignReviewGet'>,
) {
  const metadata = jsonObject(asset.repairMetadata);
  if (!metadata) return null;
  const previews: Record<string, unknown> = {};
  for (const phase of ['before', 'after'] as const) {
    // OC-08: the one manifest check (`review-keys.ts`), shared with the judge's read of the same objects.
    const entries = reviewManifestEntries(asset, phase);
    if (!entries) continue;
    try {
      previews[phase] = await Promise.all(entries.map(async (entry) => ({
        view: entry.view, width: entry.width, height: entry.height, contentType: entry.contentType, url: await storage.presignReviewGet(entry.objectKey, 300),
      })));
    } catch { /* Missing private review storage never exposes public fallback links. */ }
  }
  const analysis = jsonObject(metadata.analysis);
  // OC-07 07e: the closed-side flag beside the analysis; the key is absent when the worker stored no record.
  const closedSide = closedSideReview(metadata, !!asset.repairSourceAssetId);
  return {
    sourceAssetId: asset.repairSourceAssetId ?? asset.id,
    state: typeof metadata.state === 'string' ? metadata.state : null,
    analysis: analysis ? { openBase: analysis.openBase, strategy: analysis.strategy, skipReasons: analysis.skipReasons, boundaryEdgeCount: analysis.boundaryEdgeCount, nonManifoldEdgeCount: analysis.nonManifoldEdgeCount } : null,
    previews,
    ...(closedSide ? { closedSide } : {}),
  };
}

export async function assetReviewResponse<T extends { id: string; repairMetadata?: unknown; repairSourceAssetId?: string | null }>(asset: T, storage: Pick<StorageService, 'presignReviewGet'>) {
  const { repairMetadata: _internal, ...row } = asset;
  const review = await repairReviewMetadata(asset, storage);
  return { ...row, ...(review ? { repairReview: review } : {}) };
}

/**
 * Whether a repair child follows a root, from what the worker stored (OC-06 06d-4, fixed after the owner's test of
 * 2026-11-15): `CHILD` once a repair child exists (`repairedAssetId`); for a root the worker rejected without one,
 * `CHECKING` while its size check for partial scans runs (the check's own mark, stored before the rejection) and `NONE`
 * otherwise; null for anything else (a repair child, or a root in another state, which the phone does not wait on).
 */
export type RepairFollowState = 'CHILD' | 'CHECKING' | 'NONE';
export function repairFollowState(
  asset: { status: string; repairSourceAssetId?: string | null; repairMetadata?: unknown; reviewedAt?: Date | null; updatedAt?: Date | null },
  hasChild: boolean,
  now: Date = new Date(),
): RepairFollowState | null {
  if (asset.repairSourceAssetId) return null;
  if (hasChild) return 'CHILD';
  if (asset.status !== AssetStatus.REJECTED) return null;
  // An admin's rejection is final, whatever a check was doing. A mark past its own time is ended (review M3, `sizeCheckRunning`).
  return !asset.reviewedAt && sizeCheckRunning(asset, now) ? 'CHECKING' : 'NONE';
}

/**
 * OC-00 rule 29 held the re-check's own refusal sentence (the `reason` below) back until the owner had read it; the version a
 * refused enqueue failed then carried the upload's refusal sentence (`UPLOAD_ENQUEUE_REFUSAL`). Read and released by the
 * owner on 2026-11-16 (plan rule 31): the failed version now carries the re-check's own sentence.
 */
export const RECHECK_REFUSAL_SENTENCE_READ = true;
export const RECHECK_ENQUEUE_REFUSAL_OWN: EnqueueRefusalText = {
  reason: 'Kuyruğa eklenemedi; yeniden kontrolü biraz sonra tekrar başlatın.',
  message: 'The 3D queue is unavailable; start the re-check again later.',
};
/** The new version's own failure text and the route's answer when the queue refuses a re-check (the old version can start it again). */
export const RECHECK_ENQUEUE_REFUSAL: EnqueueRefusalText = RECHECK_REFUSAL_SENTENCE_READ
  ? RECHECK_ENQUEUE_REFUSAL_OWN
  : { reason: UPLOAD_ENQUEUE_REFUSAL.reason, message: RECHECK_ENQUEUE_REFUSAL_OWN.message };

/** The route's 409 for each reason `sizeRecheckBlock` gives. */
function recheckRefusal(block: SizeRecheckBlock): ConflictException {
  if (block === 'BUSY') return new ConflictException({ code: 'ASSET_RECHECK_BUSY', message: 'A newer version of this product is being processed or waits for review.' });
  if (block === 'FILE_GONE') return new ConflictException({ code: 'ASSET_RECHECK_FILE_GONE', message: 'The stored file of this version is gone; upload the model again.' });
  // NOT_A_SIZE_REJECTION, CHECK_RUNNING, SIZE_UNCHANGED, SUPERSEDED, CHILD_DECIDED (review M4).
  return new ConflictException({ code: 'ASSET_RECHECK_NOT_ALLOWED', message: 'This version cannot be checked again against the listed size.', details: { reason: block } });
}

class ParametricDto {
  @ApiProperty({ required: false, default: true, description: 'Texture the front face with the first product photo' })
  @IsOptional()
  @IsBoolean()
  usePhoto?: boolean;
}

/** Content sniffing (NFR-SEC-04); moved to `detect-format.ts` (OC-10a part 10: the photo model's accept uses it too). */
export { detectFormat };

/**
 * FR-AST-01/02/03: 3D asset upload (Tier 3), parametric placeholder (Tier 2),
 * status polling. Conversion and validation happen in the worker (FigJam pipeline v2).
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ approvedOnly: true })
@Controller('vendor/products/:productId/assets')
export class VendorAssetsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly storage: StorageService,
    private readonly config: AppConfigService,
    @InjectQueue(ASSET_QUEUE) private readonly queue: Queue<AssetJob>,
    private readonly audit: AuditService,
    // OC-08 08b-1: the vendor projection of the judge (advice codes only). Required by Nest DI; optional only for TypeScript.
    private readonly judgements?: CaptureJudgeService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'All asset versions of a listing, newest first, with processing status' })
  async list(@VendorId() vendorId: string, @Param('productId', ParseUUIDPipe) productId: string, @CurrentUser() user: AuthUser, @Req() req: Request) {
    const product = await this.owned(productId, vendorId, user, req);
    const assets = await this.prisma.asset3D.findMany({ where: { productId: product.id }, orderBy: { createdAt: 'desc' } });
    // OC-08: one query for every version's judgement.
    const reviews = await this.judgements?.vendorReviews(assets);
    return { budget: this.config.assetBudget, assets: await Promise.all(assets.map(async asset => {
      const child = assets.find(candidate => candidate.repairSourceAssetId === asset.id);
      return {
        ...await assetReviewResponse(asset, this.storage),
        repairedAssetId: child?.id ?? null,
        repairedAssetStatus: child?.status ?? null,
        repair: repairFollowState(asset, !!child),
        // OC-00 rule 28 (b): this rejected scan can be checked again against the product's current size (`sizeRecheck` route).
        sizeRecheck: sizeRecheckBlock(asset, product, assets) === null,
        ...(reviews ? { aiReview: reviews.get(asset.id) ?? null } : {}),
        // OC-11 slice 2a: the refinement state of a refined child, in codes only (null for any other version).
        refinement: vendorRefinement(asset),
      };
    })) };
  }

  @Post('upload')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  // OC-07 07e: one optional text field besides the file (`captureFacts`); the limits keep other fields out.
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_RAW_UPLOAD, files: 1, fields: 1, fieldSize: CAPTURE_FACTS_MAX_CHARS } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: {
    file: { type: 'string', format: 'binary' },
    captureFacts: { type: 'string', description: 'Optional (OC-07 07e): JSON {schemaVersion:1, userCompletedScanPass, shotsTaken, scanPasses, completedScanPasses} from the phone. Absent = unknown. schemaVersion 2 (OC-11 spike, flag-gated phone build) adds framePosesStatus and framePoses: the camera pose of each kept evidence frame, numbers only.' },
  } } })
  @ApiOperation({ summary: 'Upload a GLB / glTF / OBJ / FBX / USDZ scan (Tier 3); returns 202 with the pending asset (FR-AST-01/02)' })
  async upload(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Body('captureFacts') captureFactsField?: unknown,
  ) {
    const product = await this.owned(productId, vendorId, user, req);
    await assertNotDrapeProduct(this.prisma, product.id);
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach the model in the "file" field.' });
    // OC-19: a phone scan is refused while the scan is off, before anything is stored; a ready model file stays open.
    if (!this.config.objectCaptureScanEnabled && isPhoneScanUpload({ captureFacts: captureFactsField, file, headers: req.headers })) {
      throw objectCaptureScanOff();
    }
    const captureFacts = parseCaptureFacts(captureFactsField);
    // OC-10a part 10: the sniffing, the key scheme, the version under the product lock and the enqueue are `asset-intake.ts`,
    // shared with the photo model's accept.
    const format = rawModelFormat(file.buffer, file.originalname);
    if (!format) {
      throw new BadRequestException({
        code: 'ASSET_FORMAT',
        message: 'Unsupported file. Upload a .glb, .gltf (embedded), .obj, .fbx or .usdz exported from your scanning app.',
      });
    }

    const rawKey = await putRawModel(this.storage, product.id, format, file.buffer, file.mimetype);

    const asset = await this.allocateVersion(product.id, {
      data: {
        productId: product.id,
        tier: AssetTier.TIER3_VENDOR_SCAN,
        sourceFormat: format,
        rawObjectKey: rawKey,
        status: AssetStatus.PENDING,
        fileSize: file.size,
        // NULL when the phone sent none: unknown, never "complete".
        ...(captureFacts ? { captureFacts } : {}),
      },
    });

    await this.enqueue(asset.id, processAssetJob(
      { id: asset.id, productId: product.id, rawObjectKey: rawKey, sourceFormat: format as Exclude<AssetSourceFormat, 'GENERATED'> },
      product,
    ));

    req.res?.status(202);
    return asset;
  }

  @Post('parametric')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Generate a Tier 2 parametric placeholder from the listing dimensions (FR-AST-03)' })
  async parametric(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: ParametricDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const product = await this.owned(productId, vendorId, user, req);
    await assertNotDrapeProduct(this.prisma, product.id);
    const photo = dto.usePhoto === false ? null : await this.prisma.productImage.findFirst({ where: { productId: product.id }, orderBy: { sortOrder: 'asc' } });
    const asset = await this.allocateVersion(product.id, {
      data: { productId: product.id, tier: AssetTier.TIER2_PARAMETRIC, sourceFormat: AssetSourceFormat.GENERATED, status: AssetStatus.PENDING },
    });
    await this.enqueue(asset.id, {
      type: 'generate-parametric',
      assetId: asset.id,
      productId: product.id,
      declared: { width: product.width, depth: product.depth, height: product.height },
      anchorType: product.anchorType,
      photoUrl: photo?.url,
    });
    req.res?.status(202);
    return asset;
  }

  @Get(':assetId')
  @ApiOperation({ summary: 'Poll one asset (status, rejection reason, measured bounds)' })
  async one(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('assetId', ParseUUIDPipe) assetId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const product = await this.owned(productId, vendorId, user, req);
    const asset = await this.prisma.asset3D.findFirst({ where: { id: assetId, productId: product.id } });
    if (!asset) throw new BadRequestException({ code: 'NOT_FOUND', message: 'Asset not found.' });
    const child = await this.prisma.asset3D.findFirst({ where: { repairSourceAssetId: asset.id }, orderBy: { version: 'desc' }, select: { id: true, status: true } });
    const reviews = await this.judgements?.vendorReviews([asset]);
    // The product's other versions are read only when this one could be re-checked at all.
    const sizeRecheck = sizeRecheckBlock(asset, product, []) === null
      && sizeRecheckBlock(asset, product, await this.prisma.asset3D.findMany({ where: { productId: product.id }, select: RECHECK_VERSION_FIELDS })) === null;
    return {
      ...await assetReviewResponse(asset, this.storage), repairedAssetId: child?.id ?? null, repairedAssetStatus: child?.status ?? null,
      repair: repairFollowState(asset, !!child),
      sizeRecheck,
      ...(reviews ? { aiReview: reviews.get(asset.id) ?? null } : {}),
      refinement: vendorRefinement(asset),
    };
  }

  @Post(':assetId/make-current')
  @ApiOperation({ summary: 'Use an older validated version as the current model (FR-AST-07)' })
  async makeCurrent(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('assetId', ParseUUIDPipe) assetId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const product = await this.owned(productId, vendorId, user, req);
    return this.prisma.$transaction(async (tx) => {
      if (!await lockObjectProduct(tx, product.id)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM assets_3d WHERE id = ${assetId} AND product_id = ${product.id}
          AND status = 'VALIDATED' FOR UPDATE`;
      const invalid = () => new BadRequestException({ code: 'ASSET_NOT_VALIDATED', message: 'Only a validated version can be made current.' });
      if (!locked) throw invalid();
      const asset = await tx.asset3D.findUniqueOrThrow({ where: { id: locked.id } });
      // CV2-09a1: switching version never bypasses the recess shape/range/bounds checks.
      try { assertRecessPromotable(asset); }
      catch (error) { if (error instanceof RecessMetadataError) throw new BadRequestException({ code: 'RECESS_INVALID', message: 'This version has recess metadata that does not fit its model.', details: { reason: error.reason } }); throw error; }
      await assertDrapePreserved(tx, product.id, asset.id);
      try { await setCurrent(tx, product.id, asset.id); }
      catch (error) { if (error instanceof PromotionTargetError) throw invalid(); throw error; }
      return { ...await assetReviewResponse(asset, this.storage), isCurrent: true };
    });
  }

  /**
   * OC-00 rule 28 (b): checks a scan the worker turned down for its size alone again, against the product's current listed
   * size, without scanning again. A new version of the product is made from the same stored raw file (the key is shared, as a
   * repair child shares its source's) and runs the normal pipeline: conversion, the closed-side flag, validation, the size
   * check for partial scans, the checkpoint and review. Allowed only while `sizeRecheckBlock` says so, under the product lock.
   *
   * - The phone's capture facts are carried over: the scan is the same.
   * - The live scan-frame sets of the scan (OC-05) move to the new version, in the same transaction, from every root of the
   *   product that holds this raw file; of those, only the newest stays live (one live set per scan, as the upload keeps it;
   *   two can exist when a refused enqueue left one on a FAILED version). A set belongs to the root it is kept beside, and its
   *   photos are those of this very scan: the judge finds them on the new version, a later upload to an older version of the
   *   scan is stored beside the new one (`CaptureEvidenceService` newestScanRoot), approving the new version expires every set
   *   of the scan (`expireForApprovedAsset`), and every use still checks the uploader's own consent (`objectCaptureConsentVersion`).
   *   Nothing about the consent is read or written here; a withdrawal expires the set by its uploader, wherever it is attached.
   * - The caller's team standing is read again under the product lock (review m1), as the evidence upload does.
   * - A repeat while the version it made is still on its way or in review answers that version (`created: false`; 202 as well, since
   *   Nest's reply applies the route's own code).
   * - A refused enqueue fails the new version and writes `asset.size_recheck_failed` after `asset.size_recheck` (review m3).
   */
  @Post(':assetId/size-recheck')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(202)
  @ApiOperation({ summary: 'Re-check a scan turned down for its size alone against the current listed size, from the stored file (OC-00 rule 28 b). 202 with the new version (created: true) or with the version a repeat finds still on its way (created: false). 409 ASSET_RECHECK_NOT_ALLOWED (details.reason NOT_A_SIZE_REJECTION, CHECK_RUNNING, SIZE_UNCHANGED, SUPERSEDED, CHILD_DECIDED), ASSET_RECHECK_BUSY, ASSET_RECHECK_FILE_GONE; 403 VENDOR_MEMBERSHIP_ENDED, VENDOR_NOT_APPROVED; 503 QUEUE_UNAVAILABLE' })
  async sizeRecheck(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('assetId', ParseUUIDPipe) assetId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const product = await this.owned(productId, vendorId, user, req);
    await assertNotDrapeProduct(this.prisma, product.id);
    const source = await this.prisma.asset3D.findFirst({ where: { id: assetId, productId: product.id } });
    if (!source) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    // Storage is asked outside the transaction; the key cannot change (a row's raw key is only ever cleared).
    if (source.rawObjectKey && !(await this.storage.exists(source.rawObjectKey))) throw recheckRefusal('FILE_GONE');
    const outcome = await this.prisma.$transaction(async (tx) => {
      if (!await lockObjectProduct(tx, product.id)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
      // Review m1: the guard read the caller's team before the transaction; a removal or a suspension since then is honoured
      // here, under the product lock, as the evidence upload honours it.
      const [standing] = await tx.$queryRaw<{ status: string; member: boolean }[]>`
        SELECT v.status::text AS status,
               EXISTS (SELECT 1 FROM vendor_members m WHERE m.vendor_id = v.id AND m.user_id = ${user.id}) AS member
        FROM vendor_profiles v WHERE v.id = ${vendorId}`;
      if (!standing?.member) throw new ForbiddenException({ code: 'VENDOR_MEMBERSHIP_ENDED', message: 'You are no longer a member of this vendor team.' });
      if (standing.status !== 'APPROVED') throw new ForbiddenException({ code: 'VENDOR_NOT_APPROVED', status: standing.status, message: 'Your vendor application has not been approved yet.' });
      const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM assets_3d WHERE id = ${assetId} AND product_id = ${product.id} FOR UPDATE`;
      if (!locked) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
      const asset = await tx.asset3D.findUniqueOrThrow({ where: { id: locked.id } });
      // The size as it is now, read under the product's lock (a size edit waits for it, or has committed).
      const size = await tx.product.findUniqueOrThrow({ where: { id: product.id }, select: { width: true, depth: true, height: true } });
      const versions = await tx.asset3D.findMany({ where: { productId: product.id }, select: RECHECK_VERSION_FIELDS });
      const sameScan = (other: (typeof versions)[number]) => sameScanRoot(asset, other);
      // A double click, or a second member: the version the first request made is still on its way or in review.
      const repeat = versions.filter((other) => sameScan(other) && other.version > asset.version && IN_PROGRESS_STATUSES.includes(other.status))
        .sort((a, b) => b.version - a.version)[0];
      if (repeat) return { asset: await tx.asset3D.findUniqueOrThrow({ where: { id: repeat.id } }), created: false, size, moved: 0 };
      const block = sizeRecheckBlock(asset, size, versions);
      if (block) throw recheckRefusal(block);
      const created = await createAssetVersion(tx, {
        productId: product.id,
        tier: AssetTier.TIER3_VENDOR_SCAN,
        sourceFormat: asset.sourceFormat,
        rawObjectKey: asset.rawObjectKey,
        status: AssetStatus.PENDING,
        // Not `fileSize`: the phone finds its own upload by file size (`findSentScanAsset`); this version is not an upload.
        ...(asset.captureFacts !== null ? { captureFacts: asset.captureFacts as Prisma.InputJsonValue } : {}),
      });
      const roots = [asset.id, ...versions.filter(sameScan).map((other) => other.id)];
      const moved = await tx.$executeRaw`
        UPDATE capture_evidence SET asset_id = ${created.id}
        WHERE asset_id IN (${Prisma.join(roots)}) AND product_id = ${product.id} AND purpose = 'SCAN_FRAMES' AND purged_at IS NULL AND expires_at > now()`;
      // Review M1: one live set per scan. When the move brought more than one (a set left on a FAILED version beside the one
      // uploaded later to the older version), only the newest stays live; the others expire (the sweep deletes them).
      const expired = await tx.$executeRaw`
        UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', now()))
        WHERE asset_id = ${created.id} AND purpose = 'SCAN_FRAMES' AND purged_at IS NULL AND expires_at > now()
          AND id <> (SELECT n.id FROM capture_evidence n
                     WHERE n.asset_id = ${created.id} AND n.purpose = 'SCAN_FRAMES' AND n.purged_at IS NULL AND n.expires_at > now()
                     ORDER BY n.created_at DESC, n.id DESC LIMIT 1)`;
      await this.audit.record({
        actorId: user.id,
        action: 'asset.size_recheck',
        targetType: 'asset',
        targetId: created.id,
        targetLabel: `${product.name} · v${created.version}`,
        metadata: { productId: product.id, fromAssetId: asset.id, fromVersion: asset.version, version: created.version, listing: sizeOnlyRejection(asset.rejectionReason)?.listing ?? null, size: listingOf(size), evidenceSetsMoved: moved, evidenceSetsExpired: expired, by: 'vendor' },
      }, tx);
      return { asset: created, created: true, size, moved, from: { id: asset.id, version: asset.version } };
    });
    if (outcome.created) {
      try {
        await this.enqueue(outcome.asset.id, processAssetJob(
          { id: outcome.asset.id, productId: product.id, rawObjectKey: outcome.asset.rawObjectKey!, sourceFormat: outcome.asset.sourceFormat as Exclude<AssetSourceFormat, 'GENERATED'> },
          outcome.size,
        ), RECHECK_ENQUEUE_REFUSAL);
      } catch (error) {
        // Review m3: the audit log said "sent to be checked"; it also says that the check never started. Best effort: the
        // version's own FAILED status and reason are already written, and the caller gets the queue's 503 either way.
        await this.audit.record({
          actorId: user.id,
          action: 'asset.size_recheck_failed',
          targetType: 'asset',
          targetId: outcome.asset.id,
          targetLabel: `${product.name} · v${outcome.asset.version}`,
          metadata: { productId: product.id, fromAssetId: outcome.from?.id ?? null, version: outcome.asset.version, reason: 'QUEUE_UNAVAILABLE', by: 'vendor' },
        }).catch(() => undefined);
        throw error;
      }
    }
    return { ...await assetReviewResponse(outcome.asset, this.storage), created: outcome.created };
  }

  @Patch(':assetId/placement')
  @ApiOperation({ summary: 'Set the recess depth/shape of a version that waits for admin review (CV2-09a1); every other status is admin-only' })
  @ApiOkResponse({ type: AssetRecessResponse })
  async setPlacement(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('assetId', ParseUUIDPipe) assetId: string,
    @Body() dto: AssetRecessDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<AssetRecessResponse> {
    const product = await this.owned(productId, vendorId, user, req);
    const { asset } = await this.prisma.$transaction(async (tx) => {
      const edited = await editAssetRecess(tx, product.id, assetId, dto, [AssetStatus.ADMIN_REVIEW]);
      // F-02: the depth a vendor chose is on record before an admin approves it (same transaction, same before/after shape).
      await this.audit.record(
        {
          actorId: user.id,
          action: 'asset.recess_update',
          targetType: 'asset',
          targetId: assetId,
          targetLabel: `${product.name} · v${edited.asset.version}`,
          metadata: { productId: product.id, status: edited.asset.status, by: 'vendor', before: edited.before, after: { recessDepth: edited.asset.recessDepth, recessShape: edited.asset.recessShape } },
        },
        tx,
      );
      return edited;
    });
    return { id: asset.id, version: asset.version, updatedAt: asset.updatedAt.toISOString(), recessDepth: asset.recessDepth, recessShape: asset.recessShape };
  }

  /**
   * Queues the processing job. The asset row is already committed, so if the queue refuses the job the asset is failed
   * with a readable reason (the vendor sees it and uploads again) instead of waiting forever in PENDING.
   */
  private enqueue(assetId: string, job: AssetJob, text?: EnqueueRefusalText) {
    return enqueueAssetJob(this.queue, this.prisma, assetId, job, text);
  }

  /** Same product-row lock as the repair allocator; count+1 is unsafe after deletions/concurrent work. */
  private allocateVersion(productId: string, args: { data: Omit<Prisma.Asset3DUncheckedCreateInput, 'version'> }) {
    return this.prisma.$transaction(async tx => {
      if (!await lockObjectProduct(tx, productId)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
      return createAssetVersion(tx, { ...args.data, productId });
    });
  }

  private async owned(productId: string, vendorId: string, user: AuthUser, req: Request) {
    const row = await this.prisma.product.findFirst({ where: { id: productId, deletedAt: null } });
    const product = await this.tenant.assertOwned(row, vendorId, { user, resourceType: 'Product', method: req.method, path: req.originalUrl });
    // CV2-03r parity: assets_3d is OBJECT-only in the database (assets_3d_object_parent), so a write on a SURFACE answers 400.
    if (product.kind === 'SURFACE' && req.method !== 'GET') throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', field: 'kind', message: 'Surface materials do not have 3D models.' });
    if (!isObjectProduct(product)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    return product;
  }
}
