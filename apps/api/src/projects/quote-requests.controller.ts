import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiDefaultResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import {
  QuotePreviewQueryDto,
  QuotePreviewResponse,
  QuoteRequestResponse,
  SendQuoteRequestDto,
} from './quote-requests.dto';
import { QuoteRequestsService } from './quote-requests.service';

/** PRO-V1-6 (docs/tasks/pro/PRO-V1-6-bulk-quote-request.md): "teklif iste" on a project, one inquiry per vendor. */
@ApiTags('projects')
@ApiDefaultResponse({ type: ApiErrorDto })
@ApiBearerAuth()
@CustomerOnly()
@Controller('projects/:id/quote-requests')
export class QuoteRequestsController {
  constructor(private readonly quotes: QuoteRequestsService) {}

  @Get('preview')
  @ApiOperation({
    summary: 'Which vendors a quote request for this design set would reach (changes nothing)',
  })
  @ApiOkResponse({ type: QuotePreviewResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  preview(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: QuotePreviewQueryDto,
  ): Promise<QuotePreviewResponse> {
    return this.quotes.preview(user.id, id, q.homeDesignId);
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Send one quote request (inquiry thread) to every vendor of the design set',
  })
  @ApiCreatedResponse({ type: QuoteRequestResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'NOTHING_TO_REQUEST or QUOTE_REQUEST_LIMIT',
  })
  send(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SendQuoteRequestDto,
  ): Promise<QuoteRequestResponse> {
    return this.quotes.send(user.id, id, body);
  }

  @Get()
  @ApiOperation({
    summary:
      "The project's quote requests, newest first, with each vendor's sent / answered status",
  })
  @ApiOkResponse({ type: QuoteRequestResponse, isArray: true })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  list(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<QuoteRequestResponse[]> {
    return this.quotes.list(user.id, id);
  }
}
