// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '../auth/auth.store';
import { testI18n } from '../test-i18n';
import { CheckoutSafetyNotice } from './CheckoutSafetyNotice';

const request = vi.hoisted(() => vi.fn());
vi.mock('../api/client', () => ({ api: request }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
const path = '/commerce/checkout-readiness';

beforeEach(() => {
  container = document.createElement('div');
  root = createRoot(container);
  client = new QueryClient();
  request.mockReset();
  useAuthStore.setState({ principal: null });
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  useAuthStore.setState({ principal: null });
});

async function render() {
  const i18n = await testI18n('en');
  await act(async () => root.render(<I18nextProvider i18n={i18n}>
    <QueryClientProvider client={client}><CheckoutSafetyNotice /></QueryClientProvider>
  </I18nextProvider>));
}

function buyer(id: string) {
  return { id, email: 'fixture@example.test', role: 'END_USER' } as const;
}

it('hides a ready notice on a failed refresh and scopes readiness to the current buyer', async () => {
  request.mockResolvedValueOnce({ ready: true }).mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValueOnce({ ready: false });
  useAuthStore.setState({ principal: buyer('buyer-one') });
  await render();
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(container.textContent).toContain('Use Renoda checkout');
  });
  await act(async () => client.invalidateQueries({ queryKey: ['buyer-commerce', 'buyer-one', path] }));
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(container.textContent).toBe('');
  });
  await act(async () => useAuthStore.setState({ principal: buyer('buyer-two') }));
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  expect(request.mock.calls.map(([url, options]) => [url, options.principalScope.id])).toEqual([
    [path, 'buyer-one'], [path, 'buyer-one'], [path, 'buyer-two'],
  ]);
  expect(container.textContent).toBe('');
});

it('never queries checkout readiness for anonymous visitors or vendor accounts', async () => {
  await render();
  expect(request).not.toHaveBeenCalled();
  await act(async () => useAuthStore.setState({
    principal: { id: 'seller', email: 'fixture@example.test', role: 'VENDOR_USER' },
  }));
  expect(request).not.toHaveBeenCalled();
  expect(container.textContent).toBe('');
});
