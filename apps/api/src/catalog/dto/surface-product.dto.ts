import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsIn,
  IsInt,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  registerDecorator,
  ValidateIf,
  type ValidationOptions,
} from 'class-validator';
import { SurfaceTarget } from '../../generated/prisma/client';

export const SURFACE_TARGETS = ['FLOOR', 'WALL', 'CEILING'] as const satisfies readonly SurfaceTarget[];
export const SURFACE_PRICE_MAX = 10_000_000;
export const SURFACE_MAX_REVISION = 2_147_483_647;

/**
 * The global pipe runs with implicit conversion, which would turn null/false/'' into 0 for a number property and a
 * string into a one-element array. These properties read the raw JSON value instead and let the validators judge it.
 */
const raw = ({ obj, key }: { obj: Record<string, unknown>; key: string }): unknown => obj[key];
/** Raw value; a string is trimmed, anything else is left for the validator to refuse. */
const rawTrimmed = ({ obj, key }: { obj: Record<string, unknown>; key: string }): unknown => {
  const value = obj[key];
  return typeof value === 'string' ? value.trim() : value;
};

/** Optional means absent: an explicit null is rejected rather than treated as omitted. */
const whenPresent = ValidateIf((_object: unknown, value: unknown) => value !== undefined);

/** A finite number with at most two decimals (Decimal(12,2) per square metre); `1e-7` is not "0.00". */
export function IsMoney2(options?: ValidationOptions): PropertyDecorator {
  return (target, propertyKey) =>
    registerDecorator({
      name: 'isMoney2',
      target: target.constructor,
      propertyName: propertyKey as string,
      options: { message: `${String(propertyKey)} must be a number with at most 2 decimal places`, ...options },
      validator: {
        validate: (value: unknown) => typeof value === 'number' && Number.isFinite(value) && Math.round(value * 100) / 100 === value,
      },
    });
}

/** PostgreSQL text cannot hold U+0000; refuse it with a 400 instead of letting the database fail with a 500. */
export function NoNulChar(options?: ValidationOptions): PropertyDecorator {
  return (target, propertyKey) =>
    registerDecorator({
      name: 'noNulChar',
      target: target.constructor,
      propertyName: propertyKey as string,
      options: { message: `${String(propertyKey)} must not contain a NUL character`, ...options },
      validator: { validate: (value: unknown) => typeof value !== 'string' || !value.includes('\u0000') },
    });
}

export class CreateSurfaceProductDto {
  @ApiProperty({ minLength: 2, maxLength: 140, example: 'Mat saten iç cephe boyası' })
  @Transform(rawTrimmed)
  @IsString()
  @NoNulChar()
  @Length(2, 140)
  name!: string;

  @ApiProperty({ description: 'Leaf category under yuzey-malzemeleri' })
  @Transform(raw)
  @IsUUID()
  categoryId!: string;

  @ApiProperty({ description: 'TRY per square metre (plan area), at most two decimals', minimum: 0, maximum: SURFACE_PRICE_MAX, example: 389.9 })
  @Transform(raw)
  @IsMoney2()
  @Min(0)
  @Max(SURFACE_PRICE_MAX)
  price!: number;

  @ApiProperty({ enum: ['TRY'] })
  @Transform(raw)
  @Equals('TRY')
  currency!: 'TRY';

  @ApiProperty({ enum: ['SQUARE_METRE'], description: 'Explicit acknowledgement that the price is per square metre, not per pack/roll/can' })
  @Transform(raw)
  @Equals('SQUARE_METRE')
  priceUnit!: 'SQUARE_METRE';

  @ApiProperty({ enum: SURFACE_TARGETS, isArray: true, minItems: 1, maxItems: 3, description: 'Unique, nonempty; stored FLOOR/WALL/CEILING order' })
  @Transform(raw)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @ArrayUnique()
  @IsIn(SURFACE_TARGETS, { each: true })
  targets!: SurfaceTarget[];

  @ApiPropertyOptional({ maxLength: 4000, description: 'Plain text; empty clears' })
  @Transform(rawTrimmed)
  @whenPresent
  @IsString()
  @NoNulChar()
  @MaxLength(4000)
  description?: string;

  @ApiPropertyOptional({ maxLength: 120, description: 'Empty clears' })
  @Transform(rawTrimmed)
  @whenPresent
  @IsString()
  @NoNulChar()
  @MaxLength(120)
  brand?: string;

  @ApiPropertyOptional({ maxLength: 64, description: 'Vendor stock code, unique among your live products of any kind; empty clears' })
  @Transform(rawTrimmed)
  @whenPresent
  @IsString()
  @NoNulChar()
  @MaxLength(64)
  sku?: string;
}

/**
 * Metadata edit. Deliberately not PartialType(CreateSurfaceProductDto): kind, status, geometry, variants, stock, images,
 * appearance and moderation fields are not part of this contract and are refused as unknown properties.
 */
export class UpdateSurfaceProductDto {
  @ApiPropertyOptional({ minLength: 2, maxLength: 140 })
  @Transform(rawTrimmed)
  @whenPresent
  @IsString()
  @NoNulChar()
  @Length(2, 140)
  name?: string;

  @ApiPropertyOptional({ maxLength: 4000, description: 'Empty clears' })
  @Transform(rawTrimmed)
  @whenPresent
  @IsString()
  @NoNulChar()
  @MaxLength(4000)
  description?: string;

  @ApiPropertyOptional()
  @Transform(raw)
  @whenPresent
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ minimum: 0, maximum: SURFACE_PRICE_MAX })
  @Transform(raw)
  @whenPresent
  @IsMoney2()
  @Min(0)
  @Max(SURFACE_PRICE_MAX)
  price?: number;

  @ApiPropertyOptional({ enum: ['TRY'], description: 'Must match when supplied; it does not count as an edit' })
  @Transform(raw)
  @whenPresent
  @Equals('TRY')
  currency?: 'TRY';

  @ApiPropertyOptional({ enum: ['SQUARE_METRE'], description: 'Must match when supplied; it does not count as an edit' })
  @Transform(raw)
  @whenPresent
  @Equals('SQUARE_METRE')
  priceUnit?: 'SQUARE_METRE';

  @ApiPropertyOptional({ enum: SURFACE_TARGETS, isArray: true, minItems: 1, maxItems: 3 })
  @Transform(raw)
  @whenPresent
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @ArrayUnique()
  @IsIn(SURFACE_TARGETS, { each: true })
  targets?: SurfaceTarget[];

  @ApiPropertyOptional({ maxLength: 120, description: 'Empty clears' })
  @Transform(rawTrimmed)
  @whenPresent
  @IsString()
  @NoNulChar()
  @MaxLength(120)
  brand?: string;

  @ApiPropertyOptional({ maxLength: 64, description: 'Empty clears' })
  @Transform(rawTrimmed)
  @whenPresent
  @IsString()
  @NoNulChar()
  @MaxLength(64)
  sku?: string;
}

export class SurfaceProductQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @ValidateIf((_o: unknown, v: unknown) => v !== undefined)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  page?: number;

  @ApiPropertyOptional({ default: 30, minimum: 1, maximum: 100 })
  @ValidateIf((_o: unknown, v: unknown) => v !== undefined)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export const SURFACE_REVIEW_STATES = ['all', 'pending', 'reviewed'] as const;
export type SurfaceReviewState = (typeof SURFACE_REVIEW_STATES)[number];

export class AdminSurfaceProductQueryDto extends SurfaceProductQueryDto {
  @ApiPropertyOptional({ enum: SURFACE_REVIEW_STATES, default: 'all' })
  @ValidateIf((_o: unknown, v: unknown) => v !== undefined)
  @IsIn(SURFACE_REVIEW_STATES)
  reviewState?: SurfaceReviewState;

  @ApiPropertyOptional({ format: 'uuid' })
  @ValidateIf((_o: unknown, v: unknown) => v !== undefined)
  @IsUUID()
  vendorId?: string;
}

export class ReviewSurfaceProductDto {
  @ApiProperty({ minimum: 1, description: 'The exact content revision the admin inspected' })
  @Transform(raw)
  @IsInt()
  @Min(1)
  @Max(SURFACE_MAX_REVISION)
  expectedRevision!: number;

  @ApiPropertyOptional({ maxLength: 2000 })
  @Transform(rawTrimmed)
  @whenPresent
  @IsString()
  @NoNulChar()
  @MaxLength(2000)
  note?: string;
}
