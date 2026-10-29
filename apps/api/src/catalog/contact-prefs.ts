import { CONTACT_KEYS, DEFAULT_CONTACT_PREFS, type ContactPrefs } from '../vendor/contact-prefs';

/**
 * CV2-05g / F15: the public view of a vendor's contact switches. Same keys and defaults as the vendor store profile
 * (`vendor/contact-prefs.ts`): a missing or non-boolean value means "on", so only an explicit `false` hides an option.
 * Imported vendors without a bound person are stored as `{ inquiry: false }`.
 */
export type PublicContactPrefs = ContactPrefs;

export function publicContactPrefs(raw: unknown): PublicContactPrefs {
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const result: ContactPrefs = { ...DEFAULT_CONTACT_PREFS };
  for (const key of CONTACT_KEYS) if (source[key] === false) result[key] = false;
  return result;
}
