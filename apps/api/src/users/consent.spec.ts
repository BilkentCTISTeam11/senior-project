import { describe, expect, it } from 'vitest';
import { CONSENT_CASCADE, CONSENT_PREREQUISITE, DEFAULT_CONSENT_POLICY, DETECTOR_CONSENT_TYPES, isConsentRowCurrent, legalConsentTexts } from './consent';

const row = (textVersion: number | null, withdrawnAt: Date | null = null) => ({ textVersion, withdrawnAt });

describe('consent policy (M9-3b)', () => {
  it('has a required and a latest version for every type, latest never below required', () => {
    for (const type of ['CAPTURE', ...DETECTOR_CONSENT_TYPES] as const) {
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
});
