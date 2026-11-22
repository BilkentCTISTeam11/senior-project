import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, Matches } from 'class-validator';

export class AiCostsQuery {
  @ApiPropertyOptional({ example: '2026-11', description: 'UTC month; current month or one of the previous 11. Defaults to current.' })
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month?: string;
}

export class AiCostTotalsDto {
  @ApiProperty() calls!: number;
  @ApiProperty() successfulCalls!: number;
  @ApiProperty({ description: 'Micro-USD integer, including conservative estimates for unknown billed usage.' }) costMicroUsd!: string;
  @ApiProperty() inputTokens!: number;
  @ApiProperty() outputTokens!: number;
  @ApiProperty() cacheReadTokens!: number;
  @ApiProperty() cacheWriteTokens!: number;
  @ApiProperty({ description: 'Current configured monthly budget; historical budget snapshots are not stored.' }) budgetMicroUsd!: string;
  @ApiProperty({ type: Number, nullable: true }) usedPercent!: number | null;
}

export class AiOutcomeCountsDto {
  @ApiProperty() success!: number;
  @ApiProperty() refusal!: number;
  @ApiProperty() truncated!: number;
  @ApiProperty() invalid_output!: number;
  @ApiProperty() provider_error!: number;
  @ApiProperty() aborted!: number;
}

export class AiFeatureCostDto {
  @ApiProperty() feature!: string;
  @ApiProperty() calls!: number;
  @ApiProperty({ type: AiOutcomeCountsDto }) outcomes!: AiOutcomeCountsDto;
  @ApiProperty() inputTokens!: number;
  @ApiProperty() outputTokens!: number;
  @ApiProperty() costMicroUsd!: string;
  @ApiProperty() avgDurationMs!: number;
}

export class AiDailyCostDto {
  @ApiProperty({ example: '2026-11-09' }) date!: string;
  @ApiProperty() calls!: number;
  @ApiProperty() costMicroUsd!: string;
}

export class AiSubjectCostDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() calls!: number;
  @ApiProperty() costMicroUsd!: string;
}

export class AiFailureDto {
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() feature!: string;
  @ApiProperty() outcome!: string;
  @ApiProperty({ type: String, nullable: true }) stopReason!: string | null;
  @ApiProperty() durationMs!: number;
}

export class AiCostsResponseDto {
  @ApiProperty() month!: string;
  @ApiProperty({ enum: ['ok', 'warning', 'exceeded'] }) threshold!: 'ok' | 'warning' | 'exceeded';
  @ApiProperty({ type: AiCostTotalsDto }) totals!: AiCostTotalsDto;
  @ApiProperty({ type: [AiFeatureCostDto] }) byFeature!: AiFeatureCostDto[];
  @ApiProperty({ type: [AiDailyCostDto] }) byDay!: AiDailyCostDto[];
  @ApiProperty({ type: [AiSubjectCostDto] }) topUsers!: AiSubjectCostDto[];
  @ApiProperty({ type: [AiSubjectCostDto] }) topVendors!: AiSubjectCostDto[];
  @ApiProperty({ type: [AiFailureDto] }) recentFailures!: AiFailureDto[];
}
