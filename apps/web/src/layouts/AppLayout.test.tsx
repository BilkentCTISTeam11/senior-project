// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { expect, it, vi } from 'vitest';
import { AppLayout } from './AppLayout';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../auth/auth.store', () => ({ useIsAuthenticated: () => true }));
vi.mock('../messaging/messaging.api', () => ({ useUnreadCount: () => ({ data: { unread: 0 } }) }));
vi.mock('../components/LocationPicker', () => ({ LocationPicker: () => null }));
vi.mock('../components/ProfileMenu', () => ({ ProfileMenu: () => null }));
vi.mock('../components/catalog/SearchBar', () => ({ SearchBar: () => null }));
vi.mock('../components/ui/Toast', () => ({ ToastViewport: () => null }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it('exposes labelled desktop and mobile store links', async () => {
  const router = createMemoryRouter(
    [{ path: '/', element: <AppLayout />, children: [{ index: true, element: <p>discover</p> }] }],
    { initialEntries: ['/'] },
  );
  const element = document.createElement('div');
  document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => root.render(<RouterProvider router={router} />));
  const links = [...element.querySelectorAll<HTMLAnchorElement>('a[href="/map"]')];
  expect(links).toHaveLength(2);
  expect(links.some((link) => link.textContent?.includes('nav.stores'))).toBe(true);
  expect(links.some((link) => link.getAttribute('aria-label') === 'nav.stores')).toBe(true);
  act(() => root.unmount());
  element.remove();
});
