import type { i18n as I18n, TOptions } from 'i18next';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

/** The namespaces whose keys must never reach the screen: the shared advice texts and this folder's own labels. */
const CAPTURE_NAMESPACES = ['captureAdvice.', 'captureReview.'];

/**
 * OC-09 D7: a capture text, or null when there is none. i18next prints the key for a missing text (the web has no
 * missing-key handler), and a key on a vendor's screen is worse than nothing; so every band, route, blocker, slot and
 * part label, and every label of this folder, is read through here and a null drops that element. Advice sentences
 * go through `captureAdviceParts` with the same `exists`.
 *
 * `exists` follows the instance's fallback language, as `t` does: a text the current language lacks is shown in the
 * fallback language (production: Turkish), and only a text no language holds is missing.
 */
export function captureText(i18n: Pick<I18n, 'exists' | 't'>, key: string, options?: TOptions): string | null {
  // With the options, so a plural text (`key_one`, `key_other`) is found for its `count`.
  if (!(options ? i18n.exists(key, options) : i18n.exists(key))) return null;
  const found: unknown = options ? i18n.t(key, options) : i18n.t(key);
  if (typeof found !== 'string' || found.trim() === '') return null;
  return found === key || CAPTURE_NAMESPACES.some((namespace) => found.includes(namespace)) ? null : found;
}

/** `captureText` bound to the page's i18n instance; it changes when the language does. */
export function useCaptureText(): (key: string, options?: TOptions) => string | null {
  const { i18n } = useTranslation();
  const language = i18n.language;
  // `language` is a dependency on purpose: the instance is the same object in every language.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useCallback((key: string, options?: TOptions) => captureText(i18n, key, options), [i18n, language]);
}
