import { Body, Controller, Delete, Get, Header, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { ErrorResponse } from '../common/error.response';
import { BuildingsService } from './buildings.service';
import {
  BuildingLevelInputDto,
  CreateBuildingDto,
  CreateBuildingUnitDto,
  FootprintsQuery,
  ReorderBuildingLevelsDto,
  UpdateBuildingDto,
  UpdateBuildingLevelDto,
  UpdateBuildingUnitDto,
  UpdateUnitPlacementsDto,
} from './dto/building.dto';
import {
  BuildingDetailResponse,
  BuildingLevelResponse,
  BuildingResponse,
  BuildingSummaryResponse,
  BuildingUnitResponse,
  FacadeResponse,
  FootprintsResponse,
  MassingResponse,
  UnitPlacementsResponse,
} from './dto/building.response';

/** P3-8a building model (docs/tasks/mobile/P3-8a-building-model.md §5). The owner only; foreign or unknown ids answer 404. */
@ApiTags('buildings')
@ApiBearerAuth()
@CustomerOnly()
@Controller('buildings')
export class BuildingsController {
  constructor(private readonly buildings: BuildingsService) {}

  @Get()
  @ApiOperation({ summary: 'My buildings with level and unit counts' })
  @ApiOkResponse({ type: BuildingSummaryResponse, isArray: true })
  list(@CurrentUser() user: AuthUser) {
    return this.buildings.list(user.id);
  }

  @Post()
  @ApiOperation({
    summary: 'Create a building (and optional levels, sorted by elevation); quota check under the user lock',
    description: 'The free plan has no building quota (403 QUOTA_EXCEEDED, action building.create); premium plans allow 3. Answers the detail shape of GET /buildings/:id.',
  })
  @ApiCreatedResponse({ type: BuildingDetailResponse })
  @ApiForbiddenResponse({ type: ErrorResponse, description: 'QUOTA_EXCEEDED (action building.create)' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateBuildingDto) {
    return this.buildings.create(user.id, dto);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Building, levels, units and the unit schedule',
    description:
      'Units carry home id, name, kind, numbers, placement, level mapping, `removed`, `warnings` (ELEVATION_MISMATCH, CLEAR_HEIGHT, UNMAPPED_LEVEL, OVERLAP: never blocking) and the estimated `roomSummary` ("3+1"). ' +
      'The schedule is computed server-side through the home’s own area table (`homeAreaTable`) on slim per-home reads (columns and the `structures` slice of a document, cached per home version; ' +
      'never a room document in the response): `schedule.areaBasis` is HOME_AREA_TABLE, a unit’s net area equals its home’s table total.',
  })
  @ApiOkResponse({ type: BuildingDetailResponse })
  @ApiNotFoundResponse({ type: ErrorResponse })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.buildings.get(user.id, id);
  }

  @Get(':id/schedule.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="renoda-bina-alan-tablosu.csv"')
  @ApiOperation({ summary: 'The unit schedule as CSV (UTF-8 with BOM, `;` separated, decimal comma); owner only' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'CSV', schema: { type: 'string' } })
  schedule(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.buildings.scheduleCsv(user.id, id);
  }

  @Get(':id/footprints')
  @ApiOperation({
    summary: 'Footprints of every placed unit on one building level (home frame), with an ETag',
    description:
      'Closed (gaps up to 0.5 m) and simplified (at most 64 vertices per ring) outlines of the unit’s placed indoor rooms on the home levels mapped to this building level, read from `rooms.floor_polygon` only. ' +
      'The ETag covers the level, each unit’s home and unit row versions and its mapping; `If-None-Match` answers 304.',
  })
  @ApiOkResponse({ type: FootprintsResponse })
  @ApiResponse({ status: 304, description: 'Not modified (If-None-Match matches the ETag)' })
  @ApiNotFoundResponse({ type: ErrorResponse })
  async footprints(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: FootprintsQuery,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.buildings.footprints(user.id, id, query.levelId, ifNoneMatch);
    res.setHeader('ETag', result.etag);
    res.setHeader('Cache-Control', 'private, no-cache');
    if (result.status === 304) {
      res.status(304);
      return undefined;
    }
    return result.body;
  }

  @Get(':id/massing')
  @ApiOperation({
    summary: 'The massing of the building: every level and every placed unit’s outline with heights and warnings, with an ETag',
    description:
      'For the 3D view (R3-6): per placed unit of a live home and per building level the closed outline in the unit’s HOME frame (inner face, at most 32 vertices per ring; apply `placement`), ' +
      'BUILDING-frame `floorY` (by + the home-frame floor) and `topY` (floorY + the largest ceiling height), and the unit’s `warnings`. Read from plain columns; no document, no room names, no deed area, no bağımsız bölüm number. ' +
      'The ETag covers every building level, each placed unit’s home and unit row versions and its mapping; `If-None-Match` answers 304.',
  })
  @ApiOkResponse({ type: MassingResponse })
  @ApiResponse({ status: 304, description: 'Not modified (If-None-Match matches the ETag)' })
  @ApiNotFoundResponse({ type: ErrorResponse })
  async massing(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.buildings.massing(user.id, id, ifNoneMatch);
    res.setHeader('ETag', result.etag);
    res.setHeader('Cache-Control', 'private, no-cache');
    if (result.status === 304) {
      res.status(304);
      return undefined;
    }
    return result.body;
  }

  @Get(':id/facade')
  @ApiOperation({
    summary: 'The facade body of the building: every placed unit’s rooms and openings (geometry only), the building levels with their kinds, with an ETag',
    description:
      'P3-8e: input of the building exterior (the engine’s `buildBuildingEnvelope`). Per placed unit of a live home: `placement`, `by`, `homeLevels` (home elevation and the building level), the placed rooms ' +
      '(pose, ceiling height, floor polygon in millimetres, `roomType` only OUTDOOR or null) with the opening slice of WINDOW / DOOR / OPENING (id, wallIndex, type, kind, width, height, sillHeight, offset), and `homeDoorAnswers`. ' +
      'Read from plain columns and the opening slice of the room document; never a document, a name, an item, a photo or a deed field. Owner only. ' +
      'The ETag covers every building level (with its kind), each placed unit’s home and unit row versions and its mapping, NOT the building’s `exterior`; `If-None-Match` answers 304.',
  })
  @ApiOkResponse({ type: FacadeResponse })
  @ApiResponse({ status: 304, description: 'Not modified (If-None-Match matches the ETag)' })
  @ApiNotFoundResponse({ type: ErrorResponse })
  async facade(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.buildings.facade(user.id, id, ifNoneMatch);
    res.setHeader('ETag', result.etag);
    res.setHeader('Cache-Control', 'private, no-cache');
    if (result.status === 304) {
      res.status(304);
      return undefined;
    }
    return result.body;
  }

  @Patch(':id/placements')
  @ApiOperation({
    summary: 'Place several units at once: one atomic write of their placements (and `by`) under the building lock',
    description:
      'Body `{ units: [{ homeId, baseUpdatedAt, placement: {bx,bz,bRotationY} | null, by? }] }`, 1 to 50 units, each at most once; `placement` is required (the whole triple, or null for "not placed"). ' +
      'Each `baseUpdatedAt` is that unit’s `updatedAt`: one stale item rejects the whole batch (409 UNIT_CHANGED, `details.homeId` / `details.homeIds`) and nothing is written. ' +
      '404 (`details.homeIds`) for a home that is no unit of this building. Homes are never locked or touched.',
  })
  @ApiOkResponse({ type: UnitPlacementsResponse })
  @ApiBadRequestResponse({ type: ErrorResponse })
  @ApiNotFoundResponse({ type: ErrorResponse })
  @ApiConflictResponse({ type: ErrorResponse, description: 'UNIT_CHANGED' })
  updatePlacements(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUnitPlacementsDto) {
    return this.buildings.updatePlacements(user.id, id, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Rename, set block, kind, north angle or the exterior settings; stale baseUpdatedAt → 409 BUILDING_CHANGED; an empty change is 400' })
  @ApiOkResponse({ type: BuildingResponse })
  @ApiConflictResponse({ type: ErrorResponse, description: 'BUILDING_CHANGED' })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateBuildingDto) {
    return this.buildings.update(user.id, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete the building for good (hard); its units and level mappings go, the homes stay' })
  @ApiNoContentResponse()
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.buildings.remove(user.id, id);
  }

  @Post(':id/levels')
  @ApiOperation({ summary: 'Add a level (placed in the order by elevation; at most 40, 422 BUILDING_LIMIT)' })
  @ApiCreatedResponse({ type: BuildingLevelResponse })
  addLevel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: BuildingLevelInputDto) {
    return this.buildings.addLevel(user.id, id, dto);
  }

  @Put(':id/levels/order')
  @ApiOperation({ summary: 'Rewrite the whole level order: levelIds is a permutation of the building’s levels, lowest first' })
  @ApiOkResponse({ type: BuildingLevelResponse, isArray: true })
  @ApiUnprocessableEntityResponse({ type: ErrorResponse, description: 'LEVEL_ORDER_INVALID (not a permutation)' })
  @ApiConflictResponse({ type: ErrorResponse, description: 'LEVEL_ORDER_BREAKS_MAPPING (details.homeIds)' })
  reorderLevels(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReorderBuildingLevelsDto) {
    return this.buildings.reorderLevels(user.id, id, dto.levelIds);
  }

  @Patch(':id/levels/:levelId')
  @ApiOperation({ summary: 'Rename, set kind or elevation of a level (the order changes only through PUT levels/order)' })
  @ApiOkResponse({ type: BuildingLevelResponse })
  updateLevel(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('levelId', ParseUUIDPipe) levelId: string,
    @Body() dto: UpdateBuildingLevelDto,
  ) {
    return this.buildings.updateLevel(user.id, id, levelId, dto);
  }

  @Delete(':id/levels/:levelId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a level; 409 LEVEL_HAS_UNITS (details.units) while units are mapped to it' })
  @ApiNoContentResponse()
  @ApiConflictResponse({ type: ErrorResponse, description: 'LEVEL_HAS_UNITS' })
  removeLevel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('levelId', ParseUUIDPipe) levelId: string) {
    return this.buildings.removeLevel(user.id, id, levelId);
  }

  @Post(':id/units')
  @ApiOperation({
    summary: 'Add one of my homes as a unit (at most 50 per building)',
    description:
      '422 UNIT_HOME_INVALID when the home is not one of the caller’s live homes, 422 BUILDING_LIMIT at 50 units, 422 MAPPING_INVALID for a bad level mapping; ' +
      '409 HOME_IN_OTHER_BUILDING, UNIT_EXISTS, UNIT_NO_TAKEN, MAPPING_CONFLICT.',
  })
  @ApiCreatedResponse({ type: BuildingUnitResponse })
  @ApiBadRequestResponse({ type: ErrorResponse })
  @ApiUnprocessableEntityResponse({ type: ErrorResponse })
  @ApiConflictResponse({ type: ErrorResponse })
  addUnit(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateBuildingUnitDto) {
    return this.buildings.addUnit(user.id, id, dto);
  }

  @Patch(':id/units/:homeId')
  @ApiOperation({
    summary: 'Edit a unit in one write: kind, numbers, deed area, placement (the whole triple or null), by, replace-all level mappings',
    description: 'Stale baseUpdatedAt (the unit’s) → 409 UNIT_CHANGED; an empty change is 400. The unit row’s updatedAt is bumped on every write, mappings included.',
  })
  @ApiOkResponse({ type: BuildingUnitResponse })
  @ApiConflictResponse({ type: ErrorResponse, description: 'UNIT_CHANGED, UNIT_NO_TAKEN, MAPPING_CONFLICT' })
  @ApiUnprocessableEntityResponse({ type: ErrorResponse, description: 'MAPPING_INVALID' })
  updateUnit(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('homeId', ParseUUIDPipe) homeId: string,
    @Body() dto: UpdateBuildingUnitDto,
  ) {
    return this.buildings.updateUnit(user.id, id, homeId, dto);
  }

  @Delete(':id/units/:homeId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove the home from the building (the home stays)' })
  @ApiNoContentResponse()
  removeUnit(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('homeId', ParseUUIDPipe) homeId: string) {
    return this.buildings.removeUnit(user.id, id, homeId);
  }
}
