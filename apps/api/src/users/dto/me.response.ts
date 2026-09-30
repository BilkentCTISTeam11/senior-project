import { ApiProperty } from '@nestjs/swagger';
import { Role } from '../../generated/prisma/client';
import { UserEntitlementsResponse } from '../../entitlements/dto/entitlements.response';
import { type MeResponse } from '../users.controller';
type MeVendor = NonNullable<MeResponse['vendor']>;
type Consent = MeResponse['consents'][number];

export class MeVendorResponse implements MeVendor {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) status!: string;
  @ApiProperty({ type: String }) companyName!: string;
  @ApiProperty({ type: String }) slug!: string;
}

export class ConsentResponse implements Consent {
  @ApiProperty({ type: String }) type!: string;
  @ApiProperty({ type: String, format: 'date-time' }) grantedAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) withdrawnAt!: string | null;
}

export class MeResponseDto implements MeResponse {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) email!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ enum: Role }) role!: Role;
  @ApiProperty({ type: Boolean }) emailVerified!: boolean;
  @ApiProperty({ type: Boolean }) onboardingSeen!: boolean;
  @ApiProperty({ type: Boolean }) onboardingSeenMobile!: boolean;
  @ApiProperty({ type: String }) locale!: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: MeVendorResponse, nullable: true }) vendor!: MeVendorResponse | null;
  @ApiProperty({ type: UserEntitlementsResponse }) entitlements!: UserEntitlementsResponse;
  @ApiProperty({ type: ConsentResponse, isArray: true }) consents!: ConsentResponse[];
}
