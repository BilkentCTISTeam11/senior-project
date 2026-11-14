import { ApiError, unwrap, type Me } from '@keyif/api-client';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { CONSENT_CASCADE, consentText, type DetectorConsentType } from './detectorConsent';

/** The shipped text is missing or has no hash: nothing can be granted from this build. */
export class ConsentTextUnavailableError extends Error {
  constructor(type: DetectorConsentType) {
    super(`No consent text for ${type}`);
    this.name = 'ConsentTextUnavailableError';
  }
}

/**
 * M9-3c: grants one detector consent with the exact text the person saw (`@keyif/legal`: version and sha256 of the Turkish Markdown;
 * the package has no English text, so the locale is always `tr`). Idempotent on the server, so a retry after a lost answer is safe.
 * The grant only refreshes `/me`: the callers decide what follows (the model sync for DETECTOR).
 */
export async function grantDetectorConsent(type: DetectorConsentType): Promise<void> {
  const text = consentText(type);
  if (!text) throw new ConsentTextUnavailableError(type);
  const owner = useSession.getState().principal?.id;
  const granted = await unwrap<{ textVersion: number; grantedAt: string }>(client.POST('/api/v1/users/me/consents/{type}', {
    params: { path: { type } },
    body: { textVersion: text.version, textSha256: text.sha256, locale: 'tr', client: 'mobile' },
  }));
  // The new row goes into the cache first, so what follows (the model sync, the next card) never reads a stale `/me`, even when the
  // refetch below fails.
  // (Not after an account switch: the answer belongs to the old account.)
  if (useSession.getState().principal?.id === owner) queryClient.setQueryData<Me>(['me'], (me) => me && {
    ...me,
    consents: [{ type, grantedAt: granted.grantedAt, withdrawnAt: null, textVersion: granted.textVersion }, ...me.consents.filter((c) => !(c.type === type && !c.withdrawnAt))],
  });
  await queryClient.invalidateQueries({ queryKey: ['me'] });
}

/**
 * Marks `type` and what depends on it as withdrawn in the `/me` cache at once, so an upload that is running stops before the local
 * purge and the API call finish. There is no undo: if the call fails the mark stays (fail closed) until the caller refetches `/me`,
 * which is the truth (the server may have applied a withdrawal whose answer was lost).
 */
export async function markWithdrawnInCache(type: DetectorConsentType): Promise<void> {
  // A refetch already running would overwrite the mark with the old rows when it lands.
  await queryClient.cancelQueries({ queryKey: ['me'] });
  const at = new Date().toISOString();
  queryClient.setQueryData<Me>(['me'], (me) => me && {
    ...me,
    consents: me.consents.map((c) => (CONSENT_CASCADE[type] as readonly string[]).includes(c.type) && !c.withdrawnAt ? { ...c, withdrawnAt: at } : c),
  });
}

/** Withdraws the consent (callers mark the cache first, see `markWithdrawnInCache`) and, on the server, the ones that depend on it; `pending` means some deletes will be retried there. */
export async function withdrawDetectorConsent(type: DetectorConsentType): Promise<'done' | 'pending'> {
  const answer = await unwrap<{ purge: 'done' | 'pending' }>(client.POST('/api/v1/users/me/consents/{type}/withdraw', { params: { path: { type } } }));
  await queryClient.invalidateQueries({ queryKey: ['me'] });
  return answer.purge === 'pending' ? 'pending' : 'done';
}

/** The translation key (under `consent.errors`) for a failed grant or withdrawal. */
export function consentErrorKey(error: unknown): 'network' | 'disabled' | 'outdated' | 'notApproved' | 'purgePending' | 'prerequisite' | 'generic' {
  if (!(error instanceof ApiError)) return error instanceof ConsentTextUnavailableError ? 'outdated' : 'generic';
  if (error.code === 'NETWORK_ERROR' || error.statusCode === 0) return 'network';
  if (error.code === 'DETECTOR_DISABLED') return 'disabled';
  if (error.code === 'CONSENT_OUTDATED' || error.code === 'VALIDATION_FAILED') return 'outdated';
  if (error.code === 'CONSENT_TEXT_NOT_APPROVED') return 'notApproved';
  if (error.code === 'PURGE_PENDING') return 'purgePending';
  if (error.code === 'CONSENT_PREREQUISITE') return 'prerequisite';
  return 'generic';
}
