// @vitest-environment jsdom
/* P3-6h h2c: level chips, frozen fit, stair drag, warnings with the floor fix, railing pictures and styles. */
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import type * as HomesApi from './homes.api';
import type { HomeDetail } from './homes.api';
import type { HomeDollhouseProps } from './HomeDollhouse';
import { levelFloorReference, spaceFocus, stairFocus, STAIR_PRESETS } from '@keyif/scene-engine';
import { StairEditorPanel, type StairEditorCloseReason } from './StairEditorPanel';

const api = vi.hoisted(() => ({ add: vi.fn(), update: vi.fn(), del: vi.fn(), space: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o?.value !== undefined ? `${key}|${String(o.value)}` : key), i18n: { resolvedLanguage: 'en' } }),
}));
vi.mock('./homes.api', async (importOriginal) => ({
  ...(await importOriginal<typeof HomesApi>()),
  addStair: (...a: unknown[]) => api.add(...a),
  updateStair: (...a: unknown[]) => api.update(...a),
  deleteStair: (...a: unknown[]) => api.del(...a),
  updateSpace: (...a: unknown[]) => api.space(...a),
}));
const stub = vi.hoisted(() => ({ props: [] as unknown[] }));
vi.mock('./HomeDollhouse', () => ({
  default: (p: HomeDollhouseProps) => { stub.props.push(p); return <div data-testid="dollhouse-stub" />; },
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const hall = [[0, 0], [3, 0], [3, 1.64], [0, 1.64]];
const big = [[0, 0], [6, 0], [6, 4], [0, 4]];
const space = (id: string, levelId: string, name: string, poly: number[][], extra: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name, floorPolygon: poly, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [], hasCapturedStairs: true },
  ...extra,
});
const baseHome = (connections: unknown[] = [], spaces?: unknown[]) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '', updatedAt: 'T0',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 2.8, sortOrder: 1 }],
  spaces: spaces ?? [space('s-a', 'l1', 'Hall', hall, { kind: 'STAIR_HALL' }), space('s-b', 'l1', 'Salon', big), space('s-c', 'l2', 'Landing', big), space('s-d', 'l1', 'Kitchen', big)],
  connections,
}) as unknown as HomeDetail;
const params = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 };
const row = (id: string, a: string, b: string, p: unknown = params) => ({ id, kind: 'STAIR', spaceAId: a, spaceBId: b, openingAId: null, openingBId: null, stale: false, params: p, source: 'USER' });

let root: ReturnType<typeof createRoot>;
let el: HTMLElement;
let closed: StairEditorCloseReason[];
let client: QueryClient;
async function mount(home: HomeDetail, connectionId: string | null = null) {
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  closed = [];
  client = new QueryClient();
  await act(async () => { root.render(<QueryClientProvider client={client}><StairEditorPanel home={home} connectionId={connectionId} onClose={(r) => closed.push(r)} /></QueryClientProvider>); });
}
async function rerender(home: HomeDetail, connectionId: string | null = null) {
  await act(async () => { root.render(<QueryClientProvider client={client}><StairEditorPanel home={home} connectionId={connectionId} onClose={(r) => closed.push(r)} /></QueryClientProvider>); });
}
afterEach(() => { act(() => root.unmount()); el.remove(); vi.restoreAllMocks(); });
beforeEach(() => {
  stub.props.length = 0;
  api.add.mockReset().mockResolvedValue({});
  api.update.mockReset().mockResolvedValue({});
  api.del.mockReset().mockResolvedValue(undefined);
  api.space.mockReset().mockResolvedValue({});
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 800, height: 520, right: 800, bottom: 520, x: 0, y: 0, toJSON: () => ({}) });
});

const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (target: Element | null | undefined) => { await act(async () => { target!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };
const radio = (id: string) => q(`stair-${id}`) as HTMLInputElement;
const select = async (id: string, v: string) => {
  await act(async () => {
    const s = q(id) as HTMLSelectElement;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(s, v);
    s.dispatchEvent(new Event('change', { bubbles: true }));
  });
};
const open3d = async () => { await click([...el.querySelectorAll('[role="tab"]')][1]); await act(async () => { await Promise.resolve(); }); };
const last = () => stub.props.at(-1) as HomeDollhouseProps;
const saved = () => api.add.mock.calls.at(-1)![2].params;

const lastFocus = () => last().focus;
const approx = (a: { target: { x: number; y: number; z: number }; radius: number } | undefined, b: { target: { x: number; y: number; z: number }; radius: number } | null) => {
  expect(a).toBeTruthy();
  expect(b).toBeTruthy();
  expect(a!.target.x).toBeCloseTo(b!.target.x, 6);
  expect(a!.target.y).toBeCloseTo(b!.target.y, 6);
  expect(a!.target.z).toBeCloseTo(b!.target.z, 6);
  expect(a!.radius).toBeCloseTo(b!.radius, 6);
};
const chipPressed = (id: string) => q(`stair-level-chip-${id}`)!.getAttribute('aria-pressed');

// ---- h2.1 level chips ------------------------------------------------------------------------------------------------

it('3B chips: "Tümü" and one per level from lower to upper; the default is the lower level alone, a chip sets level, mode and focus', async () => {
  const home = baseHome();
  await mount(home);
  await open3d();
  expect([...q('stair-level-chips')!.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['homes.stairs.editor.levelAll', 'Ground', 'First']);
  expect(chipPressed('l1')).toBe('true');
  expect(chipPressed('all')).toBe('false');
  expect(last()).toMatchObject({ levelId: 'l1', levelMode: 'only', highlightSpaceIds: { lower: 's-a', upper: 's-c' } });
  approx(lastFocus(), spaceFocus(home, 's-a'));
  await click(q('stair-level-chip-l2'));
  expect(chipPressed('l2')).toBe('true');
  expect(last()).toMatchObject({ levelId: 'l2', levelMode: 'only' });
  approx(lastFocus(), spaceFocus(home, 's-c'));
  await click(q('stair-level-chip-all'));
  expect(last()).toMatchObject({ levelId: 'l2', levelMode: 'upTo' });
  approx(lastFocus(), stairFocus(home, { spaceAId: 's-a', spaceBId: 's-c' }));
  await click(q('stair-level-chip-l1'));
  expect(last()).toMatchObject({ levelId: 'l1', levelMode: 'only' });
});

it('choosing a lower or upper room in the form switches to that level chip and frames the room', async () => {
  const home = baseHome();
  await mount(home);
  await open3d();
  await click(q('stair-level-chip-all'));
  await select('stair-space-lower', 's-b');
  expect(chipPressed('l1')).toBe('true');
  expect(last()).toMatchObject({ levelId: 'l1', levelMode: 'only', highlightSpaceIds: { lower: 's-b', upper: 's-c' } });
  approx(lastFocus(), spaceFocus(home, 's-b'));
  await select('stair-space-upper', 's-c');
  expect(chipPressed('l2')).toBe('true');
  expect(last()).toMatchObject({ levelId: 'l2', levelMode: 'only' });
  approx(lastFocus(), spaceFocus(home, 's-c'));
});

// ---- h2.2 plan: frozen fit, drag, rotate -----------------------------------------------------------------------------

const frames: (() => void)[] = [];
const ptr = (type: string, c: [number, number], buttons = 1) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: c[0], clientY: c[1], button: 0, buttons });
const footprintCentre = (): [number, number] => {
  const pts = (q('home-plan-stair-drag-c1')!.getAttribute('points') ?? '').trim().split(/\s+/).map((p) => p.split(',').map(Number) as [number, number]);
  return [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
};
const dragBy = async (grab: [number, number], delta: [number, number]) => {
  const svg = el.querySelector('svg[tabindex]')!;
  const c = footprintCentre();
  const down: [number, number] = [Math.round(c[0] + grab[0]), Math.round(c[1] + grab[1])];
  await act(async () => { svg.dispatchEvent(ptr('pointerdown', down)); });
  await act(async () => { svg.dispatchEvent(ptr('pointermove', [down[0] + delta[0], down[1] + delta[1]])); });
  await act(async () => { while (frames.length) frames.shift()!(); });
  await act(async () => { svg.dispatchEvent(ptr('pointerup', [down[0] + delta[0], down[1] + delta[1]], 0)); });
};
const roomPoints = () => q('home-plan-room-s-b')!.querySelector('polygon')!.getAttribute('points');
// A roomy lower room (10 x 10 m): the stair is edited and dragged inside it (STAIR_FOOTPRINT_OUTSIDE_ROOM blocks a Save outside the lower room).
const roomy = [[0, -1], [10, -1], [10, 10], [0, 10]];
const editHome = () => baseHome([row('c1', 's-b', 's-c', { ...params, origin: [2, 2] })], [space('s-a', 'l1', 'Hall', hall, { kind: 'STAIR_HALL' }), space('s-b', 'l1', 'Salon', roomy), space('s-c', 'l2', 'Landing', roomy), space('s-d', 'l1', 'Kitchen', big)]);
const savedOrigin = async () => { await click(q('stair-save')); return api.update.mock.calls.at(-1)![3].params.origin as [number, number]; };

beforeEach(() => {
  frames.length = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', () => {});
});
afterEach(() => { vi.unstubAllGlobals(); });

it('dragging the stair on the plan keeps the grab offset, pushes ONE undo entry and no move after it does', async () => {
  await mount(editHome(), 'c1');
  expect(q('stair-drag-hint')!.textContent).toBe('homes.stairs.editor.dragHint');
  expect((q('stair-undo') as HTMLButtonElement).disabled).toBe(true);
  // Grabbed at the centre, then 40 px right.
  await dragBy([0, 0], [40, 0]);
  const centreDrag = await savedOrigin();
  expect(centreDrag[0]).toBeGreaterThan(2);
  expect(centreDrag[1]).toBeCloseTo(2, 2);
  expect((q('stair-undo') as HTMLButtonElement).disabled).toBe(false);
  const moved = footprintCentre();
  await click(q('stair-undo')); // one undo returns to where the drag began: not dirty again, the footprint is back
  expect((q('stair-undo') as HTMLButtonElement).disabled).toBe(true);
  expect((q('stair-save') as HTMLButtonElement).disabled).toBe(true);
  expect(footprintCentre()[0]).toBeLessThan(moved[0] - 5);
  act(() => root.unmount()); el.remove();
  // Grabbed 12 px right and 6 px below the centre: the stair moves by the same 40 px, it does not jump to the pointer.
  await mount(editHome(), 'c1');
  await dragBy([12, 6], [40, 0]);
  const offsetDrag = await savedOrigin();
  expect(offsetDrag[0]).toBeCloseTo(centreDrag[0], 1);
  expect(offsetDrag[1]).toBeCloseTo(centreDrag[1], 1);
});

it('a click on the stair that moves nothing leaves no undo entry and the stair is not dirty', async () => {
  await mount(editHome(), 'c1');
  const svg = el.querySelector('svg[tabindex]')!;
  const c = footprintCentre();
  const at: [number, number] = [Math.round(c[0]), Math.round(c[1])];
  await act(async () => { svg.dispatchEvent(ptr('pointerdown', at)); });
  await act(async () => { svg.dispatchEvent(ptr('pointerup', at, 0)); });
  expect((q('stair-undo') as HTMLButtonElement).disabled).toBe(true);
  expect((q('stair-save') as HTMLButtonElement).disabled).toBe(true);
});

it('the plan does not rescale while the stair moves (fitExtent is frozen per session)', async () => {
  await mount(editHome(), 'c1');
  const before = roomPoints();
  expect(before).toBeTruthy();
  await dragBy([0, 0], [400, 150]); // the stair ends up well outside the rooms
  await click(q('stair-right'));
  await click(q('stair-down'));
  expect(roomPoints()).toBe(before);
});

it('R rotates the stair a quarter turn (Shift+R back) when the plan is focused', async () => {
  await mount(editHome(), 'c1');
  const svg = el.querySelector('svg[tabindex]')!;
  const outline = () => q('home-plan-stair-drag-c1')!.getAttribute('points');
  const start = outline();
  await act(async () => { svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true })); });
  const turned = outline();
  expect(turned).not.toBe(start);
  await click(q('stair-save'));
  expect(Math.abs(api.update.mock.calls.at(-1)![3].params.direction)).toBeCloseTo(Math.PI / 2, 5);
  await act(async () => { svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'R', shiftKey: true, bubbles: true, cancelable: true })); });
  expect(outline()).toBe(start);
});

it('the preview column is pinned at every width (bounded 45dvh block first when single column, lg sticky column) and the 3B card is lg:h-72', async () => {
  await mount(baseHome());
  const column = q('stair-right-column')!;
  for (const c of ['sticky', 'top-0', 'order-first', 'max-h-[45dvh]', 'overflow-y-auto', 'lg:top-4', 'lg:order-none', 'lg:self-start', 'lg:max-h-[calc(100dvh-2rem)]']) expect(column.classList.contains(c), c).toBe(true);
  await open3d();
  expect(q('stair-3d')!.classList.contains('lg:h-72')).toBe(true);
  expect(q('stair-3d')!.classList.contains('lg:h-96')).toBe(false);
});

// ---- h2.8 warnings and the floor fix ---------------------------------------------------------------------------------

it('a stair that overlaps another stair shows the overlap warning', async () => {
  await mount(baseHome([row('c1', 's-b', 's-c'), row('c2', 's-b', 's-c')]), 'c1');
  // P3-6k: an error now, naming the other stair.
  expect(q('stair-warning-STAIR_OVERLAP')!.textContent).toBe('homes.stairs.editor.overlapWith');
  expect(q('stair-issue-STAIR_OVERLAP')!.textContent).toBe('homes.stairs.editor.issueOverlap');
  expect((q('stair-save') as HTMLButtonElement).disabled).toBe(true);
  act(() => root.unmount()); el.remove();
  await mount(baseHome([row('c1', 's-b', 's-c')]), 'c1');
  expect(q('stair-warning-STAIR_OVERLAP')).toBeNull();
});

const lowHome = (elev = -1.0, hallElev = elev) => baseHome([row('c9', 's-a', 's-c'), row('c8', 's-a', 's-c', { ...params, origin: [2, 0.8] })], [
  space('s-a', 'l1', 'Hall', hall, { kind: 'STAIR_HALL', elevation: hallElev }),
  space('s-b', 'l1', 'Salon', big, { elevation: 0.02 }),
  space('s-c', 'l2', 'Landing', big),
  space('s-d', 'l1', 'Kitchen', big, { elevation: 0.04 }),
]);

it('a room recorded below its floor shows an info row (not a warning); Zemine hizala confirms, PATCHes the elevation and the riser height follows', async () => {
  const home = lowHome();
  await mount(home, 'c9');
  expect(q('stair-info-STAIR_FLOOR_MISMATCH')!.textContent).toContain('homes.stairs.info.floorMismatch.lowerBelow|1.03');
  expect(q('stair-warning-STAIR_FLOOR_MISMATCH')).toBeNull(); // info, not a comfort warning
  expect(q('stair-riser-height')!.textContent).toBe('homes.stairs.editor.riserHeight|23.8');
  expect(q('stair-confirm')).toBeNull();
  await click(q('stair-align-lower'));
  expect(q('stair-confirm')).toBeTruthy();
  expect(q('stair-confirm')!.textContent).toContain('homes.stairs.editor.alignTitle');
  expect(q('stair-confirm')!.textContent).toContain('homes.stairs.editor.alignBody');
  expect(q('stair-align-others')!.querySelectorAll('li')).toHaveLength(1); // the other stair (c8) uses this room too
  expect(api.space).not.toHaveBeenCalled();
  await click(q('stair-confirm-yes'));
  expect(api.space).toHaveBeenCalledTimes(1);
  const [, homeId, spaceId, body] = api.space.mock.calls[0]!;
  expect([homeId, spaceId]).toEqual(['h1', 's-a']);
  expect(body).toEqual({ elevation: levelFloorReference(home, 'l1', 's-a'), baseUpdatedAt: 'T0' });
  expect(body.elevation).toBeCloseTo(0.03, 9);
  expect(q('stair-confirm')).toBeNull();
  expect(q('stair-announce')!.textContent).toBe('homes.stairs.editor.aligned');
  // The page refetches the home: the row is gone and the riser height is the new one (the riser count is not changed).
  await rerender(lowHome(0.03), 'c9');
  expect(q('stair-info-STAIR_FLOOR_MISMATCH')).toBeNull();
  expect(q('stair-riser-height')!.textContent).toBe('homes.stairs.editor.riserHeight|17.3');
  expect(q('stair-stepper-riserCount')!.getAttribute('data-value')).toBe('16');
});

it('a hall that is the only room of its level has no reference floor: no info row and no Zemine hizala button', async () => {
  const home = baseHome([row('c9', 's-a', 's-c')], [
    space('s-a', 'l1', 'Hall', hall, { kind: 'STAIR_HALL', elevation: -1.0 }),
    space('s-c', 'l2', 'Landing', big),
  ]);
  expect(levelFloorReference(home, 'l1', 's-a')).toBeNull();
  await mount(home, 'c9');
  expect(q('stair-info-STAIR_FLOOR_MISMATCH')).toBeNull();
  expect(q('stair-align-lower')).toBeNull();
});

it('Zemine hizala: cancel does nothing; a 409 HOME_CHANGED reloads the home and shows the changed message', async () => {
  const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
  await mount(lowHome(), 'c9');
  await click(q('stair-align-lower'));
  await click([...q('stair-confirm')!.querySelectorAll('button')].find((b) => b.textContent === 'homes.stairs.editor.cancel'));
  expect(q('stair-confirm')).toBeNull();
  expect(api.space).not.toHaveBeenCalled();
  api.space.mockRejectedValue(new ApiError({ statusCode: 409, code: 'HOME_CHANGED', message: 'x' }));
  await click(q('stair-align-lower'));
  await click(q('stair-confirm-yes'));
  expect(q('stair-error')!.textContent).toBe('homes.stairs.changed');
  expect(q('stair-confirm')).toBeNull();
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['homes', 'h1'] });
});

it('the upper room off its floor says so with the upper wording (above the floor)', async () => {
  const home = baseHome([], [
    space('s-a', 'l1', 'Hall', hall, { kind: 'STAIR_HALL' }), space('s-b', 'l1', 'Salon', big),
    space('s-c', 'l2', 'Landing', big, { elevation: 0.5 }), space('s-e', 'l2', 'Hall2', big),
  ]);
  await mount(home);
  expect(q('stair-info-STAIR_FLOOR_MISMATCH')!.textContent).toContain('homes.stairs.info.floorMismatch.upperAbove|0.50');
  expect(q('stair-align-upper')).toBeTruthy();
});

it('a stair against a lower-room wall shows the "wall detected" info row', async () => {
  const rails = { inner: { kind: 'BALUSTER' }, outer: { kind: 'BALUSTER' } };
  await mount(baseHome([row('c1', 's-b', 's-c', { ...params, version: 2, origin: [1, 0.45], railings: rails })]), 'c1');
  expect(q('stair-info-autoWall')!.textContent).toBe('homes.stairs.info.autoWall');
  act(() => root.unmount()); el.remove();
  await mount(baseHome([row('c1', 's-b', 's-c', { ...params, version: 2, origin: [1, 2], railings: rails })]), 'c1');
  expect(q('stair-info-autoWall')).toBeNull();
});

it('a railing in a wall shows the warning with the auto-wall button; the button drops the explicit wall sides and the warning goes', async () => {
  // Saved before the auto wall existed: explicit wallHandrail RIGHT; the right edge sits 8 cm beyond the wall z = 4.
  const rails = { inner: { kind: 'BALUSTER' }, outer: { kind: 'BALUSTER' }, wallHandrail: 'RIGHT' };
  await mount(baseHome([row('c1', 's-b', 's-c', { ...params, version: 2, origin: [1, 3.63], railings: rails })]), 'c1');
  expect(q('stair-warning-RAILING_IN_WALL')!.textContent).toContain('homes.stairs.warnings.RAILING_IN_WALL');
  await click(q('stair-use-auto-wall'));
  expect(q('stair-warning-RAILING_IN_WALL')).toBeNull();
  expect(q('stair-use-auto-wall')).toBeNull();
  expect(q('stair-info-autoWall')).toBeTruthy();
  await click(q('stair-save'));
  expect(api.update.mock.calls.at(-1)![3].params.railings).toEqual({ inner: { kind: 'BALUSTER' }, outer: { kind: 'BALUSTER' } });
  act(() => root.unmount()); el.remove();
  // Free-standing: no warning, no button.
  await mount(baseHome([row('c1', 's-b', 's-c', { ...params, version: 2, origin: [1, 2], railings: rails })]), 'c1');
  expect(q('stair-warning-RAILING_IN_WALL')).toBeNull();
  expect(q('stair-use-auto-wall')).toBeNull();
});

it('texts: the railing-in-wall warning and its button exist in both languages', () => {
  expect(tr.homes.stairs.warnings.RAILING_IN_WALL).toBe('Korkuluk duvarın içine ya da arkasına taşıyor.');
  expect(en.homes.stairs.warnings.RAILING_IN_WALL).toBe('The railing runs into or behind a wall.');
  expect(tr.homes.stairs.editor.useAutoWallButton).toBe('Duvarı otomatik algıla');
  expect(en.homes.stairs.editor.useAutoWallButton).toBe('Detect walls automatically');
});

// ---- h2.9 diagrams, styles, presets ----------------------------------------------------------------------------------

it('the railing section shows the anatomy for the draft type (none for the curved stairs) and the side names', async () => {
  await mount(baseHome());
  const section = () => q('stair-section-korkuluk')!;
  expect(section().querySelector('[data-testid="railing-anatomy"]')!.getAttribute('data-type')).toBe('STRAIGHT');
  expect(q('stair-rail-inner')!.querySelector('legend')!.textContent).toBe('homes.stairs.editor.leftSide');
  expect(q('stair-rail-outer')!.querySelector('legend')!.textContent).toBe('homes.stairs.editor.rightSide');
  await click(el.querySelector('input[name="stair-type"][value="U"]'));
  expect(section().querySelector('[data-testid="railing-anatomy"]')!.getAttribute('data-type')).toBe('U');
  expect(q('stair-rail-inner')!.querySelector('legend')!.textContent).toBe('homes.stairs.editor.innerSide');
  expect(q('stair-rail-outer')!.querySelector('legend')!.textContent).toBe('homes.stairs.editor.outerSide');
  await click(el.querySelector('input[name="stair-type"][value="L"]'));
  expect(section().querySelector('[data-testid="railing-anatomy"]')!.getAttribute('data-type')).toBe('L');
  await click(el.querySelector('input[name="stair-type"][value="SPIRAL"]'));
  expect(section().querySelector('[data-testid="railing-anatomy"]')).toBeNull();
});

it('the rail kind cards carry pictures, the well cards too, and the wall handrail has its picture', async () => {
  await mount(baseHome());
  await click(el.querySelector('input[name="stair-type"][value="U"]'));
  const kinds = (side: string) => [...q(`stair-rail-${side}`)!.querySelectorAll('svg[data-railing-option]')].map((n) => n.getAttribute('data-railing-option'));
  expect(kinds('inner')).toEqual(['NONE', 'BALUSTER', 'GLASS', 'BAR']);
  expect([...q('stair-section-korkuluk')!.querySelectorAll('svg[data-railing-option="WALL"]')]).toHaveLength(1);
  await click(radio('rail-inner-BALUSTER'));
  expect(kinds('inner')).toEqual(['NONE', 'BALUSTER', 'GLASS', 'BAR', 'BALUSTER', 'TURNED']); // + the style cards
  expect([...q('stair-section-goz')!.querySelectorAll('svg[data-well-option]')].map((n) => n.getAttribute('data-well-option'))).toEqual(['OPEN', 'COLUMN', 'FULL']); // the infill kinds (low wall / full) are a separate row, shown only when the well is filled
});

it('the baluster style and the guard style controls dispatch setBalusterStyle / setGuardStyle', async () => {
  // A U stair needs a big hall (STAIR_FOOTPRINT_OUTSIDE_ROOM); it sticks out of the wall by 0.3 m after the switch, so move it in.
  await mount(baseHome([], [space('s-a', 'l1', 'Hall', [[0, 0], [12, 0], [12, 8], [0, 8]], { kind: 'STAIR_HALL' }), space('s-c', 'l2', 'Landing', big)]));
  await click(el.querySelector('input[name="stair-type"][value="U"]'));
  for (let i = 0; i < 4; i++) await click(q('stair-down'));
  expect(q('stair-rail-inner-style-TURNED')).toBeNull(); // only for BALUSTER sides
  await click(radio('rail-inner-BALUSTER'));
  expect(radio('rail-inner-style-SQUARE').checked).toBe(true);
  await click(radio('rail-inner-style-TURNED'));
  expect(radio('rail-inner-style-TURNED').checked).toBe(true);
  expect(radio('guard-style-SQUARE').checked).toBe(true);
  await click(radio('guard-style-TURNED'));
  expect(radio('guard-style-TURNED').checked).toBe(true);
  await click(q('stair-save'));
  expect(saved().railings).toMatchObject({ inner: { kind: 'BALUSTER', style: 'TURNED' }, guard: { style: 'TURNED' } });
  await click(radio('stairwell-guard')); // no guard, no guard style
  expect(q('stair-guard-style-TURNED')).toBeNull();
});

it('the new presets are cards with their names; applying "Bizim merdiven 1–2" gives a U stair with turned guard balusters', async () => {
  expect(STAIR_PRESETS.map((p) => p.id)).toEqual(expect.arrayContaining(['ours-1-2', 'ours-2-3']));
  expect(tr.homes.stairs.editor.preset['ours-1-2'].name).toBe('Bizim merdiven 1–2');
  expect(tr.homes.stairs.editor.preset['ours-2-3'].name).toBe('Bizim merdiven 2–3');
  expect(en.homes.stairs.editor.preset['ours-1-2'].name).toBe('Our stair 1–2');
  expect(en.homes.stairs.editor.preset['ours-2-3'].name).toBe('Our stair 2–3');
  await mount(baseHome());
  expect(q('stair-preset-ours-1-2')!.textContent).toContain('homes.stairs.editor.preset.ours-1-2.name');
  expect(q('stair-preset-ours-2-3')!.textContent).toContain('homes.stairs.editor.preset.ours-2-3.name');
  await click(q('stair-preset-ours-1-2'));
  expect(radio('type-U').checked).toBe(true);
  expect(radio('guard-style-TURNED').checked).toBe(true);
  await click(q('stair-preset-ours-2-3'));
  expect(radio('rail-inner-style-TURNED').checked).toBe(true);
});

it('texts: TR names, the floor note and the plain help sentences exist in both languages', () => {
  expect(tr.homes.stairs.info.floorMismatch.lowerBelow).toBe('Alt oda katın zemininden {{value}} m aşağıda kayıtlı.');
  expect(tr.homes.stairs.warnings.STAIR_OVERLAP).toBe('Bu merdiven başka bir merdivenle çakışıyor.');
  expect(tr.homes.stairs.info.autoWall).toBe('Duvar algılandı: dış tarafa korkuluk yerine duvar tutamağı konuldu.');
  expect(tr.homes.stairs.editor.dragHint).toBe('Merdiveni sürükleyerek taşı · R ile döndür');
  expect(tr.homes.stairs.editor.alignButton).toBe('Zemine hizala');
  expect(tr.homes.stairs.editor.guardStyle).toBe('Kat boşluğu korkuluğu dikmesi');
  expect(tr.homes.dollhouse.onlyLevel).toBe('Sadece bu kat');
  for (const lang of [en, tr]) {
    const e = lang.homes.stairs.editor as Record<string, unknown>;
    for (const k of ['levelsLabel', 'levelAll', 'dragHint', 'innerSide', 'outerSide', 'leftSide', 'rightSide', 'balusterStyle', 'styleSQUARE', 'styleTURNED', 'guardStyle', 'alignButton', 'alignTitle', 'alignBody', 'alignOthers', 'alignConfirm', 'aligned']) expect(e[k], k).toEqual(expect.any(String));
    const i = lang.homes.stairs.info.floorMismatch as Record<string, string>;
    for (const k of ['lowerBelow', 'lowerAbove', 'upperBelow', 'upperAbove']) expect(i[k], k).toContain('{{value}}');
  }
});
