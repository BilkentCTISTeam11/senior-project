// @vitest-environment jsdom
/* P3-6h: the plan is aligned to the walls (a home captured 16 degrees off axis): arrows move along the walls, and the stair can be dragged in 3B. */
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as HomesApi from './homes.api';
import type { HomeDetail } from './homes.api';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { rotatePlanPoint } from '@keyif/scene-engine';
import { StairEditorPanel, type StairEditorCloseReason } from './StairEditorPanel';
import type { HomeDollhouseProps } from './HomeDollhouse';

const api = vi.hoisted(() => ({ add: vi.fn(), update: vi.fn(), del: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o?.value !== undefined ? `${key}|${String(o.value)}` : key), i18n: { resolvedLanguage: 'en' } }),
}));
vi.mock('./homes.api', async (importOriginal) => ({
  ...(await importOriginal<typeof HomesApi>()),
  addStair: (...a: unknown[]) => api.add(...a),
  updateStair: (...a: unknown[]) => api.update(...a),
  deleteStair: (...a: unknown[]) => api.del(...a),
}));
const stub = vi.hoisted(() => ({ props: [] as unknown[] }));
vi.mock('./HomeDollhouse', () => ({
  default: (p: HomeDollhouseProps) => { stub.props.push(p); return <div data-testid="dollhouse-stub" data-rev={p.draft?.rev} />; },
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const turn = (poly: number[][]) => poly.map((p) => rotatePlanPoint(p as [number, number], (16 * Math.PI) / 180));
const hall = turn([[0, 0], [3, 0], [3, 1.64], [0, 1.64]]);
const big = turn([[0, 0], [6, 0], [6, 4], [0, 4]]);
const space = (id: string, levelId: string, name: string, poly: number[][], extra: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name, ceilingHeight: 2.6, floorPolygon: poly, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [] },
  ...extra,
});
const baseHome = (connections: unknown[] = []) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '', updatedAt: 'T0',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('s-a', 'l1', 'Hall', hall, { kind: 'STAIR_HALL' }), space('s-b', 'l1', 'Salon', big), space('s-c', 'l2', 'Landing', big), space('s-d', 'l1', 'Kitchen', big, { elevation: 0 }), space('s-bad', 'l2', 'Unplaced', big, { placed: false })],
  connections,
}) as unknown as HomeDetail;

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
afterEach(() => { act(() => root.unmount()); el.remove(); vi.restoreAllMocks(); });
beforeEach(() => {
  stub.props.length = 0;
  api.add.mockReset().mockResolvedValue({});
  api.update.mockReset().mockResolvedValue({});
  api.del.mockReset().mockResolvedValue(undefined);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 800, height: 520, right: 800, bottom: 520, x: 0, y: 0, toJSON: () => ({}) });
});

const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (target: Element | null | undefined) => { await act(async () => { target!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };
const saved = () => api.add.mock.calls.at(-1)![2].params;




const lastProps = () => stub.props.at(-1) as HomeDollhouseProps;
const tab3d = () => [...el.querySelectorAll('[role="tab"]')][1]!;
const deg = (d: number) => (d * Math.PI) / 180;
const originNow = async () => { api.add.mockClear(); await click(q('stair-save')); return saved().origin as [number, number]; };
const press = async (...ids: string[]) => { for (const id of ids) await click(q(`stair-${id}`)); };
const delta = async (before: [number, number]): Promise<[number, number]> => { const now = await originNow(); return [now[0] - before[0], now[1] - before[1]]; };
const C = Math.cos(deg(16)), S = Math.sin(deg(16));

it('Plan view: the arrows move along the walls (right = wall direction), and the plan is drawn straight', async () => {
  await mount(baseHome());
  const pts = q('home-plan')!.querySelector('[data-testid^="home-plan-room-"] polygon')!.getAttribute('points')!.split(' ').map((s) => s.split(',').map(Number));
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
    expect(Math.min(Math.abs(a[0]! - b[0]!), Math.abs(a[1]! - b[1]!))).toBeLessThan(1e-3);
  }
  const base = await originNow();
  await press('right');
  let [dx, dz] = await delta(base);
  expect(dx).toBeCloseTo(0.1 * C, 2);
  expect(dz).toBeCloseTo(0.1 * S, 2);
  await press('left');
  await press('down');
  [dx, dz] = await delta(base);
  // down on screen is the wall frame's +z: (-sin, cos) in the home frame
  expect(dx).toBeCloseTo(-0.1 * S, 2);
  expect(dz).toBeCloseTo(0.1 * C, 2);
});

it('3B: the dollhouse gets the view angle; the default camera maps the arrows like the plan (along the walls)', async () => {
  await mount(baseHome());
  await click(tab3d());
  expect(lastProps().viewAngle).toBeCloseTo(-deg(16), 6);
  const base = await originNow();
  // The default dollhouse camera, 45 degrees from the wall axes: azimuth -135 degrees minus the 16 degree turn.
  act(() => lastProps().onCameraAzimuth!(deg(-135) - deg(16)));
  await press('right');
  const [dx, dz] = await delta(base);
  expect(dx).toBeCloseTo(0.1 * C, 2);
  expect(dz).toBeCloseTo(0.1 * S, 2);
});

it('3B: the view angle is computed once per home, not per draft', async () => {
  await mount(baseHome());
  await click(tab3d());
  const first = lastProps().viewAngle;
  await press('right', 'right', 'down');
  expect(lastProps().viewAngle).toBe(first);
});

it('3B drag: the dollhouse can drag the draft stair; the stair follows the pointer by the grab offset (start, moves, end)', async () => {
  await mount(baseHome());
  await click(tab3d());
  const p = () => lastProps();
  expect(p().dragStairId).toBe('stair-draft');
  expect(p().onStairDrag).toBeTypeOf('function');
  const base = await originNow();
  act(() => p().onStairDrag!([1, 1], 'start'));
  act(() => p().onStairDrag!([1.5, 1.2], 'move'));
  act(() => p().onStairDrag!([1.8, 1.4], 'move'));
  act(() => p().onStairDrag!([1.8, 1.4], 'end'));
  const [dx, dz] = await delta(base);
  expect(dx).toBeCloseTo(0.8, 2);
  expect(dz).toBeCloseTo(0.4, 2);
  // One undo step for the whole drag.
  await click(q('stair-undo'));
  const [ux, uz] = await delta(base);
  expect(ux).toBeCloseTo(0, 2);
  expect(uz).toBeCloseTo(0, 2);
});

it('3B drag: a tap (start and end) changes nothing and a cancel keeps the last position', async () => {
  await mount(baseHome());
  await click(tab3d());
  const base = await originNow();
  act(() => lastProps().onStairDrag!([2, 2], 'start'));
  act(() => lastProps().onStairDrag!([2, 2], 'end'));
  const [tx, tz] = await delta(base);
  expect(Math.abs(tx) + Math.abs(tz)).toBeLessThan(1e-6);
  act(() => lastProps().onStairDrag!([2, 2], 'start'));
  act(() => lastProps().onStairDrag!([2.3, 2.1], 'move'));
  act(() => lastProps().onStairDrag!([2.3, 2.1], 'cancel'));
  const [cx, cz] = await delta(base);
  expect(cx).toBeCloseTo(0.3, 2);
  expect(cz).toBeCloseTo(0.1, 2);
});

it('the 3B drag hint shows on the 3B tab only', async () => {
  await mount(baseHome());
  expect(q('stair-drag-hint-3d')).toBeNull();
  expect(q('stair-drag-hint')).not.toBeNull();
  await click(tab3d());
  expect(q('stair-drag-hint-3d')!.textContent).toBe('homes.stairs.editor.dragHint3d');
  expect(q('stair-drag-hint')).toBeNull();
});

it('the 3B drag hint exists in Turkish and English', () => {
  const t = (tr as unknown as { homes: { stairs: { editor: Record<string, string> } } }).homes.stairs.editor;
  const e = (en as unknown as { homes: { stairs: { editor: Record<string, string> } } }).homes.stairs.editor;
  expect(t.dragHint3d).toBe("Merdiveni 3B'de de sürükleyebilirsin");
  expect(e.dragHint3d).toBe('You can drag the staircase in 3D too');
});
