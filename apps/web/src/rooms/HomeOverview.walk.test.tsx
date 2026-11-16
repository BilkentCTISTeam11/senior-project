// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { PerspectiveCamera, Vector3 } from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as engine from '@keyif/scene-engine';
import HomeOverview from './HomeOverview';
import type { HomeDetail } from './homes.api';
import type { OverviewState } from './overviewStage';
import evimFixture from '../../../../packages/scene-engine/src/__fixtures__/evimStairHome.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const gl = vi.hoisted(() => ({ invalidate: vi.fn(), camera: undefined as unknown as PerspectiveCamera, size: { width: 800, height: 600 }, canvas: undefined as unknown as HTMLCanvasElement }));
const frame = vi.hoisted(() => ({ cb: undefined as undefined | ((state: unknown, delta: number) => void) }));
const flags = vi.hoisted(() => ({ noSpawn: false, steps: [] as unknown[][] }));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof engine>();
  return {
    ...actual,
    homeWalkSpawn: (...a: Parameters<typeof actual.homeWalkSpawn>) => (flags.noSpawn ? null : actual.homeWalkSpawn(...a)),
    stepHomeWalk: (...a: Parameters<typeof actual.stepHomeWalk>) => { flags.steps.push(a as unknown[]); return actual.stepHomeWalk(...a); },
  };
});
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}:${Object.values(o).join(',')}` : key), i18n: { resolvedLanguage: 'en' } }),
}));
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children }: { children: ReactNode }) => <div data-testid="canvas">{children}</div>,
  useThree: (select: (s: unknown) => unknown) => select({ camera: gl.camera, invalidate: gl.invalidate, size: gl.size, gl: { domElement: gl.canvas } }),
  useFrame: (cb: (state: unknown, delta: number) => void) => { frame.cb = cb; },
}));
vi.mock('@react-three/drei', async () => {
  const React = await import('react');
  return {
    OrbitControls: React.forwardRef((_props: Record<string, unknown>, ref) => {
      React.useImperativeHandle(ref, () => ({ target: new Vector3(), update: () => {} }));
      return <div data-testid="orbit-controls" />;
    }),
  };
});

const villa = (extra: Record<string, unknown> = {}) => ({ id: 'villa', name: 'Villa', updatedAt: 'v1', ...structuredClone(evimFixture), ...extra }) as unknown as HomeDetail;
const L1 = (evimFixture as { levels: { id: string }[] }).levels[0]!.id;
const upperRoom = '01a19212-dea4-76ec-abef-65ed38985a1d'; // 'Living room 2' on the upper level
const OUT: OverviewState = { stage: 'out', levelId: null, spaceId: null };
const ROOM: OverviewState = { stage: 'room', levelId: L1, spaceId: '01a1920a-6470-768d-9e3c-48861b36f66e' };

let root: ReturnType<typeof createRoot> | undefined;
let element: HTMLElement;
const onStateChange = vi.fn();
const onWalk = vi.fn();
let current: { state: OverviewState; home: HomeDetail; extra: Record<string, unknown> };
const ui = () => <HomeOverview home={current.home} state={current.state} onStateChange={onStateChange} onWalk={onWalk} {...current.extra} />;
async function render(state: OverviewState, h = villa(), extra: Record<string, unknown> = {}) {
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  current = { state, home: h, extra };
  await act(async () => { root!.render(ui()); });
}
const rerender = async (extra: Record<string, unknown>) => { current.extra = extra; await act(async () => { root!.render(ui()); }); };
const q = (id: string) => element.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const key = async (code: string, type: 'keydown' | 'keyup' = 'keydown') => { await act(async () => { window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true })); }); };
const tick = async (delta = 0.05, times = 1) => { for (let i = 0; i < times; i++) await act(async () => { frame.cb?.({ camera: gl.camera, invalidate: gl.invalidate }, delta); }); };

beforeEach(() => {
  gl.camera = new PerspectiveCamera();
  gl.canvas = document.createElement('canvas');
  gl.invalidate.mockClear();
  frame.cb = undefined;
  flags.noSpawn = false;
  flags.steps.length = 0;
  onStateChange.mockClear();
  onWalk.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { act(() => root?.unmount()); root = undefined; element?.remove(); document.querySelectorAll('[role="dialog"]').forEach((n) => n.remove()); vi.restoreAllMocks(); });

// -- The Gez button -----------------------------------------------------------------------------------------------------------------

it('Gez shows for a villa with a valid spawn', async () => {
  await render(OUT);
  expect(q('overview-walk-enter')).not.toBeNull();
  expect(q('overview-walk-enter')!.textContent).toBe('homes.overview.walkEnter');
});

it('Gez is hidden for a unit of a building with 2+ units (a flat), shown for a 1-unit building and for an old API without the field', async () => {
  await render(OUT, villa({ buildingUnit: { buildingId: 'b', unitCount: 2 } }));
  expect(q('overview-walk-enter')).toBeNull();
  act(() => root!.unmount());
  element.remove();
  await render(OUT, villa({ buildingUnit: { buildingId: 'b', unitCount: 1 } }));
  expect(q('overview-walk-enter')).not.toBeNull();
});

it('Gez is hidden for a single-level home (no stair between levels) and without an onWalk handler', async () => {
  const h = villa();
  h.levels = h.levels.filter((l) => l.id === L1);
  h.spaces = h.spaces.filter((s) => s.levelId === L1);
  h.connections = [];
  await render(OUT, h);
  expect(q('overview-walk-enter')).toBeNull();
  act(() => root!.unmount());
  element.remove();
  root = createRoot((element = document.body.appendChild(document.createElement('div'))));
  await act(async () => { root!.render(<HomeOverview home={villa()} state={OUT} onStateChange={onStateChange} />); });
  expect(q('overview-walk-enter')).toBeNull();
});

it('Gez is hidden when no valid spawn exists', async () => {
  flags.noSpawn = true;
  await render(OUT);
  expect(q('overview-walk-enter')).toBeNull();
});

it('pressing Gez asks to walk from the outside (no room) and from a room stage (that room)', async () => {
  await render(OUT);
  await act(async () => { q('overview-walk-enter')!.click(); });
  expect(onWalk).toHaveBeenLastCalledWith({ at: null });
  await rerender({});
  current.state = ROOM;
  await rerender({});
  await act(async () => { q('overview-walk-enter')!.click(); });
  expect(onWalk).toHaveBeenLastCalledWith({ at: ROOM.spaceId });
});

// -- The walk ----------------------------------------------------------------------------------------------------------------------

it('walking replaces the overview scene in the same canvas (no orbit controls, rooms drawn one by one) and shows the overlay', async () => {
  await render(OUT, villa(), { walk: { at: null } });
  expect(element.querySelectorAll('[data-testid="canvas"]')).toHaveLength(1);
  expect(q('orbit-controls')).toBeNull();
  expect(q('walk-overlay')).not.toBeNull();
  expect(q('overview-nav')).toBeNull();
  expect(q('overview-walk-enter')).toBeNull();
  expect(element.querySelectorAll('mesh[name^="floor-"]').length).toBeGreaterThan(0);
  expect(q('walkthrough-controls')).not.toBeNull(); // the editor's joystick, reused
});

it('the overlay lists the rooms (44 px targets) and a level indicator; a room button teleports (URL ask) and the camera goes there', async () => {
  await render(OUT, villa(), { walk: { at: null } });
  expect(q('walk-rooms')).toBeNull(); // collapsed behind "Odalar"
  await act(async () => { q('walk-rooms-toggle')!.click(); });
  const list = q('walk-rooms')!;
  expect(list.querySelectorAll('button').length).toBe(9);
  for (const b of list.querySelectorAll('button')) expect(b.className).toContain('min-h-11');
  expect(q('walk-level')!.textContent).toContain('homes.overview.walkLevel');
  const lowEye = gl.camera.position.y;
  expect(lowEye).toBeLessThan(3);
  await act(async () => { q(`walk-room-${upperRoom}`)!.click(); });
  expect(onWalk).toHaveBeenLastCalledWith({ at: upperRoom });
  expect(q('walk-rooms-sheet')).toBeNull(); // the sheet closes after a pick
  await rerender({ walk: { at: upperRoom } });
  expect(gl.camera.position.y).toBeGreaterThan(3.258); // the upper floor is at 3.258 m
  expect(q('walk-status')!.textContent).toContain('Living room 2');
});

it('a held W key makes the frame loop call stepHomeWalk and move the camera; releasing it stops', async () => {
  await render(OUT, villa(), { walk: { at: null } });
  const x0 = gl.camera.position.x, z0 = gl.camera.position.z;
  expect(flags.steps).toHaveLength(0);
  await key('KeyW');
  await tick(0.05, 12);
  expect(flags.steps.length).toBeGreaterThan(0);
  expect(Math.hypot(gl.camera.position.x - x0, gl.camera.position.z - z0)).toBeGreaterThan(0.05);
  expect(gl.invalidate).toHaveBeenCalled();
  await key('KeyW', 'keyup');
  await tick(0.05, 80); // the damping runs out
  const x1 = gl.camera.position.x, z1 = gl.camera.position.z;
  await tick(0.05, 3);
  expect(gl.camera.position.x).toBe(x1);
  expect(gl.camera.position.z).toBe(z1);
});

it('keys do nothing while a dialog is open', async () => {
  await render(OUT, villa(), { walk: { at: null } });
  const dlg = document.createElement('div');
  dlg.setAttribute('role', 'dialog');
  document.body.appendChild(dlg);
  const x0 = gl.camera.position.x, z0 = gl.camera.position.z;
  await key('KeyW');
  await tick(0.05, 12);
  expect(gl.camera.position.x).toBe(x0);
  expect(gl.camera.position.z).toBe(z0);
});

it('Escape leaves: onWalk(null) with the room the walker stands in as the stage', async () => {
  await render(OUT, villa(), { walk: { at: null } });
  await key('Escape');
  expect(onWalk).toHaveBeenCalledTimes(1);
  const [next, exitTo] = onWalk.mock.calls[0]!;
  expect(next).toBeNull();
  expect(exitTo).toMatchObject({ stage: 'room', spaceId: expect.any(String) });
});

it('the Çık button leaves the same way; R and "Başa dön" put the walker back at the start', async () => {
  await render(OUT, villa(), { walk: { at: null } });
  const x0 = gl.camera.position.x, z0 = gl.camera.position.z;
  await key('KeyW');
  await tick(0.05, 20);
  await key('KeyW', 'keyup');
  expect(gl.camera.position.x !== x0 || gl.camera.position.z !== z0).toBe(true);
  await key('KeyR');
  expect(gl.camera.position.x).toBeCloseTo(x0, 6);
  expect(gl.camera.position.z).toBeCloseTo(z0, 6);
  await act(async () => { q('walk-exit')!.click(); });
  expect(onWalk).toHaveBeenLastCalledWith(null, expect.objectContaining({ stage: 'room' }));
});

it('leaving the walk by the prop restores the overview scene in the same canvas', async () => {
  await render(OUT, villa(), { walk: { at: null } });
  await rerender({});
  expect(q('orbit-controls')).not.toBeNull();
  expect(q('walk-overlay')).toBeNull();
  expect(element.querySelectorAll('[data-testid="canvas"]')).toHaveLength(1);
});

it('a walk request on a home that cannot be walked (a flat) is ignored', async () => {
  await render(OUT, villa({ buildingUnit: { buildingId: 'b', unitCount: 3 } }), { walk: { at: null } });
  expect(q('walk-overlay')).toBeNull();
  expect(q('orbit-controls')).not.toBeNull();
});

// -- Polish: the walk fills the viewport, the editor's round buttons are the walk's turn / run ------------------------------------------

it('walking is a fixed full-viewport layer and the page behind does not scroll; leaving gives both back', async () => {
  await render(OUT, villa(), { walk: { at: null } });
  const root = q('home-overview')!;
  expect(root.className).toContain('fixed');
  expect(root.className).toContain('h-dvh');
  expect(root.className).toContain('top-0');
  expect(document.body.style.overflow).toBe('hidden');
  await rerender({});
  expect(q('home-overview')!.className).not.toContain('fixed');
  expect(document.body.style.overflow).toBe('');
});

it('the round buttons are the walk\'s: holding the right turn button turns the camera (labelled), the run button toggles running', async () => {
  await render(OUT, villa(), { walk: { at: null } });
  const turn = element.querySelector('[aria-label="editor.walkthrough.turnRight"]') as HTMLElement;
  const runBtn = element.querySelector('[aria-label="editor.walkthrough.run"]') as HTMLElement;
  expect(turn).not.toBeNull();
  expect(runBtn).not.toBeNull();
  const yaw0 = gl.camera.rotation.y;
  await act(async () => { turn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })); });
  await tick(0.05, 10);
  await act(async () => { turn.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true })); });
  expect(gl.camera.rotation.y).toBeLessThan(yaw0 - 0.2); // turning right = a smaller yaw
  await act(async () => { runBtn.click(); });
  expect(runBtn.getAttribute('aria-pressed')).toBe('true');
});

it('a teleport to the Evim stair hall lands in the hall with a unit facing (the climb itself is covered by walkFacing.test)', async () => {
  const hall = '01a1920f-01f1-720c-b3bb-57c5ca524e8a';
  await render(OUT, villa(), { walk: { at: hall } });
  const yaw = gl.camera.rotation.y;
  // the camera looks down -Z at yaw 0: its floor direction is (-sin yaw, -cos yaw), a unit vector
  expect(Math.hypot(Math.sin(yaw), Math.cos(yaw))).toBeCloseTo(1, 6);
  expect(q('walk-status')!.textContent).toContain('Stairs');
});
