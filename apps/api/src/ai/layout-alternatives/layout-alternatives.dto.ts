import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, Length, ValidateBy, ValidateIf } from 'class-validator';
import { LAYOUT_PRESET_IDS, LAYOUT_PROFILE_IDS } from './layout-alternatives.presets';
import type { LayoutBalance } from '../chat/layout-alternatives-request';

/** Use a development preset or explicitly confirm one server-issued chat request. */
export class CreateLayoutAlternativesDto {
  @ApiPropertyOptional({ enum: LAYOUT_PRESET_IDS })
  @ValidateIf((dto: CreateLayoutAlternativesDto) => dto.chatRequestId === undefined || dto.preset !== undefined)
  @IsString() @IsIn(LAYOUT_PRESET_IDS) preset?: (typeof LAYOUT_PRESET_IDS)[number];
  @ApiPropertyOptional({ enum: LAYOUT_PROFILE_IDS }) @IsOptional() @IsString() @IsIn(LAYOUT_PROFILE_IDS) profile?: (typeof LAYOUT_PROFILE_IDS)[number];
  @ApiPropertyOptional({ format: 'uuid' })
  @ValidateIf((dto: CreateLayoutAlternativesDto) => dto.chatRequestId !== undefined || dto.confirmedScope !== undefined || dto.confirmedBalance !== undefined)
  @IsUUID() chatRequestId?: string;
  @ApiPropertyOptional({ enum: ['whole-room'] })
  @ValidateIf((dto: CreateLayoutAlternativesDto) => dto.chatRequestId !== undefined || dto.confirmedScope !== undefined || dto.confirmedBalance !== undefined)
  @ValidateBy({ name: 'chatScopeConfirmation', validator: { validate: (scope, args) => {
    const dto = args!.object as CreateLayoutAlternativesDto;
    return scope === 'whole-room' && dto.preset === undefined && dto.profile === undefined;
  } } })
  confirmedScope?: 'whole-room';
  @ApiPropertyOptional({ enum: ['symmetric', 'asymmetric'] })
  @ValidateIf((dto: CreateLayoutAlternativesDto) => dto.confirmedBalance !== undefined)
  @IsIn(['symmetric', 'asymmetric']) confirmedBalance?: LayoutBalance;
}

export class ApproveLayoutAlternativeDto {
  @ApiProperty({ description: 'The candidateId of one stored alternative of this proposal.' }) @IsString() @Length(1, 64) candidateId!: string;
}
