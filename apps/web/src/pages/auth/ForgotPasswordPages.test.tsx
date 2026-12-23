// @vitest-environment jsdom
// GENEL-01 (z8tj1j5qz5): the "check your e-mail" page has a way back to the sign-in, whether or not it knows the address.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import i18n from '../../i18n';
import { ForgotPasswordSentPage } from './ForgotPasswordPages';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
});

it.each([[{ email: 'a@b.c' }], [null]])('reset link sent (%j): back to the sign-in', async (state) => {
  await i18n.changeLanguage('tr');
  const router = createMemoryRouter([{ path: '/sent', element: <ForgotPasswordSentPage /> }], { initialEntries: [{ pathname: '/sent', state }] });
  const container = document.createElement('div');
  document.body.append(container);
  await act(async () => {
    root = createRoot(container);
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  });
  expect(container.querySelector('a[href="/login"]')?.textContent).toBe('Geri');
});
