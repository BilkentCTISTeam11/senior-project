import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';

/** M9-3b (§3.2): what the client says it showed. The server compares the version and sha256 with its own table (packages/legal). */
export class GrantConsentDto {
  @ApiProperty({ type: 'integer', minimum: 1, maximum: 1000, description: 'The text version the person saw.' })
  @IsInt()
  @Min(1)
  @Max(1000)
  textVersion!: number;

  @ApiProperty({ pattern: '^[0-9a-f]{64}$', description: 'Lower-case hex sha256 of the exact text shown (UTF-8).' })
  @IsString()
  @Matches(/^[0-9a-f]{64}$/)
  textSha256!: string;

  @ApiProperty({ enum: ['tr', 'en'], description: 'Locale of the text shown.' })
  @IsIn(['tr', 'en'])
  locale!: 'tr' | 'en';

  @ApiPropertyOptional({ enum: ['mobile', 'web'], description: 'The client that sent the grant (evidence).' })
  @IsOptional()
  @IsIn(['mobile', 'web'])
  client?: 'mobile' | 'web';
}

export class GrantedConsentResponse {
  @ApiProperty({ enum: ['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN', 'TRAINING', 'OBJECT_CAPTURE'] }) type!: string;
  @ApiProperty({ type: 'integer' }) textVersion!: number;
  @ApiProperty({ type: String, format: 'date-time' }) grantedAt!: string;
  @ApiProperty({ type: Boolean, description: 'False when an active grant of this version (or a newer one) already existed; nothing was written.' }) created!: boolean;
}

export class WithdrawConsentResponse {
  @ApiProperty({ type: String, enum: ['done', 'pending'], description: '`pending`: something could not be deleted yet; the retention sweep retries and a repeat of this call is safe.' })
  purge!: 'done' | 'pending';
}

/** OC-08 part 4: the OBJECT_CAPTURE withdrawal. Nothing is pending: the evidence sweep deletes every expired set's photos. */
export class ObjectCaptureWithdrawResponse {
  @ApiProperty({ type: Boolean, description: 'False when there was no active consent (a repeat); nothing was recorded.' }) withdrawn!: boolean;
  @ApiProperty({ type: 'integer', description: 'Live photo sets of the caller that this call expired.' }) expiredSets!: number;
}
