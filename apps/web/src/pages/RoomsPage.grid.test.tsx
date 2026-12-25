// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROOMS_VIEW_KEY } from '../rooms/roomsViewPref';
import { RoomsPage } from './RoomsPage';

const data = vi.hoisted(() => ({ designs: [] as unknown[], duplicated: [] as string[] }));
const roomOf = (id: string, name: string) => ({
  id, name, homeId: null, spaceId: null, source: 'CAPTURE', area: 10, ceilingHeight: 2.6, designCount: 0, updatedAt: '2026-10-10T00:00:00Z',
  document: { floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [], structures: [], structureOpenings: [] },
});
const rooms = [roomOf('r1', 'Salon'), roomOf('r2', 'Study')];
const designOf = (id: string, updatedAt: string, thumbnailUrl: string | null) => ({ id, roomId: 'r1', name: id, version: 1, itemCount: 0, thumbnailUrl, updatedAt });

vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { onboardingSeen: true, entitlements: {} } }) }));
vi.mock('../editor/editor.api', () => ({ fetchProductsBatch: async () => [{ name: 'Chair' }] }));
vi.mock('../editor/share/ShareDialog', () => ({ ShareDialog: ({ name }: { name: string }) => <p>share:{name}</p> }));
vi.mock('react-i18next', async (importOriginal) => ({ ...(await importOriginal<typeof ReactI18next>()), useTranslation: () => ({ t: (key: string) => key, i18n: {} }) }));
vi.mock('../rooms/homes.api', () => ({ useHomes: () => ({ data: undefined, isError: true }), useHome: () => ({ data: undefined }) }));
vi.mock('../rooms/rooms.api', () => ({
  useRooms: () => ({ data: rooms }), useDesigns: () => ({ data: data.designs, isSuccess: true }),
  useCreateDesign: () => ({}), useUpdateRoom: () => ({}), useRenameDesign: () => ({}),
  useDuplicateDesign: () => ({ mutateAsync: async (id: string) => { data.duplicated.push(id); } }),
  useDeleteRoom: () => ({}), useDeleteDesign: () => ({}),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let element: HTMLElement;
let root: Root;
let router: ReturnType<typeof createMemoryRouter>;
async function render(url = '/rooms') {
  router = createMemoryRouter([{ path: '/rooms', element: <RoomsPage /> }, { path: '*', element: <p>editor</p> }], { initialEntries: [url] });
  element = document.createElement('div'); document.body.appendChild(element); root = createRoot(element);
  await act(async () => { root.render(<RouterProvider router={router} />); });
}
function unmount() { act(() => root.unmount()); element.remove(); }
const button = (label: string, scope: ParentNode = element) =>
  [...scope.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label || b.textContent === label)!;
const click = (target: Element) => act(async () => { (target as HTMLElement).click(); });
const card = (id: string) => element.querySelector(`[data-testid="room-card-${id}"]`)!;

beforeEach(() => {
  localStorage.clear();
  data.duplicated = [];
  data.designs = [
    designOf('old', '2026-01-01T00:00:00Z', 'https://x/old.png'),
    designOf('newer', '2026-02-01T00:00:00Z', 'https://x/newer.png'),
    designOf('newest-no-picture', '2026-03-01T00:00:00Z', null),
  ];
});
afterEach(() => { vi.restoreAllMocks(); unmount(); });

describe('list / grid switch', () => {
  it('defaults to the list, switches to the grid and remembers it', async () => {
    await render();
    expect(element.querySelectorAll('details')).toHaveLength(2);
    expect(button('rooms.view.list').getAttribute('aria-pressed')).toBe('true');
    await click(button('rooms.view.grid'));
    expect(element.querySelectorAll('details')).toHaveLength(0);
    expect(element.querySelectorAll('[data-testid^="room-card-"]')).toHaveLength(2);
    expect(localStorage.getItem(ROOMS_VIEW_KEY)).toBe('grid');
    unmount();
    await render();
    expect(card('r1')).toBeTruthy();
    await click(button('rooms.view.list'));
    expect(localStorage.getItem(ROOMS_VIEW_KEY)).toBe('list');
  });

  it('still works when storage throws', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation((key) => { if (key === ROOMS_VIEW_KEY) throw new Error('blocked'); return null; });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    await render();
    expect(element.querySelectorAll('details')).toHaveLength(2);
    await click(button('rooms.view.grid'));
    expect(card('r1')).toBeTruthy();
  });
});

describe.each(['list', 'grid'])('room picture (%s)', (view) => {
  const holder = () => (view === 'grid' ? card('r1') : element.querySelector('summary')!);
  beforeEach(() => localStorage.setItem(ROOMS_VIEW_KEY, view));

  it('is the newest design thumbnail, lazy, and falls back to the floor plan when it fails', async () => {
    await render();
    const img = holder().querySelector('img')!;
    expect(img.getAttribute('src')).toBe('https://x/newer.png');
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(img.getAttribute('decoding')).toBe('async');
    expect(img.getAttribute('alt')).toBe('');
    await act(async () => { img.dispatchEvent(new Event('error')); });
    expect(holder().querySelector('img')).toBeNull();
    expect(holder().querySelector('svg polygon')).toBeTruthy();
  });

  it('is the floor plan when no design has a thumbnail', async () => {
    data.designs = [designOf('d', '2026-01-01T00:00:00Z', null)];
    await render();
    expect(holder().querySelector('img')).toBeNull();
    expect(holder().querySelector('svg polygon')).toBeTruthy();
  });
});

describe('grid card', () => {
  beforeEach(() => localStorage.setItem(ROOMS_VIEW_KEY, 'grid'));

  it('the picture opens the latest design', async () => {
    await render();
    await click(button('rooms.list.open: Salon'));
    expect(router.state.location.pathname).toBe('/editor/newest-no-picture');
  });

  it('asks for a design name when the room has none', async () => {
    await render();
    await click(button('rooms.list.open: Study'));
    expect(element.querySelector('[role="dialog"]')!.textContent).toContain('rooms.dialogs.newDesign.title');
  });

  it('reaches every action of the list row and closes with Escape', async () => {
    await render();
    const manage = button('rooms.list.manage', card('r1'));
    expect(manage.getAttribute('aria-expanded')).toBe('false');
    await click(manage);
    const panel = element.querySelector('[role="region"]') as HTMLElement;
    expect(manage.getAttribute('aria-controls')).toBe(panel.id);
    expect(card('r1').nextElementSibling).toBe(panel);
    expect([...panel.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/editor/old', '/editor/newer', '/editor/newest-no-picture']);
    for (const [label, title] of [
      ['rooms.actions.newDesign', 'newDesign'], ['rooms.actions.renameRoom', 'renameRoom'], ['rooms.actions.deleteRoom', 'deleteRoom'],
      ['rooms.actions.renameDesign', 'renameDesign'], ['rooms.actions.deleteDesign', 'deleteDesign'],
    ]) {
      await click(button(label!, panel));
      const dialog = element.querySelector('[role="dialog"]')!;
      expect(dialog.textContent).toContain(`rooms.dialogs.${title}.title`);
      await click(button('common.cancel', dialog));
    }
    await click(button('rooms.actions.duplicateDesign', panel));
    expect(data.duplicated).toEqual(['old']);
    await click(button('editor.share', panel));
    expect(element.textContent).toContain('share:old');
    await act(async () => { panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(element.querySelector('[role="region"]')).toBeNull();
    expect(document.activeElement).toBe(manage);
  });

  it('keeps the placement intent on the picture and the design links', async () => {
    const id = '0192f0a1-7c3e-7000-8000-000000000000';
    await render(`/rooms?place=${id}&compose=abc`);
    // Several designs to choose from: shown at once.
    expect(button('rooms.list.manage', card('r1')).getAttribute('aria-expanded')).toBe('true');
    const hrefs = [...element.querySelector('[role="region"]')!.querySelectorAll('a')];
    expect(hrefs.every((a) => a.getAttribute('href')!.endsWith(`?place=${id}&compose=abc`) && a.textContent === 'placement.here')).toBe(true);
    await click(button('placement.here: Salon'));
    expect(router.state.location.pathname).toBe('/editor/newest-no-picture');
    expect(router.state.location.search).toBe(`?place=${id}&compose=abc`);
  });
});
