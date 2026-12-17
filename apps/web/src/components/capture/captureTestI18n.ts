import { createInstance, type i18n as I18n } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { resources } from '../../i18n/resources';

type Tree = { [key: string]: unknown };

/** A deep copy of `tree` without the dotted `path`. */
function without(tree: Tree, path: string): Tree {
  const [head, ...rest] = path.split('.');
  const copy: Tree = { ...tree };
  if (rest.length === 0) delete copy[head!];
  else if (copy[head!] && typeof copy[head!] === 'object') copy[head!] = without(copy[head!] as Tree, rest.join('.'));
  return copy;
}

/**
 * Test helper (OC-09 D7): an i18n instance that falls back the way production does (`fallbackLng: 'tr'`, no
 * missing-key handler; `test-i18n.ts` falls back to `en` and so cannot stand in), built from the web's real resources
 * with some keys removed. `missing` is removed from both languages; `missingInEn` only from English, so that key is
 * answered in Turkish, as it would be in production.
 */
export async function captureTestI18n({ lng = 'en', missing = [], missingInEn = [] }: { lng?: 'tr' | 'en'; missing?: string[]; missingInEn?: string[] } = {}): Promise<I18n> {
  const strip = (tree: Tree, keys: string[]) => keys.reduce(without, tree);
  const instance = createInstance();
  await instance.use(initReactI18next).init({
    lng,
    fallbackLng: 'tr',
    supportedLngs: ['tr', 'en'],
    resources: {
      tr: { translation: strip(resources.tr.translation, missing) },
      en: { translation: strip(resources.en.translation, [...missing, ...missingInEn]) },
    },
    interpolation: { escapeValue: false },
  });
  return instance;
}
