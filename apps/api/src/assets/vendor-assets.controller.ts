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
  ServiceUnavailableException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ASSET_JOB_OPTIONS, ASSET_QUEUE, type AssetJob } from '@keyif/jobs';
import { type Queue } from 'bullmq';
import { IsBoolean, IsOptional } from 'class-validator';
import { type Request } from 'express';
import { extname } from 'node:path';
import { type AuthUser } from '../auth/auth.types';
import { isObjectProduct } from '../catalog/object-product';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { AuditService } from '../audit/audit.service';
import { AppConfigService } from '../config/app-config.service';
import { AssetSourceFormat, AssetStatus, AssetTier, type Prisma, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';

import { assertDrapePreserved, assertNotDrapeProduct, assertRecessPromotable, editAssetRecess, lockObjectProduct, PromotionTargetError, RecessMetadataError, setCurrent } from './object-promotion';
import { AssetRecessDto, AssetRecessResponse } from './recess-metadata.dto';

const MAX_RAW_UPLOAD = 60 * 1024 * 1024; // raw scans can be large before conversion; CON-06 applies to the output

const REVIEW_VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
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
    const manifest = jsonObject(metadata[phase]);
    if (!manifest || manifest.schemaVersion !== 1 || manifest.phase !== phase || !Array.isArray(manifest.entries) || manifest.entries.length !== 6) continue;
    const expectedId = phase === 'before' ? asset.repairSourceAssetId ?? asset.id : asset.id;
    if (manifest.assetId !== expectedId || !/^[a-f0-9]{64}$/.test(String(manifest.inputHash))) continue;
    const entries: unknown[] = manifest.entries;
    const ordered = REVIEW_VIEWS.map(view => entries.find(entry => jsonObject(entry)?.view === view));
    if (ordered.some((value) => {
      const entry = jsonObject(value);
      return !entry || entry.width !== 256 || entry.height !== 256 || entry.contentType !== 'image/png'
        || !/^[a-f0-9]{64}$/.test(String(entry.sha256))
        || entry.objectKey !== `review/scan-repair/${expectedId}/${phase}/${entry.sha256}-${entry.view}.png`;
    })) continue;
    try {
      previews[phase] = await Promise.all(ordered.map(async value => {
        const entry = jsonObject(value)!;
        return { view: entry.view, width: 256, height: 256, contentType: 'image/png', url: await storage.presignReviewGet(entry.objectKey as string, 300) };
      }));
    } catch { /* Missing private review storage never exposes public fallback links. */ }
  }
  const analysis = jsonObject(metadata.analysis);
  return {
    sourceAssetId: asset.repairSourceAssetId ?? asset.id,
    state: typeof metadata.state === 'string' ? metadata.state : null,
    analysis: analysis ? { openBase: analysis.openBase, strategy: analysis.strategy, skipReasons: analysis.skipReasons, boundaryEdgeCount: analysis.boundaryEdgeCount, nonManifoldEdgeCount: analysis.nonManifoldEdgeCount } : null,
    previews,
  };
}

export async function assetReviewResponse<T extends { id: string; repairMetadata?: unknown; repairSourceAssetId?: string | null }>(asset: T, storage: Pick<StorageService, 'presignReviewGet'>) {
  const { repairMetadata: _internal, ...row } = asset;
  const review = await repairReviewMetadata(asset, storage);
  return { ...row, ...(review ? { repairReview: review } : {}) };
}

class ParametricDto {
  @ApiProperty({ required: false, default: true, description: 'Texture the front face with the first product photo' })
  @IsOptional()
  @IsBoolean()
  usePhoto?: boolean;
}

/** Content sniffing (NFR-SEC-04): the declared extension is only a hint. */
export function detectFormat(buffer: Buffer, filename: string): AssetSourceFormat | null {
  const head = buffer.subarray(0, 32);
  if (head.length >= 4 && head.toString('ascii', 0, 4) === 'glTF') return AssetSourceFormat.GLB;
  if (head.toString('ascii', 0, 18) === 'Kaydara FBX Binary') return AssetSourceFormat.FBX;
  // Check binary ZIP before text: an OBJ-looking line can occur inside an arbitrary ZIP.
  if (head[0] === 0x50 && head[1] === 0x4b) {
    if (buffer.length < 30 || !head.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) || buffer.readUInt16LE(8) !== 0) return null;
    const nameLength = buffer.readUInt16LE(26);
    if (!nameLength || buffer.length < 30 + nameLength) return null;
    const firstName = buffer.toString('utf8', 30, 30 + nameLength);
    return /\.(usdc|usda|usd)$/i.test(firstName) ? AssetSourceFormat.USDZ : null;
  }
  if (extname(filename).toLowerCase() === '.usdz') return null;
  const text = buffer.subarray(0, 4096).toString('utf8');
  if (/^\s*\{/.test(text) && /"asset"\s*:/.test(text)) return AssetSourceFormat.GLTF;
  if (/^(#|v\s|vn\s|vt\s|f\s|o\s|g\s|mtllib\s|usemtl\s)/m.test(text)) return AssetSourceFormat.OBJ;
  if (/; FBX \d/.test(text)) return AssetSourceFormat.FBX;
  const ext = extname(filename).toLowerCase();
  return ({ '.glb': AssetSourceFormat.GLB, '.gltf': AssetSourceFormat.GLTF, '.obj': AssetSourceFormat.OBJ, '.fbx': AssetSourceFormat.FBX } as Record<string, AssetSourceFormat>)[ext] ?? null;
}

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
  ) {}

  @Get()
  @ApiOperation({ summary: 'All asset versions of a listing, newest first, with processing status' })
  async list(@VendorId() vendorId: string, @Param('productId', ParseUUIDPipe) productId: string, @CurrentUser() user: AuthUser, @Req() req: Request) {
    const product = await this.owned(productId, vendorId, user, req);
    const assets = await this.prisma.asset3D.findMany({ where: { productId: product.id }, orderBy: { createdAt: 'desc' } });
    return { budget: this.config.assetBudget, assets: await Promise.all(assets.map(async asset => ({
      ...await assetReviewResponse(asset, this.storage),
      repairedAssetId: assets.find(child => child.repairSourceAssetId === asset.id)?.id ?? null,
      repairedAssetStatus: assets.find(child => child.repairSourceAssetId === asset.id)?.status ?? null,
    }))) };
  }

  @Post('upload')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_RAW_UPLOAD, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'Upload a GLB / glTF / OBJ / FBX / USDZ scan (Tier 3); returns 202 with the pending asset (FR-AST-01/02)' })
  async upload(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const product = await this.owned(productId, vendorId, user, req);
    await assertNotDrapeProduct(this.prisma, product.id);
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach the model in the "file" field.' });
    const format = detectFormat(file.buffer, file.originalname);
    if (!format) {
      throw new BadRequestException({
        code: 'ASSET_FORMAT',
        message: 'Unsupported file. Upload a .glb, .gltf (embedded), .obj, .fbx or .usdz exported from your scanning app.',
      });
    }

    const rawKey = this.storage.newKey(`products/${product.id}/raw`, format.toLowerCase());
    await this.storage.put(rawKey, file.buffer, file.mimetype || 'application/octet-stream', 'private, max-age=0');

    const asset = await this.allocateVersion(product.id, {
      data: {
        productId: product.id,
        tier: AssetTier.TIER3_VENDOR_SCAN,
        sourceFormat: format,
        rawObjectKey: rawKey,
        status: AssetStatus.PENDING,
        fileSize: file.size,
      },
    });

    await this.enqueue(asset.id, {
      type: 'process-asset',
      assetId: asset.id,
      productId: product.id,
      rawObjectKey: rawKey,
      sourceFormat: format as Exclude<AssetSourceFormat, 'GENERATED'>,
      declared: { width: product.width, depth: product.depth, height: product.height },
    });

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
    return { ...await assetReviewResponse(asset, this.storage), repairedAssetId: child?.id ?? null, repairedAssetStatus: child?.status ?? null };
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
  private async enqueue(assetId: string, job: AssetJob) {
    try {
      await this.queue.add(job.type, job, { ...ASSET_JOB_OPTIONS, jobId: `asset-${assetId}` });
    } catch {
      await this.prisma.asset3D.updateMany({
        where: { id: assetId, status: AssetStatus.PENDING },
        data: { status: AssetStatus.FAILED, rejectionReason: 'Kuyruğa eklenemedi; dosyayı yeniden yükleyin.' },
      });
      throw new ServiceUnavailableException({ code: 'QUEUE_UNAVAILABLE', message: 'The 3D queue is unavailable; upload the file again later.' });
    }
  }

  /** Same product-row lock as the repair allocator; count+1 is unsafe after deletions/concurrent work. */
  private allocateVersion(productId: string, args: { data: Omit<Prisma.Asset3DUncheckedCreateInput, 'version'> }) {
    return this.prisma.$transaction(async tx => {
      if (!await lockObjectProduct(tx, productId)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
      const maximum = await tx.asset3D.aggregate({ where: { productId }, _max: { version: true } });
      return tx.asset3D.create({ data: { ...args.data, version: (maximum._max.version ?? 0) + 1 } });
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
