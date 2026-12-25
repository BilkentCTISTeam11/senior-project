import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiBody, ApiConflictResponse, ApiConsumes, ApiCreatedResponse, ApiDefaultResponse, ApiForbiddenResponse, ApiNoContentResponse,
  ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiPayloadTooLargeResponse, ApiTags, ApiTooManyRequestsResponse, ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { ProjectRenderResponse, UploadProjectRenderBodyDoc, UploadProjectRenderDto } from './project-renders.dto';
import { MAX_RENDER_UPLOAD_BYTES, ProjectRendersService } from './project-renders.service';
import { PictureUpload, UploadPlaces } from './upload-places';

/** Uploads in progress, from the first byte of the form to the answer, for each API process. */
export const MAX_RENDER_UPLOADS = 6;
export const MAX_RENDER_UPLOADS_PER_USER = 2;

/** The flag, the plan and the project are checked first, then the limit for uploads in progress; only then is the form read: one file and four short texts. */
@Injectable()
export class ProjectRenderUpload extends PictureUpload {
  constructor(private readonly renders: ProjectRendersService) {
    super({ field: 'image', maxBytes: MAX_RENDER_UPLOAD_BYTES, texts: 4 }, new UploadPlaces(MAX_RENDER_UPLOADS, MAX_RENDER_UPLOADS_PER_USER));
  }

  protected assertMayUpload(userId: string, projectId: string): Promise<void> {
    return this.renders.assertMayUpload(userId, projectId);
  }
}

/** PRO-V1-7b (docs/tasks/pro/PRO-V1-7b-batch-render.md): the renders of a client project. Owner only. */
@ApiTags('projects')
@ApiBearerAuth()
@ApiDefaultResponse({ type: ApiErrorDto })
@CustomerOnly()
@Controller('projects/:id/renders')
export class ProjectRendersController {
  constructor(private readonly renders: ProjectRendersService) {}

  @Get()
  @ApiOperation({ summary: 'The project’s stored renders, newest first' })
  @ApiOkResponse({ type: ProjectRenderResponse, isArray: true })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND: unknown or another user’s project' })
  list(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.renders.list(user.id, id);
  }

  @Post()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseInterceptors(ProjectRenderUpload)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: UploadProjectRenderBodyDoc })
  @ApiOperation({ summary: 'Store one render of a design of this project (Pro tools: 403 FEATURE_NOT_IN_PLAN; at most 100 per project: 409 RENDER_LIMIT). A repeated `batchId` and `position` answers with the stored one' })
  @ApiCreatedResponse({ type: ProjectRenderResponse, description: 'Also when it was already stored' })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: 'VALIDATION_FAILED; INVALID_IMAGE: not a JPEG by content, above 10 megapixels or not readable' })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'FEATURE_NOT_IN_PLAN' })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND: unknown or another user’s project, or a design that is not a live design of a home linked to it' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'RENDER_LIMIT' })
  @ApiPayloadTooLargeResponse({ type: ApiErrorDto, description: 'PAYLOAD_TOO_LARGE: a file above 10 MB' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: 'FEATURE_DISABLED: PROJECT_RENDERS_ENABLED is off (reading and deleting still work)' })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto, description: 'PHOTO_BUSY: too many uploads in progress or images in line; try again shortly' })
  upload(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UploadProjectRenderDto,
    @UploadedFile() image: Express.Multer.File | undefined,
  ): Promise<ProjectRenderResponse> {
    return this.renders.store(user.id, id, dto, image);
  }

  @Delete(':renderId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a stored render and its files; published presentations keep their own copy' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND: unknown or another user’s project or render' })
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('renderId', ParseUUIDPipe) renderId: string): Promise<void> {
    await this.renders.remove(user.id, id, renderId);
  }
}
