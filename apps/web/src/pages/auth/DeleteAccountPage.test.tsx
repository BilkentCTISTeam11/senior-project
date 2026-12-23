// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../auth/auth.store';
import i18n from '../../i18n';
import { addToSampleList, readSampleList } from '../../projects/sampleList.store';
import { readRoomDraft, writeRoomDraft } from '../../rooms/roomDraft';
import { AccountDeletedPage, DeleteAccountPage } from './DeleteAccountPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  useAuthStore.getState().clear();
});

const token = (() => {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${b64({ alg: 'none' })}.${b64({ sub: 'u1', email: 'a@b.c', role: 'END_USER', exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
})();

async function mount(responses: Response[], language = 'tr') {
  await i18n.changeLanguage(language);
  const fetcher = vi.fn();
  for (const r of responses) fetcher.mockResolvedValueOnce(r);
  vi.stubGlobal('fetch', fetcher);
  useAuthStore.getState().setTokens({ accessToken: token });
  const router = createMemoryRouter(
    [
      { path: '/settings', element: <p>settings</p> },
      { path: '/settings/delete-account', element: <DeleteAccountPage /> },
      { path: '/account-deleted', element: <AccountDeletedPage /> },
    ],
    { initialEntries: ['/settings/delete-account'] },
  );
  const container = document.createElement('div');
  document.body.append(container);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => {
    root = createRoot(container);
    root.render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  });
  return { container, fetcher, router };
}

// React tracks the input value itself, so a test has to go through the native setter to fire a change event.
function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const click = (el: Element) => act(() => (el as HTMLElement).click());
const submit = (c: HTMLElement) => c.querySelector<HTMLButtonElement>('button[type="submit"]')!;

it('is accessible: a named form, a labelled password field, a labelled checkbox, and a submit that stays off until both are given', async () => {
  const { container } = await mount([]);
  const form = container.querySelector('form')!;
  expect(container.querySelector(`#${form.getAttribute('aria-labelledby')}`)?.textContent).toBe('Hesabı sil');
  const password = container.querySelector<HTMLInputElement>('input[type="password"]')!;
  expect(container.querySelector(`label[for="${password.id}"]`)?.textContent).toBe('Onaylamak için şifreni gir');
  expect(password.autocomplete).toBe('current-password');
  const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(checkbox.closest('label')?.textContent).toContain('kalıcı olarak silineceğini');
  expect(container.textContent).toContain('30 gün');
  expect(submit(container).disabled).toBe(true);
  type(password, 'secret-pass');
  expect(submit(container).disabled).toBe(true);
  click(checkbox);
  expect(submit(container).disabled).toBe(false);
});

it('sends the password, ends the session and lands on the confirmation page', async () => {
  addToSampleList('u1', 'p1', [{ productId: 'a', variantId: null, productName: 'Kumaş', variantName: null }]);
  writeRoomDraft('u1', { mode: 'quick', name: 'Salon', ceilingCm: '270', widthCm: '420', depthCm: '360', quickOpenings: [], points: [], closed: false, freeformOpenings: [], structures: null });
  const { container, fetcher, router } = await mount([new Response(JSON.stringify({ status: 'scheduled', hardDeleteAt: '2026-12-10T00:00:00.000Z', purge: 'done' }), { status: 202 })]);
  type(container.querySelector<HTMLInputElement>('input[type="password"]')!, 'secret-pass');
  click(container.querySelector('input[type="checkbox"]')!);
  await act(async () => {
    submit(container).click();
  });
  await vi.waitFor(() => expect(router.state.location.pathname).toBe('/account-deleted'));
  expect(readRoomDraft('u1')).toBeNull(); // GENEL-02
  expect(readSampleList('u1', 'p1')).toEqual([]); // PRO-V1-25
  const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
  expect(url).toBe('/api/v1/users/me/delete');
  expect(init.method).toBe('POST');
  expect(JSON.parse(init.body as string)).toEqual({ password: 'secret-pass' });
  expect(useAuthStore.getState().accessToken).toBeNull();
  expect(container.textContent).toContain('Hesabın silindi');
});

it('shows the wrong-password message in English and keeps the session', async () => {
  const { container, router } = await mount(
    [new Response(JSON.stringify({ statusCode: 400, code: 'PASSWORD_INCORRECT', message: 'Password is incorrect.' }), { status: 400 })],
    'en',
  );
  type(container.querySelector<HTMLInputElement>('input[type="password"]')!, 'nope');
  click(container.querySelector('input[type="checkbox"]')!);
  await act(async () => {
    submit(container).click();
  });
  await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toBe('The password is incorrect.'));
  expect(router.state.location.pathname).toBe('/settings/delete-account');
  expect(useAuthStore.getState().accessToken).toBe(token);
});
