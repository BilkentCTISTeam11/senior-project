// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { expect, it, vi } from 'vitest';
import { RoomsPage } from './RoomsPage';
vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { onboardingSeen: true, entitlements: {} } }) }));
vi.mock('../editor/editor.api', () => ({ fetchProductsBatch: async () => [{ name: 'Chair' }] }));
vi.mock('react-i18next', async (importOriginal) => ({ ...await importOriginal<typeof ReactI18next>(), useTranslation: () => ({ t: (key: string, vars?: { name?: string }) => key === 'placement.choose' ? `Choose where to place ${vars?.name}` : key, i18n: {} }) }));
vi.mock('../rooms/homes.api', () => ({ useHomes: () => ({ data: undefined, isError: true }), useHome: () => ({ data: undefined }) }));
vi.mock('../rooms/rooms.api', () => ({
  useRooms: () => ({ data: [] }), useDesigns: () => ({ data: [] }),
  useCreateDesign: () => ({}), useUpdateRoom: () => ({}), useRenameDesign: () => ({}),
  useDuplicateDesign: () => ({}), useDeleteRoom: () => ({}), useDeleteDesign: () => ({}),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it.each(['query', 'state'])('shows the product banner and preserves intent in the create-room link (%s)', async (source) => {
  const id = '0192f0a1-7c3e-7000-8000-000000000000';
  const router = createMemoryRouter([{ path: '/rooms', element: <RoomsPage /> }], { initialEntries: [{ pathname: '/rooms', search: source === 'query' ? `?place=${id}` : '', state: source === 'state' ? { placeProductId: id } : null }] });
  const element = document.createElement('div'); document.body.appendChild(element); const root = createRoot(element);
  await act(async () => { root.render(<RouterProvider router={router} />); });
  expect(element.textContent).toContain('Choose where to place Chair');
  expect([...element.querySelectorAll('a')].every((link) => link.getAttribute('href') === `/rooms/new?place=${id}`)).toBe(true);
  await act(async () => { element.querySelector('button')!.click(); });
  expect(element.textContent).not.toContain('Choose where to place');
  expect(router.state.location.state).toBeNull();
  act(() => root.unmount()); element.remove();
});
