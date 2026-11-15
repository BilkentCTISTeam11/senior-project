// @vitest-environment jsdom
import { CAPTURE_ADVICE_TEXTS, captureAdviceKeys, missingCaptureAdviceKeys } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { testI18n } from '../test-i18n';
import i18n from './index';
import en from './locales/en.json';
import tr from './locales/tr.json';

/** OC-09 S1: the capture advice texts come from `@keyif/scene-schema`, once for the web and the phone. */
describe('capture advice texts in the web i18n', () => {
  it.each(['tr', 'en'] as const)('the real instance has every key in %s, as that language\'s own text', (lng) => {
    expect(i18n.isInitialized).toBe(true);
    // `fallbackLng: []`: a key that exists only in the other language counts as missing.
    expect(missingCaptureAdviceKeys((key) => i18n.exists(key, { lng, fallbackLng: [] }))).toEqual([]);
    const t = i18n.getFixedT(lng);
    expect(t('captureAdvice.band.GOOD')).toBe(CAPTURE_ADVICE_TEXTS[lng].band && (CAPTURE_ADVICE_TEXTS[lng].band as Record<string, string>).GOOD);
    for (const key of captureAdviceKeys()) expect(t(key), key).not.toContain('captureAdvice.');
  });

  it('the instance component tests use has them too', async () => {
    for (const lng of ['tr', 'en'] as const) {
      const instance = await testI18n(lng);
      expect(missingCaptureAdviceKeys((key) => instance.exists(key, { lng, fallbackLng: [] }))).toEqual([]);
    }
  });

  it('the local locale files hold no captureAdvice entry', () => {
    expect(tr).not.toHaveProperty('captureAdvice');
    expect(en).not.toHaveProperty('captureAdvice');
  });
});
