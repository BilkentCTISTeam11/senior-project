import i18n from '../i18n';

type Issue = { code: string; params?: Record<string, unknown> };
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Structured worker reasons are localized; plain admin/legacy text is shown as written. */
export function assetReasonText(reason: string | null | undefined): string {
  if (!reason) return '';
  if (!reason.trimStart().startsWith('{')) return reason;
  try {
    const parsed: unknown = JSON.parse(reason);
    if (!record(parsed)) return reason;
    const fallback = typeof parsed.text === 'string' ? parsed.text : reason;
    if (!Array.isArray(parsed.issues) || !parsed.issues.length) return fallback;
    const issues: Issue[] = [];
    for (const value of parsed.issues) {
      if (!record(value) || typeof value.code !== 'string' || !i18n.exists(`assetIssues.${value.code}`)) {
        issues.push({ code: 'UNKNOWN' });
        continue;
      }
      issues.push({ code: value.code, ...(record(value.params) ? { params: value.params } : {}) });
    }
    const number = new Intl.NumberFormat(i18n.language);
    return issues.map(({ code, params }) => {
      const formatted = Object.fromEntries(Object.entries(params ?? {}).map(([key, value]) => [key,
        typeof value === 'number' ? number.format(value) : value]));
      const message = i18n.t(`assetIssues.${code}`, formatted);
      return code === 'SCALE_MISMATCH' && params?.units === 1 ? `${message} ${i18n.t('assetIssues.SCALE_UNITS_HINT')}` : message;
    }).join(' ');
  } catch { return reason; }
}
