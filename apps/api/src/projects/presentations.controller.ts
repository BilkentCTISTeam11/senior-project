import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Post, Res, UploadedFiles, UseInterceptors } from '@nestjs/common';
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
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Response } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import {
  PresentationDetailResponse,
  PresentationItemFeedbackResponse,
  PresentationRespondDto,
  PresentationSummaryResponse,
  PublishPresentationBodyDoc,
} from './presentations.dto';
import { PresentationUploads, whenClientLeaves } from './presentation-uploads';
import { type PresentationFiles, PresentationsService } from './presentations.service';

/** PRO-V1-5 (docs/tasks/pro/PRO-V1-5-client-presentation.md): client presentations of a project and the client's answers. */
@ApiTags('projects')
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller()
export class PresentationsController {
  constructor(private readonly presentations: PresentationsService) {}

  @ApiBearerAuth()
  @CustomerOnly()
  @Post('projects/:id/presentations')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseInterceptors(PresentationUploads)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: PublishPresentationBodyDoc })
  @ApiOperation({
    summary:
      'Publish a frozen presentation of one design set of a linked home: renders, plan sheets, rooms and items (Pro tools: 403 FEATURE_NOT_IN_PLAN; at most 20: 409 PRESENTATION_LIMIT)',
  })
  @ApiCreatedResponse({ type: PresentationDetailResponse })
  @ApiBadRequestResponse({
    type: ApiErrorDto,
    description:
      'VALIDATION_FAILED (also for a repeated renderIds entry, or more than 12 chosen and uploaded renders together); INVALID_PLAN; for an uploaded render, with its place among the uploaded ones as details.index: INVALID_IMAGE (not a JPEG, PNG or WebP by content, above 40 megapixels or not readable), PHOTO_TOO_COMPLEX (a 16-bit or interlaced PNG above 10 megapixels)',
  })
  @ApiPayloadTooLargeResponse({ type: ApiErrorDto, description: 'PAYLOAD_TOO_LARGE: a file above 10 MB' })
  @ApiTooManyRequestsResponse({ type: ApiErrorDto, description: 'PHOTO_BUSY: too many images in line, also after a wait of at most 30 s; nothing was stored, try again shortly' })
  @ApiServiceUnavailableResponse({ type: ApiErrorDto, description: 
      'Nothing was stored. UPLOAD_UNAVAILABLE: the files cannot be received right now, try again shortly; PREPARATION_TIMEOUT: the renders took more than 60 s to prepare, try again with fewer or smaller files; RENDER_COPY_FAILED: a chosen render could not be copied, try again shortly' })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'FEATURE_NOT_IN_PLAN (action presentation.publish)' })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'Unknown project, or a set that is not a live set of a home linked to it; with details.field renderIds: a chosen render that is not in this project (any more)' })
  publish(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('meta') meta: unknown,
    @UploadedFiles() files: PresentationFiles,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PresentationDetailResponse> {
    return this.presentations.publish(user.id, id, meta, files ?? {}, whenClientLeaves(res));
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Get('projects/:id/presentations')
  @ApiOperation({ summary: 'Published versions, newest first, with the client’s answer counts and the unseen mark' })
  @ApiOkResponse({ type: PresentationSummaryResponse, isArray: true })
  list(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.presentations.list(user.id, id);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Get('projects/:id/presentations/:version')
  @ApiOperation({ summary: 'One version with every item’s status and comments' })
  @ApiOkResponse({ type: PresentationDetailResponse })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('version', ParseIntPipe) version: number) {
    return this.presentations.get(user.id, id, version);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Post('projects/:id/presentations/:version/seen')
  @HttpCode(204)
  @ApiOperation({ summary: 'Mark the client’s answers on this version as seen' })
  @ApiNoContentResponse()
  async seen(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('version', ParseIntPipe) version: number,
  ): Promise<void> {
    await this.presentations.markSeen(user.id, id, version);
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('public/project-shares/:token/responses')
  @ApiOperation({
    summary: 'The client approves, asks for a change or comments on one item of the latest presentation (no session; 404 for a dead link)',
  })
  @ApiCreatedResponse({ type: PresentationItemFeedbackResponse })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'PRESENTATION_SUPERSEDED, RESPONSE_LIMIT' })
  respond(@Param('token') token: string, @Body() dto: PresentationRespondDto) {
    return this.presentations.respond(token, dto);
  }
}
