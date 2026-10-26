import { isApiError } from '../api/client';

/**
 * A failed request in the interface language. The screen's own text for the code (`<scope>.errors.<CODE>`) wins,
 * then the shared one (`apiErrors.<CODE>`), then a text for the status (not found, not allowed, changed meanwhile).
 * The server's message is English and meant for developers, so it is never shown.
 */
export function toErrorText(t: (key: string, options?: Record<string, unknown>) => string, error: unknown, scope?: string): string {
  if (!isApiError(error)) return t('common.error');
  if (scope) {
    const own = t(`${scope}.errors.${error.code}`, { defaultValue: '' });
    if (own) return own;
  }
  const shared = t(`apiErrors.${error.code}`, { defaultValue: '' });
  if (shared) return shared;
  if (error.statusCode === 404) return t('apiErrors.NOT_FOUND');
  if (error.statusCode === 403) return t('apiErrors.FORBIDDEN');
  if (error.statusCode === 409) return t('apiErrors.CONFLICT');
  return t('common.error');
}
