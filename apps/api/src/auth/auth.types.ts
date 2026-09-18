import { type Role, type VendorStatus } from '../generated/prisma/client';

/** Principal attached to `req.user` after bearer verification. Kept small; hydrate on demand. */
export interface AuthUser {
  id: string;
  email: string;
  role: Role;
  /** Present only for VENDOR_USER. */
  vendorId?: string;
  vendorStatus?: VendorStatus;
}

export interface AccessTokenPayload {
  sub: string;
  email: string;
  role: Role;
  vendorId?: string;
  vendorStatus?: VendorStatus;
  /** Token type discriminator so a refresh token can never be used as an access token. */
  typ: 'access';
}

export interface RefreshTokenPayload {
  sub: string;
  /** Row id in refresh_tokens; lets us revoke a single session. */
  jti: string;
  typ: 'refresh';
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  /** Seconds until the access token expires (clients schedule refresh from this). */
  expiresIn: number;
}
