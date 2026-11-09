// @vitest-environment jsdom
/* P3-6h: the arrow buttons move the stair the way they point on screen in 3B (camera azimuth), and keep their plan meaning on the plan. */
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as HomesApi from './homes.api';
import type { HomeDetail } from './homes.api';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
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

const hall = [[0, 0], [3, 0], [3, 1.64], [0, 1.64]];
const big = [[0, 0], [6, 0], [6, 4], [0, 4]];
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
const stepper = (id: string, which: 0 | 1) => q(`stair-stepper-${id}`)!.querySelectorAll('button')[which]!;
const radio = (id: string) => q(`stair-${id}`) as HTMLInputElement;
const saved = () => api.add.mock.calls.at(-1)![2].params;



const lastProps = () => stub.props.at(-1) as HomeDollhouseProps;
const tab3d = () => [...el.querySelectorAll('[role="tab"]')][1]!;
const tabPlan = () => [...el.querySelectorAll('[role="tab"]')][0]!;
const deg = (d: number) => (d * Math.PI) / 180;
/** The saved origin after pressing the arrows: the difference from the baseline save. */
const originNow = async () => { api.add.mockClear(); await click(q('stair-save')); return saved().origin as [number, number]; };
const press = async (...ids: string[]) => { for (const id of ids) await click(q(`stair-${id}`)); };
const moved = async (before: [number, number]) => { const now = await originNow(); return [Math.round((now[0] - before[0]) * 100) / 100, Math.round((now[1] - before[1]) * 100) / 100]; };

it('Plan view: the arrows keep the plan axes (right +x, down +z)', async () => {
  await mount(baseHome());
  const base = await originNow();
  await press('right', 'down', 'down');
  expect(await moved(base)).toEqual([0.1, 0.2]);
  await press('left', 'up', 'up');
  expect(await moved(base)).toEqual([0, 0]);
});

it('Plan view ignores a camera azimuth left from 3B', async () => {
  await mount(baseHome());
  await click(tab3d());
  act(() => lastProps().onCameraAzimuth!(deg(90)));
  await click(tabPlan());
  const base = await originNow();
  await press('right');
  expect(await moved(base)).toEqual([0.1, 0]);
});

it('3B: the dollhouse gets the azimuth callback and the arrows follow the screen (right / up away from the viewer)', async () => {
  await mount(baseHome());
  await click(tab3d());
  expect(lastProps().onCameraAzimuth).toBeTypeOf('function');
  const base = await originNow();
  // looking towards +x: screen-right is +z, up is +x
  act(() => lastProps().onCameraAzimuth!(deg(90)));
  await press('right');
  expect(await moved(base)).toEqual([0, 0.1]);
  await press('up');
  expect(await moved(base)).toEqual([0.1, 0.1]);
  await press('left', 'down');
  expect(await moved(base)).toEqual([0, 0]);
  // looking towards -z (camera on the south side): right is +x, up is -z, like the plan
  act(() => lastProps().onCameraAzimuth!(deg(180)));
  await press('right', 'up');
  expect(await moved(base)).toEqual([0.1, -0.1]);
  // looking towards +z: everything flips
  act(() => lastProps().onCameraAzimuth!(0));
  await press('right', 'up');
  expect(await moved(base)).toEqual([0, 0]);
});

it('3B: the default 45 degree view maps like the plan, and the latest azimuth wins after an orbit', async () => {
  await mount(baseHome());
  await click(tab3d());
  const base = await originNow();
  act(() => lastProps().onCameraAzimuth!(deg(-135)));
  await press('right');
  expect(await moved(base)).toEqual([0.1, 0]);
  act(() => lastProps().onCameraAzimuth!(deg(-90)));
  await press('right');
  expect(await moved(base)).toEqual([0.1, -0.1]);
});

it('3B before any azimuth arrived uses the plan axes; the labels do not change with the view', async () => {
  await mount(baseHome());
  const label = (id: string) => q(`stair-${id}`)!.getAttribute('aria-label');
  const labels = ['left', 'right', 'up', 'down'].map(label);
  await click(tab3d());
  expect(['left', 'right', 'up', 'down'].map(label)).toEqual(labels);
  const base = await originNow();
  await press('right');
  expect(await moved(base)).toEqual([0.1, 0]);
});

it('holding an arrow with the mouse repeats the nudge; a short click is one step', async () => {
  vi.useFakeTimers();
  try {
    await mount(baseHome());
    const base = await originNow();
    const down = (id: string) => act(() => { q(id)!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); });
    const release = (id: string) => { act(() => { q(id)!.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 })); }); act(() => { q(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true })); }); };
    down('stair-right');
    act(() => { vi.advanceTimersByTime(400 + 120 * 2); });
    release('stair-right');
    // three steps (the hold start and two repeats), the closing click swallowed
    expect(await moved(base)).toEqual([0.3, 0]);
    down('stair-down');
    act(() => { vi.advanceTimersByTime(100); });
    release('stair-down');
    expect(await moved(base)).toEqual([0.3, 0.1]);
  } finally { vi.useRealTimers(); }
});
