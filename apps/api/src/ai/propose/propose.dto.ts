import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayUnique, IsBoolean, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max, Min, ValidateNested,
} from 'class-validator';
import { PROPOSE_MODES, type ProposeMode } from './propose.types';

export class PriceBandDto {
  @ApiProperty({ description: 'TRY, advisory lower bound' }) @IsNumber({ allowNaN: false, allowInfinity: false }) @Min(0) min!: number;
  @ApiProperty({ description: 'TRY, hard ceiling for what the AI adds' }) @IsNumber({ allowNaN: false, allowInfinity: false }) @Min(0) @Max(10_000_000) max!: number;
}

export class ProposeDto {
  @ApiProperty({ description: 'One per click; reused only for a network retry with exactly the same body.' })
  @IsString() @Matches(/^[\x21-\x7e]{1,128}$/) requestKey!: string;

  @ApiProperty({ description: 'Saved-design version the editor scene is based on (as in PUT /designs/:id).' })
  @IsInt() @Min(0) baseVersion!: number;

  @ApiProperty({ description: '1..1200 characters after normalisation' }) @IsString() @Length(1, 6000) brief!: string;

  @ApiProperty({ type: PriceBandDto }) @ValidateNested() @Type(() => PriceBandDto) priceBand!: PriceBandDto;

  @ApiProperty({ enum: PROPOSE_MODES }) @IsIn(PROPOSE_MODES) mode!: ProposeMode;

  @ApiPropertyOptional({ description: 'Consent to move the design\'s own items; only with mode PLACE_ONLY.' })
  @IsOptional() @IsBoolean() allowMoveManual?: boolean;

  @ApiPropertyOptional({ type: [String], description: 'Products the user chose (OBJECT, non-opening, non-bundle).' })
  @IsOptional() @ArrayMaxSize(12) @ArrayUnique() @IsUUID('all', { each: true }) pinnedProductIds?: string[];

  @ApiPropertyOptional({ description: 'The editor\'s current SceneDocument; absent means the saved scene.' })
  @IsOptional() @IsObject() scene?: Record<string, unknown>;
}

export class AcceptDto {
  @ApiProperty() @IsString() @Matches(/^[\x21-\x7e]{1,128}$/) requestKey!: string;
}
