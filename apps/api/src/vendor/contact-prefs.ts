/** The vendor store's contact switches: the one source of the keys and the default-on rule (store profile and public catalogue). */
export const CONTACT_KEYS = ['inquiry', 'directions', 'website'] as const;
export type ContactPrefs = Record<(typeof CONTACT_KEYS)[number], boolean>;
export const DEFAULT_CONTACT_PREFS: ContactPrefs = {
  inquiry: true,
  directions: true,
  website: true,
};
