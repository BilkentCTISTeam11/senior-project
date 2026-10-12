/**
 * Why a 3D version was turned down, in the interface language. The worker saves its checks as
 * `{"issues":[{code,params}],"text":"…"}` (one sentence per failed check); an admin's decision is plain text and is
 * shown as written. Older rows hold the worker's English text and are shown as they are.
 */
export function assetReasonText(t: (key: string, options?: Record<string, unknown>) => string, reason: string | null | undefined): string {
  if (!reason) return '';
  if (!reason.startsWith('{')) return reason;
  try {
    const parsed = JSON.parse(reason) as { issues?: { code: string; params?: Record<string, unknown> }[]; text?: string };
    if (!parsed.issues?.length) return parsed.text ?? reason;
    const number = new Intl.NumberFormat();
    return parsed.issues
      .map((issue) => {
        const params = Object.fromEntries(Object.entries(issue.params ?? {}).map(([k, v]) => [k, typeof v === 'number' ? number.format(v) : v]));
        const text = t(`assetIssues.${issue.code}`, { ...params, defaultValue: t('assetIssues.UNKNOWN') });
        // A size more than twice off is almost always a model exported in cm or mm instead of metres.
        return issue.code === 'SCALE_MISMATCH' && issue.params?.units === 1 ? `${text} ${t('assetIssues.SCALE_UNITS_HINT')}` : text;
      })
      .join(' ');
  } catch {
    return reason;
  }
}
