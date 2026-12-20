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

/**
 * OC-10a (spec D3, review B2): what a set of photos is kept for decides which OBJECT_CAPTURE text its uploader must have
 * granted. Version 1 ("Scan photos") covers photos taken during a scan, used to check and repair a model. Product photos
 * (no scan; a model is built from them and pieces of them become part of it) need version 2. The values are those of the
 * `CaptureEvidencePurpose` enum.
 */
export const OBJECT_CAPTURE_PURPOSE_VERSION = { SCAN_FRAMES: 1, PRODUCT_PHOTOS: 2 } as const;
export type ObjectCapturePurpose = keyof typeof OBJECT_CAPTURE_PURPOSE_VERSION;

/** The version an active OBJECT_CAPTURE row needs for `purpose`: the purpose's own, and never below the policy's (a re-consent raises both). */
export function objectCaptureRequiredVersion(policy: ConsentPolicy, purpose: ObjectCapturePurpose): number {
  return Math.max(policy.required.OBJECT_CAPTURE, OBJECT_CAPTURE_PURPOSE_VERSION[purpose]);
}

/**
 * Whether the text a purpose needs can be granted here in at least one locale: the policy's `latest` has reached the purpose's
 * version (a grant is only ever made at `latest`, so before that nobody can hold it through the consent route), the text
 * exists in `packages/legal`, and in production it is released (not a draft, effective date passed: OC-00 rule 13, the
 * lawyer's written approval). While this is false no photos may be taken in for the purpose, whatever consent rows the
 * database holds: the route is dark.
 *
 * One released locale is enough to open the route (decided with the OC-08d consent review): only a grant whose version,
 * locale and sha256 match a grantable text counts at use (`consentRowsMatching`, in `objectCaptureConsentVersion`), so a
 * user whose grant is of an unreleased locale, or of a draft wording, is refused there with OBJECT_CAPTURE_CONSENT_OUTDATED
 * and asked to grant again; the grant route itself takes only a grantable text.
 *
 * Ordering trap for whoever raises `latest.OBJECT_CAPTURE` (part 2c): `grant` accepts only the latest text and, in
 * production, only a released one. Raising `latest` to a version that is still a draft therefore stops EVERY new
 * OBJECT_CAPTURE grant in production, scan frames included, until that version is released.
 */
export function isObjectCapturePurposeReleased(texts: ConsentTexts, policy: ConsentPolicy, purpose: ObjectCapturePurpose, production: boolean): boolean {
  const version = objectCaptureRequiredVersion(policy, purpose);
  if (policy.latest.OBJECT_CAPTURE < version) return false;
  // OC-28 §10 (review I1): any text from the purpose's version up to `latest` that can be granted here opens the route, the
  // range a grant is counted in (`objectCaptureConsentStanding`, as `leaveCheckGrantableTexts`). Before, only the floor text
  // was asked, so releasing only v3 (v2 left a draft) kept product photos dark although v3 could be granted. Every text a
  // draft in production: still closed.
  return grantableConsentTexts(texts, OBJECT_CAPTURE_CONSENT, version, policy.latest.OBJECT_CAPTURE, production).length > 0;
}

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
  // OBJECT_CAPTURE latest is v3 (OC-28 §10, owner 2026-12-20, way B): the library-photos line as a NON-material change.
  // `required` (1) and the PRODUCT_PHOTOS purpose floor (2) stay, so v2 grants and sets with consent_version 2 stay valid.
  // v3 is a draft like v2 (lawyer TODO): production grants wait for the lawyer's release either way.
  latest: { CAPTURE: CAPTURE_CONSENT_LATEST_VERSION, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1, OBJECT_CAPTURE: 3 },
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

/** One consent text that can be granted here now: its version, its locale and the sha256 of its exact wording. */
export interface GrantableConsentText { version: number; locale: string; sha256: string }

/**
 * The texts of `type` from `fromVersion` to `toVersion` (inclusive) that can be granted here now, in every locale
 * (`isTextGrantable`: the text exists in `packages/legal` and, in production, is released). One implementation for every use
 * of an OBJECT_CAPTURE grant (scan frames, product photos, the leave check): a row counts only when it matches one of these.
 */
export function grantableConsentTexts(texts: ConsentTexts, type: GrantableConsentType, fromVersion: number, toVersion: number, production: boolean): GrantableConsentText[] {
  const found: GrantableConsentText[] = [];
  for (let version = Math.max(1, fromVersion); version <= toVersion; version++) {
    for (const locale of CONSENT_LOCALES) {
      const sha256 = texts.sha256(type, version, locale);
      if (sha256 !== undefined && isTextGrantable(texts, type, version, locale, production)) found.push({ version, locale, sha256 });
    }
  }
  return found;
}

/** A consent row as far as the text it names: version, locale, sha256. */
export interface ConsentRowText { textVersion: number | null; locale: string | null; textSha256: string | null }

/**
 * The rows that are grants of a text that can be granted now: version, locale AND sha256 all equal to one of `grantable`
 * (OC-08d second review). A row of the same version with another sha is a grant of another wording of it, such as a draft
 * granted on a non-production server before the lawyer's release changed the text; a row in a locale whose text is not
 * grantable here does not count either.
 */
export function consentRowsMatching<T extends ConsentRowText>(rows: readonly T[], grantable: readonly GrantableConsentText[]): T[] {
  return rows.filter((row) => grantable.some((text) => row.textVersion === text.version && row.locale === text.locale && row.textSha256 === text.sha256));
}

/**
 * Where a person's OBJECT_CAPTURE grant stands for one purpose (scan frames, product photos):
 * - `CURRENT`: an active row with the text's hash is a grant of a text that can be granted here now, at the purpose's version
 *   or later (version, locale and sha256 all equal: `consentRowsMatching`). `version` is the newest such row's.
 * - `OUTDATED`: there are active rows with a hash, and none of them counts (an older version, another wording of the same
 *   version, or a locale whose text is not grantable here). The person is asked to grant again.
 * - `NONE`: no active row with a hash. A row without the hash was written by an upload before 08a from a bare number: it
 *   never went through a grant and does not count.
 *
 * The one implementation of that decision: `CaptureEvidenceService.objectCaptureConsentVersion` (every use of the consent)
 * throws on anything but CURRENT, and `GET /users/me` reports it per purpose (`objectCaptureConsent.scanFrames`, `.productPhotos`).
 */
export type ObjectCaptureConsentStanding = 'CURRENT' | 'OUTDATED' | 'NONE';
export function objectCaptureConsentStanding(
  rows: readonly (ConsentRowText & { type?: string; withdrawnAt: Date | null })[],
  policy: ConsentPolicy,
  texts: ConsentTexts,
  purpose: ObjectCapturePurpose,
  production: boolean,
): { state: ObjectCaptureConsentStanding; version: number | null } {
  const granted = rows.filter((row) => (row.type === undefined || row.type === OBJECT_CAPTURE_CONSENT) && row.withdrawnAt === null && row.textSha256 !== null);
  if (granted.length === 0) return { state: 'NONE', version: null };
  const required = objectCaptureRequiredVersion(policy, purpose);
  const grantable = grantableConsentTexts(texts, OBJECT_CAPTURE_CONSENT, required, policy.latest.OBJECT_CAPTURE, production);
  const current = consentRowsMatching(granted.filter((row) => isConsentRowCurrent('OBJECT_CAPTURE', row, required)), grantable);
  if (current.length === 0) return { state: 'OUTDATED', version: null };
  return { state: 'CURRENT', version: Math.max(...current.map((row) => row.textVersion!)) };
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
