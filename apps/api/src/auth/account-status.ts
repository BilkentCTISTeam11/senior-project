import { ForbiddenException } from '@nestjs/common';
import { AdminMemberStatus, Role, UserStatus } from '../generated/prisma/client';

/**
 * A24 (?F): a suspension is in force while the status says so and its end (if any) is still ahead. There is no
 * job that lifts it: the date is compared on every check, so it ends on time by itself.
 */
export function suspendedUntil(user: { status: UserStatus; suspendedUntil: Date | null }, now = new Date()): Date | null | undefined {
  if (user.status !== UserStatus.SUSPENDED) return undefined;
  if (user.suspendedUntil && user.suspendedUntil <= now) return undefined;
  return user.suspendedUntil;
}

export const isSuspended = (user: { status: UserStatus; suspendedUntil: Date | null }, now = new Date()) => suspendedUntil(user, now) !== undefined;

export const suspendedError = (until: Date | null) =>
  new ForbiddenException({
    code: 'ACCOUNT_SUSPENDED',
    message: until ? 'This account is suspended for now.' : 'This account is suspended.',
    details: { until: until?.toISOString() ?? null },
  });

/** Sign-in and refresh refuse suspended accounts and disabled admins (A14) before any token is issued. */
export function assertMaySignIn(user: {
  role: Role;
  status: UserStatus;
  suspendedUntil: Date | null;
  adminMember: { status: AdminMemberStatus } | null;
}): void {
  const until = suspendedUntil(user);
  if (until !== undefined) throw suspendedError(until);
  if (user.role === Role.ADMIN && user.adminMember?.status !== AdminMemberStatus.ACTIVE) {
    throw new ForbiddenException({ code: 'ADMIN_DISABLED', message: 'This admin account is disabled.' });
  }
}
