// @vitest-environment jsdom
// Phase P6 (subdomains-partner-admin.md 2.4): where the console's sign-out button leads, per surface.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { AdminLayout } from './AdminLayout';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../embed/host', () => ({ isEmbedded: () => false }));
vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { name: 'QA' } }), useLogout: () => ({ isPending: false, mutateAsync: () => Promise.resolve() }) }));
vi.mock('../auth/auth.store', () => ({ usePrincipal: () => ({ email: 'qa@test.local' }) }));
vi.mock('../admin/components/AdminPage', () => ({ AdminBottomNav: () => <nav aria-label="admin nav" /> }));

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
  vi.unstubAllEnvs();
});

async function signOutFrom(hosts: string | undefined) {
  if (hosts !== undefined) vi.stubEnv('VITE_SURFACE_HOSTS', hosts);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const router = createMemoryRouter(
    [
      { path: '/admin', element: <AdminLayout />, children: [{ index: true, element: <p>console</p> }] },
      { path: '/', element: <p>home</p> },
      { path: '/login', element: <p>login</p> },
    ],
    { initialEntries: ['/admin'] },
  );
  act(() => {
    root = createRoot(container);
    root.render(<RouterProvider router={router} />);
  });
  await act(async () => container.querySelector<HTMLButtonElement>('header button[aria-label]')!.click());
  await act(async () => {});
  return router.state.location.pathname;
}

it('flag unset: to `/`, as before', async () => {
  expect(await signOutFrom(undefined)).toBe('/');
});

it('a host the map does not list as admin (jsdom is on localhost): to `/`', async () => {
  expect(await signOutFrom('admin=admin.renoda.app;default=all')).toBe('/');
});

it('the admin host: to its own sign-in page (it has no storefront)', async () => {
  expect(await signOutFrom('admin=localhost')).toBe('/login');
});
