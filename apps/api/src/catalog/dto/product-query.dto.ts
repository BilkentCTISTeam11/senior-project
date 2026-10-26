import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsArray, IsBoolean, IsEnum, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { AnchorType, ProductKind, SurfaceTarget } from '../../generated/prisma/client';

export enum ProductSort {
  RELEVANCE = 'relevance',
  PRICE_ASC = 'price_asc',
  PRICE_DESC = 'price_desc',
  NEWEST = 'newest',
}

const toArray = ({ value }: { value: unknown }): string[] | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  if (Array.isArray(value)) return value.map(String);
  return String(value)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
};

const toBool = ({ value }: { value: unknown }): boolean | undefined =>
  value === undefined || value === '' ? undefined : value === true || value === 'true' || value === '1';

/** FR-CAT-04/05/06: full-text query + combinable filters + sort, all optional. */
export class ProductQueryDto {
  @ApiPropertyOptional({ enum: ProductKind }) @IsOptional() @IsEnum(ProductKind) kind?: ProductKind;
  @ApiPropertyOptional({ enum: SurfaceTarget })
  @IsOptional()
  @IsEnum(SurfaceTarget)
  surfaceTarget?: SurfaceTarget;

  @ApiPropertyOptional({ description: 'Full-text query (Turkish-tolerant)', example: 'kirmizi koltuk' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @ApiPropertyOptional({ description: 'Category slug, or several comma-separated; each includes its descendants' })
  @IsOptional()
  @IsString()
  category?: string;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsNumber()
  @Min(0)
  priceMin?: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsNumber()
  @Min(0)
  priceMax?: number;

  @ApiPropertyOptional({ type: [String], description: 'Comma-separated or repeated' })
  @IsOptional()
  @Transform(toArray)
  @IsArray()
  colour?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @Transform(toArray)
  @IsArray()
  material?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @Transform(toArray)
  @IsArray()
  style?: string[];

  @ApiPropertyOptional({ description: 'Vendor slug' })
  @IsOptional()
  @IsString()
  vendor?: string;

  @ApiPropertyOptional({ description: 'City of at least one store location' })
  @IsOptional()
  @IsString()
  city?: string;

  @ApiPropertyOptional({ description: 'Only products with a validated 3D asset' })
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  has3d?: boolean;

  @ApiPropertyOptional({ enum: AnchorType, description: 'Placement behaviour (editor replace flow)' })
  @IsOptional()
  @IsEnum(AnchorType)
  anchorType?: AnchorType;

  @ApiPropertyOptional({ enum: ProductSort, default: ProductSort.RELEVANCE })
  @IsOptional()
  @IsEnum(ProductSort)
  sort?: ProductSort;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 24, maximum: 60 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  pageSize?: number;
}
