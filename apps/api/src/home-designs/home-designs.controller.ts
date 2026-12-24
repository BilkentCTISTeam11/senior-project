import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiHeader,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { parseSceneCapabilities, SCENE_CAPABILITIES_HEADER } from '@keyif/scene-schema';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { ErrorResponse } from '../common/error.response';
import { ContentsQuery, PlanRoomsQuery } from '../homes/dto/home.dto';
import { HomeContentsResponse, HomePlanRoomsResponse } from '../homes/dto/home.response';
import { BadRequestException } from '@nestjs/common';
import { ApplyHomeDesignDto, CreateHomeDesignDto, HomeDesignCostQuery, RenameHomeDesignDto } from './dto/home-design.dto';
import { HomeDesignApplyResponse, HomeDesignCostResponse, HomeDesignFurnitureResponse, HomeDesignMemberResponse, HomeDesignResponse } from './dto/home-design.response';
import { HomeDesignsService } from './home-designs.service';

/**
 * P3-7 S1/S2 (docs/tasks/mobile/P3-7-home-wide-design.md Rev 4): named sets of per-room designs of one home. Owner only; foreign, unknown
 * and soft-deleted ids answer 404. No answer carries a whole scene (`plan-rooms` has its ceiling part).
 */
@ApiTags('home-designs')
@ApiBearerAuth()
@CustomerOnly()
@Controller()
export class HomeDesignsController {
  constructor(private readonly sets: HomeDesignsService) {}

  @Post('homes/:id/designs')
  @ApiOperation({
    summary: 'Create a home design set (one quota unit)',
    description:
      'A set is ONE design right with or without members. `adopt: LATEST` moves each live room’s newest standalone design of this home into the set (they stop being separate units, so it works at a full quota); ' +
      '`NONE` (default) makes an empty set. 403 QUOTA_EXCEEDED over the plan’s design quota, 422 HOME_LIMIT beyond 5 live sets per home.',
  })
  @ApiCreatedResponse({ type: HomeDesignResponse })
  @ApiBadRequestResponse({ type: ErrorResponse })
  @ApiForbiddenResponse({ type: ErrorResponse, description: 'QUOTA_EXCEEDED' })
  @ApiNotFoundResponse({ type: ErrorResponse })
  @ApiUnprocessableEntityResponse({ type: ErrorResponse, description: 'HOME_LIMIT: at most 5 live sets per home' })
  create(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateHomeDesignDto) {
    return this.sets.create(user.id, id, dto);
  }

  @Get('homes/:id/designs')
  @ApiOperation({ summary: 'The live design sets of a home, oldest first, each with its member designs (slim: no scenes)' })
  @ApiOkResponse({ type: HomeDesignResponse, isArray: true })
  @ApiNotFoundResponse({ type: ErrorResponse })
  list(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sets.list(user.id, id);
  }

  @Get('home-designs/:id')
  @ApiOperation({ summary: 'One design set with its member designs (slim: no scenes)' })
  @ApiOkResponse({ type: HomeDesignResponse })
  @ApiNotFoundResponse({ type: ErrorResponse })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sets.get(user.id, id);
  }

  @Patch('home-designs/:id')
  @ApiOperation({ summary: 'Rename a design set' })
  @ApiOkResponse({ type: HomeDesignResponse })
  @ApiBadRequestResponse({ type: ErrorResponse })
  @ApiNotFoundResponse({ type: ErrorResponse })
  rename(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RenameHomeDesignDto) {
    return this.sets.rename(user.id, id, dto.name);
  }

  @Delete('home-designs/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a design set and its member designs (soft delete)' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ type: ErrorResponse })
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.sets.remove(user.id, id);
  }

  @Put('home-designs/:id/members/:roomId')
  @ApiOperation({
    summary: 'Ensure the room has a design in this set (idempotent)',
    description:
      'Answers the room’s live member design of the set, creating an empty one when there is none (what "Tasarla" calls before opening `/editor/<designId>`). Adds no quota unit. ' +
      'The room must be a live room of the set’s home, else 404. Two racing calls give one member.',
  })
  @ApiOkResponse({ type: HomeDesignMemberResponse })
  @ApiNotFoundResponse({ type: ErrorResponse })
  ensureMember(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('roomId', ParseUUIDPipe) roomId: string) {
    return this.sets.ensureMember(user.id, id, roomId);
  }

  @Get('home-designs/:id/contents')
  @ApiOperation({
    summary: 'Furniture boxes of one level: the scan with this set’s member edits applied plus the members’ design items, with an ETag',
    description:
      'Same wire body as `GET /homes/:id/contents`, but a room’s `capturedEdits` come from THIS set’s member design (a room without a member shows the raw scan, not another design of the room). ' +
      'Also carries the member designs’ placed items as boxes (`c` = `unknown`, `y` the bottom; stretched, configured and run members at their own size; door/window products and ceiling-anchored items are not boxes), sharing the one per-level cap of 400 with the scan boxes. ' +
      'The ETag covers the room and member versions of this set and the newest update of the products its items use (its own recipe version); `If-None-Match` answers 304. Owner only; a foreign set or a level of another home is 404.',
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
    const result = await this.sets.contents(user.id, id, query.levelId, ifNoneMatch);
    res.setHeader('ETag', result.etag);
    res.setHeader('Cache-Control', 'private, no-cache');
    if (result.status === 304) {
      res.status(304);
      return undefined;
    }
    return result.body;
  }

  @Post('home-designs/:id/apply')
  @HttpCode(200)
  @ApiHeader({
    name: SCENE_CAPABILITIES_HEADER,
    required: false,
    description: 'The scene capabilities the client can save without loss, as on `PUT /designs/:id` (each target design is saved through the same rules).',
  })
  @ApiOperation({
    summary: 'Bulk finish: one floor, wall, ceiling or baseboard on several rooms at once, all or nothing',
    description:
      'The body is an operation, never a scene: `op` (SET_FLOOR, SET_DEFAULT_WALL, SET_CEILING, SET_BASEBOARD), `value` (a MaterialRef) xor `restore` (the inverse: `{roomId: previous value | null}`), ' +
      '`target` (`{levelId}` or `{roomIds}`, at most 64 rooms) and `baseVersions` (`{designId: version}` of every existing member design of the target). Zone floors (`designZones`) keep their own finish (`zonesKept`). ' +
      'A target room without a member gets one (no quota unit). Every design runs the full save path. One transaction: a stale or missing base version is 409 VERSION_CONFLICT `details.designIds`, a BLOCK in any room is 400 PLACEMENT_BLOCKED ' +
      '`details.perRoom`, and nothing is written. The answer carries the new versions and, per room, the previous value of the touched field: undo is this call again with `restore` and those versions (409 after any further edit). Owner only.',
  })
  @ApiOkResponse({ type: HomeDesignApplyResponse })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'VALIDATION_FAILED, PLACEMENT_BLOCKED (details.perRoom), NO_TARGET_ROOMS, ROOM_NOT_DESIGNABLE' })
  @ApiConflictResponse({ type: ErrorResponse, description: 'VERSION_CONFLICT (details.designIds), SCENE_CAPABILITY_REQUIRED' })
  @ApiNotFoundResponse({ type: ErrorResponse })
  apply(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApplyHomeDesignDto,
    @Headers(SCENE_CAPABILITIES_HEADER.toLowerCase()) capabilities?: string,
  ) {
    return this.sets.apply(user.id, id, dto, parseSceneCapabilities(capabilities));
  }

  @Get('home-designs/:id/furniture')
  @ApiOperation({
    summary: 'The placed products of the set’s member designs, for the furniture layout plan (PRO-V1-3)',
    description:
      'Every placed live room of the set’s home that has a member design, all levels: its items with room-frame position, yaw and product size, plus product name, variant and vendor from the same catalogue as the cost sheet. ' +
      'Position, yaw and skips are those of the contents boxes (door/window products, ceiling items, footprints under 10 cm and items outside the room are left out); surface guests are left out; the size is not clamped to the ceiling. ' +
      'Items whose product is no longer in the catalogue are counted in `skipped.unknownProduct`. Owner only; a foreign set is 404.',
  })
  @ApiOkResponse({ type: HomeDesignFurnitureResponse })
  @ApiNotFoundResponse({ type: ErrorResponse })
  furniture(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sets.furniture(user.id, id);
  }

  @Get('home-designs/:id/plan-rooms')
  @ApiOperation({
    summary: 'The placed rooms of the set’s home with the ceiling part of the set’s member designs (PRO-V2-11)',
    description:
      'The rooms of `GET /homes/:id/plan-rooms`, each with the design zones (without the zone’s `name`), the edits of the scanned lights and the ceiling items of its member design in this set (`scene` is null without one), ' +
      'each with its size, and once per product the fixture type and category, off-platform products included. No product, vendor, supplier or room names, no prices, pictures or links. ' +
      'A document or scene that cannot be read is null, its room says so in `invalid`, and the answer stays 200. Owner only; a foreign set and a foreign or unknown level are 404.',
  })
  @ApiOkResponse({ type: HomePlanRoomsResponse })
  @ApiNotFoundResponse({ type: ErrorResponse })
  planRooms(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query() query: PlanRoomsQuery) {
    return this.sets.planRooms(user.id, id, query.levelId);
  }

  @Get('home-designs/:id/cost')
  @ApiOperation({
    summary: 'The cost of the set’s member designs, per room and together',
    description:
      'Per room: the member design’s own cost summary (exactly what `GET /designs/:id` answers as `cost`). Together: the total (sum of the rooms’ totals), vendors, product lines and finish lines merged over the rooms; configured and run lines (never priced) with their room. ' +
      '`rooms` (optional, comma-separated, at most 100) narrows it to those rooms, each of which must be a live room of the set’s home (else 404); a room without a member is omitted. One catalogue load serves all the members; no validation pass. Owner only.',
  })
  @ApiOkResponse({ type: HomeDesignCostResponse })
  @ApiBadRequestResponse({ type: ErrorResponse })
  @ApiNotFoundResponse({ type: ErrorResponse })
  cost(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query() query: HomeDesignCostQuery) {
    return this.sets.cost(user.id, id, roomIdsOf(query.rooms));
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `?rooms=a,b`: absent or empty is "all"; more than 100 ids or a non-uuid is 400. */
function roomIdsOf(raw: string | undefined): string[] | undefined {
  if (raw === undefined || raw === '') return undefined;
  const ids = raw.split(',');
  if (ids.length > 100 || ids.some((id) => !UUID.test(id)))
    throw new BadRequestException({ code: 'VALIDATION_FAILED', message: '`rooms` must be at most 100 comma-separated room ids.' });
  return ids;
}
