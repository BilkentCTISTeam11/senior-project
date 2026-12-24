import { ApiError } from '@keyif/api-client';

/**
 * GENEL-18 (M2c): the second sign-in step. The sign-in answers `401 MFA_REQUIRED` with a short-lived ticket in `details.ticket`;
 * no tokens exist until the code is given. The ticket stays in the screen's memory: never store, log or route it.
 */
export function mfaTicketOf(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.code !== 'MFA_REQUIRED') return null;
  const ticket = (error.details as { ticket?: unknown } | null | undefined)?.ticket;
  return typeof ticket === 'string' && ticket ? ticket : null;
}

/** An admin must set the code up first. That happens in a browser: on the phone's host the API gives no ticket for it. */
export const isMfaSetUpNeeded = (error: unknown) =>
  error instanceof ApiError && (error.code === 'MFA_ENROLL_ON_CONSOLE' || error.code === 'MFA_ENROLL_REQUIRED');

/** How long a ticket lives (`exp - iat`, a duration: the phone's clock may be wrong). Null: only the API's answer tells. */
export function ticketLifetimeMs(ticket: string): number | null {
  try {
    const { iat, exp } = JSON.parse(atob(ticket.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { iat?: unknown; exp?: unknown };
    return typeof iat === 'number' && typeof exp === 'number' && exp > iat ? (exp - iat) * 1000 : null;
  } catch {
    return null;
  }
}

/** Six digits as typed: spaces dropped. */
export const cleanCode = (value: string) => value.replace(/\s+/g, '');
