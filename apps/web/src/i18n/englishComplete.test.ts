// GENEL-01 (z8tj1hrev0): `fallbackLng` is Turkish, so a key missing in en.json puts a Turkish text on an English screen.
import { expect, it } from 'vitest';
import en from './locales/en.json';
import tr from './locales/tr.json';

/** Plural forms differ per language: `x`, `x_one` and `x_other` are one text. */
const keysOf = (block: object, prefix = ''): string[] =>
  Object.entries(block).flatMap(([key, value]) =>
    typeof value === 'object' && value !== null ? keysOf(value as object, `${prefix}${key}.`) : [`${prefix}${key.replace(/_(one|other)$/, '')}`],
  );

it('every Turkish text has an English one', () => {
  const english = new Set(keysOf(en));
  expect(keysOf(tr).filter((key) => !english.has(key))).toEqual([]);
});
