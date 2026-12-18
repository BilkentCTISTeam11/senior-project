import { ApiProperty } from '@nestjs/swagger';
import { AI_MODES } from '../../billing/catalogue';
import { type RefundQuote } from '../../billing/credits.service';
import { type PublicUserEntitlements, type QuotaLine, type UserEntitlements } from '../entitlements.service';
type EntitlementPlan = UserEntitlements['plan'];

export class CreditPlanBucketResponse {
  @ApiProperty({ type: Number, description: "The plan's monthly credits" }) limit!: number;
  @ApiProperty({ type: Number, description: 'Plan credits spent this UTC month (refunds deducted)' }) used!: number;
  @ApiProperty({ type: Number }) remaining!: number;
  @ApiProperty({ type: Date, format: 'date-time', description: 'Start of the current UTC month' }) periodStart!: Date;
  @ApiProperty({ type: Date, format: 'date-time', description: 'Start of the next UTC month (exclusive end)' }) periodEnd!: Date;
}

/** S6 §4.3: the credit pool. Plan credits are spent first, then promo, then add-on credits. */
export class CreditBalanceResponse {
  @ApiProperty({ type: CreditPlanBucketResponse }) plan!: CreditPlanBucketResponse;
  @ApiProperty({ type: Number }) promo!: number;
  @ApiProperty({ type: Number }) addon!: number;
  @ApiProperty({ type: Number, description: 'Credits the user can spend now (plan remaining + promo + add-on)' }) total!: number;
}

/** S6 §4.6: display-only refund figure for leaving a paid plan; no money moves while payments are off. */
export class RefundQuoteResponse implements RefundQuote {
  @ApiProperty({ type: String, enum: ['USD'] }) currency!: 'USD';
  @ApiProperty({ type: Number, description: 'Price per credit in 1/10,000 USD' }) perCreditE4!: number;
  @ApiProperty({ type: Number }) unusedPlanCredits!: number;
  @ApiProperty({ type: Number, description: 'US cents' }) refundMinor!: number;
  @ApiProperty({ type: Boolean, enum: [false] }) moneyMoves!: false;
}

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

export class UserEntitlementsResponse implements PublicUserEntitlements {
  @ApiProperty({ type: EntitlementPlanResponse }) plan!: EntitlementPlanResponse;
  @ApiProperty({ type: QuotaLineResponse }) rooms!: QuotaLineResponse;
  @ApiProperty({ type: QuotaLineResponse }) designs!: QuotaLineResponse;
  @ApiProperty({ type: QuotaLineResponse }) placementsPerDesign!: QuotaLineResponse;
  @ApiProperty({ type: QuotaLineResponse, description: 'Placements across all designs (limit only for now; used is 0 until counted)' })
  placementsTotal!: QuotaLineResponse;
  @ApiProperty({ type: Boolean }) captureEnabled!: boolean;
  @ApiProperty({ type: Boolean }) aiEnabled!: boolean;
  @ApiProperty({ type: CreditBalanceResponse }) credits!: CreditBalanceResponse;
  @ApiProperty({ type: [String], enum: AI_MODES, isArray: true, description: 'AI modes the user may choose explicitly' }) modes!: string[];
  @ApiProperty({ type: Boolean }) variantsEnabled!: boolean;
  @ApiProperty({ type: Number, description: 'S7-03: max baked lightmap atlas resolution (px)' }) bakeMaxResolution!: number;
  @ApiProperty({ type: Number, description: 'S7-03: max stored bakes per design' }) bakeMaxPerDesign!: number;
  @ApiProperty({ type: Boolean, description: 'PRO-V1-1: Pro tools are on (Pro and Studio plans). Never a professional badge.' })
  proTools!: boolean;
}

export class SwitchPlanResponse extends UserEntitlementsResponse {
  @ApiProperty({ type: RefundQuoteResponse, nullable: true, description: 'Refund quote for the plan left (display only); null for a free plan' })
  refundQuote!: RefundQuoteResponse | null;
}
