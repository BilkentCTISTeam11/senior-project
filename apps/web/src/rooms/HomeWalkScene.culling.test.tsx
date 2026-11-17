// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { PerspectiveCamera, Vector3 } from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildHomeWalk, homeWalkProbe, walkVisibleSet, type DollhouseInput } from '@keyif/scene-engine';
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
const upperRoom = '01a19212-dea4-76ec-abef-65ed38985a1d'; // 'Living room 2' on the upper level
const OUT: OverviewState = { stage: 'out', levelId: null, spaceId: null };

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

/**
 * P3-7 S7 / S11e: portal culling in the walk scene. Every room of the mounted levels is in the tree; `Object3D.visible` follows
 * `walkVisibleSet` (in this jsdom harness the R3F nodes are DOM elements, so `visible` is an expando property set by the scene).
 */
const rooms = () => [...element.querySelectorAll<HTMLElement & { visible?: boolean }>('[name^="room-"]')];
const shown = () => rooms().filter((r) => r.visible !== false).map((r) => r.getAttribute('name')!.slice(5));
const hall = '01a1920f-01f1-720c-b3bb-57c5ca524e8a';
const corridor = '01a1920d-d4da-7049-985c-eb1502e2907f'; // 'Corridor / Hall': the set changes with the heading here

it('culls: only the walker\'s room and the rooms behind portals in view are visible; the rest of the mounted level is hidden', async () => {
  await render(OUT, villa(), { walk: { at: hall } });
  expect(rooms().length).toBeGreaterThan(3); // the whole mounted level is in the tree (built once)
  const visible = shown();
  expect(visible).toContain(hall);
  expect(visible.length).toBeLessThanOrEqual(3);
  expect(visible.length).toBeLessThan(rooms().length);
});

/** The set the engine gives for the camera as it is now (the hysteresis aside: the tests move the clock past the grace). */
const expectedNow = (walk: ReturnType<typeof buildHomeWalk>) => {
  const cam = gl.camera;
  const pose = homeWalkProbe(walk, [cam.position.x, cam.position.z], 0)!;
  const half = Math.atan(Math.tan((70 * Math.PI) / 360) * (cam.aspect > 0 ? cam.aspect : 1)) + 0.2; // the scene's margin
  return walkVisibleSet(walk, pose, { x: cam.position.x, z: cam.position.z, yaw: cam.rotation.y, halfAngle: Math.min(Math.max(half, 0.5), Math.PI / 2) });
};
const flag = (el: Element | null) => (el as (Element & { visible?: boolean }) | null)?.visible !== false;

it('turning the camera changes the set without remounting (same nodes); rooms, shells, shared walls and stairs follow walkVisibleSet at every heading', async () => {
  const clock = vi.spyOn(performance, 'now');
  let t = 0;
  clock.mockImplementation(() => t);
  await render(OUT, villa(), { walk: { at: corridor } });
  const walk = buildHomeWalk(structuredClone(villa()) as unknown as DollhouseInput);
  const before = rooms();
  const sets = new Set<string>();
  let anyStairShown = false, anyStairHidden = false;
  for (let k = 0; k < 12; k++) {
    gl.camera.rotation.y = (k * Math.PI) / 6;
    t += 1000; // past the grace of a room that dropped out
    await tick(0.016);
    t += 1000;
    await tick(0.016);
    const want = expectedNow(walk);
    expect(shown().slice().sort()).toEqual(want.full.slice().sort());
    expect(shown()).toContain(corridor);
    expect(shown().length).toBeLessThanOrEqual(3);
    sets.add(shown().slice().sort().join(','));
    // Shells follow the levels of the drawn rooms; shared walls follow their rooms (a body is shown only next to a drawn room); stairs follow the set.
    for (const shell of element.querySelectorAll('[name^="walk-shell-"]')) {
      const level = shell.getAttribute('name')!.replace('walk-shell-', '');
      expect(flag(shell)).toBe(want.levels.includes(level));
    }
    for (const group of element.querySelectorAll('[name^="stair-"]:not([name^="stair-main"]):not([name^="stair-rails"]):not([name^="stair-upper"])')) {
      const on = flag(group);
      expect(on).toBe(want.stairs.includes(group.getAttribute('name')!.slice(6)));
      if (on) anyStairShown = true; else anyStairHidden = true;
    }
    if (shown().length === 1) for (const body of element.querySelectorAll('[name^="shared-wall-"]')) expect(flag(body)).toBe(false);
  }
  expect(rooms()).toEqual(before); // the very same nodes: nothing was rebuilt
  expect(sets.size).toBeGreaterThan(1); // turning really changes what is drawn
  expect(anyStairShown || anyStairHidden).toBe(true);
  clock.mockRestore();
});

it('a room that drops out of view stays for the grace, then goes', async () => {
  const clock = vi.spyOn(performance, 'now');
  let t = 0;
  clock.mockImplementation(() => t);
  await render(OUT, villa(), { walk: { at: corridor } });
  let found: { from: number; gone: string[] } | null = null;
  // Find a heading whose set differs from the previous one by a lost room, then step to it with a small turn (under 0.3 rad).
  for (let k = 0; k < 120 && !found; k++) {
    gl.camera.rotation.y = k * 0.05;
    t += 1000; await tick(0.016); t += 1000; await tick(0.016);
    const prev = shown();
    gl.camera.rotation.y += 0.05;
    t += 10; await tick(0.016);
    const raw = expectedNow(buildHomeWalk(structuredClone(villa()) as unknown as DollhouseInput)).full;
    const gone = prev.filter((id) => !raw.includes(id));
    if (gone.length > 0) found = { from: k, gone };
  }
  expect(found).not.toBeNull();
  for (const id of found!.gone) expect(shown()).toContain(id); // held 10 ms after it left
  t += 400; await tick(0.016);
  for (const id of found!.gone) expect(shown()).not.toContain(id); // gone after 300 ms
  clock.mockRestore();
});

it('a parent re-render keeps the culling nodes attached (the ref callbacks are memoised): a hidden room stays as the scene left it', async () => {
  await render(OUT, villa(), { walk: { at: hall } });
  await tick(0.016);
  const hidden = rooms().find((r) => r.visible === false)!;
  expect(hidden).toBeDefined();
  hidden.visible = true; // tamper: only a fresh culling pass (what a detach/attach would trigger) would put it right again
  await act(async () => { root!.render(ui()); });
  await tick(0.016);
  expect(hidden.visible).toBe(true);
});

it('?cull=0 draws the whole mounted level again (the A/B switch of the perf runs)', async () => {
  window.history.replaceState(null, '', '/?cull=0');
  try {
    await render(OUT, villa(), { walk: { at: hall } });
    expect(shown().length).toBe(rooms().length);
  } finally { window.history.replaceState(null, '', '/'); }
});

it('a teleport to another level mounts that level and culls it too', async () => {
  await render(OUT, villa(), { walk: { at: upperRoom } });
  expect(shown()).toContain(upperRoom);
  expect(shown().length).toBeLessThanOrEqual(3);
  expect(shown().length).toBeLessThan(rooms().length);
});
