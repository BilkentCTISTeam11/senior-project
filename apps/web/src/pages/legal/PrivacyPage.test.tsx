// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import { useAuthStore } from '../../auth/auth.store';
import i18n from '../../i18n';
import { PrivacyPage } from './PrivacyPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
});

async function mount(url: string) {
  await i18n.changeLanguage('tr');
  // The same two routes as router.tsx, with no auth provider, query client or app shell around them.
  const router = createMemoryRouter(
    [
      { path: '/privacy', Component: PrivacyPage },
      { path: '/privacy/v/:version', Component: PrivacyPage },
    ],
    { initialEntries: [url] },
  );
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<RouterProvider router={router} />));
  return host;
}

it('renders the current notice without being signed in: released (no draft banner), with version, effective date and controller', async () => {
  expect(useAuthStore.getState().principal).toBeNull();
  const host = await mount('/privacy');
  expect(host.querySelector('h1')?.textContent).toBe('KVKK Aydınlatma Metni');
  expect(host.querySelector('[lang="tr"]')).not.toBeNull();
  // The title is the first element. The shipped text is released (2026-12-20), so there is no draft banner.
  expect(host.querySelector('main :is(h1, h2, p, ul, [role])')?.tagName).toBe('H1');
  expect(host.textContent).not.toContain('Taslak — avukat onayı bekleniyor');
  expect(host.textContent).toContain('Sürüm 1');
  expect(host.textContent).toContain('Yürürlük tarihi: 20 Aralık 2026');
  expect(host.textContent).toContain('Veri sorumlusu: Ulaş Çete');
  expect(host.textContent).not.toContain('[YÜRÜRLÜK TARİHİ]');
  expect(host.textContent).not.toContain('[VERİ SORUMLUSU AD SOYAD]');
  expect(host.textContent).toContain('3. Verilerini kimler görür');
  expect(host.querySelectorAll('li').length).toBeGreaterThan(20);
});

it('serves a specific version at /privacy/v/:version', async () => {
  const host = await mount('/privacy/v/1');
  expect(host.querySelector('h1')?.textContent).toBe('KVKK Aydınlatma Metni');
  expect(host.textContent).toContain('Sürüm 1');
});

it.each(['/privacy/v/99', '/privacy/v/abc', '/privacy/v/1.5'])(
  'shows a not-found message for %s',
  async (url) => {
    const host = await mount(url);
    expect(host.textContent).toContain('Bu sürüm bulunamadı');
    expect(host.textContent).not.toContain('KVKK Aydınlatma Metni');
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/privacy');
  },
);

it('falls back to the Turkish text for a locale that has none and says so', async () => {
  const host = await mount('/privacy?locale=en');
  expect(host.querySelector('h1')?.textContent).toBe('KVKK Aydınlatma Metni');
  expect(host.textContent).toContain('yalnızca Türkçe');
});
