import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiQuery, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsObject, IsOptional, IsString, IsUUID, Length, Min } from 'class-validator';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { DesignsService } from './designs.service';
import { DesignCheckResponse, DesignResponse, DesignSaveResponse } from './dto/room.response';

class CreateDesignDto {
  @ApiProperty() @IsUUID() roomId!: string;
  @ApiProperty({ example: 'İlk deneme' }) @IsString() @Length(1, 80) name!: string;
}

class SaveDesignDto {
  @ApiProperty({ description: 'SceneDocument v1 (packages/scene-schema)' }) @IsObject() scene!: Record<string, unknown>;
  @ApiProperty({ description: 'Version the client loaded; mismatch → 409' }) @IsInt() @Min(1) baseVersion!: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 80) name?: string;
  @ApiPropertyOptional({ description: 'Idle autosave (FR-DSN-11)' }) @IsOptional() @IsBoolean() autosave?: boolean;
}

class CheckDesignDto {
  @ApiProperty() @IsObject() scene!: Record<string, unknown>;
}

class RenameDto {
  @ApiProperty() @IsString() @Length(1, 80) name!: string;
}

@ApiTags('designs')
@ApiBearerAuth()
@CustomerOnly()
@Controller('designs')
export class DesignsController {
  constructor(private readonly designs: DesignsService) {}

  @Get()
  @ApiOperation({ summary: 'My designs, optionally for one room (FR-DSN-12)' })
  @ApiQuery({ name: 'roomId', required: false })
  @ApiOkResponse({ type: DesignResponse, isArray: true })
  list(@CurrentUser() user: AuthUser, @Query('roomId') roomId?: string) {
    return this.designs.listMine(user.id, roomId);
  }

  @Post()
  @ApiOperation({ summary: 'Start an empty design in a room (quota enforced)' })
  @ApiCreatedResponse({ type: DesignResponse })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateDesignDto) {
    return this.designs.create(user.id, dto.roomId, dto.name);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Design with scene, server validation and cost summary (FR-DSN-15/16)' })
  @ApiOkResponse({ type: DesignSaveResponse })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.designs.get(user.id, id);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Save the scene: validates with FR-DSN-26, bumps the version, returns cost (FR-DSN-11)' })
  @ApiOkResponse({ type: DesignSaveResponse })
  save(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveDesignDto) {
    return this.designs.save(user.id, id, dto);
  }

  @Post(':id/check')
  @ApiOperation({ summary: 'Validate + price a scene without saving' })
  @ApiCreatedResponse({ type: DesignCheckResponse })
  check(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CheckDesignDto) {
    return this.designs.check(user.id, id, dto.scene);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Rename' })
  @ApiOkResponse({ type: DesignResponse })
  rename(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RenameDto) {
    return this.designs.rename(user.id, id, dto.name);
  }

  @Post(':id/duplicate')
  @ApiOperation({ summary: 'Duplicate (quota enforced)' })
  @ApiCreatedResponse({ type: DesignResponse })
  duplicate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.designs.duplicate(user.id, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete (soft)' })
  @ApiNoContentResponse()
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.designs.remove(user.id, id);
  }
}
