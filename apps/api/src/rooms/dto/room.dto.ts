import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDefined,
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
  IsEnum,
  IsInt,
  IsIn,
  ValidateIf,
  type ValidationArguments,
  IsNumber,
  IsOptional,
  Matches,
  IsString,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  ROOM_CEILING_MIN, ROOM_CEILING_MAX, AnchorTypeSchema, CapturedObjectSourceSchema,
  type AnchorType, type CapturedObjectSource,
} from '@keyif/scene-schema';
import { CapabilityClass, OpeningType, SwingDirection } from '../../generated/prisma/client';

export class OpeningInputDto {
  @ApiProperty() @IsInt() @Min(0) wallIndex!: number;
  @ApiProperty({ enum: OpeningType }) @IsEnum(OpeningType) type!: OpeningType;
  @ApiProperty({ description: 'metres' }) @IsNumber() @Min(0.3) @Max(6) width!: number;
  @ApiProperty({ description: 'metres' }) @IsNumber() @Min(0.3) @Max(6) height!: number;
  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(3)
  sillHeight?: number;
  @ApiProperty({ description: 'distance from the wall start, metres' })
  @IsNumber()
  @Min(0)
  offset!: number;
  @ApiPropertyOptional({ enum: SwingDirection, default: SwingDirection.NONE })
  @IsOptional()
  @IsEnum(SwingDirection)
  swing?: SwingDirection;
}

class RoomBaseDto {
  @ApiProperty({ example: 'Yatak odam' }) @IsString() @Length(1, 80) name!: string;
  @ApiProperty({ description: 'metres', example: 2.7 })
  @IsNumber()
  @Min(ROOM_CEILING_MIN)
  @Max(ROOM_CEILING_MAX)
  ceilingHeight!: number;
  @ApiPropertyOptional({ enum: CapabilityClass, default: CapabilityClass.C })
  @IsOptional()
  @IsEnum(CapabilityClass)
  originClass?: CapabilityClass;
  @ApiPropertyOptional({ type: [OpeningInputDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => OpeningInputDto)
  openings?: OpeningInputDto[];
  @ApiPropertyOptional({
    description: 'At most one axis-aligned raised floor rectangle, in metres',
    type: 'array',
    items: {
      type: 'object',
      required: ['id', 'x', 'z', 'width', 'depth', 'elevation'],
      properties: {
        id: { type: 'string' },
        x: { type: 'number' },
        z: { type: 'number' },
        width: { type: 'number' },
        depth: { type: 'number' },
        elevation: { type: 'number' },
      },
    },
  })
  @Allow()
  raisedAreas?: unknown;
}

/** FR-ROOM-01: quick rectangular mode. */
export class CreateRectRoomDto extends RoomBaseDto {
  @ApiProperty({ description: 'metres', example: 4.2 }) @IsNumber() @Min(1) @Max(30) width!: number;
  @ApiProperty({ description: 'metres', example: 3.6 }) @IsNumber() @Min(1) @Max(30) depth!: number;
}

/** FR-ROOM-02: freeform floor polygon. */
export class CreatePolygonRoomDto extends RoomBaseDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'array', items: { type: 'number' } },
    example: [
      [0, 0],
      [4, 0],
      [4, 3],
      [0, 3],
    ],
  })
  @IsArray()
  @ArrayMinSize(3)
  @ArrayMaxSize(40)
  floorPolygon!: [number, number][];
}

/** FR-ROOM-05: from a platform template. */
export class CreateFromTemplateDto {
  @ApiProperty({ example: 'bedroom-small' }) @IsString() templateKey!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 80) name?: string;
  @ApiPropertyOptional({ enum: CapabilityClass, default: CapabilityClass.C })
  @IsOptional() @IsEnum(CapabilityClass) originClass?: CapabilityClass;
}

export class UpdateRoomDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 80) name?: string;
  @ApiPropertyOptional({ description: 'metres' })
  @IsOptional()
  @IsNumber()
  @Min(ROOM_CEILING_MIN)
  @Max(ROOM_CEILING_MAX)
  ceilingHeight?: number;
  @ApiPropertyOptional({ type: 'array', items: { type: 'array', items: { type: 'number' } } })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(3)
  @ArrayMaxSize(40)
  floorPolygon?: [number, number][];
  @ApiPropertyOptional({ type: [OpeningInputDto], description: 'Replaces the opening set' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => OpeningInputDto)
  openings?: OpeningInputDto[];
  @ApiPropertyOptional({
    description: 'Replaces the raised floor rectangle (empty array removes it)',
    type: 'array',
    items: {
      type: 'object',
      required: ['id', 'x', 'z', 'width', 'depth', 'elevation'],
      properties: {
        id: { type: 'string' },
        x: { type: 'number' },
        z: { type: 'number' },
        width: { type: 'number' },
        depth: { type: 'number' },
        elevation: { type: 'number' },
      },
    },
  })
  @Allow()
  raisedAreas?: unknown;
}


@ValidatorConstraint({ name: 'finiteVec2Polygon', async: false })
class FiniteVec2Polygon implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return Array.isArray(value) && value.every((point: unknown) =>
      Array.isArray(point) && point.length === 2 && point.every((n: unknown) => typeof n === 'number' && Number.isFinite(n)));
  }
  defaultMessage(): string { return 'floorPolygon must contain finite [x, z] pairs'; }
}

export class CapturePositionDto {
  @ApiProperty() @IsNumber() x!: number;
  @ApiProperty() @IsNumber() y!: number;
  @ApiProperty() @IsNumber() z!: number;
}

@ValidatorConstraint({ name: 'captureKeyWithRawCategory', async: false })
class CaptureKeyWithRawCategory implements ValidatorConstraintInterface {
  validate(category: unknown, args: ValidationArguments): boolean {
    const object = args.object as CapturedObjectInputDto;
    return !(object.rawCategory !== undefined || object.source === 'MANUAL' || object.source === 'DETECTOR') || (typeof category === 'string'
      && /^[a-z0-9_]+(\.[a-z0-9_]+){0,2}$/.test(category) && category.length <= 40);
  }
  defaultMessage(): string { return 'category must be a well-formed capture key for records with rawCategory, MANUAL or DETECTOR source'; }
}

export class WallColorInputDto {
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) wallIndex!: number;
  @ApiProperty({ pattern: '^#[0-9a-fA-F]{6}$' })
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.toLowerCase() : value)
  @Matches(/^#[0-9a-f]{6}$/) colorHex!: string;
}
export class SurfaceColorsInputDto {
  @ApiPropertyOptional({ pattern: '^#[0-9a-fA-F]{6}$' }) @ValidateIf((_object, value: unknown) => value !== undefined)
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.toLowerCase() : value)
  @Matches(/^#[0-9a-f]{6}$/) floor?: string;
  @ApiPropertyOptional({ pattern: '^#[0-9a-fA-F]{6}$' }) @ValidateIf((_object, value: unknown) => value !== undefined)
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.toLowerCase() : value)
  @Matches(/^#[0-9a-f]{6}$/) ceiling?: string;
  @ApiPropertyOptional({ type: [WallColorInputDto], maxItems: 40 }) @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsArray() @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => WallColorInputDto) walls?: WallColorInputDto[];
}

export class CapturedObjectInputDto {
  @ApiPropertyOptional({ pattern: '^#[0-9a-fA-F]{6}$' }) @ValidateIf((_object, value: unknown) => value !== undefined)
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.toLowerCase() : value)
  @Matches(/^#[0-9a-f]{6}$/) colorHex?: string;
  @ApiProperty({ maxLength: 40 })
  @Transform(({ obj, value }: { obj: Record<string, unknown>; value: unknown }) =>
    (obj.rawCategory !== undefined || obj.source === 'MANUAL' || obj.source === 'DETECTOR') && typeof value === 'string' ? value.trim().toLowerCase() : value)
  @IsString() @Length(1, 40) @Validate(CaptureKeyWithRawCategory) category!: string;
  @ApiPropertyOptional({ minLength: 1, maxLength: 40 })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key])
  @IsString() @Length(1, 40) rawCategory?: string;
  @ApiPropertyOptional({ enum: AnchorTypeSchema.options })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsIn(AnchorTypeSchema.options) anchor?: AnchorType;
  @ApiPropertyOptional({ enum: CapturedObjectSourceSchema.options })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsIn(CapturedObjectSourceSchema.options) source?: CapturedObjectSource;
  @ApiProperty({ minimum: 0.05, maximum: 10 }) @IsNumber() @Min(0.05) @Max(10) width!: number;
  @ApiProperty({ minimum: 0.05, maximum: 10 }) @IsNumber() @Min(0.05) @Max(10) depth!: number;
  @ApiProperty({ minimum: 0.01, maximum: 10 }) @IsNumber() @Min(0.01) @Max(10) height!: number;
  @ApiProperty({ type: CapturePositionDto }) @IsDefined() @ValidateNested() @Type(() => CapturePositionDto) position!: CapturePositionDto;
  @ApiProperty() @IsNumber() rotationY!: number;
  @ApiProperty() @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key]) @IsBoolean() visible!: boolean;
  @ApiPropertyOptional({ required: false, default: false }) @IsOptional() @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key]) @IsBoolean() userCorrected?: boolean;
}

/** Only normalized geometry leaves the device. Ids and room provenance are server-owned. */
export class CaptureRoomDto {
  @ApiPropertyOptional({ type: SurfaceColorsInputDto }) @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsDefined() @ValidateNested() @Type(() => SurfaceColorsInputDto) surfaceColors?: SurfaceColorsInputDto;
  @ApiProperty() @IsString() @Length(1, 80) name!: string;
  @ApiProperty({ minimum: ROOM_CEILING_MIN, maximum: ROOM_CEILING_MAX })
  @IsNumber() @Min(ROOM_CEILING_MIN) @Max(ROOM_CEILING_MAX) ceilingHeight!: number;
  @ApiProperty({ type: 'array', minItems: 3, maxItems: 40, items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' } } })
  @IsArray() @ArrayMinSize(3) @ArrayMaxSize(40) @Validate(FiniteVec2Polygon) floorPolygon!: [number, number][];
  @ApiProperty({ type: [OpeningInputDto], maxItems: 20 })
  @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => OpeningInputDto) openings!: OpeningInputDto[];
  @ApiProperty({ type: [CapturedObjectInputDto], maxItems: 150 })
  @IsArray() @ArrayMaxSize(150) @ValidateNested({ each: true }) @Type(() => CapturedObjectInputDto) capturedObjects!: CapturedObjectInputDto[];
  @ApiPropertyOptional({ required: false }) @IsOptional() @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key]) @IsBoolean() consent?: boolean;
  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 1000 }) @IsOptional() @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key]) @IsInt() @Min(1) @Max(1000) consentVersion?: number;
}
