import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, isApiError, type TokenPair } from '../api/client';
import { useAuthStore } from './auth.store';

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

// ───────────────────────── from a signed-in session (GENEL-12) ─────────────────────────

export interface MfaStatus {
  /** `off`: the server does not offer the code to this kind of account. */
  mode: 'off' | 'optional' | 'required';
  enabled: boolean;
  required: boolean;
  recoveryCodesLeft: number;
}

const mfaStatusKey = ['auth', 'mfa'] as const;

export const useMfaStatus = () => useQuery({ queryKey: mfaStatusKey, queryFn: () => api<MfaStatus>('/auth/mfa') });

/**
 * The two enroll endpoints for the signed-in account. A wrong code is answered with 401, and `api()` would take that for an ended
 * session, refresh and send the code again (attempts are limited), so the request carries the bearer itself. Without a valid token the
 * endpoint sees nobody (AUTH_REQUIRED): then an ordinary request renews the session and the step is asked once more.
 */
async function enrollAsMe<T>(step: 'start' | 'confirm', body: { password: string } | { code: string }): Promise<T> {
  const principal = useAuthStore.getState().principal;
  const post = () =>
    api<T>(`/auth/mfa/enroll/${step}`, {
      method: 'POST',
      body,
      anonymous: true,
      headers: { authorization: `Bearer ${useAuthStore.getState().accessToken ?? ''}` },
      // The answer may carry new tokens: not for whoever signed in meanwhile.
      principalScope: principal ?? undefined,
    });
  try {
    return await post();
  } catch (error) {
    if (!isApiError(error) || error.code !== 'AUTH_REQUIRED') throw error;
    await api('/auth/mfa');
    return post();
  }
}

export function useMyMfaEnrollStart() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { password: string }) => enrollAsMe<{ secret: string; otpauthUri: string }>('start', vars),
    onError: () => qc.invalidateQueries({ queryKey: mfaStatusKey }), // it may have been set up in another tab
  });
}

/** The server closes every session of the account and answers with a new one, which this browser goes on with. */
export function useMyMfaEnrollConfirm() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { code: string }) => enrollAsMe<TokenPair & { recoveryCodes: string[] }>('confirm', vars),
    onSuccess: (pair) => useAuthStore.getState().setTokens(pair),
    // Also after a failure: the set-up may have gone through and only its answer got lost.
    onSettled: () => qc.invalidateQueries({ queryKey: ['auth'] }), // the status and the signed-in devices
  });
}

/** Six digits as typed: spaces dropped. */
export const cleanCode = (value: string) => value.replace(/\s+/g, '');
