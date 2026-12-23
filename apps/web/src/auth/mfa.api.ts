import { useMutation } from '@tanstack/react-query';
import { api, isApiError, type TokenPair } from '../api/client';

/**
 * M2 (docs/architecture/mobile-admin-vendor-access.md): the second sign-in step. The sign-in answers 401 with
 * `MFA_REQUIRED` (a code is set up: ask for it) or `MFA_ENROLL_REQUIRED` (admins on the console: set one up first), each with a
 * short-lived ticket in `details.ticket`. No tokens exist until the step is done.
 */
export type MfaChallenge = { kind: 'code'; ticket: string } | { kind: 'enroll'; ticket: string };

export function mfaChallengeOf(error: unknown): MfaChallenge | null {
  if (!isApiError(error)) return null;
  const ticket = (error.details as { ticket?: unknown } | undefined)?.ticket;
  if (typeof ticket !== 'string') return null;
  if (error.code === 'MFA_REQUIRED') return { kind: 'code', ticket };
  if (error.code === 'MFA_ENROLL_REQUIRED') return { kind: 'enroll', ticket };
  return null;
}

/**
 * How long a ticket lives, read from the ticket itself (`exp - iat`; the API sends no separate field). A duration, so a wrong
 * clock on this computer does not matter. Null when it cannot be read: then only the API's answer says that it expired.
 */
export function ticketLifetimeMs(ticket: string): number | null {
  try {
    const part = ticket.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
    const { iat, exp } = JSON.parse(atob(part)) as { iat?: unknown; exp?: unknown };
    return typeof iat === 'number' && typeof exp === 'number' && exp > iat ? (exp - iat) * 1000 : null;
  } catch {
    return null;
  }
}

export const useMfaVerify = () =>
  useMutation({
    mutationFn: ({ signal, ...body }: { ticket: string; code?: string; recoveryCode?: string; signal?: AbortSignal }) =>
      api<TokenPair>('/auth/mfa/verify', { method: 'POST', body, anonymous: true, signal }),
  });

export const useMfaEnrollStart = () =>
  useMutation({
    mutationFn: (vars: { ticket: string }) =>
      api<{ secret: string; otpauthUri: string }>('/auth/mfa/enroll/start', { method: 'POST', body: vars, anonymous: true }),
  });

export const useMfaEnrollConfirm = () =>
  useMutation({
    mutationFn: ({ signal, ...body }: { ticket: string; code: string; signal?: AbortSignal }) =>
      api<TokenPair & { recoveryCodes: string[] }>('/auth/mfa/enroll/confirm', { method: 'POST', body, anonymous: true, signal }),
  });

/** Six digits as typed: spaces dropped. */
export const cleanCode = (value: string) => value.replace(/\s+/g, '');
