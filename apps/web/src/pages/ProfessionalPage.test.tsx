// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import type { OwnProfessionalProfile } from '../professional/professional.api';
import { ProfessionalPage } from './ProfessionalPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({ api: vi.fn(), apiUpload: vi.fn(), usePrincipal: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api, apiUpload: mocks.apiUpload, isApiError: () => false }));
vi.mock('../auth/auth.store', () => ({ usePrincipal: mocks.usePrincipal, useAuthStore: () => true }));

const profile = (over: Partial<OwnProfessionalProfile> = {}): OwnProfessionalProfile => ({
  title: 'INTERIOR_ARCHITECT',
  officeName: 'Atölye Mimarlık',
  city: 'İzmir',
  registrationNo: 'IMO-1',
  websiteUrl: 'https://atolye.example',
  status: 'PENDING',
  verified: false,
  submittedAt: '2026-12-10T10:00:00.000Z',
  decidedAt: null,
  decisionReason: null,
  documents: [],
  maxDocuments: 3,
  editable: true,
  documentsEditable: true,
  ...over,
});

let host: HTMLDivElement;
let root: Root;
let current: OwnProfessionalProfile | null;

const render = async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/profile/professional']}>
          <Routes>
            <Route path="/profile/professional" element={<ProfessionalPage />} />
            <Route path="/profile" element={<p>profile-home</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await flush();
};
const flush = async () => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((r) => setTimeout(r, 0)));
};
const text = () => host.textContent ?? '';
const button = (label: string) => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;
const setValue = async (el: HTMLInputElement | HTMLSelectElement, value: string) => {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
};

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('en');
  current = null;
  mocks.usePrincipal.mockReturnValue({ id: 'u1', email: 'u@test.local', role: 'END_USER' });
  mocks.api.mockImplementation(async (path: string, options?: { method?: string; body?: Record<string, string> }) => {
    if (path === '/users/me/professional' && options?.method === 'PUT') {
      current = profile({ ...(options.body as Partial<OwnProfessionalProfile>) });
      return { profile: current };
    }
    if (path === '/users/me/professional' && options?.method === 'DELETE') {
      current = null;
      return undefined;
    }
    if (path === '/users/me/professional') return { profile: current };
    return {};
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('ProfessionalPage (PRO-V1-1)', () => {
  it('applies: the title is required, blank optional fields are sent as typed, the status turns pending', async () => {
    await render();
    expect(text()).toContain('You have not applied yet');
    const submit = button('Send application');
    expect(submit.disabled).toBe(true);
    await setValue(host.querySelector<HTMLSelectElement>('#pro-title')!, 'INTERIOR_DESIGNER');
    const office = Array.from(host.querySelectorAll('input')).find((i) => i.closest('div')?.textContent?.includes('Office or studio name'))!;
    await setValue(office, 'Stüdyo');
    expect(button('Send application').disabled).toBe(false);
    await act(async () => button('Send application').click());
    await flush();
    const put = mocks.api.mock.calls.find(([, o]) => o?.method === 'PUT');
    expect(put?.[0]).toBe('/users/me/professional');
    expect(put?.[1].body).toMatchObject({ title: 'INTERIOR_DESIGNER', officeName: 'Stüdyo' });
    expect(text()).toContain('Your application is under review');
    expect(text()).toContain('Documents');
  });

  it('a verified profile shows the badge, no form, and can be withdrawn after a confirmation', async () => {
    current = profile({ status: 'APPROVED', verified: true, editable: false, documentsEditable: false });
    await render();
    expect(text()).toContain('Verified professional');
    expect(host.querySelector('#pro-title')).toBeNull();
    expect(text()).toContain('deleted because a decision was made');
    await act(async () => button('Delete professional profile').click());
    expect(mocks.api.mock.calls.some(([, o]) => o?.method === 'DELETE')).toBe(false);
    await act(async () => button('Yes, delete').click());
    await flush();
    expect(mocks.api.mock.calls.some(([p, o]) => p === '/users/me/professional' && o?.method === 'DELETE')).toBe(true);
    expect(text()).toContain('You have not applied yet');
  });

  it('a rejection shows its reason and keeps the form filled for a re-application', async () => {
    current = profile({ status: 'REJECTED', decisionReason: 'Registration unreadable', registrationNo: null, documentsEditable: false });
    await render();
    expect(text()).toContain('was not approved');
    expect(text()).toContain('Registration unreadable');
    expect(host.querySelector<HTMLSelectElement>('#pro-title')!.value).toBe('INTERIOR_ARCHITECT');
    expect(button('Save details')).toBeTruthy();
    expect(text()).not.toContain('Verified professional');
  });

  it('is for customers only: a vendor account is sent back to the profile', async () => {
    mocks.usePrincipal.mockReturnValue({ id: 'v1', email: 'v@test.local', role: 'VENDOR_USER' });
    await render();
    expect(text()).toBe('profile-home');
  });
});
