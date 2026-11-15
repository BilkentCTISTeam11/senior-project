import { beforeAll, describe, expect, it } from 'vitest';
import en from '../../../i18n/locales/en.json';
import tr from '../../../i18n/locales/tr.json';

/**
 * A check's CHOICE question carries options that are codes (`KEEP_ENTERED`); the history line and the answer form look
 * them up as `vendorPhotoModel.answers.option.<question code>.<option>` and fall back to the raw code, or drop the option,
 * without a text. Every coded option the API can send has a text in both languages. The API's sources are read as text,
 * and `correction.ts` (pure: no Nest, no database) is loaded as `serverParsers.test.ts` loads it.
 */
const photoModelSources = import.meta.glob<string>(
  ['../../../../../api/src/photo-model/**/*.ts', '!../../../../../api/src/photo-model/**/*.spec.ts', '!../../../../../api/src/photo-model/**/__fixtures__/**'],
  { query: '?raw', import: 'default', eager: true },
);

let SIZE_MISMATCH_OPTIONS: readonly string[];
beforeAll(async () => {
  const correction = (await import(/* @vite-ignore */ new URL('../../../../../api/src/photo-model/correction.ts', import.meta.url).href)) as { SIZE_MISMATCH_OPTIONS: readonly string[] };
  SIZE_MISMATCH_OPTIONS = correction.SIZE_MISMATCH_OPTIONS;
});

type Tree = { [key: string]: Tree | string };
const optionText = (locale: unknown, code: string, option: string) => {
  const options = ((locale as { vendorPhotoModel: { answers: { option?: Tree } } }).vendorPhotoModel.answers.option ?? {}) as Tree;
  const value = (options[code] as Tree | undefined)?.[option];
  return typeof value === 'string' ? value.trim() : '';
};

describe('coded answer options', () => {
  it('the only coded CHOICE question of a check is the size question', () => {
    // Every question a check opens in the API's sources: an object with `source: 'CHECK'` and a `kind`.
    const made = Object.values(photoModelSources).flatMap((source) => [...source.matchAll(/source: 'CHECK', code(?:: '([A-Z_]+)')?,[^}]*?kind: '([A-Z_]+)'/g)].map((match) => `${match[1] ?? '*'}:${match[2]}`));
    expect(made.length).toBeGreaterThanOrEqual(2);
    expect(made.filter((question) => question.endsWith(':CHOICE'))).toEqual(['SIZE_MISMATCH:CHOICE']);
    expect(made.filter((question) => !question.endsWith(':CHOICE')).every((question) => question.endsWith(':YES_NO'))).toBe(true);
  });

  it.each([
    ['tr', tr],
    ['en', en],
  ])('every option of the size question has a text in %s', (_name, locale) => {
    expect(SIZE_MISMATCH_OPTIONS.length).toBe(3);
    expect(SIZE_MISMATCH_OPTIONS.filter((option) => optionText(locale, 'SIZE_MISMATCH', option) === '')).toEqual([]);
  });
});
