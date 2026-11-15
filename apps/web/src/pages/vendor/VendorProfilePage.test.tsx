// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type i18n as I18n } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiClient from '../../api/client';
import type * as AuthApi from '../../auth/auth.api';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import { testI18n } from '../../test-i18n';
import { accessFor, VendorAccessProvider } from '../../vendor/access';
import type { VendorMe } from '../../vendor/vendor.api';
import { VendorProfilePage } from './VendorProfilePage';

const mocks = vi.hoisted(() => ({ api: vi.fn(), embedded: false, accountLocale: 'tr' }));
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: mocks.api }));
vi.mock('../../embed/host', () => ({ isEmbedded: () => mocks.embedded }));
vi.mock('../../auth/auth.api', async (original) => ({
  ...(await original<typeof AuthApi>()),
  useMe: () => ({ data: { name: 'Vera Vendor', email: 'vera@test.local', locale: mocks.accountLocale } }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
let i18n: I18n;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const radio = (code: 'tr' | 'en') => container.querySelector<HTMLInputElement>(`input[type="radio"][value="${code}"]`)!;
const heading = () => container.querySelector('h1')!.textContent;

function vendor(status: VendorMe['status'], memberRole: VendorMe['memberRole'] = 'OWNER'): VendorMe {
  return { id: 'v1', companyName: 'Vera Mobilya', slug: 'vera', status, memberRole, decisionReason: null, decidedAt: null } as VendorMe;
}

async function mount(lng: 'tr' | 'en' = 'tr', me: VendorMe = vendor('PENDING')) {
  i18n = await testI18n(lng);
  container = document.createElement('div');
  document.body.appendChild(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const router = createMemoryRouter(
    [{ path: '/vendor/profile', element: <VendorAccessProvider vendor={me}><VendorProfilePage /></VendorAccessProvider> }],
    { initialEntries: ['/vendor/profile'] },
  );
  act(() => {
    root = createRoot(container);
    root.render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
  });
  await settle();
}

beforeEach(() => {
  mocks.embedded = false;
  mocks.accountLocale = 'tr';
  mocks.api.mockReset().mockImplementation(async (_url: string, init?: { body?: { locale?: string } }) => ({ name: 'Vera Vendor', email: 'vera@test.local', locale: init?.body?.locale }));
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
});

describe('VendorProfilePage', () => {
  it('shows the account, the store role, the current language and the password link for a store awaiting approval', async () => {
    expect(accessFor(vendor('PENDING')).canPublish).toBe(false);
    await mount();
    expect(heading()).toBe(tr.vendorProfile.title);
    expect(container.textContent).toContain('Vera Vendor');
    expect(container.textContent).toContain('vera@test.local');
    expect(container.textContent).toContain('Vera Mobilya');
    expect(container.textContent).toContain(tr.vendorTeam.owner);
    expect(radio('tr').checked).toBe(true);
    expect(radio('en').checked).toBe(false);
    expect(container.querySelector('a[href="/vendor/settings/password"]')).not.toBeNull();
    expect(container.querySelector('a[href="/vendor/settings"]')).not.toBeNull();
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it('names an invited member as a member', async () => {
    await mount('tr', vendor('APPROVED', 'MEMBER'));
    expect(container.textContent).toContain(tr.vendorTeam.member);
  });

  it('switches the whole interface to English at once and saves the choice on the account', async () => {
    await mount();
    await act(async () => { radio('en').click(); });
    await settle();
    expect(i18n.resolvedLanguage).toBe('en');
    expect(heading()).toBe(en.vendorProfile.title);
    expect(radio('en').checked).toBe(true);
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(mocks.api).toHaveBeenCalledWith('/users/me', { method: 'PATCH', body: { locale: 'en' } });
    expect(container.querySelector('[role="status"]')?.textContent).toBe(en.vendorProfile.saved);
  });

  it('switches back to Turkish', async () => {
    mocks.accountLocale = 'en';
    await mount('en');
    await act(async () => { radio('tr').click(); });
    await settle();
    expect(heading()).toBe(tr.vendorProfile.title);
    expect(mocks.api).toHaveBeenCalledWith('/users/me', { method: 'PATCH', body: { locale: 'tr' } });
  });

  it('does nothing when the browser and the account already use the chosen language', async () => {
    await mount();
    await act(async () => { radio('tr').click(); });
    await settle();
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it('keeps the language in the browser and says so when the account cannot be saved', async () => {
    mocks.api.mockRejectedValue(new Error('offline'));
    await mount();
    await act(async () => { radio('en').click(); });
    await settle();
    expect(heading()).toBe(en.vendorProfile.title);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(en.vendorProfile.saveFailed);
  });

  it('leaves the language to the host inside the mobile app', async () => {
    mocks.embedded = true;
    await mount();
    expect(container.querySelector('input[type="radio"]')).toBeNull();
    expect(container.textContent).toContain(tr.vendorProfile.embeddedHint);
  });
});
