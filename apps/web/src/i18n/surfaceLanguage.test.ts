// @vitest-environment jsdom
// P5 (subdomains-partner-admin.md 3.5): the "Satıcı ol" hand-off carries `?lng=` to the partner host, which has its own
// storage. Only there does the address set the language; every other host reads storage and the browser, as before.
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  window.history.replaceState(null, '', '/');
  try {
    localStorage.clear();
  } catch {
    /* storage unavailable */
  }
});

async function languageWith(hosts: string | undefined, search: string): Promise<string> {
  if (hosts) vi.stubEnv('VITE_SURFACE_HOSTS', hosts);
  localStorage.setItem('keyif.locale', 'tr');
  window.history.replaceState(null, '', `/${search}`);
  vi.resetModules();
  const { default: i18n } = await import('.');
  return i18n.language;
}

it('partner host: `?lng=en` wins over the stored language', async () => {
  expect(await languageWith('partner=localhost', '?lng=en&src=register')).toBe('en');
});

it('flag off: `?lng=` is ignored, the stored language stays', async () => {
  expect(await languageWith(undefined, '?lng=en')).toBe('tr');
});

it('consumer host: `?lng=` is ignored too', async () => {
  expect(await languageWith('consumer=localhost;partner=partner.test', '?lng=en')).toBe('tr');
});
