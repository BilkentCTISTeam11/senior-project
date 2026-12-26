// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { RoomNewPage } from './RoomNewPage';

const me = vi.hoisted(() => ({ aiEnabled: true, onboardingSeen: true }));
vi.mock('../auth/auth.api', () => ({
  useMe: () => ({ data: { onboardingSeen: me.onboardingSeen, entitlements: { aiEnabled: me.aiEnabled } } }),
  useSetOnboardingSeen: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
const placeId = '0192f0a1-7c3e-7000-8000-000000000000';

async function mount(url: string, state?: unknown) {
  await i18n.changeLanguage('tr');
  const router = createMemoryRouter([{ path: '/rooms/new', element: <RoomNewPage /> }], {
    initialEntries: [{ pathname: url.split('?')[0], search: url.includes('?') ? `?${url.split('?')[1]}` : '', state }],
  });
  const container = document.createElement('div');
  document.body.append(container);
  await act(async () => {
    root = createRoot(container);
    root.render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
  });
  // Only the route cards: the scan hand-off (P3-2i) adds its own links further down the page.
  return [...container.querySelectorAll('a')].filter((link) => link.getAttribute('href')?.startsWith('/rooms/new')).map((link) => ({
    href: link.getAttribute('href'),
    text: link.textContent,
  }));
}

beforeEach(() => {
  me.aiEnabled = true;
  me.onboardingSeen = true;
  sessionStorage.clear();
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

it('offers a third "Yazarak oluştur" card that opens the configurator with the AI box focused', async () => {
  const links = await mount('/rooms/new');
  expect(links).toHaveLength(3);
  expect(links[0]!.href).toBe('/rooms/new/configurator');
  expect(links[1]!.href).toBe('/rooms/new/templates');
  expect(links[2]).toMatchObject({ href: '/rooms/new/configurator?ai=1' });
  expect(links[2]!.text).toContain('Yazarak oluştur');
});

it('keeps the place intent on every card, including the AI one', async () => {
  const links = await mount(`/rooms/new?place=${placeId}`);
  expect(links.map((link) => link.href)).toEqual([
    `/rooms/new/configurator?place=${placeId}`,
    `/rooms/new/templates?place=${placeId}`,
    `/rooms/new/configurator?place=${placeId}&ai=1`,
  ]);
});

it('MOD-9d: keeps a configurator compose draft next to the place intent on every card; without a place it is dropped', async () => {
  const links = await mount(`/rooms/new?place=${placeId}&compose=abc`);
  expect(links.map((link) => link.href)).toEqual([
    `/rooms/new/configurator?place=${placeId}&compose=abc`,
    `/rooms/new/templates?place=${placeId}&compose=abc`,
    `/rooms/new/configurator?place=${placeId}&compose=abc&ai=1`,
  ]);
  const bare = await mount('/rooms/new?compose=abc');
  expect(bare.map((link) => link.href)).toEqual(['/rooms/new/configurator', '/rooms/new/templates', '/rooms/new/configurator?ai=1']);
});

it('hides the AI card when the plan has no AI', async () => {
  me.aiEnabled = false;
  const links = await mount('/rooms/new');
  expect(links).toHaveLength(2);
});

it('still shows the introduction once to a new user', async () => {
  me.onboardingSeen = false;
  expect(await mount('/rooms/new')).toHaveLength(0);
  expect(document.body.textContent).toContain('Odanı tasarlamaya başla');
});

it('cannot be told to show the introduction again through router state', async () => {
  expect(await mount('/rooms/new', { showOnboarding: true })).toHaveLength(3);
});
