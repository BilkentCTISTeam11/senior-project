import { describe, expect, it } from 'vitest';
import { getLegalDocument } from '@keyif/legal';
import {
  CONSENT_CASCADE, CONSENT_PREREQUISITE, type ConsentTexts, DEFAULT_CONSENT_POLICY, DETECTOR_CONSENT_TYPES, isConsentRowCurrent, isDetectorConsentType,
  grantableConsentTexts, isObjectCapturePurposeReleased, isTextGrantable, legalConsentTexts, OBJECT_CAPTURE_PURPOSE_VERSION, objectCaptureRequiredVersion,
} from './consent';

const row = (textVersion: number | null, withdrawnAt: Date | null = null) => ({ textVersion, withdrawnAt });

describe('consent policy (M9-3b)', () => {
  it('has a required and a latest version for every type, latest never below required', () => {
    for (const type of ['CAPTURE', ...DETECTOR_CONSENT_TYPES, 'OBJECT_CAPTURE'] as const) {
      expect(DEFAULT_CONSENT_POLICY.required[type]).toBeGreaterThanOrEqual(1);
      expect(DEFAULT_CONSENT_POLICY.latest[type]).toBeGreaterThanOrEqual(DEFAULT_CONSENT_POLICY.required[type]);
    }
  });
  it('the dependency order: DETECTOR -> OBJECT_PHOTOS -> OBJECT_PHOTOS_GEN; TRAINING is independent', () => {
    expect(CONSENT_PREREQUISITE).toEqual({ OBJECT_PHOTOS: 'DETECTOR', OBJECT_PHOTOS_GEN: 'OBJECT_PHOTOS' });
    expect(CONSENT_CASCADE.DETECTOR).toEqual(['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN']);
    expect(CONSENT_CASCADE.OBJECT_PHOTOS).toEqual(['OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN']);
    expect(CONSENT_CASCADE.OBJECT_PHOTOS_GEN).toEqual(['OBJECT_PHOTOS_GEN']);
    expect(CONSENT_CASCADE.TRAINING).toEqual(['TRAINING']);
    expect(CONSENT_PREREQUISITE.TRAINING).toBeUndefined();
  });
  it('a row counts when active and at the required version; only CAPTURE has the legacy "no version = v2" rule', () => {
    expect(isConsentRowCurrent('DETECTOR', row(1), 1)).toBe(true);
    expect(isConsentRowCurrent('DETECTOR', row(1), 2)).toBe(false);
    expect(isConsentRowCurrent('DETECTOR', row(2), 2)).toBe(true);
    expect(isConsentRowCurrent('DETECTOR', row(null), 1)).toBe(false);
    expect(isConsentRowCurrent('DETECTOR', row(1, new Date()), 1)).toBe(false);
    expect(isConsentRowCurrent('CAPTURE', row(null), 2)).toBe(true);
    expect(isConsentRowCurrent('CAPTURE', row(2), 3)).toBe(false);
  });
  it('the shipped hash table comes from packages/legal for all four types (tr), and knows nothing else', () => {
    for (const type of DETECTOR_CONSENT_TYPES) {
      expect(legalConsentTexts.sha256(type, 1, 'tr')).toMatch(/^[0-9a-f]{64}$/);
      expect(legalConsentTexts.sha256(type, 2, 'tr')).toBeUndefined();
      expect(legalConsentTexts.sha256(type, 1, 'en')).toBeUndefined();
    }
  });

  it('OC-08 part 4, OC-10a part 2c, OC-28 §10: OBJECT_CAPTURE needs v1 (scan frames) and grants v3, outside the detector types (no customer route, prerequisite or cascade)', () => {
    // `required` stays 1: a person who granted version 1 keeps uploading scan frames. `latest` 3 (OC-28 §10 way B, a
    // non-material change): every new grant covers product photos too, and the product-photo floor stays 2.
    expect(DEFAULT_CONSENT_POLICY.required.OBJECT_CAPTURE).toBe(1);
    expect(DEFAULT_CONSENT_POLICY.latest.OBJECT_CAPTURE).toBe(3);
    expect(OBJECT_CAPTURE_PURPOSE_VERSION.PRODUCT_PHOTOS).toBe(2);
    expect(DEFAULT_CONSENT_POLICY.latest.OBJECT_CAPTURE).toBeGreaterThanOrEqual(OBJECT_CAPTURE_PURPOSE_VERSION.PRODUCT_PHOTOS);
    // A version-1 row counts for scan frames, not for product photos; a version-2 row counts for both.
    expect(isConsentRowCurrent('OBJECT_CAPTURE', row(1), objectCaptureRequiredVersion(DEFAULT_CONSENT_POLICY, 'SCAN_FRAMES'))).toBe(true);
    expect(isConsentRowCurrent('OBJECT_CAPTURE', row(1), objectCaptureRequiredVersion(DEFAULT_CONSENT_POLICY, 'PRODUCT_PHOTOS'))).toBe(false);
    for (const purpose of ['SCAN_FRAMES', 'PRODUCT_PHOTOS'] as const) expect(isConsentRowCurrent('OBJECT_CAPTURE', row(2), objectCaptureRequiredVersion(DEFAULT_CONSENT_POLICY, purpose))).toBe(true);
    for (const purpose of ['SCAN_FRAMES', 'PRODUCT_PHOTOS'] as const) expect(isConsentRowCurrent('OBJECT_CAPTURE', row(3), objectCaptureRequiredVersion(DEFAULT_CONSENT_POLICY, purpose))).toBe(true);
    expect(isDetectorConsentType('OBJECT_CAPTURE')).toBe(false);
    expect(Object.keys(CONSENT_PREREQUISITE)).not.toContain('OBJECT_CAPTURE');
    expect(Object.keys(CONSENT_CASCADE)).not.toContain('OBJECT_CAPTURE');
    expect(isConsentRowCurrent('OBJECT_CAPTURE', row(1), 1)).toBe(true);
    expect(isConsentRowCurrent('OBJECT_CAPTURE', row(null), 1)).toBe(false);
  });
  it('OC-08 part 4: the shipped OBJECT_CAPTURE text exists in tr and en at the latest version and is released (grantable in production since 2026-12-20)', () => {
    const latest = DEFAULT_CONSENT_POLICY.latest.OBJECT_CAPTURE;
    for (const locale of ['tr', 'en']) {
      expect(legalConsentTexts.sha256('OBJECT_CAPTURE', latest, locale)).toBe(getLegalDocument('OBJECT_CAPTURE', latest, locale)?.sha256);
      expect(legalConsentTexts.sha256('OBJECT_CAPTURE', latest, locale)).toMatch(/^[0-9a-f]{64}$/);
      expect(legalConsentTexts.approved?.('OBJECT_CAPTURE', latest, locale)).toBe(true);
      expect(isTextGrantable(legalConsentTexts, 'OBJECT_CAPTURE', latest, locale, true)).toBe(true);
      expect(isTextGrantable(legalConsentTexts, 'OBJECT_CAPTURE', latest, locale, false)).toBe(true);
    }
    expect(isTextGrantable(legalConsentTexts, 'OBJECT_CAPTURE', latest + 1, 'tr', false)).toBe(false);
  });

  it('2026-12-20 release: in production every consent text at the policy\'s latest version can be granted (tr; OBJECT_CAPTURE in tr and en)', () => {
    for (const type of ['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN', 'TRAINING', 'OBJECT_CAPTURE'] as const) {
      const latest = DEFAULT_CONSENT_POLICY.latest[type];
      for (const locale of type === 'OBJECT_CAPTURE' ? ['tr', 'en'] : ['tr']) {
        expect(isTextGrantable(legalConsentTexts, type, latest, locale, true), `${type} v${latest} ${locale}`).toBe(true);
      }
    }
    expect(getLegalDocument('PRIVACY', 1, 'tr')).toMatchObject({ draft: false, effectiveAt: '2026-12-20' });
  });

  it('OC-10a (review B2): scan frames need text version 1, product photos version 2; a raised policy raises both, never lowers one', () => {
    expect(OBJECT_CAPTURE_PURPOSE_VERSION).toEqual({ SCAN_FRAMES: 1, PRODUCT_PHOTOS: 2 });
    expect(objectCaptureRequiredVersion(DEFAULT_CONSENT_POLICY, 'SCAN_FRAMES')).toBe(1);
    expect(objectCaptureRequiredVersion(DEFAULT_CONSENT_POLICY, 'PRODUCT_PHOTOS')).toBe(2);
    const raised = { ...DEFAULT_CONSENT_POLICY, required: { ...DEFAULT_CONSENT_POLICY.required, OBJECT_CAPTURE: 3 } };
    expect(objectCaptureRequiredVersion(raised, 'SCAN_FRAMES')).toBe(3);
    expect(objectCaptureRequiredVersion(raised, 'PRODUCT_PHOTOS')).toBe(3);
  });

  it('OC-10a: with the shipped policy and texts (version 3 released) product photos are open in development and in production', () => {
    expect(isObjectCapturePurposeReleased(legalConsentTexts, DEFAULT_CONSENT_POLICY, 'PRODUCT_PHOTOS', true)).toBe(true);
    expect(isObjectCapturePurposeReleased(legalConsentTexts, DEFAULT_CONSENT_POLICY, 'PRODUCT_PHOTOS', false)).toBe(true);
    // Version 1 is a draft: grantable in development, not in production (unchanged by this part).
    const latest1 = { ...DEFAULT_CONSENT_POLICY, latest: { ...DEFAULT_CONSENT_POLICY.latest, OBJECT_CAPTURE: 1 } };
    expect(isObjectCapturePurposeReleased(legalConsentTexts, latest1, 'SCAN_FRAMES', false)).toBe(true);
    expect(isObjectCapturePurposeReleased(legalConsentTexts, latest1, 'SCAN_FRAMES', true)).toBe(false);
  });

  it('OC-28 §10: v2 stays a draft and v3 is released, each with its own hash; v2 keeps its hash and stays grantable-range for product photos', () => {
    for (const locale of ['tr', 'en']) {
      const v2 = legalConsentTexts.sha256('OBJECT_CAPTURE', 2, locale);
      const v3 = legalConsentTexts.sha256('OBJECT_CAPTURE', 3, locale);
      expect(v3).toMatch(/^[0-9a-f]{64}$/);
      expect(v3).not.toBe(v2);
      expect(getLegalDocument('OBJECT_CAPTURE', 3, locale)).toMatchObject({ draft: false, effectiveAt: '2026-12-20' });
      expect(getLegalDocument('OBJECT_CAPTURE', 2, locale)).toMatchObject({ draft: true, effectiveAt: null });
    }
    // The v2 hashes are those granted before v3 existed (unchanged bytes, so existing grants still match).
    expect(legalConsentTexts.sha256('OBJECT_CAPTURE', 2, 'tr')).toBe('03edbc161c14619435a7e9236e995e046987c7f5aa9cb19d8f2fce2d5ed3aa3b');
    expect(legalConsentTexts.sha256('OBJECT_CAPTURE', 2, 'en')).toBe('41b5fc0b07664db075087ae9da1e221433797499c587e3b48913e10e3f9e5bab');
    const range = grantableConsentTexts(legalConsentTexts, 'OBJECT_CAPTURE', objectCaptureRequiredVersion(DEFAULT_CONSENT_POLICY, 'PRODUCT_PHOTOS'), DEFAULT_CONSENT_POLICY.latest.OBJECT_CAPTURE, false);
    expect(range.map((text) => `${text.version}:${text.locale}`).sort()).toEqual(['2:en', '2:tr', '3:en', '3:tr']);
  });

  it('OC-28 §10 (review I1): the release check takes any grantable text from the floor to latest; closed while every text is a draft', () => {
    const texts = (released: number[]): ConsentTexts => ({ sha256: (_type, version) => (version <= 3 ? 'a'.repeat(64) : undefined), approved: (_type, version) => released.includes(version) });
    // Only v3 released (v2 left a draft): open, since v3 can be granted and a v3 grant counts for product photos.
    expect(isObjectCapturePurposeReleased(texts([3]), DEFAULT_CONSENT_POLICY, 'PRODUCT_PHOTOS', true)).toBe(true);
    expect(isObjectCapturePurposeReleased(texts([3]), DEFAULT_CONSENT_POLICY, 'SCAN_FRAMES', true)).toBe(true);
    // Only v2 released: open too (the range is 2..3).
    expect(isObjectCapturePurposeReleased(texts([2]), DEFAULT_CONSENT_POLICY, 'PRODUCT_PHOTOS', true)).toBe(true);
    // Only v1 released: scan frames open, product photos (floor 2) stay dark.
    expect(isObjectCapturePurposeReleased(texts([1]), DEFAULT_CONSENT_POLICY, 'SCAN_FRAMES', true)).toBe(true);
    expect(isObjectCapturePurposeReleased(texts([1]), DEFAULT_CONSENT_POLICY, 'PRODUCT_PHOTOS', true)).toBe(false);
    // Nothing released (every text a draft): closed in production, open outside it.
    for (const purpose of ['SCAN_FRAMES', 'PRODUCT_PHOTOS'] as const) {
      expect(isObjectCapturePurposeReleased(texts([]), DEFAULT_CONSENT_POLICY, purpose, true)).toBe(false);
      expect(isObjectCapturePurposeReleased(texts([]), DEFAULT_CONSENT_POLICY, purpose, false)).toBe(true);
    }
    // A text above latest never counts, released or not.
    const latest2 = { ...DEFAULT_CONSENT_POLICY, latest: { ...DEFAULT_CONSENT_POLICY.latest, OBJECT_CAPTURE: 2 } };
    expect(isObjectCapturePurposeReleased(texts([3]), latest2, 'PRODUCT_PHOTOS', true)).toBe(false);
    // The shipped texts (v3 released on 2026-12-20): open in production.
    expect(isObjectCapturePurposeReleased(legalConsentTexts, DEFAULT_CONSENT_POLICY, 'PRODUCT_PHOTOS', true)).toBe(true);
  });

  it('OC-10a: a version 2 that is a draft opens development only; released in one locale it opens production; never before the policy\'s latest reaches 2', () => {
    const texts = (approved: (locale: string) => boolean): ConsentTexts => ({ sha256: (_type, version) => (version <= 2 ? 'a'.repeat(64) : undefined), approved: (_type, _version, locale) => approved(locale) });
    const latest = (version: number) => ({ ...DEFAULT_CONSENT_POLICY, latest: { ...DEFAULT_CONSENT_POLICY.latest, OBJECT_CAPTURE: version } });
    expect(isObjectCapturePurposeReleased(texts(() => false), latest(2), 'PRODUCT_PHOTOS', true)).toBe(false);
    expect(isObjectCapturePurposeReleased(texts(() => false), latest(2), 'PRODUCT_PHOTOS', false)).toBe(true);
    expect(isObjectCapturePurposeReleased(texts((locale) => locale === 'tr'), latest(2), 'PRODUCT_PHOTOS', true)).toBe(true);
    // A grant is only ever made at `latest`: with latest 1 nobody can hold version 2 through the consent route, released or not.
    for (const production of [true, false]) expect(isObjectCapturePurposeReleased(texts(() => true), latest(1), 'PRODUCT_PHOTOS', production)).toBe(false);
    expect(isObjectCapturePurposeReleased(texts(() => true), latest(1), 'SCAN_FRAMES', true)).toBe(true);
  });
});
