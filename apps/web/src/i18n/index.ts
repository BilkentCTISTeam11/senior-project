import i18n from 'i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import { initReactI18next } from 'react-i18next';
import { resources } from './resources';
import { humanizeMissingKey } from './missingKey';
import { currentSurface } from '../surface/surface';

// The "Satıcı ol" hand-off (subdomains-partner-admin.md 3.5) opens the partner host with `?lng=`; that host has its own
// storage, so only there does the address carry the language. Every other host reads storage and the browser, as before.
const fromAddress = currentSurface() === 'partner' ? (['querystring'] as const) : [];

// GENEL-01: the page language follows the interface language, on load and on every change. CSS `uppercase` (İ or I), hyphenation
// and screen readers go by it. Registered before `init`, whose first language is announced the same way.
i18n.on('languageChanged', (language) => {
  if (typeof document !== 'undefined') document.documentElement.lang = i18n.resolvedLanguage ?? language;
});

// NFR-LOC-01: every user-facing string lives in these resource files (the capture advice texts in the shared package).
// Turkish is the primary interface language; English is kept in step (OI-07).
void i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources,
    fallbackLng: 'tr',
    supportedLngs: ['tr', 'en'],
    interpolation: { escapeValue: false },
    // A missing key must never reach the user as raw code (e.g. assistant.tools.propose_rearrange).
    parseMissingKeyHandler: humanizeMissingKey,
    detection: {
      order: [...fromAddress, 'localStorage', 'navigator'],
      lookupQuerystring: 'lng',
      caches: ['localStorage'],
      lookupLocalStorage: 'keyif.locale',
    },
  });

export default i18n;
