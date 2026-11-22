import { createInstance, type i18n } from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './i18n/locales/en.json';
import tr from './i18n/locales/tr.json';
import { humanizeMissingKey } from './i18n/missingKey';

/** A real i18n instance (both locales) for component tests that assert the shipped copy. */
export async function testI18n(lng: 'tr' | 'en' = 'tr'): Promise<i18n> {
  const instance = createInstance();
  await instance.use(initReactI18next).init({
    lng,
    fallbackLng: 'en',
    resources: { tr: { translation: tr }, en: { translation: en } },
    interpolation: { escapeValue: false },
    parseMissingKeyHandler: humanizeMissingKey,
  });
  return instance;
}
