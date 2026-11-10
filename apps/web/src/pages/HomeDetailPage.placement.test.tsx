// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import type * as HomesApi from '../rooms/homes.api';
import { HomeDetailPage } from './HomeDetailPage';

const state = vi.hoisted(() => ({ home: undefined as unknown }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: {} }),
}));
vi.mock('../rooms/homes.api', async (importOriginal) => ({
  ...(await importOriginal<typeof HomesApi>()),
  useHome: () => ({ data: state.home, error: undefined, isError: false, isPending: false, refetch: vi.fn() }),
}));
vi.mock('../rooms/rooms.api', () => ({
  useDesigns: () => ({ data: [], isSuccess: true }),
  useCreateDesign: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateRoom: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock('../rooms/HomeDollhouse', () => ({ default: () => <div data-testid="dollhouse" /> }));
vi.mock('../rooms/HomeOverview', () => ({ default: () => <div data-testid="overview" /> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
const space = (id: string, x: number) => ({
  id, levelId: 'l1', kind: 'ROOM', roomType: 'LIVING', x, z: 0, rotationY: 0, elevation: 0, placed: true, scanPose: null,
  room: { id: `room-${id}`, name: id, ceilingHeight: 2.6, floorPolygon: square, invalid: false, openings: [], structureOpenings: [], structures: [] },
});
const flat = () => ({
  id: 'h1', name: 'Flat', customName: null, updatedAt: 'u1', createdAt: '',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }],
  spaces: [space('s-a', 0), space('s-b', 4.15)], connections: [],
});

async function render() {
  const router = createMemoryRouter([{ path: '/homes/:id', element: <HomeDetailPage /> }, { path: '/rooms', element: <p>rooms</p> }], { initialEntries: ['/homes/h1'] });
  const element = document.createElement('div');
  document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>); });
  await act(async () => { [...element.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) => b.textContent === 'homes.dollhouse.tabPlan')?.click(); });
  return { element, router, done: () => { act(() => root.unmount()); element.remove(); } };
}
const q = (el: Element, id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (el: Element | null | undefined) => { await act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };
const tab = (el: Element, label: string) => [...el.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) => b.textContent === label);

beforeEach(() => { state.home = flat(); });

it('"Yerleşimi düzenle" toggles the layout mode on the Plan tab and back with Vazgeç', async () => {
  const { element, done } = await render();
  expect(q(element, 'home-placement')).toBeNull();
  await click(q(element, 'home-placement-toggle'));
  expect(q(element, 'home-placement')).not.toBeNull();
  expect(q(element, 'home-placement-toggle')).toBeNull();
  expect(q(element, 'placement-banner')).not.toBeNull();
  await click(q(element, 'placement-cancel')); // nothing changed: leaves at once
  expect(q(element, 'home-placement')).toBeNull();
  expect(q(element, 'home-placement-toggle')).not.toBeNull();
  done();
});

it('with unsaved changes, leaving the Plan tab asks first; keeping the edit stays, discarding leaves the mode', async () => {
  const { element, done } = await render();
  await click(q(element, 'home-placement-toggle'));
  await click(element.querySelector('[data-space-id="s-b"]'));
  await act(async () => { element.querySelector('[data-space-id="s-b"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })); });
  expect((q(element, 'placement-save') as HTMLButtonElement).disabled).toBe(false);
  await click(tab(element, 'homes.dollhouse.tab3d'));
  expect(element.ownerDocument.querySelector('[data-testid="placement-dialog"]')).not.toBeNull();
  await click(element.ownerDocument.querySelector('[data-testid="placement-dialog-cancel"]'));
  expect(q(element, 'home-placement')).not.toBeNull();
  await click(tab(element, 'homes.dollhouse.tab3d'));
  await click(element.ownerDocument.querySelector('[data-testid="placement-dialog-confirm"]'));
  expect(q(element, 'home-placement')).toBeNull();
  expect(q(element, 'dollhouse')).not.toBeNull();
  done();
});

it('with unsaved changes, in-app navigation away (a link, Back) asks first; keeping the edit stays on the page', async () => {
  const { element, router, done } = await render();
  await click(q(element, 'home-placement-toggle'));
  await click(element.querySelector('[data-space-id="s-b"]'));
  await act(async () => { element.querySelector('[data-space-id="s-b"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })); });
  await act(async () => { void router.navigate('/rooms'); });
  expect(router.state.location.pathname).toBe('/homes/h1');
  expect(element.ownerDocument.querySelector('[data-testid="placement-dialog"]')).not.toBeNull();
  await click(element.ownerDocument.querySelector('[data-testid="placement-dialog-cancel"]'));
  expect(q(element, 'home-placement')).not.toBeNull();
  expect((q(element, 'placement-save') as HTMLButtonElement).disabled).toBe(false);
  await act(async () => { void router.navigate('/rooms'); });
  await click(element.ownerDocument.querySelector('[data-testid="placement-dialog-confirm"]'));
  expect(router.state.location.pathname).toBe('/rooms');
  done();
});
