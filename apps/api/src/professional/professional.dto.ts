import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsDateString, IsEnum, IsIn, IsOptional, IsString, IsUrl, Length, MaxLength } from 'class-validator';
import { REASON_CODES, type ReasonCode } from '../audit/reason-codes';
import { ProfessionalStatus, ProfessionalTitle } from '../generated/prisma/client';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
/** An empty optional field is "not given", not a validation error. */
const blankToUndefined = ({ value }: { value: unknown }) => (typeof value === 'string' && value.trim() === '' ? undefined : trim({ value }));

/** KVKK minimum (docs/strategy/02 §3): no national ID, no address, no phone; short free text only. */
export class SubmitProfessionalDto {
  @ApiProperty({ enum: ProfessionalTitle })
  @IsEnum(ProfessionalTitle)
  title!: ProfessionalTitle;

  @ApiPropertyOptional({ maxLength: 120, description: 'Office or studio name' })
  @IsOptional()
  @Transform(blankToUndefined)
  @IsString()
  @Length(2, 120)
  officeName?: string;

  @ApiPropertyOptional({ maxLength: 80 })
  @IsOptional()
  @Transform(blankToUndefined)
  @IsString()
  @Length(2, 80)
  city?: string;

  @ApiPropertyOptional({ maxLength: 40, description: 'Chamber registration number (optional proof)' })
  @IsOptional()
  @Transform(blankToUndefined)
  @IsString()
  @Length(2, 40)
  registrationNo?: string;

  @ApiPropertyOptional({ maxLength: 300, description: 'Portfolio or office website (https)' })
  @IsOptional()
  @Transform(blankToUndefined)
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(300)
  websiteUrl?: string;
}

export class ProfessionalDocumentResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() size!: number;
  @ApiProperty() contentType!: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
}

export class ProfessionalDocumentLinkResponse {
  @ApiProperty() url!: string;
  @ApiProperty() name!: string;
}

export class OwnProfessionalProfileResponse {
  @ApiProperty({ enum: ProfessionalTitle }) title!: ProfessionalTitle;
  @ApiProperty({ type: String, nullable: true }) officeName!: string | null;
  @ApiProperty({ type: String, nullable: true }) city!: string | null;
  @ApiProperty({ type: String, nullable: true }) registrationNo!: string | null;
  @ApiProperty({ type: String, nullable: true }) websiteUrl!: string | null;
  @ApiProperty({ enum: ProfessionalStatus }) status!: ProfessionalStatus;
  @ApiProperty({ description: 'True only for APPROVED: the verified-professional badge' }) verified!: boolean;
  @ApiProperty({ type: String, format: 'date-time' }) submittedAt!: Date;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) decidedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true, description: 'Reason of a rejection or revocation' }) decisionReason!: string | null;
  @ApiProperty({ type: [ProfessionalDocumentResponse] }) documents!: ProfessionalDocumentResponse[];
  @ApiProperty() maxDocuments!: number;
  @ApiProperty({ description: 'The profile can be (re)submitted (not APPROVED)' }) editable!: boolean;
  @ApiProperty({ description: 'Documents can be added or removed (not APPROVED: pending, rejected or revoked)' }) documentsEditable!: boolean;
}

export class OwnProfessionalResponse {
  @ApiProperty({ type: OwnProfessionalProfileResponse, nullable: true }) profile!: OwnProfessionalProfileResponse | null;
}

// ── Admin ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export class ApproveProfessionalDto {
  @ApiProperty({ format: 'date-time', description: 'The `updatedAt` of the application the admin reviewed (409 PROFESSIONAL_CHANGED if edited since)' })
  @IsDateString()
  updatedAt!: string;

  @ApiPropertyOptional({ maxLength: 500, description: 'Admin note (audit log only)' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class DecideProfessionalDto {
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Shown to the applicant.' })
  @Transform(trim)
  @IsString()
  @Length(3, 500)
  reason!: string;

  @ApiPropertyOptional({ enum: REASON_CODES })
  @IsOptional()
  @IsIn(REASON_CODES)
  reasonCode?: ReasonCode;
}

/** Reject: like revoke, plus the reviewed `updatedAt` (a pending application can still change while the admin reads it). */
export class RejectProfessionalDto extends DecideProfessionalDto {
  @ApiProperty({ format: 'date-time', description: 'The `updatedAt` of the application the admin reviewed (409 PROFESSIONAL_CHANGED if edited since)' })
  @IsDateString()
  updatedAt!: string;
}
