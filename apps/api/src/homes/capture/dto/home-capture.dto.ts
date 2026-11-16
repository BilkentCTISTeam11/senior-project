import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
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
import { OptionalNotNull, Raw } from '../../dto/optional-fields';
import { CAPTURE_CONNECTION_KINDS, CAPTURE_LAYOUT_CAPS, type CaptureConnectionKind } from '../home-capture.rules';

const FINITE = { allowNaN: false, allowInfinity: false } as const;
/** Same sanity bound on a rotation as the P3-0 space DTOs, radians. */
const MAX_ROTATION = 1000;
/** The placement fields are required unless the room is explicitly unplaced. */
const isPlaced = (o: { placed?: boolean }) => o.placed !== false;

/** `POST /homes/capture/rooms` (P3-2 §5.2): one scanned room of a multi-room capture, idempotent by `captureKey`. */
export class CaptureHomeRoomDto extends CaptureRoomDto {
  @ApiProperty({ format: 'uuid', description: 'Client idempotency key of this room: a crypto-random UUID v4 made on the device. A replay of a saved key returns the original result and ignores the rest of the body.' })
  @Raw()
  @IsUUID('4')
  captureKey!: string;

  @ApiPropertyOptional({ description: 'The home of the earlier rooms; absent for the first room (a new home is created)' })
  @OptionalNotNull()
  @IsUUID()
  homeId?: string;

  @ApiPropertyOptional({ minLength: 1, maxLength: 80, description: 'Name of a new home (first room only; ignored with homeId)' })
  @OptionalNotNull()
  @IsString()
  @Length(1, 80)
  homeName?: string;

  @ApiProperty({ description: 'Level floor elevation in the home frame, metres; an existing level within ±0.5 m is reused', minimum: -HOME_MAX_ELEVATION, maximum: HOME_MAX_ELEVATION })
  @Raw()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_ELEVATION)
  @Max(HOME_MAX_ELEVATION)
  levelElevation!: number;

  @ApiProperty({ minLength: 1, maxLength: 80, description: 'Used only when the level is created', example: 'Zemin kat' })
  @Raw()
  @IsString()
  @Length(1, 80)
  levelName!: string;

  @ApiProperty({ enum: SpaceKind, enumName: 'SpaceKind' })
  @Raw()
  @IsEnum(SpaceKind)
  kind!: SpaceKind;

  @ApiPropertyOptional({ enum: RoomType, enumName: 'RoomType', nullable: true })
  @IsOptional()
  @Raw()
  @ValidateIf((_, value) => value !== null)
  @IsEnum(RoomType)
  roomType?: RoomType | null;

  @ApiPropertyOptional({ default: true, description: 'false: no placement yet; stored at the home origin on the level of levelElevation' })
  @OptionalNotNull()
  @IsBoolean()
  placed?: boolean;

  @ApiPropertyOptional({ description: 'Room local frame (as submitted) → home frame; required unless placed is false', minimum: -HOME_MAX_OFFSET, maximum: HOME_MAX_OFFSET })
  @ValidateIf(isPlaced)
  @Raw()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_OFFSET)
  @Max(HOME_MAX_OFFSET)
  x?: number;

  @ApiPropertyOptional({ minimum: -HOME_MAX_OFFSET, maximum: HOME_MAX_OFFSET })
  @ValidateIf(isPlaced)
  @Raw()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_OFFSET)
  @Max(HOME_MAX_OFFSET)
  z?: number;

  @ApiPropertyOptional({ description: 'Radians about +Y' })
  @ValidateIf(isPlaced)
  @Raw()
  @IsNumber(FINITE)
  @Min(-MAX_ROTATION)
  @Max(MAX_ROTATION)
  rotationY?: number;

  @ApiPropertyOptional({ description: 'Floor offset relative to the level, metres', minimum: -HOME_MAX_ELEVATION, maximum: HOME_MAX_ELEVATION })
  @ValidateIf(isPlaced)
  @Raw()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_ELEVATION)
  @Max(HOME_MAX_ELEVATION)
  elevation?: number;
}

export class CaptureLayoutLevelDto {
  @ApiProperty({ minimum: -HOME_MAX_ELEVATION, maximum: HOME_MAX_ELEVATION })
  @Raw()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_ELEVATION)
  @Max(HOME_MAX_ELEVATION)
  elevation!: number;

  @ApiProperty({ minLength: 1, maxLength: 80, description: 'Used only when the level is created; existing levels keep their name' })
  @Raw()
  @IsString()
  @Length(1, 80)
  name!: string;
}

/** P3-5 5b: the pose of an unplaced space of a resumed session, in that session's own (submitted) frame. */
export class CaptureSessionPoseDto {
  @ApiProperty({ format: 'uuid', description: 'The scan session (a UUID made on the device); the unplaced spaces of one home with the same key are one block' })
  @Raw()
  @IsUUID()
  key!: string;

  @ApiProperty({ minimum: -HOME_MAX_OFFSET, maximum: HOME_MAX_OFFSET, description: 'Room local frame (as submitted) → the session frame, metres' })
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

  @ApiProperty({ description: 'Radians about +Y', minimum: -MAX_ROTATION, maximum: MAX_ROTATION })
  @Raw()
  @IsNumber(FINITE)
  @Min(-MAX_ROTATION)
  @Max(MAX_ROTATION)
  rotationY!: number;
}

/** The fields an unplaced space may carry too (P3-5 5b D3): validated when present, required only for a placed one. */
const placedOrGiven = (o: { placed?: boolean }, value: unknown) => isPlaced(o) || value !== undefined;

export class CaptureLayoutSpaceDto {
  @ApiProperty({ format: 'uuid' })
  @Raw()
  @IsUUID('4')
  captureKey!: string;

  @ApiPropertyOptional({ default: true, description: 'false: keep the stored placement (x, z, rotationY and placed are never written for such a space; see levelElevation, elevation and sessionPose)' })
  @OptionalNotNull()
  @IsBoolean()
  placed?: boolean;

  @ApiPropertyOptional({
    description:
      'Required unless placed is false; matched to a level within ±0.5 m. With placed false (P3-5 5b): moves a still unplaced, capture-managed space to that level; ' +
      'the level must be in levels or already in the home (400 VALIDATION_FAILED otherwise)',
    minimum: -HOME_MAX_ELEVATION,
    maximum: HOME_MAX_ELEVATION,
  })
  @ValidateIf(placedOrGiven)
  @Raw()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_ELEVATION)
  @Max(HOME_MAX_ELEVATION)
  levelElevation?: number;

  @ApiPropertyOptional({ minimum: -HOME_MAX_OFFSET, maximum: HOME_MAX_OFFSET })
  @ValidateIf(isPlaced)
  @Raw()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_OFFSET)
  @Max(HOME_MAX_OFFSET)
  x?: number;

  @ApiPropertyOptional({ minimum: -HOME_MAX_OFFSET, maximum: HOME_MAX_OFFSET })
  @ValidateIf(isPlaced)
  @Raw()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_OFFSET)
  @Max(HOME_MAX_OFFSET)
  z?: number;

  @ApiPropertyOptional({ description: 'Radians about +Y' })
  @ValidateIf(isPlaced)
  @Raw()
  @IsNumber(FINITE)
  @Min(-MAX_ROTATION)
  @Max(MAX_ROTATION)
  rotationY?: number;

  @ApiPropertyOptional({ description: 'Floor offset relative to the level, metres. Required unless placed is false; with placed false (P3-5 5b) it is written for a still unplaced, capture-managed space', minimum: -HOME_MAX_ELEVATION, maximum: HOME_MAX_ELEVATION })
  @ValidateIf(placedOrGiven)
  @Raw()
  @IsNumber(FINITE)
  @Min(-HOME_MAX_ELEVATION)
  @Max(HOME_MAX_ELEVATION)
  elevation?: number;

  @ApiPropertyOptional({
    type: CaptureSessionPoseDto,
    description:
      'P3-5 5b: only with placed false. The space origin’s pose in the scan session’s own frame (the frame x/z/rotationY of a placed item use); ' +
      'stored (re-anchored by the room’s capture anchor, key kept) for a still unplaced, capture-managed space and cleared by every placement. Ignored for a placed item.',
  })
  @ValidateIf((_o: unknown, value: unknown) => value !== undefined)
  @ValidateNested()
  @Type(() => CaptureSessionPoseDto)
  sessionPose?: CaptureSessionPoseDto;
}

export class CaptureLayoutSideDto {
  @ApiProperty({ format: 'uuid' })
  @Raw()
  @IsUUID('4')
  captureKey!: string;

  @ApiPropertyOptional({ description: 'Opening id in that room (openings[] or structureOpenings[]); none for STAIR' })
  @OptionalNotNull()
  @IsString()
  @Length(1, 64)
  openingId?: string;
}

export class CaptureLayoutConnectionDto {
  @ApiProperty({ enum: CAPTURE_CONNECTION_KINDS, enumName: 'CaptureConnectionKind' })
  @Raw()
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
