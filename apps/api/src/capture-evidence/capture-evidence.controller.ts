import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiCreatedResponse, ApiNoContentResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { IsInt, IsUUID, Max, Min } from 'class-validator';
import { type Request } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { isObjectProduct } from '../catalog/object-product';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import { CaptureEvidenceService } from './capture-evidence.service';
import { EvidenceFramesInterceptor } from './evidence-frames.interceptor';

class UploadEvidenceDto {
  @ApiProperty({ format: 'uuid', description: 'The root scan (Tier 3 upload) the photos belong to' })
  @IsUUID()
  assetId!: string;

  @ApiProperty({ type: 'integer', description: 'OBJECT_CAPTURE consent text version the vendor accepted (GET /users/me objectCaptureConsent)' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  consentVersion!: number;
}

export class EvidenceUploadResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: 'integer', description: 'Number of photos kept' }) frames!: number;
  @ApiProperty({ format: 'date-time', description: 'When the photos are deleted at the latest' }) expiresAt!: string;
}

/**
 * OC-05 §4: up to 12 photos beside a scan, stored downsized and without metadata in a private bucket, deleted on approval or
 * after 30 days. The response holds no key and no link; no endpoint of this item returns photos.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'approved' })
@Controller('vendor/products/:productId/capture-evidence')
export class VendorCaptureEvidenceController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly evidence: CaptureEvidenceService,
  ) {}

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseInterceptors(EvidenceFramesInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['assetId', 'consentVersion', 'frames'],
      properties: {
        assetId: { type: 'string', format: 'uuid' },
        consentVersion: { type: 'integer' },
        frames: { type: 'array', maxItems: 12, items: { type: 'string', format: 'binary' } },
      },
    },
  })
  @ApiOperation({
    summary:
      'Keep 1–12 photos (baseline JPEG, each ≤ 2 MB and ≤ 25 megapixels) beside a scan. 400 FRAMES_COUNT, IMAGE_FORMAT, IMAGE_INVALID, ' +
      'EVIDENCE_ASSET_INVALID, OBJECT_CAPTURE_CONSENT_REQUIRED/OUTDATED, MULTIPART_LIMIT; 413 PAYLOAD_TOO_LARGE; 409 EVIDENCE_ASSET_APPROVED, ' +
      'EVIDENCE_LIMIT (20 sets per product); 503 EVIDENCE_STORAGE_UNAVAILABLE',
  })
  @ApiCreatedResponse({ type: EvidenceUploadResponse })
  async upload(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: UploadEvidenceDto,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<EvidenceUploadResponse> {
    // The guards of the asset upload: owned, not deleted, OBJECT (a SURFACE answers 400 as there).
    const row = await this.prisma.product.findFirst({ where: { id: productId, deletedAt: null } });
    const product = await this.tenant.assertOwned(row, vendorId, { user, resourceType: 'Product', method: req.method, path: req.originalUrl });
    if (product.kind === 'SURFACE') throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', field: 'kind', message: 'Surface materials do not have 3D models.' });
    if (!isObjectProduct(product)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    return this.evidence.upload({
      vendorId,
      productId: product.id,
      assetId: dto.assetId,
      userId: user.id,
      consentVersion: dto.consentVersion,
      frames: (files ?? []).map((file) => file.buffer),
    });
  }
}

/**
 * OC-05 §4: a vendor can always remove their photos: suspended or rejected vendors too, and for a deleted product. Looked up by
 * (id, vendor) only.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'any' })
@Controller('vendor/capture-evidence')
export class VendorCaptureEvidenceWithdrawController {
  constructor(private readonly evidence: CaptureEvidenceService) {}

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Withdraw a photo set: it is deleted with the next sweep and unreadable at once. Repeating is 204; another vendor’s set is 404.' })
  @ApiNoContentResponse()
  async withdraw(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.evidence.withdrawByVendor(vendorId, id);
  }
}
