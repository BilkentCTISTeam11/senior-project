// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, type RoomDocument } from '@keyif/scene-schema';
import type * as ApiClient from '../../api/client';
import { api, ApiError } from '../../api/client';
import i18n from '../../i18n';
import { resetCatalogMemory } from '../catalogMemory';
import { useEditorStore } from '../editor.store';
import { surfaceRoom } from '../surfaceProducts.fixtures';
import { resetDesignZoneEditForTests, useDesignZoneEdit } from '../designZones/designZones.store';
import { DesignWallsPanel } from './DesignWallsPanel';
import { createWallZone, setNiche } from './designWallActions';
import { resetDesignWallEditForTests, useDesignWallEdit } from './designWalls.store';
import { resetWallThicknessEditForTests } from './wallThickness.store';

vi.mock('../../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: vi.fn() }));
vi.mock('../../lib/device', () => ({ deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
  unobserve() {}
} as unknown as typeof ResizeObserver;

/** LV-8k-1 web: the "Duvar kalınlığı" field of the wall panel (flag VITE_WALL_THICKNESS). surfaceRoom is 3.2 x 3.6, 2.5 m high. */
const walled = (thickness: Record<number, number> = {}, over: Partial<RoomDocument> = {}): RoomDocument =>
  ({ ...surfaceRoom, walls: ['w0', 'w1', 'w2', 'w3'].map((id, i) => ({ id, ...(i in thickness ? { thickness: thickness[i] } : {}) })), ...over }) as RoomDocument;
const door = { id: 'door', wallIndex: 0, type: 'DOOR', offset: 2, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' } as never;

let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
const ed = () => useEditorStore.getState();
const ui = () => useDesignWallEdit.getState();
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null) => act(async () => void (el as HTMLElement).click());
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
};
const set = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const blur = (el: HTMLInputElement) =>
  act(async () => {
    el.focus();
    el.blur();
  });
const type = async (cm: string) => {
  await set(q('wall-thickness-input') as HTMLInputElement, cm);
  await blur(q('wall-thickness-input') as HTMLInputElement);
  await settle();
};
const mountPanel = async () => {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <DesignWallsPanel />
      </QueryClientProvider>,
    );
  });
  await settle();
};
const load = (room: RoomDocument) =>
  ed().load({ designId: 'd', roomId: 'room', name: 'd', version: 1, room, scene: emptyScene('r'), products: [], materialColorEnabled: true, designZonesEnabled: true, designWallsEnabled: true, wallThicknessEnabled: true });
const patches = () => vi.mocked(api).mock.calls.filter(([path, o]) => path === '/rooms/room' && (o as { method?: string } | undefined)?.method === 'PATCH');
/** The server's answer to a PATCH: the room with the thickness of that wall set or cleared. */
const answer = (current: () => RoomDocument) => async (path: string, raw?: unknown) => {
  const options = raw as { method?: string; body?: { wallThickness?: { wallId: string; thickness: number | null }[] } } | undefined;
  if (path === '/rooms/room' && options?.method === 'PATCH') {
    const room = current();
    const edit = options.body!.wallThickness![0]!;
    const walls = room.walls!.map((w) => {
      if (w.id !== edit.wallId) return w;
      const { thickness: _drop, ...rest } = w;
      return edit.thickness === null ? rest : { ...rest, thickness: edit.thickness };
    });
    return { id: 'room', updatedAt: '2026-11-15T10:00:00.000Z', document: { ...room, walls } } as never;
  }
  return { items: [], page: 1, pageSize: 24, total: 0 } as never;
};

beforeEach(async () => {
  resetCatalogMemory();
  resetDesignZoneEditForTests();
  resetDesignWallEditForTests();
  resetWallThicknessEditForTests();
  useDesignZoneEdit.setState({ snapOn: true });
  await i18n.changeLanguage('tr');
  window.localStorage.clear();
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 1));
  vi.stubEnv('VITE_WALL_THICKNESS', '1');
  vi.mocked(api).mockReset().mockImplementation(answer(() => ed().room!));
  load(walled());
  useEditorStore.setState({ sheet: null, readOnly: false });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  ed().load({ designId: 'x', roomId: 'x', name: 'x', version: 1, room: surfaceRoom, scene: emptyScene('x'), products: [] });
});

describe('the flag', () => {
  it('off (the default): no field, nothing is sent, a stored thickness is untouched', async () => {
    vi.stubEnv('VITE_WALL_THICKNESS', '');
    load(walled({ 0: 0.25 }));
    act(() => ui().openPanel('w0'));
    await mountPanel();
    expect(q('design-walls-panel')).not.toBeNull();
    expect(q('wall-thickness')).toBeNull();
    expect(patches()).toHaveLength(0);
    expect(ed().room!.walls![0]).toEqual({ id: 'w0', thickness: 0.25 });
  });

  it('the server flag off (features.wallThickness false): no field even with the build flag on; stored values untouched', async () => {
    ed().load({ designId: 'd', roomId: 'room', name: 'd', version: 1, room: walled({ 0: 0.25 }), scene: emptyScene('r'), products: [], materialColorEnabled: true, designZonesEnabled: true, designWallsEnabled: true, wallThicknessEnabled: false });
    act(() => ui().openPanel('w0'));
    await mountPanel();
    expect(q('design-walls-panel')).not.toBeNull();
    expect(q('wall-thickness')).toBeNull();
    expect(ed().room!.walls![0]).toEqual({ id: 'w0', thickness: 0.25 });
  });

  it('on: the field shows the wall\'s value, the default for a wall without one, and names the wall', async () => {
    load(walled({ 0: 0.25 }, { openings: [door] }));
    act(() => ui().openPanel('w0'));
    await mountPanel();
    expect((q('wall-thickness-input') as HTMLInputElement).value).toBe('25');
    expect(q('wall-thickness')!.textContent).toContain('Duvar kalınlığı');
    expect(q('wall-thickness-hint')!.textContent).toContain('Kapı duvarı');
    await click(container.querySelectorAll('[data-testid="wall-pick"]')[1]!);
    expect((q('wall-thickness-input') as HTMLInputElement).value).toBe('10');
  });
});

describe('typing a thickness', () => {
  beforeEach(async () => {
    act(() => ui().openPanel('w0'));
    await mountPanel();
  });

  it('25 cm sends one PATCH with only that wall (metres), updates the room, and leaves the design layer and its history alone', async () => {
    const past = ed().past.length;
    await type('25');
    expect(patches()).toHaveLength(1);
    expect(patches()[0]![1]).toMatchObject({ method: 'PATCH', body: { wallThickness: [{ wallId: 'w0', thickness: 0.25 }] } });
    expect(patches()[0]![1]).not.toHaveProperty('body.floorPolygon');
    expect(ed().room!.walls![0]).toEqual({ id: 'w0', thickness: 0.25 });
    expect(ed().past.length).toBe(past);
    expect(ed().scene!.designZones ?? []).toHaveLength(0);
    expect((q('wall-thickness-input') as HTMLInputElement).value).toBe('25');
    expect(q('wall-thickness-announce')!.textContent).toBe('Duvar kalınlığı güncellendi');
  });

  it('the niche limit text follows at once: 8 cm by default, 23 cm on a 25 cm wall (from nicheMax, no constant)', async () => {
    act(() => void createWallZone('w0', { u0: 0.5, u1: 1.5, y0: 0.4, y1: 2 }));
    await settle();
    expect(q('wall-thickness-niche')!.textContent).toContain('en çok 8 cm');
    expect(q('wall-niche-cap')!.textContent).toContain('En fazla 8 cm (duvar gövdesi 10 cm');
    await type('25');
    expect(q('wall-thickness-niche')!.textContent).toContain('en çok 23 cm');
    expect(q('wall-niche-cap')!.textContent).toContain('En fazla 23 cm (duvar gövdesi 25 cm');
  });

  it('"Varsayılan (10 cm)" clears the value (a null) and is disabled on a default wall; "Geri al" puts the last change back in one step', async () => {
    expect((q('wall-thickness-default') as HTMLButtonElement).disabled).toBe(true);
    expect(q('wall-thickness-default')!.textContent).toBe('Varsayılan (10 cm)');
    await type('30');
    expect((q('wall-thickness-default') as HTMLButtonElement).disabled).toBe(false);
    await type('40');
    expect(ed().room!.walls![0]!.thickness).toBe(0.4);
    expect(q('wall-thickness-undo')!.textContent).toBe('Kalınlığı geri al');
    await click(q('wall-thickness-undo'));
    await settle();
    expect(ed().room!.walls![0]!.thickness).toBe(0.3);
    await click(q('wall-thickness-default'));
    await settle();
    expect(patches().at(-1)![1]).toMatchObject({ body: { wallThickness: [{ wallId: 'w0', thickness: null }] } });
    expect(ed().room!.walls![0]).toEqual({ id: 'w0' });
    await click(q('wall-thickness-undo'));
    await settle();
    expect(ed().room!.walls![0]!.thickness).toBe(0.3);
  });

  it('typing 10 is the default (a clear); the same value or garbage sends nothing; out of range is refused in words and sends nothing', async () => {
    await type('30');
    const sent = patches().length;
    await type('10');
    expect(patches().at(-1)![1]).toMatchObject({ body: { wallThickness: [{ wallId: 'w0', thickness: null }] } });
    await type('10');
    expect(patches()).toHaveLength(sent + 1);
    await type('5');
    expect(q('wall-thickness-error')!.textContent).toContain('10 ile 60');
    await type('61');
    expect(patches()).toHaveLength(sent + 1);
    expect(ed().room!.walls![0]).toEqual({ id: 'w0' });
    await type('abc');
    expect(patches()).toHaveLength(sent + 1);
  });

  it('a refusal of the server is shown in plain words and the room stays as it was (SHAPE, flag off)', async () => {
    vi.mocked(api).mockReset().mockRejectedValue(new ApiError({ statusCode: 400, code: 'WALL_THICKNESS_INVALID', message: 'x', details: { reason: 'SHAPE', wallId: 'w0' } } as never));
    await type('60');
    expect(q('wall-thickness-error')!.textContent).toContain('odanın şekline sığmıyor');
    expect(ed().room!.walls![0]).toEqual({ id: 'w0' });
    expect((q('wall-thickness-input') as HTMLInputElement).value).toBe('10');
    vi.mocked(api).mockReset().mockRejectedValue(new ApiError({ statusCode: 422, code: 'FEATURE_DISABLED', message: 'x', details: { feature: 'wall-thickness' } } as never));
    await type('20');
    expect(q('wall-thickness-error')!.textContent).toContain('henüz açık değil');
  });
});

describe('notices', () => {
  it('a niche deeper than the new cap: the stored niche is kept and a notice says it is drawn at the cap', async () => {
    load(walled({ 0: 0.25 }));
    act(() => ui().openPanel('w0'));
    await mountPanel();
    act(() => void setNiche(createWallZone('w0', { u0: 0.5, u1: 1.5, y0: 0.4, y1: 2 })!, 20));
    await settle();
    expect(q('wall-thickness-niche-notice')).toBeNull();
    await type('15');
    expect(ed().room!.walls![0]!.thickness).toBe(0.15);
    expect(q('wall-thickness-niche-notice')!.textContent).toContain('1 niş');
    expect(ed().scene!.designZones).toHaveLength(1);
    expect((ed().scene!.designZones![0] as { niche?: number }).niche).toBe(0.2);
  });

  it('thicknesses that cannot be drawn (not a simple outline): the uniform-shell notice', async () => {
    const pocket = [[0, 0], [4, 0], [4, 3], [2.3, 3], [2.3, 2.7], [1.7, 2.7], [1.7, 3], [0, 3]];
    load({ ...walled(), floorPolygon: pocket, walls: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id, i) => ({ id, ...(i === 4 ? { thickness: 0.6 } : {}) })) } as RoomDocument);
    act(() => ui().openPanel('a'));
    await mountPanel();
    expect(q('wall-thickness-uniform')!.textContent).toContain('odanın şekline sığmıyor');
    load(walled({ 0: 0.25 }));
    act(() => ui().openPanel('w0'));
    await mountPanel();
    expect(q('wall-thickness-uniform')).toBeNull();
  });
});
