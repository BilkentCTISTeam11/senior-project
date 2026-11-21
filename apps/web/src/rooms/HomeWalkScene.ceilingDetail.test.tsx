// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { PerspectiveCamera, Vector3 } from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { homeDollhouseRooms, type DollhouseInput } from '@keyif/scene-engine';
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
 * LV-8c adoption in the villa walk: the walk asks for `ceilingDetail`, draws a room's dropped ceilings, ceiling frame and thin slabs with its own ceiling
 * material and the platforms' wall caps with the floor colour, all inside the room's culled group (they follow the room's visibility).
 */
const corridor = '01a1920d-d4da-7049-985c-eb1502e2907f';
const RAISED = { id: 'ra', x: 0, z: 0, width: 0.8, depth: 0.8, elevation: 0.1 };
const DROP = { id: 'dc', x: 0, z: 0, width: 1, depth: 1, elevation: 0.3 };
/** Every room gets a platform in its first corner (against two walls) and a dropped ceiling there. */
const withAreas = (extra: Record<string, unknown> = {}): HomeDetail => {
  const h = villa(extra) as unknown as { spaces: { room: Record<string, unknown> }[] };
  for (const s of h.spaces) {
    s.room.raisedAreas = [RAISED];
    s.room.ceilingAreas = [DROP];
  }
  return h as unknown as HomeDetail;
};

const rooms = () => [...element.querySelectorAll<HTMLElement & { visible?: boolean }>('[name^="room-"]')];
const shown = () => rooms().filter((r) => r.visible !== false).map((r) => r.getAttribute('name')!.slice(5));
const flag = (el: Element | null) => (el as (Element & { visible?: boolean }) | null)?.visible !== false;
const ceilings = () => [...element.querySelectorAll<HTMLElement>('[name^="walk-ceiling-"]')];
const roomOf = (el: Element) => el.closest('[name^="room-"]') as (HTMLElement & { visible?: boolean }) | null;

it('the fixture is meaningful: with ceilingDetail the engine builds ceiling parts and platform caps for these rooms', () => {
  const built = homeDollhouseRooms(withAreas() as unknown as DollhouseInput, { ceilingDetail: true }).rooms;
  expect(built.some((r) => (r.parts.droppedCeilingTops?.length ?? 0) > 0)).toBe(true);
  expect(built.some((r) => (r.parts.droppedCeilingWallCaps?.length ?? 0) > 0)).toBe(true);
  expect(built.some((r) => (r.parts.raisedWallCaps?.length ?? 0) > 0)).toBe(true);
});

it('mounts the dropped ceiling parts of a room inside its room group, with the walk\'s ceiling meshes (the wall caps apart, they lie on the wall)', async () => {
  await render(OUT, withAreas(), { walk: { at: corridor } });
  const own = element.querySelector(`[name="walk-ceiling-${corridor}"]`);
  expect(own).not.toBeNull();
  expect(roomOf(own!)?.getAttribute('name')).toBe(`room-${corridor}`);
  const meshes = [...own!.querySelectorAll('mesh')];
  expect(meshes.length).toBeGreaterThan(0);
  // the faces, and the wall caps as a mesh of their own (coplanar with the wall: polygon offset material)
  expect(own!.querySelector('[name^="walk-ceiling-faces-"]')).not.toBeNull();
  expect(own!.querySelector('[name^="walk-ceiling-caps-"]')).not.toBeNull();
});

it('the platforms\' wall caps are drawn too (floor colour: the room mesh), one per cap, inside the room group', async () => {
  await render(OUT, withAreas(), { walk: { at: corridor } });
  const built = homeDollhouseRooms(withAreas() as unknown as DollhouseInput, { ceilingDetail: true }).rooms.find((r) => r.spaceId === corridor)!;
  const caps = [...element.querySelectorAll(`[name^="raised-cap-${corridor}-"]`)];
  expect(caps.length).toBe(built.parts.raisedWallCaps!.length);
  for (const c of caps) expect(roomOf(c)?.getAttribute('name')).toBe(`room-${corridor}`);
});

it('a room without ceiling areas gets no ceiling group; a home without areas draws as before', async () => {
  await render(OUT, villa(), { walk: { at: corridor } });
  expect(ceilings()).toHaveLength(0);
  expect(element.querySelectorAll('[name^="raised-cap-"]')).toHaveLength(0);
});

it('the ceiling parts follow the room\'s culling: hidden with a culled room, shown with a drawn one, at every heading (same nodes)', async () => {
  const clock = vi.spyOn(performance, 'now');
  let t = 0;
  clock.mockImplementation(() => t);
  await render(OUT, withAreas(), { walk: { at: corridor } });
  const before = ceilings();
  expect(before.length).toBeGreaterThan(3);
  let sawShown = false, sawHidden = false;
  for (let k = 0; k < 12; k++) {
    gl.camera.rotation.y = (k * Math.PI) / 6;
    t += 1000;
    await tick(0.016);
    t += 1000;
    await tick(0.016);
    const on = new Set(shown());
    for (const c of ceilings()) {
      const room = roomOf(c)!;
      const id = room.getAttribute('name')!.slice(5);
      expect(flag(room), `${id} at ${k}`).toBe(on.has(id));
      // The ceiling group itself is never toggled on its own: it hides and shows only through its room.
      expect(flag(c)).toBe(true);
      if (on.has(id)) sawShown = true; else sawHidden = true;
    }
  }
  expect(sawShown && sawHidden).toBe(true);
  expect(ceilings()).toEqual(before);
  clock.mockRestore();
});
