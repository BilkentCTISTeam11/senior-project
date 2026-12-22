import {
  BadRequestException,
  Body,
  type CallHandler,
  Controller,
  type ExecutionContext,
  Get,
  Injectable,
  type NestInterceptor,
  NotFoundException,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UploadedFiles,
  UseFilters,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiProduces, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CAPTURE_PHOTO_SLOTS } from '@keyif/scene-schema';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { type Request, type Response } from 'express';
import { PrivateImageErrorFilter, sendPrivateImage } from '../common/private-image.response';
import { ThrottlePerUser } from '../rate-limit/per-user-throttle';
import { CaptureEvidenceService } from './capture-evidence.service';
import { type Observable } from 'rxjs';
import { type AuthUser } from '../auth/auth.types';
import { isObjectProduct } from '../catalog/object-product';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import { framesInterceptor } from './evidence-frames.interceptor';
import { PHOTO_SET_MAX_PHOTOS, PHOTO_SET_MIN_PHOTOS, type PhotoSetView, ProductPhotoSetService } from './product-photo-set.service';

const SLOTS_DESCRIPTION = `The view of each photo, comma-separated, in the order of the files (for example "FRONT,DIAGONAL_LEFT,SIDE"). One of: ${CAPTURE_PHOTO_SLOTS.join(', ')}`;

class AppendPhotosDto {
  // Optional here so that a missing or malformed value answers PHOTO_SLOTS_INVALID (the service), not a generic validation error.
  @ApiProperty({ description: SLOTS_DESCRIPTION })
  @IsOptional()
  @IsString()
  slots?: string;
}

class CreatePhotoSetDto extends AppendPhotosDto {
  @ApiProperty({ required: false, enum: ['true', 'false'], default: 'false', description: 'Replace the product\'s photo set. Without it a product that has one answers 409 PHOTO_SET_EXISTS. Replacing cancels a model run that uses the set.' })
  @IsOptional()
  @IsIn(['true', 'false'])
  replace?: 'true' | 'false';
}

class PhotoSetPhotoResponse {
  @ApiProperty({ type: 'integer', description: 'The photo\'s number in the set, from 0; it never changes' }) index!: number;
  @ApiProperty({ type: 'string', enum: [...CAPTURE_PHOTO_SLOTS], nullable: true }) slot!: string | null;
  @ApiProperty({ type: 'integer', description: 'Pixels as stored (at most 2048 on the long side)' }) width!: number;
  @ApiProperty({ type: 'integer' }) height!: number;
}

export class PhotoSetResponse implements PhotoSetView {
  @ApiProperty({ format: 'uuid', description: 'Withdraw the set with DELETE vendor/capture-evidence/{id}' }) id!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time', description: 'When the photos are deleted at the latest; adding photos does not move it' }) expiresAt!: string;
  @ApiProperty({ type: [PhotoSetPhotoResponse] }) photos!: PhotoSetView['photos'];
  @ApiProperty({ type: 'integer', nullable: true, description: 'The number of the front photo: the first photo whose view is FRONT. It does not change when photos are added' })
  frontIndex!: number | null;
  @ApiProperty({
    type: 'array', items: { type: 'array', items: { type: 'string', enum: [...CAPTURE_PHOTO_SLOTS] } },
    description: 'The required views no photo of the set shows; each inner list is satisfied by any one of its slots. Empty for a complete set.',
  })
  missing!: PhotoSetView['missing'];
  @ApiProperty({ type: 'integer' }) maxPhotos!: number;
}

export class PhotoSetReadResponse {
  @ApiProperty({ type: PhotoSetResponse, nullable: true, description: 'The product\'s live photo set, or null' })
  photoSet!: PhotoSetResponse | null;
}

/**
 * Answers before the multipart body is read: 503 PHOTO_MODEL_UNAVAILABLE while PHOTO_MODEL_ENABLED is false, 403
 * PHOTO_MODEL_NOT_OPEN for a vendor that is not named in PHOTO_MODEL_VENDOR_IDS (the vendor the tenant guard resolved; a
 * request without one is refused the same way), and 503 PHOTO_MODEL_CONSENT_TEXT_UNRELEASED while the consent text for
 * product photos cannot be granted here.
 */
@Injectable()
export class PhotoSetWriteGateInterceptor implements NestInterceptor {
  constructor(private readonly sets: ProductPhotoSetService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const vendorId = context.switchToHttp().getRequest<{ vendorId?: unknown }>().vendorId;
    this.sets.assertAvailable('write', typeof vendorId === 'string' ? vendorId : '');
    return next.handle();
  }
}

/** Up to 12 photos in `photos`; refused with 503 while evidence storage is off. The fields are `slots` and `replace`. */
export const PhotoSetPhotosInterceptor = framesInterceptor({ field: 'photos', maxFiles: PHOTO_SET_MAX_PHOTOS, requireEvidenceStorage: true });

/** Stored photos a minute per account (a set has at most 12; the compare view and a page reloaded a few times). */
export const PHOTO_SET_PHOTOS_PER_MINUTE = 60;

const ERRORS =
  '400 FRAMES_COUNT, PHOTO_SLOTS_INVALID, IMAGE_FORMAT, IMAGE_INVALID, OBJECT_CAPTURE_CONSENT_REQUIRED/OUTDATED (the consent must be of text version 2 or later), ' +
  'MULTIPART_LIMIT; 403 PHOTO_MODEL_NOT_OPEN (the vendor is not on the list yet); 413 PAYLOAD_TOO_LARGE; 409 PHOTO_DUPLICATE, EVIDENCE_EXPIRED; ' +
  '503 PHOTO_MODEL_UNAVAILABLE, PHOTO_MODEL_CONSENT_TEXT_UNRELEASED, EVIDENCE_STORAGE_UNAVAILABLE, EVIDENCE_BUSY';

/**
 * OC-10a part 2a (spec D2): the photos a model is built from, for a product without a scan. Authorised as the evidence upload
 * (an approved vendor's member, the product the vendor's own OBJECT product). Every member of the vendor may read the set and
 * may create or replace it under their own consent; only the person who created a set may add photos to it. The JSON responses
 * hold no key, no link and no photo. One route answers a stored photo of the live set as private bytes (`GET photos/:index`,
 * D3/D8: the vendor's own users see their product photos; asked for after part 10); like reading the set, it needs no consent
 * of the reader (the consent covers the uploader's photos; the text v2 names "you and the other users of your store" as their
 * readers).
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'approved' })
@Controller('vendor/products/:productId/photo-set')
export class VendorProductPhotoSetController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly sets: ProductPhotoSetService,
    // OC-10a D3/D8 (asked for after part 10): the one reader of a stored product photo. Required by Nest DI.
    private readonly evidence: CaptureEvidenceService,
  ) {}

  @Get('photos/:index')
  // Errors of this route (thrown here, by a pipe, a guard or the throttle) are private no-store and carry no ETag either.
  @UseFilters(PrivateImageErrorFilter)
  @Throttle({ default: { limit: 2 * PHOTO_SET_PHOTOS_PER_MINUTE, ttl: 60_000 } })
  @ThrottlePerUser(PHOTO_SET_PHOTOS_PER_MINUTE, 60_000)
  @ApiProduces('image/jpeg')
  @ApiOperation({
    summary:
      'One stored photo of the product\'s LIVE photo set, as JPEG bytes through the API (never a storage link), to the users of the vendor that owns the product ' +
      '(the readers the consent text names). `Cache-Control: private, no-store`, no ETag, on errors too. Same locks as reading the set: 503 PHOTO_MODEL_UNAVAILABLE; ' +
      '403 PHOTO_MODEL_NOT_OPEN (the vendor is not on the list yet); 404 when the product has no live set, the index is outside it, or the set ended while it was read; ' +
      '400 when the index is not a number; 503 EVIDENCE_STORAGE_UNAVAILABLE; 429 above 60 a minute per account.',
  })
  @ApiOkResponse({ description: 'The stored photo (JPEG, at most 2048 px on the long side)', content: { 'image/jpeg': { schema: { type: 'string', format: 'binary' } } } })
  async photo(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('index', ParseIntPipe) index: number,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    this.sets.assertAvailable('read', vendorId);
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    // The product's own live PRODUCT_PHOTOS set (never a scan's frames, never another product's); `readFrame` checks the
    // frame against its record and the set's liveness before and after the read.
    const set = await this.sets.liveSetOfProduct(product.id);
    if (!set) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    sendPrivateImage(res, await this.evidence.readFrame(set.id, index));
  }

  @Get()
  @ApiOperation({ summary: 'The product\'s photo set: each photo\'s number, view and size, and the required views still missing. `photoSet` is null when there is none. 503 PHOTO_MODEL_UNAVAILABLE; 403 PHOTO_MODEL_NOT_OPEN (the vendor is not on the list yet)' })
  @ApiOkResponse({ type: PhotoSetReadResponse })
  async read(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<PhotoSetReadResponse> {
    this.sets.assertAvailable('read', vendorId);
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    return { photoSet: await this.sets.view(product.id) };
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseInterceptors(PhotoSetWriteGateInterceptor, PhotoSetPhotosInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['slots', 'photos'],
      properties: {
        slots: { type: 'string', description: SLOTS_DESCRIPTION },
        replace: { type: 'string', enum: ['true', 'false'], default: 'false' },
        photos: { type: 'array', minItems: PHOTO_SET_MIN_PHOTOS, maxItems: PHOTO_SET_MAX_PHOTOS, items: { type: 'string', format: 'binary' } },
      },
    },
  })
  @ApiOperation({
    summary:
      `Create the product's photo set from ${PHOTO_SET_MIN_PHOTOS}–${PHOTO_SET_MAX_PHOTOS} photos (baseline JPEG, each ≤ 2 MB and ≤ 25 megapixels; kept at 2048 px on the long side and at most 2 MB), ` +
      'each with its view; a front, a diagonal and a side view are required. Needs the caller\'s OBJECT_CAPTURE consent of text version 2 or later. ' +
      `${ERRORS}; 400 PHOTO_SLOTS_MISSING; 409 PHOTO_SET_EXISTS (send replace=true to replace it; the present set stays until the new one is stored), ` +
      'PHOTO_MODEL_IN_REVIEW (a model built from the present set is being reviewed)',
  })
  @ApiCreatedResponse({ type: PhotoSetResponse })
  async create(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: CreatePhotoSetDto,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<PhotoSetResponse> {
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    return this.sets.create({
      vendorId, productId: product.id, userId: user.id, slots: dto.slots, replace: dto.replace === 'true',
      photos: (files ?? []).map((file) => file.buffer),
    });
  }

  @Post('photos')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseInterceptors(PhotoSetWriteGateInterceptor, PhotoSetPhotosInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['slots', 'photos'],
      properties: {
        slots: { type: 'string', description: SLOTS_DESCRIPTION },
        photos: { type: 'array', minItems: 1, maxItems: PHOTO_SET_MAX_PHOTOS, items: { type: 'string', format: 'binary' } },
      },
    },
  })
  @ApiOperation({
    summary:
      `Add photos behind the last one of the product's photo set, up to ${PHOTO_SET_MAX_PHOTOS} in the set; the photos already there keep their numbers. ` +
      `Only the person who created the set may add to it. When a model run uses the set and is idle, the photos are a round of that run (PHOTOS_ADDED: ` +
      `one new version, counted against the product's rounds). ${ERRORS}; 503 PHOTO_MODEL_PAUSED (a run would take the photos and new rounds are paused); ` +
      '403 PHOTO_SET_NOT_UPLOADER; 404 PHOTO_SET_NOT_FOUND; 409 PHOTO_SET_FULL, PHOTO_SET_BUSY, PHOTO_MODEL_WORKING (a model is being built from the set, or a round is queued), ' +
      'PHOTO_MODEL_CAP_REACHED (details.reason ROUNDS | SPEND, details.options ACCEPT_EXISTING, ASK_TEAM), PHOTO_MODEL_RUN_ENDING (the run\'s files are about to be deleted), ' +
      'PHOTO_MODEL_IN_REVIEW (a model of the run waits for an admin)',
  })
  @ApiCreatedResponse({ type: PhotoSetResponse })
  async append(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: AppendPhotosDto,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<PhotoSetResponse> {
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    return this.sets.append({ vendorId, productId: product.id, userId: user.id, slots: dto.slots, photos: (files ?? []).map((file) => file.buffer) });
  }

  /** The guards of the evidence upload: owned (a cross-tenant attempt is logged), not deleted, OBJECT (a SURFACE answers 400 as there). */
  private async ownedObjectProduct(vendorId: string, productId: string, user: AuthUser, req: Request) {
    const row = await this.prisma.product.findFirst({ where: { id: productId, deletedAt: null } });
    const product = await this.tenant.assertOwned(row, vendorId, { user, resourceType: 'Product', method: req.method, path: req.originalUrl });
    if (product.kind === 'SURFACE') throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', field: 'kind', message: 'Surface materials do not have 3D models.' });
    if (!isObjectProduct(product)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    return product;
  }
}
