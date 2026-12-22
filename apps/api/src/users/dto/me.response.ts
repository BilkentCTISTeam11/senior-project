import { ApiProperty } from '@nestjs/swagger';
import { Role, UserFeature } from '../../generated/prisma/client';
import { UserEntitlementsResponse } from '../../entitlements/dto/entitlements.response';
import { type MeResponse } from '../users.controller';
import { type ObjectCaptureConsentStanding } from '../consent';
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
  @ApiProperty({ type: 'integer', description: 'Oldest OBJECT_CAPTURE text version an active grant needs for an evidence upload' }) required!: number;
  @ApiProperty({ type: 'integer', description: 'Current OBJECT_CAPTURE text version (the only one that can be granted)' }) latest!: number;
  @ApiProperty({ type: Boolean, description: 'False while evidence storage is off; the client then hides the consent step and sends no frames' }) enabled!: boolean;
  @ApiProperty({ type: Boolean, description: 'False while this person\'s grant of the latest text would be refused: no text; in production a draft or a text not yet in effect; or the person is not a member of an approved vendor' }) grantable!: boolean;
  // Declared optional (additive): a client must read a response of an older server, which does not send them, as unknown.
  @ApiProperty({ enum: ['CURRENT', 'OUTDATED', 'NONE'], required: false, description: 'This person\'s grant for scan frames, decided as every upload decides it: CURRENT, OUTDATED (granted, but not to a text that counts now: ask again) or NONE. Absent from an older server.' }) scanFrames!: ObjectCaptureConsentStanding;
  @ApiProperty({ enum: ['CURRENT', 'OUTDATED', 'NONE'], required: false, description: 'This person\'s grant for product photos (version 2 or later), decided as every upload decides it: CURRENT, OUTDATED or NONE. Absent from an older server.' }) productPhotos!: ObjectCaptureConsentStanding;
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
