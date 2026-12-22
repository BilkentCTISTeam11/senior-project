// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type i18n as I18n } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiClient from '../../api/client';
import type * as AuthApi from '../../auth/auth.api';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import { testI18n } from '../../test-i18n';
import { AdminProfilePage } from './AdminProfilePage';

const mocks = vi.hoisted(() => ({ api: vi.fn(), embedded: false, accountLocale: 'tr', areas: ['content', 'audit'] }));
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: mocks.api }));
vi.mock('../../embed/host', () => ({ isEmbedded: () => mocks.embedded }));
// M3: the session list has its own test (auth/SessionsList.test.tsx) and its own request.
vi.mock('../../auth/SessionsList', () => ({ SessionsList: () => null }));
vi.mock('../../admin/access.api', () => ({
  useAdminMe: () => ({ data: { id: 'a1', name: 'Ada Admin', role: 'CONTENT_EDITOR', areas: mocks.areas, readOnly: false } }),
}));
vi.mock('../../auth/auth.api', async (original) => ({
  ...(await original<typeof AuthApi>()),
  useMe: () => ({ data: { name: 'Ada Admin', email: 'ada@test.local', locale: mocks.accountLocale } }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
let i18n: I18n;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const radio = (code: 'tr' | 'en') => container.querySelector<HTMLInputElement>(`input[type="radio"][value="${code}"]`)!;
const heading = () => container.querySelector('h1')!.textContent;

async function mount(lng: 'tr' | 'en' = 'tr') {
  i18n = await testI18n(lng);
  container = document.createElement('div');
  document.body.appendChild(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  act(() => {
    root = createRoot(container);
    root.render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={['/admin/account']}>
            <AdminProfilePage />
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    );
  });
  await settle();
}

beforeEach(() => {
  mocks.embedded = false;
  mocks.accountLocale = 'tr';
  mocks.areas = ['content', 'audit'];
  mocks.api.mockReset().mockImplementation(async (_url: string, init?: { body?: { locale?: string } }) => ({ name: 'Ada Admin', email: 'ada@test.local', locale: init?.body?.locale }));
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
});

describe('AdminProfilePage', () => {
  it('shows the account, the current language and the password link', async () => {
    await mount();
    expect(heading()).toBe(tr.admin.profile.title);
    expect(container.textContent).toContain('Ada Admin');
    expect(container.textContent).toContain('ada@test.local');
    expect(container.textContent).toContain(tr.admin.roles.CONTENT_EDITOR);
    expect(radio('tr').checked).toBe(true);
    expect(radio('en').checked).toBe(false);
    expect(container.querySelector('a[href="/admin/account/password"]')).not.toBeNull();
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it('switches the whole interface to English at once and saves the choice on the account', async () => {
    await mount();
    await act(async () => { radio('en').click(); });
    await settle();
    expect(i18n.resolvedLanguage).toBe('en');
    expect(heading()).toBe(en.admin.profile.title);
    expect(radio('en').checked).toBe(true);
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(mocks.api).toHaveBeenCalledWith('/users/me', { method: 'PATCH', body: { locale: 'en' } });
    expect(container.querySelector('[role="status"]')?.textContent).toBe(en.admin.profile.saved);
  });

  it('switches back to Turkish', async () => {
    mocks.accountLocale = 'en';
    await mount('en');
    await act(async () => { radio('tr').click(); });
    await settle();
    expect(heading()).toBe(tr.admin.profile.title);
    expect(mocks.api).toHaveBeenCalledWith('/users/me', { method: 'PATCH', body: { locale: 'tr' } });
  });

  it('keeps the language in the browser and says so when the account cannot be saved', async () => {
    mocks.api.mockRejectedValue(new Error('offline'));
    await mount();
    await act(async () => { radio('en').click(); });
    await settle();
    expect(heading()).toBe(en.admin.profile.title);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(en.admin.profile.saveFailed);
  });

  it('offers the profile in the Ayarlar sub-navigation to a role without the settings area', async () => {
    await mount();
    const links = Array.from(container.querySelectorAll('nav a')).map((a) => a.getAttribute('href'));
    expect(links).toEqual(['/admin/account']);
  });

  it('leaves the language to the host inside the mobile app', async () => {
    mocks.embedded = true;
    await mount();
    expect(container.querySelector('input[type="radio"]')).toBeNull();
    expect(container.textContent).toContain(tr.admin.profile.embeddedHint);
  });
});
