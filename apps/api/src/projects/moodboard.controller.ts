import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Put, UploadedFile, UseInterceptors } from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiBody, ApiConflictResponse, ApiConsumes, ApiCreatedResponse, ApiDefaultResponse, ApiForbiddenResponse, ApiNoContentResponse,
  ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiPayloadTooLargeResponse, ApiTags, ApiTooManyRequestsResponse, ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { AddMoodboardItemDto, MoodboardItemResponse, MoodboardOrderDto, UpdateMoodboardItemDto, UploadMoodboardPhotoBodyDoc, UploadMoodboardPhotoDto } from './moodboard.dto';
import { MAX_BOARD_PHOTO_BYTES, MoodboardService } from './moodboard.service';
import { PictureUpload, UploadPlaces } from './upload-places';

/** Uploads in progress, from the first byte of the form to the answer, for each API process. */
const MAX_PHOTO_UPLOADS = 6;
const MAX_PHOTO_UPLOADS_PER_USER = 2;

/** The rights and the room on the board are checked first, then the limit for uploads in progress; only then is the form read: one file and a caption. */
@Injectable()
export class MoodboardPhotoUpload extends PictureUpload {
  constructor(private readonly board: MoodboardService) {
    super({ field: 'photo', maxBytes: MAX_BOARD_PHOTO_BYTES, texts: 1 }, new UploadPlaces(MAX_PHOTO_UPLOADS, MAX_PHOTO_UPLOADS_PER_USER));
  }

  protected assertMayUpload(userId: string, projectId: string): Promise<void> {
    return this.board.assertMayAddPhoto(userId, projectId);
  }
}

const FLAG_OFF = 'FEATURE_DISABLED: MOODBOARD_ENABLED is off (reading and deleting still work)';
const PRODUCT_INVALID = 'MOODBOARD_PRODUCT_INVALID: a product or variant that is unknown, not offered now or not of this project';
const WRITES = { default: { limit: 60, ttl: 60_000 } };

/** PRO-V1-24 (docs/tasks/pro/PRO-V1-24-moodboard.md): the moodboard of a client project. Owner only. */
@ApiTags('projects')
@ApiBearerAuth()
@ApiDefaultResponse({ type: ApiErrorDto })
@ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND: unknown or another user’s project or tile' })
@CustomerOnly()
@Controller('projects/:id/moodboard')
export class MoodboardController {
  constructor(private readonly board: MoodboardService) {}

  @Get()
  @ApiOperation({ summary: 'The tiles of the project’s moodboard, in order' })
  @ApiOkResponse({ type: MoodboardItemResponse, isArray: true })
  list(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.board.list(user.id, id);
  }

  @Post('items')
  @Throttle(WRITES)
  @ApiOperation({ summary: 'Add a tile at the end: a product, an off-platform product, a colour or a note (Pro tools: 403 FEATURE_NOT_IN_PLAN; at most 60 tiles: 409 MOODBOARD_LIMIT)' })
  @ApiCreatedResponse({ type: MoodboardItemResponse })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: 'VALIDATION_FAILED' })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'FEATURE_NOT_IN_PLAN' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'MOODBOARD_LIMIT' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: `${PRODUCT_INVALID}; ${FLAG_OFF}` })
  add(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AddMoodboardItemDto) {
    return this.board.add(user.id, id, dto);
  }

  @Post('photos')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseInterceptors(MoodboardPhotoUpload)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: UploadMoodboardPhotoBodyDoc })
  @ApiOperation({ summary: 'Add a picture at the end (Pro tools; at most 30 pictures: 409 MOODBOARD_PHOTO_LIMIT). It is stored as WebP without metadata' })
  @ApiCreatedResponse({ type: MoodboardItemResponse })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: 'VALIDATION_FAILED; INVALID_IMAGE; PHOTO_TOO_COMPLEX: a 16-bit or interlaced PNG above 10 megapixels' })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'FEATURE_NOT_IN_PLAN' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'MOODBOARD_LIMIT, MOODBOARD_PHOTO_LIMIT' })
  @ApiPayloadTooLargeResponse({ type: ApiErrorDto, description: 'PAYLOAD_TOO_LARGE: a file above 10 MB' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: FLAG_OFF })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto, description: 'PHOTO_BUSY: too many uploads in progress or images in line; try again shortly' })
  addPhoto(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UploadMoodboardPhotoDto, @UploadedFile() photo: Express.Multer.File | undefined): Promise<MoodboardItemResponse> {
    return this.board.addPhoto(user.id, id, dto.text, photo);
  }

  @Patch('items/:itemId')
  @Throttle(WRITES)
  @ApiOperation({ summary: 'Edit a tile: its text, whether the client may see it, the colour of a COLOR, the variant of a PRODUCT' })
  @ApiOkResponse({ type: MoodboardItemResponse })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: 'VALIDATION_FAILED, also for a field that this kind does not have' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: `${PRODUCT_INVALID}; ${FLAG_OFF}` })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() dto: UpdateMoodboardItemDto) {
    return this.board.update(user.id, id, itemId, dto);
  }

  @Put('order')
  @Throttle(WRITES)
  @ApiOperation({ summary: 'Set the order of all tiles' })
  @ApiOkResponse({ type: MoodboardItemResponse, isArray: true })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: 'VALIDATION_FAILED' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'MOODBOARD_CHANGED: the ids are not every tile of the board once; load it again' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: FLAG_OFF })
  order(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MoodboardOrderDto) {
    return this.board.order(user.id, id, dto.ids);
  }

  @Delete('items/:itemId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a tile and its picture' })
  @ApiNoContentResponse()
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string): Promise<void> {
    await this.board.remove(user.id, id, itemId);
  }
}
