/**
 * Global i18next missing-key behaviour: a missing translation must never show its raw key (for example
 * `assistant.tools.propose_rearrange`) to a user. An explicit default value (even an empty probe) wins; otherwise the last key segment
 * is turned into plain words ("propose_rearrange" -> "Propose rearrange"). Wired in i18n/index.ts and test-i18n.ts.
 */
export function humanizeMissingKey(key: string | readonly string[], defaultValue?: string): string {
  if (typeof defaultValue === 'string') return defaultValue; // even '' (callers use it to probe for a key)
  const raw = Array.isArray(key) ? (key[0] ?? '') : String(key);
  const segment = raw.split(':').pop()?.split('.').pop() ?? '';
  const words = segment
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-\s]+/g, ' ')
    .trim()
    .toLowerCase();
  return words === '' ? '' : words.charAt(0).toUpperCase() + words.slice(1);
}
