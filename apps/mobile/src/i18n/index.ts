import '@formatjs/intl-pluralrules/polyfill.js';
import '@formatjs/intl-pluralrules/locale-data/tr.js';
import '@formatjs/intl-pluralrules/locale-data/en.js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CAPTURE_ADVICE_NAMESPACE, CAPTURE_ADVICE_TEXTS } from '@keyif/scene-schema';
import { getLocales } from 'expo-localization';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';
import tr from './locales/tr.json';

// Bump whenever capture.consentBody changes in substance (in either locale).
// v4 (P3-2c): the pending home-scan geometry may wait on the phone for up to 14 days (privacy review P7).
export const CAPTURE_CONSENT_TEXT_VERSION = 4;

const storageKey = 'keyif.locale';
export type Language = 'tr' | 'en';
const supported = (value: string | undefined): Language | undefined => {
  const code = value?.split(/[-_]/)[0];
  return code === 'tr' || code === 'en' ? code : undefined;
};

const deviceLanguage = supported(getLocales()[0]?.languageCode ?? undefined) ?? 'tr';

// OC-09 D8: the capture advice texts (advice sentences, part, band, route, blocker and slot labels) live once in
// `@keyif/scene-schema`, owner-approved and shared with the web; the local locale files hold no `captureAdvice` key.
void i18n.use(initReactI18next).init({
  resources: {
    tr: { translation: { ...tr, [CAPTURE_ADVICE_NAMESPACE]: CAPTURE_ADVICE_TEXTS.tr } },
    en: { translation: { ...en, [CAPTURE_ADVICE_NAMESPACE]: CAPTURE_ADVICE_TEXTS.en } },
  },
  lng: deviceLanguage,
  fallbackLng: 'tr',
  supportedLngs: ['tr', 'en'],
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

// A stored choice takes priority after the synchronous device-locale first render.
export async function restoreLanguage() {
  const stored = supported((await AsyncStorage.getItem(storageKey)) ?? undefined);
  await i18n.changeLanguage(stored ?? deviceLanguage);
}

export async function setLanguage(lng: Language) {
  await Promise.all([i18n.changeLanguage(lng), AsyncStorage.setItem(storageKey, lng)]);
}

export default i18n;
