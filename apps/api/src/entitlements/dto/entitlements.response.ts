import { ApiProperty } from '@nestjs/swagger';
import { type QuotaLine, type UserEntitlements } from '../entitlements.service';
type EntitlementPlan = UserEntitlements['plan'];

export class QuotaLineResponse implements QuotaLine {
  @ApiProperty({ type: Number }) used!: number;
  @ApiProperty({ type: Number, nullable: true }) limit!: number | null;
}

export class EntitlementPlanResponse implements EntitlementPlan {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) code!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String }) period!: string;
}

export class UserEntitlementsResponse implements UserEntitlements {
  @ApiProperty({ type: EntitlementPlanResponse }) plan!: EntitlementPlanResponse;
  @ApiProperty({ type: QuotaLineResponse }) rooms!: QuotaLineResponse;
  @ApiProperty({ type: QuotaLineResponse }) designs!: QuotaLineResponse;
  @ApiProperty({ type: QuotaLineResponse }) placementsPerDesign!: QuotaLineResponse;
  @ApiProperty({ type: Boolean }) captureEnabled!: boolean;
  @ApiProperty({ type: Boolean }) aiEnabled!: boolean;
  @ApiProperty({ type: Number }) aiAllowanceRemaining!: number;
  @ApiProperty({ type: Number, description: 'AI proposals the user may start per UTC day' }) aiDailyAttempts!: number;
  @ApiProperty({ type: Number, description: "Ceiling on the user's UTC-month AI spend, US cents" }) aiMonthlyCostCapCents!: number;
  @ApiProperty({ type: Boolean }) variantsEnabled!: boolean;
  @ApiProperty({ type: Number, description: 'S7-03: max baked lightmap atlas resolution (px)' }) bakeMaxResolution!: number;
  @ApiProperty({ type: Number, description: 'S7-03: max stored bakes per design' }) bakeMaxPerDesign!: number;
}
