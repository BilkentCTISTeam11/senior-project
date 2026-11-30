import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { TokenPairResponse } from '../dto/auth.response';

export class MfaVerifyDto {
  @ApiProperty({ description: 'The ticket from the 401 MFA_REQUIRED answer of the sign-in.' })
  @IsString()
  @MaxLength(2048)
  ticket!: string;

  @ApiPropertyOptional({ example: '123456', description: 'Six digits from the authenticator app.' })
  @IsOptional()
  @Matches(/^\s*\d{6}\s*$/)
  code?: string;

  @ApiPropertyOptional({ example: 'ABCDE-FGHIJ', description: 'One of the recovery codes shown at set-up (each works once).' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  recoveryCode?: string;
}

export class MfaEnrollStartDto {
  @ApiPropertyOptional({ description: 'The ticket from the 401 MFA_ENROLL_REQUIRED answer; without it the signed-in session is used.' })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  ticket?: string;

  @ApiPropertyOptional({ description: 'The current password; required when a signed-in session (no ticket) sets the code up.' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  password?: string;
}

export class MfaEnrollConfirmDto {
  @ApiPropertyOptional({ description: 'The same ticket as for the start, if the set-up began from a sign-in.' })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  ticket?: string;

  @ApiProperty({ example: '123456' })
  @Matches(/^\s*\d{6}\s*$/)
  code!: string;
}

export class MfaEnrollStartResponse {
  @ApiProperty({ type: String, description: 'Base32 secret for manual entry; shown once, never again.' }) secret!: string;
  @ApiProperty({ type: String, description: 'otpauth:// link (also shown as a QR code).' }) otpauthUri!: string;
}

export class MfaEnrollConfirmResponse extends TokenPairResponse {
  @ApiProperty({ type: [String], description: 'Ten single-use recovery codes; shown once, never again.' }) recoveryCodes!: string[];
}

export class MfaStatusResponse {
  @ApiProperty({ enum: ['off', 'optional', 'required'] }) mode!: 'off' | 'optional' | 'required';
  @ApiProperty({ type: Boolean }) enabled!: boolean;
  @ApiProperty({ type: Boolean }) required!: boolean;
  @ApiProperty({ type: Number }) recoveryCodesLeft!: number;
}
