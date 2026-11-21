import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

/** M9-3D: re-authentication for account deletion. Social sign-in does not exist yet; a re-auth token joins here when it does. */
export class DeleteAccountDto {
  @ApiProperty({ maxLength: 128, description: 'The current password (re-authentication).' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;
}

export class DeleteAccountResponse {
  @ApiProperty({ type: String, enum: ['scheduled'] }) status!: 'scheduled';
  @ApiProperty({ type: String, format: 'date-time', description: 'When the account and everything tied to it is erased for good.' })
  hardDeleteAt!: string;
  @ApiProperty({ type: String, enum: ['done', 'pending'], description: '`pending`: some crop or model is not deleted yet; a daily job retries.' })
  purge!: 'done' | 'pending';
}
