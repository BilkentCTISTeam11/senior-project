import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDefined,
  Equals,
  IsBoolean,
  IsEmail,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class RegisterUserDto {
  @ApiProperty({ example: 'Ayşe Yılmaz' })
  @IsString()
  @Length(2, 80)
  name!: string;

  @ApiProperty({ example: 'ayse@example.com' })
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ minLength: 8, example: 'correct horse battery' })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;

  @ApiProperty({ description: 'KVKK privacy notice accepted (NFR-LEG-01). Must be true.' })
  @IsBoolean()
  @Equals(true, { message: 'Privacy notice must be accepted.' })
  privacyConsent!: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  marketingConsent?: boolean;
}

export class StoreLocationInputDto {
  @ApiProperty({ example: 'Kadıköy Mağaza' })
  @IsString()
  @Length(2, 80)
  name!: string;

  @ApiProperty({ example: 'Caferağa Mah. Moda Cad. No:12' })
  @IsString()
  @Length(5, 240)
  address!: string;

  @ApiProperty({ example: 'İstanbul' })
  @IsString()
  @Length(2, 60)
  city!: string;

  @ApiPropertyOptional({ example: 'Kadıköy' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  district?: string;

  @ApiPropertyOptional({ description: 'Optional; geocoded server-side when omitted.' })
  @IsOptional()
  @IsLatitude()
  latitude?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsLongitude()
  longitude?: number;
}

export class RegisterVendorDto {
  @ApiProperty({ description: 'Contact person', example: 'Mehmet Kaya' })
  @IsString()
  @Length(2, 80)
  name!: string;

  @ApiProperty({ example: 'info@ornekmobilya.com' })
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;

  @ApiProperty({ example: 'Örnek Mobilya A.Ş.' })
  @IsString()
  @Length(2, 120)
  companyName!: string;

  @ApiProperty({ description: 'Vergi / ticaret sicil numarası', example: '1234567890' })
  @IsString()
  @Matches(/^\d{10,11}$/, { message: 'Tax id must be 10 or 11 digits.' })
  taxId!: string;

  @ApiPropertyOptional({ example: '+90 216 000 00 00' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  contactPhone?: string;

  @ApiPropertyOptional({ example: 'https://www.ornekmobilya.com' })
  @IsOptional()
  @IsUrl({ require_tld: false })
  @MaxLength(254)
  websiteUrl?: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty({ type: StoreLocationInputDto, description: 'At least one store location (FR-ACC-02).' })
  @IsDefined()
  @ValidateNested()
  @Type(() => StoreLocationInputDto)
  location!: StoreLocationInputDto;

  @ApiProperty({ description: 'KVKK privacy notice accepted. Must be true.' })
  @IsBoolean()
  @Equals(true, { message: 'Privacy notice must be accepted.' })
  privacyConsent!: boolean;
}

export class LoginDto {
  @ApiProperty()
  @IsEmail()
  email!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;
}

export class RefreshDto {
  @ApiPropertyOptional({ description: 'Refresh token; may also be sent as the httpOnly cookie.' })
  @IsOptional()
  @IsString()
  refreshToken?: string;

  @ApiPropertyOptional({
    description: 'M5: ECDSA-SHA256 signature (DER, base64) of "renoda-device-refresh-v1\\n<refreshToken>" by the key this session is bound to (phone only).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  deviceSignature?: string;
}

export class VerifyEmailDto {
  @ApiProperty()
  @IsString()
  @Length(20, 200)
  token!: string;
}

export class ForgotPasswordDto {
  @ApiProperty({ example: 'ayse@example.com' })
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

export class ResetPasswordDto {
  @ApiProperty()
  @IsString()
  token!: string;

  @ApiProperty({ minLength: 8, maxLength: 128 })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}

export class AcceptVendorInviteDto {
  @ApiProperty()
  @IsString()
  token!: string;

  @ApiProperty({ minLength: 8, maxLength: 128 })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}

export class ChangePasswordDto {
  @ApiProperty({ maxLength: 128 })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  currentPassword!: string;

  @ApiProperty({ minLength: 8, maxLength: 128 })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  newPassword!: string;
}
