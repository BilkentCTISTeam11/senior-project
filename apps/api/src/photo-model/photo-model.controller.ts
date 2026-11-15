import {
  BadRequestException, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Req, Res, UseFilters,
} from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiProduces, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Request, type Response } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { isObjectProduct } from '../catalog/object-product';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { PrivateImageErrorFilter, sendPrivateImage, sendPrivateModel } from '../common/private-image.response';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ThrottlePerUser } from '../rate-limit/per-user-throttle';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import { PhotoModelService } from './photo-model.service';
import { PHOTO_MODEL_VIEWS, type PhotoModelView } from './storage-keys';
import {
  VENDOR_CHECK_ACTIONS, VENDOR_RUN_REASONS, VENDOR_RUN_STATUSES, VENDOR_RUN_STEPS, type VendorCheckView, type VendorPhotoModelView, type VendorQuestionView, type VendorRunView,
  type VendorVersionView,
} from './vendor-projection';

const LEVELS = ['FAIL', 'FLAG', 'OK', 'NOT_CHECKED'];
const BANDS = ['GOOD', 'NEEDS_WORK', 'RESHOOT'];

class PhotoModelCheckResponse implements VendorCheckView {
  @ApiProperty({ description: 'The check\'s code; a client leaves out a code it has no text for' }) code!: string;
  @ApiProperty({ description: 'size, structure, frame, detail, materials, file or photos' }) layer!: string;
  @ApiProperty({ enum: LEVELS, description: 'FAIL blocks acceptance until the vendor answers or confirms; FLAG is shown; NOT_CHECKED: nothing checked this layer' })
  level!: VendorCheckView['level'];
  @ApiProperty({ description: 'The row opens a question to the vendor' }) question!: boolean;
  @ApiProperty({ description: 'The row asks for a photo (a close-up, or a missing view)' }) reshoot!: boolean;
  @ApiProperty({
    enum: [...VENDOR_CHECK_ACTIONS],
    description:
      'What the vendor can do about the row, from the row alone: ANSWER (the row opens a question of its code; look for it among the version\'s questions), CORRECT (change it with a correction, or confirm ' +
      'the product is like this), RESHOOT (add the photo asked for), TEAM (a fault of the system, not of the product or the photos: the team looks at it; ' +
      'nothing the vendor does changes it), NONE',
  })
  action!: VendorCheckView['action'];
}

class PhotoModelRenderResponse {
  @ApiProperty({ enum: [...PHOTO_MODEL_VIEWS] }) view!: PhotoModelView;
  @ApiProperty({ description: 'The route of this API (from /api/v1) that answers the image (PNG) to the product\'s vendor; fetch it with the session, it is never a storage link' })
  path!: string;
}

class PhotoModelVersionResponse implements VendorVersionView {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: 'integer', description: 'The version\'s number in its run, from 1: its order in time, nothing else' }) n!: number;
  @ApiProperty({ enum: ['FIRST', 'CORRECTION', 'ANSWER', 'PHOTOS_ADDED'] }) origin!: string;
  @ApiProperty({ type: 'string', enum: ['FRAME', 'PARTS', 'SURFACE'], nullable: true }) layer!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ enum: BANDS, description: 'From the checks alone: RESHOOT when a check asks for a photo, NEEDS_WORK when a check failed or a question is open, else GOOD' })
  band!: VendorVersionView['band'];
  @ApiProperty({ type: [PhotoModelCheckResponse] }) checks!: VendorCheckView[];
  @ApiProperty({ type: [String], description: 'Layers nothing checked: the vendor compares these with the photos' }) uncheckedLayers!: string[];
  @ApiProperty({ type: [PhotoModelRenderResponse], description: 'The six views; empty once the files are deleted' }) renders!: VendorVersionView['renders'];
  @ApiProperty({ type: 'string', nullable: true, description: 'The route of this API that answers the GLB to the product\'s vendor; null once the files are deleted' })
  glbPath!: string | null;
  @ApiProperty() accepted!: boolean;
}

class PhotoModelQuestionResponse implements VendorQuestionView {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: 'string', format: 'uuid', nullable: true, description: 'Null for the size question, which belongs to the run' }) versionId!: string | null;
  @ApiProperty({ enum: ['CHECK', 'MODEL'] }) source!: VendorQuestionView['source'];
  @ApiProperty({ description: 'A check\'s question has its text in the client, by this code' }) code!: string;
  @ApiProperty({ enum: ['COUNT', 'CHOICE', 'YES_NO', 'TEXT'] }) kind!: VendorQuestionView['kind'];
  @ApiProperty({ type: [String] }) options!: string[];
  @ApiProperty({ type: 'integer', nullable: true, description: 'The photo of the set the question is about' }) photoIndex!: number | null;
  @ApiProperty({ type: 'string', nullable: true, description: 'Only for source MODEL: the sentence as it was written for this product. Untrusted text: show it as plain text' })
  text!: string | null;
  @ApiProperty({ type: 'object', additionalProperties: { oneOf: [{ type: 'number' }, { type: 'boolean' }] }, description: 'Numbers and flags for the question\'s text' })
  params!: Record<string, number | boolean>;
}

class PhotoModelRunResponse implements VendorRunView {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: [...VENDOR_RUN_STATUSES] }) status!: VendorRunView['status'];
  @ApiProperty({ type: 'string', enum: [...VENDOR_RUN_STEPS], nullable: true, description: 'Where a working or waiting run is' }) step!: VendorRunView['step'];
  @ApiProperty({ type: 'string', enum: [...VENDOR_RUN_REASONS], nullable: true, description: 'Why the run ended, or why its last round failed while earlier versions stand' })
  reason!: VendorRunView['reason'];
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true, description: 'WAITING_BUDGET: when the run goes on by itself' }) resumeAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: 'string', format: 'date-time', nullable: true }) finishedAt!: string | null;
  @ApiProperty({ format: 'date-time', description: 'When the run\'s renders and file are deleted at the latest (with the photo set); a version must be accepted before' })
  expiresAt!: string;
  @ApiProperty() filesPurged!: boolean;
  @ApiProperty() canCancel!: boolean;
  @ApiProperty({ type: [PhotoModelVersionResponse], description: 'Rendered versions, newest first' }) versions!: VendorVersionView[];
  @ApiProperty({ type: [PhotoModelQuestionResponse], description: 'Open questions of the newest version, and the size question while the run waits for it' })
  questions!: VendorQuestionView[];
}

export class PhotoModelResponse implements VendorPhotoModelView {
  @ApiProperty({ type: PhotoModelRunResponse, nullable: true, description: 'The product\'s live run, else its latest ended one, else null' }) run!: VendorRunView | null;
  @ApiProperty({ type: 'integer', description: 'Correction rounds the product may still start, over all of its runs' }) roundsLeft!: number;
  @ApiProperty({ description: 'The product has no live run' }) canStart!: boolean;
}

const GATES = '503 PHOTO_MODEL_UNAVAILABLE (switched off); 403 PHOTO_MODEL_NOT_OPEN (the vendor is not on the list yet)';
/**
 * Budgets per signed-in account and minute, beside the per-address ones of `@Throttle`: starts and cancels; renders (six per
 * version, a compare view of two versions, a page reloaded a few times); model files (several MiB each).
 */
export const STARTS_PER_MINUTE = 10;
export const RENDERS_PER_MINUTE = 120;
export const GLBS_PER_MINUTE = 30;

/**
 * OC-10a part 7: the vendor's routes of the photo model job. Authorised as the photo-set routes (an approved vendor's
 * member, the product the vendor's own OBJECT product; a cross-tenant attempt is logged), and open only for the vendors
 * named in `PHOTO_MODEL_VENDOR_IDS`. Nothing here returns a draft, a build report, a prompt, a cost or a storage key; the
 * images and the GLB of a version are answered through the API as private bodies, to the product's vendor only.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'approved' })
@Controller('vendor/products/:productId/photo-model')
export class VendorPhotoModelController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly photoModel: PhotoModelService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'The product\'s model run as its vendor sees it (poll every 2.5 s while it works): status, progress step, rendered versions with their checks, band and links, ' +
      `open questions, rounds left, and the date a waiting run goes on. Never a score or an amount. ${GATES}`,
  })
  @ApiOkResponse({ type: PhotoModelResponse })
  async read(@VendorId() vendorId: string, @Param('productId', ParseUUIDPipe) productId: string, @CurrentUser() user: AuthUser, @Req() req: Request): Promise<PhotoModelResponse> {
    this.photoModel.assertOpen(vendorId, 'read');
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    return this.photoModel.view(vendorId, product.id);
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  // Per account on top of the per-address budget (review of part 7, minor 7): the address budget is shared by everyone behind one NAT.
  @ThrottlePerUser(STARTS_PER_MINUTE, 60_000)
  @ApiOperation({
    summary:
      '"Build my model": starts a run from the product\'s photo set, its declared size and, when it has one, its newest scan. Nothing starts without this call. ' +
      `${GATES}; 503 PHOTO_MODEL_CONSENT_TEXT_UNRELEASED, PHOTO_MODEL_PAUSED; 400 OBJECT_CAPTURE_CONSENT_REQUIRED/OUTDATED (the caller's consent, text version 2 or later); ` +
      '409 PRODUCT_SIZE_REQUIRED, PHOTO_SET_REQUIRED, PHOTO_SET_BUSY, PHOTO_SLOTS_MISSING (details.missing), PHOTO_SET_CONSENT_OUTDATED, PHOTO_MODEL_RUN_EXISTS, ' +
      'PHOTO_MODEL_DAY_LIMIT (3 runs per product and 10 per vendor a day), PHOTO_MODEL_PRODUCT_LIMIT (the product\'s cap over all of its runs), ' +
      'PHOTO_MODEL_PREVIOUS_RUN_ENDING (details.retryAt)',
  })
  @ApiCreatedResponse({ type: PhotoModelResponse })
  async start(@VendorId() vendorId: string, @Param('productId', ParseUUIDPipe) productId: string, @CurrentUser() user: AuthUser, @Req() req: Request): Promise<PhotoModelResponse> {
    this.photoModel.assertOpen(vendorId, 'start');
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    return this.photoModel.start({ vendorId, productId: product.id, userId: user.id });
  }

  @Post('cancel')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ThrottlePerUser(STARTS_PER_MINUTE, 60_000)
  @ApiOperation({
    summary: `Cancels the product's live run; its renders and file are deleted soon after. ${GATES}; 409 PHOTO_MODEL_NO_RUN, PHOTO_MODEL_IN_REVIEW`,
  })
  @ApiOkResponse({ type: PhotoModelResponse })
  async cancel(@VendorId() vendorId: string, @Param('productId', ParseUUIDPipe) productId: string, @CurrentUser() user: AuthUser, @Req() req: Request): Promise<PhotoModelResponse> {
    this.photoModel.assertOpen(vendorId, 'read');
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    return this.photoModel.cancel({ vendorId, productId: product.id });
  }

  @Get('versions/:versionId/renders/:view')
  // Errors of this route are private no-store and carry no ETag either.
  @UseFilters(PrivateImageErrorFilter)
  @Throttle({ default: { limit: 240, ttl: 60_000 } })
  @ThrottlePerUser(RENDERS_PER_MINUTE, 60_000)
  @ApiProduces('image/png')
  @ApiOperation({
    summary:
      'One of the six renders of a rendered version, as PNG bytes through the API (never a storage link), to the product\'s vendor only. ' +
      `\`Cache-Control: private, no-store\`, no ETag, on errors too. ${GATES}; 404 when the version is not a rendered version of the product's live run, the view is unknown ` +
      'or the files are gone; 503 PHOTO_MODEL_FILE_UNAVAILABLE',
  })
  @ApiOkResponse({ description: 'The render (PNG, 768 px)', content: { 'image/png': { schema: { type: 'string', format: 'binary' } } } })
  async render(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Param('view') view: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    this.photoModel.assertOpen(vendorId, 'read');
    const known = PHOTO_MODEL_VIEWS.find((name) => name === view);
    if (!known) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    const file = await this.photoModel.readFile({ vendorId, productId: product.id, versionId, file: { render: known } });
    if (file.contentType !== 'image/png') throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    sendPrivateImage(res, { data: file.data, contentType: file.contentType });
  }

  @Get('versions/:versionId/glb')
  @UseFilters(PrivateImageErrorFilter)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ThrottlePerUser(GLBS_PER_MINUTE, 60_000)
  @ApiProduces('model/gltf-binary')
  @ApiOperation({
    summary:
      'The GLB of a rendered version, through the API, to the product\'s vendor only (for the compare view). Private, no-store, no ETag. ' +
      `${GATES}; 404 when the version is not a rendered version of the product's live run or the files are gone; 503 PHOTO_MODEL_FILE_UNAVAILABLE`,
  })
  @ApiOkResponse({ description: 'The version as binary glTF (at most 6 MiB)', content: { 'model/gltf-binary': { schema: { type: 'string', format: 'binary' } } } })
  async glb(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    this.photoModel.assertOpen(vendorId, 'read');
    const product = await this.ownedObjectProduct(vendorId, productId, user, req);
    const file = await this.photoModel.readFile({ vendorId, productId: product.id, versionId, file: 'glb' });
    if (file.contentType !== 'model/gltf-binary') throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    sendPrivateModel(res, { data: file.data, contentType: file.contentType });
  }

  /** The guards of the photo-set routes: owned (a cross-tenant attempt is logged), not deleted, OBJECT (a SURFACE answers 400 as there). */
  private async ownedObjectProduct(vendorId: string, productId: string, user: AuthUser, req: Request) {
    const row = await this.prisma.product.findFirst({ where: { id: productId, deletedAt: null } });
    const product = await this.tenant.assertOwned(row, vendorId, { user, resourceType: 'Product', method: req.method, path: req.originalUrl });
    if (product.kind === 'SURFACE') throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', field: 'kind', message: 'Surface materials do not have 3D models.' });
    if (!isObjectProduct(product)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    return product;
  }
}
