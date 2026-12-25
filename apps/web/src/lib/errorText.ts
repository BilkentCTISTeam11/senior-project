import { isApiError } from '../api/client';

/**
 * A failed request in the interface language. The screen's own text for the code (`<scope>.errors.<CODE>`) wins,
 * then the first detail's rule (`apiErrors.<details[0].code>`), then the shared one (`apiErrors.<CODE>`), then a text for
 * the status (not found, not allowed, changed meanwhile).
 * The server's message is English and meant for developers, so it is never shown.
 */
export function toErrorText(t: (key: string, options?: Record<string, unknown>) => string, error: unknown, scope?: string): string {
  if (!isApiError(error)) return t('common.error');
  if (scope) {
    const own = t(`${scope}.errors.${error.code}`, { defaultValue: '' });
    if (own) return own;
  }
  // B8: VALIDATION_FAILED details are strings like "field: message" or "field must be..."; extract field-specific errors.
  if (error.code === 'VALIDATION_FAILED' && Array.isArray(error.details) && error.details.length > 0) {
    const msgs = (error.details as string[]).map((d) => {
      // e.g. "email: not a valid address" or "phone: digits, spaces..."
      const colonMatch = /^(\w+):\s*(.+)$/i.exec(d);
      if (colonMatch) {
        const [, field, msg] = colonMatch;
        const fieldLabel = scope ? t(`${scope}.fields.${field}`, { defaultValue: field }) : field;
        return `${fieldLabel}: ${msg}`;
      }
      // e.g. "email must be an email"
      const wordMatch = /^(\w+)\s+(.+)$/i.exec(d);
      if (wordMatch) {
        const [, field, rest] = wordMatch;
        const fieldLabel = scope ? t(`${scope}.fields.${field}`, { defaultValue: field }) : field;
        return `${fieldLabel} ${rest}`;
      }
      return d;
    });
    return msgs.join('; ');
  }
  // A code whose first detail names the exact rule (e.g. POLYGON_INVALID / POLYGON_TOO_LARGE) reads that rule's text.
  const detail = Array.isArray(error.details) ? (error.details[0] as { code?: unknown } | undefined)?.code : undefined;
  if (typeof detail === 'string') {
    const specific = t(`apiErrors.${detail}`, { defaultValue: '' });
    if (specific) return specific;
  }
  const shared = t(`apiErrors.${error.code}`, { defaultValue: '' });
  if (shared) return shared;
  // GENEL-22 (client.ts): the session could not be renewed right now.
  if (error.code === 'SERVER_UNREACHABLE') return t('editor.alternatives.errors.NETWORK');
  if (error.statusCode === 404) return t('apiErrors.NOT_FOUND');
  if (error.statusCode === 403) return t('apiErrors.FORBIDDEN');
  if (error.statusCode === 409) return t('apiErrors.CONFLICT');
  return t('common.error');
}
