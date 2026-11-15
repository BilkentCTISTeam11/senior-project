import { CAPTURE_ADVICE_NAMESPACE, CAPTURE_ADVICE_TEXTS } from '@keyif/scene-schema';
import en from './locales/en.json';
import tr from './locales/tr.json';

/**
 * The i18n resources of the web: its own locale files plus the capture advice texts, which live once in
 * `@keyif/scene-schema` for the web and the phone (OC-09 D8) and are merged here under `captureAdvice`. The local
 * files hold no `captureAdvice` entry (`captureAdviceLocales.test.ts`).
 */
export const resources = {
  tr: { translation: { ...tr, [CAPTURE_ADVICE_NAMESPACE]: CAPTURE_ADVICE_TEXTS.tr } },
  en: { translation: { ...en, [CAPTURE_ADVICE_NAMESPACE]: CAPTURE_ADVICE_TEXTS.en } },
};
