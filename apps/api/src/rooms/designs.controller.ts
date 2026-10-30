import { applyDecorators, Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { parseSceneCapabilities, SCENE_CAPABILITIES_HEADER } from '@keyif/scene-schema';
import { IsBoolean, IsInt, IsObject, IsOptional, IsString, IsUUID, Length, Min } from 'class-validator';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { DesignsService } from './designs.service';
import { DesignCheckResponse, DesignDetailResponse, DesignResponse, ErrorResponse } from './dto/room.response';

/** CV3-01a Part D: the scene capabilities the client can round-trip; absent means none. Node lower-cases header names. */
const CAPABILITIES = SCENE_CAPABILITIES_HEADER.toLowerCase();
/** The header and the refusals shared by `PUT /designs/:id` and `POST /designs/:id/check` (CV3-01a Parts D–F). */
const SceneWrite = () =>
  applyDecorators(
    ApiHeader({
      name: CAPABILITIES,
      required: false,
      description:
        'Comma-separated scene capabilities the client can save without loss (e.g. custom-furniture-v1). Absent or empty ' +
        'means none. Keys are case-sensitive and trimmed; unknown keys are ignored. A request whose stored or submitted ' +
        'scene needs an undeclared key is refused with 409 SCENE_CAPABILITY_REQUIRED and nothing is written.',
    }),
    ApiBadRequestResponse({ type: ErrorResponse, description: 'SCENE_INVALID (details: schema issues), SCENE_ROOM_MISMATCH, PLACEMENT_BLOCKED' }),
    ApiConflictResponse({
      type: ErrorResponse,
      description: 'SCENE_CAPABILITY_REQUIRED (details.missing: string[]); on save also VERSION_CONFLICT (details.currentVersion)',
    }),
    ApiUnprocessableEntityResponse({
      type: ErrorResponse,
      description:
        'FEATURE_DISABLED (new or changed custom-furniture content while CUSTOM_FURNITURE_ENABLED is off), ' +
        'CONFIG_REQUIRED, CONFIG_TEMPLATE_UNKNOWN, CONFIG_LINE_UNAVAILABLE (details.itemIds: string[]), ' +
        'CONFIG_REVISION_STALE (details.itemIds, details.itemId, details.currentRev), ' +
        'CONFIG_INVALID (details.itemIds, details.itemId, details.reasons: {field, reason}[]), ' +
        'SCENE_ITEM_LIMIT (details.count, details.limit: 400), ' +
        'SURFACE_PRODUCT_INVALID, OPENING_PRODUCT_INVALID',
    }),
    ApiPayloadTooLargeResponse({ type: ErrorResponse, description: 'PAYLOAD_TOO_LARGE: the JSON body is over 192 kB' }),
  );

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
  @ApiOkResponse({ type: DesignDetailResponse })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.designs.get(user.id, id);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Save the scene: validates with FR-DSN-26, bumps the version, returns cost (FR-DSN-11)' })
  @ApiOkResponse({ type: DesignDetailResponse })
  @SceneWrite()
  save(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveDesignDto,
    @Headers(CAPABILITIES) capabilities?: string,
  ) {
    return this.designs.save(user.id, id, dto, parseSceneCapabilities(capabilities));
  }

  @Post(':id/check')
  @ApiOperation({ summary: 'Validate + price a scene without saving' })
  @ApiCreatedResponse({ type: DesignCheckResponse })
  @SceneWrite()
  check(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CheckDesignDto,
    @Headers(CAPABILITIES) capabilities?: string,
  ) {
    return this.designs.check(user.id, id, dto.scene, parseSceneCapabilities(capabilities));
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
