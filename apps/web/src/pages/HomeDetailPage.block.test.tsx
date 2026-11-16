// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import type * as HomesApi from '../rooms/homes.api';
import { HomeDetailPage } from './HomeDetailPage';

/** P3-5 5b S6: the card "N yeni oda yerleştirilmeyi bekliyor" with "Yerleştir" (only with a pending block) and the way into the block mode. */
const state = vi.hoisted(() => ({ home: undefined as unknown }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}${JSON.stringify(o)}` : key), i18n: {} }),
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
const K1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const K2 = 'bbbbbbbb-0000-4000-8000-000000000002';
const space = (id: string, levelId: string, name: string, extra: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, sessionPose: null,
  room: { id: `room-${id}`, name, ceilingHeight: 2.6, floorPolygon: square, invalid: false, openings: [], structureOpenings: [], structures: [] },
  ...extra,
});
const pending = (id: string, levelId: string, key: string, x = 0) => space(id, levelId, id, { placed: false, sessionPose: { key, x, z: 0, rotationY: 0 } });
const level = (id: string, name: string, sortOrder: number) => ({ id, name, elevation: sortOrder * 3, sortOrder });
const homeWith = (spaces: unknown[]) => ({
  id: 'h1', name: 'My flat', customName: null, updatedAt: '2026-10-10T00:00:00Z',
  levels: [level('l1', 'Ground', 0), level('l2', 'First', 1)],
  spaces: [space('s-a', 'l1', 'Salon'), space('s-b', 'l1', 'Bad', { x: 5 }), ...spaces],
  connections: [],
});

async function render({ overview = false } = {}) {
  const router = createMemoryRouter([{ path: '/homes/:id', element: <HomeDetailPage /> }, { path: '/rooms', element: <p>rooms</p> }], { initialEntries: ['/homes/h1'] });
  const element = document.createElement('div');
  document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>); });
  if (!overview) await act(async () => { [...element.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) => b.textContent === 'homes.dollhouse.tabPlan')?.click(); });
  return { element, done: () => { act(() => root.unmount()); element.remove(); } };
}
const click = async (el: Element | null | undefined) => { await act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };
const q = (el: Element, id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);

beforeEach(() => { state.home = undefined; });

it('there is no card without a pending block (placed rooms, unplaced rooms without a session pose)', async () => {
  state.home = homeWith([space('s-free', 'l1', 'Floating', { placed: false })]);
  const { element, done } = await render();
  expect(q(element, 'home-block-card')).toBeNull();
  expect(element.textContent).not.toContain('homes.block.');
  done();
});

it('a placed room with a leftover session pose is no block either', async () => {
  state.home = homeWith([space('s-x', 'l1', 'X', { sessionPose: { key: K1, x: 0, z: 0, rotationY: 0 } })]);
  const { element, done } = await render();
  expect(q(element, 'home-block-card')).toBeNull();
  done();
});

it('one pending block: the card names the number of rooms and has one "Yerleştir"', async () => {
  state.home = homeWith([pending('n1', 'l1', K1), pending('n2', 'l1', K1, 5)]);
  const { element, done } = await render();
  const card = q(element, 'home-block-card')!;
  expect(card).not.toBeNull();
  expect(card.textContent).toContain('homes.block.pending{"count":2}');
  const places = card.querySelectorAll('button');
  expect(places).toHaveLength(1);
  expect(places[0]!.textContent).toBe('homes.block.place');
  done();
});

it('several pending blocks: one row and one "Yerleştir" per block', async () => {
  state.home = homeWith([pending('n1', 'l1', K1), pending('n2', 'l1', K1, 5), pending('m1', 'l2', K2)]);
  const { element, done } = await render();
  expect(q(element, `home-block-${K1}`)!.textContent).toContain('homes.block.pending{"count":2}');
  expect(q(element, `home-block-${K2}`)!.textContent).toContain('homes.block.pending{"count":1}');
  expect(element.querySelectorAll('[data-testid="home-block-card"] button')).toHaveLength(2);
  done();
});

it('"Yerleştir" opens the placement panel in block mode on the level of the block\'s rooms, and the card hides while placing', async () => {
  state.home = homeWith([pending('m1', 'l2', K2)]);
  const { element, done } = await render();
  expect(q(element, 'home-placement')).toBeNull();
  await click(q(element, `home-block-place-${K2}`));
  expect(q(element, 'home-placement')).not.toBeNull();
  expect(q(element, 'placement-block')).not.toBeNull();
  expect(q(element, 'placement-banner')!.textContent).toBe('homes.placement.block.banner');
  // The block's room is on the second level, which became the shown tab.
  expect(element.querySelector('[data-space-id="m1"]')).not.toBeNull();
  expect(q(element, 'home-block-card')).toBeNull();
  // Vazgeç (nothing changed) leaves the mode, the block is still pending and the card is back.
  await click(q(element, 'placement-cancel'));
  expect(q(element, 'home-placement')).toBeNull();
  expect(q(element, 'home-block-card')).not.toBeNull();
  done();
});

it('the card is on the overview tab too, and "Yerleştir" there switches to the plan', async () => {
  state.home = homeWith([pending('n1', 'l1', K1)]);
  const { element, done } = await render({ overview: true });
  expect(q(element, 'overview')).not.toBeNull();
  expect(q(element, 'home-block-card')).not.toBeNull();
  await click(q(element, `home-block-place-${K1}`));
  expect(q(element, 'overview')).toBeNull();
  expect(q(element, 'placement-block')).not.toBeNull();
  done();
});

it('the ordinary "Yerleşimi düzenle" button still opens the single-room mode, even with a pending block', async () => {
  state.home = homeWith([pending('n1', 'l1', K1)]);
  const { element, done } = await render();
  await click(q(element, 'home-placement-toggle'));
  expect(q(element, 'home-placement')).not.toBeNull();
  expect(q(element, 'placement-block')).toBeNull();
  expect(q(element, 'placement-banner')!.textContent).toBe('homes.placement.banner');
  done();
});
