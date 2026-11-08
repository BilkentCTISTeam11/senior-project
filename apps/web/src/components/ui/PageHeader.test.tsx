// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import { PageHeader } from './PageHeader';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(() => window.history.replaceState(null, ''));

async function mount(back: boolean | string, historyIdx: number | null) {
  window.history.replaceState(historyIdx === null ? null : { idx: historyIdx }, '');
  const router = createMemoryRouter(
    [
      { path: '/prev', element: <p>prev</p> },
      { path: '/credits', element: <PageHeader title="T" back={back} /> },
      { path: '/profile', element: <p>profile</p> },
      { path: '/', element: <p>home</p> },
    ],
    { initialEntries: ['/prev', '/credits'], initialIndex: 1 },
  );
  const element = document.createElement('div');
  document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => {
    root.render(<RouterProvider router={router} />);
  });
  const click = async () =>
    act(async () => {
      element.querySelector<HTMLButtonElement>('button[aria-label="common.back"]')!.click();
    });
  return {
    router,
    click,
    cleanup: () => {
      act(() => root.unmount());
      element.remove();
    },
  };
}

it('goes back in history when there is an earlier app entry', async () => {
  const { router, click, cleanup } = await mount('/profile', 1);
  await click();
  expect(router.state.location.pathname).toBe('/prev');
  cleanup();
});

it('falls back to the back path in a fresh tab (no history entry)', async () => {
  const { router, click, cleanup } = await mount('/profile', 0);
  await click();
  expect(router.state.location.pathname).toBe('/profile');
  cleanup();
});

it('falls back to home when back is true and there is no history entry', async () => {
  const { router, click, cleanup } = await mount(true, null);
  await click();
  expect(router.state.location.pathname).toBe('/');
  cleanup();
});

it('renders an optional subtitle and visible back label', async () => {
  window.history.replaceState({ idx: 0 }, '');
  const router = createMemoryRouter(
    [
      {
        path: '/credits',
        element: (
          <PageHeader title="Stores" subtitle="Türkiye · 2" subtitleLive back backLabel="Back" />
        ),
      },
    ],
    { initialEntries: ['/credits'] },
  );
  const element = document.createElement('div');
  document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => root.render(<RouterProvider router={router} />));
  expect(element.querySelector('h1')?.textContent).toBe('Stores');
  expect(element.textContent).toContain('Türkiye · 2');
  expect(element.querySelector('[role="status"]')?.getAttribute('aria-live')).toBe('polite');
  expect(element.querySelector('button')?.textContent).toContain('Back');
  act(() => root.unmount());
  element.remove();
});
