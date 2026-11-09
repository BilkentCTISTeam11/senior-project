import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { CreateConnectionDto, CreateLevelDto, MoveSpaceDto, UpdateConnectionDto, UpdateHomeDto, UpdateLevelDto, UpdateSpaceDto } from './dto/home.dto';
import { HomeDetailResponse, HomeSummaryResponse } from './dto/home.response';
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

  @Patch(':id')
  @ApiOperation({ summary: 'Rename (null follows the primary room); stale baseUpdatedAt → 409 HOME_CHANGED' })
  @ApiOkResponse({ type: HomeDetailResponse })
  rename(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateHomeDto) {
    return this.homes.rename(user.id, id, dto.name, dto.baseUpdatedAt);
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
  addConnection(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateConnectionDto) {
    return this.homes.addConnection(user.id, id, dto);
  }

  @Patch(':id/connections/:connectionId')
  @ApiOperation({
    summary: 'Edit a STAIR connection (params and/or spaces); a CAPTURE stair becomes USER; stale baseUpdatedAt → 409 HOME_CHANGED',
  })
  @ApiOkResponse({ type: HomeDetailResponse })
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
