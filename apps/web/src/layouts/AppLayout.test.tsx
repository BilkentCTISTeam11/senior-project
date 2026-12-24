// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useLocationStore } from '../geo/location.store';
import { AppLayout } from './AppLayout';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../auth/auth.store', () => ({ useIsAuthenticated: () => true }));
vi.mock('../messaging/messaging.api', () => ({ useUnreadCount: () => ({ data: { unread: 0 } }) }));
vi.mock('../components/LocationPicker', () => ({ LocationPicker: () => null }));
vi.mock('../components/ProfileMenu', () => ({ ProfileMenu: () => null }));
vi.mock('../components/catalog/SearchBar', () => ({ SearchBar: () => null }));
vi.mock('../components/ui/Toast', () => ({ ToastViewport: () => null }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { count?: number }) =>
      values?.count === undefined ? key : `${key}:${values.count}`,
  }),
}));
const stores = vi.hoisted(() => ({
  data: undefined as { city: string }[] | undefined,
  isError: false,
}));
vi.mock('../catalog/catalog.api', () => ({ useAllMapLocations: () => stores }));

let element: HTMLDivElement;
let root: Root;
beforeEach(() => {
  stores.data = [{ city: 'Ankara' }, { city: 'ankara' }, { city: 'İstanbul' }];
  stores.isError = false;
  useLocationStore.setState({ city: null, district: null, source: null });
});
afterEach(() => {
  act(() => root.unmount());
  element.remove();
});

async function mount() {
  const router = createMemoryRouter(
    [{ path: '/', element: <AppLayout />, children: [{ index: true, element: <p>discover</p> }] }],
    { initialEntries: ['/'] },
  );
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await act(async () => root.render(<RouterProvider router={router} />));
}
/** The desktop and the phone header links. */
const links = () => [...element.querySelectorAll<HTMLAnchorElement>('a[href^="/map"]')];
const names = () => links().map((link) => link.getAttribute('aria-label'));
const counts = () => links().map((link) => link.querySelector('[data-store-count]')?.textContent);

it('counts every store in both header links', async () => {
  await mount();
  expect(links().map((link) => link.getAttribute('href'))).toEqual(['/map', '/map']);
  expect(names()).toEqual(['nav.storesWithCount:3', 'nav.storesWithCount:3']);
  expect(counts()).toEqual(['3', '3']);
  expect(links()[0]!.textContent).toContain('nav.stores');
});

it('counts the chosen city and links to it when it has stores', async () => {
  useLocationStore.setState({ city: 'ANKARA', source: 'manual' });
  await mount();
  expect(links()[0]!.getAttribute('href')).toBe('/map?city=Ankara');
  expect(counts()).toEqual(['2', '2']);
});

it('counts every store when the chosen city has none', async () => {
  useLocationStore.setState({ city: 'İzmir', source: 'manual' });
  await mount();
  expect(links()[0]!.getAttribute('href')).toBe('/map');
  expect(counts()).toEqual(['3', '3']);
});

it.each([
  ['loading', undefined, false],
  ['failed', undefined, true],
  ['empty', [], false],
])('shows no count while the store list is %s', async (_state, data, isError) => {
  stores.data = data;
  stores.isError = isError;
  await mount();
  expect(names()).toEqual(['nav.stores', 'nav.stores']);
  expect(counts()).toEqual([undefined, undefined]);
});
