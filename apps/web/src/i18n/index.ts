import i18n from 'i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';
import tr from './locales/tr.json';
import { humanizeMissingKey } from './missingKey';

// NFR-LOC-01: every user-facing string lives in these resource files.
// Turkish is the primary interface language; English is kept in step (OI-07).
void i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      tr: { translation: tr },
      en: { translation: en },
    },
    fallbackLng: 'tr',
    supportedLngs: ['tr', 'en'],
    interpolation: { escapeValue: false },
    // A missing key must never reach the user as raw code (e.g. assistant.tools.propose_rearrange).
    parseMissingKeyHandler: humanizeMissingKey,
    detection: {
      order: ['localStorage', 'navigator'],
      caches: ['localStorage'],
      lookupLocalStorage: 'keyif.locale',
    },
  });

export default i18n;
