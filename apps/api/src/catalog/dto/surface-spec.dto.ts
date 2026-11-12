import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  CurtainType,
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
  /** CV2-16d0a: all five are optional; null/absent keeps today's behaviour. Metres. Cross-field rules: `openingSpecProblem`. */
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Nominal clear passage width, m: display and sort only, except for a SURFACE sliding door where it is the hole the leaf overhangs' })
  @IsOptional()
  @IsNumber()
  @IsPositive()
  @Max(10)
  clearWidth?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Nominal clear passage height, m (see clearWidth)' })
  @IsOptional()
  @IsNumber()
  @IsPositive()
  @Max(10)
  clearHeight?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Sill the product is meant for, m (DOOR: 0 or null)' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10)
  sillHeight?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'SLIDING only: depth of the surface track in front of the wall, m (0..0.30)' })
  @IsOptional()
  @IsNumber()
  @IsPositive()
  @Max(0.3)
  slideDepth?: number | null;
  @ApiPropertyOptional({ enum: ['LEFT', 'RIGHT'], nullable: true, description: 'SLIDING only: the side the panel stacks to as drawn' })
  @IsOptional()
  @IsIn(['LEFT', 'RIGHT'])
  stackHint?: 'LEFT' | 'RIGHT' | null;
  // CV2-16g1b-1a-i: there is deliberately NO `slideMode` here. It is written by the importer only; a vendor body that names it is
  // refused by the global ValidationPipe (forbidNonWhitelisted). It appears on the response (`OpeningSpecResponse`).
}

/** CV2-21 21a0: the curtain type of a `perde` listing (nested like `surface`, `opening` and `paramSpec`). */
export class CurtainSpecDto {
  @ApiProperty({ enum: CurtainType, enumName: 'CurtainType', description: 'SHEER (Tül), DRAPE (Fon) or BLACKOUT (Karartma). Only for OBJECT listings in the perde category.' })
  @IsEnum(CurtainType)
  curtainType!: CurtainType;
}
