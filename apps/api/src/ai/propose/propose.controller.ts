import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { type AuthUser } from '../../auth/auth.types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CustomerOnly } from '../../common/decorators/roles.decorator';
import { AiErrorFilter } from '../ai-http';
import { AiUserThrottlerGuard } from '../ai-throttle.guard';
import { AiAlternativesService } from './alternatives.service';
import { AcceptDto, AlternativesDto, DesignProposeDto } from './propose.dto';
import { AiProposeService } from './propose.service';

@ApiTags('ai')
@ApiBearerAuth()
@CustomerOnly()
@UseFilters(AiErrorFilter)
@Controller('designs')
export class AiProposeController {
  constructor(private readonly service: AiProposeService, private readonly alternatives: AiAlternativesService) {}

  @Post(':id/ai/propose')
  @HttpCode(200)
  @UseGuards(AiUserThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Propose a scene for this design (never saved). Allow clients at least 75 s.' })
  @ApiOkResponse({ description: 'ProposalResponse (see AI-04)' })
  propose(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DesignProposeDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    // The close signal is honoured only until the first provider call starts; the service ignores it afterwards.
    const close = new AbortController();
    res.on('close', () => { if (!res.writableFinished) close.abort(); });
    return this.service.propose(user.id, id, dto, close.signal);
  }

  @Get(':id/ai/proposals/:requestKey')
  @UseGuards(AiUserThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Read an owned proposal receipt without resending private photos or starting generation; AI_BUSY while not ready' })
  @ApiOkResponse({ description: 'ProposalResponse (see AI-04)' })
  proposalReceipt(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('requestKey') requestKey: string) {
    return this.service.proposalReceipt(user.id, id, requestKey);
  }

  @Post(':id/ai/accept')
  @HttpCode(200)
  @ApiOperation({ summary: 'Record that the user accepted AND saved a proposal (AI_ACCEPT, once per proposal; 409 ACCEPT_* when it was not applied as proposed)' })
  accept(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AcceptDto) {
    // S3.1: the legacy `applied` counts are not passed on; the server derives them from the receipt and the saved scene.
    return this.service.accept(user.id, id, dto.requestKey, { ...(dto.savedVersion !== undefined ? { savedVersion: dto.savedVersion } : {}), ...(dto.approvedPartial !== undefined ? { approvedPartial: dto.approvedPartial } : {}) });
  }

  @Post(':id/ai/alternatives')
  @HttpCode(200)
  @UseGuards(AiUserThrottlerGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Code-only "başka öner" for one slot of a stored proposal: product ids and prices, no model call, no allowance' })
  @ApiOkResponse({ description: 'AlternativesResponse (see AI-06)' })
  alternativesFor(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AlternativesDto) {
    return this.alternatives.alternatives(user.id, id, dto);
  }
}
