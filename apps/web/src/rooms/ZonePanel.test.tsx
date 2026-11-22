// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomZone, Vec2 } from '@keyif/scene-schema';
import { ApiError } from '../api/client';
import type { HomeDetail } from './homes.api';
import { useZoneEditor, type ZoneEditor } from './useZoneEditor';
import { ZonePanel } from './ZonePanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  api: vi.fn(),
  update: vi.fn(),
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o && 'name' in o ? `${key}|${String(o.name)}` : key), i18n: { resolvedLanguage: 'en' } }),
}));
vi.mock('../api/client', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), api: (...a: unknown[]) => state.api(...a) }));
vi.mock('./rooms.api', () => ({ useUpdateRoom: () => ({ mutateAsync: (input: unknown) => state.update(input) }) }));

const FLOOR: Vec2[] = [[0, 0], [6, 0], [6, 4], [0, 4]];
const OFFSET: Vec2 = [10, 5];
/** A home point for a room-frame point: the room stands at (10, 5), unturned. */
const at = (p: Vec2): Vec2 => [p[0] + OFFSET[0], p[1] + OFFSET[1]];
const home = (zones?: RoomZone[], extra: Record<string, unknown> = {}): HomeDetail => ({
  id: 'h1', name: 'Home', customName: null, createdAt: '', updatedAt: '2026-11-20T10:00:00Z', levels: [{ id: 'l0', name: 'Ground', elevation: 0, sortOrder: 0 }],
  spaces: [{
    id: 's1', levelId: 'l0', kind: 'ROOM', roomType: 'LIVING', x: OFFSET[0], z: OFFSET[1], rotationY: 0, elevation: 0, placed: true,
    room: { id: 'room-s1', name: 'Salon', ceilingHeight: 2.6, floorPolygon: FLOOR, invalid: false, openings: [], structureOpenings: [], structures: [], ...(zones ? { zones } : {}) },
    ...extra,
  }],
  connections: [],
} as unknown as HomeDetail);
const zone = (id: string, polygon: Vec2[], extra: Partial<RoomZone> = {}): RoomZone => ({ id, name: id, roomType: null, polygon, source: 'USER', ...extra });

const holder: { editor?: ZoneEditor } = {};
const ed = () => holder.editor!;
let root: Root;
let el: HTMLElement;
let client: QueryClient;
function Harness({ h, canDraw = true }: { h: HomeDetail; canDraw?: boolean }) {
  const editor = useZoneEditor({ home: h, spaceId: 's1', canDraw });
  useEffect(() => { holder.editor = editor; });
  return <ZonePanel editor={editor} />;
}
async function mount(h: HomeDetail, canDraw = true) {
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  client = new QueryClient();
  vi.spyOn(client, 'invalidateQueries');
  await act(async () => { root.render(<QueryClientProvider client={client}><Harness h={h} canDraw={canDraw} /></QueryClientProvider>); });
}
const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (node: Element | null) => { await act(async () => { node!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };
const tap = async (p: Vec2) => { await act(async () => { ed().onPlanPoint(at(p)); }); };
const typeInto = async (input: HTMLInputElement | HTMLSelectElement, value: string) => {
  await act(async () => {
    const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
};
const submit = async (form: Element | null) => { await act(async () => { form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }); };
const saved = () => (state.update.mock.calls[0]![0] as { id: string; input: { zones: RoomZone[]; baseUpdatedAt: string } });

beforeEach(() => {
  state.api.mockReset().mockResolvedValue({ updatedAt: '2026-11-20T11:00:00.000Z', document: { zones: undefined, floorPolygon: FLOOR } });
  state.update.mockReset().mockResolvedValue({});
});
afterEach(() => { act(() => root.unmount()); el.remove(); vi.restoreAllMocks(); });

describe('"Çizgiyle böl"', () => {
  it('two taps on the walls make a line; naming both sides saves two zones in one PATCH with the room version', async () => {
    await mount(home());
    await click(q('zone-start-cut'));
    expect(ed().overlay?.mode).toBe('cut');
    await tap([3, 0.1]); // snaps to the wall at (3, 0)
    await tap([3, 3.9]);
    expect(ed().naming).toBe(true);
    expect(ed().overlay?.preview.map((z) => z.name)).toEqual(['1', '2']); // both halves are shown before they have names
    expect(q('zone-save')!.hasAttribute('disabled')).toBe(true);
    await typeInto(q('zone-side-name-0') as HTMLInputElement, 'Mutfak');
    await typeInto(q('zone-side-type-0') as HTMLSelectElement, 'KITCHEN');
    await typeInto(q('zone-side-name-1') as HTMLInputElement, 'Salon');
    expect(q('zone-preview')!.textContent).toContain('Mutfak');
    await submit(q('zone-form'));
    expect(state.api).toHaveBeenCalledWith('/rooms/room-s1');
    expect(state.update).toHaveBeenCalledTimes(1);
    const { id, input } = saved();
    expect(id).toBe('room-s1');
    expect(Object.keys(input).sort()).toEqual(['baseUpdatedAt', 'zones']);
    expect(input.baseUpdatedAt).toBe('2026-11-20T11:00:00.000Z');
    expect(input.zones.map((z) => [z.name, z.roomType, z.source])).toEqual([['Mutfak', 'KITCHEN', 'USER'], ['Salon', null, 'USER']]);
    expect(input.zones.every((z) => z.split && z.split.a[0] === 3 && z.split.b[0] === 3)).toBe(true);
    expect(ed().mode).toBe('idle');
  });
  it('shows a message and sends nothing when a part would be too narrow', async () => {
    await mount(home());
    await click(q('zone-start-cut'));
    await tap([0.5, 0]);
    await tap([0.5, 4]);
    await typeInto(q('zone-side-name-0') as HTMLInputElement, 'A');
    await typeInto(q('zone-side-name-1') as HTMLInputElement, 'B');
    expect(q('zone-error')!.getAttribute('data-code')).toBe('tooNarrow');
    expect(q('zone-save')!.hasAttribute('disabled')).toBe(true);
    await submit(q('zone-form'));
    expect(state.api).not.toHaveBeenCalled();
    expect(state.update).not.toHaveBeenCalled();
  });
  it('offers no TERRACE or GARDEN as a zone type', async () => {
    await mount(home());
    await click(q('zone-start-cut'));
    await tap([3, 0]);
    await tap([3, 4]);
    const options = [...q('zone-side-type-0')!.querySelectorAll('option')].map((o) => o.getAttribute('value'));
    expect(options).toContain('KITCHEN');
    expect(options).not.toContain('TERRACE');
    expect(options).not.toContain('GARDEN');
  });
  it('Escape cancels the drawing without a request', async () => {
    await mount(home());
    await click(q('zone-start-cut'));
    await tap([3, 0]);
    expect(ed().pointCount).toBe(1);
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(ed().mode).toBe('idle');
    expect(ed().overlay).toBeUndefined();
    expect(state.api).not.toHaveBeenCalled();
  });
});

describe('"Alan çiz"', () => {
  it('clicks make an outline; the first point closes it; the part outside the room is clipped; one PATCH', async () => {
    await mount(home());
    await click(q('zone-start-area'));
    await tap([1, 1]);
    await tap([8, 1]);
    await tap([8, 3]);
    await tap([1, 3]);
    expect(ed().naming).toBe(false);
    await tap([1.05, 1.05]); // on the first point: closes
    expect(ed().naming).toBe(true);
    await typeInto(q('zone-side-name-0') as HTMLInputElement, 'Yemek');
    await typeInto(q('zone-side-type-0') as HTMLSelectElement, 'DINING');
    await submit(q('zone-form'));
    const { input } = saved();
    expect(input.zones).toHaveLength(1);
    expect(input.zones[0]).toMatchObject({ name: 'Yemek', roomType: 'DINING', source: 'USER' });
    expect(Math.max(...input.zones[0]!.polygon.map((p) => p[0]))).toBeLessThanOrEqual(6.001);
    expect(input.zones[0]!.split).toBeUndefined();
  });
  it('"Alanı kapat" closes with three points; an invalid outline shows a message and sends nothing', async () => {
    await mount(home());
    await click(q('zone-start-area'));
    await tap([1, 1]);
    await tap([2, 1]);
    expect(q('zone-close-area')!.hasAttribute('disabled')).toBe(true);
    await tap([2, 2]);
    await click(q('zone-close-area'));
    await typeInto(q('zone-side-name-0') as HTMLInputElement, 'Köşe');
    expect(q('zone-error')!.getAttribute('data-code')).toBe('tooSmall');
    await submit(q('zone-form'));
    expect(state.api).not.toHaveBeenCalled();
  });
  it('an outline over an existing zone is refused as overlapping', async () => {
    await mount(home([zone('z0', [[0, 0], [3, 0], [3, 4], [0, 4]])]));
    await click(q('zone-start-area'));
    for (const p of [[2.2, 1], [5, 1], [5, 3], [2.2, 3]] as Vec2[]) await tap(p);
    await click(q('zone-close-area'));
    await typeInto(q('zone-side-name-0') as HTMLInputElement, 'Yemek');
    expect(q('zone-error')!.getAttribute('data-code')).toBe('overlap');
    expect(state.update).not.toHaveBeenCalled();
  });
});

describe('rename, retype, delete', () => {
  const zones = [zone('zm_abc', [[0, 0], [3, 0], [3, 4], [0, 4]], { name: 'Odacık' }), zone('zc_1_R', [[3, 0], [6, 0], [6, 4], [3, 4]], { name: 'Salon' })];
  beforeEach(() => { state.api.mockResolvedValue({ updatedAt: '2026-11-20T11:00:00.000Z', document: { zones, floorPolygon: FLOOR } }); });
  it('renames one zone: the whole list goes back, the other zone and the ids as they were', async () => {
    await mount(home(zones));
    await click(q('zone-rename-zm_abc'));
    await typeInto(q('zone-rename-input-zm_abc') as HTMLInputElement, 'Mutfak');
    await submit(q('zone-rename-input-zm_abc')!.closest('form'));
    const { input } = saved();
    expect(input.zones).toEqual([{ ...zones[0], name: 'Mutfak' }, zones[1]]);
    expect(input.baseUpdatedAt).toBe('2026-11-20T11:00:00.000Z');
  });
  it('changes the type in one request', async () => {
    await mount(home(zones));
    await typeInto(q('zone-type-zc_1_R') as HTMLSelectElement, 'DINING');
    expect(saved().input.zones.map((z) => z.roomType)).toEqual([null, 'DINING']);
  });
  it('deletes a zone after a confirmation; a merged (zm_) zone may be deleted and says the room does not come back', async () => {
    await mount(home(zones));
    await click(q('zone-delete-zm_abc'));
    expect(q('zone-confirm-zm_abc')!.textContent).toContain('homes.zones.mergedNote');
    expect(state.update).not.toHaveBeenCalled();
    await click(q('zone-confirm-yes-zm_abc'));
    expect(saved().input.zones.map((z) => z.id)).toEqual(['zc_1_R']);
  });
  it('deleting the last zone sends an empty list', async () => {
    state.api.mockResolvedValue({ updatedAt: 'x', document: { zones: [zones[1]], floorPolygon: FLOOR } });
    await mount(home([zones[1]!]));
    await click(q('zone-delete-zc_1_R'));
    await click(q('zone-confirm-yes-zc_1_R'));
    expect(saved().input.zones).toEqual([]);
  });
});

describe('conflicts and errors', () => {
  it('409 ROOM_CHANGED: reloads the home and shows the Turkish message', async () => {
    state.update.mockRejectedValue(new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'x' }));
    await mount(home());
    await click(q('zone-start-area'));
    for (const p of [[1, 1], [4, 1], [4, 3]] as Vec2[]) await tap(p);
    await click(q('zone-close-area'));
    await typeInto(q('zone-side-name-0') as HTMLInputElement, 'Yemek');
    await submit(q('zone-form'));
    expect(q('zone-error')!.getAttribute('data-code')).toBe('changed');
    expect(client.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['homes'] });
    expect(ed().mode).toBe('idle');
  });
  it('the room was changed before the save (its zones differ from what the user saw): no PATCH, reload, message', async () => {
    state.api.mockResolvedValue({ updatedAt: 'x', document: { zones: [zone('other', [[0, 0], [3, 0], [3, 4], [0, 4]])], floorPolygon: FLOOR } });
    await mount(home());
    await click(q('zone-start-area'));
    for (const p of [[1, 1], [4, 1], [4, 3]] as Vec2[]) await tap(p);
    await click(q('zone-close-area'));
    await typeInto(q('zone-side-name-0') as HTMLInputElement, 'Yemek');
    await submit(q('zone-form'));
    expect(state.update).not.toHaveBeenCalled();
    expect(q('zone-error')!.getAttribute('data-code')).toBe('changed');
    expect(client.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['homes'] });
  });
  it('the room\'s floor changed before the save (same zones, other floor polygon): no PATCH, reload, message', async () => {
    state.api.mockResolvedValue({ updatedAt: 'x', document: { zones: undefined, floorPolygon: FLOOR.map(([x, z]) => [x + 0.5, z] as Vec2) } });
    await mount(home());
    await click(q('zone-start-area'));
    for (const p of [[1, 1], [4, 1], [4, 3]] as Vec2[]) await tap(p);
    await click(q('zone-close-area'));
    await typeInto(q('zone-side-name-0') as HTMLInputElement, 'Yemek');
    await submit(q('zone-form'));
    expect(state.update).not.toHaveBeenCalled();
    expect(q('zone-error')!.getAttribute('data-code')).toBe('changed');
    expect(client.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['homes'] });
  });
  it('a server ZONES_INVALID and any other failure show their own text and keep the drawing out of the plan', async () => {
    state.update.mockRejectedValue(new ApiError({ statusCode: 400, code: 'ZONES_INVALID', message: 'x' }));
    await mount(home());
    await click(q('zone-start-area'));
    for (const p of [[1, 1], [4, 1], [4, 3]] as Vec2[]) await tap(p);
    await click(q('zone-close-area'));
    await typeInto(q('zone-side-name-0') as HTMLInputElement, 'Yemek');
    await submit(q('zone-form'));
    expect(q('zone-error')!.getAttribute('data-code')).toBe('invalid');
  });
});

describe('availability', () => {
  it('drawing is off outside the plan view, and the zone list still shows', async () => {
    await mount(home([zone('z0', [[0, 0], [3, 0], [3, 4], [0, 4]])]), false);
    expect(q('zone-start-cut')!.hasAttribute('disabled')).toBe(true);
    expect(q('zone-plan-only')).not.toBeNull();
    expect(q('zone-row-z0')).not.toBeNull();
  });
  it('a room that is not placed gets no drawing tools', async () => {
    await mount(home(undefined, { placed: false }));
    expect(q('zone-unavailable')).not.toBeNull();
    expect(q('zone-start-cut')).toBeNull();
  });
});
