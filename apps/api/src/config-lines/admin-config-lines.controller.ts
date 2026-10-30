import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiOperation, ApiTags, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { AdminAreas } from '../admin/admin-access';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../generated/prisma/client';
import { CreateConfigLineDto, CreateConfigRevisionDto, CreateConfigTemplateDto, UpdateConfigLineDto } from './config-lines.dto';
import { ConfigLinesService } from './config-lines.service';

/**
 * CV3-01b §4 — authoring of the platform's configurable lines (decision: the catalogue area, so MODERATOR and
 * VENDOR_OPS may author; staff-authored content is published as moderated at write time). Works whatever
 * CUSTOM_FURNITURE_ENABLED says: nothing here is public until the palette (05a).
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('catalog')
@Controller('admin/config-lines')
export class AdminConfigLinesController {
  constructor(private readonly lines: ConfigLinesService) {}

  @Get()
  @ApiOperation({ summary: 'Configurable lines with their template counts' })
  list() {
    return this.lines.list();
  }

  @Get(':id')
  @ApiOperation({ summary: 'One line: option catalogue, carcass defaults, templates and their current revisions' })
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.lines.detail(id);
  }

  @Post()
  @ApiOperation({ summary: 'Create a platform line (DRAFT); creates the SUSPENDED platform owner on first use' })
  @ApiConflictResponse({ description: 'CONFIG_LINE_SLUG_TAKEN, PLATFORM_OWNER_PLAN_MISSING, PLATFORM_OWNER_CONFLICT' })
  @ApiUnprocessableEntityResponse({ description: 'CONFIG_OPTIONS_INVALID, CONFIG_CARCASS_INVALID' })
  create(@Body() dto: CreateConfigLineDto, @CurrentUser() admin: AuthUser) {
    return this.lines.createLine(dto, admin);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change name, status, carcass defaults or options (add or hide only); compare-and-set on contentVersion' })
  @ApiConflictResponse({ description: 'CONFIG_LINE_VERSION_CONFLICT' })
  @ApiUnprocessableEntityResponse({ description: 'CONFIG_OPTIONS_INVALID, CONFIG_CARCASS_INVALID' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateConfigLineDto, @CurrentUser() admin: AuthUser) {
    return this.lines.updateLine(id, dto, admin);
  }

  @Post(':id/templates')
  @ApiOperation({ summary: 'Create a template product (price 0, mutfak-modulu, platform owner) with revision 1, moderated at write' })
  @ApiConflictResponse({ description: 'CONFIG_LINE_NOT_PLATFORM, CONFIG_CATEGORY_MISSING' })
  @ApiUnprocessableEntityResponse({ description: 'CONFIG_PAYLOAD_INVALID' })
  createTemplate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateConfigTemplateDto, @CurrentUser() admin: AuthUser) {
    return this.lines.createTemplate(id, dto, admin);
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('catalog')
@Controller('admin/config-templates')
export class AdminConfigTemplatesController {
  constructor(private readonly lines: ConfigLinesService) {}

  @Post(':productId/revisions')
  @ApiOperation({ summary: 'Append revision baseRev + 1 and move the template to it' })
  @ApiConflictResponse({ description: 'REVISION_CONFLICT (details.currentRev)' })
  @ApiUnprocessableEntityResponse({ description: 'CONFIG_PAYLOAD_INVALID' })
  createRevision(@Param('productId', ParseUUIDPipe) productId: string, @Body() dto: CreateConfigRevisionDto, @CurrentUser() admin: AuthUser) {
    return this.lines.createRevision(productId, dto, admin);
  }

  @Get(':productId/revisions')
  @ApiOperation({ summary: 'Revision history of a template, newest first' })
  revisions(@Param('productId', ParseUUIDPipe) productId: string) {
    return this.lines.revisions(productId);
  }
}
