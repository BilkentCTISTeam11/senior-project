import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  ServiceUnavailableException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ASSET_JOB_OPTIONS, ASSET_QUEUE, type AssetJob } from '@keyif/jobs';
import { type Queue } from 'bullmq';
import { IsBoolean, IsOptional } from 'class-validator';
import { type Request } from 'express';
import { extname } from 'node:path';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { AppConfigService } from '../config/app-config.service';
import { AssetSourceFormat, AssetStatus, AssetTier, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';

const MAX_RAW_UPLOAD = 60 * 1024 * 1024; // raw scans can be large before conversion; CON-06 applies to the output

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
  ) {}

  @Get()
  @ApiOperation({ summary: 'All asset versions of a listing, newest first, with processing status' })
  async list(@VendorId() vendorId: string, @Param('productId', ParseUUIDPipe) productId: string, @CurrentUser() user: AuthUser, @Req() req: Request) {
    const product = await this.owned(productId, vendorId, user, req);
    const assets = await this.prisma.asset3D.findMany({ where: { productId: product.id }, orderBy: { createdAt: 'desc' } });
    return { budget: this.config.assetBudget, assets };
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
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach the model in the "file" field.' });
    const format = detectFormat(file.buffer, file.originalname);
    if (!format) {
      throw new BadRequestException({
        code: 'ASSET_FORMAT',
        message: 'Unsupported file. Upload a .glb, .gltf (embedded), .obj, .fbx or .usdz exported from your scanning app.',
      });
    }

    const version = (await this.prisma.asset3D.count({ where: { productId: product.id } })) + 1;
    const rawKey = this.storage.newKey(`products/${product.id}/raw`, format.toLowerCase());
    await this.storage.put(rawKey, file.buffer, file.mimetype || 'application/octet-stream', 'private, max-age=0');

    const asset = await this.prisma.asset3D.create({
      data: {
        productId: product.id,
        tier: AssetTier.TIER3_VENDOR_SCAN,
        sourceFormat: format,
        rawObjectKey: rawKey,
        status: AssetStatus.PENDING,
        version,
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
    const version = (await this.prisma.asset3D.count({ where: { productId: product.id } })) + 1;
    const photo = dto.usePhoto === false ? null : await this.prisma.productImage.findFirst({ where: { productId: product.id }, orderBy: { sortOrder: 'asc' } });
    const asset = await this.prisma.asset3D.create({
      data: { productId: product.id, tier: AssetTier.TIER2_PARAMETRIC, sourceFormat: AssetSourceFormat.GENERATED, status: AssetStatus.PENDING, version },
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
    return asset;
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
    const asset = await this.prisma.asset3D.findFirst({ where: { id: assetId, productId: product.id, status: AssetStatus.VALIDATED } });
    if (!asset) throw new BadRequestException({ code: 'ASSET_NOT_VALIDATED', message: 'Only a validated version can be made current.' });
    await this.prisma.$transaction([
      this.prisma.asset3D.updateMany({ where: { productId: product.id }, data: { isCurrent: false } }),
      this.prisma.asset3D.update({ where: { id: asset.id }, data: { isCurrent: true } }),
    ]);
    return { ...asset, isCurrent: true };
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

  private async owned(productId: string, vendorId: string, user: AuthUser, req: Request) {
    const row = await this.prisma.product.findFirst({ where: { id: productId, deletedAt: null } });
    return this.tenant.assertOwned(row, vendorId, { user, resourceType: 'Product', method: req.method, path: req.originalUrl });
  }
}
