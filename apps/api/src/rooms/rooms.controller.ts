import { ConfirmCaptureCheckDto } from './dto/confirm-capture-check.dto';
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { CaptureRoomDto, CreateFromTemplateDto, CreatePolygonRoomDto, CreateRectRoomDto, UpdateRoomDto, RetypeCapturedObjectDto } from './dto/room.dto';
import { RoomsService } from './rooms.service';
import { RoomResponse } from './dto/room.response';

@ApiTags('rooms')
@Controller('rooms')
export class RoomsController {
  constructor(private readonly rooms: RoomsService) {}

  @Public()
  @Get('templates')
  @ApiOperation({ summary: 'Ready-made room templates, openable on every capability class (FR-ROOM-05)' })
  @ApiOkResponse({ type: RoomResponse, isArray: true })
  templates() {
    return this.rooms.listTemplates();
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Get()
  @ApiOperation({ summary: 'My rooms (FR-ROOM-06)' })
  @ApiOkResponse({ type: RoomResponse, isArray: true })
  list(@CurrentUser() user: AuthUser) {
    return this.rooms.listMine(user.id);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Get(':id')
  @ApiOperation({ summary: 'Room with its client-independent document (FR-ROOM-07)' })
  @ApiOkResponse({ type: RoomResponse })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.rooms.getOwned(user.id, id);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Post('capture')
  @ApiOperation({ summary: 'Save normalized room capture with consent and capture entitlement' })
  @ApiCreatedResponse({ type: RoomResponse })
  capture(@CurrentUser() user: AuthUser, @Body() dto: CaptureRoomDto) {
    return this.rooms.createCapture(user.id, dto);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Post('rect')
  @ApiOperation({ summary: 'Create a rectangular room from width × depth × ceiling (FR-ROOM-01); quota enforced' })
  @ApiCreatedResponse({ type: RoomResponse })
  createRect(@CurrentUser() user: AuthUser, @Body() dto: CreateRectRoomDto) {
    return this.rooms.createRect(user.id, dto);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Post('polygon')
  @ApiOperation({ summary: 'Create a room from a freeform floor polygon (FR-ROOM-02); rejects open/self-intersecting shapes' })
  @ApiCreatedResponse({ type: RoomResponse })
  createPolygon(@CurrentUser() user: AuthUser, @Body() dto: CreatePolygonRoomDto) {
    return this.rooms.createPolygon(user.id, dto);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Post('from-template')
  @ApiOperation({ summary: 'Copy a template into my rooms (FR-ROOM-05)' })
  @ApiCreatedResponse({ type: RoomResponse })
  createFromTemplate(@CurrentUser() user: AuthUser, @Body() dto: CreateFromTemplateDto) {
    return this.rooms.createFromTemplate(user.id, dto);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Patch(':id')
  @ApiOperation({ summary: 'Rename / edit geometry or openings' })
  @ApiOkResponse({ type: RoomResponse })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateRoomDto) {
    return this.rooms.update(user.id, id, dto);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Post(':id/wall-ids')
  @HttpCode(200)
  @ApiOperation({ summary: 'Give a room saved before wall ids its ids (idempotent; geometry unchanged); a lost race returns ROOM_CHANGED (409)' })
  @ApiOkResponse({ type: RoomResponse })
  ensureWallIds(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.rooms.ensureWallIds(user.id, id);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Patch(':id/captured-objects/:objectId')
  @ApiOperation({ summary: 'Correct a captured type for every design of the room' })
  @ApiOkResponse({ type: RoomResponse })
  retypeCapturedObject(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Body() dto: RetypeCapturedObjectDto,
  ) {
    return this.rooms.retypeCapturedObject(user.id, id, objectId, dto.category);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Post(':id/capture-checks/:key/confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm an advisory capture check; stale checkedAt or PENDING returns CAPTURE_REPORT_CHANGED (409)' })
  @ApiOkResponse({ type: RoomResponse })
  confirmCaptureCheck(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string,
    @Param('key') key: string, @Body() dto: ConfirmCaptureCheckDto) {
    return this.rooms.confirmCaptureCheck(user.id, id, key, dto.checkedAt);
  }

  @ApiBearerAuth()
  @CustomerOnly()
  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a room and its designs (soft)' })
  @ApiNoContentResponse()
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.rooms.remove(user.id, id);
  }
}
