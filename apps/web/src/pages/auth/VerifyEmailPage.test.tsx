// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import { testI18n } from '../../test-i18n';
import { VerifyEmailPage } from './VerifyEmailPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
}));
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<object>();
  return { ...actual, api: mocks.api };
});

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
  mocks.api.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
  host.remove();
});

async function mount(path: string, strict = true) {
  const i18n = await testI18n('tr');
  const router = createMemoryRouter([{ path: '/verify-email', Component: VerifyEmailPage }], {
    initialEntries: [path],
  });
  const tree = (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>
  );
  await act(async () => root.render(strict ? <StrictMode>{tree}</StrictMode> : tree));
  return router;
}

it('verifies a one-time token only once even under React StrictMode', async () => {
  let consumed = false;
  mocks.api.mockImplementation(async (path: string, options?: { body?: { token?: string } }) => {
    expect(path).toBe('/auth/verify-email');
    expect(options?.body?.token).toBe('one-time-token');
    if (consumed) {
      throw new ApiError({ statusCode: 400, code: 'TOKEN_INVALID', message: 'Invalid or expired' });
    }
    consumed = true;
    return undefined;
  });

  await mount('/verify-email?token=one-time-token', true);
  await vi.waitFor(() => {
    expect(host.querySelector('[role="status"]')?.textContent).toContain('doğrulandı');
  });
  expect(mocks.api).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('shows the invalid-link alert without calling the API when token is absent', async () => {
  await mount('/verify-email', true);
  await act(async () => {});
  expect(mocks.api).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
});

it('clears stale verification state when the token query parameter is removed while mounted', async () => {
  mocks.api.mockResolvedValue(undefined);
  const router = await mount('/verify-email?token=tok-1', false);
  await vi.waitFor(() => {
    expect(host.querySelector('[role="status"]')?.textContent).toContain('doğrulandı');
  });

  await act(async () => {
    await router.navigate('/verify-email');
  });
  expect(host.querySelector('[role="status"]')).toBeNull();
  expect(host.querySelector('[role="alert"]')).not.toBeNull();

  await act(async () => {
    await router.navigate('/verify-email?token=tok-1');
  });
  await vi.waitFor(() => {
    expect(mocks.api).toHaveBeenCalledTimes(2);
  });
  expect(host.querySelector('[role="status"]')?.textContent).toContain('doğrulandı');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
