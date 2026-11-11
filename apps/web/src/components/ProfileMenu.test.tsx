// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProfileMenu } from './ProfileMenu';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({
  principal: { email: 'arda@example.com' } as { email: string } | null,
  logout: vi.fn(() => Promise.resolve()),
}));
vi.mock('../auth/auth.store', () => ({ usePrincipal: () => mocks.principal }));
vi.mock('../auth/auth.api', () => ({
  useMe: () => ({ data: mocks.principal ? { name: 'Arda Duyar' } : undefined }),
  useLogout: () => ({ isPending: false, mutateAsync: mocks.logout }),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

/** jsdom has no PointerEvent; React only reads `pointerType` from it here. */
class FakePointerEvent extends MouseEvent {
  pointerType: string;
  constructor(type: string, init: MouseEventInit & { pointerType?: string }) {
    super(type, init);
    this.pointerType = init.pointerType ?? '';
  }
}

let host: HTMLDivElement;
let root: Root;
let router: ReturnType<typeof createMemoryRouter>;
const menu = () => host.querySelector<HTMLElement>('[role="menu"]')!;
const wrapper = () => host.querySelector<HTMLElement>('[data-profile-menu]')!;
const pointer = (type: 'pointerover' | 'pointerout', target: Element, related?: Element) =>
  act(() => {
    target.dispatchEvent(
      new FakePointerEvent(type, {
        bubbles: true,
        pointerType: 'mouse',
        relatedTarget: related ?? null,
      }),
    );
  });

async function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  router = createMemoryRouter([{ path: '*', element: <ProfileMenu pillClassName="pill" /> }], {
    initialEntries: ['/'],
  });
  await act(async () => root.render(<RouterProvider router={router} />));
}
beforeEach(() => {
  vi.useFakeTimers();
  mocks.principal = { email: 'arda@example.com' };
  mocks.logout.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

it('slides the account menu open on hover and closes it a moment after the pointer leaves', async () => {
  await mount();
  expect(menu().getAttribute('aria-hidden')).toBe('true');
  pointer('pointerover', wrapper().querySelector('a')!, document.body);
  expect(menu().getAttribute('aria-hidden')).toBe('false');
  expect(menu().textContent).toContain('Arda Duyar');
  expect(menu().textContent).toContain('arda@example.com');
  const links = [...menu().querySelectorAll('a')].map((a) => a.getAttribute('href'));
  expect(links).toEqual([
    '/profile',
    '/rooms',
    '/favorites',
    '/messages',
    '/notifications',
    '/plans',
    '/settings',
    '/support',
  ]);
  pointer('pointerout', wrapper(), document.body);
  expect(menu().getAttribute('aria-hidden')).toBe('false');
  act(() => vi.advanceTimersByTime(250));
  expect(menu().getAttribute('aria-hidden')).toBe('true');
});

it('opens on keyboard focus and closes on Escape', async () => {
  await mount();
  act(() => wrapper().querySelector<HTMLAnchorElement>('a')!.focus());
  expect(menu().getAttribute('aria-hidden')).toBe('false');
  act(() =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    ),
  );
  expect(menu().getAttribute('aria-hidden')).toBe('true');
});

it('signs out from the menu and goes home', async () => {
  await mount();
  await act(async () => {
    await router.navigate('/rooms');
  });
  pointer('pointerover', wrapper().querySelector('a')!, document.body);
  await act(async () => [...menu().querySelectorAll('button')].at(-1)!.click());
  expect(mocks.logout).toHaveBeenCalled();
  expect(router.state.location.pathname).toBe('/');
});

it('offers sign in and create account to a guest', async () => {
  mocks.principal = null;
  await mount();
  expect(wrapper().querySelector('a')!.textContent).toBe('auth.signIn');
  const links = [...menu().querySelectorAll('a')].map((a) => a.getAttribute('href'));
  expect(links).toEqual(['/login', '/register']);
});
