import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  OpeningOperation,
  OpeningProductType,
  SurfacePriceUnit,
  SurfaceTarget,
} from '../../generated/prisma/client';
export class SurfaceSpecDto {
  @ApiProperty({ enum: SurfaceTarget, isArray: true })
  @IsArray()
  @IsEnum(SurfaceTarget, { each: true })
  targets!: SurfaceTarget[];
  @ApiProperty({ enum: SurfacePriceUnit })
  @IsEnum(SurfacePriceUnit)
  priceUnit!: SurfacePriceUnit;
  @ApiProperty() @IsNumber() @Min(0.05) @Max(5) repeatWidth!: number;
  @ApiProperty() @IsNumber() @Min(0.05) @Max(5) repeatHeight!: number;
  @ApiPropertyOptional() @IsOptional() @IsString() paintHex?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) paintCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(1) @Max(30) coverageM2PerLitre?: number;
  @ApiPropertyOptional({ default: 2 }) @IsOptional() @IsInt() @Min(1) @Max(3) coats?: number;
  @ApiPropertyOptional({ type: Number, nullable: true }) @IsOptional() @IsNumber() @Min(0) @Max(30) wastePct?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true }) @IsOptional() @IsNumber() @Min(0.1) @Max(50) packM2?: number | null;
}
export class OpeningSpecDto {
  @ApiProperty({ enum: OpeningProductType })
  @IsEnum(OpeningProductType)
  openingType!: OpeningProductType;
  @ApiProperty({ enum: OpeningOperation }) @IsEnum(OpeningOperation) operation!: OpeningOperation;
}
