import { applyDecorators, BadRequestException, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Post, StreamableFile, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiProduces, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly, Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { CommerceClaimEvidenceSide, Role } from '../generated/prisma/client';
import { VendorScoped } from '../tenancy/tenant.guard';
import { ClaimEvidenceService } from './claim-evidence.service';
import { MAX_ORDER_PHOTO_INPUT, MAX_ORDER_PHOTOS } from './order-photos';

class ClaimEvidencePhotoResponse {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
}

class ClaimEvidenceBatchResponse {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ enum: CommerceClaimEvidenceSide, enumName: 'CommerceClaimEvidenceSide' }) side!: CommerceClaimEvidenceSide;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ type: [ClaimEvidencePhotoResponse] }) photos!: ClaimEvidencePhotoResponse[];
}

class ClaimEvidenceResponse {
  @ApiProperty({ type: String, format: 'uuid' }) claimId!: string;
  @ApiProperty({ type: Boolean }) canUpload!: boolean;
  @ApiProperty({ type: [ClaimEvidenceBatchResponse] }) batches!: ClaimEvidenceBatchResponse[];
}

const UploadEvidence = applyDecorators(
  Post(),
  Throttle({ default: { limit: 8, ttl: 60_000 } }),
  UseInterceptors(FilesInterceptor('photos', MAX_ORDER_PHOTOS, {
    limits: { files: MAX_ORDER_PHOTOS, fileSize: MAX_ORDER_PHOTO_INPUT, fields: 0, parts: MAX_ORDER_PHOTOS + 1 },
  })),
  ApiConsumes('multipart/form-data'),
  ApiHeader({ name: 'Idempotency-Key', required: true }),
  ApiBody({ schema: { type: 'object', required: ['photos'], properties: {
    photos: { type: 'array', minItems: 1, maxItems: MAX_ORDER_PHOTOS, items: { type: 'string', format: 'binary' } },
  } } }),
  Header('Cache-Control', 'private, no-store'),
  ApiCreatedResponse({ type: ClaimEvidenceBatchResponse }),
);
const ReadEvidence = applyDecorators(Get(), Header('Cache-Control', 'private, no-store'), ApiOkResponse({ type: ClaimEvidenceResponse }));
const ReadPhoto = applyDecorators(Get('photos/:photoId'), Header('Cache-Control', 'private, no-store'),
  Header('X-Content-Type-Options', 'nosniff'), ApiProduces('image/jpeg'), ApiOkResponse({ schema: { type: 'string', format: 'binary' } }));

function requiredKey(key: string | undefined) {
  if (!key || !/^[A-Za-z0-9._:-]{16,128}$/.test(key)) throw new BadRequestException({ code: 'COMMERCE_IDEMPOTENCY_KEY_INVALID' });
  return key;
}

@ApiTags('commerce')
@ApiBearerAuth()
@CustomerOnly()
@Controller('commerce/orders/:orderId/claims/:claimId/evidence')
export class BuyerClaimEvidenceController {
  constructor(private readonly claims: ClaimEvidenceService) {}

  @UploadEvidence
  upload(@CurrentUser() user: AuthUser, @Param('orderId', ParseUUIDPipe) orderId: string, @Param('claimId', ParseUUIDPipe) claimId: string,
    @Headers('idempotency-key') key: string | undefined, @UploadedFiles() files: Express.Multer.File[] | undefined) {
    return this.claims.upload({ orderId, claimId }, { buyerId: user.id }, requiredKey(key), files ?? []);
  }

  @ReadEvidence
  read(@CurrentUser() user: AuthUser, @Param('orderId', ParseUUIDPipe) orderId: string, @Param('claimId', ParseUUIDPipe) claimId: string) {
    return this.claims.evidence({ orderId, claimId }, { buyerId: user.id });
  }

  @ReadPhoto
  async photo(@CurrentUser() user: AuthUser, @Param('orderId', ParseUUIDPipe) orderId: string, @Param('claimId', ParseUUIDPipe) claimId: string,
    @Param('photoId', ParseUUIDPipe) photoId: string) {
    return new StreamableFile(await this.claims.image({ orderId, claimId }, { buyerId: user.id }, photoId), { type: 'image/jpeg' });
  }
}

@ApiTags('commerce')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft', ownerOnly: true })
@Controller('vendor/commerce/orders/:orderId/claims/:claimId/evidence')
export class VendorClaimEvidenceController {
  constructor(private readonly claims: ClaimEvidenceService) {}

  @UploadEvidence
  @VendorScoped({ access: 'approved', ownerOnly: true })
  upload(@VendorId() vendorId: string, @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string, @Param('claimId', ParseUUIDPipe) claimId: string,
    @Headers('idempotency-key') key: string | undefined, @UploadedFiles() files: Express.Multer.File[] | undefined) {
    return this.claims.upload({ orderId, claimId }, { vendorId, ownerId: user.id }, requiredKey(key), files ?? []);
  }

  @ReadEvidence
  read(@VendorId() vendorId: string, @Param('orderId', ParseUUIDPipe) orderId: string, @Param('claimId', ParseUUIDPipe) claimId: string) {
    return this.claims.evidence({ orderId, claimId }, { vendorId });
  }

  @ReadPhoto
  async photo(@VendorId() vendorId: string, @Param('orderId', ParseUUIDPipe) orderId: string, @Param('claimId', ParseUUIDPipe) claimId: string,
    @Param('photoId', ParseUUIDPipe) photoId: string) {
    return new StreamableFile(await this.claims.image({ orderId, claimId }, { vendorId }, photoId), { type: 'image/jpeg' });
  }
}
