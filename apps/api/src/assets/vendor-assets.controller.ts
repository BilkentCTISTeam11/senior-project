import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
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
import { AssetSourceFormat, AssetStatus, AssetTier, type Prisma, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CaptureJudgeService } from '../capture-ai/capture-judge.service';
import { reviewManifestEntries } from '../storage/review-keys';
import { StorageService } from '../storage/storage.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';

import { CAPTURE_FACTS_MAX_CHARS, parseCaptureFacts } from './capture-facts';
import { closedSideReview } from './closed-side-review';
import { createAssetVersion, enqueueAssetJob, MAX_RAW_UPLOAD, processAssetJob, putRawModel, rawModelFormat } from './asset-intake';
import { detectFormat } from './detect-format';
import { assertDrapePreserved, assertNotDrapeProduct, assertRecessPromotable, editAssetRecess, lockObjectProduct, PromotionTargetError, RecessMetadataError, setCurrent } from './object-promotion';
import { AssetRecessDto, AssetRecessResponse } from './recess-metadata.dto';

const jsonObject = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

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
  asset: { status: string; repairSourceAssetId?: string | null; repairMetadata?: unknown; reviewedAt?: Date | null },
  hasChild: boolean,
): RepairFollowState | null {
  if (asset.repairSourceAssetId) return null;
  if (hasChild) return 'CHILD';
  if (asset.status !== AssetStatus.REJECTED) return null;
  // An admin's rejection is final, whatever a check was doing.
  return !asset.reviewedAt && jsonObject(asset.repairMetadata)?.sizeCheck === 'RUNNING' ? 'CHECKING' : 'NONE';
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
        ...(reviews ? { aiReview: reviews.get(asset.id) ?? null } : {}),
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
    captureFacts: { type: 'string', description: 'Optional (OC-07 07e): JSON {schemaVersion:1, userCompletedScanPass, shotsTaken, scanPasses, completedScanPasses} from the phone. Absent = unknown.' },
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
    return {
      ...await assetReviewResponse(asset, this.storage), repairedAssetId: child?.id ?? null, repairedAssetStatus: child?.status ?? null,
      repair: repairFollowState(asset, !!child),
      ...(reviews ? { aiReview: reviews.get(asset.id) ?? null } : {}),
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
  private enqueue(assetId: string, job: AssetJob) {
    return enqueueAssetJob(this.queue, this.prisma, assetId, job);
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
