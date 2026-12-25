import { api, isApiError } from '../api/client';
import { toErrorText } from '../lib/errorText';

type T = (key: string, options?: Record<string, unknown>) => string;
/** The buyer's pages say "sen", the vendor portal "siz": each has its own sentences. */
export type Voice = 'messages' | 'vendorInbox';

export const isNotFound = (error: unknown): boolean => isApiError(error) && error.statusCode === 404;

/** No answer, or one that says nothing about the message (5xx): the server may have stored it. */
export const isUnclear = (error: unknown): boolean => !isApiError(error) || error.statusCode >= 500;

/** Why something could not be read: the API's reason, else (no answer at all) the connection. */
export const reasonText = (t: T, error: unknown): string =>
  isApiError(error) ? toErrorText(t, error, 'messages') : t('messages.unreachable');

/** What to tell somebody whose message failed. Only a refusal is certain. */
export const sendErrorText = (t: T, error: unknown, voice: Voice = 'messages'): string =>
  isUnclear(error) ? t(`${voice}.unconfirmed`) : `${t(`${voice}.notSent`)} ${toErrorText(t, error, 'messages')}`;

/** A read outside React Query, which would wait for a lost connection to come back: this one fails, after ten seconds at most. */
export const readNow = <R>(path: string) => api<R>(path, { signal: AbortSignal.timeout(10_000) });

/** After a 404: is this thing itself gone? Null when it cannot be read now. */
export const isGone = (path: string): Promise<boolean | null> =>
  readNow(path).then(
    () => false,
    (error: unknown) => (isNotFound(error) ? true : null),
  );
