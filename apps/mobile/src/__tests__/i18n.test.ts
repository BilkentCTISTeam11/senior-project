import AsyncStorage from '@react-native-async-storage/async-storage';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import i18n, { restoreLanguage, setLanguage } from '../i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { parseWithoutDuplicateKeys } from '../test-utils/rawJson';

jest.mock('expo-localization', () => ({ getLocales: () => [{ languageCode: 'en' }] }));

beforeEach(async () => {
  await AsyncStorage.clear();
  await restoreLanguage();
});

function paths(value: unknown, prefix = ''): string[] {
  if (value && typeof value === 'object' && !Array.isArray(value)) return Object.entries(value).flatMap(([key, nested]) => paths(nested, prefix ? `${prefix}.${key}` : key));
  return [prefix];
}
it('keeps Turkish and English keys in parity', () => {
  const keys = (locale: unknown) => [...new Set(paths(locale).map((key) => key.replace(/_(one|other)$/, '')))].sort();
  expect(keys(tr)).toEqual(keys(en));
});

/** Every key under `prefix` (plural suffixes folded into their base key) → the sorted `{{variables}}` its forms use. */
function variablesUnder(locale: unknown, prefix: string): Record<string, string[]> {
  const subtree = prefix.split('.').reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), locale);
  const out: Record<string, Set<string>> = {};
  for (const path of paths(subtree)) {
    const value = path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], subtree);
    const key = `${prefix}.${path.replace(/_(zero|one|two|few|many|other)$/, '')}`;
    const names = typeof value === 'string' ? [...value.matchAll(/\{\{\s*-?\s*([\w.]+)\s*(?:,[^}]*)?\}\}/g)].map((match) => match[1]!) : [];
    out[key] = new Set([...(out[key] ?? []), ...names]);
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)).map(([key, names]) => [key, [...names].sort()]));
}

/**
 * Grammar-only variables one locale uses and the other does not need (the caller passes them to both). Turkish
 * `framesUsed`: the possessive suffix after the number ("40'ı", SkeletonResultCard.tsx `trPossessiveSuffix`).
 */
const LOCALE_ONLY_VARIABLES: Record<string, { tr?: string[]; en?: string[] }> = {
  'objectCapture.skeleton.framesUsed': { tr: ['suffix'] },
};
const withoutLocaleOnly = (vars: Record<string, string[]>, language: 'tr' | 'en') => Object.fromEntries(Object.entries(vars)
  .map(([key, names]) => [key, names.filter((name) => !LOCALE_ONLY_VARIABLES[key]?.[language]?.includes(name))]));

// OC-12 follow-up: the capture's result card and turn lines change often; both locales keep the same keys and variables.
it.each(['objectCapture.skeleton', 'objectCapture.guided.turn'])('keeps %s keys and their {{variables}} the same in Turkish and English', (prefix) => {
  const trVars = withoutLocaleOnly(variablesUnder(tr, prefix), 'tr');
  const enVars = withoutLocaleOnly(variablesUnder(en, prefix), 'en');
  expect(Object.keys(trVars).length).toBeGreaterThan(5);
  expect(Object.values(trVars).some((names) => names.length > 0)).toBe(true);
  expect(trVars).toEqual(enVars);
});

it('every locale-only variable is still used by its locale (no stale exception)', () => {
  for (const [key, byLanguage] of Object.entries(LOCALE_ONLY_VARIABLES)) {
    const prefix = key.split('.').slice(0, 2).join('.');
    for (const [language, names] of Object.entries(byLanguage) as ['tr' | 'en', string[]][]) {
      expect(variablesUnder(language === 'tr' ? tr : en, prefix)[key]).toEqual(expect.arrayContaining(names));
    }
  }
});

it('the variable reader folds plural forms, reads a renamed variable and ignores format suffixes', () => {
  const base = { objectCapture: { skeleton: { a: 'x {{width}}', b_one: '{{count}} one', b_other: '{{count}} many' } } };
  expect(variablesUnder(base, 'objectCapture.skeleton')).toEqual({ 'objectCapture.skeleton.a': ['width'], 'objectCapture.skeleton.b': ['count'] });
  expect(variablesUnder({ objectCapture: { skeleton: { a: 'x {{genislik}}', b_other: '{{count}}' } } }, 'objectCapture.skeleton'))
    .toEqual({ 'objectCapture.skeleton.a': ['genislik'], 'objectCapture.skeleton.b': ['count'] });
  // A format suffix is the same variable.
  expect(variablesUnder({ objectCapture: { skeleton: { a: '{{ width, number }}' } } }, 'objectCapture.skeleton')).toEqual({ 'objectCapture.skeleton.a': ['width'] });
});

it('names the preview button "Modeli döndür" in Turkish and "Rotate the model" in English', () => {
  expect(tr.objectCapture.skeleton.preview).toBe('Modeli döndür');
  expect(en.objectCapture.skeleton.preview).toBe('Rotate the model');
  expect(i18n.t('objectCapture.skeleton.preview', { lng: 'tr' })).toBe('Modeli döndür');
  expect(i18n.t('objectCapture.skeleton.preview', { lng: 'en' })).toBe('Rotate the model');
});

it.each([
  ['en', en, 'Opening', 'Unknown'],
  ['tr', tr, 'Açıklık', 'Bilinmiyor'],
] as const)('defines capture opening labels in the top-level configurator for %s', (language, locale, opening, unknown) => {
  expect(locale.configurator.OPENING).toBe(opening);
  expect(locale.configurator.swings.NONE).toBe(unknown);
  expect(i18n.exists('configurator.OPENING', { lng: language })).toBe(true);
  expect(i18n.exists('configurator.swings.NONE', { lng: language })).toBe(true);
  expect(locale.rooms.openings).not.toHaveProperty('OPENING');
  expect(locale.rooms.openings.swings).not.toHaveProperty('NONE');
});

it.each(['en', 'tr'])('parses raw %s translations without duplicate keys at any object level', (language) => {
  const raw = readFileSync(resolve(__dirname, `../i18n/locales/${language}.json`), 'utf8');
  expect(parseWithoutDuplicateKeys(raw)).toEqual(JSON.parse(raw));
});

it.each([
  '{"messages":{},"messages":{}}',
  '{"gate":{"messages":{"title":"first","title":"last"}}}',
  '{"items":[{"name":1,"name":2}]}',
  '{"name":1,"\\u006eame":2}',
])('rejects duplicate raw JSON keys in %s', (raw) => {
  expect(() => parseWithoutDuplicateKeys(raw)).toThrow(/Duplicate JSON key/);
});

it('allows equal keys in different objects and punctuation inside string values', () => {
  const raw = '{"a":{"name":"}, : ["},"b":[{"name":null},{"name":true}]}';
  expect(parseWithoutDuplicateKeys(raw)).toEqual(JSON.parse(raw));
});

it('uses the device language when there is no stored local choice', () => {
  expect(i18n.language).toBe('en');
});

it('restores a local choice ahead of the device language', async () => {
  await AsyncStorage.setItem('keyif.locale', 'tr');
  await restoreLanguage();
  expect(i18n.language).toBe('tr');
});

it('applies and persists a language picked in Settings', async () => {
  await setLanguage('tr');
  expect(i18n.language).toBe('tr');
  expect(await AsyncStorage.getItem('keyif.locale')).toBe('tr');
  await i18n.changeLanguage('en');
  await restoreLanguage();
  expect(i18n.language).toBe('tr');
});

it.each([
  ['STAIRS', 'Stairs found. They are shown as a box for now.', 'Stairs found. They are shown as boxes for now.'],
  ['POSSIBLE_BULKHEAD', 'A thin item touching the ceiling was found. It may be a bulkhead, not a cabinet; you can hide it.', '2 thin items touching the ceiling were found. They may be bulkheads, not cabinets; you can hide them.'],
  ['LOW_CONFIDENCE_OPENINGS', '1 door or window was measured poorly; check its width.', '2 doors or windows were measured poorly; check their widths.'],
])('uses English singular and plural copy for %s', (code, singular, plural) => {
  expect(i18n.t(`capture.hints.${code}`, { lng: 'en', count: 1 })).toBe(singular);
  expect(i18n.t(`capture.hints.${code}`, { lng: 'en', count: 2 })).toBe(plural);
});

it.each([1, 2])('uses neutral Turkish bulkhead and stair copy with count %s', (count) => {
  expect(i18n.t('capture.hints.POSSIBLE_BULKHEAD', { lng: 'tr', count })).toBe(`Tavana değen ${count} ince eşya bulundu. Dolap değil kiriş olabilir; gizleyebilirsin.`);
  expect(i18n.t('capture.hints.STAIRS', { lng: 'tr', count })).toBe('Merdiven bulundu. Şimdilik kutu olarak gösteriliyor.');
});
