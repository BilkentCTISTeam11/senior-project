/** DI token: tests may override the requirement without changing the shipped value. */
export const CAPTURE_CONSENT_REQUIRED_VERSION = Symbol('CAPTURE_CONSENT_REQUIRED_VERSION');
export const captureConsentVersionProvider = { provide: CAPTURE_CONSENT_REQUIRED_VERSION, useValue: 2 };

/** Pre-versioning rows and requests accepted the v2 consent text. */
export const LEGACY_CAPTURE_CONSENT_VERSION = 2;

export function isCurrentConsent(row: { textVersion: number | null; withdrawnAt: Date | null }, required: number): boolean {
  return row.withdrawnAt === null && (row.textVersion ?? LEGACY_CAPTURE_CONSENT_VERSION) >= required;
}

export const CAPTURE_COLOR_CONSENT_VERSION = 3;
export const CAPTURE_CONSENT_LATEST_VERSION = 3;
