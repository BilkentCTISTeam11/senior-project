// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { ResendVerificationNotice } from './ResendVerificationNotice';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  api: mocks.api,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { seconds?: number }) => (values?.seconds !== undefined ? `${key}:${values.seconds}` : key),
  }),
}));

let host: HTMLDivElement;
let root: Root;

const button = () => host.querySelector('button')!;
const message = () => host.querySelector('[role="alert"] p[role], [role="status"] p[role]')?.textContent ?? null;
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  mocks.api.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  act(() => root.render(<QueryClientProvider client={client}><ResendVerificationNotice /></QueryClientProvider>));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

it('shows the pending notice with a resend button', () => {
  expect(host.textContent).toContain('profile.verifyPending');
  expect(button().textContent).toBe('profile.resendVerification');
  expect(button().disabled).toBe(false);
});

it('posts to the resend endpoint, confirms, and holds the button for a minute', async () => {
  mocks.api.mockResolvedValue(undefined);
  act(() => button().click());
  await flush();
  expect(mocks.api).toHaveBeenCalledTimes(1);
  expect(mocks.api).toHaveBeenCalledWith('/auth/resend-verification', { method: 'POST' });
  expect(message()).toBe('profile.verificationResent');
  expect(button().disabled).toBe(true);
  expect(button().textContent).toBe('profile.resendIn:60');

  act(() => button().click());
  expect(mocks.api).toHaveBeenCalledTimes(1);

  await act(async () => { vi.advanceTimersByTime(30_000); });
  expect(button().textContent).toBe('profile.resendIn:30');
  await act(async () => { vi.advanceTimersByTime(31_000); });
  expect(button().disabled).toBe(false);
  expect(button().textContent).toBe('profile.resendVerification');

  act(() => button().click());
  await flush();
  expect(mocks.api).toHaveBeenCalledTimes(2);
});

it('tells a throttled person to wait', async () => {
  mocks.api.mockRejectedValue(new ApiError({ statusCode: 429, code: 'THROTTLED', message: 'Throttled' }));
  act(() => button().click());
  await flush();
  expect(message()).toBe('profile.verificationThrottled');
});

it('shows the generic error for any other failure', async () => {
  mocks.api.mockRejectedValue(new ApiError({ statusCode: 500, code: 'INTERNAL', message: 'Boom' }));
  act(() => button().click());
  await flush();
  expect(message()).toBe('common.error');
});
