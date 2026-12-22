import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { AdminAreas } from '../admin/admin-access';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../generated/prisma/client';
import { CreateConfigLineDto, CreateConfigRevisionDto, CreateConfigTemplateDto, UpdateConfigLineDto } from './config-lines.dto';
import {
  ConfigLineDetailResponse,
  ConfigLineResponse,
  ConfigLineSummaryResponse,
  ConfigRevisionCreatedResponse,
  ConfigRevisionHistoryResponse,
  ConfigTemplateCreatedResponse,
} from './config-lines.responses';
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
  @ApiOkResponse({ type: [ConfigLineSummaryResponse] })
  list() {
    return this.lines.list();
  }

  @Get(':id')
  @ApiOperation({ summary: 'One line: option catalogue, carcass defaults, templates and their current revisions' })
  @ApiOkResponse({ type: ConfigLineDetailResponse })
  @ApiNotFoundResponse({ description: 'NOT_FOUND' })
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.lines.detail(id);
  }

  @Post()
  @ApiOperation({ summary: 'Create a platform line (DRAFT); creates the SUSPENDED platform owner on first use' })
  @ApiCreatedResponse({ type: ConfigLineResponse })
  @ApiConflictResponse({ description: 'CONFIG_LINE_SLUG_TAKEN, PLATFORM_OWNER_PLAN_MISSING, PLATFORM_OWNER_CONFLICT' })
  @ApiUnprocessableEntityResponse({ description: 'CONFIG_OPTIONS_INVALID, CONFIG_CARCASS_INVALID' })
  create(@Body() dto: CreateConfigLineDto, @CurrentUser() admin: AuthUser) {
    return this.lines.createLine(dto, admin);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change name, status, carcass defaults or options (add, hide or relabel only); compare-and-set on contentVersion' })
  @ApiOkResponse({ type: ConfigLineResponse, description: 'The line; values equal to the stored ones change nothing (no version bump, no audit).' })
  @ApiBadRequestResponse({ description: 'NOTHING_TO_UPDATE (no field sent)' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND' })
  @ApiConflictResponse({ description: 'CONFIG_LINE_VERSION_CONFLICT; CONFIG_CARCASS_FROZEN (carcass defaults after DRAFT); CONFIG_LINE_PUBLISHED (back to DRAFT)' })
  @ApiUnprocessableEntityResponse({ description: 'CONFIG_OPTIONS_INVALID; CONFIG_CARCASS_INVALID (incl. leaving DRAFT without all six keys, or new defaults a template cannot be built with: details.infeasible)' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateConfigLineDto, @CurrentUser() admin: AuthUser) {
    return this.lines.updateLine(id, dto, admin);
  }

  @Post(':id/templates')
  @ApiOperation({ summary: 'Create a template product (price 0, the reserved leaf of the line kind, platform owner) with revision 1, moderated at write' })
  @ApiCreatedResponse({ type: ConfigTemplateCreatedResponse })
  @ApiNotFoundResponse({ description: 'NOT_FOUND (line)' })
  @ApiConflictResponse({ description: 'CONFIG_LINE_NOT_PLATFORM, CONFIG_CATEGORY_MISSING' })
  @ApiUnprocessableEntityResponse({ description: 'CONFIG_PAYLOAD_INVALID (incl. well-known option registry issues and feasibility: the first infeasible combination in details.infeasible)' })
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
  @ApiOperation({ summary: 'Append revision baseRev + 1 and move the template to it (optionally with a new default size)' })
  @ApiCreatedResponse({ type: ConfigRevisionCreatedResponse })
  @ApiNotFoundResponse({ description: 'NOT_FOUND (template)' })
  @ApiConflictResponse({ description: 'REVISION_CONFLICT (details.currentRev)' })
  @ApiUnprocessableEntityResponse({ description: 'CONFIG_PAYLOAD_INVALID (incl. well-known option registry issues and feasibility: the first infeasible combination in details.infeasible)' })
  createRevision(@Param('productId', ParseUUIDPipe) productId: string, @Body() dto: CreateConfigRevisionDto, @CurrentUser() admin: AuthUser) {
    return this.lines.createRevision(productId, dto, admin);
  }

  @Get(':productId/revisions')
  @ApiOperation({ summary: 'Revision history of a template, newest first' })
  @ApiOkResponse({ type: ConfigRevisionHistoryResponse })
  @ApiNotFoundResponse({ description: 'NOT_FOUND' })
  revisions(@Param('productId', ParseUUIDPipe) productId: string) {
    return this.lines.revisions(productId);
  }
}
