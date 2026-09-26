import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Role, VendorStatus } from '../../generated/prisma/client';
import { type AuthUser, type TokenPair } from '../auth.types';

export class TokenPairResponse implements TokenPair {
  @ApiProperty({ type: String }) accessToken!: string;
  @ApiProperty({ type: String }) refreshToken!: string;
  @ApiProperty({ type: Number }) expiresIn!: number;
}

export class SessionResponse implements AuthUser {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) email!: string;
  @ApiProperty({ enum: Role }) role!: Role;
  @ApiPropertyOptional({ type: String }) vendorId?: string;
  @ApiPropertyOptional({ enum: VendorStatus }) vendorStatus?: VendorStatus;
}
