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
