// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as HomesApi from '../rooms/homes.api';
import { HomeDetailPage } from './HomeDetailPage';

const state = vi.hoisted(() => ({ home: undefined as unknown, updateRoom: vi.fn(), api: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: {} }),
}));
vi.mock('../api/client', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), api: (...a: unknown[]) => state.api(...a) }));
vi.mock('../rooms/homes.api', async (importOriginal) => ({
  ...(await importOriginal<typeof HomesApi>()),
  useHome: () => ({ data: state.home, error: undefined, isError: false, isPending: false, refetch: vi.fn() }),
}));
vi.mock('../rooms/rooms.api', () => ({
  useDesigns: () => ({ data: [], isSuccess: true }),
  useCreateDesign: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateRoom: () => ({ mutateAsync: (input: unknown) => state.updateRoom(input) }),
}));
vi.mock('../rooms/HomeDollhouse', () => ({ default: () => <div /> }));
vi.mock('../rooms/HomeOverview', () => ({ default: () => <div /> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
const oneRoom = () => ({
  id: 'h1', name: 'My flat', customName: null, updatedAt: '2026-10-10T00:00:00Z',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }],
  spaces: [{ id: 's-a', levelId: 'l1', kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: 'room-s-a', name: 'Salon', ceilingHeight: 2.6, floorPolygon: square, invalid: false, openings: [], structureOpenings: [], structures: [] } }],
  connections: [],
});
// The plan fits the 4 x 3 m room into a 400 x 260 px box at (10, 20): 1 m = 208 / 3 px, the room centre (2, 1.5) at client (210, 150).
const RECT = { left: 10, top: 20, width: 400, height: 260, right: 410, bottom: 280, x: 10, y: 20, toJSON: () => ({}) };
const M = 208 / 3;
const client = (x: number, z: number): [number, number] => [210 + (x - 2) * M, 150 + (z - 1.5) * M];

let el: HTMLElement;
let unmount: () => void;
async function mount() {
  const router = createMemoryRouter([{ path: '/homes/:id', element: <HomeDetailPage /> }], { initialEntries: ['/homes/h1'] });
  el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>); });
  await act(async () => { [...el.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) => b.textContent === 'homes.dollhouse.tabPlan')?.click(); });
  unmount = () => { act(() => root.unmount()); el.remove(); };
}
const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (node: Element | null, at?: [number, number]) => { await act(async () => { node!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...(at ? { clientX: at[0], clientY: at[1] } : {}) })); }); };
const typeInto = async (input: HTMLInputElement, value: string) => {
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
};

beforeEach(() => {
  state.home = oneRoom();
  state.updateRoom.mockReset().mockResolvedValue({});
  state.api.mockReset().mockResolvedValue({ updatedAt: '2026-11-20T11:00:00.000Z', document: { floorPolygon: square } });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
});
afterEach(() => { unmount(); vi.restoreAllMocks(); });

describe('zones on the home plan', () => {
  it('selecting a room offers "Bölgeler"; two taps on the plan cut it into two zones saved in one PATCH', async () => {
    await mount();
    expect(q('zone-panel')).toBeNull();
    await click(el.querySelector('[data-space-id="s-a"]'));
    expect(q('zone-panel')).not.toBeNull();
    await click(q('zone-start-cut'));
    expect(q('home-plan-zone-draw')?.getAttribute('data-mode')).toBe('cut');
    const svg = q('home-plan')!;
    await click(svg, client(2, 0));
    expect(el.querySelectorAll('[data-testid="home-plan-zone-point"]')).toHaveLength(1);
    await click(svg, client(2, 3));
    expect(q('zone-form')).not.toBeNull();
    expect(el.querySelectorAll('[data-testid^="home-plan-zone-preview-"]')).toHaveLength(2);
    await typeInto(q('zone-side-name-0') as HTMLInputElement, 'Mutfak');
    await typeInto(q('zone-side-name-1') as HTMLInputElement, 'Salon');
    await click(q('zone-save'));
    expect(state.updateRoom).toHaveBeenCalledTimes(1);
    const { id, input } = state.updateRoom.mock.calls[0]![0] as { id: string; input: { zones: { name: string }[]; baseUpdatedAt: string } };
    expect(id).toBe('room-s-a');
    expect(input.zones.map((z) => z.name)).toEqual(['Mutfak', 'Salon']);
    expect(input.baseUpdatedAt).toBe('2026-11-20T11:00:00.000Z');
    expect(q('home-plan-zone-draw')).toBeNull();
  });
  it('while a zone is drawn the plan does not select another room, and Escape cancels the drawing but keeps the room selected', async () => {
    await mount();
    await click(el.querySelector('[data-space-id="s-a"]'));
    await click(q('zone-start-area'));
    await click(q('home-plan'), client(1, 1));
    expect(el.querySelectorAll('[data-testid="home-plan-zone-point"]')).toHaveLength(1);
    await act(async () => { q('zone-drawing')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(q('home-plan-zone-draw')).toBeNull();
    expect(q('zone-panel')).not.toBeNull();
    expect(state.api.mock.calls.some((c) => String(c[0]).startsWith('/rooms/'))).toBe(false);
  });
  it('the zone list shows in the panel and a zone can be deleted from it', async () => {
    const h = oneRoom() as { spaces: { room: Record<string, unknown> }[] };
    const zones = [{ id: 'z1', name: 'Mutfak', roomType: 'KITCHEN', polygon: [[0, 0], [2, 0], [2, 3], [0, 3]], source: 'USER' }];
    h.spaces[0]!.room.zones = zones;
    state.home = h;
    state.api.mockResolvedValue({ updatedAt: 'v', document: { zones, floorPolygon: square } });
    await mount();
    await click(el.querySelector('[data-space-id="s-a"]'));
    expect(q('zone-name-z1')?.textContent).toBe('Mutfak');
    await click(q('zone-delete-z1'));
    await click(q('zone-confirm-yes-z1'));
    expect((state.updateRoom.mock.calls[0]![0] as { input: { zones: unknown[] } }).input.zones).toEqual([]);
  });
});
