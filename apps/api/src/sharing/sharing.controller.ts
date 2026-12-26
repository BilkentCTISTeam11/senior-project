import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiDefaultResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import {
  CreateShareDto,
  InviteAcceptedResponse,
  InviteCreatedResponse,
  InviteListResponse,
  InvitePreviewResponse,
  PublicShareResponse,
  ShareCreatedResponse,
  ShareListResponse,
} from './dto/sharing.dto';
import { SharingService } from './sharing.service';

@ApiTags('sharing')
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller()
export class SharingController {
  constructor(private readonly sharing: SharingService) {}

  @ApiBearerAuth()
  @Post('designs/:id/shares')
  @ApiOperation({
    summary: 'Create a read-only link to the current saved design (owner only; max 20 active)',
  })
  @ApiCreatedResponse({ type: ShareCreatedResponse })
  createShare(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateShareDto,
  ) {
    return this.sharing.createShare(user.id, id, dto.expiresInDays);
  }

  @ApiBearerAuth()
  @Get('designs/:id/shares')
  @ApiOperation({ summary: 'List share metadata, newest first (no tokens)' })
  @ApiOkResponse({ type: ShareListResponse, isArray: true })
  listShares(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sharing.listShares(user.id, id);
  }

  @ApiBearerAuth()
  @Delete('shares/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Revoke a share (owner only; idempotent)' })
  @ApiNoContentResponse()
  revokeShare(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sharing.revokeShare(user.id, id);
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('public/shares/:token')
  @ApiOperation({
    summary:
      'Read the current saved design without a session; invalid/revoked/expired links return 404',
  })
  @ApiOkResponse({ type: PublicShareResponse })
  publicShare(@Param('token') token: string) {
    return this.sharing.publicShare(token);
  }

  @ApiBearerAuth()
  @Post('designs/:id/copy-invites')
  @ApiOperation({
    summary: 'Create a single-use copy invite valid for seven days (owner only; max 20 active)',
  })
  @ApiCreatedResponse({ type: InviteCreatedResponse })
  createInvite(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sharing.createInvite(user.id, id);
  }

  @ApiBearerAuth()
  @Get('designs/:id/copy-invites')
  @ApiOperation({ summary: 'List copy invite metadata, newest first (no codes)' })
  @ApiOkResponse({ type: InviteListResponse, isArray: true })
  listInvites(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sharing.listInvites(user.id, id);
  }

  @ApiBearerAuth()
  @Delete('copy-invites/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Expire an unused invite (owner only; idempotent)' })
  @ApiNoContentResponse()
  revokeInvite(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sharing.revokeInvite(user.id, id);
  }

  @ApiBearerAuth()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('copy-invites/:code')
  @ApiOperation({ summary: 'Preview a valid copy invite; requires login' })
  @ApiOkResponse({ type: InvitePreviewResponse })
  preview(@Param('code') code: string) {
    return this.sharing.preview(code);
  }

  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('copy-invites/:code/accept')
  @ApiOperation({
    summary: 'Copy room and design into your account atomically; enforces quotas and single use',
  })
  @ApiCreatedResponse({ type: InviteAcceptedResponse })
  @ApiUnprocessableEntityResponse({
    type: ApiErrorDto,
    description:
      'FEATURE_DISABLED (details.feature: custom-furniture-v1 | custom-furniture-v3 | modular-v1 | item-params-v1 | item-host-v1 | curtain-layers-v1 | skirting-v1 | material-color-v1 | design-zones-v1 | design-walls-v1 | design-openings-v1 | design-wall-openings-v1 | storage-shelf-v1 | wall-treatments-v1 | light-lines-v1 | electrical-points-v1 | design-zones-future): the design uses a gated feature whose flag ' +
      '(CUSTOM_FURNITURE_ENABLED, CUSTOM_STORAGE_ENABLED, MODULAR_ENABLED, ITEM_PARAMS_ENABLED, CURTAIN_LAYERS_ENABLED, SKIRTING_ENABLED, MATERIAL_COLOR_ENABLED, DESIGN_ZONES_ENABLED, DESIGN_WALLS_ENABLED, DESIGN_OPENINGS_ENABLED, DESIGN_WALL_OPENINGS_ENABLED, WALL_TREATMENTS_ENABLED, LIGHT_LINES_ENABLED, ELECTRICAL_PLAN_ENABLED) is off in this environment. Saved cameras (saved-cameras-v1) never refuse a copy: the copy is made without them. Electrical points and their links are copied; a link to a scanned light becomes the product that replaced it, or goes.',
  })
  accept(@CurrentUser() user: AuthUser, @Param('code') code: string) {
    return this.sharing.accept(user.id, code);
  }
}
