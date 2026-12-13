import { ApiProperty } from '@nestjs/swagger';
import { Role, UserFeature } from '../../generated/prisma/client';
import { UserEntitlementsResponse } from '../../entitlements/dto/entitlements.response';
import { type MeResponse } from '../users.controller';
type MeVendor = NonNullable<MeResponse['vendor']>;
type Consent = MeResponse['consents'][number];
type ConsentRequirements = MeResponse['consentRequirements'];
type ObjectCaptureConsent = MeResponse['objectCaptureConsent'];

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
  @ApiProperty({ type: 'integer', nullable: true }) textVersion!: number | null;
}

export class ConsentRequirementsResponse implements ConsentRequirements {
  @ApiProperty({ type: 'integer' }) CAPTURE!: number;
  @ApiProperty({ type: 'integer' }) DETECTOR!: number;
  @ApiProperty({ type: 'integer' }) OBJECT_PHOTOS!: number;
  @ApiProperty({ type: 'integer' }) OBJECT_PHOTOS_GEN!: number;
  @ApiProperty({ type: 'integer' }) TRAINING!: number;
}

export class ObjectCaptureConsentResponse implements ObjectCaptureConsent {
  @ApiProperty({ type: 'integer', description: 'Oldest OBJECT_CAPTURE text version an upload may carry' }) required!: number;
  @ApiProperty({ type: 'integer', description: 'Current OBJECT_CAPTURE text version' }) latest!: number;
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
  @ApiProperty({ enum: UserFeature, enumName: 'UserFeature', isArray: true }) features!: UserFeature[];
  @ApiProperty({ type: Boolean, description: 'PRO-V1-1: an admin approved the professional profile (the badge). A Pro plan never sets it.' })
  verifiedProfessional!: boolean;
  @ApiProperty({ type: MeVendorResponse, nullable: true }) vendor!: MeVendorResponse | null;
  @ApiProperty({ type: UserEntitlementsResponse }) entitlements!: UserEntitlementsResponse;
  @ApiProperty({ type: ConsentResponse, isArray: true }) consents!: ConsentResponse[];
  @ApiProperty({ type: ConsentRequirementsResponse }) consentRequirements!: ConsentRequirementsResponse;
  @ApiProperty({ type: ObjectCaptureConsentResponse }) objectCaptureConsent!: ObjectCaptureConsentResponse;
}
