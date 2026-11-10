// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { PerspectiveCamera } from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { homeDollhouseRooms } from '@keyif/scene-engine';
import HomeOverview from './HomeOverview';
import type { HomeDetail } from './homes.api';
import { overviewHomeFrom, stageTarget, type OverviewState } from './overviewStage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const gl = vi.hoisted(() => ({ invalidate: vi.fn(), camera: undefined as unknown as PerspectiveCamera }));
const ctl = vi.hoisted(() => ({ api: undefined as undefined | { target: { x: number; y: number; z: number; set: (x: number, y: number, z: number) => void }; update: () => void } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}:${Object.values(o).join(',')}` : key), i18n: { resolvedLanguage: 'en' } }),
}));
// Canvas renders its children as plain DOM elements (`mesh`, `group`, ...): enough to find and click them.
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, frameloop }: { children: ReactNode; frameloop?: string }) => <div data-testid="canvas" data-frameloop={frameloop}>{children}</div>,
  useThree: (select: (s: unknown) => unknown) => select({ camera: gl.camera, invalidate: gl.invalidate, size: { width: 800, height: 600 } }),
}));
vi.mock('@react-three/drei', async () => {
  const React = await import('react');
  const { Vector3: V3 } = await import('three');
  return {
    OrbitControls: React.forwardRef((_props: Record<string, unknown>, ref) => {
      ctl.api ??= { target: new V3(), update: () => {} };
      React.useImperativeHandle(ref, () => ctl.api!);
      return null;
    }),
  };
});

const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
const space = (id: string, levelId: string, extra: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name: id, ceilingHeight: 2.6, floorPolygon: square, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [] },
  ...extra,
});
const home = (spaces: unknown[] = [space('s-a', 'l1'), space('s-b', 'l1', { x: 6 }), space('s-c', 'l2'), space('s-free', 'l1', { placed: false })]) => ({
  id: 'h1', name: 'Home', customName: null, createdAt: '', updatedAt: '2026-11-10T00:00:00Z',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 3, sortOrder: 1 }],
  spaces, connections: [],
}) as unknown as HomeDetail;

const OUT: OverviewState = { stage: 'out', levelId: null, spaceId: null };
const LEVEL1: OverviewState = { stage: 'level', levelId: 'l1', spaceId: null };

let root: ReturnType<typeof createRoot> | undefined;
let element: HTMLElement;
const onStateChange = vi.fn();
const ui = (state: OverviewState, h = home(), extra: Record<string, unknown> = {}) => <HomeOverview home={h} state={state} onStateChange={onStateChange} {...extra} />;
async function render(state: OverviewState, h = home(), extra: Record<string, unknown> = {}) {
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await act(async () => { root!.render(ui(state, h, extra)); });
}
const rerender = async (state: OverviewState, h = home()) => { await act(async () => { root!.render(ui(state, h)); }); };
const click = async (selector: string) => { await act(async () => { element.querySelector(selector)!.dispatchEvent(new MouseEvent('click', { bubbles: true })); }); };

/** The pose the stage model gives for a state of `home()`. */
const targetOf = (state: OverviewState) => {
  const h = home();
  return stageTarget(state.stage, overviewHomeFrom(homeDollhouseRooms(h).rooms, h.levels), state.levelId, state.spaceId);
};

beforeEach(() => {
  ctl.api = undefined;
  gl.camera = new PerspectiveCamera();
  onStateChange.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { act(() => root?.unmount()); root = undefined; element?.remove(); vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const names = (prefix: string) => [...element.querySelectorAll(`mesh[name^="${prefix}"]`)].map((m) => m.getAttribute('name'));

it('renders the outside of a two-level home on a demand loop: baked levels, closing shell, ground, no labels, the notes', async () => {
  await render(OUT);
  expect(element.querySelector('[data-testid="canvas"]')?.getAttribute('data-frameloop')).toBe('demand');
  expect(element.querySelector('[data-testid="home-overview"]')?.getAttribute('data-stage')).toBe('out');
  expect(names('level-walls-')).toEqual(['level-walls-l1', 'level-walls-l2']);
  expect(names('level-slabs-')).toEqual(['level-slabs-l1', 'level-slabs-l2']);
  expect(names('level-cap-').length).toBeGreaterThanOrEqual(2);
  expect(element.querySelector('mesh[name="home-ground"]')).not.toBeNull();
  expect(element.querySelector('mesh[name^="floor-"]')).toBeNull(); // no per-room meshes outside
  expect(element.querySelectorAll('[data-testid="overview-label"]')).toHaveLength(0);
  expect(element.querySelector('[data-testid="overview-scale"]')).toBeNull();
  expect(element.querySelector('[data-testid="overview-roof"]')?.textContent).toBe('homes.overview.roofSchematic');
  expect(element.querySelector('[data-testid="overview-unplaced"]')?.textContent).toBe('homes.overview.unplaced:1');
  expect(element.querySelector('[data-testid="overview-approx"]')?.textContent).toBe('homes.overview.approx');
  // The camera is on the stage's pose from the first frame.
  const t = targetOf(OUT);
  expect(gl.camera.position.toArray()).toEqual(t.frame.position.map((v) => expect.closeTo(v, 4)));
  expect(ctl.api!.target.x).toBeCloseTo(t.frame.target[0]);
});

it('a click on any mesh of a level asks for the level stage', async () => {
  await render(OUT);
  await click('mesh[name="level-walls-l2"]');
  expect(onStateChange).toHaveBeenLastCalledWith({ stage: 'level', levelId: 'l2', spaceId: null });
  await click('mesh[name="level-cap-l1"]');
  expect(onStateChange).toHaveBeenLastCalledWith({ stage: 'level', levelId: 'l1', spaceId: null });
});

it('draws the chosen level room by room (floors, labels with name and area) and the others baked', async () => {
  await render(LEVEL1);
  expect([...element.querySelectorAll('mesh[name^="floor-"]')].map((m) => m.getAttribute('name'))).toEqual(['floor-s-a', 'floor-s-b']);
  expect(names('level-walls-')).toEqual(['level-walls-l2']);
  const labels = [...element.querySelectorAll('[data-testid="overview-label"]')];
  expect(labels.map((l) => l.getAttribute('data-space-id'))).toEqual(['s-a', 's-b']);
  expect(labels[0]!.textContent).toContain('s-a');
  expect(labels[0]!.textContent).toContain('homes.area:12.0');
  expect(element.querySelector('[data-testid="overview-scale"]')).not.toBeNull();
  expect(element.querySelector('[data-testid="overview-roof"]')).toBeNull();
  const t = targetOf(LEVEL1);
  expect(gl.camera.position.toArray()).toEqual(t.frame.position.map((v) => expect.closeTo(v, 4)));
});

it('a click on a room floor in the level stage asks for the room stage', async () => {
  await render(LEVEL1);
  await click('mesh[name="floor-s-b"]');
  expect(onStateChange).toHaveBeenCalledExactlyOnceWith({ stage: 'room', levelId: 'l1', spaceId: 's-b' });
});

it('in the room stage the built-in bar offers Tasarla and the menu for the room', async () => {
  const onDesign = vi.fn(), onMenu = vi.fn();
  await render({ stage: 'room', levelId: 'l1', spaceId: 's-a' }, home(), { onDesign, onMenu });
  const bar = element.querySelector('[data-testid="overview-room-bar"]')!;
  expect(bar.textContent).toContain('s-a');
  await act(async () => { [...bar.querySelectorAll('button')].find((b) => b.textContent === 'homes.overview.design')!.click(); });
  expect(onDesign).toHaveBeenCalledWith('s-a');
  await act(async () => { bar.querySelector<HTMLButtonElement>('button[aria-label="homes.overview.menu"]')!.click(); });
  expect(onMenu).toHaveBeenCalledWith('s-a');
});

it('applies the target instantly under reduced motion', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener: () => {}, removeEventListener: () => {} }));
  const raf = vi.spyOn(window, 'requestAnimationFrame');
  await render(OUT);
  await rerender(LEVEL1);
  const t = targetOf(LEVEL1);
  expect(gl.camera.position.toArray()).toEqual(t.frame.position.map((v) => expect.closeTo(v, 4)));
  expect([ctl.api!.target.x, ctl.api!.target.y, ctl.api!.target.z]).toEqual(t.frame.target.map((v) => expect.closeTo(v, 4)));
  expect(raf).not.toHaveBeenCalled();
  // And the room floors are pickable at once.
  await click('mesh[name="floor-s-a"]');
  expect(onStateChange).toHaveBeenCalledWith({ stage: 'room', levelId: 'l1', spaceId: 's-a' });
});

it('moves with the animation driver, ignores picks while it runs, and settles on the target', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  await render(OUT);
  const from = gl.camera.position.clone();
  await rerender(LEVEL1);
  await act(async () => { vi.advanceTimersByTime(300); });
  const t = targetOf(LEVEL1);
  // Mid-move: the camera has left its start and has not reached the end, and a floor tap does nothing.
  expect(gl.camera.position.distanceTo(from)).toBeGreaterThan(0.01);
  expect(gl.camera.position.distanceTo({ x: t.frame.position[0], y: t.frame.position[1], z: t.frame.position[2] } as never)).toBeGreaterThan(0.01);
  await click('mesh[name="floor-s-a"]');
  expect(onStateChange).not.toHaveBeenCalled();
  await act(async () => { vi.advanceTimersByTime(1000); });
  expect(gl.camera.position.toArray()).toEqual(t.frame.position.map((v) => expect.closeTo(v, 4)));
  await click('mesh[name="floor-s-a"]');
  expect(onStateChange).toHaveBeenCalledExactlyOnceWith({ stage: 'room', levelId: 'l1', spaceId: 's-a' });
});

it('a new target during a move starts from where the camera is', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  await render(OUT);
  await rerender(LEVEL1);
  await act(async () => { vi.advanceTimersByTime(300); });
  const mid = gl.camera.position.clone();
  await rerender({ stage: 'level', levelId: 'l2', spaceId: null });
  await act(async () => { vi.advanceTimersByTime(16); });
  // The first frame of the new move is close to where the old one was, not a jump to the start or the end.
  expect(gl.camera.position.distanceTo(mid)).toBeLessThan(1);
  await act(async () => { vi.advanceTimersByTime(1000); });
  const t = targetOf({ stage: 'level', levelId: 'l2', spaceId: null });
  expect(gl.camera.position.toArray()).toEqual(t.frame.position.map((v) => expect.closeTo(v, 4)));
});

it('cancels its animation frame on unmount', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  await render(OUT);
  await rerender(LEVEL1);
  const cancel = vi.spyOn(window, 'cancelAnimationFrame');
  act(() => root!.unmount());
  root = undefined;
  expect(cancel).toHaveBeenCalled();
});

it('shows a note instead of a canvas when nothing is placed', async () => {
  await render(OUT, home([space('s-x', 'l1', { placed: false })]));
  expect(element.querySelector('[data-testid="canvas"]')).toBeNull();
  expect(element.textContent).toBe('homes.dollhouse.empty');
});
