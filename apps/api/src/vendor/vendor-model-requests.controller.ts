import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { type Request } from 'express';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { type AuthUser } from '../auth/auth.types';
import { withVendorLock } from '../billing/vendor-scan-credits.service';
import { isObjectProduct } from '../catalog/object-product';
import { isCommerceSerializationConflict } from '../commerce/payments/payment-transactions';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { ModelRequestStatus, type Prisma, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';

export const MODEL_REQUEST_MIN_PHOTOS = 2;
export const MODEL_REQUEST_MAX_PHOTOS = 10;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
/** Requests that are still alive; a rejected request frees its slot and does not block a new one. */
const OPEN: ModelRequestStatus[] = [ModelRequestStatus.SUBMITTED, ModelRequestStatus.IN_PROGRESS];

class CreateModelRequestDto {
  @ApiProperty({ description: 'Product the model is for' })
  @IsUUID()
  productId!: string;

  @ApiPropertyOptional({ maxLength: 1000, description: 'Anything the modeller should know (materials, finish, scale reference)' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

interface StoredPhoto {
  key: string;
  url: string;
}

/** Start of the current quota period (calendar month, UTC). */
function periodStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * V31 3D Destek ve AR [FR-AST-04]: a vendor asks the Renoda team for a Tier 1 model from 2–10 reference
 * photos. Requests are limited by the plan's model quota per calendar month; the team works the queue
 * through the admin endpoints.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'approved' })
@Controller('vendor/model-requests')
export class VendorModelRequestsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly tenant: TenantService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'My model requests (newest first) with the remaining quota' })
  async list(@VendorId() vendorId: string) {
    const [requests, quota] = await Promise.all([
      this.prisma.modelRequest.findMany({
        where: { vendorId, product: { kind: 'OBJECT' } },
        orderBy: { createdAt: 'desc' },
        include: { product: { select: { id: true, name: true, slug: true } } },
      }),
      this.quota(vendorId),
    ]);
    return { items: requests, quota };
  }

  @Get(':id')
  @ApiOperation({ summary: 'One request with its photos' })
  async one(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Req() req: Request) {
    const row = await this.prisma.modelRequest.findUnique({
      where: { id },
      include: { product: { select: { id: true, name: true, slug: true, kind: true } } },
    });
    const owned = await this.tenant.assertOwned(row, vendorId, { user, resourceType: 'ModelRequest', method: req.method, path: req.originalUrl });
    if (!isObjectProduct(owned.product)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    const { kind: _kind, ...product } = owned.product;
    return { ...owned, product };
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseInterceptors(FilesInterceptor('photos', MODEL_REQUEST_MAX_PHOTOS, { limits: { fileSize: MAX_PHOTO_BYTES, files: MODEL_REQUEST_MAX_PHOTOS } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['productId', 'photos'],
      properties: {
        productId: { type: 'string', format: 'uuid' },
        note: { type: 'string' },
        photos: { type: 'array', items: { type: 'string', format: 'binary' } },
      },
    },
  })
  @ApiOperation({ summary: 'Open a Tier 1 model request with 2–10 reference photos' })
  async create(
    @VendorId() vendorId: string,
    @Body() dto: CreateModelRequestDto,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const product = await this.tenant.assertOwned(
      await this.prisma.product.findFirst({ where: { id: dto.productId, deletedAt: null } }),
      vendorId,
      { user, resourceType: 'Product', method: req.method, path: req.originalUrl },
    );
    // model_requests_object_parent: a SURFACE has no 3D model to request, so it is a 400 here, never a database error.
    if (product.kind === 'SURFACE')
      throw new BadRequestException({ code: 'PRODUCT_KIND_UNSUPPORTED', field: 'productId', message: 'Surface materials do not have 3D models.' });
    if (!isObjectProduct(product)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    const photos = files ?? [];
    if (photos.length < MODEL_REQUEST_MIN_PHOTOS || photos.length > MODEL_REQUEST_MAX_PHOTOS) {
      throw new BadRequestException({ code: 'PHOTOS_COUNT', message: `Attach ${MODEL_REQUEST_MIN_PHOTOS}–${MODEL_REQUEST_MAX_PHOTOS} reference photos.` });
    }
    // Asked before the upload, so a refused request stores nothing; the answer that counts is the one under the lock below.
    await this.assertAllowed(vendorId, product.id, this.prisma);

    const id = randomUUID();
    const stored: StoredPhoto[] = [];
    // GENEL-13: checked again under the store's lock, held to commit, so requests sent at once cannot share the last free place.
    const open = () =>
      withVendorLock(this.prisma, vendorId, this.prisma, async (tx) => {
        await this.assertAllowed(vendorId, product.id, tx);
        return tx.modelRequest.create({
          data: {
            id,
            vendorId,
            productId: product.id,
            note: dto.note?.trim() ?? '',
            photos: stored as unknown as object,
          },
          include: { product: { select: { id: true, name: true, slug: true } } },
        });
      });
    try {
      for (const file of photos) {
        try {
          const data = await sharp(file.buffer, { failOn: 'error' })
            .rotate()
            .resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true })
            .jpeg({ quality: 88, mozjpeg: true })
            .toBuffer();
          const key = this.storage.newKey(`products/${product.id}/model-requests`, 'jpg');
          stored.push({ key, url: await this.storage.put(key, data, 'image/jpeg') });
        } catch {
          throw new BadRequestException({ code: 'IMAGE_INVALID', message: `${file.originalname} is not a valid image.` });
        }
      }
      return await open().catch((err: unknown) => {
        // A photo model start locks the product first; when the two cross, Postgres ends one of them. Nothing was written: once more.
        if (!isCommerceSerializationConflict(err)) throw err;
        return open();
      });
    } catch (err) {
      // An answer can be lost after the commit: the photos of a saved request stay. Unsure means keep.
      const saved = !(err instanceof HttpException) && (await this.prisma.modelRequest.count({ where: { id } }).catch(() => 1)) > 0;
      if (!saved) await Promise.all(stored.map(({ key }) => this.storage.delete(key)));
      throw err;
    }
  }

  /** One open request per product, and the plan's requests per month. */
  private async assertAllowed(vendorId: string, productId: string, db: Prisma.TransactionClient): Promise<void> {
    const open = await db.modelRequest.count({ where: { productId, status: { in: OPEN } } });
    if (open > 0) {
      throw new ConflictException({ code: 'REQUEST_OPEN', message: 'This product already has an open model request.' });
    }
    const quota = await this.quota(vendorId, db);
    if (quota.remaining !== null && quota.remaining <= 0) {
      throw new ForbiddenException({
        code: 'QUOTA_EXCEEDED',
        action: 'model.request',
        used: quota.used,
        limit: quota.limit,
        message: 'Your plan has no model requests left this month.',
      });
    }
  }

  /** limit null = unlimited; rejected requests do not count against the period. */
  private async quota(
    vendorId: string,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<{ used: number; limit: number | null; remaining: number | null; periodStart: Date }> {
    const start = periodStart();
    const [vendor, used] = await Promise.all([
      db.vendorProfile.findUniqueOrThrow({ where: { id: vendorId }, select: { plan: { select: { modelQuota: true } } } }),
      db.modelRequest.count({
        where: { vendorId, createdAt: { gte: start }, status: { not: ModelRequestStatus.REJECTED } },
      }),
    ]);
    const limit = vendor.plan.modelQuota;
    return { used, limit, remaining: limit === null ? null : Math.max(0, limit - used), periodStart: start };
  }
}
