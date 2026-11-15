import { CAPTURE_ADVICE_TEXTS, captureAdviceKeys, missingCaptureAdviceKeys } from '@keyif/scene-schema';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';

jest.mock('expo-localization', () => ({ getLocales: () => [{ languageCode: 'en' }] }));

// OC-09 M1a: the phone takes the capture advice texts from the shared package, never from its own locale files.
describe('capture advice texts on the phone', () => {
  it.each(['tr', 'en'] as const)('the real instance holds every shared key in %s, without the fallback', (lng) => {
    // `i18n.exists` alone would find a key missing in `en` through the `tr` fallback; read each language on its own.
    const own = (key: string) => {
      const value = i18n.getResource(lng, 'translation', key) as unknown;
      return typeof value === 'string' && value.trim() !== '';
    };
    expect(missingCaptureAdviceKeys(own)).toEqual([]);
    expect(missingCaptureAdviceKeys((key) => i18n.exists(key, { lng }))).toEqual([]);
  });

  it.each(['tr', 'en'] as const)('shows the shared %s sentences unchanged', (lng) => {
    const t = i18n.getFixedT(lng);
    expect(t('captureAdvice.RESHOOT_MORE_LIGHT')).toBe(CAPTURE_ADVICE_TEXTS[lng].RESHOOT_MORE_LIGHT);
    expect(t('captureAdvice.blocker.MIRROR')).toBe((CAPTURE_ADVICE_TEXTS[lng].blocker as Record<string, string>).MIRROR);
    expect(captureAdviceKeys().length).toBeGreaterThan(0);
  });

  it.each([['tr', tr], ['en', en]] as const)('the local %s locale file has no captureAdvice entry', (_lng, locale) => {
    expect(locale).not.toHaveProperty('captureAdvice');
  });
});
