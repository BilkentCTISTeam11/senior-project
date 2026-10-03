import { type TFunction } from 'i18next';
import { isApiError } from '../../api/client';

/**
 * A server refusal in words: a known error code has its own text (admin.errors.<CODE>), a 409 without one is the
 * generic "someone changed this first", anything else the generic failure.
 */
export function apiErrorMessage(t: TFunction, error: unknown): string | null {
  if (!error) return null;
  if (isApiError(error)) {
    const specific = t(`admin.errors.${error.code}`, { defaultValue: '' });
    if (specific) return specific;
    if (error.statusCode === 409) return t('admin.decision.conflict');
  }
  return t('admin.decision.failed');
}
