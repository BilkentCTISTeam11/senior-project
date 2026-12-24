import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiDefaultResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import {
  PreviewSampleRequestDto,
  SamplePreviewResponse,
  SampleRequestResponse,
  SendSampleRequestDto,
  SentSampleRequestResponse,
} from './sample-requests.dto';
import { SampleRequestsService } from './sample-requests.service';

/** PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md): "numune iste" on a project, one inquiry per vendor. */
@ApiTags('projects')
@ApiDefaultResponse({ type: ApiErrorDto })
@ApiBearerAuth()
@CustomerOnly()
@Controller('projects/:id/sample-requests')
export class SampleRequestsController {
  constructor(private readonly samples: SampleRequestsService) {}

  @Post('preview')
  @ApiOperation({
    summary:
      'Which vendors these samples would be asked from, and which samples cannot be asked for (changes nothing)',
  })
  @ApiCreatedResponse({ type: SamplePreviewResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'FEATURE_NOT_IN_PLAN' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: 'FEATURE_DISABLED' })
  preview(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PreviewSampleRequestDto,
  ): Promise<SamplePreviewResponse> {
    return this.samples.preview(user.id, id, body.items);
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Ask for samples: one inquiry thread per vendor, all or nothing. The address goes to the receiving vendors only.',
  })
  @ApiCreatedResponse({ type: SentSampleRequestResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'FEATURE_NOT_IN_PLAN' })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'SAMPLES_CHANGED (details.refused: each refused sample with its reason; nothing was sent), SAMPLE_DAILY_LIMIT, REQUEST_KEY_REUSED (the key belongs to other samples or another project) or NOTICE_OUTDATED (details.noticeVersion)',
  })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: 'FEATURE_DISABLED' })
  send(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SendSampleRequestDto,
  ): Promise<SentSampleRequestResponse> {
    return this.samples.send(user.id, id, body);
  }

  @Get()
  @ApiOperation({
    summary:
      "The project's newest 50 sample requests and every older one that is still open, with each vendor's state; never the address",
  })
  @ApiOkResponse({ type: SampleRequestResponse, isArray: true })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  list(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<SampleRequestResponse[]> {
    return this.samples.list(user.id, id);
  }

  @Post(':partId/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: "Cancel one vendor's part; its copy of the address is deleted at once" })
  @ApiOkResponse({ type: SampleRequestResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'SAMPLE_REQUEST_CLOSED' })
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('partId', ParseUUIDPipe) partId: string,
  ): Promise<SampleRequestResponse> {
    return this.samples.cancel(user.id, id, partId);
  }
}
