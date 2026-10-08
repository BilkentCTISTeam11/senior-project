/**
 * The reason saved on the asset: `{"issues":[{code,params}],"text":"…"}`. The screens show each code in the
 * interface language (web: assetReasonText); `text` is the English summary for logs and older readers.
 *
 * Kept in its own module (no config or storage imports) so tests can use it without starting the worker.
 */
export function issueReason(issues: { code: string; message: string; params?: Record<string, number | string> }[]): string {
  return JSON.stringify({ issues: issues.map((i) => ({ code: i.code, params: i.params ?? {} })), text: issues.map((i) => i.message).join(' ') });
}
