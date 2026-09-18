import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { CreateFromTemplateDto, CreatePolygonRoomDto, CreateRectRoomDto, UpdateRoomDto } from './dto/room.dto';
import { RoomsService } from './rooms.service';

@ApiTags('rooms')
@Controller('rooms')
export class RoomsController {
  constructor(private readonly rooms: RoomsService) {}

  @Public()
  @Get('templates')
  @ApiOperation({ summary: 'Ready-made room templates, openable on every capability class (FR-ROOM-05)' })
  templates() {
    return this.rooms.listTemplates();
  }

  @ApiBearerAuth()
  @Get()
  @ApiOperation({ summary: 'My rooms (FR-ROOM-06)' })
  list(@CurrentUser() user: AuthUser) {
    return this.rooms.listMine(user.id);
  }

  @ApiBearerAuth()
  @Get(':id')
  @ApiOperation({ summary: 'Room with its client-independent document (FR-ROOM-07)' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.rooms.getOwned(user.id, id);
  }

  @ApiBearerAuth()
  @Post('rect')
  @ApiOperation({ summary: 'Create a rectangular room from width × depth × ceiling (FR-ROOM-01); quota enforced' })
  createRect(@CurrentUser() user: AuthUser, @Body() dto: CreateRectRoomDto) {
    return this.rooms.createRect(user.id, dto);
  }

  @ApiBearerAuth()
  @Post('polygon')
  @ApiOperation({ summary: 'Create a room from a freeform floor polygon (FR-ROOM-02); rejects open/self-intersecting shapes' })
  createPolygon(@CurrentUser() user: AuthUser, @Body() dto: CreatePolygonRoomDto) {
    return this.rooms.createPolygon(user.id, dto);
  }

  @ApiBearerAuth()
  @Post('from-template')
  @ApiOperation({ summary: 'Copy a template into my rooms (FR-ROOM-05)' })
  createFromTemplate(@CurrentUser() user: AuthUser, @Body() dto: CreateFromTemplateDto) {
    return this.rooms.createFromTemplate(user.id, dto);
  }

  @ApiBearerAuth()
  @Patch(':id')
  @ApiOperation({ summary: 'Rename / edit geometry or openings' })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateRoomDto) {
    return this.rooms.update(user.id, id, dto);
  }

  @ApiBearerAuth()
  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a room and its designs (soft)' })
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.rooms.remove(user.id, id);
  }
}
