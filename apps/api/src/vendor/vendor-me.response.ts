import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { VendorMemberRole, VendorStatus } from '../generated/prisma/client';
import type { VendorMeController } from './vendor-me.controller';

type VendorMe = Awaited<ReturnType<VendorMeController['me']>>;

export class VendorMeLocationResponse implements VendorMeLocationResponseShape {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() address!: string;
  @ApiProperty() city!: string;
  @ApiProperty({ type: String, nullable: true }) district!: string | null;
  @ApiProperty({ type: Number, nullable: true }) latitude!: number | null;
}

export class VendorMeCountsResponse implements VendorMeCountsResponseShape {
  @ApiProperty() products!: number;
  @ApiProperty() inquiries!: number;
}

export class VendorMePlanResponse implements VendorMePlanResponseShape {
  @ApiProperty() name!: string;
  @ApiProperty() code!: string;
}

export class VendorListingQuotaResponse implements VendorListingQuotaResponseShape {
  @ApiProperty() used!: number;
  @ApiProperty({ type: Number, nullable: true }) limit!: number | null;
}

/** S6-5: scan credits the vendor can spend now and the plan's monthly grant. */
export class VendorScanCreditsSummaryResponse {
  @ApiProperty() balance!: number;
  @ApiProperty() monthly!: number;
}

type OverviewEntitlements = {
  plan: Pick<VendorMe['entitlements']['plan'], 'name' | 'code'>;
  planHidden: VendorMe['entitlements']['planHidden'];
  activeListings: VendorMe['entitlements']['activeListings'];
  scanCredits: VendorMe['entitlements']['scanCredits'];
};

export class VendorMeEntitlementsResponse implements OverviewEntitlements {
  @ApiProperty({ type: VendorMePlanResponse }) plan!: VendorMePlanResponse;
  @ApiProperty({ description: 'S4-01: the panel shows no plan name or price (the panel demo store)' }) planHidden!: boolean;
  @ApiProperty({ type: VendorListingQuotaResponse }) activeListings!: VendorListingQuotaResponse;
  @ApiProperty({ type: VendorScanCreditsSummaryResponse, nullable: true }) scanCredits!: VendorScanCreditsSummaryResponse | null;
}

type VendorOverview = Pick<VendorMe, 'id' | 'companyName' | 'slug' | 'status' | 'decisionReason' | 'decidedAt' | 'memberRole' | '_count'> & { locations: VendorMeLocationResponse[]; entitlements: OverviewEntitlements };

export class VendorMeResponse implements VendorOverview {
  @ApiPropertyOptional({ type: Boolean }) commerceAvailable?: boolean;
  @ApiProperty() id!: string;
  @ApiProperty() companyName!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ enum: VendorStatus }) status!: VendorStatus;
  @ApiProperty({ type: String, nullable: true }) decisionReason!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) decidedAt!: string | null;
  @ApiProperty({ enum: VendorMemberRole }) memberRole!: VendorMemberRole;
  @ApiProperty({ type: [VendorMeLocationResponse] }) locations!: VendorMeLocationResponse[];
  @ApiProperty({ type: VendorMeCountsResponse }) _count!: VendorMeCountsResponse;
  @ApiProperty({ type: VendorMeEntitlementsResponse }) entitlements!: VendorMeEntitlementsResponse;
}


type VendorMeLocationResponseShape = Pick<VendorMe['locations'][number], 'id' | 'name' | 'address' | 'city' | 'district' | 'latitude'>;
type VendorMeCountsResponseShape = VendorMe['_count'];
type VendorMePlanResponseShape = Pick<VendorMe['entitlements']['plan'], 'name' | 'code'>;
type VendorListingQuotaResponseShape = VendorMe['entitlements']['activeListings'];
