// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { PerspectiveCamera, BufferGeometry, TOUCH } from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as engine from '@keyif/scene-engine';
import HomeDollhouse, { type HomeDollhouseProps } from './HomeDollhouse';
import { HIGHLIGHT_HEX, isometricPosition } from './dollhouseView';
import type { HomeDetail } from './homes.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const gl = vi.hoisted(() => ({ fail: false, invalidate: vi.fn(), camera: undefined as unknown as PerspectiveCamera, cameraProp: undefined as unknown }));
const ctl = vi.hoisted(() => ({ props: {} as Record<string, unknown>, api: undefined as undefined | { target: { x: number; y: number; z: number; set: (x: number, y: number, z: number) => void }; update: () => void } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, o?: { count?: number }) => (o?.count === undefined ? key : `${key}:${o.count}`) }),
}));
// Canvas renders its children as plain DOM elements (`mesh`, `group`, ...), which is enough to find floors and click them.
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, frameloop, camera }: { children: ReactNode; frameloop?: string; camera?: unknown }) => {
    gl.cameraProp = camera;
    if (gl.fail) throw new Error('WebGL unavailable');
    return <div data-testid="canvas" data-frameloop={frameloop}>{children}</div>;
  },
  useThree: (select: (s: unknown) => unknown) => select({ camera: gl.camera, invalidate: gl.invalidate }),
}));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof engine>();
  return { ...actual, homeDollhouseRooms: vi.fn(actual.homeDollhouseRooms), homeDollhouseStairs: vi.fn(actual.homeDollhouseStairs) };
});
// OrbitControls records its props and exposes a target/update pair like the real controls.
vi.mock('@react-three/drei', async () => {
  const React = await import('react');
  const { Vector3: V3 } = await import('three');
  return {
    OrbitControls: React.forwardRef((props: Record<string, unknown>, ref) => {
      ctl.props = props;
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
const home = (spaces: unknown[] = [space('s-a', 'l1'), space('s-b', 'l1', { x: 6 }), space('s-c', 'l2')]) => ({
  id: 'h1', name: 'Home', customName: null, createdAt: '', updatedAt: '2026-11-09T00:00:00Z',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 3, sortOrder: 1 }],
  spaces, connections: [],
}) as unknown as HomeDetail;

let root: ReturnType<typeof createRoot> | undefined;
let element: HTMLElement;
async function render(h: HomeDetail, levelId: string, onSelect = vi.fn(), selected: string | null = null) {
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await act(async () => { root!.render(<HomeDollhouse home={h} levelId={levelId} selectedSpaceId={selected} onSelect={onSelect} />); });
  return onSelect;
}
beforeEach(() => { gl.fail = false; ctl.api = undefined; ctl.props = {}; gl.camera = new PerspectiveCamera(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { act(() => root?.unmount()); root = undefined; element.remove(); vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const floors = () => [...element.querySelectorAll('mesh[name^="floor-"]')].map((m) => m.getAttribute('name'));
const roomFloors = () => floors().filter((n) => !n!.startsWith('floor-hole-'));

it('draws the selected level and the lower ones, on a demand frame loop, with the room count as the label', async () => {
  await render(home(), 'l1');
  expect(floors()).toEqual(['floor-s-a', 'floor-s-b']);
  expect(element.querySelector('[data-testid="home-dollhouse"]')?.getAttribute('aria-label')).toBe('homes.dollhouse.label:2');
  expect(element.querySelector('[data-testid="canvas"]')?.getAttribute('data-frameloop')).toBe('demand');
  act(() => root!.unmount());
  element.remove();
  await render(home(), 'l2');
  expect(floors()).toEqual(['floor-s-a', 'floor-s-b', 'floor-s-c']);
  expect(element.querySelector('[data-testid="home-dollhouse"]')?.getAttribute('aria-label')).toBe('homes.dollhouse.label:3');
});

it('leaves out unplaced and invalid rooms', async () => {
  await render(home([space('s-a', 'l1'), space('s-x', 'l1', { placed: false }), space('s-bad', 'l1', { room: { ...space('x', 'l1').room, invalid: true, floorPolygon: [] } })]), 'l1');
  expect(floors()).toEqual(['floor-s-a']);
});

it('reports the clicked floor', async () => {
  const onSelect = await render(home(), 'l1');
  await act(async () => { element.querySelector('mesh[name="floor-s-b"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('s-b');
});

it('shows the unavailable message when WebGL cannot start', async () => {
  gl.fail = true;
  await render(home(), 'l1');
  expect(element.querySelector('[role="alert"]')?.textContent).toBe('homes.dollhouse.unavailable');
  expect(element.querySelector('[data-testid="canvas"]')).toBeNull();
});

it('shows an empty note when nothing is drawable', async () => {
  await render(home([space('s-x', 'l1', { placed: false })]), 'l1');
  expect(element.textContent).toBe('homes.dollhouse.empty');
});

it('has zoom and reset buttons outside the canvas group', async () => {
  await render(home(), 'l1');
  const labels = [...element.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
  expect(labels).toEqual(['homes.dollhouse.zoomIn', 'homes.dollhouse.zoomOut', 'homes.dollhouse.reset']);
  expect(element.querySelector('[data-testid="home-dollhouse"] button')).toBeNull();
});

it('disposes its geometries on unmount', async () => {
  const dispose = vi.spyOn(BufferGeometry.prototype, 'dispose');
  await render(home(), 'l1');
  expect(dispose).not.toHaveBeenCalled();
  act(() => root!.unmount());
  expect(dispose.mock.calls.length).toBeGreaterThanOrEqual(3 * 3);
});

const rerender = async (h: HomeDetail, levelId: string, selected: string | null) => {
  await act(async () => { root!.render(<HomeDollhouse home={h} levelId={levelId} selectedSpaceId={selected} onSelect={vi.fn()} />); });
};

it('never moves the camera when the selection changes or the home reloads with the same geometry', async () => {
  await render(home(), 'l1');
  const position = gl.camera.position.clone();
  const prop = gl.cameraProp;
  const set = vi.spyOn(gl.camera.position, 'set');
  await rerender(home(), 'l1', 's-b');
  await rerender(home(), 'l1', 's-a');
  await rerender({ ...home(), updatedAt: '2026-11-10T00:00:00Z' }, 'l1', 's-a');
  expect(gl.cameraProp).toBe(prop);
  expect(gl.camera.position.equals(position)).toBe(true);
  expect(set).not.toHaveBeenCalled();
  // A level switch changes the frame and does re-frame (a fly-to, so it starts on the next animation frame).
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  await rerender(home(), 'l2', null);
  await act(async () => { vi.advanceTimersByTime(50); });
  expect(set).toHaveBeenCalled();
});

it('keeps floors outside the wall groups that hide with the camera', async () => {
  await render(home(), 'l1');
  const walls = [...element.querySelectorAll('group[name^="wall-"]')];
  expect(walls.length).toBeGreaterThan(0);
  expect(element.querySelectorAll('group[name^="wall-"] mesh[name^="floor-"]')).toHaveLength(0);
  expect(floors()).toHaveLength(2);
});

const params = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 };
const withStair = () => ({
  ...home([space('s-a', 'l1'), space('s-c', 'l2', { elevation: 0 })]),
  connections: [{ id: 'c1', kind: 'STAIR', spaceAId: 's-a', spaceBId: 's-c', openingAId: null, openingBId: null, stale: false, params }],
}) as unknown as HomeDetail;
const stairs = () => element.querySelectorAll('mesh[name="stair-c1"]');

it('renders a stair mesh only when its lower level is visible, and disposes it on unmount', async () => {
  const dispose = vi.spyOn(BufferGeometry.prototype, 'dispose');
  await render(withStair(), 'l1');
  expect(stairs()).toHaveLength(1);
  expect(element.querySelector('mesh[name="stair-c1"]')!.getAttribute('class')).toBeNull();
  const before = dispose.mock.calls.length;
  act(() => root!.unmount());
  expect(dispose.mock.calls.length).toBeGreaterThan(before);
  element.remove();
  await render(withStair(), 'l2');
  expect(stairs()).toHaveLength(1);
});

it('renders the floor hole sides of a cut floor and disposes them on unmount', async () => {
  const dispose = vi.spyOn(BufferGeometry.prototype, 'dispose');
  await render(withStair(), 'l2');
  const sides = element.querySelectorAll('mesh[name^="floor-hole-"]');
  expect(sides.length).toBeGreaterThan(0);
  const before = dispose.mock.calls.length;
  act(() => root!.unmount());
  expect(dispose.mock.calls.length).toBeGreaterThanOrEqual(before + sides.length);
  element.remove();
});

it('leaves the stair out when its lower level is above the shown one', async () => {
  const h = {
    ...home([space('s-a', 'l1'), space('s-c', 'l2'), space('s-d', 'l3', { elevation: 0 })]),
    levels: [{ id: 'l1', name: 'G', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'F', elevation: 3, sortOrder: 1 }, { id: 'l3', name: 'S', elevation: 6, sortOrder: 2 }],
    connections: [{ id: 'c1', kind: 'STAIR', spaceAId: 's-c', spaceBId: 's-d', openingAId: null, openingBId: null, stale: false, params }],
  } as unknown as HomeDetail;
  await render(h, 'l1');
  expect(stairs()).toHaveLength(0);
  act(() => root!.unmount());
  element.remove();
  await render(h, 'l2');
  expect(stairs()).toHaveLength(1);
});

// P3-6g R1 / R2 / R3: a draft home keeps its updatedAt; `draft.rev` is what makes the stair (and only the stair) rebuild.
const FOCUS = { target: { x: 2, y: 1.5, z: 1.5 }, radius: 4 };
const draftOf = (width: number) => {
  const h = withStair();
  return { ...h, connections: [{ ...h.connections[0]!, params: { ...params, width } }] } as unknown as HomeDetail;
};
const draftRender = async (h: HomeDetail, extra: Partial<HomeDollhouseProps>) => {
  await act(async () => { root!.render(<HomeDollhouse home={h} levelId="l2" selectedSpaceId={null} onSelect={vi.fn()} {...extra} />); });
};
const stairMeshes = () => vi.mocked(engine.homeDollhouseStairs).mock.results.map((r) => (r.value as ReturnType<typeof engine.homeDollhouse>).stairs[0]!.mesh);
const span = (m: { positions: ArrayLike<number> }, axis: number) => {
  const v = Array.from({ length: m.positions.length / 3 }, (_, i) => m.positions[i * 3 + axis]!);
  return Math.max(...v) - Math.min(...v);
};

it('R1: a stair parameter change re-renders the stair only when draft.rev changes; rooms are not extruded again', async () => {
  vi.mocked(engine.homeDollhouseRooms).mockClear();
  vi.mocked(engine.homeDollhouseStairs).mockClear();
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await draftRender(draftOf(1), { draft: { rev: 0 }, focus: FOCUS });
  expect(stairs()).toHaveLength(1);
  expect(stairMeshes()).toHaveLength(1);
  // The same saved version with a wider draft stair and the same rev: nothing is recomputed.
  await draftRender(draftOf(1.5), { draft: { rev: 0 }, focus: FOCUS });
  expect(stairMeshes()).toHaveLength(1);
  const dispose = vi.spyOn(BufferGeometry.prototype, 'dispose');
  await draftRender(draftOf(1.5), { draft: { rev: 1 }, focus: FOCUS });
  const meshes = stairMeshes();
  expect(meshes).toHaveLength(2);
  expect([0, 1, 2].map((a) => span(meshes[1]!, a))).not.toEqual([0, 1, 2].map((a) => span(meshes[0]!, a)));
  expect(Math.min(span(meshes[1]!, 0), span(meshes[1]!, 2))).toBeCloseTo(Math.min(span(meshes[0]!, 0), span(meshes[0]!, 2)) + 0.5, 1); // 1 m -> 1.5 m wide
  expect(stairs()).toHaveLength(1);
  expect(dispose).toHaveBeenCalled(); // the stale stair geometry
  expect(engine.homeDollhouseRooms).toHaveBeenCalledTimes(1); // R3: the rooms stay memoised on updatedAt
});

it('R2: parameter edits (rev bumps) leave the camera alone; a different focus or a level change re-frames', async () => {
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await draftRender(draftOf(1), { draft: { rev: 0 }, focus: FOCUS });
  // The initial camera is framed on the focus, not on the stair.
  expect(gl.cameraProp).toMatchObject({ position: isometricPosition({ target: [2, 1.5, 1.5], radius: 4 }) });
  const position = gl.camera.position.clone();
  const set = vi.spyOn(gl.camera.position, 'set');
  await draftRender(draftOf(1.4), { draft: { rev: 1 }, focus: { target: { ...FOCUS.target }, radius: FOCUS.radius } });
  await draftRender(draftOf(0.9), { draft: { rev: 2 }, focus: { target: { ...FOCUS.target }, radius: FOCUS.radius } });
  expect(set).not.toHaveBeenCalled();
  expect(gl.camera.position.equals(position)).toBe(true);
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  await draftRender(draftOf(0.9), { draft: { rev: 2 }, focus: { target: { x: 5, y: 1.5, z: 1.5 }, radius: 4 } });
  await act(async () => { vi.advanceTimersByTime(50); });
  expect(set).toHaveBeenCalled();
});

it('without a focus the frame comes from the rooms only: a draft bump never re-frames', async () => {
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await draftRender(draftOf(1), { draft: { rev: 0 } });
  const position = gl.camera.position.clone();
  const set = vi.spyOn(gl.camera.position, 'set');
  await draftRender(draftOf(2.5), { draft: { rev: 1 } });
  await draftRender({ ...withStair(), connections: [] } as unknown as HomeDetail, { draft: { rev: 2 } });
  expect(set).not.toHaveBeenCalled();
  expect(gl.camera.position.equals(position)).toBe(true);
});

// P3-6h h2a: level mode, stair halves, highlight, fly-to, zoom and pan.
const threeLevels = () => ({
  ...home([space('s-a', 'l1'), space('s-c', 'l2'), space('s-d', 'l3', { elevation: 0 })]),
  levels: [{ id: 'l1', name: 'G', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'F', elevation: 3, sortOrder: 1 }, { id: 'l3', name: 'S', elevation: 6, sortOrder: 2 }],
  connections: [{ id: 'c1', kind: 'STAIR', spaceAId: 's-a', spaceBId: 's-c', openingAId: null, openingBId: null, stale: false, params }],
}) as unknown as HomeDetail;
const modeRender = async (h: HomeDetail, levelId: string, extra: Partial<HomeDollhouseProps> = {}) => {
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await act(async () => { root!.render(<HomeDollhouse home={h} levelId={levelId} selectedSpaceId={null} onSelect={vi.fn()} {...extra} />); });
};

it('levelMode only draws exactly the chosen level and the stairs starting on it; upTo is the default', async () => {
  await modeRender(threeLevels(), 'l2', { levelMode: 'only' });
  expect(roomFloors()).toEqual(['floor-s-c']);
  expect(stairs()).toHaveLength(0);
  await act(async () => { root!.render(<HomeDollhouse home={threeLevels()} levelId="l1" selectedSpaceId={null} onSelect={vi.fn()} levelMode="only" />); });
  expect(roomFloors()).toEqual(['floor-s-a']);
  expect(stairs()).toHaveLength(1);
  await act(async () => { root!.render(<HomeDollhouse home={threeLevels()} levelId="l2" selectedSpaceId={null} onSelect={vi.fn()} />); });
  expect(roomFloors()).toEqual(['floor-s-a', 'floor-s-c']);
  expect(stairs()).toHaveLength(1);
});

it('draws the optional meshUpper only while the stair\'s upper level is shown', async () => {
  const withUpper = (real: typeof engine.homeDollhouseStairs) => (...a: Parameters<typeof engine.homeDollhouseStairs>) => {
    const d = real(...a);
    return { ...d, stairs: d.stairs.map((s) => ({ ...s, meshUpper: s.mesh })) };
  };
  const real = vi.mocked(engine.homeDollhouseStairs).getMockImplementation()!;
  vi.mocked(engine.homeDollhouseStairs).mockImplementation(withUpper(real));
  const upper = () => element.querySelectorAll('mesh[name="stair-upper-c1"]');
  await modeRender(withStair(), 'l1', { levelMode: 'only' });
  expect(stairs()).toHaveLength(1);
  expect(upper()).toHaveLength(0);
  // The upper level alone: the steps (lower level) are hidden, only the guard (meshUpper) stands on this floor.
  await act(async () => { root!.render(<HomeDollhouse home={withStair()} levelId="l2" selectedSpaceId={null} onSelect={vi.fn()} levelMode="only" />); });
  expect(stairs()).toHaveLength(0);
  expect(upper()).toHaveLength(1);
  await act(async () => { root!.render(<HomeDollhouse home={withStair()} levelId="l2" selectedSpaceId={null} onSelect={vi.fn()} />); });
  expect(stairs()).toHaveLength(1);
  expect(upper()).toHaveLength(1);
  await act(async () => { root!.render(<HomeDollhouse home={withStair()} levelId="l1" selectedSpaceId={null} onSelect={vi.fn()} />); });
  expect(upper()).toHaveLength(0);
  vi.mocked(engine.homeDollhouseStairs).mockImplementation(real);
});

it('tints the lower room blue and the upper room amber, with a coloured slab edge, and selection still wins', async () => {
  const color = (name: string) => element.querySelector(`mesh[name="${name}"] meshstandardmaterial`)!.getAttribute('color');
  await modeRender(withStair(), 'l2', { highlightSpaceIds: { lower: 's-a', upper: 's-c' } });
  expect(color('floor-s-a')).toBe(HIGHLIGHT_HEX.lower.floor);
  expect(color('floor-s-c')).toBe(HIGHLIGHT_HEX.upper.floor);
  expect(color('slab-edge-s-a')).toBe(HIGHLIGHT_HEX.lower.edge);
  expect(color('slab-edge-s-c')).toBe(HIGHLIGHT_HEX.upper.edge);
  await act(async () => { root!.render(<HomeDollhouse home={withStair()} levelId="l2" selectedSpaceId="s-a" onSelect={vi.fn()} highlightSpaceIds={{ lower: 's-a' }} />); });
  expect(color('floor-s-a')).toBe('#e0a86a');
  expect(color('slab-edge-s-a')).toBe(HIGHLIGHT_HEX.lower.edge);
  await act(async () => { root!.render(<HomeDollhouse home={withStair()} levelId="l2" selectedSpaceId={null} onSelect={vi.fn()} />); });
  expect(color('floor-s-a')).toBe('#e2ebe1');
  expect(color('slab-edge-s-a')).toBe('#dcdad5');
});

it('zoom and pan: min distance 0.15 radius, screen-space pan, one finger rotates and two dolly-pan', async () => {
  await modeRender(withStair(), 'l1', { focus: FOCUS });
  expect(ctl.props.enablePan).toBe(true);
  expect(ctl.props.screenSpacePanning).toBe(true);
  expect(ctl.props.minDistance).toBeCloseTo(FOCUS.radius * 0.15);
  expect(ctl.props.touches).toEqual({ ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN });
  expect(element.querySelector('[data-testid="home-dollhouse"]')!.className).toContain('touch-none');
});

it('clamps the orbit target to the home bounds plus 1 m on each change and moves the camera with it', async () => {
  await modeRender(withStair(), 'l1', { focus: FOCUS });
  const { bounds } = engine.homeDollhouseRooms(withStair());
  const onChange = ctl.props.onChange as () => void;
  ctl.api!.target.set(bounds!.maxX + 10, 1, bounds!.minZ - 10);
  gl.camera.position.set(0, 5, 0);
  act(() => onChange());
  expect(ctl.api!.target.x).toBeCloseTo(bounds!.maxX + 1);
  expect(ctl.api!.target.z).toBeCloseTo(bounds!.minZ - 1);
  expect(gl.camera.position.x).toBeCloseTo(-9); // moved by the same offset as the target
  expect(gl.camera.position.z).toBeCloseTo(9);
});

const flight = async (to: { x: number; y: number; z: number }) => {
  const target = ctl.api!.target;
  await act(async () => { root!.render(<HomeDollhouse home={withStair()} levelId="l1" selectedSpaceId={null} onSelect={vi.fn()} focus={{ target: to, radius: 4 }} />); });
  return target;
};
const goal = (t: { x: number; y: number; z: number }) => isometricPosition({ target: [t.x, t.y, t.z], radius: 4 });

it('flies to a new frame in 400 ms with ease-in-out, and the first mount is instant', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  await modeRender(withStair(), 'l1', { focus: FOCUS });
  expect(gl.camera.position.toArray()).toEqual(isometricPosition({ target: [2, 1.5, 1.5], radius: 4 }));
  const next = { x: 8, y: 1.5, z: 1.5 };
  await flight(next);
  const start = gl.camera.position.clone();
  expect(start.toArray()).toEqual(isometricPosition({ target: [2, 1.5, 1.5], radius: 4 })); // nothing has jumped yet
  await act(async () => { vi.advanceTimersByTime(192); });
  const mid = ctl.api!.target.x;
  expect(mid).toBeGreaterThan(2);
  expect(mid).toBeLessThan(5); // just before half time ease-in-out is still behind a linear tween's 4.7
  await act(async () => { vi.advanceTimersByTime(300); });
  expect(ctl.api!.target.x).toBeCloseTo(8);
  goal(next).forEach((n, i) => expect(gl.camera.position.getComponent(i)).toBeCloseTo(n, 6));
  expect(gl.invalidate).toHaveBeenCalled();
});

it('a new frame mid-flight starts from the current position and unmount cancels the tween', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  await modeRender(withStair(), 'l1', { focus: FOCUS });
  await flight({ x: 8, y: 1.5, z: 1.5 });
  await act(async () => { vi.advanceTimersByTime(200); });
  const mid = ctl.api!.target.x;
  const second = { x: -3, y: 1.5, z: 1.5 };
  await flight(second);
  await act(async () => { vi.advanceTimersByTime(16); });
  expect(Math.abs(ctl.api!.target.x - mid)).toBeLessThan(1); // continues from where it was, no jump to the first goal or the second
  await act(async () => { vi.advanceTimersByTime(500); });
  expect(ctl.api!.target.x).toBeCloseTo(-3);
  await flight({ x: 20, y: 1.5, z: 1.5 });
  const before = gl.camera.position.clone();
  act(() => root!.unmount());
  root = undefined;
  vi.advanceTimersByTime(1000);
  expect(gl.camera.position.equals(before)).toBe(true);
});

it('user input (the controls\' start event) cancels the fly-to tween and leaves the camera where the user took it', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  await modeRender(withStair(), 'l1', { focus: FOCUS });
  await flight({ x: 8, y: 1.5, z: 1.5 });
  await act(async () => { vi.advanceTimersByTime(150); });
  const mid = ctl.api!.target.x;
  expect(mid).toBeGreaterThan(2);
  expect(mid).toBeLessThan(8);
  (ctl.props.onStart as () => void)();
  const cam = gl.camera.position.clone();
  await act(async () => { vi.advanceTimersByTime(1000); });
  expect(ctl.api!.target.x).toBe(mid); // the tween no longer pulls the target to the goal
  expect(gl.camera.position.equals(cam)).toBe(true);
});

it('jumps instantly under reduced motion', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener: () => {}, removeEventListener: () => {} }));
  await modeRender(withStair(), 'l1', { focus: FOCUS });
  const next = { x: 8, y: 1.5, z: 1.5 };
  await flight(next);
  expect(ctl.api!.target.x).toBeCloseTo(8);
  goal(next).forEach((n, i) => expect(gl.camera.position.getComponent(i)).toBeCloseTo(n, 6));
});

// Camera azimuth for the stair editor's arrows (the camera-to-target direction on XZ, atan2(dx, dz)).
const withAzimuth = async (onCameraAzimuth: (a: number) => void, focus: { target: { x: number; y: number; z: number }; radius: number } = FOCUS) => {
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await act(async () => { root!.render(<HomeDollhouse home={withStair()} levelId="l1" selectedSpaceId={null} onSelect={vi.fn()} focus={focus} onCameraAzimuth={onCameraAzimuth} />); });
};

it('reports the camera azimuth once when the first frame is set (the default view looks from +x,+z: -135 degrees)', async () => {
  const seen = vi.fn();
  await withAzimuth(seen);
  expect(seen).toHaveBeenCalledTimes(1);
  expect(seen.mock.calls[0]![0]).toBeCloseTo((-3 * Math.PI) / 4, 6);
});

it('reports orbit changes throttled to about 100 ms, the latest value last', async () => {
  vi.useFakeTimers();
  const seen = vi.fn();
  await withAzimuth(seen);
  await act(async () => { vi.advanceTimersByTime(150); }); // past the window the first report opened
  seen.mockClear();
  const onChange = ctl.props.onChange as () => void;
  ctl.api!.target.set(2, 1.5, 1.5);
  // camera due west of the target looking east: azimuth +90 degrees
  gl.camera.position.set(-3, 1.5, 1.5);
  act(() => onChange());
  // camera due south of the target (z larger) looking towards -z: azimuth 180 degrees
  gl.camera.position.set(2, 1.5, 6);
  act(() => onChange());
  gl.camera.position.set(2, 1.5, -3);
  act(() => onChange());
  expect(seen).toHaveBeenCalledTimes(1);
  expect(seen.mock.calls[0]![0]).toBeCloseTo(Math.PI / 2, 6);
  await act(async () => { vi.advanceTimersByTime(100); });
  expect(seen).toHaveBeenCalledTimes(2);
  expect(seen.mock.calls[1]![0]).toBeCloseTo(0, 6); // camera at -z looks towards +z
  await act(async () => { vi.advanceTimersByTime(500); });
  expect(seen).toHaveBeenCalledTimes(2);
});

it('reports once more when a fly-to settles', async () => {
  vi.useFakeTimers();
  const seen = vi.fn();
  await withAzimuth(seen);
  seen.mockClear();
  await act(async () => { root!.render(<HomeDollhouse home={withStair()} levelId="l1" selectedSpaceId={null} onSelect={vi.fn()} focus={{ target: { x: 8, y: 1.5, z: 1.5 }, radius: 4 }} onCameraAzimuth={seen} />); });
  await act(async () => { vi.advanceTimersByTime(600); });
  expect(seen).toHaveBeenCalled();
  // the settled frame is the isometric view again
  expect(seen.mock.calls.at(-1)![0]).toBeCloseTo((-3 * Math.PI) / 4, 4);
});

it('stops reporting after unmount', async () => {
  vi.useFakeTimers();
  const seen = vi.fn();
  await withAzimuth(seen);
  const onChange = ctl.props.onChange as () => void;
  act(() => onChange());
  act(() => onChange()); // pending trailing report
  seen.mockClear();
  act(() => root!.unmount());
  root = undefined;
  await act(async () => { vi.advanceTimersByTime(500); });
  expect(seen).not.toHaveBeenCalled();
});
