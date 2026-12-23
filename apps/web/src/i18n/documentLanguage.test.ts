// @vitest-environment jsdom
// GENEL-01 (z8tj1hrev0): CSS `uppercase` follows <html lang>. With a fixed `tr` an English "Actions" became "ACTİONS".
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.resetModules();
  localStorage.clear();
});

async function load(stored: string) {
  document.documentElement.lang = 'tr'; // as in index.html
  localStorage.setItem('keyif.locale', stored);
  vi.resetModules();
  return (await import('.')).default;
}

it.each([
  ['en', 'en'],
  ['tr', 'tr'],
  ['en-GB', 'en'],
])('on load with %s the page language is %s', async (stored, expected) => {
  await load(stored);
  expect(document.documentElement.lang).toBe(expected);
});

it('follows a change in both directions', async () => {
  const i18n = await load('tr');
  await i18n.changeLanguage('en');
  expect(document.documentElement.lang).toBe('en');
  await i18n.changeLanguage('tr');
  expect(document.documentElement.lang).toBe('tr');
});
