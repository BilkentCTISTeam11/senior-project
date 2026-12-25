import { isApiError } from '../api/client';
import { toErrorText } from '../lib/errorText';

type T = (key: string, options?: Record<string, unknown>) => string;

/** Why a message, or the page around it, could not be sent or read: the API's reason, else (no answer at all) the connection. */
export const reasonText = (t: T, error: unknown): string =>
  isApiError(error) ? toErrorText(t, error, 'messages') : t('messages.unreachable');

/** The whole sentence for a message that was not sent. */
export const notSentText = (t: T, error: unknown): string => `${t('messages.notSent')} ${reasonText(t, error)}`;

export const isNotFound = (error: unknown): boolean => isApiError(error) && error.statusCode === 404;
