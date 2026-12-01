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
  /** M2: how this session was authenticated (`pwd`, `otp`), from the access token. Absent on tokens issued before M2. */
  amr?: readonly ('pwd' | 'otp')[];
  /** M1: sign-in time of this session (epoch seconds), from the access token; a password change keeps the session cap. */
  sat?: number;
  /** M3: the session this token belongs to (stable through rotation), from the access token. Absent on tokens issued before M3. */
  sid?: string;
}

export interface AccessTokenPayload {
  sub: string;
  email: string;
  role: Role;
  vendorId?: string;
  vendorStatus?: VendorStatus;
  vendorRole?: VendorMemberRole;
  /** M2: authentication methods (RFC 8176): `pwd`, plus `otp` once the sign-in code was given. */
  amr?: ('pwd' | 'otp')[];
  /** M1: sign-in time (epoch seconds), as in the refresh token. */
  sat?: number;
  /** M3: session id, as in the refresh token. */
  sid?: string;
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
  /** M2: copied forward on every rotation, like `sat`. */
  amr?: ('pwd' | 'otp')[];
  /** M3: one id per signed-in session, copied forward on every rotation (a token without it adopts a new one on refresh). */
  sid?: string;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  /** Seconds until the access token expires (clients schedule refresh from this). */
  expiresIn: number;
}
