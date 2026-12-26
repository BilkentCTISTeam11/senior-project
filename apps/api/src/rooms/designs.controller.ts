import { applyDecorators, Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Response } from 'express';
import { parseSceneCapabilities, SCENE_CAPABILITIES_HEADER } from '@keyif/scene-schema';
import { IsBoolean, IsInt, IsObject, IsOptional, IsString, IsUUID, Length, Min } from 'class-validator';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { DesignsService } from './designs.service';
import { RoomsService } from './rooms.service';
import { ApplyOpeningProductDto } from './dto/opening-product.dto';
import {
  DesignCheckResponse,
  DesignDetailResponse,
  DesignExternalProductsResponse,
  DesignListItemResponse,
  DesignModularCatalogueResponse,
  DesignResponse,
  ErrorResponse,
  OpeningProductResponse,
} from './dto/room.response';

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
      description: 'SCENE_CAPABILITY_REQUIRED (details.missing: string[], also design-zones-future for a design-layer entry of a kind this version does not know); on save also VERSION_CONFLICT (details.currentVersion)',
    }),
    ApiUnprocessableEntityResponse({
      type: ErrorResponse,
      description:
        'FEATURE_DISABLED (details.feature: custom-furniture-v1 for new or changed custom-furniture content while ' +
        'CUSTOM_FURNITURE_ENABLED is off; custom-furniture-v3 for a new or changed storage module (a storage template item or an interior) while ' +
        'CUSTOM_STORAGE_ENABLED is off; modular-v1 for a new or structurally changed composition while MODULAR_ENABLED is ' +
        'off; item-params-v1 | item-host-v1 for a new or changed item params/host while ITEM_PARAMS_ENABLED is off, with ' +
        'details.flag; curtain-layers-v1 for new or changed curtain rail layers while CURTAIN_LAYERS_ENABLED is off (removal-only edits are accepted), with details.flag; skirting-v1 for new or changed baseboard skirting content (profile, productId, variantId, matchFloor, wallOverrides) while SKIRTING_ENABLED is off (removal-only edits are accepted), with details.flag; material-color-v1 for a new or changed colorHex on a floor, wall, ceiling, structure finish or baseboard while MATERIAL_COLOR_ENABLED is off (removal-only edits are accepted), with details.flag; design-zones-v1 | design-walls-v1 | design-openings-v1 | design-wall-openings-v1 for a new or changed design-layer zone (floor zones, ceiling zones and ceiling presets | wall zones, new walls and joinery | ceiling openings and designed openings | designed wall openings) while DESIGN_ZONES_ENABLED | DESIGN_WALLS_ENABLED | DESIGN_OPENINGS_ENABLED | DESIGN_WALL_OPENINGS_ENABLED is off (unchanged stored zones, removal and reorder are accepted), with details.flag; wall-treatments-v1 for a new or changed wall panel or niches (WALL_ZONE panel / recesses) or a new built-in LED switch value while WALL_TREATMENTS_ENABLED is off (removal-only edits are accepted), with details.flag; saved-cameras-v1 for a new saved camera id or a changed saved camera entry while SAVED_CAMERAS_ENABLED is off (unchanged stored cameras, deletion and reorder are accepted), with details.flag; external-products-v1 for a new off-platform item while EXTERNAL_PRODUCTS_ENABLED is off (stored ones are kept, moved and removed), with details.flag; electrical-points-v1 for an electrical point, switch, linked light or group that is new or changed while ELECTRICAL_PLAN_ENABLED is off (any part of what is stored is accepted), with details.flag; light-lines-v1 for a new or changed LIGHT_LINE or STAIR_LIGHT zone or a recess lighting extra (ledSides, ledShelves, backGlow) while LIGHT_LINES_ENABLED is off (removal-only edits are accepted), with details.flag; on save the layer is also refused 422 with its own code (DESIGN_ZONES_OVER_CAP, DESIGN_VERTEX_LIMIT, DESIGN_ZONES_TOO_LARGE, DESIGN_ZONE_ID_DUPLICATE, DESIGN_ZONE_GEOMETRY, DESIGN_ZONE_OUTSIDE_ROOM, DESIGN_ZONE_OVERLAPS_FACT with details.areaId, DESIGN_ZONE_OVERLAPS_ZONE, DESIGN_ZONE_SPANS_LEVELS with details.areaId, DESIGN_ZONE_SPANS_PLANES, DESIGN_ZONE_PRODUCT_UNSUPPORTED with details.kind, DESIGN_ZONE_ORPHAN, DESIGN_FRAME_CONFLICT, WALL_ZONE_BLOCKS_OPENING, WALL_ZONE_NICHE_OVER_OPENING, WALL_ZONE_NICHE_TOO_DEEP (details.niche, details.max), NEW_WALL_BLOCKS_OPENING, NEW_WALL_OVERLAPS_SOLID (details.otherZoneId), JOINERY_OVER_OPENING, JOINERY_OVERLAPS_JOINERY (details.otherZoneId), DESIGN_CEILING_CONCEPT_CONFLICT, and for a ceiling opening CEILING_OPENING_HOST_UNSUPPORTED, CEILING_OPENING_OVERLAPS_AREA, CEILING_OPENING_OVERLAPS_CUT (details.otherZoneId), CEILING_OPENING_CLEARANCE, CEILING_OPENING_NOT_TOP_STOREY, CEILING_OPENING_STAIRWELL, and for a designed wall opening WALL_OPENING_OVERLAPS_OPENING (details.otherId), WALL_OPENING_OVER_SOLID (details.otherZoneId), and for a wall treatment niche RECESS_OUTSIDE_ZONE, RECESS_OVERLAP, RECESS_TOO_DEEP, RECESS_OVER_OPENING, RECESS_NEEDS_LINING (details.recessId)) for a new or changed zone; a zone kept as stored only warns; a moved group is unchanged for the flag rule, but it still needs a loaded system revision to lay out, and with ' +
        'no system it is refused), ' +
        'CONFIG_REQUIRED, CONFIG_TEMPLATE_UNKNOWN, CONFIG_LINE_UNAVAILABLE (details.itemIds: string[]), ' +
        'CONFIG_REVISION_STALE (details.itemIds, details.itemId, details.currentRev), ' +
        'CONFIG_INVALID (details.itemIds, details.itemId, details.reasons: {field, reason}[]), ' +
        'COMPOSITION_DUPLICATE_ID, COMPOSITION_UNKNOWN, COMPOSITION_MEMBER_MISMATCH, COMPOSITION_MEMBER_INVALID, ' +
        'COMPOSITION_INVALID, COMPOSITION_SYSTEM_UNKNOWN, COMPOSITION_SYSTEM_UNAVAILABLE, COMPOSITION_REVISION_STALE, ' +
        'COMPOSITION_MEMBER_MISSING, COMPOSITION_FINISH_MISMATCH, COMPOSITION_LAYOUT_MISMATCH, COMPOSITION_SELF_OVERLAP, ' +
        'COMPOSITION_OPEN_END (save only: details.compositionIds: string[], details.itemIds: string[]; a BLOCK of the ' +
        'modular composition rules, unchanged compositions only warn; check returns them as BLOCK issues in its validation), ' +
        'SCENE_ITEM_LIMIT (details.count, details.limit: 400), ' +
        'ELECTRICAL_LIMIT (details.what: points | controls | lights, details.count, details.limit: 48 | 24 | 64), ' +
        'ELECTRICAL_TOO_LARGE (details.bytes, details.limit: 13312), ELECTRICAL_DUPLICATE_ID (details.what: points | controls, details.id), ' +
        'SURFACE_PRODUCT_INVALID, OPENING_PRODUCT_INVALID, ' +
        'EXTERNAL_PRODUCT_INVALID (details.itemIds: string[]; an off-platform product that is not one of the project this home is in; one answer for foreign, unknown, deleted and unlinked ones)',
    }),
    ApiPayloadTooLargeResponse({ type: ErrorResponse, description: 'PAYLOAD_TOO_LARGE: the JSON body is over 256 kB' }),
  );

class CreateDesignDto {
  @ApiProperty() @IsUUID() roomId!: string;
  @ApiProperty({ example: 'İlk deneme' }) @IsString() @Length(1, 80) name!: string;
}

export class SaveDesignDto {
  @ApiProperty({ description: 'SceneDocument v1 (packages/scene-schema)' }) @IsObject() scene!: Record<string, unknown>;
  @ApiProperty({ description: 'Version the client loaded; mismatch → 409' }) @IsInt() @Min(1) baseVersion!: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 80) name?: string;
  @ApiPropertyOptional({ description: 'Idle autosave (FR-DSN-11)' }) @IsOptional() @IsBoolean() autosave?: boolean;
}

export class CheckDesignDto {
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
  constructor(
    private readonly designs: DesignsService,
    private readonly rooms: RoomsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'My designs, optionally for one room (slim: no scenes, FR-DSN-12)' })
  @ApiQuery({ name: 'roomId', required: false })
  @ApiOkResponse({ type: DesignListItemResponse, isArray: true })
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

  @Get(':id/external-products')
  @ApiOperation({ summary: 'PRO-V1-8: the off-platform products this design can place and already holds (owner only)' })
  @ApiOkResponse({ type: DesignExternalProductsResponse })
  @ApiNotFoundResponse({ type: ErrorResponse, description: 'NOT_FOUND (unknown, or not your design)' })
  async externalProducts(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const view = await this.designs.externalProducts(user.id, id);
    res.setHeader('Cache-Control', 'private, no-store');
    return view;
  }

  @Get(':id/modular-catalogue')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @ApiOperation({
    summary: 'The modular systems this design\'s stored scene needs, as the save validates them (flag on only)',
    description:
      'Owner-only. Exactly what a save loads for the stored scene: ACTIVE systems, and non-ACTIVE systems the scene already pins up to ' +
      'their published revision. Mapping rows carry the public fields only. Cache-Control: private, no-store.',
  })
  @ApiOkResponse({ type: DesignModularCatalogueResponse })
  @ApiNotFoundResponse({ type: ErrorResponse, description: 'NOT_FOUND (flag off, or not your design)' })
  async modularCatalogue(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const view = await this.designs.modularCatalogue(user.id, id);
    res.setHeader('Cache-Control', 'private, no-store');
    return view;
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

  @Post(':id/opening-product')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'CV2-16d0c: fit a door/window product into an opening atomically: the opening patch (recentred resize, sill, swing), the ' +
      'fan-out to every design of the room and the product on this design land together or not at all',
  })
  @ApiOkResponse({ type: OpeningProductResponse })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'OPENING_ABOVE_CEILING, OPENING_OVERLAP and the other room PATCH refusals' })
  @ApiConflictResponse({
    type: ErrorResponse,
    description: 'VERSION_CONFLICT (details.currentVersion), ROOM_CHANGED, ROOM_DESIGNS_CHANGED; nothing is written',
  })
  @ApiUnprocessableEntityResponse({ type: ErrorResponse, description: 'OPENING_PRODUCT_INVALID, OPENING_PRODUCT_BLOCKED (details.issues: a sliding door that would block an item), ROOM_TOO_MANY_DESIGNS' })
  applyOpeningProduct(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApplyOpeningProductDto,
  ) {
    return this.rooms.applyOpeningProduct(user.id, id, dto);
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
