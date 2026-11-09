// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { PerspectiveCamera, BufferGeometry } from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as engine from '@keyif/scene-engine';
import HomeDollhouse, { type HomeDollhouseProps } from './HomeDollhouse';
import { isometricPosition } from './dollhouseView';
import type { HomeDetail } from './homes.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const gl = vi.hoisted(() => ({ fail: false, invalidate: vi.fn(), camera: undefined as unknown as PerspectiveCamera, cameraProp: undefined as unknown }));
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
vi.mock('@react-three/drei', () => ({ OrbitControls: () => null }));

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
beforeEach(() => { gl.fail = false; gl.camera = new PerspectiveCamera(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { act(() => root?.unmount()); root = undefined; element.remove(); vi.restoreAllMocks(); });

const floors = () => [...element.querySelectorAll('mesh[name^="floor-"]')].map((m) => m.getAttribute('name'));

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
  // A level switch changes the frame and does re-frame.
  await rerender(home(), 'l2', null);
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
  await draftRender(draftOf(0.9), { draft: { rev: 2 }, focus: { target: { x: 5, y: 1.5, z: 1.5 }, radius: 4 } });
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
