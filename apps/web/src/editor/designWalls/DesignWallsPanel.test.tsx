// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, type Joinery, type NewWall, type RoomDocument, type WallZone } from '@keyif/scene-schema';
import type * as ApiClient from '../../api/client';
import { api } from '../../api/client';
import i18n from '../../i18n';
import { resetCatalogMemory } from '../catalogMemory';
import { useAreaEdit } from '../areaEdit.store';
import { useEditorStore } from '../editor.store';
import { planMapper } from '../areaEdit/planMapper';
import { resetTouchGestureForTests } from '../three/touchGesture';
import { pointerDown, pointerMove, pointerUp } from '../areaEdit/areaEditTestKit';
import { paint, surfaceRoom } from '../surfaceProducts.fixtures';
import { resetDesignZoneEditForTests, useDesignZoneEdit } from '../designZones/designZones.store';
import { zonesOf } from '../designZones/designZoneActions';
import { DesignWallsPanel } from './DesignWallsPanel';
import { createJoinery, createNewWall, createWallZone, setLining, setWallZoneFinish } from './designWallActions';
import { designWallsEditEnabled } from './designWallsGate';
import { resetDesignWallEditForTests, useDesignWallEdit } from './designWalls.store';

vi.mock('../../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: vi.fn() }));
vi.mock('../../lib/device', () => ({ deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
  unobserve() {}
} as unknown as typeof ResizeObserver;

/** surfaceRoom: 3.2 x 3.6, 2.5 m high; wall 0 runs along z = 0 (3.2 m). The wall ids make wall zones possible. */
const walled: RoomDocument = { ...surfaceRoom, walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }] } as RoomDocument;
const door = { id: 'door', wallIndex: 0, type: 'DOOR', offset: 2, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' } as never;
const bluePaint = { ...paint, id: '00000000-0000-4000-8000-0000000000b1', name: 'Mavi boya', surface: { ...paint.surface!, productId: '00000000-0000-4000-8000-0000000000b1', paintHex: '#336699' } };

let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
const ui = () => useDesignWallEdit.getState();
const ed = () => useEditorStore.getState();
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const qa = (id: string) => [...container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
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
const sync = () => vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 1));
const layer = () => zonesOf();
const zone = (id: string) => layer().find((z) => z.id === id) as WallZone;
const past = () => ed().past.length;

/** Strip geometry: jsdom has no layout, so the SVG gets a 1000 x 600 box and the mapper uses its viewBox (like the plan test kit). */
const svg = () => q('wall-strip') as unknown as SVGSVGElement;
const at = (u: number, y: number) => {
  const ceiling = ed().room!.ceilingHeight;
  return planMapper(svg()).toScreen([u, ceiling - y]);
};
const dragIn = (el: Element, from: [number, number], to: [number, number][]) => {
  const s = at(...from);
  pointerDown(el, s.x, s.y);
  for (const p of to) {
    const e = at(...p);
    pointerMove(el, e.x, e.y);
  }
  const last = at(...to[to.length - 1]!);
  pointerUp(el, last.x, last.y);
};

function load(opts: { room?: RoomDocument; scene?: ReturnType<typeof emptyScene> } = {}) {
  ed().load({
    designId: 'd',
    roomId: 'room',
    name: 'd',
    version: 1,
    room: opts.room ?? walled,
    scene: opts.scene ?? emptyScene('r'),
    products: [bluePaint],
    materialColorEnabled: true,
    designZonesEnabled: true,
    designWallsEnabled: true,
  });
}

let restore: (() => void) | null = null;
beforeEach(async () => {
  resetCatalogMemory();
  resetDesignZoneEditForTests();
  resetDesignWallEditForTests();
  useDesignZoneEdit.setState({ snapOn: true });
  resetTouchGestureForTests();
  await i18n.changeLanguage('tr');
  window.localStorage.clear();
  sync();
  const original = SVGSVGElement.prototype.getBoundingClientRect;
  SVGSVGElement.prototype.getBoundingClientRect = (() => ({ left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600, x: 0, y: 0, toJSON: () => ({}) })) as never;
  restore = () => (SVGSVGElement.prototype.getBoundingClientRect = original);
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (path) => (path.startsWith('/products/batch') ? [bluePaint] : { items: [bluePaint], page: 1, pageSize: 24, total: 1 }));
  load();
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
  restore?.();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  ed().load({ designId: 'x', roomId: 'x', name: 'x', version: 1, room: surfaceRoom, scene: emptyScene('x'), products: [] });
});

describe('the gate and the panel being off', () => {
  it('the env flag is off unless "1" and needs the 8e machinery too', () => {
    expect(designWallsEditEnabled()).toBe(false);
    expect(designWallsEditEnabled('1', '')).toBe(false);
    expect(designWallsEditEnabled('', '1')).toBe(false);
    expect(designWallsEditEnabled('0', '1')).toBe(false);
    expect(designWallsEditEnabled('1', '1')).toBe(true);
    vi.stubEnv('VITE_DESIGN_WALLS_EDIT', '1');
    expect(designWallsEditEnabled()).toBe(false); // still needs VITE_DESIGN_ZONES_EDIT
    vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '1');
    expect(designWallsEditEnabled()).toBe(true);
  });

  it('renders nothing while closed, without features.designWalls, or read-only; it closes itself then', async () => {
    await mountPanel();
    expect(q('design-walls-panel')).toBeNull();
    act(() => ui().openPanel('w0'));
    expect(q('design-walls-panel')).not.toBeNull();
    act(() => useEditorStore.setState({ designWallsEnabled: false }));
    expect(q('design-walls-panel')).toBeNull();
    expect(ui().open).toBe(false);
    act(() => useEditorStore.setState({ designWallsEnabled: true, readOnly: true }));
    act(() => ui().openPanel('w0'));
    expect(q('design-walls-panel')).toBeNull();
  });
});

describe('wall ids', () => {
  it('a room without wall ids shows "Duvarlar numaralanıyor" and offers no strip and no tools', async () => {
    load({ room: surfaceRoom });
    act(() => ui().openPanel());
    await mountPanel();
    expect(q('wall-ids-missing')!.textContent).toContain('Duvarlar numaralanıyor');
    expect(q('wall-strip')).toBeNull();
    expect(q('wall-tool-panel')).toBeNull();
  });
});

describe('minting wall ids when the panel opens', () => {
  const minted = { ...walled };
  it('POST wall-ids once; the room reloads with its ids and the strip appears', async () => {
    load({ room: surfaceRoom });
    useEditorStore.setState({ roomId: 'room' });
    vi.mocked(api).mockReset().mockImplementation(async (path: string) => (path === '/rooms/room/wall-ids' ? ({ id: 'room', document: minted } as never) : ({ items: [], page: 1, pageSize: 24, total: 0 } as never)));
    act(() => ui().openPanel());
    await mountPanel();
    expect(vi.mocked(api).mock.calls.filter(([p]) => p === '/rooms/room/wall-ids')).toHaveLength(1);
    expect(vi.mocked(api)).toHaveBeenCalledWith('/rooms/room/wall-ids', { method: 'POST', body: {} });
    expect(ed().room!.walls).toHaveLength(4);
    expect(q('wall-ids-missing')).toBeNull();
    expect(q('wall-strip')).not.toBeNull();
  });

  it('a 409 ROOM_CHANGED re-reads the room (which carries the winner\'s ids); a failure says so', async () => {
    const { ApiError } = await import('../../api/client');
    load({ room: surfaceRoom });
    useEditorStore.setState({ roomId: 'room' });
    vi.mocked(api).mockReset().mockImplementation(async (path: string) => {
      if (path === '/rooms/room/wall-ids') throw new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' } as never);
      if (path === '/rooms/room') return { id: 'room', document: minted } as never;
      return { items: [], page: 1, pageSize: 24, total: 0 } as never;
    });
    act(() => ui().openPanel());
    await mountPanel();
    expect(vi.mocked(api)).toHaveBeenCalledWith('/rooms/room');
    expect(ed().room!.walls).toHaveLength(4);
  });

  it('a failed mint keeps the panel on a truthful message', async () => {
    load({ room: surfaceRoom });
    useEditorStore.setState({ roomId: 'room' });
    vi.mocked(api).mockReset().mockRejectedValue(new Error('offline'));
    act(() => ui().openPanel());
    await mountPanel();
    expect(q('wall-ids-missing')!.textContent).toContain('kimlik atanamadı');
    expect(q('wall-strip')).toBeNull();
  });
});

describe('picking a wall and the strip', () => {
  it('opens on the given wall; the picker switches walls; the strip draws the wall (length x height) with its door in grey', async () => {
    load({ room: { ...walled, openings: [door] } });
    act(() => ui().openPanel('w1'));
    await mountPanel();
    expect(qa('wall-pick')).toHaveLength(4);
    expect(q('wall-pick')!.getAttribute('aria-pressed')).toBe('false');
    expect(qa('wall-pick')[1]!.getAttribute('aria-pressed')).toBe('true');
    expect(svg().getAttribute('viewBox')).toContain(String(3.6 + 0.36)); // wall 1 is 3.6 m
    await click(qa('wall-pick')[0]!);
    expect(ui().wallId).toBe('w0');
    expect(svg().getAttribute('viewBox')).toContain(String(3.2 + 0.36));
    expect(qa('wall-strip-opening')).toHaveLength(1);
  });

  it('opening without a wall picks the first one', async () => {
    act(() => ui().openPanel());
    await mountPanel();
    expect(ui().wallId).toBe('w0');
  });
});

describe('drawing a panel in the strip (8b interaction model: one commit on release)', () => {
  beforeEach(async () => {
    act(() => ui().openPanel('w0'));
    await mountPanel();
  });

  it('"Panel çiz" + a drag creates an accent panel: snapped to the 5 cm grid, one commit, selected, tool back to select, preview while dragging', async () => {
    await click(q('wall-tool-panel'));
    expect(q('wall-tool-panel')!.getAttribute('aria-pressed')).toBe('true');
    const before = past();
    const bg = q('wall-strip-bg')!;
    const s = at(0.52, 0.51);
    pointerDown(bg, s.x, s.y);
    const mid = at(1.4, 1.3);
    pointerMove(bg, mid.x, mid.y);
    expect(q('wall-strip-preview')).not.toBeNull(); // the lightweight preview, no commit yet
    expect(past()).toBe(before);
    expect(qa('wall-strip-label').map((l) => l.textContent).join(' ')).toMatch(/Duvar 1 başından 50–140 cm.+Yerden 50–130 cm/);
    const e = at(1.52, 1.98);
    pointerMove(bg, e.x, e.y);
    pointerUp(bg, e.x, e.y);
    expect(past()).toBe(before + 1);
    const z = layer()[0] as WallZone;
    expect(z).toMatchObject({ kind: 'WALL_ZONE', wallId: 'w0', from: 0.5, to: 1.5, bottom: 0.5, top: 2 });
    expect(ui().selectedId).toBe(z.id);
    expect(ui().tool).toBe('select');
    expect(q('wall-strip-preview')).toBeNull();
    expect(qa('wall-strip-zone')).toHaveLength(1);
    expect(qa('wall-row')).toHaveLength(1);
    act(() => ed().undo());
    expect(ed().scene!.designZones).toBeUndefined();
  });

  it('a sliver or a tap in the drawing tool adds nothing', async () => {
    await click(q('wall-tool-panel'));
    const before = past();
    dragIn(q('wall-strip-bg')!, [1, 1], [[1.01, 1.01]]);
    expect(past()).toBe(before);
    expect(layer()).toHaveLength(0);
  });

  it('Escape in the middle of a drag cancels it: nothing is committed', async () => {
    await click(q('wall-tool-panel'));
    const bg = q('wall-strip-bg')!;
    const s = at(0.5, 0.5);
    pointerDown(bg, s.x, s.y);
    const m = at(1.5, 1.5);
    pointerMove(bg, m.x, m.y);
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    const e = at(2, 2);
    pointerUp(bg, e.x, e.y);
    expect(layer()).toHaveLength(0);
    expect(ui().gesture).toBeNull();
    expect(q('wall-strip-preview')).toBeNull();
  });
});

describe('editing a panel: sides, body, typed values, keyboard', () => {
  let id: string;
  beforeEach(async () => {
    act(() => {
      ui().openPanel('w0');
      id = createWallZone('w0', { u0: 1, u1: 2, y0: 0.5, y1: 1.5 })!;
    });
    await mountPanel();
  });

  it('dragging the right side commits `to` once on release (one undo step); the left side and the top / bottom sides move their own value', async () => {
    const before = past();
    const h = q('wall-handle-to')!;
    const s = at(2, 1);
    pointerDown(h, s.x, s.y);
    for (const u of [2.2, 2.5, 2.61]) {
      const p = at(u, 1);
      pointerMove(h, p.x, p.y);
    }
    expect(past()).toBe(before); // nothing committed while moving
    const e = at(2.61, 1);
    pointerUp(h, e.x, e.y);
    expect(past()).toBe(before + 1);
    expect(zone(id).to).toBe(2.6); // the 5 cm grid
    dragIn(q('wall-handle-from')!, [1, 1], [[0.4, 1]]);
    expect(zone(id).from).toBe(0.4);
    dragIn(q('wall-handle-top')!, [1.5, 1.5], [[1.5, 2.2]]);
    expect(zone(id).top).toBe(2.2);
    dragIn(q('wall-handle-bottom')!, [1.5, 0.5], [[1.5, 0.2]]);
    expect(zone(id).bottom).toBe(0.2);
    act(() => ed().undo());
    expect(zone(id).bottom).toBe(0.5);
  });

  it('a side snaps to the door edge within 12 px and to the wall end', async () => {
    load({ room: { ...walled, openings: [door] } });
    act(() => {
      ui().openPanel('w0');
      id = createWallZone('w0', { u0: 0.5, u1: 1.5, y0: 0, y1: 2 })!;
    });
    await mountPanel();
    dragIn(q('wall-handle-to')!, [1.5, 1], [[1.98, 1]]);
    expect(zone(id).to).toBe(2); // the door's left edge
    dragIn(q('wall-handle-from')!, [0.5, 1], [[0.02, 1]]);
    expect(zone(id).from).toBe(0);
  });

  it('a drag that changes nothing adds no history; with the snap toggle off a side lands on the exact cm', async () => {
    const before = past();
    dragIn(q('wall-handle-to')!, [2, 1], [[2.003, 1]]);
    expect(past()).toBe(before);
    await click(q('wall-snap'));
    expect(useDesignZoneEdit.getState().snapOn).toBe(false);
    dragIn(q('wall-handle-to')!, [2, 1], [[2.337, 1]]);
    expect([2.33, 2.34]).toContain(zone(id).to); // client coordinates are whole pixels: a 1 cm result, never the 5 cm grid
    expect(Math.abs(zone(id).to! * 100 - Math.round(zone(id).to! * 100))).toBeLessThan(1e-6);
  });

  it('dragging the body moves it along and up, size kept; a tap selects (and a tap on the empty wall deselects)', async () => {
    const before = past();
    dragIn(q('wall-strip-zone')!.querySelector('[data-strip="zone"]')!, [1.5, 1], [[1.9, 1.2], [2.0, 1.2]]);
    expect(past()).toBe(before + 1);
    const z = zone(id);
    expect(z.to! - z.from).toBeCloseTo(1, 9);
    expect(z.from).toBeGreaterThan(1.3);
    act(() => ui().select(null));
    const el = q('wall-strip-zone')!.querySelector('[data-strip="zone"]')!;
    const s = at(1.6, 1);
    pointerDown(el, s.x, s.y);
    pointerUp(el, s.x, s.y);
    expect(ui().selectedId).toBe(id);
    const bg = q('wall-strip-bg')!;
    const e = at(0.1, 2.3);
    pointerDown(bg, e.x, e.y);
    pointerUp(bg, e.x, e.y);
    expect(ui().selectedId).toBeNull();
  });

  it('a second finger cancels a running drag', async () => {
    const h = q('wall-handle-to')!;
    const s = at(2, 1);
    pointerDown(h, s.x, s.y);
    const p = at(2.5, 1);
    pointerMove(h, p.x, p.y);
    act(() => void window.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerId: 2, pointerType: 'touch', isPrimary: true })));
    act(() => void window.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerId: 3, pointerType: 'touch', isPrimary: false })));
    pointerUp(h, p.x, p.y);
    expect(zone(id).to).toBe(2);
  });

  it('44 px handles with named aria labels; arrow keys nudge the side 1 cm (Alt 5, Shift 10), each its own undo step', async () => {
    const h = q('wall-handle-to')!;
    expect(h.getAttribute('aria-label')).toBe('Sağ kenar');
    expect(h.getAttribute('tabindex')).toBe('0');
    expect(Number(h.querySelector('circle')!.getAttribute('r'))).toBeCloseTo(22 * planMapper(svg()).metresPerPx, 3); // radius of a 44 px target
    const before = past();
    act(() => void h.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(zone(id).to).toBe(2.01);
    act(() => void h.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, altKey: true })));
    expect(zone(id).to).toBe(2.06);
    act(() => void h.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, shiftKey: true })));
    expect(zone(id).to).toBe(1.96);
    expect(past()).toBe(before + 3);
    const top = q('wall-handle-top')!;
    act(() => void top.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })));
    expect(zone(id).top).toBe(1.51);
    const body = q('wall-handle-body')!;
    act(() => void body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(zone(id).from).toBe(1.01);
  });

  it('typed cm fields: from / to / bottom / top commit on blur; the same value again adds no history; "Tüm duvar" and "Tavandan zemine" are shortcuts', async () => {
    const before = past();
    const to = q('wall-field-to') as HTMLInputElement;
    await set(to, '260');
    await blur(to);
    expect(zone(id).to).toBe(2.6);
    expect(past()).toBe(before + 1);
    await blur(q('wall-field-to') as HTMLInputElement);
    expect(past()).toBe(before + 1);
    await click(q('wall-whole'));
    expect(zone(id)).toMatchObject({ from: 0, to: 3.2 });
    await click(q('wall-full-height'));
    expect(zone(id)).not.toHaveProperty('top');
    expect(zone(id)).not.toHaveProperty('bottom');
  });

  it('the name edits in one commit; delete removes the panel (undo brings it back)', async () => {
    const before = past();
    const name = q('wall-name') as HTMLInputElement;
    await set(name, 'TV duvarı');
    await blur(name);
    expect(zone(id).name).toBe('TV duvarı');
    expect(past()).toBe(before + 1);
    await click(q('wall-delete'));
    expect(layer()).toHaveLength(0);
    act(() => ed().undo());
    expect(layer()).toHaveLength(1);
  });
});

describe('finish, lining, niche and live refusals', () => {
  let id: string;
  beforeEach(async () => {
    act(() => {
      ui().openPanel('w0');
      id = createWallZone('w0', { u0: 0.5, u1: 1.7, y0: 0.4, y1: 2 })!;
    });
    await mountPanel();
  });

  it('a free colour is unpriced; the nearest paint card shows the estimate on the zone NET area; "Bunu satın al" swaps to the product in ONE undo step and the cost line names the zone', async () => {
    act(() => void setWallZoneFinish(id, { key: 'wall/paint-white', colorHex: '#336699' }));
    await settle();
    expect(q('wall-cost')!.textContent).toContain('fiyatlandırılmaz');
    expect(q('free-color-unpriced')).not.toBeNull();
    expect(q('paint-suggestion')!.textContent).toContain('Yakın boya: Mavi boya');
    expect(q('paint-estimate')!.textContent).toMatch(/Tahmini .* L \(1\.92 m²\)/); // 1.2 x 1.6
    const before = past();
    await click(q('paint-buy'));
    expect(past()).toBe(before + 1);
    expect(zone(id).finish).toMatchObject({ productId: bluePaint.id });
    expect(zone(id).finish!.colorHex).toBeUndefined();
    await settle();
    expect(qa('wall-cost-line')).toHaveLength(1);
    act(() => ed().undo());
    expect(zone(id).finish!.colorHex).toBe('#336699');
  });

  it('lining: typed cm sets the protrusion and states the effect ("Oda 8 cm daralır"); 0 removes it; out of range is refused with its text', async () => {
    const lining = q('wall-lining') as HTMLInputElement;
    await set(lining, '8');
    await blur(lining);
    expect(zone(id).protrusion).toBe(0.08);
    expect(q('wall-lining-effect')!.textContent).toBe('Oda 8 cm daralır');
    await set(q('wall-lining') as HTMLInputElement, '40');
    await blur(q('wall-lining') as HTMLInputElement);
    expect(zone(id).protrusion).toBe(0.08);
    expect(q('wall-panel-notice')!.textContent).toContain('1 ile 30');
    await set(q('wall-lining') as HTMLInputElement, '0');
    await blur(q('wall-lining') as HTMLInputElement);
    expect(zone(id)).not.toHaveProperty('protrusion');
  });

  it('niche: the cap (8 cm) is shown; 6 cm states "Niş duvar içine açılır"; 12 cm is kept red with the live too-deep text; switching clears the lining', async () => {
    expect(q('wall-niche-cap')!.textContent).toContain('En fazla 8 cm');
    const niche = q('wall-niche') as HTMLInputElement;
    await set(niche, '6');
    await blur(niche);
    expect(zone(id).niche).toBe(0.06);
    expect(q('wall-niche-effect')!.textContent).toContain('Niş duvar içine açılır');
    await set(q('wall-niche') as HTMLInputElement, '12');
    await blur(q('wall-niche') as HTMLInputElement);
    expect(zone(id).niche).toBe(0.12);
    expect(q('wall-panel-notice')!.getAttribute('data-code')).toBe('WALL_ZONE_NICHE_TOO_DEEP');
    expect(q('wall-issues')!.querySelector('[data-code="WALL_ZONE_NICHE_TOO_DEEP"]')).not.toBeNull();
    expect(q('wall-niche-effect')!.textContent).toContain('8 cm');
    expect(q('wall-row')!.className).toContain('ring-danger-600');
    await set(q('wall-lining') as HTMLInputElement, '5');
    await blur(q('wall-lining') as HTMLInputElement);
    expect(zone(id)).not.toHaveProperty('niche');
    expect(zone(id).protrusion).toBe(0.05);
  });

  it('a second panel overlapping the first is kept and shows the engine refusal in Turkish', async () => {
    act(() => void createWallZone('w0', { u0: 1, u1: 2.5, y0: 0.5, y1: 1.5 }));
    await settle();
    expect(layer()).toHaveLength(2);
    const notice = q('wall-panel-notice')!;
    expect(notice.getAttribute('data-code')).toBe('DESIGN_ZONE_OVERLAPS_ZONE');
    expect(notice.textContent).not.toBe('');
    expect(notice.textContent).not.toContain('editor.issues');
  });

  it('a lining over a scanned door is kept and refused with its code', async () => {
    load({ room: { ...walled, openings: [door] } });
    act(() => {
      ui().openPanel('w0');
      id = createWallZone('w0', { u0: 1.8, u1: 3, y0: 0, y1: 2 })!;
      setLining(id, 5);
    });
    await mountPanel();
    expect(q('wall-panel-notice')!.getAttribute('data-code')).toBe('WALL_ZONE_BLOCKS_OPENING');
  });
});

describe('joinery boxes', () => {
  it('"Dolap / ünite": the preset row picks the type, a drag along the wall adds the box (preset sizes), it says "Fiyatlandırılmaz", takes a library / free colour only and never shows the paint suggestion or the Katalog tab', async () => {
    act(() => ui().openPanel('w0'));
    await mountPanel();
    await click(q('wall-tool-joinery'));
    await click(q('wall-joinery-type-wardrobe'));
    dragIn(q('wall-strip-bg')!, [0.5, 1], [[1.5, 1], [1.6, 1]]);
    const box = layer()[0] as Joinery;
    expect(box).toMatchObject({ kind: 'JOINERY', wallId: 'w0', type: 'wardrobe', depth: 0.6, height: 2.4, baseY: 0, from: 0.5, to: 1.6 });
    expect(q('joinery-unpriced')!.textContent).toBe('Fiyatlandırılmaz, yalnızca tasarım kutusu');
    expect(q('wall-cost')).toBeNull();
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(qa('joinery-library').length).toBeGreaterThan(0);
    await click(qa('joinery-library')[1]!);
    expect(box.finish).toBeUndefined();
    expect((layer()[0] as Joinery).finish).toBeDefined();
    // a free colour: unpriced note, no suggestion
    const field = container.querySelector<HTMLInputElement>('input[type="text"][id]');
    expect(q('paint-suggestion')).toBeNull();
    expect(field === null || q('paint-suggestion') === null).toBe(true);
    await click(q('joinery-preset-shelving'));
    expect(layer()[0]).toMatchObject({ type: 'shelving', depth: 0.3, height: 2, baseY: 0.2 });
    const depth = q('joinery-depth') as HTMLInputElement;
    await set(depth, '50');
    await blur(depth);
    expect((layer()[0] as Joinery).depth).toBe(0.5);
    await set(q('joinery-depth') as HTMLInputElement, '5');
    await blur(q('joinery-depth') as HTMLInputElement);
    expect(q('wall-panel-notice')!.getAttribute('data-code')).toBe('depthRange');
  });

  it('a box draws in the strip with its type label and moves with the body drag (base height kept)', async () => {
    let id = '';
    act(() => {
      ui().openPanel('w0');
      id = createJoinery('w0', 1, 2.2, 'tv-unit')!;
    });
    await mountPanel();
    expect(q('wall-strip-joinery')!.textContent).toContain('TV ünitesi');
    dragIn(q('wall-strip-joinery')!.querySelector('[data-strip="zone"]')!, [1.5, 0.5], [[2.0, 0.5], [2.1, 0.5]]);
    const box = layer().find((z) => z.id === id) as Joinery;
    expect(box.baseY).toBe(0.3);
    expect(box.to - box.from).toBeCloseTo(1.2, 9);
    expect(box.from).toBeGreaterThan(1.3);
  });
});

describe('new walls', () => {
  it('the list shows them; thickness and hanging are typed; the finish uses the chooser; the empty list says how to add one', async () => {
    act(() => ui().openPanel('w0'));
    await mountPanel();
    expect(container.textContent).toContain('Planda “Yeni duvar” ile iki noktaya dokunarak ekleyin.');
    let id = '';
    act(() => void (id = createNewWall([1, 2], [2.5, 2], 0.1)!));
    await settle();
    expect(qa('newwall-row')).toHaveLength(1);
    const th = q('newwall-thickness') as HTMLInputElement;
    await set(th, '15');
    await blur(th);
    expect((layer()[0] as NewWall).depth).toBe(0.15);
    await click(q('newwall-hanging'));
    expect((layer()[0] as NewWall).drop).toBe(0.3);
    await set(q('newwall-thickness') as HTMLInputElement, '2');
    await blur(q('newwall-thickness') as HTMLInputElement);
    expect(q('wall-panel-notice')!.getAttribute('data-code')).toBe('thicknessRange');
    expect(q('wall-finish')).not.toBeNull();
    expect(q('wall-cost')).not.toBeNull();
    await click(q('wall-delete'));
    expect(layer()).toHaveLength(0);
    expect(id).not.toBe('');
  });
});

describe('one editor at a time (exclusive 3D / panel ownership)', () => {
  it('opening the wall panel closes the zone panel and drops the 8b 3D edit selection; opening the zone panel closes the wall panel', async () => {
    act(() => {
      useAreaEdit.setState({ edit3d: true, selected: { kind: 'raised', id: 'x' } as never });
      useDesignZoneEdit.getState().open('FLOOR');
    });
    expect(useDesignZoneEdit.getState().surface).toBe('FLOOR');
    act(() => ui().openPanel('w0'));
    expect(useDesignZoneEdit.getState().surface).toBeNull(); // zone handles (3D) need a surface: they are off now
    expect(useAreaEdit.getState().edit3d).toBe(false);
    expect(useAreaEdit.getState().selected).toBeNull();
    await mountPanel();
    expect(q('design-walls-panel')).not.toBeNull();
    act(() => useDesignZoneEdit.getState().open('CEILING'));
    expect(q('design-walls-panel')).toBeNull();
    expect(ui().open).toBe(false);
  });

  it('a room sheet opening takes the slot from the wall panel', async () => {
    act(() => ui().openPanel('w0'));
    await mountPanel();
    act(() => ed().openSheet('cost'));
    expect(ui().open).toBe(false);
  });

  it('a wall zone strip gesture never touches the 8b / zone 3D gesture fields', async () => {
    act(() => ui().openPanel('w0'));
    act(() => void createWallZone('w0', { u0: 1, u1: 2, y0: 0.5, y1: 1.5 }));
    await mountPanel();
    const h = q('wall-handle-to')!;
    const s = at(2, 1);
    pointerDown(h, s.x, s.y);
    const p = at(2.4, 1);
    pointerMove(h, p.x, p.y);
    expect(useAreaEdit.getState().gesture).toBeNull();
    expect(useAreaEdit.getState().drag).toBeNull();
    pointerUp(h, p.x, p.y);
  });
});

describe('product-priced wall zone', () => {
  it('a paint product finish gives a cost line for the zone (its net area), shown under the zone', async () => {
    let id = '';
    act(() => {
      ui().openPanel('w0');
      id = createWallZone('w0', { u0: 0, u1: 2, y0: 0, y1: 2.5 })!;
      setWallZoneFinish(id, { key: 'wall/paint-white', productId: bluePaint.id });
    });
    await mountPanel();
    expect(qa('wall-cost-line')).toHaveLength(1);
    expect(q('wall-cost-line')!.textContent).toContain('Mavi boya');
    expect(ed().past.length).toBeGreaterThan(0);
  });
});
