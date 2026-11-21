// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { expect, it, vi } from 'vitest';
import { RoomsPage } from './RoomsPage';

const useHome = vi.hoisted(() => vi.fn(() => ({ data: undefined })));
const roomOf = (id: string, homeId: string) => ({
  id, name: id, homeId, spaceId: null, source: 'CAPTURE', area: 10, ceilingHeight: 2.6, designCount: 0, updatedAt: '2026-10-10T00:00:00Z',
  document: { floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [], structures: [], structureOpenings: [] },
});
const ids = [1, 2, 3, 4, 5, 6].map((n) => `h${n}`);
const rooms = ids.flatMap((h) => [roomOf(`${h}-a`, h), roomOf(`${h}-b`, h)]);
const summaries = ids.map((id, i) => ({ id, name: id, levelCount: 1, spaceCount: 2, primaryRoomId: null, updatedAt: `2026-10-1${i}T00:00:00Z` }));
vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { onboardingSeen: true, entitlements: {} } }) }));
vi.mock('../editor/editor.api', () => ({ fetchProductsBatch: async () => [] }));
vi.mock('../editor/share/ShareDialog', () => ({ ShareDialog: () => null }));
vi.mock('react-i18next', async (importOriginal) => ({ ...(await importOriginal<typeof ReactI18next>()), useTranslation: () => ({ t: (key: string) => key, i18n: {} }) }));
vi.mock('../rooms/homes.api', () => ({ useHomes: () => ({ data: summaries }), useHome }));
vi.mock('../rooms/rooms.api', () => ({
  useRooms: () => ({ data: rooms }), useDesigns: () => ({ data: [] }),
  useCreateDesign: () => ({}), useUpdateRoom: () => ({}), useRenameDesign: () => ({}),
  useDuplicateDesign: () => ({}), useDeleteRoom: () => ({}), useDeleteDesign: () => ({}),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('only the first five home sections fetch their thumbnail', async () => {
  const router = createMemoryRouter([{ path: '/rooms', element: <RoomsPage /> }], { initialEntries: ['/rooms'] });
  const element = document.createElement('div'); document.body.appendChild(element); const root = createRoot(element);
  await act(async () => { root.render(<RouterProvider router={router} />); });
  expect(element.querySelectorAll('[data-testid^="home-section-"]')).toHaveLength(6);
  const calls = useHome.mock.calls as unknown as [string, boolean][];
  const latest = new Map(calls.map(([id, enabled]) => [id, enabled]));
  expect([...latest.values()].filter(Boolean)).toHaveLength(5);
  expect([...latest.values()].filter((v) => !v)).toHaveLength(1);
  act(() => root.unmount()); element.remove();
});
