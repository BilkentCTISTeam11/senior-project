import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { ErrorResponse } from '../common/error.response';
import { ContentsQuery, CreateConnectionDto, CreateLevelDto, MoveSpaceDto, PlanRoomsQuery, UpdateConnectionDto, UpdateHomeDto, UpdateLevelDto, UpdatePlacementsDto, UpdateSpaceDto } from './dto/home.dto';
import { HomeContentsResponse, HomeDetailResponse, HomePlanRoomsResponse, HomeSummaryResponse } from './dto/home.response';
import { HomesService } from './homes.service';

/** P3-0 home model primitives (docs/tasks/mobile/P3-0-home-model.md §5). Foreign or unknown ids answer 404. */
@ApiTags('homes')
@ApiBearerAuth()
@CustomerOnly()
@Controller('homes')
export class HomesController {
  constructor(private readonly homes: HomesService) {}

  @Get()
  @ApiOperation({ summary: 'My homes (live), each with its name, counts and primary room' })
  @ApiOkResponse({ type: HomeSummaryResponse, isArray: true })
  list(@CurrentUser() user: AuthUser) {
    return this.homes.list(user.id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Home with levels, live spaces (room geometry and openings) and connections' })
  @ApiOkResponse({ type: HomeDetailResponse })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.homes.get(user.id, id);
  }

  @Get(':id/contents')
  @ApiOperation({
    summary: 'Furniture boxes of the placed rooms of one level (captured objects after the latest design’s edits), with an ETag',
    description:
      'P3-3e-3: per room `{ i, c, x, y, z, w, d, h, r, k? }` in the room frame (`y` is the box bottom). Hidden and replaced objects (the room’s latest live design) are absent; ' +
      'ceiling, structure, opening and surface objects never leave the server. At most 400 boxes per level (largest volume first); `truncated` counts the rest and `skipped` the dropped ones by rule. ' +
      'The ETag covers each room’s `updated_at` and its latest design’s id, version and `updated_at` (not the home’s), is computed before any object is read, and `If-None-Match` answers 304. Owner only; a foreign home or a level of another home is 404.',
  })
  @ApiOkResponse({ type: HomeContentsResponse })
  @ApiResponse({ status: 304, description: 'Not modified (If-None-Match matches the ETag)' })
  @ApiNotFoundResponse({ type: ErrorResponse })
  async contents(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ContentsQuery,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.homes.contents(user.id, id, query.levelId, ifNoneMatch);
    res.setHeader('ETag', result.etag);
    res.setHeader('Cache-Control', 'private, no-cache');
    if (result.status === 304) {
      res.status(304);
      return undefined;
    }
    return result.body;
  }

  @Get(':id/plan-rooms')
  @ApiOperation({
    summary: 'The placed rooms of the home as a ceiling plan needs them, without any design (PRO-V2-11)',
    description:
      'Per placed live room the parts of its document that a plan draws: outline, ceiling, walls, openings, structures, raised and dropped areas, and of the scanned objects only the lights. ' +
      'No room names, prices, pictures or links. A room whose document cannot be read comes with `invalid` and the answer stays 200. Owner only; a foreign home and a foreign or unknown level are 404.',
  })
  @ApiOkResponse({ type: HomePlanRoomsResponse })
  @ApiNotFoundResponse({ type: ErrorResponse })
  planRooms(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query() query: PlanRoomsQuery) {
    return this.homes.planRooms(user.id, id, query.levelId);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Rename (null follows the primary room) and/or set the plan-export fields outerWallThickness (0.05..1.0 m) and northAngle (radians) and the P3-9 exterior settings (an object replaces, null clears, 400 EXTERIOR_INVALID); an empty body is 400; stale baseUpdatedAt → 409 HOME_CHANGED' })
  @ApiOkResponse({ type: HomeDetailResponse })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateHomeDto) {
    return this.homes.updateHome(user.id, id, dto);
  }

  @Post(':id/levels')
  @ApiOperation({ summary: 'Add a level on top of the stacking order (at most 20, 422 HOME_LIMIT)' })
  @ApiCreatedResponse({ type: HomeDetailResponse })
  addLevel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateLevelDto) {
    return this.homes.addLevel(user.id, id, dto);
  }

  @Patch(':id/levels/:levelId')
  @ApiOperation({ summary: 'Rename, set elevation or move a level in the stacking order (the others shift)' })
  @ApiOkResponse({ type: HomeDetailResponse })
  updateLevel(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('levelId', ParseUUIDPipe) levelId: string,
    @Body() dto: UpdateLevelDto,
  ) {
    return this.homes.updateLevel(user.id, id, levelId, dto);
  }

  @Delete(':id/levels/:levelId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete an empty level; 409 LEVEL_NOT_EMPTY with live rooms, 409 LAST_LEVEL for the only one' })
  @ApiNoContentResponse()
  removeLevel(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('levelId', ParseUUIDPipe) levelId: string,
  ) {
    return this.homes.removeLevel(user.id, id, levelId);
  }

  @Patch(':id/spaces/:spaceId')
  @ApiOperation({ summary: 'Place a space: level, kind, room type and transform into the home frame' })
  @ApiOkResponse({ type: HomeDetailResponse })
  updateSpace(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Body() dto: UpdateSpaceDto,
  ) {
    return this.homes.updateSpace(user.id, id, spaceId, dto);
  }

  @Put(':id/placements')
  @ApiOperation({
    summary: 'Place several rooms by hand: one atomic write of their poses in the home frame',
    description:
      'P3-3d. Body: { baseUpdatedAt (required), spaces: [{ id, x, z, rotationY }] } (1 to 200 live spaces of this home, each at most once). ' +
      'The server compares each pose with the stored one (never trusts a client delta): a pose equal within 1e-6 is not a move and keeps ' +
      'captureManaged; every moved space becomes placed and captureManaged false, and a placed, capture-managed one records its scan pose ' +
      '(scanPose) the first time. A STAIR whose lower space moved (placed before or not: it was authored against the stored pose) is re-based ' +
      'so it keeps its place in the room (origin and direction only; the source stays); a moved upper space does not move the stair. Only ' +
      'the stair overlap rule is checked, only for the re-written stairs and not between two stairs of one lower space. E22d: every STAIR is also ' +
      'checked against the walls, columns and shared walls of the home on the final state; the write is refused when a stair whose endpoint moved, a ' +
      'stair that was clear before, or one whose conflict involves a moved room now runs into a solid (an unchanged legacy conflict elsewhere does ' +
      'not block). Sending a space’s ' +
      'scanPose back (within 1e-6; rotations compared as angles) restores it: the space gets exactly that pose, scanPose null and ' +
      'captureManaged true again. A write that moves nothing answers the current home without taking the lock or bumping updatedAt, ' +
      'also with a stale baseUpdatedAt (a retry after a lost response succeeds). Answers the home detail.',
  })
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOkResponse({ type: HomeDetailResponse })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'VALIDATION_FAILED (body, a space listed twice, missing baseUpdatedAt)' })
  @ApiNotFoundResponse({ type: ErrorResponse, description: 'NOT_FOUND: home unknown or another user’s; a space that is not a live space of this home (details.spaceId)' })
  @ApiConflictResponse({ type: ErrorResponse, description: 'HOME_CHANGED (stale baseUpdatedAt), STAIR_OVERLAP (details.otherId) or STAIR_GEOMETRY_CONFLICT (details.connectionId, total and up to 5 conflicts: spaceId, obstacleId, obstaclePart, stairPart, kind, rounded witness): nothing is written' })
  @ApiUnprocessableEntityResponse({ type: ErrorResponse, description: 'STAIR_PARAMS: a re-based stair would leave the valid range of the home frame (details.connectionId); STAIR_GEOMETRY_UNRESOLVED: the geometry around an affected stair cannot be verified (details.connectionId, spaceIds)' })
  @ApiTooManyRequestsResponse({ type: ErrorResponse, description: 'RATE_LIMITED' })
  updatePlacements(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePlacementsDto) {
    return this.homes.updatePlacements(user.id, id, dto);
  }

  @Post(':id/spaces/move')
  @HttpCode(200)
  @ApiOperation({ summary: 'Move a single-room home’s room into this home (409 SOURCE_HOME_NOT_SINGLE otherwise)' })
  @ApiOkResponse({ type: HomeDetailResponse })
  move(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MoveSpaceDto) {
    return this.homes.moveSpace(user.id, id, dto);
  }

  @Post(':id/connections')
  @ApiOperation({ summary: 'Connect two spaces (or one to outside) through openings; each opening at most once' })
  @ApiCreatedResponse({ type: HomeDetailResponse })
  @ApiConflictResponse({ type: ErrorResponse, description: 'STAIR_OVERLAP, or E22d STAIR_GEOMETRY_CONFLICT: the stair runs into a wall, column or shared wall of the home (details: total and up to 5 conflicts); not raised when the body has acknowledgeConflicts true (P3-6n)' })
  @ApiUnprocessableEntityResponse({ type: ErrorResponse, description: 'E22d STAIR_GEOMETRY_UNRESOLVED: the geometry around the stair cannot be verified (details.spaceIds); also STAIR_PARAMS, STAIR_ROOM_NOT_ELIGIBLE, STAIR_FLOOR_HEIGHT; P3-6n STAIR_FOOTPRINT_OUTSIDE_ROOM (details.spaceId): the stair footprint is not inside its lower room (checked after STAIR_OVERLAP and before the solid check); STAIR_GEOMETRY_UNRESOLVED is also raised with acknowledgeConflicts' })
  addConnection(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateConnectionDto) {
    return this.homes.addConnection(user.id, id, dto);
  }

  @Patch(':id/connections/:connectionId')
  @ApiOperation({
    summary: 'Edit a STAIR connection (params and/or spaces); a CAPTURE stair becomes USER; stale baseUpdatedAt → 409 HOME_CHANGED',
  })
  @ApiOkResponse({ type: HomeDetailResponse })
  @ApiConflictResponse({ type: ErrorResponse, description: 'HOME_CHANGED, STAIR_OVERLAP, or E22d STAIR_GEOMETRY_CONFLICT: the saved stair (also with unchanged params) runs into a wall, column or shared wall; an existing invalid row stays readable but must resolve the conflict to be saved, unless the body has acknowledgeConflicts true (P3-6n)' })
  @ApiUnprocessableEntityResponse({ type: ErrorResponse, description: 'E22d STAIR_GEOMETRY_UNRESOLVED (details.spaceIds); also STAIR_PARAMS, STAIR_ROOM_NOT_ELIGIBLE; P3-6n STAIR_FOOTPRINT_OUTSIDE_ROOM (details.spaceId) only when the PATCH changes the footprint or the lower space (a railing-only PATCH of a legacy stair is not blocked); STAIR_GEOMETRY_UNRESOLVED is also raised with acknowledgeConflicts' })
  updateConnection(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('connectionId', ParseUUIDPipe) connectionId: string,
    @Body() dto: UpdateConnectionDto,
  ) {
    return this.homes.updateConnection(user.id, id, connectionId, dto);
  }

  @Delete(':id/connections/:connectionId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a connection' })
  @ApiNoContentResponse()
  removeConnection(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('connectionId', ParseUUIDPipe) connectionId: string,
  ) {
    return this.homes.removeConnection(user.id, id, connectionId);
  }
}
