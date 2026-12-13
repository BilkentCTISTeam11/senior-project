import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AdminAreas } from '../admin/admin-access';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { Role } from '../generated/prisma/client';
import {
  CreateModularRevisionDto,
  CreateModularSystemDto,
  ModularCandidatesQueryDto,
  ModularSystemListQueryDto,
  PutModularMappingDto,
  UpdateModularSystemDto,
} from './modular-systems.dto';
import {
  ModularCandidatePageResponse,
  ModularMappingWriteResponse,
  ModularRevisionCreatedResponse,
  ModularAdminRevisionResponse,
  ModularSystemDetailResponse,
  ModularSystemPageResponse,
  ModularSystemResponse,
  ModularValidateResponse,
} from './modular-systems.responses';
import { ModularSystemsService } from './modular-systems.service';

/** Every admin modular read (list, detail, revision, candidates) shares this limit; the writes keep the global default. */
const THROTTLE = { default: { limit: 120, ttl: 60_000 } };
const MAPPING_REASONS = 'key_unknown, footprint {dw, dd} (cm), product_shape, vendor, category, variant_owner, taken, deleted, duplicate';

/**
 * MOD-1b §4 — admin authoring of modular systems (the catalogue area: MODERATOR and VENDOR_OPS write, ANALYST reads).
 * Works whatever MODULAR_ENABLED says; staff-authored content is moderated at write. Every write is audited in its
 * transaction and compare-and-set on `contentVersion` (`baseRev` for revisions).
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('catalog')
@Controller('admin/modular-systems')
export class AdminModularSystemsController {
  constructor(private readonly systems: ModularSystemsService) {}

  @Get()
  @Throttle(THROTTLE)
  @ApiOperation({ summary: 'Modular systems, newest first, 100 per page' })
  @ApiOkResponse({ type: ModularSystemPageResponse })
  list(@Query() query: ModularSystemListQueryDto) {
    return this.systems.list(query);
  }

  @Get(':id')
  @Throttle(THROTTLE)
  @ApiOperation({ summary: 'One system: current payload, revision list and the mapping with product name, dims and status' })
  @ApiOkResponse({ type: ModularSystemDetailResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND' })
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.systems.detail(id);
  }

  @Get(':id/revisions/:rev')
  @Throttle(THROTTLE)
  @ApiOperation({ summary: 'One revision of a system in any status (read-only, the admin history)' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'rev', schema: { type: 'integer', minimum: 1 }, description: 'Revision number (from 1).' })
  @ApiOkResponse({ type: ModularAdminRevisionResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND' })
  revision(@Param('id', ParseUUIDPipe) id: string, @Param('rev', ParseIntPipe) rev: number) {
    return this.systems.revision(id, rev);
  }

  @Get(':id/candidates')
  @Throttle(THROTTLE)
  @ApiOperation({
    summary: "The system vendor's non-deleted products in the system category subtree (the mapping picker), by name, 50 per page",
    description: 'Vendor and category come from the system. `q` is a case-insensitive name search.',
  })
  @ApiOkResponse({ type: ModularCandidatePageResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND' })
  candidates(@Param('id', ParseUUIDPipe) id: string, @Query() query: ModularCandidatesQueryDto) {
    return this.systems.candidates(id, query);
  }

  @Post()
  @ApiOperation({ summary: 'Create a DRAFT system of a vendor under its kind\'s root category (SOFA: moduler-kanepe, STORAGE: depolama) or a descendant; the kind is immutable' })
  @ApiCreatedResponse({ type: ModularSystemResponse })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'MODULAR_SLUG_TAKEN' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: 'MODULAR_CATEGORY_INVALID (details.kind, details.root); MODULAR_VENDOR_INVALID (no such vendor)' })
  create(@Body() dto: CreateModularSystemDto, @CurrentUser() admin: AuthUser) {
    return this.systems.create(dto, admin);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change name or status (DRAFT -> ACTIVE, ACTIVE <-> HIDDEN; ACTIVE runs the preconditions); compare-and-set on contentVersion' })
  @ApiOkResponse({ type: ModularSystemResponse, description: 'The system; values equal to the stored ones change nothing (no version bump, no audit).' })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: 'NOTHING_TO_UPDATE' })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'MODULAR_SYSTEM_VERSION_CONFLICT (details.contentVersion)' })
  @ApiUnprocessableEntityResponse({
    type: ApiErrorDto,
    description:
      'MODULAR_STATUS_INVALID (details.reasons: path:<from>-><to>; ACTIVE preconditions no-revision, payload:<reason>, coverage:<preset>, hidden:<module>:<finish>, footprint:<module>:<finish>)',
  })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateModularSystemDto, @CurrentUser() admin: AuthUser) {
    return this.systems.update(id, dto, admin);
  }

  @Post(':id/revisions')
  @ApiOperation({ summary: 'Append revision (baseRev ?? 0) + 1 and move the system to it; baseRev is the compare-and-set token' })
  @ApiCreatedResponse({ type: ModularRevisionCreatedResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'MODULAR_REVISION_CONFLICT (details.currentRev)' })
  @ApiUnprocessableEntityResponse({
    type: ApiErrorDto,
    description:
      'MODULAR_PAYLOAD_INVALID (details.reasons: schema:<path> and validateModularRevPayload reasons, incl. MOD-9a type-kind:<module> and free-kind:<module>; while ACTIVE or HIDDEN footprint:<module>:<finish> of mapped products); MODULAR_ACTIVE_COVERAGE (details.presets)',
  })
  createRevision(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateModularRevisionDto, @CurrentUser() admin: AuthUser) {
    return this.systems.createRevision(id, dto, admin);
  }

  @Put(':id/mapping')
  @ApiOperation({ summary: 'Set and remove module × finish -> product (variant) rows in one transaction (≤ 800 each); compare-and-set on contentVersion' })
  @ApiOkResponse({ type: ModularMappingWriteResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'MODULAR_SYSTEM_VERSION_CONFLICT (details.contentVersion)' })
  @ApiUnprocessableEntityResponse({
    type: ApiErrorDto,
    description: `MODULAR_MAPPING_INVALID (details.entries: [{index, reason}], reasons ${MAPPING_REASONS}; a commit-time refusal has no index); MODULAR_ACTIVE_COVERAGE (details.presets)`,
  })
  putMapping(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PutModularMappingDto, @CurrentUser() admin: AuthUser) {
    return this.systems.putMapping(id, dto, admin);
  }

  // A POST although it writes nothing (it computes layouts over the whole payload): `adminMay` therefore refuses ANALYST,
  // the read-only role, here. That is accepted (MOD-1b §4) and covered by the role-matrix e2e.
  @Post(':id/validate')
  @HttpCode(200)
  @ApiOperation({ summary: 'No writes: payload issues, each preset laid out (transforms, bounds) and the module × finish coverage matrix' })
  @ApiOkResponse({ type: ModularValidateResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'NOT_FOUND' })
  validate(@Param('id', ParseUUIDPipe) id: string) {
    return this.systems.validate(id);
  }
}
