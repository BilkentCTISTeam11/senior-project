import { type AdminArea } from '../admin/admin-areas';
import { type AdminRole, type Role, type VendorMemberRole, type VendorStatus } from '../generated/prisma/client';

/** Principal attached to `req.user` after bearer verification. Kept small; hydrate on demand. */
export interface AuthUser {
  id: string;
  email: string;
  role: Role;
  /** Present only for VENDOR_USER. */
  vendorId?: string;
  vendorStatus?: VendorStatus;
  /** OWNER (applicant) or MEMBER (invited staff); present with `vendorId`. */
  vendorRole?: VendorMemberRole;
  /** A14: set by RolesGuard on admin routes from the live membership (never from the token). */
  adminRole?: AdminRole;
  /** M1: the areas that role covers on this request's surface (reduced on the phone); set with `adminRole`. */
  adminAreas?: readonly AdminArea[];
}

export interface AccessTokenPayload {
  sub: string;
  email: string;
  role: Role;
  vendorId?: string;
  vendorStatus?: VendorStatus;
  vendorRole?: VendorMemberRole;
  /** Token type discriminator so a refresh token can never be used as an access token. */
  typ: 'access';
}

export interface RefreshTokenPayload {
  sub: string;
  /** Row id in refresh_tokens; lets us revoke a single session. */
  jti: string;
  typ: 'refresh';
  /** M1: when the session was signed in (epoch seconds), copied forward on every rotation. Absent on tokens issued before. */
  sat?: number;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  /** Seconds until the access token expires (clients schedule refresh from this). */
  expiresIn: number;
}
