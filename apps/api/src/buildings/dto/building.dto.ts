import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsISO8601,
  IsNumber,
  IsUUID,
  Length,
  IsDefined,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { HOME_MAX_ELEVATION, HOME_MAX_OFFSET } from '@keyif/scene-schema';
import { BuildingKind, BuildingLevelKind, UnitKind } from '../../generated/prisma/client';
import { OptionalNotNull, Raw } from '../../homes/dto/optional-fields';
import { buildingExteriorRequestApi } from '../buildings.exterior';
import { BUILDING_LIMITS, MAX_DEED_AREA, MAX_ROTATION } from '../buildings.rules';

const FINITE = { allowNaN: false, allowInfinity: false } as const;
const present = (_: unknown, value: unknown) => value !== undefined && value !== null;
const defined = (_: unknown, value: unknown) => value !== undefined;

/** `POST /buildings` and `POST /buildings/:id/levels`: one building level. */
export class BuildingLevelInputDto {
  @ApiProperty({ minLength: 1, maxLength: 80, example: '1. Kat' }) @Raw() @Length(1, 80) name!: string;
  @ApiPropertyOptional({ enum: BuildingLevelKind, enumName: 'BuildingLevelKind', default: BuildingLevelKind.NORMAL })
  @OptionalNotNull()
  @IsEnum(BuildingLevelKind)
  kind?: BuildingLevelKind;
  @ApiProperty({ minimum: -HOME_MAX_ELEVATION, maximum: HOME_MAX_ELEVATION, description: 'Finished floor in the building frame, metres' })
  @Raw()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_ELEVATION)
  @Max(HOME_MAX_ELEVATION)
  elevation!: number;
}

export class CreateBuildingDto {
  @ApiProperty({ minLength: 1, maxLength: 80, example: 'Güneş Apartmanı' }) @Raw() @Length(1, 80) name!: string;
  @ApiPropertyOptional({ minLength: 1, maxLength: 40, example: 'A Blok' }) @OptionalNotNull() @Length(1, 40) blockName?: string;
  @ApiPropertyOptional({ enum: BuildingKind, enumName: 'BuildingKind', default: BuildingKind.RESIDENTIAL }) @OptionalNotNull() @IsEnum(BuildingKind) kind?: BuildingKind;
  @ApiPropertyOptional({ description: 'Radians, counter-clockwise in plan view from the building frame’s -z axis to north' })
  @OptionalNotNull()
  @IsNumber(FINITE)
  @Min(-MAX_ROTATION)
  @Max(MAX_ROTATION)
  northAngle?: number;
  @ApiPropertyOptional({ type: [BuildingLevelInputDto], maxItems: BUILDING_LIMITS.levels, description: 'Sorted by elevation (stable), sortOrder 0 = lowest' })
  @ValidateIf(defined) // not OptionalNotNull: its Raw() would bypass @Type and leave the nested objects plain
  @IsArray()
  @ArrayMaxSize(BUILDING_LIMITS.levels)
  @ValidateNested({ each: true })
  @Type(() => BuildingLevelInputDto)
  levels?: BuildingLevelInputDto[];
}

export class UpdateBuildingDto {
  @ApiProperty({ format: 'date-time', description: 'Building updatedAt the client loaded; required; mismatch → 409 BUILDING_CHANGED' })
  @Raw()
  @IsISO8601({ strict: true })
  baseUpdatedAt!: string;
  @ApiPropertyOptional({ minLength: 1, maxLength: 80 }) @OptionalNotNull() @Length(1, 80) name?: string;
  @ApiPropertyOptional({ type: String, nullable: true, minLength: 1, maxLength: 40, description: 'null clears it; absent leaves it unchanged' })
  @Raw()
  @ValidateIf(present)
  @Length(1, 40)
  blockName?: string | null;
  @ApiPropertyOptional({ enum: BuildingKind, enumName: 'BuildingKind' }) @OptionalNotNull() @IsEnum(BuildingKind) kind?: BuildingKind;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Radians; null clears it; absent leaves it unchanged' })
  @Raw()
  @ValidateIf(present)
  @IsNumber(FINITE)
  @Min(-MAX_ROTATION)
  @Max(MAX_ROTATION)
  northAngle?: number | null;
  // Not enumerated here on purpose: the service validates the whole value with `BuildingExteriorSchema` (@keyif/scene-schema), strict and versioned.
  @ApiPropertyOptional(
    buildingExteriorRequestApi(
      'P3-8e: the exterior settings of the building (roof, wall thickness, ground, plot, entrance point, per-door answers by opening id, bulk door answer). An object REPLACES the stored one (never merged) and must be valid for `BuildingExteriorSchema` of @keyif/scene-schema, strict (an unknown key such as an address is refused) and at most 8192 bytes serialised, else 400 EXTERIOR_INVALID with `details: { path, reason }` of the first issue; `null` clears it (derived defaults); absent leaves it unchanged. ' +
        'Only the building row changes: the massing and facade ETags do not move.',
    ),
  )
  @Raw()
  @Allow()
  exterior?: unknown;
}

export class UpdateBuildingLevelDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 80 }) @OptionalNotNull() @Length(1, 80) name?: string;
  @ApiPropertyOptional({ enum: BuildingLevelKind, enumName: 'BuildingLevelKind' }) @OptionalNotNull() @IsEnum(BuildingLevelKind) kind?: BuildingLevelKind;
  @ApiPropertyOptional({ minimum: -HOME_MAX_ELEVATION, maximum: HOME_MAX_ELEVATION })
  @OptionalNotNull()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_ELEVATION)
  @Max(HOME_MAX_ELEVATION)
  elevation?: number;
}

export class ReorderBuildingLevelsDto {
  @ApiProperty({ type: [String], format: 'uuid', minItems: 1, maxItems: BUILDING_LIMITS.levels, description: 'A permutation of the building’s level ids, lowest first' })
  @Raw()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BUILDING_LIMITS.levels)
  @IsUUID('all', { each: true })
  levelIds!: string[];
}

export class UnitPlacementDto {
  @ApiProperty({ minimum: -HOME_MAX_OFFSET, maximum: HOME_MAX_OFFSET, description: 'Metres, home frame origin in the building frame' })
  @Raw() @IsNumber(FINITE) @Min(-HOME_MAX_OFFSET) @Max(HOME_MAX_OFFSET) bx!: number;
  @ApiProperty({ minimum: -HOME_MAX_OFFSET, maximum: HOME_MAX_OFFSET })
  @Raw() @IsNumber(FINITE) @Min(-HOME_MAX_OFFSET) @Max(HOME_MAX_OFFSET) bz!: number;
  @ApiProperty({ minimum: -MAX_ROTATION, maximum: MAX_ROTATION, description: 'Radians about +Y' })
  @Raw() @IsNumber(FINITE) @Min(-MAX_ROTATION) @Max(MAX_ROTATION) bRotationY!: number;
}

export class UnitLevelMappingDto {
  @ApiProperty({ format: 'uuid', description: 'A level of the unit’s home' }) @Raw() @IsUUID() homeLevelId!: string;
  @ApiProperty({ format: 'uuid', description: 'A level of this building' }) @Raw() @IsUUID() buildingLevelId!: string;
}

class UnitFieldsDto {
  @ApiPropertyOptional({ enum: UnitKind, enumName: 'UnitKind' }) @OptionalNotNull() @IsEnum(UnitKind) kind?: UnitKind;
  @ApiPropertyOptional({ type: String, nullable: true, minLength: 1, maxLength: 20, description: 'Daire / kapı no, unique per building; null clears it' })
  @Raw() @ValidateIf(present) @Length(1, 20) unitNo?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, minLength: 1, maxLength: 30, description: 'Bağımsız bölüm no; null clears it' })
  @Raw() @ValidateIf(present) @Length(1, 30) bbNo?: string | null;
  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 0, maximum: MAX_DEED_AREA, description: 'User-typed title-deed gross area, m², display only; null clears it' })
  @Raw() @ValidateIf(present) @IsNumber(FINITE) @Min(0) @Max(MAX_DEED_AREA) deedGrossArea?: number | null;
  @ApiPropertyOptional({ minimum: -HOME_MAX_ELEVATION, maximum: HOME_MAX_ELEVATION, description: 'Building elevation of home-frame y = 0' })
  @OptionalNotNull() @IsNumber(FINITE) @Min(-HOME_MAX_ELEVATION) @Max(HOME_MAX_ELEVATION) by?: number;
  @ApiPropertyOptional({ type: UnitPlacementDto, nullable: true, description: 'The whole triple, or null for "not placed"; absent leaves it unchanged' })
  @ValidateIf(present)
  @ValidateNested()
  @Type(() => UnitPlacementDto)
  placement?: UnitPlacementDto | null;
  @ApiPropertyOptional({ type: [UnitLevelMappingDto], maxItems: 20, description: 'Replace-all: the unit’s level mapping after the write (monotone in sortOrder); [] clears it' })
  @ValidateIf(defined)
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => UnitLevelMappingDto)
  mappings?: UnitLevelMappingDto[];
}

export class CreateBuildingUnitDto extends UnitFieldsDto {
  @ApiProperty({ format: 'uuid', description: 'One of the user’s live homes that is in no building' }) @Raw() @IsUUID() homeId!: string;
}

export class UpdateBuildingUnitDto extends UnitFieldsDto {
  @ApiProperty({ format: 'date-time', description: 'The unit’s updatedAt the client loaded; required; mismatch → 409 UNIT_CHANGED' })
  @Raw()
  @IsISO8601({ strict: true })
  baseUpdatedAt!: string;
}

export class FootprintsQuery {
  @ApiProperty({ format: 'uuid', description: 'A level of this building' }) @IsUUID() levelId!: string;
}

/** One unit of `PATCH /buildings/:id/placements`. */
export class UnitPlacementItemDto {
  @ApiProperty({ format: 'uuid', description: 'A unit of this building (its home id)' }) @Raw() @IsUUID() homeId!: string;
  @ApiProperty({ format: 'date-time', description: 'The unit’s updatedAt the client loaded (optimistic concurrency per unit); a stale one rejects the whole batch with 409 UNIT_CHANGED' })
  @Raw()
  @IsISO8601({ strict: true })
  baseUpdatedAt!: string;
  @ApiProperty({ type: UnitPlacementDto, nullable: true, description: 'Required: the whole triple, or null for "not placed"' })
  @ValidateIf((_: unknown, value: unknown) => value !== null) // null is the clear; undefined falls through to IsDefined
  @IsDefined()
  @ValidateNested()
  @Type(() => UnitPlacementDto)
  placement!: UnitPlacementDto | null;
  @ApiPropertyOptional({ minimum: -HOME_MAX_ELEVATION, maximum: HOME_MAX_ELEVATION, description: 'Building elevation of home-frame y = 0; absent leaves it unchanged' })
  @OptionalNotNull()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_ELEVATION)
  @Max(HOME_MAX_ELEVATION)
  by?: number;
}

export class UpdateUnitPlacementsDto {
  @ApiProperty({ type: [UnitPlacementItemDto], minItems: 1, maxItems: BUILDING_LIMITS.units, description: 'Each unit at most once; written together in one transaction or not at all' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BUILDING_LIMITS.units)
  @ValidateNested({ each: true })
  @Type(() => UnitPlacementItemDto)
  units!: UnitPlacementItemDto[];
}
