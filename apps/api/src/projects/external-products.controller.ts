import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Put, UploadedFile, UseInterceptors } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiDefaultResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiTooManyRequestsResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Request } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { MAX_PHOTO_BYTES } from './external-product.rules';
import { CreateExternalProductDto, ExternalProductResponse, UpdateExternalProductDto } from './external-products.dto';
import { ExternalProductsService } from './external-products.service';
import { PictureUpload, UploadPlaces, uuidParam } from './upload-places';

/** Uploads in progress, from the first byte of the form to the answer, for each API process. */
const MAX_PHOTO_UPLOADS = 6;
const MAX_PHOTO_UPLOADS_PER_USER = 2;

/** The flag and the product are checked first, then the limit for uploads in progress; only then is the form read: one file and nothing else. */
@Injectable()
export class ProductPhotoUpload extends PictureUpload {
  constructor(private readonly products: ExternalProductsService) {
    super({ field: 'photo', maxBytes: MAX_PHOTO_BYTES, texts: 0 }, new UploadPlaces(MAX_PHOTO_UPLOADS, MAX_PHOTO_UPLOADS_PER_USER));
  }

  protected async assertMayUpload(userId: string, projectId: string, req: Request): Promise<void> {
    await this.products.assertMaySetPhoto(userId, projectId, await uuidParam(req, 'productId'));
  }
}

const FLAG_OFF = 'FEATURE_DISABLED: EXTERNAL_PRODUCTS_ENABLED is off (reading and deleting still work)';

/** PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md): off-platform products of a client project. Owner only. */
@ApiTags('projects')
@ApiBearerAuth()
@ApiDefaultResponse({ type: ApiErrorDto })
@ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND: unknown or another user’s project or product' })
@CustomerOnly()
@Controller('projects/:id/external-products')
export class ExternalProductsController {
  constructor(private readonly products: ExternalProductsService) {}

  @Get()
  @ApiOperation({ summary: 'The project’s products from outside Renoda, newest first' })
  @ApiOkResponse({ type: ExternalProductResponse, isArray: true })
  list(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.products.list(user.id, id);
  }

  @Post()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Add an external product (Pro tools: 403 FEATURE_NOT_IN_PLAN; at most 200 per project: 409 EXTERNAL_PRODUCT_LIMIT)' })
  @ApiCreatedResponse({ type: ExternalProductResponse })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: 'VALIDATION_FAILED, LINK_INVALID, SUPPLIER_NAME_PERSONAL, SUPPLIER_NAME_INVALID' })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'FEATURE_NOT_IN_PLAN' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'EXTERNAL_PRODUCT_LIMIT' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: FLAG_OFF })
  create(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateExternalProductDto) {
    return this.products.create(user.id, id, dto);
  }

  @Patch(':productId')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Edit an external product (an empty optional field clears it)' })
  @ApiOkResponse({ type: ExternalProductResponse })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: 'VALIDATION_FAILED, LINK_INVALID, SUPPLIER_NAME_PERSONAL, SUPPLIER_NAME_INVALID' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: FLAG_OFF })
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: UpdateExternalProductDto,
  ) {
    return this.products.update(user.id, id, productId, dto);
  }

  @Delete(':productId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete an external product and its photo' })
  @ApiNoContentResponse()
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('productId', ParseUUIDPipe) productId: string): Promise<void> {
    await this.products.remove(user.id, id, productId);
  }

  @Put(':productId/photo')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseInterceptors(ProductPhotoUpload)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['photo'], properties: { photo: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'Set or replace the photo (JPEG, PNG or WebP by content, at most 10 MB and 40 megapixels; stored as WebP without metadata)' })
  @ApiOkResponse({ type: ExternalProductResponse })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: 'INVALID_IMAGE, or PHOTO_TOO_COMPLEX: a 16-bit or interlaced PNG above 10 megapixels' })
  @ApiPayloadTooLargeResponse({ type: ApiErrorDto, description: 'PAYLOAD_TOO_LARGE: a file above 10 MB' })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto, description: 'PHOTO_BUSY: too many uploads in progress or images in line; try again shortly' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: FLAG_OFF })
  setPhoto(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @UploadedFile() photo: Express.Multer.File | undefined,
  ) {
    return this.products.setPhoto(user.id, id, productId, photo);
  }

  @Delete(':productId/photo')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove the photo (idempotent)' })
  @ApiNoContentResponse()
  async removePhoto(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('productId', ParseUUIDPipe) productId: string): Promise<void> {
    await this.products.removePhoto(user.id, id, productId);
  }
}
