import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsNumber,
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
import { RoomType, SpaceKind } from '../../../generated/prisma/client';
import { CaptureRoomDto } from '../../../rooms/dto/room.dto';
import { CAPTURE_CONNECTION_KINDS, CAPTURE_LAYOUT_CAPS, type CaptureConnectionKind } from '../home-capture.rules';

const FINITE = { allowNaN: false, allowInfinity: false } as const;
/** Same sanity bound on a rotation as the P3-0 space DTOs, radians. */
const MAX_ROTATION = 1000;
/** Keeps the raw value, so `IsBoolean` refuses "false" strings instead of implicit conversion turning them true. */
const raw = ({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key];
/** The placement fields are required unless the room is explicitly unplaced. */
const isPlaced = (o: { placed?: boolean }) => o.placed !== false;

/** `POST /homes/capture/rooms` (P3-2 §5.2): one scanned room of a multi-room capture, idempotent by `captureKey`. */
export class CaptureHomeRoomDto extends CaptureRoomDto {
  @ApiProperty({ format: 'uuid', description: 'Client idempotency key of this room: a crypto-random UUID v4 made on the device. A replay of a saved key returns the original result and ignores the rest of the body.' })
  @IsUUID('4')
  captureKey!: string;

  @ApiPropertyOptional({ description: 'The home of the earlier rooms; absent for the first room (a new home is created)' })
  @IsOptional()
  @IsUUID()
  homeId?: string;

  @ApiPropertyOptional({ minLength: 1, maxLength: 80, description: 'Name of a new home (first room only; ignored with homeId)' })
  @IsOptional()
  @IsString()
  @Length(1, 80)
  homeName?: string;

  @ApiProperty({ description: 'Level floor elevation in the home frame, metres; an existing level within ±0.5 m is reused', minimum: -HOME_MAX_ELEVATION, maximum: HOME_MAX_ELEVATION })
  @IsNumber(FINITE)
  @Min(-HOME_MAX_ELEVATION)
  @Max(HOME_MAX_ELEVATION)
  levelElevation!: number;

  @ApiProperty({ minLength: 1, maxLength: 80, description: 'Used only when the level is created', example: 'Zemin kat' })
  @IsString()
  @Length(1, 80)
  levelName!: string;

  @ApiProperty({ enum: SpaceKind, enumName: 'SpaceKind' })
  @IsEnum(SpaceKind)
  kind!: SpaceKind;

  @ApiPropertyOptional({ enum: RoomType, enumName: 'RoomType', nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsEnum(RoomType)
  roomType?: RoomType | null;

  @ApiPropertyOptional({ default: true, description: 'false: no placement yet; stored at the home origin on the level of levelElevation' })
  @IsOptional()
  @Transform(raw)
  @IsBoolean()
  placed?: boolean;

  @ApiPropertyOptional({ description: 'Room local frame (as submitted) → home frame; required unless placed is false', minimum: -HOME_MAX_OFFSET, maximum: HOME_MAX_OFFSET })
  @ValidateIf(isPlaced)
  @IsNumber(FINITE)
  @Min(-HOME_MAX_OFFSET)
  @Max(HOME_MAX_OFFSET)
  x?: number;

  @ApiPropertyOptional({ minimum: -HOME_MAX_OFFSET, maximum: HOME_MAX_OFFSET })
  @ValidateIf(isPlaced)
  @IsNumber(FINITE)
  @Min(-HOME_MAX_OFFSET)
  @Max(HOME_MAX_OFFSET)
  z?: number;

  @ApiPropertyOptional({ description: 'Radians about +Y' })
  @ValidateIf(isPlaced)
  @IsNumber(FINITE)
  @Min(-MAX_ROTATION)
  @Max(MAX_ROTATION)
  rotationY?: number;

  @ApiPropertyOptional({ description: 'Floor offset relative to the level, metres', minimum: -HOME_MAX_ELEVATION, maximum: HOME_MAX_ELEVATION })
  @ValidateIf(isPlaced)
  @IsNumber(FINITE)
  @Min(-HOME_MAX_ELEVATION)
  @Max(HOME_MAX_ELEVATION)
  elevation?: number;
}

export class CaptureLayoutLevelDto {
  @ApiProperty({ minimum: -HOME_MAX_ELEVATION, maximum: HOME_MAX_ELEVATION })
  @IsNumber(FINITE)
  @Min(-HOME_MAX_ELEVATION)
  @Max(HOME_MAX_ELEVATION)
  elevation!: number;

  @ApiProperty({ minLength: 1, maxLength: 80, description: 'Used only when the level is created; existing levels keep their name' })
  @IsString()
  @Length(1, 80)
  name!: string;
}

export class CaptureLayoutSpaceDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  captureKey!: string;

  @ApiPropertyOptional({ default: true, description: 'false: keep the stored placement' })
  @IsOptional()
  @Transform(raw)
  @IsBoolean()
  placed?: boolean;

  @ApiPropertyOptional({ description: 'Required unless placed is false; matched to a level within ±0.5 m', minimum: -HOME_MAX_ELEVATION, maximum: HOME_MAX_ELEVATION })
  @ValidateIf(isPlaced)
  @IsNumber(FINITE)
  @Min(-HOME_MAX_ELEVATION)
  @Max(HOME_MAX_ELEVATION)
  levelElevation?: number;

  @ApiPropertyOptional({ minimum: -HOME_MAX_OFFSET, maximum: HOME_MAX_OFFSET })
  @ValidateIf(isPlaced)
  @IsNumber(FINITE)
  @Min(-HOME_MAX_OFFSET)
  @Max(HOME_MAX_OFFSET)
  x?: number;

  @ApiPropertyOptional({ minimum: -HOME_MAX_OFFSET, maximum: HOME_MAX_OFFSET })
  @ValidateIf(isPlaced)
  @IsNumber(FINITE)
  @Min(-HOME_MAX_OFFSET)
  @Max(HOME_MAX_OFFSET)
  z?: number;

  @ApiPropertyOptional({ description: 'Radians about +Y' })
  @ValidateIf(isPlaced)
  @IsNumber(FINITE)
  @Min(-MAX_ROTATION)
  @Max(MAX_ROTATION)
  rotationY?: number;

  @ApiPropertyOptional({ minimum: -HOME_MAX_ELEVATION, maximum: HOME_MAX_ELEVATION })
  @ValidateIf(isPlaced)
  @IsNumber(FINITE)
  @Min(-HOME_MAX_ELEVATION)
  @Max(HOME_MAX_ELEVATION)
  elevation?: number;
}

export class CaptureLayoutSideDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  captureKey!: string;

  @ApiPropertyOptional({ description: 'Opening id in that room (openings[] or structureOpenings[]); none for STAIR' })
  @IsOptional()
  @IsString()
  @Length(1, 64)
  openingId?: string;
}

export class CaptureLayoutConnectionDto {
  @ApiProperty({ enum: CAPTURE_CONNECTION_KINDS, enumName: 'CaptureConnectionKind' })
  @IsIn(CAPTURE_CONNECTION_KINDS)
  kind!: CaptureConnectionKind;

  @ApiProperty({ type: CaptureLayoutSideDto })
  @ValidateNested()
  @Type(() => CaptureLayoutSideDto)
  a!: CaptureLayoutSideDto;

  @ApiProperty({ type: CaptureLayoutSideDto })
  @ValidateNested()
  @Type(() => CaptureLayoutSideDto)
  b!: CaptureLayoutSideDto;
}

/** `PUT /homes/:id/capture-layout` (P3-2 §5.3): the full desired capture state of the home. */
export class CaptureLayoutDto {
  @ApiProperty({ type: [CaptureLayoutLevelDto], maxItems: CAPTURE_LAYOUT_CAPS.levels })
  @IsArray()
  @ArrayMaxSize(CAPTURE_LAYOUT_CAPS.levels)
  @ValidateNested({ each: true })
  @Type(() => CaptureLayoutLevelDto)
  levels!: CaptureLayoutLevelDto[];

  @ApiProperty({ type: [CaptureLayoutSpaceDto], maxItems: CAPTURE_LAYOUT_CAPS.spaces })
  @IsArray()
  @ArrayMaxSize(CAPTURE_LAYOUT_CAPS.spaces)
  @ValidateNested({ each: true })
  @Type(() => CaptureLayoutSpaceDto)
  spaces!: CaptureLayoutSpaceDto[];

  @ApiProperty({ type: [CaptureLayoutConnectionDto], maxItems: CAPTURE_LAYOUT_CAPS.connections })
  @IsArray()
  @ArrayMaxSize(CAPTURE_LAYOUT_CAPS.connections)
  @ValidateNested({ each: true })
  @Type(() => CaptureLayoutConnectionDto)
  connections!: CaptureLayoutConnectionDto[];
}
