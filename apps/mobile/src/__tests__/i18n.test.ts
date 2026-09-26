import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';

function paths(value: unknown, prefix = ''): string[] {
  if (value && typeof value === 'object' && !Array.isArray(value)) return Object.entries(value).flatMap(([key, nested]) => paths(nested, prefix ? `${prefix}.${key}` : key));
  return [prefix];
}
it('keeps Turkish and English keys in parity', () => {
  expect(paths(tr).sort()).toEqual(paths(en).sort());
});
