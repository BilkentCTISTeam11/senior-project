/** DI token: tests may override the requirement without changing the shipped value. */
export const CAPTURE_CONSENT_REQUIRED_VERSION = Symbol('CAPTURE_CONSENT_REQUIRED_VERSION');
export const captureConsentVersionProvider = { provide: CAPTURE_CONSENT_REQUIRED_VERSION, useValue: 2 };

/** Pre-versioning rows and requests accepted the v2 consent text. */
export const LEGACY_CAPTURE_CONSENT_VERSION = 2;

export function isCurrentConsent(row: { textVersion: number | null; withdrawnAt: Date | null }, required: number): boolean {
  return row.withdrawnAt === null && (row.textVersion ?? LEGACY_CAPTURE_CONSENT_VERSION) >= required;
}

export const CAPTURE_COLOR_CONSENT_VERSION = 3;
/** v4 (P3-2): the consent text also covers home-scan geometry waiting on the phone for up to 14 days. */
export const CAPTURE_CONSENT_LATEST_VERSION = 4;

/**
 * OC-05: the vendor's consent to keep capture evidence (photos beside a scan). An upload carries the version of the text the
 * client showed; it must lie within required … latest (a build that shows an older but still accepted text keeps working).
 * The wording is the owner's to approve (OC-06); raise LATEST with a new text and REQUIRED when an older one stops sufficing.
 */
export const OBJECT_CAPTURE_CONSENT_REQUIRED_VERSION = 1;
export const OBJECT_CAPTURE_CONSENT_LATEST_VERSION = 1;

export function isAcceptedObjectCaptureVersion(version: number): boolean {
  return Number.isInteger(version) && version >= OBJECT_CAPTURE_CONSENT_REQUIRED_VERSION && version <= OBJECT_CAPTURE_CONSENT_LATEST_VERSION;
}
