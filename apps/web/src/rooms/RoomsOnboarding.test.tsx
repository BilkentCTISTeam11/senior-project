// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RoomNewPage } from '../pages/RoomNewPage';
import { RoomsPage } from '../pages/RoomsPage';
import { ONBOARDING_DISMISSED_KEY } from './RoomsOnboarding';

const state = vi.hoisted(() => ({ aiEnabled: false, onboardingSeen: false, fails: false, marked: 0 }));
vi.mock('../auth/auth.api', () => ({
  useMe: () => ({ data: { onboardingSeen: state.onboardingSeen, entitlements: { aiEnabled: state.aiEnabled } } }),
  useSetOnboardingSeen: () => ({ isPending: false, mutateAsync: async () => { if (state.fails) throw new Error('500'); state.marked += 1; } }),
}));
vi.mock('react-i18next', async (importOriginal) => ({ ...(await importOriginal<typeof ReactI18next>()), useTranslation: () => ({ t: (key: string) => key, i18n: {} }) }));
vi.mock('./ScanHandoff', () => ({ ScanHandoff: () => null }));
vi.mock('./homes.api', () => ({ useHomes: () => ({ data: undefined, isError: true }), useHome: () => ({ data: undefined }) }));
vi.mock('./rooms.api', () => ({
  useRooms: () => ({ data: [] }), useDesigns: () => ({ data: [] }),
  useCreateDesign: () => ({}), useUpdateRoom: () => ({}), useRenameDesign: () => ({}),
  useDuplicateDesign: () => ({}), useDeleteRoom: () => ({}), useDeleteDesign: () => ({}),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let element: HTMLElement;
let root: Root;
let router: ReturnType<typeof createMemoryRouter>;
async function render(entry: string | { pathname: string; state: unknown }) {
  router = createMemoryRouter(
    [{ path: '/rooms', element: <RoomsPage /> }, { path: '/rooms/new', element: <RoomNewPage /> }, { path: '*', element: <p>target</p> }],
    { initialEntries: [entry] },
  );
  element = document.createElement('div'); document.body.appendChild(element); root = createRoot(element);
  await act(async () => { root.render(<RouterProvider router={router} />); });
}
const press = (text: string) => act(async () => { [...element.querySelectorAll('button')].find((b) => b.textContent!.includes(text))!.click(); });
const at = () => router.state.location.pathname + router.state.location.search;

beforeEach(() => { sessionStorage.clear(); localStorage.clear(); Object.assign(state, { aiEnabled: false, onboardingSeen: false, fails: false, marked: 0 }); });
afterEach(() => { act(() => root.unmount()); element.remove(); });

it.each([
  ['/rooms', 'rooms.routes.configurator.title', '/rooms/new/configurator'],
  ['/rooms', 'rooms.routes.templates.title', '/rooms/new/templates'],
  ['/rooms/new', 'rooms.routes.configurator.title', '/rooms/new/configurator'],
  ['/rooms/new', 'rooms.routes.templates.title', '/rooms/new/templates'],
])('a card on %s (%s) marks the introduction seen and goes straight there', async (from, card, to) => {
  await render(from);
  await press(card);
  expect(at()).toBe(to);
  expect(state.marked).toBe(1);
  expect(sessionStorage.getItem(ONBOARDING_DISMISSED_KEY)).toBe('true');
});

it('keeps a placement hand-off on the cards of /rooms/new', async () => {
  const id = '0192f0a1-7c3e-7000-8000-000000000000';
  state.aiEnabled = true;
  await render(`/rooms/new?place=${id}`);
  await press('rooms.routes.ai.title');
  expect(at()).toBe(`/rooms/new/configurator?place=${id}&ai=1`);
});

it('offers the AI card only to an entitled user', async () => {
  await render('/rooms');
  expect(element.textContent).not.toContain('rooms.routes.ai.title');
});

it('skip on /rooms shows My Rooms', async () => {
  await render('/rooms');
  await press('rooms.onboarding.skip');
  expect(at()).toBe('/rooms');
  expect(state.marked).toBe(1);
  expect(element.textContent).toContain('rooms.list.empty');
});

it('skip on a reopened introduction stays on /rooms/new without it', async () => {
  state.onboardingSeen = true;
  await render({ pathname: '/rooms/new', state: { showOnboarding: true } });
  await press('rooms.onboarding.skip');
  expect(at()).toBe('/rooms/new');
  expect(element.textContent).toContain('rooms.new.heading');
  expect(element.textContent).not.toContain('rooms.onboarding.title');
});

it('a failed mark stays on the introduction with an error', async () => {
  state.fails = true;
  await render('/rooms');
  await press('rooms.routes.templates.title');
  expect(at()).toBe('/rooms');
  expect(element.querySelector('[role="alert"]')!.textContent).toContain('common.error');
});
