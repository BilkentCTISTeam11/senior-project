import { ApiProperty } from '@nestjs/swagger';
import { AI_MODES, CREDIT_JOBS } from '../../billing/catalogue';
import { PlanPeriod } from '../../generated/prisma/client';

/**
 * S6 §4.8: one public END_USER plan, whitelisted field by field. Hidden limits (`aiDailyAttempts`, `chatDailyMessages`,
 * `aiMonthlyCostCapCents`, `chatTiers`, `designQuota`, `buildingQuota`) and every vendor field are never part of it.
 */
export class PlanResponse {
  @ApiProperty({ type: String }) code!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ enum: PlanPeriod }) period!: PlanPeriod;
  @ApiProperty({ type: Number, description: 'Fixed TL price of the period, VAT included' }) price!: number;
  @ApiProperty({ type: String }) currency!: string;
  @ApiProperty({ type: Number, nullable: true, description: 'USD price of the period in cents; null for the free plan' }) priceUsdCents!: number | null;
  @ApiProperty({ type: Number, description: 'Credits granted every month' }) monthlyCredits!: number;
  @ApiProperty({ type: Number, nullable: true, description: 'Rooms; null = unlimited' }) roomQuota!: number | null;
  @ApiProperty({ type: Number, nullable: true, description: 'Placements per room; null = unlimited' }) placementQuota!: number | null;
  @ApiProperty({ type: Number, nullable: true, description: 'Placements across all rooms; null = unlimited' }) placementTotalQuota!: number | null;
  @ApiProperty({ type: Boolean }) captureEnabled!: boolean;
  @ApiProperty({ type: [String], enum: AI_MODES, isArray: true }) modes!: string[];
  @ApiProperty({ type: Boolean }) isDefault!: boolean;
  @ApiProperty({ type: Number }) sortOrder!: number;
}

export class AddonResponse {
  @ApiProperty({ type: Number }) blockCredits!: number;
  @ApiProperty({ type: Number }) blockPriceUsdCents!: number;
  @ApiProperty({ type: Number }) blockPriceTry!: number;
  @ApiProperty({ type: Number }) webUsageCapUsdCents!: number;
}

/** `GET /plans`: the public plans and the credit price list every client reads (no client hard-codes a cost). */
export class PlanListResponse {
  @ApiProperty({ type: [PlanResponse] }) plans!: PlanResponse[];
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'object', additionalProperties: { type: 'number' } },
    description: `Credits per job (${CREDIT_JOBS.join(', ')}) and mode (${AI_MODES.join(', ')})`,
  })
  creditCosts!: Record<string, Record<string, number>>;
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'array', items: { type: 'string', enum: [...AI_MODES] } },
    description: 'Modes each job can run with today',
  })
  jobModes!: Record<string, string[]>;
  @ApiProperty({ type: String, enum: AI_MODES }) defaultMode!: string;
  @ApiProperty({ type: AddonResponse }) addon!: AddonResponse;
}
