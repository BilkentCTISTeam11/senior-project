import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Length } from 'class-validator';
import { LAYOUT_PRESET_IDS, LAYOUT_PROFILE_IDS } from './layout-alternatives.presets';

/** `POST /designs/:id/ai/layout-alternatives`: an allowlisted preset id (and optionally a server fixture profile id). Nothing else is accepted (the global pipe is whitelist + forbidNonWhitelisted). */
export class CreateLayoutAlternativesDto {
  @ApiProperty({ enum: LAYOUT_PRESET_IDS }) @IsString() @IsIn(LAYOUT_PRESET_IDS) preset!: (typeof LAYOUT_PRESET_IDS)[number];
  @ApiPropertyOptional({ enum: LAYOUT_PROFILE_IDS }) @IsOptional() @IsString() @IsIn(LAYOUT_PROFILE_IDS) profile?: (typeof LAYOUT_PROFILE_IDS)[number];
}

export class ApproveLayoutAlternativeDto {
  @ApiProperty({ description: 'The candidateId of one stored alternative of this proposal.' }) @IsString() @Length(1, 64) candidateId!: string;
}
