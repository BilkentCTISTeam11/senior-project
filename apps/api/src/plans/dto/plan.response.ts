import { ApiProperty } from '@nestjs/swagger';
import { PlanAudience, PlanPeriod } from '../../generated/prisma/client';

export class PlanResponse {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ enum: PlanAudience }) audience!: PlanAudience;
  @ApiProperty({ type: String }) code!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ enum: PlanPeriod }) period!: PlanPeriod;
  @ApiProperty({ type: Number }) price!: number;
  @ApiProperty({ type: String }) currency!: string;
  @ApiProperty({ type: Number, nullable: true }) listingQuota!: number | null;
  @ApiProperty({ type: Number, nullable: true }) roomQuota!: number | null;
  @ApiProperty({ type: Number, nullable: true }) designQuota!: number | null;
  @ApiProperty({ type: Number, nullable: true }) placementQuota!: number | null;
  @ApiProperty({ type: Boolean }) captureEnabled!: boolean;
  @ApiProperty({ type: Boolean }) aiEnabled!: boolean;
  @ApiProperty({ type: Number }) aiAllowance!: number;
  @ApiProperty({ type: Boolean }) chatEnabled!: boolean;
  @ApiProperty({ type: [String], enum: ['fast', 'balanced', 'strong'], isArray: true }) chatTiers!: string[];
  @ApiProperty({ type: Number, minimum: 0 }) chatMonthlyCredits!: number;
  @ApiProperty({ type: Number, minimum: 0 }) chatDailyMessages!: number;
  @ApiProperty({ type: Boolean }) variantsEnabled!: boolean;
  @ApiProperty({ type: Boolean }) isDefault!: boolean;
  @ApiProperty({ type: Number }) sortOrder!: number;
  @ApiProperty({ type: Date, format: 'date-time' }) createdAt!: Date;
}
