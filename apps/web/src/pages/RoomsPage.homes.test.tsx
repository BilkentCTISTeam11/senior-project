// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { RoomsPage } from './RoomsPage';

const state = vi.hoisted(() => ({ homes: undefined as unknown, home: undefined as unknown }));
const roomOf = (id: string, name: string, homeId: string | null) => ({
  id, name, homeId, spaceId: null, source: 'CAPTURE', area: 10, ceilingHeight: 2.6, designCount: 0, updatedAt: '2026-10-10T00:00:00Z',
  document: { floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [], structures: [], structureOpenings: [] },
});
const rooms = [roomOf('r-b', 'Bedroom', 'h1'), roomOf('r-a', 'Atelier', 'h1'), roomOf('r-solo', 'Solo', 'h2'), roomOf('r-manual', 'Manual', null)];
vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { onboardingSeen: true, entitlements: {} } }) }));
vi.mock('../editor/editor.api', () => ({ fetchProductsBatch: async () => [] }));
vi.mock('../editor/share/ShareDialog', () => ({ ShareDialog: () => null }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown>) => (key === 'homes.meta' ? `${vars?.rooms} · ${vars?.levels}` : key === 'homes.roomCount' ? `${vars?.count} oda` : key === 'homes.levelCount' ? `${vars?.count} kat` : key),
    i18n: {},
  }),
}));
vi.mock('../rooms/homes.api', () => ({ useHomes: () => state.homes, useHome: () => state.home }));
vi.mock('../rooms/rooms.api', () => ({
  useRooms: () => ({ data: rooms }), useDesigns: () => ({ data: [] }),
  useCreateDesign: () => ({}), useUpdateRoom: () => ({}), useRenameDesign: () => ({}),
  useDuplicateDesign: () => ({}), useDeleteRoom: () => ({}), useDeleteDesign: () => ({}),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const summaries = [
  { id: 'h1', name: 'My flat', levelCount: 2, spaceCount: 2, primaryRoomId: null, updatedAt: '2026-10-10T00:00:00Z' },
  { id: 'h2', name: 'Solo home', levelCount: 1, spaceCount: 1, primaryRoomId: null, updatedAt: '2026-10-10T00:00:00Z' },
];
const space = (id: string, placed: boolean) => ({
  id, levelId: 'l1', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed,
  room: { id: `r-${id}`, name: id, ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], invalid: false, openings: [], structureOpenings: [], structures: [] },
});
const detail = (placed: boolean) => ({ id: 'h1', name: 'My flat', levels: [{ id: 'l1', name: 'G', elevation: 0, sortOrder: 0 }], spaces: [space('s-a', placed)], connections: [] });

async function render() {
  const router = createMemoryRouter([{ path: '/rooms', element: <RoomsPage /> }], { initialEntries: ['/rooms'] });
  const element = document.createElement('div'); document.body.appendChild(element); const root = createRoot(element);
  await act(async () => { root.render(<RouterProvider router={router} />); });
  return { element, done: () => { act(() => root.unmount()); element.remove(); } };
}
beforeEach(() => { state.homes = { data: summaries }; state.home = { data: detail(true) }; });

it('renders a section for a multi-space home with its meta, thumbnail and link, one-space rooms stay plain', async () => {
  const { element, done } = await render();
  const section = element.querySelector('[data-testid="home-section-h1"]')!;
  expect(section).toBeTruthy();
  expect(element.querySelector('[data-testid="home-section-h2"]')).toBeNull();
  expect(section.textContent).toContain('My flat');
  expect(section.textContent).toContain('2 oda · 2 kat');
  expect(section.querySelectorAll('details')).toHaveLength(2);
  expect(section.querySelector('[data-testid="home-thumb"] polygon')).toBeTruthy();
  expect(section.querySelector('a[href="/homes/h1"]')?.textContent).toBe('homes.open');
  expect(element.textContent).toContain('Solo');
  expect(element.textContent).toContain('Manual');
  done();
});
it('shows an icon thumbnail when no room is placed', async () => {
  state.home = { data: detail(false) };
  const { element, done } = await render();
  expect(element.querySelector('[data-testid="home-thumb"]')).toBeNull();
  expect(element.querySelector('[data-testid="home-thumb-icon"]')).toBeTruthy();
  done();
});
it('falls back to the flat list when the homes list fails', async () => {
  state.homes = { data: undefined, isError: true };
  const { element, done } = await render();
  expect(element.querySelector('[data-testid^="home-section-"]')).toBeNull();
  expect(element.querySelectorAll('details')).toHaveLength(4);
  expect(element.textContent).not.toContain('homes.open');
  done();
});
