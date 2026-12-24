import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, UseFilters, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { parseSceneCapabilities, SCENE_CAPABILITIES_HEADER } from '@keyif/scene-schema';
import { type AuthUser } from '../../auth/auth.types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CustomerOnly } from '../../common/decorators/roles.decorator';
import { AiErrorFilter } from '../ai-http';
import { AiUserThrottlerGuard } from '../ai-throttle.guard';
import { ApproveLayoutAlternativeDto, CreateLayoutAlternativesDto } from './layout-alternatives.dto';
import { LayoutAlternativesFlagGuard } from './layout-alternatives.guard';
import { LayoutAlternativesService } from './layout-alternatives.service';

const CAPABILITIES = SCENE_CAPABILITIES_HEADER.toLowerCase();

/** S4.5 Phase B, development only. With AI_DESIGN_ALTERNATIVES_DEV=off every route here is a 404 (the flag guard runs before the parameter pipes and any work). */
@ApiTags('ai')
@ApiBearerAuth()
@CustomerOnly()
@UseFilters(AiErrorFilter)
@UseGuards(LayoutAlternativesFlagGuard)
@Controller('designs')
export class LayoutAlternativesController {
  constructor(private readonly service: LayoutAlternativesService) {}

  @Post(':id/ai/layout-alternatives')
  @HttpCode(200)
  @UseGuards(AiUserThrottlerGuard)
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @ApiOperation({ summary: 'DEV: generate verified alternatives from a confirmed chat request or an allowlisted preset' })
  create(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateLayoutAlternativesDto) {
    return this.service.create(user.id, id, dto);
  }

  @Get(':id/ai/layout-alternatives/:proposalId')
  @UseGuards(AiUserThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'DEV: read an owned layout proposal' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('proposalId', ParseUUIDPipe) proposalId: string) {
    return this.service.get(user.id, id, proposalId);
  }

  @Post(':id/ai/layout-alternatives/:proposalId/approve')
  @HttpCode(200)
  @UseGuards(AiUserThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiHeader({ name: CAPABILITIES, required: false, description: 'Scene capabilities of the client; only external-products-v1 counts here' })
  @ApiOperation({ summary: 'DEV: re-verify and save exactly one stored alternative (409 ALT_APPLY_BLOCKED while the apply gate is blocked)' })
  approve(
    @CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('proposalId', ParseUUIDPipe) proposalId: string, @Body() dto: ApproveLayoutAlternativeDto,
    @Headers(CAPABILITIES) capabilities?: string,
  ) {
    return this.service.approve(user.id, id, proposalId, dto.candidateId, parseSceneCapabilities(capabilities));
  }

  @Post(':id/ai/layout-alternatives/:proposalId/reject')
  @HttpCode(200)
  @UseGuards(AiUserThrottlerGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'DEV: reject an open layout proposal (no design write)' })
  reject(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('proposalId', ParseUUIDPipe) proposalId: string) {
    return this.service.reject(user.id, id, proposalId);
  }

  @Post(':id/ai/layout-alternatives/:proposalId/undo')
  @HttpCode(200)
  @UseGuards(AiUserThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiHeader({ name: CAPABILITIES, required: false, description: 'Scene capabilities of the client; only external-products-v1 counts here' })
  @ApiOperation({ summary: 'DEV: one-step undo of an accepted layout proposal while it is still the current design' })
  undo(
    @CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('proposalId', ParseUUIDPipe) proposalId: string, @Headers(CAPABILITIES) capabilities?: string,
  ) {
    return this.service.undo(user.id, id, proposalId, parseSceneCapabilities(capabilities));
  }
}
