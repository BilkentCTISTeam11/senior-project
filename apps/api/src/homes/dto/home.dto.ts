import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsISO8601,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { HOME_MAX_ELEVATION, HOME_MAX_OFFSET } from '@keyif/scene-schema';
import { ConnectionKind, RoomType, SpaceKind } from '../../generated/prisma/client';
import { OptionalNotNull, Raw } from './optional-fields';
import { homeExteriorRequestApi } from '../homes.exterior';
import { HOME_LIMITS, HOME_OUTER_WALL_MAX, HOME_OUTER_WALL_MIN } from '../homes.rules';

const FINITE = { allowNaN: false, allowInfinity: false } as const;
/** Generous bound on a rotation, radians: finite, and far beyond any meaningful turn. */
const MAX_ROTATION = 1000;

class BaseUpdatedAtDto {
  @ApiPropertyOptional({ format: 'date-time', description: 'Home updatedAt the client loaded; mismatch → 409 HOME_CHANGED' })
  @OptionalNotNull()
  @IsISO8601({ strict: true })
  baseUpdatedAt?: string;
}

export class UpdateHomeDto extends BaseUpdatedAtDto {
  @ApiPropertyOptional({ type: String, nullable: true, minLength: 1, maxLength: 80, description: 'null shows the primary room’s name; absent leaves the name unchanged' })
  @Raw()
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsString()
  @Length(1, 80)
  name?: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true, minimum: HOME_OUTER_WALL_MIN, maximum: HOME_OUTER_WALL_MAX, description: 'P3-8c: the user’s estimate of the outer wall thickness, metres; null clears it; absent leaves it unchanged' })
  @Raw()
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsNumber(FINITE)
  @Min(HOME_OUTER_WALL_MIN)
  @Max(HOME_OUTER_WALL_MAX)
  outerWallThickness?: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, description: 'P3-8a/8c: the plan’s north direction, radians; null clears it; absent leaves it unchanged' })
  @Raw()
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsNumber(FINITE)
  @Min(-MAX_ROTATION)
  @Max(MAX_ROTATION)
  northAngle?: number | null;

  // Not enumerated here on purpose: the service validates the whole value with `HomeExteriorSchema` (@keyif/scene-schema), and the
  // OpenAPI schema below is derived from that same schema, so a schema extension needs no change in this DTO.
  @ApiPropertyOptional(
    homeExteriorRequestApi(
      'P3-9: the exterior settings of the outside view (roof, facade, ground, plot; later per-door answers by opening id). An object REPLACES the stored one (never merged) and must be valid for `HomeExteriorSchema` of @keyif/scene-schema, strict (an unknown key such as an address is refused) and at most 2048 bytes serialised, else 400 EXTERIOR_INVALID with `details: { path, reason }` of the first issue; `null` clears it (derived defaults); absent leaves it unchanged. ' +
      'Opening ids named inside it are not checked against the home’s rooms here (a stale one is reported by the engine). A write bumps `updatedAt` like any other field.',
    ),
  )
  @Raw()
  @Allow()
  exterior?: unknown;
}

export class CreateLevelDto extends BaseUpdatedAtDto {
  @ApiProperty({ minLength: 1, maxLength: 80, example: '1. kat' }) @Raw() @IsString() @Length(1, 80) name!: string;
  @ApiProperty({ description: 'Floor elevation in the home frame, metres', minimum: -HOME_MAX_ELEVATION, maximum: HOME_MAX_ELEVATION })
  @Raw()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_ELEVATION)
  @Max(HOME_MAX_ELEVATION)
  elevation!: number;
}

export class UpdateLevelDto extends BaseUpdatedAtDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 80 }) @OptionalNotNull() @IsString() @Length(1, 80) name?: string;
  @ApiPropertyOptional({ minimum: -HOME_MAX_ELEVATION, maximum: HOME_MAX_ELEVATION })
  @OptionalNotNull()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_ELEVATION)
  @Max(HOME_MAX_ELEVATION)
  elevation?: number;
  @ApiPropertyOptional({ description: 'New stacking position (0 = lowest); the others shift', minimum: 0 })
  @OptionalNotNull()
  @IsInt()
  @Min(0)
  @Max(1000)
  sortOrder?: number;
}

class SpaceTransformDto extends BaseUpdatedAtDto {
  @ApiPropertyOptional({ minimum: -HOME_MAX_OFFSET, maximum: HOME_MAX_OFFSET })
  @OptionalNotNull()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_OFFSET)
  @Max(HOME_MAX_OFFSET)
  x?: number;
  @ApiPropertyOptional({ minimum: -HOME_MAX_OFFSET, maximum: HOME_MAX_OFFSET })
  @OptionalNotNull()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_OFFSET)
  @Max(HOME_MAX_OFFSET)
  z?: number;
  @ApiPropertyOptional({ description: 'Radians about +Y' })
  @OptionalNotNull()
  @IsNumber(FINITE)
  @Min(-MAX_ROTATION)
  @Max(MAX_ROTATION)
  rotationY?: number;
  @ApiPropertyOptional({ description: 'Floor offset relative to the level, metres', minimum: -HOME_MAX_ELEVATION, maximum: HOME_MAX_ELEVATION })
  @OptionalNotNull()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_ELEVATION)
  @Max(HOME_MAX_ELEVATION)
  elevation?: number;
}

export class UpdateSpaceDto extends SpaceTransformDto {
  @ApiPropertyOptional() @OptionalNotNull() @IsUUID() levelId?: string;
  @ApiPropertyOptional({ enum: SpaceKind, enumName: 'SpaceKind' }) @OptionalNotNull() @IsEnum(SpaceKind) kind?: SpaceKind;
  @ApiPropertyOptional({ enum: RoomType, enumName: 'RoomType', nullable: true })
  @IsOptional()
  @Raw()
  @ValidateIf((_, value) => value !== null)
  @IsEnum(RoomType)
  roomType?: RoomType | null;
}

export class MoveSpaceDto extends SpaceTransformDto {
  @ApiProperty({ description: 'A room of yours whose home holds only this room' }) @Raw() @IsUUID() roomId!: string;
  @ApiProperty({ description: 'Target level in this home' }) @Raw() @IsUUID() levelId!: string;
}

export class CreateConnectionDto extends BaseUpdatedAtDto {
  @ApiProperty({ enum: ConnectionKind, enumName: 'ConnectionKind' }) @Raw() @IsEnum(ConnectionKind) kind!: ConnectionKind;
  @ApiProperty() @Raw() @IsUUID() spaceAId!: string;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'null = to outside (entrance)' })
  @IsOptional()
  @Raw()
  @IsUUID()
  spaceBId?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Opening id in room A: openings[] or structureOpenings[]' })
  @IsOptional()
  @Raw()
  @IsString()
  @Length(1, 64)
  openingAId?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @Raw()
  @IsString()
  @Length(1, 64)
  openingBId?: string | null;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, nullable: true, description: 'Kind-specific: STAIR takes StairParams (scene-schema, P3-6; version 1, 2 or 3, v2 adds landing/well/railings per P3-6e, v3 is only for the radial types SPIRAL and HELICAL and needs `radial` (P3-6f); invalid → 422 STAIR_PARAMS with the field path), every other kind none. Serialised size over 4096 bytes → 400 CONNECTION_INVALID (largest valid STRAIGHT stair: 40 steps with full-precision floats plus full railings, measured 3642 bytes; a U stair with every L/U field is under 1 kB). STAIR takes no openingAId/openingBId (400); the spaces are stored lower → A / upper → B by floor height. P3-6k: the lower space must be a STAIR_HALL or hold a captured stair (422 STAIR_ROOM_NOT_ELIGIBLE, details.spaceId); a stair whose footprint overlaps another STAIR of the home → 409 STAIR_OVERLAP (details.otherId); P3-6n: a footprint outside the lower room → 422 STAIR_FOOTPRINT_OUTSIDE_ROOM (details.spaceId)' })
  @IsOptional()
  @Raw()
  @IsObject()
  params?: Record<string, unknown> | null;
  @ApiPropertyOptional({ description: 'P3-6n "yine de kaydet": with true a STAIR write is not refused for the solid conflict 409 STAIR_GEOMETRY_CONFLICT (the check still runs, nothing is stored). STAIR_GEOMETRY_UNRESOLVED, STAIR_OVERLAP, STAIR_ROOM_NOT_ELIGIBLE, STAIR_FOOTPRINT_OUTSIDE_ROOM and STAIR_PARAMS stay hard.' })
  @IsOptional()
  @Raw()
  @IsBoolean()
  acknowledgeConflicts?: boolean;
}

export class UpdateConnectionDto extends BaseUpdatedAtDto {
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    description: 'STAIR only: replaces the StairParams (null clears them); invalid → 422 STAIR_PARAMS; over 4096 bytes → 400 CONNECTION_INVALID; params of an older version than the stored one →  409 STAIR_VERSION_DOWNGRADE (except a switch from SPIRAL/HELICAL to a linear type at version 2); 422 STAIR_ROOM_NOT_ELIGIBLE and 409 STAIR_OVERLAP as on create (checked on every PATCH, so an existing overlapping or ineligible stair must be fixed to be saved); 422 STAIR_FOOTPRINT_OUTSIDE_ROOM only when the PATCH changes the footprint or the lower space (a railing-only edit of a legacy stair is not blocked). Omit to keep.',
  })
  @IsOptional()
  @Raw()
  @IsObject()
  params?: Record<string, unknown> | null;
  @ApiPropertyOptional({ description: 'Space A; the API re-orders the pair lower → A / upper → B by floor height' })
  @OptionalNotNull()
  @IsUUID()
  spaceAId?: string;
  @ApiPropertyOptional({ description: 'Space B' })
  @OptionalNotNull()
  @IsUUID()
  spaceBId?: string;
  @ApiPropertyOptional({ description: 'P3-6n "yine de kaydet": with true a STAIR write is not refused for the solid conflict 409 STAIR_GEOMETRY_CONFLICT (the check still runs, nothing is stored). STAIR_GEOMETRY_UNRESOLVED, STAIR_OVERLAP, STAIR_ROOM_NOT_ELIGIBLE, STAIR_FOOTPRINT_OUTSIDE_ROOM and STAIR_PARAMS stay hard.' })
  @IsOptional()
  @Raw()
  @IsBoolean()
  acknowledgeConflicts?: boolean;
}

/** One space of `PUT /homes/:id/placements`: its new pose in the home frame. */
export class PlacementPoseDto {
  @ApiProperty({ format: 'uuid', description: 'A live space of this home' }) @Raw() @IsUUID() id!: string;
  @ApiProperty({ minimum: -HOME_MAX_OFFSET, maximum: HOME_MAX_OFFSET, description: 'Metres, room local frame → home frame' })
  @Raw()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_OFFSET)
  @Max(HOME_MAX_OFFSET)
  x!: number;
  @ApiProperty({ minimum: -HOME_MAX_OFFSET, maximum: HOME_MAX_OFFSET })
  @Raw()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_OFFSET)
  @Max(HOME_MAX_OFFSET)
  z!: number;
  @ApiProperty({ description: 'Radians about +Y (positive = counter-clockwise on the plan)', minimum: -MAX_ROTATION, maximum: MAX_ROTATION })
  @Raw()
  @IsNumber(FINITE)
  @Min(-MAX_ROTATION)
  @Max(MAX_ROTATION)
  rotationY!: number;
}

/** `PUT /homes/:id/placements` (P3-3d): the poses of the rooms the user placed by hand, one atomic write. */
export class UpdatePlacementsDto {
  @ApiProperty({ format: 'date-time', description: 'Home updatedAt the client loaded; required; mismatch → 409 HOME_CHANGED' })
  @Raw()
  @IsISO8601({ strict: true })
  baseUpdatedAt!: string;

  @ApiProperty({ type: [PlacementPoseDto], minItems: 1, maxItems: HOME_LIMITS.spaces, description: 'Each id at most once (duplicates → 400). A pose equal to the stored one within 1e-6 is not a move.' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(HOME_LIMITS.spaces)
  @ValidateNested({ each: true })
  @Type(() => PlacementPoseDto)
  spaces!: PlacementPoseDto[];
}

/** `GET /homes/:id/contents`: the level whose rooms' furniture boxes are wanted (a level of this home; another or unknown one is 404). */
export class ContentsQuery {
  @ApiProperty({ format: 'uuid', description: 'A level of this home' }) @IsUUID() levelId!: string;
}

export class PlanRoomsQuery {
  @ApiPropertyOptional({ format: 'uuid', description: 'A level of this home; without it, the rooms of all levels' }) @IsOptional() @IsUUID() levelId?: string;
}
