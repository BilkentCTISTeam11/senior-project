import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsISO8601, IsNumber, IsOptional, IsString, IsUUID, Max, Min, ValidateIf, ValidateNested } from 'class-validator';
import { SwingDirection } from '../../generated/prisma/client';

/** CV2-16d0c: what picking a product changes on its opening (the `effectiveFit` patch, metres). Type and wall are never edited. */
export class OpeningProductPatchDto {
  @ApiProperty({ description: 'metres' }) @IsNumber() @Min(0.3) @Max(6) width!: number;
  @ApiProperty({ description: 'metres' }) @IsNumber() @Min(0.3) @Max(6) height!: number;
  @ApiProperty({ description: 'distance from the wall start, metres' }) @IsNumber() @Min(0) offset!: number;
  @ApiProperty({ description: 'metres' }) @IsNumber() @Min(0) @Max(3) sillHeight!: number;
  @ApiPropertyOptional({ enum: SwingDirection }) @IsOptional() @IsEnum(SwingDirection) swing?: SwingDirection;
}

export class ApplyOpeningProductDto {
  @ApiProperty({ description: 'A door or window of the design\'s room (outer or interior wall).' }) @IsString() openingId!: string;
  @ApiProperty({ type: String, nullable: true, description: 'The product to fit; null clears the opening\'s product (the patch is then ignored).' })
  @ValidateIf((_o, value: unknown) => value !== null)
  @IsUUID()
  productId!: string | null;
  @ApiPropertyOptional() @IsOptional() @IsUUID() variantId?: string;
  @ApiProperty({ description: 'Version of the design the client loaded; mismatch gives 409 VERSION_CONFLICT and nothing is written.' })
  @IsInt()
  @Min(1)
  baseVersion!: number;
  @ApiPropertyOptional({ format: 'date-time', description: 'The room\'s updatedAt the client loaded; mismatch gives 409 ROOM_CHANGED.' })
  @IsOptional()
  @IsISO8601()
  baseUpdatedAt?: string;
  @ApiPropertyOptional({ type: OpeningProductPatchDto, description: 'What the pick changes on the opening; omitted when the product already fits as is.' })
  @IsOptional()
  @ValidateNested()
  @Type(() => OpeningProductPatchDto)
  patch?: OpeningProductPatchDto;
}
