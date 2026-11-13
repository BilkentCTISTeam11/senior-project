import { getLegalDocument, type LegalDocumentType } from '@keyif/legal';

/** DI token: tests may override the requirement without changing the shipped value. Provided from `CONSENT_POLICY` (below). */
export const CAPTURE_CONSENT_REQUIRED_VERSION = Symbol('CAPTURE_CONSENT_REQUIRED_VERSION');

/** Pre-versioning rows and requests accepted the v2 consent text. Applies to CAPTURE only. */
export const LEGACY_CAPTURE_CONSENT_VERSION = 2;

export function isCurrentConsent(row: { textVersion: number | null; withdrawnAt: Date | null }, required: number): boolean {
  return row.withdrawnAt === null && (row.textVersion ?? LEGACY_CAPTURE_CONSENT_VERSION) >= required;
}

export const CAPTURE_COLOR_CONSENT_VERSION = 3;
/** v4 (P3-2): the consent text also covers home-scan geometry waiting on the phone for up to 14 days. */
export const CAPTURE_CONSENT_LATEST_VERSION = 4;

/** M9-3b (§3.1): the four optional detector consents. Each is a separate row and separately withdrawable. */
export const DETECTOR_CONSENT_TYPES = ['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN', 'TRAINING'] as const;
export type DetectorConsentType = (typeof DETECTOR_CONSENT_TYPES)[number];
export const isDetectorConsentType = (value: string): value is DetectorConsentType => (DETECTOR_CONSENT_TYPES as readonly string[]).includes(value);

/**
 * OC-08 part 4: a vendor's consent to keep the photos of a product scan (capture evidence) and to send them to the AI check. It is
 * granted and withdrawn on its own vendor routes (`vendor/consents/object-capture`), never on the customer `:type` route, so it is
 * not one of the detector types: it has no prerequisite, no cascade and no ROOM_DETECTOR gate.
 */
export const OBJECT_CAPTURE_CONSENT = 'OBJECT_CAPTURE' as const;
export type ObjectCaptureConsentType = typeof OBJECT_CAPTURE_CONSENT;

/** Every type that is granted through `ConsentsService.grant` against a text in `packages/legal`. */
export type GrantableConsentType = DetectorConsentType | ObjectCaptureConsentType;

/** Every type with a version table. */
export type ConsentKey = 'CAPTURE' | GrantableConsentType;

/** The locales a grant may name (`GrantConsentDto.locale`). */
export const CONSENT_LOCALES = ['tr', 'en'] as const;

/** The advisory lock every consent change of one person takes (grant, withdrawal, and the evidence upload that relies on it). */
export const consentLockKey = (userId: string) => `consent:${userId}`;

/** The consent a type needs before it can be granted (TRAINING has none: it is independent). */
export const CONSENT_PREREQUISITE: Readonly<Partial<Record<DetectorConsentType, DetectorConsentType>>> = {
  OBJECT_PHOTOS: 'DETECTOR',
  OBJECT_PHOTOS_GEN: 'OBJECT_PHOTOS',
};

/** Withdrawing a type withdraws these too (the dependency order DETECTOR -> OBJECT_PHOTOS -> OBJECT_PHOTOS_GEN). TRAINING stands alone. */
export const CONSENT_CASCADE: Readonly<Record<DetectorConsentType, readonly DetectorConsentType[]>> = {
  DETECTOR: ['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN'],
  OBJECT_PHOTOS: ['OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN'],
  OBJECT_PHOTOS_GEN: ['OBJECT_PHOTOS_GEN'],
  TRAINING: ['TRAINING'],
};

/**
 * `required` is the version an active row needs to count (re-consent rule, §3.1: a MATERIAL text change raises it, and every
 * user with an older active row is asked again); `latest` is the newest text a client may send (a non-material edit raises only
 * this). Tests inject `required`, never `latest`.
 */
export interface ConsentPolicy {
  required: Readonly<Record<ConsentKey, number>>;
  latest: Readonly<Record<ConsentKey, number>>;
}
export const CONSENT_POLICY = Symbol('CONSENT_POLICY');
export const DEFAULT_CONSENT_POLICY: ConsentPolicy = {
  required: { CAPTURE: 2, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1, OBJECT_CAPTURE: 1 },
  // CAPTURE latest is v4 (P3-2 home-scan text); required stays 2 (the legacy rule).
  latest: { CAPTURE: CAPTURE_CONSENT_LATEST_VERSION, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1, OBJECT_CAPTURE: 1 },
};

/**
 * The server's table `(type, version, locale) -> sha256` of the consent texts, generated from `packages/legal`. Undefined = no such
 * text. Injectable so tests can add a version without editing the package.
 */
export interface ConsentTexts {
  sha256(type: GrantableConsentType, version: number, locale: string): string | undefined;
  /** False for a draft text or one without an effective date: production refuses grants of such texts. Absent = approved (tests). */
  approved?(type: GrantableConsentType, version: number, locale: string): boolean;
}
export const CONSENT_TEXTS = Symbol('CONSENT_TEXTS');
export const legalConsentTexts: ConsentTexts = {
  sha256: (type, version, locale) => getLegalDocument(type satisfies LegalDocumentType, version, locale)?.sha256,
  approved: (type, version, locale) => {
    const doc = getLegalDocument(type satisfies LegalDocumentType, version, locale);
    return !!doc && !doc.draft && doc.effectiveAt !== null && Date.parse(doc.effectiveAt) <= Date.now();
  },
};

/**
 * The text check a grant makes and `GET /users/me` reports as `grantable`: the text exists, and in production it is approved (not a
 * draft, with an effective date that has passed). Outside production a draft text is accepted, as for every type.
 */
export function isTextGrantable(texts: ConsentTexts, type: GrantableConsentType, version: number, locale: string, production: boolean): boolean {
  if (texts.sha256(type, version, locale) === undefined) return false;
  return !(production && texts.approved?.(type, version, locale) === false);
}

/** The types a consent depends on, root first, then the type itself (DETECTOR -> OBJECT_PHOTOS -> OBJECT_PHOTOS_GEN). */
export function consentChain(type: DetectorConsentType): DetectorConsentType[] {
  const chain: DetectorConsentType[] = [type];
  for (let next = CONSENT_PREREQUISITE[type]; next; next = CONSENT_PREREQUISITE[next]) chain.unshift(next);
  return chain;
}

/** A row counts when it is not withdrawn and its text version reaches `required`. Only CAPTURE has a legacy "no version = v2" rule. */
export function isConsentRowCurrent(type: ConsentKey, row: { textVersion: number | null; withdrawnAt: Date | null }, required: number): boolean {
  if (type === 'CAPTURE') return isCurrentConsent(row, required);
  return row.withdrawnAt === null && row.textVersion !== null && row.textVersion >= required;
}
