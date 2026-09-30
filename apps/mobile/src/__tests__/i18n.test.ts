import AsyncStorage from '@react-native-async-storage/async-storage';
import i18n, { restoreLanguage, setLanguage } from '../i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';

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
