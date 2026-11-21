// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { PerspectiveCamera, BufferGeometry, Raycaster, TOUCH, Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as engine from '@keyif/scene-engine';
import * as cutWalls from './cutWalls';
import HomeDollhouse, { buildGeos, railFadeId, type HomeDollhouseProps } from './HomeDollhouse';
import { HIGHLIGHT_HEX, isometricPosition } from './dollhouseView';
import type * as BoxMeshes from './homeBoxMeshes';
import type { BoxSet } from './homeBoxMeshes';
import { contentsL1, contentsL2 } from './homeBoxesTestKit';
import { mergeWallLifts, wallsCoplanar } from './tallWalls';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import type { HomeDetail } from './homes.api';
import evimFixture from '../../../../packages/scene-engine/src/__fixtures__/evimStairHome.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const gl = vi.hoisted(() => ({ fail: false, invalidate: vi.fn(), camera: undefined as unknown as PerspectiveCamera, cameraProp: undefined as unknown, renderer: undefined as unknown }));
const ctl = vi.hoisted(() => ({ props: {} as Record<string, unknown>, api: undefined as undefined | { enabled?: boolean; target: { x: number; y: number; z: number; set: (x: number, y: number, z: number) => void }; update: () => void } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, o?: { count?: number; names?: string }) => (o?.names !== undefined ? `${key}:${o.names}` : o?.count === undefined ? key : `${key}:${o.count}`) }),
}));
// Canvas renders its children as plain DOM elements (`mesh`, `group`, ...), which is enough to find floors and click them.
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, frameloop, camera }: { children: ReactNode; frameloop?: string; camera?: unknown }) => {
    gl.cameraProp = camera;
    if (gl.fail) throw new Error('WebGL unavailable');
    return <div data-testid="canvas" data-frameloop={frameloop}>{children}</div>;
  },
  useThree: (select: (s: unknown) => unknown) => select({ camera: gl.camera, invalidate: gl.invalidate, gl: gl.renderer }),
}));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof engine>();
  return { ...actual, homeDollhouseRooms: vi.fn(actual.homeDollhouseRooms), homeDollhouseStairs: vi.fn(actual.homeDollhouseStairs), spaceVoids: vi.fn(actual.spaceVoids), wallOccluders: vi.fn(actual.wallOccluders), wallsFacingOut: vi.fn(actual.wallsFacingOut) };
});
// P3-3e-3 S3: the furniture boxes are real three objects mounted with `<primitive>` (a DOM element here); the harness keeps every set built.
const boxSets = vi.hoisted(() => ({ built: [] as unknown[] }));
vi.mock('./homeBoxMeshes', async (importOriginal) => {
  const actual = await importOriginal<typeof BoxMeshes>();
  return { ...actual, buildBoxSet: (...a: Parameters<typeof actual.buildBoxSet>) => { const set = actual.buildBoxSet(...a); boxSets.built.push(set); return set; } };
});
vi.mock('./cutWalls', async (importOriginal) => {
  const actual = await importOriginal<typeof cutWalls>();
  return { ...actual, buildBodies: vi.fn(actual.buildBodies), buildWallCaps: vi.fn(actual.buildWallCaps), buildBodyBand: vi.fn(actual.buildBodyBand) };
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
beforeEach(() => { boxSets.built.length = 0; gl.renderer = undefined; gl.fail = false; ctl.api = undefined; ctl.props = {}; gl.camera = new PerspectiveCamera(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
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

it('an engine throw in the gallery voids draws the floors and warns, instead of blanking the 3D tab', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const spy = vi.mocked(engine.spaceVoids);
  const real = spy.getMockImplementation()!; // vi.fn keeps an overridden implementation across tests: put it back
  spy.mockImplementation(() => { throw new Error('void engine failed'); });
  try {
    await render(withStair(), 'l2');
    expect(roomFloors().length).toBeGreaterThan(0);
    expect(warn).toHaveBeenCalled();
  } finally {
    spy.mockImplementation(real);
  }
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

it('E22c: a draft stair never gives the stair hall an invented opening, moved or not; a revision that changes nothing keeps the rooms memoised', async () => {
  const connection = (origin: number[], riserCount = 14) => ({ id: 'c1', kind: 'STAIR', spaceAId: 's-hall', spaceBId: 's-up', openingAId: null, openingBId: null, stale: false, params: { ...params, origin, riserCount } });
  const hall = space('s-hall', 'l1', { kind: 'STAIR_HALL', roomType: null, room: { ...space('s-hall', 'l1').room, floorPolygon: [[0, 0], [4.6, 0], [4.6, 3], [0, 3]], ceilingHeight: 5 } });
  const up = space('s-up', 'l2', { room: { ...space('s-up', 'l2').room, floorPolygon: [[0, 0], [6, 0], [6, 3], [0, 3]] } });
  const draft = (c: unknown) => ({ ...home([hall, up]), connections: [c] }) as unknown as HomeDetail;
  const inferred = () => {
    const results = vi.mocked(engine.homeDollhouseRooms).mock.results;
    return (results[results.length - 1]!.value as ReturnType<typeof engine.homeDollhouseRooms>).rooms.find((r) => r.spaceId === 's-hall')!.shared?.inferred ?? [];
  };
  vi.mocked(engine.homeDollhouseRooms).mockClear();
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await draftRender(draft(connection([1, 1])), { draft: { rev: 0 } });
  expect(engine.homeDollhouseRooms).toHaveBeenCalledTimes(1);
  expect(inferred()).toEqual([]);
  await draftRender(draft(connection([1, 2])), { draft: { rev: 0 } });
  expect(engine.homeDollhouseRooms).toHaveBeenCalledTimes(1);
  await draftRender(draft(connection([1, 2], 15)), { draft: { rev: 1 } });
  expect(inferred()).toEqual([]);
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
  expect(color('slab-edge-s-c')).toBe('#dcdad5'); // the upper room's amber edge looked like a red line under the walls: neutral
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

// ---- Plan aligned to the walls: the default camera is measured from the wall axes ----
const deg = (d: number) => (d * Math.PI) / 180;
it('viewAngle keeps the 45 degree iso view but measures it from the wall axes (the arrows agree with the plan)', async () => {
  const angle = deg(-16);
  const seen = vi.fn();
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await act(async () => { root!.render(<HomeDollhouse home={withStair()} levelId="l1" selectedSpaceId={null} onSelect={vi.fn()} focus={FOCUS} viewAngle={angle} onCameraAzimuth={seen} />); });
  // The initial camera prop and the framed camera are on the same side: wall-frame (+x, +z) turned back into the home frame.
  const initial = (gl.cameraProp as { position: [number, number, number] }).position;
  expect(initial).toEqual(isometricPosition({ target: [2, 1.5, 1.5], radius: 4 }, angle));
  const azimuth = seen.mock.calls[0]![0] as number;
  // Seen on screen the home axes are turned by the view angle: 3B's right/up snap to the same wall axes as the plan's.
  expect(engine.screenAxes(azimuth, angle).right[0]).toBeCloseTo(engine.planAxes(angle).right[0], 9);
  expect(engine.screenAxes(azimuth, angle).right[1]).toBeCloseTo(engine.planAxes(angle).right[1], 9);
  expect(engine.screenAxes(azimuth, angle).up[0]).toBeCloseTo(engine.planAxes(angle).up[0], 9);
  // And the camera sits 16 degrees off the unturned default (azimuth -135 degrees).
  expect(azimuth).toBeCloseTo((-3 * Math.PI) / 4 - deg(16), 6);
});

// ---- Drag the stair in 3B ----
const RECT3 = { left: 0, top: 0, width: 400, height: 400 };
const stairDrag = (extra: Partial<HomeDollhouseProps> & { onStairDrag: HomeDollhouseProps['onStairDrag'] }) => async () => {
  gl.renderer = { domElement: { getBoundingClientRect: () => RECT3 } };
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await act(async () => { root!.render(<HomeDollhouse home={withStair()} levelId="l1" selectedSpaceId={null} onSelect={vi.fn()} focus={FOCUS} dragStairId="c1" {...extra} />); });
};
const frames: (() => void)[] = [];
const pointer = (type: string, x: number, y: number, pointerId = 1) => Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }), { pointerId });
/** Where the ray through client pixel (x, y) of the 400 x 400 canvas meets y = planeY (independent of the component). */
function expectedPlanePoint(x: number, y: number, planeY: number): [number, number] {
  gl.camera.updateMatrixWorld();
  const ndc = new Vector3((x / 400) * 2 - 1, -((y / 400) * 2 - 1), 0.5).unproject(gl.camera);
  const o = gl.camera.position;
  const d = ndc.sub(o).normalize();
  const t = (planeY - o.y) / d.y;
  return [o.x + d.x * t, o.z + d.z * t];
}
const stairLowerY = () => vi.mocked(engine.homeDollhouseStairs).mock.results.at(-1)!.value.stairs[0].lowerY as number;
const press = (x: number, y: number) => act(async () => { element.querySelector('mesh[name="stair-c1"]')!.dispatchEvent(pointer('pointerdown', x, y)); });
const move = (x: number, y: number, id = 1) => act(async () => { window.dispatchEvent(pointer('pointermove', x, y, id)); });
const release = (x: number, y: number, id = 1) => act(async () => { window.dispatchEvent(pointer('pointerup', x, y, id)); });
const flush = () => act(async () => { while (frames.length) frames.shift()!(); });

describe('drag the stair in 3B', () => {
  beforeEach(() => {
    frames.length = 0;
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  it('pointer down on the stair turns the orbit controls off, moves report plane points once per frame, release turns them back on', async () => {
    const onStairDrag = vi.fn();
    await stairDrag({ onStairDrag })();
    const planeY = stairLowerY();
    expect(ctl.api!.enabled).not.toBe(false);
    await press(200, 200);
    expect(ctl.api!.enabled).toBe(false);
    expect(onStairDrag).toHaveBeenCalledTimes(1);
    const [p0, phase0] = onStairDrag.mock.calls[0]!;
    expect(phase0).toBe('start');
    const e0 = expectedPlanePoint(200, 200, planeY);
    expect(p0[0]).toBeCloseTo(e0[0], 6);
    expect(p0[1]).toBeCloseTo(e0[1], 6);
    // Several moves in one frame: the last one only, and nothing before the 4 px threshold.
    await move(201, 201);
    expect(frames).toHaveLength(0);
    await move(230, 190);
    await move(260, 180);
    expect(onStairDrag).toHaveBeenCalledTimes(1);
    expect(frames).toHaveLength(1);
    await flush();
    expect(onStairDrag).toHaveBeenCalledTimes(2);
    const [p1, phase1] = onStairDrag.mock.calls[1]!;
    expect(phase1).toBe('move');
    const e1 = expectedPlanePoint(260, 180, planeY);
    expect(p1[0]).toBeCloseTo(e1[0], 6);
    expect(p1[1]).toBeCloseTo(e1[1], 6);
    // A move still waiting for its frame is delivered before the end.
    await move(280, 170);
    await release(280, 170);
    expect(onStairDrag.mock.calls.map((c) => c[1])).toEqual(['start', 'move', 'move', 'end']);
    const end = onStairDrag.mock.calls[3]![0] as [number, number];
    const e3 = expectedPlanePoint(280, 170, planeY);
    expect(end[0]).toBeCloseTo(e3[0], 6);
    expect(ctl.api!.enabled).toBe(true);
    // The gesture is over: later moves report nothing.
    await move(300, 160);
    await flush();
    expect(onStairDrag).toHaveBeenCalledTimes(4);
  });

  it('a tap without movement (under 4 px) reports start and end and no move', async () => {
    const onStairDrag = vi.fn();
    await stairDrag({ onStairDrag })();
    await press(180, 220);
    await move(182, 221);
    await release(182, 221);
    await flush();
    expect(onStairDrag.mock.calls.map((c) => c[1])).toEqual(['start', 'end']);
    expect(ctl.api!.enabled).toBe(true);
  });

  it('a second finger cancels the drag, keeps the last point and gives the controls back; a cancelled pointer does too', async () => {
    const onStairDrag = vi.fn();
    await stairDrag({ onStairDrag })();
    await press(200, 200);
    await move(260, 200);
    await act(async () => { window.dispatchEvent(pointer('pointerdown', 50, 50, 2)); });
    expect(onStairDrag.mock.calls.map((c) => c[1])).toEqual(['start', 'move', 'cancel']);
    expect(ctl.api!.enabled).toBe(true);
    onStairDrag.mockClear();
    await press(200, 200);
    await act(async () => { window.dispatchEvent(pointer('pointercancel', 200, 200)); });
    expect(onStairDrag.mock.calls.map((c) => c[1])).toEqual(['start', 'cancel']);
    expect(ctl.api!.enabled).toBe(true);
  });

  it('another finger\'s moves and release are ignored while the drag lasts', async () => {
    const onStairDrag = vi.fn();
    await stairDrag({ onStairDrag })();
    await press(200, 200);
    await move(300, 300, 2);
    await release(300, 300, 2);
    await flush();
    expect(onStairDrag.mock.calls.map((c) => c[1])).toEqual(['start']);
  });

  it('unmounting mid-drag cancels the gesture (the controls go away with the scene)', async () => {
    const onStairDrag = vi.fn();
    await stairDrag({ onStairDrag })();
    await press(200, 200);
    act(() => root!.unmount());
    root = undefined;
    expect(onStairDrag.mock.calls.map((c) => c[1])).toEqual(['start', 'cancel']);
    // Nothing keeps listening after the unmount.
    await move(300, 160);
    expect(onStairDrag).toHaveBeenCalledTimes(2);
  });

  it('does nothing without a handler, for another stair id, and on a non-primary button', async () => {
    await stairDrag({ onStairDrag: undefined })();
    await press(200, 200);
    expect(ctl.api!.enabled).not.toBe(false);
    act(() => root!.unmount());
    element.remove();
    const other = vi.fn();
    await stairDrag({ onStairDrag: other, dragStairId: 'nope' })();
    await press(200, 200);
    expect(other).not.toHaveBeenCalled();
    act(() => root!.unmount());
    element.remove();
    await stairDrag({ onStairDrag: other })();
    await act(async () => { element.querySelector('mesh[name="stair-c1"]')!.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true, clientX: 200, clientY: 200, button: 2 }), { pointerId: 1 })); });
    expect(other).not.toHaveBeenCalled();
    expect(ctl.api!.enabled).not.toBe(false);
  });
});

it('E22b: every visible room is cut low with a cap on its walls (all-level and single-level modes), and the camera hides no wall', async () => {
  const caps = () => [...element.querySelectorAll('mesh[name^="wall-cap-"]')].map((m) => m.getAttribute('name'));
  await render(home(), 'l2');
  expect(caps()).toEqual(['wall-cap-s-a', 'wall-cap-s-b', 'wall-cap-s-c']);
  // Orbiting to any side leaves every wall group in place (no camera-angle disappearance in the low-wall view).
  const before = element.querySelectorAll('group[name^="wall-"]').length;
  gl.camera.position.set(-20, 5, -20);
  await act(async () => { (ctl.props.onChange as () => void)?.(); });
  expect(element.querySelectorAll('group[name^="wall-"]').length).toBe(before);
  act(() => root!.unmount());
  element.remove();
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await act(async () => { root!.render(<HomeDollhouse home={home()} levelId="l2" levelMode="only" selectedSpaceId={null} onSelect={vi.fn()} />); });
  expect(caps()).toEqual(['wall-cap-s-c']);
});

describe('E31: outer walls at full height (outerWalls="tall")', () => {
  const tall = async (h: HomeDetail, levelId: string, extra: Partial<HomeDollhouseProps> = {}) => {
    element = document.createElement('div');
    document.body.appendChild(element);
    root = createRoot(element);
    await act(async () => { root!.render(<HomeDollhouse home={h} levelId={levelId} selectedSpaceId={null} onSelect={vi.fn()} outerWalls="tall" {...extra} />); });
  };
  const lifted = (spaceId: string) => [...new Set([...element.querySelectorAll(`mesh[name^="wall-lift-${spaceId}-"]`)].map((m) => m.getAttribute('name')!.replace(`wall-lift-${spaceId}-`, '').replace(/-\d+$/, '')))].sort();
  const clipCount = (m: Element) => (m.querySelector('meshStandardMaterial')!.getAttribute('clippingplanes') ?? '').split('[object Object]').length - 1;

  it('two rooms side by side: the outer walls get a second, full-height mesh above the cut, the walls between the rooms stay low; default is low everywhere', async () => {
    // s-a x 0..4, s-b x 4.2..8.2: s-a's wall 1 and s-b's wall 3 face each other.
    const h = home([space('s-a', 'l1'), space('s-b', 'l1', { x: 4.2 })]);
    await tall(h, 'l1');
    expect(lifted('s-a')).toEqual(['0', '2', '3']);
    expect(lifted('s-b')).toEqual(['0', '1', '2']);
    // The low mesh keeps the room's cut; the upper mesh is clipped from below only (the whole wall is outer: no lateral plane).
    const group = element.querySelector('group[name="wall-s-a-0"]')!;
    const base = [...group.querySelectorAll('mesh:not([name^="wall-lift-"])')];
    const lift = [...group.querySelectorAll('mesh[name^="wall-lift-"]')];
    expect(lift).toHaveLength(base.length);
    for (const m of lift) expect(clipCount(m)).toBe(1);
    // The only cut wall left is the one between the rooms (a shared body with its own cap): the rooms' own walls need no cap.
    expect(element.querySelectorAll('mesh[name^="shared-cap-"]')).toHaveLength(1);
    expect(element.querySelector('mesh[name="wall-cap-s-a"]')).toBeNull();
    act(() => root!.unmount());
    element.remove();
    await render(h, 'l1');
    expect(element.querySelectorAll('mesh[name^="wall-lift-"]')).toHaveLength(0);
  });

  it('a wall that is outer over a part only keeps its low band and the cap along all of it; its lifted part is a group of its own', async () => {
    // s-b (2 m wide) stands behind the first half of s-a's wall 2 (no shared body: 0.45 m apart), the other half is an outer wall.
    const h = home([space('s-a', 'l1'), space('s-b', 'l1', { z: 3.45, x: 2, room: { ...space('x', 'l1').room, id: 'room-s-b', floorPolygon: [[0, 0], [2, 0], [2, 2], [0, 2]] } })]);
    await tall(h, 'l1');
    expect(element.querySelector('group[name="lift-s-a-2"]')).not.toBeNull();
    expect(element.querySelectorAll('group[name="wall-s-a-2"] mesh[name^="wall-lift-"]')).toHaveLength(0);
    // The lifted part is clipped from below and at the end of its stretch (2 planes: the stretch reaches the wall's end).
    for (const m of element.querySelectorAll('group[name="lift-s-a-2"] mesh')) expect(clipCount(m)).toBe(2);
    // The walls that are outer over their whole length keep their upper meshes in the wall group.
    expect(element.querySelector('group[name="lift-s-a-0"]')).toBeNull();
    expect(element.querySelectorAll('group[name="wall-s-a-0"] mesh[name^="wall-lift-"]').length).toBeGreaterThan(0);
    // The cap is there for the partly lifted wall, pushed back in depth so it loses against the wall faces above it.
    expect(element.querySelector('mesh[name="wall-cap-s-a"]')).not.toBeNull();
    const facing = vi.mocked(engine.wallsFacingOut).mock.calls.at(-1)![1].map((w) => w.id);
    expect(facing).toContain('s-a:2:lift');
    expect(facing).not.toContain('s-a:2');
    expect(facing).toContain('s-a:0');
  });

  it('a room alone has every wall at full height and no cap', async () => {
    await tall(home([space('s-a', 'l1')]), 'l1');
    expect(lifted('s-a')).toEqual(['0', '1', '2', '3']);
    expect(element.querySelector('mesh[name="wall-cap-s-a"]')).toBeNull();
  });

  it('Evim: the outer walls fade while the camera sees their outer side; a wall between two rooms is no candidate', async () => {
    const h = evimFixture as unknown as HomeDetail;
    const ground = h.levels.reduce((a, l) => (l.sortOrder < a.sortOrder ? l : a)).id;
    await tall(h, ground, { levelMode: 'only' });
    const facing = vi.mocked(engine.wallsFacingOut).mock.calls.at(-1)![1];
    const ids = new Set(facing.map((w) => w.id));
    const name = (n: string) => h.spaces.find((s) => s.room.name === n)!.id;
    // The living room's two free sides are candidates, its walls to the storage, the study and the corridor are not.
    expect(ids.has(`${name('Living ro')}:0`)).toBe(true);
    expect(ids.has(`${name('Living ro')}:3`)).toBe(true);
    expect(ids.has(`${name('Living ro')}:1`)).toBe(false);
    expect(ids.has(`${name('Living ro')}:2`)).toBe(false);
    // The closed Stairs box (a stair room: every wall tall) is a candidate on all sides; the corridor scanned around it adds no second west wall.
    for (let i = 0; i < 6; i++) expect(ids.has(`${name('Stairs')}:${i}`)).toBe(true);
    expect(ids.has(`${name('Corridor / Hall')}:2`)).toBe(false);
    // Every candidate room wall carries its outward normal.
    expect(facing.filter((w) => !w.id.startsWith('body:')).every((w) => w.nx !== undefined && w.nz !== undefined)).toBe(true);
  });
});

describe('P3-6m: the wall handrail and the wall behind it (classic 3B)', () => {
  const conn = evimFixture.connections[0]!;
  const evimHome = (wallHandrail: string | undefined, extra: Record<string, unknown> = {}) => {
    const railings: Record<string, unknown> = {
      inner: { kind: 'NONE', height: 1.1, spacing: 0.15, style: 'SQUARE' }, outer: { kind: 'BALUSTER', height: 1.1, spacing: 0.15, style: 'SQUARE' },
      edgeHeight: 1.1, newel: { at: 'START', finial: 'BALL' }, stairwellGuard: true, guard: { style: 'SQUARE' },
    };
    if (wallHandrail !== undefined) railings.wallHandrail = wallHandrail;
    return { ...evimFixture, ...extra, connections: [{ ...conn, params: { ...conn.params, railings } }] } as unknown as HomeDetail;
  };
  const upperLevel = (h: HomeDetail) => h.levels.reduce((a, l) => (l.sortOrder > a.sortOrder ? l : a)).id;
  const clipped = (m: Element) => m.querySelector('meshStandardMaterial')!.getAttribute('clippingplanes') !== null;

  const tallIds = new Set<string>([conn.spaceAId, conn.spaceBId!]);
  const wallGroups = () => [...element.querySelectorAll('group[name^="wall-"]')];
  const groupSpace = (g: Element) => g.getAttribute('name')!.replace(/^wall-/, '').replace(/-\d+$/, '');

  it('RIGHT: the stair\'s rooms stand tall (no clip plane on their walls, no cap), the other rooms stay cut with their caps', async () => {
    const h = evimHome('RIGHT');
    await render(h, upperLevel(h));
    // The rails are split by the wall they stand on (one mesh per host wall).
    expect(element.querySelectorAll('mesh[name^="stair-wall-rail-"]').length).toBeGreaterThan(0);
    const tallGroups = wallGroups().filter((g) => tallIds.has(groupSpace(g)));
    expect(tallGroups.length).toBeGreaterThan(0);
    for (const g of tallGroups) for (const m of g.querySelectorAll('mesh:not([name^="wall-lift-"])')) expect(clipped(m)).toBe(false);
    for (const g of wallGroups().filter((x) => !tallIds.has(groupSpace(x)))) for (const m of g.querySelectorAll('mesh')) expect(clipped(m)).toBe(true);
    const capRooms = [...element.querySelectorAll('mesh[name^="wall-cap-"]')].map((m) => m.getAttribute('name')!.replace('wall-cap-', ''));
    expect(capRooms.length).toBeGreaterThan(0);
    for (const id of tallIds) expect(capRooms).not.toContain(id);
    // A tall room has no clip plane at all, not even on its floor.
    expect(clipped(element.querySelector(`mesh[name="floor-${conn.spaceAId}"]`)!)).toBe(false);
  });
  it('a lifted wall of a CUT room keeps its low-cut mesh and gets a second, ranged mesh of the same geometry (no coplanar full-height duplicate)', async () => {
    const h = evimHome('RIGHT');
    const cutId = h.spaces.find((s) => !tallIds.has(s.id))!.id;
    const ctx = engine.homeDollhouseRooms(h);
    const real = engine.homeDollhouseStairs(h, ctx, { separateWallHandrails: true, supportedWallHandrailsOnly: true });
    const lifts = [...(real.wallLifts ?? []), { spaceId: cutId, wallIndex: 0, u0: 0.4, u1: 1.2 }];
    vi.mocked(engine.homeDollhouseStairs).mockImplementationOnce(() => ({ ...real, wallLifts: lifts }));
    await render(h, upperLevel(h));
    const group = element.querySelector(`group[name="wall-${cutId}-0"]`)!;
    const base = [...group.querySelectorAll('mesh')];
    // E31: a partly lifted wall's upper meshes are a group of their own (only they fade; the low band and its cap stay).
    const liftGroup = element.querySelector(`group[name="lift-${cutId}-0"]`)!;
    const lift = [...liftGroup.querySelectorAll('mesh[name^="wall-lift-"]')];
    expect(base.length).toBeGreaterThan(0);
    expect(base.every((m) => !m.getAttribute('name')?.startsWith('wall-lift-'))).toBe(true);
    expect(lift).toHaveLength(base.length);
    for (const m of [...base, ...lift]) expect(clipped(m)).toBe(true); // the base is cut low, the range is clipped from below and sideways
    // The other walls of that room have no second mesh.
    expect(element.querySelectorAll(`group[name="wall-${cutId}-1"] mesh[name^="wall-lift-"]`)).toHaveLength(0);
  });
  const bodyBetween = (h: HomeDetail, aId: string, bId: string) => {
    const ctx = engine.homeDollhouseRooms(h);
    const room = ctx.rooms.find((r) => r.spaceId === aId)!;
    const body = {
      id: 'B2', levelId: room.levelId, a: { spaceId: aId, wallIndex: 0 }, b: { spaceId: bId, wallIndex: 0 },
      polygon: [[0, 0], [1, 0], [1, 0.2], [0, 0.2]], yMin: room.transform.y, yMax: room.transform.y + room.height, thickness: 0.2, u0: 0, u1: 1, bInterval: [0, 1],
      openings: [], confidence: 'normal', placementFlag: false, loadBearingNote: false, thickHint: false,
    };
    vi.mocked(engine.homeDollhouseRooms).mockImplementationOnce(() => ({ ...ctx, sharedWalls: { bodies: [body], notes: [], byRoom: new Map(), inferred: [] } }) as never);
  };
  it('a shared body between a tall room and a cut neighbour is not cut as one piece: P3-6p gives it the neighbour\'s low band with a cap and a full-height upper part; between two cut rooms it is cut', async () => {
    const h = evimHome('RIGHT');
    const groundCut = h.spaces.filter((x) => !tallIds.has(x.id) && x.levelId === h.spaces.find((y) => y.id === conn.spaceAId)!.levelId);
    expect(groundCut.length).toBeGreaterThanOrEqual(2);
    bodyBetween(h, conn.spaceAId, groundCut[0]!.id);
    await render(h, upperLevel(h));
    // The base visual (built for the stairs' rooms only) is still uncut; what changed (P3-6o B3 said "uncut, no cap"): the body is drawn as
    // two meshes of its geometry, a band cut at the cut neighbour's low wall with a cap on it, and an upper part from that cut up (it fades).
    const tallBody = vi.mocked(cutWalls.buildBodies).mock.results.at(-1)!.value.get('B2');
    expect(tallBody.mat.clippingPlanes ?? null).toBeNull();
    expect(element.querySelectorAll('group[name="shared-wall-B2"] mesh[name="shared-cap-B2"]')).toHaveLength(1);
    expect(element.querySelectorAll('group[name="shared-wall-B2"] > mesh')).toHaveLength(2); // the band and its cap
    expect(element.querySelectorAll('group[name="shared-lift-B2"] > mesh')).toHaveLength(1);
    act(() => root!.unmount());
    element.remove();
    bodyBetween(h, groundCut[0]!.id, groundCut[1]!.id);
    await render(h, upperLevel(h));
    const cutBody = vi.mocked(cutWalls.buildBodies).mock.results.at(-1)!.value.get('B2');
    expect(cutBody.mat.clippingPlanes).toHaveLength(1);
    expect(element.querySelector('group[name="shared-lift-B2"]')).toBeNull();
  });
  it('a shared body behind the rail is not clipped and has no cap', async () => {
    const h = evimHome('RIGHT');
    const ctx = engine.homeDollhouseRooms(h);
    const first = engine.homeDollhouseStairs(h, ctx, { separateWallHandrails: true }).wallLifts![0]!;
    const room = ctx.rooms.find((r) => r.spaceId === first.spaceId)!;
    const body = {
      id: 'B1', levelId: room.levelId, a: { spaceId: first.spaceId, wallIndex: first.wallIndex }, b: { spaceId: 'other', wallIndex: 0 },
      polygon: [[0, 0], [1, 0], [1, 0.2], [0, 0.2]], yMin: room.transform.y, yMax: room.transform.y + room.height, thickness: 0.2, u0: first.u0, u1: first.u1, bInterval: [0, 1],
      openings: [], confidence: 'normal', placementFlag: false, loadBearingNote: false, thickHint: false,
    };
    vi.mocked(engine.homeDollhouseRooms).mockImplementationOnce(() => ({ ...ctx, rooms: ctx.rooms.map((r) => (r === room ? { ...r, shared: { intervals: [{ wallIndex: first.wallIndex, u0: first.u0, u1: first.u1, y0: 0, y1: room.height, bodyId: 'B1', openings: [] }], inferred: [] } } : r)), sharedWalls: { bodies: [body], notes: [], byRoom: new Map(), inferred: [] } }) as never);
    await render(h, upperLevel(h));
    const bodyGroup = element.querySelector('group[name="shared-wall-B1"]');
    expect(bodyGroup).not.toBeNull();
    const visual = vi.mocked(cutWalls.buildBodies).mock.results.at(-1)!.value.get('B1');
    expect(visual.mat.clippingPlanes ?? null).toBeNull();
    expect(element.querySelector('mesh[name="shared-cap-B1"]')).toBeNull();
  });
});

describe('P3-6p: the selected room opens (classic 3B)', () => {
  // Two rooms 0.2 m apart: s-a x 0..4, s-b x 4.2..8.2, one shared body between them (as in the E31 fixture).
  const two = () => home([space('s-a', 'l1'), space('s-b', 'l1', { x: 4.2 })]);
  const mount = async (h: HomeDetail, levelId: string, selected: string | null, extra: Partial<HomeDollhouseProps> = {}) => {
    element = document.createElement('div');
    document.body.appendChild(element);
    root = createRoot(element);
    await act(async () => { root!.render(<HomeDollhouse home={h} levelId={levelId} selectedSpaceId={selected} onSelect={vi.fn()} openSelected {...extra} />); });
  };
  const select = async (h: HomeDetail, levelId: string, selected: string | null, extra: Partial<HomeDollhouseProps> = {}) => {
    await act(async () => { root!.render(<HomeDollhouse home={h} levelId={levelId} selectedSpaceId={selected} onSelect={vi.fn()} openSelected {...extra} />); });
  };
  const clips = (m: Element) => (m.querySelector('meshStandardMaterial')!.getAttribute('clippingplanes') ?? '').split('[object Object]').length - 1;
  const wallMeshes = (id: string) => [...element.querySelectorAll(`group[name^="wall-${id}-"] mesh`)];
  const bodyGroups = () => [...element.querySelectorAll('group[name^="shared-wall-"]')].map((g) => g.getAttribute('name')!.replace('shared-wall-', ''));

  // UNVERIFIED POINT 1 of the spec: three re-links a program when a material's number of clip planes changes, with no needsUpdate.
  it('P3-6p unverified 1: a room whose clip plane drops (it opens) and returns (it closes) is re-linked by three itself (numClippingPlanes check), and its materials follow the selection', async () => {
    const src = readFileSync(createRequire(import.meta.url).resolve('three').replace(/build[\\/][^\\/]*$/, 'src/renderers/WebGLRenderer.js'), 'utf8');
    // setProgram compares the stored plane count with the current one and then asks for a program change.
    expect(src).toMatch(/materialProperties\.numClippingPlanes !== clipping\.numPlanes[\s\S]{0,120}needsProgramChange = true/);
    const h = two();
    await mount(h, 'l1', null);
    expect(wallMeshes('s-a').every((m) => clips(m) === 1)).toBe(true);
    await select(h, 'l1', 's-a');
    expect(wallMeshes('s-a').length).toBeGreaterThan(0);
    expect(wallMeshes('s-a').every((m) => clips(m) === 0)).toBe(true);
    await select(h, 'l1', null);
    expect(wallMeshes('s-a').every((m) => clips(m) === 1)).toBe(true);
  });

  it('selecting s-a: its walls have no clip plane and no cap, s-b keeps both; the body is a band (clip y <= cut, with the cap) plus an upper part (clip y >= cut); deselect restores', async () => {
    const h = two();
    await mount(h, 'l1', null);
    expect(element.querySelector('mesh[name="wall-cap-s-a"]')).not.toBeNull();
    expect(bodyGroups()).toHaveLength(1);
    const id = bodyGroups()[0]!;
    expect(element.querySelector(`group[name="shared-lift-${id}"]`)).toBeNull();
    await select(h, 'l1', 's-a');
    expect(wallMeshes('s-a').every((m) => clips(m) === 0)).toBe(true);
    expect(element.querySelector('mesh[name="wall-cap-s-a"]')).toBeNull();
    expect(wallMeshes('s-b').every((m) => clips(m) === 1)).toBe(true);
    expect(element.querySelector('mesh[name="wall-cap-s-b"]')).not.toBeNull();
    // The band and the upper part take their materials from the body-band visual (a prop, not visible in the DOM): the planes keep y <= cut and y >= cut.
    const v = vi.mocked(cutWalls.buildBodyBand).mock.results.at(-1)!.value as cutWalls.BodyBandVisual;
    const cutY = vi.mocked(cutWalls.buildBodyBand).mock.calls.at(-1)![1];
    const keeps = (m: { clippingPlanes: { distanceToPoint: (p: Vector3) => number }[] | null }, y: number) => m.clippingPlanes!.every((pl) => pl.distanceToPoint(new Vector3(0, y, 0)) >= 0);
    expect(keeps(v.band as never, cutY - 0.1)).toBe(true);
    expect(keeps(v.band as never, cutY + 0.1)).toBe(false);
    expect(keeps(v.upper as never, cutY + 0.1)).toBe(true);
    expect(keeps(v.upper as never, cutY - 0.1)).toBe(false);
    expect(element.querySelectorAll(`group[name="shared-wall-${id}"] > mesh`)).toHaveLength(2); // band + cap
    expect(element.querySelectorAll(`group[name="shared-lift-${id}"] > mesh`)).toHaveLength(1);
    expect(element.querySelectorAll('mesh[name^="shared-cap-"]')).toHaveLength(1); // one cap, at the neighbour's cut
    expect(element.querySelector(`group[name="shared-wall-${id}"] mesh[name^="shared-cap-"]`)).not.toBeNull();
    await select(h, 'l1', null);
    expect(element.querySelector(`group[name="shared-lift-${id}"]`)).toBeNull();
    expect(wallMeshes('s-a').every((m) => clips(m) === 1)).toBe(true);
    expect(element.querySelector('mesh[name="wall-cap-s-a"]')).not.toBeNull();
    expect(element.querySelectorAll('mesh[name^="shared-cap-"]')).toHaveLength(1);
  });

  it('the cap of the band is built for the real cut of the neighbour and lies at it; the band and the upper part share the body\'s geometry', async () => {
    const h = two();
    await mount(h, 'l1', 's-a');
    const [body, cutY] = vi.mocked(cutWalls.buildBodyBand).mock.calls.at(-1)!;
    const v = vi.mocked(cutWalls.buildBodyBand).mock.results.at(-1)!.value as cutWalls.BodyBandVisual;
    expect(cutY).toBeGreaterThan(body.yMin);
    expect(cutY).toBeLessThan(body.yMax);
    expect(v.cap).not.toBeNull();
    const id = bodyGroups()[0]!;
    const cap = element.querySelector(`group[name="shared-wall-${id}"] mesh[name^="shared-cap-"]`)!;
    expect(Number(cap.getAttribute('position')!.split(',')[1])).toBeCloseTo(cutY, 6);
    const geoOf = (e: Element) => e.getAttribute('geometry');
    const meshes = element.querySelectorAll(`group[name="shared-wall-${id}"] > mesh:not([name]), group[name="shared-lift-${id}"] > mesh`);
    expect(meshes).toHaveLength(2);
    expect(geoOf(meshes[0]!)).toBe(geoOf(meshes[1]!));
  });

  it('selecting s-b swaps which side is open; a room that is not shown (another level) or no openSelected changes nothing', async () => {
    const h = home([space('s-a', 'l1'), space('s-b', 'l1', { x: 4.2 }), space('s-c', 'l2')]);
    await mount(h, 'l1', 's-b');
    expect(wallMeshes('s-b').every((m) => clips(m) === 0)).toBe(true);
    expect(wallMeshes('s-a').every((m) => clips(m) === 1)).toBe(true);
    const aSide = vi.mocked(engine.wallsFacingOut).mock.calls.at(-1)![1].filter((w) => w.id.startsWith('body:') && w.nx !== undefined);
    expect(aSide).toHaveLength(1);
    await select(h, 'l1', 's-a');
    const bSide = vi.mocked(engine.wallsFacingOut).mock.calls.at(-1)![1].filter((w) => w.id.startsWith('body:') && w.nx !== undefined);
    expect(bSide).toHaveLength(1);
    expect(Math.sign(bSide[0]!.nx!)).toBe(-Math.sign(aSide[0]!.nx!)); // the open face flips with the selection
    await select(h, 'l1', 's-c'); // another level: nothing opens
    expect(wallMeshes('s-a').every((m) => clips(m) === 1)).toBe(true);
    expect(wallMeshes('s-b').every((m) => clips(m) === 1)).toBe(true);
    expect(element.querySelector('group[name^="shared-lift-"]')).toBeNull();
    act(() => root!.unmount());
    element.remove();
    await mount(h, 'l1', 's-a', { openSelected: false });
    expect(wallMeshes('s-a').every((m) => clips(m) === 1)).toBe(true);
  });

  it('a selection change rebuilds no cap and no body geometry (only the opened bodies\' extras)', async () => {
    const h = two();
    await mount(h, 'l1', null);
    const caps = vi.mocked(cutWalls.buildWallCaps).mock.calls.length, bodies = vi.mocked(cutWalls.buildBodies).mock.calls.length;
    await select(h, 'l1', 's-a');
    await select(h, 'l1', 's-b');
    await select(h, 'l1', null);
    expect(vi.mocked(cutWalls.buildWallCaps).mock.calls.length).toBe(caps);
    expect(vi.mocked(cutWalls.buildBodies).mock.calls.length).toBe(bodies);
  });

  it('Evim: next to the stair room the body is band + upper part with no selection (and without openSelected), with the normal on the stair room\'s face only', async () => {
    const h = evimFixture as unknown as HomeDetail;
    const upperId = h.levels.reduce((a, l) => (l.sortOrder > a.sortOrder ? l : a)).id;
    await mount(h, upperId, null, { openSelected: false });
    const c = evimFixture.connections[0]!;
    const lifts = [...element.querySelectorAll('group[name^="shared-lift-"]')].map((g) => g.getAttribute('name')!.replace('shared-lift-', ''));
    expect(lifts.length).toBeGreaterThan(0);
    const rects = vi.mocked(engine.wallsFacingOut).mock.calls.at(-1)![1];
    const bodies = vi.mocked(engine.homeDollhouseRooms).mock.results.at(-1)!.value.sharedWalls.bodies as engine.SharedWallBody[];
    for (const id of lifts) {
      const own = rects.filter((r) => r.id === `body:${id}:lift`);
      expect(own).toHaveLength(2);
      expect(own.filter((r) => r.nx !== undefined)).toHaveLength(1);
      expect(element.querySelector(`group[name="shared-wall-${id}"] mesh[name^="shared-cap-"]`)).not.toBeNull();
      // Exactly one of its rooms is a stair room.
      const b = bodies.find((x) => x.id === id)!;
      expect([b.a.spaceId, b.b.spaceId].filter((sp) => sp === c.spaceAId || sp === c.spaceBId)).toHaveLength(1);
    }
    // A body between two cut rooms (Other / WC) is cut as before: no upper part.
    expect(bodies.some((b) => !lifts.includes(b.id) && b.levelId === upperId)).toBe(true);
  });

  it('a body that stands whole because its neighbour has no cut is not clipped by the open room\'s cut (clipping follows the stance), and is clipped again when it is `low`', async () => {
    const h = two();
    await mount(h, 'l1', null);
    const ctx = vi.mocked(engine.homeDollhouseRooms).mock.results.at(-1)!.value;
    const b0 = ctx.sharedWalls.bodies[0] as engine.SharedWallBody;
    act(() => root!.unmount());
    element.remove();
    vi.mocked(engine.homeDollhouseRooms).mockImplementationOnce(() => ({ ...ctx, sharedWalls: { ...ctx.sharedWalls, bodies: [{ ...b0, b: { ...b0.b, spaceId: 'gone' } }] } }) as never);
    {
      await mount(h, 'l1', null);
      const mat = () => vi.mocked(cutWalls.buildBodies).mock.results.at(-1)!.value.values().next().value.mat as { clippingPlanes: unknown[] | null };
      expect(mat().clippingPlanes).toHaveLength(1);
      await select(h, 'l1', 's-a'); // the open room is tall, the neighbour has no cut: whole
      expect(mat().clippingPlanes ?? null).toBeNull();
      await select(h, 'l1', null);
      expect(mat().clippingPlanes).toHaveLength(1);
    }
  });
  it('both sides tall (a stair-room neighbour of the open room): the body stays whole, one piece, normal on the open room\'s face', async () => {
    const h = two();
    await mount(h, 'l1', 's-a', { highlightSpaceIds: { lower: 's-b' } });
    const id = bodyGroups()[0]!;
    expect(element.querySelector(`group[name="shared-lift-${id}"]`)).toBeNull();
    expect(element.querySelector('mesh[name^="shared-cap-"]')).toBeNull();
    const body = vi.mocked(engine.wallsFacingOut).mock.calls.at(-1)![1].filter((w) => w.id === `body:${id}`);
    expect(body).toHaveLength(2);
    expect(body.filter((w) => w.nx !== undefined)).toHaveLength(1);
    // Two stair rooms and no selection: no normal at all (segment rules only).
    await select(h, 'l1', null, { highlightSpaceIds: { lower: 's-a', upper: 's-b' } });
    const none = vi.mocked(engine.wallsFacingOut).mock.calls.at(-1)![1].filter((w) => w.id === `body:${id}`);
    expect(none).toHaveLength(2);
    expect(none.every((w) => w.nx === undefined)).toBe(true);
  });

  it('nested pair, the open room the LARGER one: its wall in the plane of the smaller room\'s wall keeps the low cut; the others stand tall', async () => {
    const small = space('s-n', 'l1', { room: { ...space('x', 'l1').room, id: 'room-s-n', floorPolygon: [[0, 0], [2, 0], [2, 1.5], [0, 1.5]] } });
    const h = home([space('s-a', 'l1'), small]);
    await mount(h, 'l1', 's-a');
    const clipOf = (i: number) => wallMeshes('s-a').filter((m) => m.parentElement?.getAttribute('name') === `wall-s-a-${i}`).map(clips);
    expect(clipOf(0).every((c) => c === 1)).toBe(true);
    expect(clipOf(3).every((c) => c === 1)).toBe(true);
    expect(clipOf(1).every((c) => c === 0) && clipOf(1).length > 0).toBe(true);
    expect(clipOf(2).every((c) => c === 0) && clipOf(2).length > 0).toBe(true);
    // The kept-low walls are no fade candidates of the open room.
    const ids = vi.mocked(engine.wallsFacingOut).mock.calls.at(-1)![1].map((w) => w.id);
    expect(ids).not.toContain('s-a:0');
    expect(ids).toContain('s-a:1');
  });

  it('a body lifted behind a wall handrail stays whole and uncut; the open room still gives it its normal; a rail on a split body joins the upper part\'s id', async () => {
    const h = evimFixture as unknown as HomeDetail;
    const conn = evimFixture.connections[0]!;
    const railed = { ...evimFixture, connections: [{ ...conn, params: { ...conn.params, railings: {
      inner: { kind: 'NONE', height: 1.1, spacing: 0.15, style: 'SQUARE' }, outer: { kind: 'BALUSTER', height: 1.1, spacing: 0.15, style: 'SQUARE' },
      edgeHeight: 1.1, newel: { at: 'START', finial: 'BALL' }, stairwellGuard: true, guard: { style: 'SQUARE' }, wallHandrail: 'RIGHT',
    } } }] } as unknown as HomeDetail;
    const ctx = engine.homeDollhouseRooms(railed);
    const real = engine.homeDollhouseStairs(railed, ctx, { separateWallHandrails: true });
    const first = real.wallLifts![0]!;
    const room = ctx.rooms.find((r) => r.spaceId === first.spaceId)!;
    const body = {
      id: 'B1', levelId: room.levelId, a: { spaceId: first.spaceId, wallIndex: first.wallIndex }, b: { spaceId: 'other', wallIndex: 0 },
      polygon: [[0, 0], [1, 0], [1, 0.2], [0, 0.2]], yMin: room.transform.y, yMax: room.transform.y + room.height, thickness: 0.2, u0: first.u0, u1: first.u1, bInterval: [0, 1],
      openings: [], confidence: 'normal', placementFlag: false, loadBearingNote: false, thickHint: false,
    };
    vi.mocked(engine.homeDollhouseRooms).mockImplementationOnce(() => ({ ...ctx, rooms: ctx.rooms.map((r) => (r === room ? { ...r, shared: { intervals: [{ wallIndex: first.wallIndex, u0: first.u0, u1: first.u1, y0: 0, y1: room.height, bodyId: 'B1', openings: [] }], inferred: [] } } : r)), sharedWalls: { bodies: [body], notes: [], byRoom: new Map(), inferred: [] } }) as never);
    const upperId = h.levels.reduce((a, l) => (l.sortOrder > a.sortOrder ? l : a)).id;
    await mount(railed, upperId, first.spaceId);
    expect(element.querySelector('group[name="shared-lift-B1"]')).toBeNull(); // whole: no band, no split
    expect(element.querySelector('mesh[name="shared-cap-B1"]')).toBeNull();
    const rects = vi.mocked(engine.wallsFacingOut).mock.calls.at(-1)![1].filter((w) => w.id === 'body:B1');
    expect(rects).toHaveLength(2);
    expect(rects.filter((w) => w.nx !== undefined)).toHaveLength(1);
    // The rail host id: the body itself, or the upper part for a split body.
    expect(railFadeId({ bodyId: 'B1' }, new Set(), new Map())).toBe('body:B1');
    expect(railFadeId({ bodyId: 'B1' }, new Set(), new Map(), new Set(['B1']))).toBe('body:B1:lift');
    // E31 retest: a rail on a wall kept low as the duplicate of another room's wall joins the wall that stands there (a body is not a room wall).
    const twins = new Map([['A:2', 'B:4']]);
    expect(railFadeId({ spaceId: 'A', wallIndex: 2 }, new Set(['A', 'B']), new Map(), new Set(), twins)).toBe('B:4');
    expect(railFadeId({ spaceId: 'A', wallIndex: 2 }, new Set(['A']), new Map(), new Set(), twins)).toBe('B:4:lift'); // the twin's room is cut: its lifted stretch
    expect(railFadeId({ spaceId: 'A', wallIndex: 2 }, new Set(['A']), new Map([['B', new Set([4])]]), new Set(), twins)).toBe('B:4'); // lifted over its whole length
    expect(railFadeId({ spaceId: 'A', wallIndex: 1 }, new Set(['A', 'B']), new Map(), new Set(), twins)).toBe('A:1');
    expect(railFadeId({ spaceId: 'A', wallIndex: 2 }, new Set(['A', 'B']), new Map())).toBe('A:2');
  });
});

describe('P3-6o: walls between the camera and the focus fade (classic 3B)', () => {
  const conn = evimFixture.connections[0]!;
  const h = evimFixture as unknown as HomeDetail;
  const upper = h.levels.reduce((a, l) => (l.sortOrder > a.sortOrder ? l : a)).id;
  type FakeMat = { opacity: number; transparent: boolean; depthWrite: boolean; userData: Record<string, unknown>; needsUpdate?: boolean };
  let frames: ((t: number) => void)[] = [];
  let fakes: Map<string, FakeMat>;
  const flush = (max = 60) => {
    let t = 1000, n = 0;
    while (frames.length > 0 && n++ < max) { const batch = frames; frames = []; t += 16; for (const f of batch) f(t); }
    return n;
  };
  const idOf = (g: Element) => { const m = /^(?:wall-(.+)-(\d+)|shared-wall-(.+)|shared-lift-(.+))$/.exec(g.getAttribute('name')!)!; return m[4] ? `body:${m[4]}:lift` : m[3] ? `body:${m[3]}` : `${m[1]}:${m[2]}`; };
  // Every DOM "group" has a `traverse` that yields one material of its own, from the first frame on (the walls take their state at
  // once on mount); `attachFakes` collects the wall and body groups' materials by id.
  const mats = new WeakMap<Element, FakeMat>();
  const matOf = (g: Element): FakeMat => {
    let m = mats.get(g);
    if (!m) mats.set(g, (m = { opacity: 1, transparent: false, depthWrite: true, userData: {} }));
    return m;
  };
  const proto = Element.prototype as unknown as { traverse?: (fn: (o: unknown) => void) => void };
  const attachFakes = () => {
    fakes = new Map();
    for (const g of element.querySelectorAll('group[name^="wall-"], group[name^="shared-wall-"], group[name^="shared-lift-"]')) fakes.set(idOf(g), matOf(g));
  };
  const move = async (camera: [number, number, number], target: [number, number, number]) => {
    gl.camera.position.set(...camera);
    ctl.api!.target.set(...target);
    await act(async () => { (ctl.props.onChange as () => void)(); });
    flush();
  };
  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
    gl.invalidate.mockClear();
    proto.traverse = function (this: Element, fn: (o: unknown) => void) { fn({ material: matOf(this) }); };
  });
  afterEach(() => { delete proto.traverse; });
  /** Camera outside the longest wall of the stair's lower room, looking at the room's centre. */
  const behindPose = () => {
    const room = vi.mocked(engine.homeDollhouseStairs).mock.results.at(-1)!.value.rooms.find((r: engine.DollhouseRoomGeometry) => r.spaceId === conn.spaceAId) as engine.DollhouseRoomGeometry;
    const rects = engine.roomWallRects([room]);
    const w = rects.reduce((a, r) => (Math.hypot(r.bx - r.ax, r.bz - r.az) > Math.hypot(a.bx - a.ax, a.bz - a.az) ? r : a));
    const cx = rects.reduce((s, r) => s + r.ax, 0) / rects.length, cz = rects.reduce((s, r) => s + r.az, 0) / rects.length;
    const mx = (w.ax + w.bx) / 2, mz = (w.az + w.bz) / 2;
    const d = Math.hypot(mx - cx, mz - cz);
    const y = room.transform.y + 1.4;
    return { wall: w.id, camera: [mx + ((mx - cx) / d) * 6, y, mz + ((mz - cz) / d) * 6] as [number, number, number], target: [cx, y, cz] as [number, number, number], above: [cx, 60, cz] as [number, number, number] };
  };

  it('camera behind a tall wall: its group goes to WALL_GHOST_ALPHA by a ramp that keeps invalidating, the other groups stay 1, nothing changes while the camera rests', async () => {
    await render(h, upper);
    attachFakes();
    const pose = behindPose();
    await move(pose.above, pose.target);
    // Straight above the stair's lower room: its long wall neither shows its outer side nor stands in the way.
    expect(fakes.get(pose.wall)!.opacity).toBe(1);
    expect(fakes.get(pose.wall)!.transparent).toBe(false);
    const occluders = vi.mocked(engine.wallOccluders);
    // Behind the wall: the ramp.
    gl.camera.position.set(...pose.camera);
    ctl.api!.target.set(...pose.target);
    gl.invalidate.mockClear();
    await act(async () => { (ctl.props.onChange as () => void)(); });
    const afterChange = gl.invalidate.mock.calls.length;
    // One evaluation: every candidate against the orbit target, then the shared bodies against the shown stair's box.
    expect(occluders.mock.calls.at(-1)![0].walls.every((w) => w.id.startsWith('body:'))).toBe(true);
    const call = occluders.mock.calls.at(-2)![0];
    // What fades: the walls between the camera and the focus, and (E31) the room walls whose outer side the camera sees.
    const hit = new Set([...(occluders.mock.results.at(-1)!.value as Set<string>), ...(occluders.mock.results.at(-2)!.value as Set<string>), ...(vi.mocked(engine.wallsFacingOut).mock.results.at(-1)!.value as Set<string>)]);
    expect(hit.has(pose.wall)).toBe(true);
    expect(frames.length).toBe(1); // the ramp is on its way: one frame requested
    const frameCount = flush();
    expect(frameCount).toBeGreaterThan(3); // 120 ms at 16 ms frames
    expect(gl.invalidate.mock.calls.length - afterChange).toBe(frameCount); // every ramp frame invalidates the demand loop
    expect(frames).toHaveLength(0);
    for (const r of call.walls) {
      const m = fakes.get(r.id);
      if (m) expect(m.opacity).toBeCloseTo(hit.has(r.id) ? engine.WALL_GHOST_ALPHA : 1, 9);
    }
    expect(fakes.get(pose.wall)!.opacity).toBeCloseTo(engine.WALL_GHOST_ALPHA, 9);
    expect(fakes.get(pose.wall)!.transparent).toBe(true);
    expect(fakes.get(pose.wall)!.depthWrite).toBe(false);
    // Walls of the cut rooms with no lifted stretch are never candidates: they stay 1.
    const candidates = new Set(call.walls.map((w) => w.id));
    const cutIds = [...fakes].filter(([id]) => !id.startsWith('body:') && !candidates.has(id) && ![conn.spaceAId, conn.spaceBId].includes(id.slice(0, id.lastIndexOf(':'))));
    expect(cutIds.length).toBeGreaterThan(0);
    for (const [, m] of cutIds) expect(m.opacity).toBe(1);
    // No movement: no new occluder evaluation (the demand frame is still requested).
    occluders.mockClear();
    gl.invalidate.mockClear();
    await act(async () => { (ctl.props.onChange as () => void)(); });
    expect(occluders).not.toHaveBeenCalled();
    expect(gl.invalidate).toHaveBeenCalled();
    expect(frames).toHaveLength(0);
    // Back above: opaque again.
    await move(pose.above, pose.target);
    expect(occluders).toHaveBeenCalledTimes(2); // one evaluation (target, then the stair's box)
    expect(fakes.get(pose.wall)!.opacity).toBe(1);
    expect(fakes.get(pose.wall)!.transparent).toBe(false);
    expect(fakes.get(pose.wall)!.depthWrite).toBe(true);
  });

  it('a wall handrail (rail and brackets) takes the opacity of the wall it is mounted on; a rail whose wall does not fade stays opaque', async () => {
    const railings = {
      inner: { kind: 'NONE', height: 1.1, spacing: 0.15, style: 'SQUARE' }, outer: { kind: 'BALUSTER', height: 1.1, spacing: 0.15, style: 'SQUARE' },
      edgeHeight: 1.1, newel: { at: 'START', finial: 'BALL' }, stairwellGuard: true, guard: { style: 'SQUARE' }, wallHandrail: 'RIGHT',
    };
    const hr = { ...evimFixture, connections: [{ ...conn, params: { ...conn.params, railings } }] } as unknown as HomeDetail;
    await render(hr, upper);
    attachFakes();
    const stair = vi.mocked(engine.homeDollhouseStairs).mock.results.at(-1)!.value.stairs[0] as engine.DollhouseStair;
    const parts = stair.wallHandrailParts ?? [];
    expect(parts.length).toBeGreaterThan(0);
    const railGroups = [...element.querySelectorAll('group[name^="rail-host-"]')];
    expect(railGroups).toHaveLength(parts.filter((p) => p.spaceId !== undefined).length);
    const hostOf = (g: Element) => {
      const i = Number(/-(\d+)$/.exec(g.getAttribute('name')!)![1]);
      const p = parts[i]!;
      return p.bodyId !== undefined ? `body:${p.bodyId}` : `${p.spaceId}:${p.wallIndex}`;
    };
    const wallFor = (g: Element) => { const id = hostOf(g); return fakes.get(id) ?? fakes.get(id.replace(/:lift$/, '')); };
    const pose = behindPose();
    await move(pose.above, pose.target);
    await move(pose.camera, pose.target);
    // Whatever faded: the rail of a faded wall is exactly as faded; the rail of a wall that did not fade stays opaque.
    let faded = 0, kept = 0;
    for (const g of railGroups) {
      const wall = wallFor(g);
      const rail = matOf(g);
      if (!wall) { expect(rail.opacity).toBe(1); continue; }
      expect(rail.opacity).toBeCloseTo(wall.opacity, 9);
      expect(rail.transparent).toBe(wall.transparent);
      expect(rail.depthWrite).toBe(wall.depthWrite);
      if (wall.opacity < 1) faded++; else kept++;
    }
    expect(faded + kept).toBeGreaterThan(0);
    expect(faded).toBeGreaterThan(0);
    // Back above: all opaque again.
    await move(pose.above, pose.target);
    for (const g of railGroups) expect(matOf(g).opacity).toBe(1);
  });

  it('the occluder test keeps a hidden wall hidden through the hold margin (hysteresis): the previous result is passed on', async () => {
    await render(h, upper);
    attachFakes();
    const pose = behindPose();
    await move(pose.camera, pose.target);
    const occluders = vi.mocked(engine.wallOccluders);
    occluders.mockClear();
    await move([pose.camera[0] + 0.5, pose.camera[1], pose.camera[2]], pose.target);
    const first = occluders.mock.calls[0]![0];
    expect(first.previous).toBeInstanceOf(Set);
  });

  it('the tall walls and the lifted stretches of cut rooms are the candidates; the optional fadeFocus box adds its 4 corners at mid height; a new tall set is evaluated afresh at once', async () => {
    element = document.createElement('div');
    document.body.appendChild(element);
    root = createRoot(element);
    const props = { home: h, levelId: upper, selectedSpaceId: null, onSelect: vi.fn() };
    await act(async () => { root!.render(<HomeDollhouse {...props} fadeFocus={{ min: [0, 1, 0], max: [2, 3, 1] }} />); });
    attachFakes();
    // Two evaluations per camera pose: every candidate against the orbit target, then the shared bodies against the box (4 samples
    // at mid height, half way from its centre to its corners).
    const boxCall = vi.mocked(engine.wallOccluders).mock.calls.at(-1)![0];
    expect(boxCall.focusPoints).toEqual([[0.5, 2, 0.25], [1.5, 2, 0.25], [1.5, 2, 0.75], [0.5, 2, 0.75]]);
    expect(boxCall.walls.length).toBeGreaterThan(0);
    expect(boxCall.walls.every((w) => w.id.startsWith('body:'))).toBe(true);
    const call = vi.mocked(engine.wallOccluders).mock.calls.at(-2)![0];
    expect(call.focusPoints).toHaveLength(1);
    const spaces = new Set(call.walls.filter((w) => !w.id.startsWith('body:')).map((w) => w.id.replace(/:lift$/, '')).map((id) => id.slice(0, id.lastIndexOf(':'))));
    // The stair's two rooms (tall) and the cut rooms with a wall lifted behind the wall handrail (P3-6m).
    const lifted = (vi.mocked(engine.homeDollhouseStairs).mock.results.at(-1)!.value.wallLifts as engine.DollhouseWallLift[]).filter((l) => l.bodyId === undefined).map((l) => l.spaceId);
    expect([...spaces].sort()).toEqual([...new Set([conn.spaceAId, conn.spaceBId, ...lifted])].sort());
    // A lifted wall of a cut room is a candidate over its stretch only. E31: overlapping lifts of one wall are merged (mergeWallLifts)
    // before the rectangles are built, so the candidate covers the merged stretch, not the first raw lift.
    const cutLift = mergeWallLifts(vi.mocked(engine.homeDollhouseStairs).mock.results.at(-1)!.value.wallLifts as engine.DollhouseWallLift[]).find((l) => l.bodyId === undefined && ![conn.spaceAId, conn.spaceBId].includes(l.spaceId))!;
    // ... under the lifted part's own id: the low band of that wall (with the cap on it) is no candidate.
    const cutRect = call.walls.find((w) => w.id === `${cutLift.spaceId}:${cutLift.wallIndex}:lift`)!;
    expect(Math.hypot(cutRect.bx - cutRect.ax, cutRect.bz - cutRect.az)).toBeCloseTo(cutLift.u1 - cutLift.u0, 6);
    expect(call.walls.some((w) => w.id === `${cutLift.spaceId}:${cutLift.wallIndex}`)).toBe(false);
    expect(element.querySelector(`group[name="lift-${cutLift.spaceId}-${cutLift.wallIndex}"]`)).not.toBeNull();
    const pose = behindPose();
    await move(pose.camera, pose.target);
    expect(fakes.get(pose.wall)!.opacity).toBeCloseTo(engine.WALL_GHOST_ALPHA, 9);
    const upperFaded = [...fakes].filter(([id, m]) => id.startsWith(`${conn.spaceBId}:`) && m.opacity < 1).map(([id]) => id);
    expect(upperFaded.length).toBeGreaterThan(0);
    // Another tall set (only the lower room of the stair): the walls that are no longer candidates are opaque again at once, and the
    // wall that is still in front keeps its ghost without a ramp from opaque (no frame is pending).
    frames = [];
    await act(async () => { root!.render(<HomeDollhouse {...props} highlightSpaceIds={{ lower: conn.spaceAId }} />); });
    for (const id of upperFaded) {
      expect(fakes.get(id)!.opacity).toBe(1);
      expect(fakes.get(id)!.transparent).toBe(false);
    }
    expect(fakes.get(pose.wall)!.opacity).toBeCloseTo(engine.WALL_GHOST_ALPHA, 9);
    expect(frames).toHaveLength(0);
  });

  it('E31: from every side of the closed Stairs box the walls in front open and the ones behind stay, whatever the orbit target is', async () => {
    await render(h, h.levels.reduce((a, l) => (l.sortOrder < a.sortOrder ? l : a)).id);
    attachFakes();
    const room = vi.mocked(engine.homeDollhouseStairs).mock.results.at(-1)!.value.rooms.find((r: engine.DollhouseRoomGeometry) => r.spaceId === conn.spaceAId) as engine.DollhouseRoomGeometry;
    const rects = engine.roomWallRects([room]);
    const cx = rects.reduce((s, r) => s + r.ax, 0) / rects.length, cz = rects.reduce((s, r) => s + r.az, 0) / rects.length;
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      const eye: [number, number, number] = [cx + 11 * Math.cos(a), 4, cz + 11 * Math.sin(a)];
      // The orbit target is at the camera's own side of the stair (inside the home's box): the segment rule alone opens nothing here.
      await move(eye, [cx + 2.5 * Math.cos(a), 1, cz + 2.5 * Math.sin(a)]);
      const open = rects.filter((r) => fakes.get(r.id)!.opacity < 1).map((r) => r.id);
      const expected = new Set(engine.wallsFacingOut(eye, rects));
      expect(expected.size).toBeGreaterThan(0);
      // Exactly the walls whose outer side the camera sees are open (the orbit target is inside the box: no wall stands before it
      // that is not also seen from outside); every other wall of the box, with the handrails on it, stays opaque.
      for (const r of rects) expect(fakes.get(r.id)!.opacity, `${k}:${r.id}`).toBeCloseTo(expected.has(r.id) ? engine.WALL_GHOST_ALPHA : 1, 9);
      expect(open.length).toBeLessThan(rects.length);
    }
  });

  describe('E31 retest: a wall handrail follows the wall that is actually drawn at its place', () => {
    // Evim: a rail is mounted on wall 2 of "Corridor / Hall" (not a stair room). The Corridor and the Stairs room were scanned overlapping by
    // 96 %, so once the Corridor opens (a tall room) its wall 2 keeps the LOW cut (the nested duplicate) and the Stairs room's wall 4 stands
    // there instead; without a selection the Corridor is a cut room and the lifted stretch of its wall 2 stands behind the rail.
    const railings = {
      inner: { kind: 'NONE', height: 1.1, spacing: 0.15, style: 'SQUARE' }, outer: { kind: 'BALUSTER', height: 1.1, spacing: 0.15, style: 'SQUARE' },
      edgeHeight: 1.1, newel: { at: 'START', finial: 'BALL' }, stairwellGuard: true, guard: { style: 'SQUARE' }, wallHandrail: 'RIGHT',
    };
    const hr = { ...evimFixture, connections: [{ ...conn, params: { ...conn.params, railings } }] } as unknown as HomeDetail;
    const corridor = hr.spaces.find((s) => s.room.name === 'Corridor / Hall')!;
    const stairsRoom = hr.spaces.find((s) => s.id === conn.spaceAId)!;
    const other = hr.spaces.find((s) => s.levelId === stairsRoom.levelId && s.id !== corridor.id && s.id !== stairsRoom.id)!;
    const otherLevel = hr.levels.find((l) => l.id !== stairsRoom.levelId)!.id;
    const mount = async () => {
      element = document.createElement('div');
      document.body.appendChild(element);
      root = createRoot(element);
      await show(null);
      const ctx = engine.homeDollhouseRooms(hr, {});
      const d = engine.homeDollhouseStairs(hr, ctx, { separateWallHandrails: true, supportedWallHandrailsOnly: true });
      const i = d.stairs[0]!.wallHandrailParts!.findIndex((p) => p.spaceId === corridor.id && p.wallIndex === 2 && p.bodyId === undefined);
      expect(i).toBeGreaterThanOrEqual(0);
      const room = d.rooms.find((r) => r.spaceId === corridor.id)!;
      const rects = engine.roomWallRects([room]);
      const w = rects.find((r) => r.id === `${corridor.id}:2`)!;
      const cx = rects.reduce((s, r) => s + r.ax, 0) / rects.length, cz = rects.reduce((s, r) => s + r.az, 0) / rects.length;
      const mx = (w.ax + w.bx) / 2, mz = (w.az + w.bz) / 2, y = room.transform.y + 1.4;
      // The twin: the Stairs room's wall in the plane of the Corridor's wall 2.
      const twin = engine.roomWallRects([d.rooms.find((r) => r.spaceId === stairsRoom.id)!]).filter((r) => wallsCoplanar(w, r));
      expect(twin).toHaveLength(1);
      return {
        rail: `group[name="rail-host-${conn.id}-${i}"]`, lift: `group[name="lift-${corridor.id}-2"]`, twin: `group[name="wall-${twin[0]!.id.replace(/:(\d+)$/, '-$1')}"]`,
        outside: [mx + w.nx! * 6, y, mz + w.nz! * 6] as [number, number, number], inside: [mx - w.nx! * 0.6, y, mz - w.nz! * 0.6] as [number, number, number],
        target: [cx, y, cz] as [number, number, number], above: [cx, 60, cz] as [number, number, number],
      };
    };
    // Another level re-frames the camera by a fly-to tween: it runs out before the test moves the camera itself.
    const show = async (selected: string | null, level = stairsRoom.levelId) => { await act(async () => { root!.render(<HomeDollhouse home={hr} levelId={level} levelMode="only" outerWalls="tall" openSelected selectedSpaceId={selected} onSelect={vi.fn()} />); }); flush(); };
    const op = (sel: string) => matOf(element.querySelector(sel)!).opacity;
    const groups = () => [...element.querySelectorAll('group[name^="wall-"], group[name^="lift-"], group[name^="shared-"], group[name^="rail-host-"]')];

    it('A: the rail was hidden from outside, its room opens, the camera goes inside: the rail is visible, and stays so after deselecting', async () => {
      const s = await mount();
      await move(s.outside, s.target);
      expect(op(s.rail)).toBe(0);
      await show(corridor.id);
      await move(s.inside, s.target);
      expect(op(s.twin)).toBe(1);
      expect(op(s.rail)).toBe(1);
      expect(matOf(element.querySelector(s.rail)!).transparent).toBe(false);
      await show(null);
      expect(op(s.lift)).toBe(1);
      expect(op(s.rail)).toBe(1);
    });

    it('B: the room opens with the camera inside, the camera goes outside its wall 2: the rail fades with the wall that stands there (the Stairs room\'s)', async () => {
      const s = await mount();
      await move(s.inside, s.target);
      await show(corridor.id);
      expect(op(s.rail)).toBe(1);
      await move(s.outside, s.target);
      expect(op(s.twin)).toBe(0);
      expect(op(s.rail)).toBe(0);
      await move(s.inside, s.target);
      expect(op(s.twin)).toBe(1);
      expect(op(s.rail)).toBe(1);
    });

    it('the rail has the opacity of the wall group it follows through select, orbit, deselect, another selection and a level change; nothing is left faded in the end', async () => {
      const s = await mount();
      const follows = (open: boolean) => (open ? s.twin : s.lift);
      const same = (open: boolean, at: string) => {
        const wall = matOf(element.querySelector(follows(open))!), rail = matOf(element.querySelector(s.rail)!);
        expect(rail.opacity, `${at}: opacity`).toBeCloseTo(wall.opacity, 9);
        expect(rail.transparent, `${at}: transparent`).toBe(wall.transparent);
        expect(rail.depthWrite, `${at}: depthWrite`).toBe(wall.depthWrite);
      };
      await move(s.outside, s.target); same(false, 'hidden from outside');
      expect(op(s.rail)).toBe(0);
      await show(corridor.id); same(true, 'Corridor selected, camera outside');
      expect(op(s.rail)).toBe(0);
      await move(s.inside, s.target); same(true, 'Corridor selected, camera inside');
      expect(op(s.rail)).toBe(1);
      await show(null); same(false, 'deselected, camera inside');
      expect(op(s.rail)).toBe(1);
      await move(s.outside, s.target); same(false, 'deselected, camera outside');
      expect(op(s.rail)).toBe(0);
      await show(other.id); same(false, 'another room selected, camera outside');
      expect(op(s.rail)).toBe(0);
      await show(corridor.id); same(true, 'Corridor selected again, camera outside');
      await move(s.inside, s.target); same(true, 'Corridor selected again, camera inside');
      await show(corridor.id, otherLevel); // the Stairs level is not shown: no rail there
      expect(element.querySelector(s.rail)).toBeNull();
      await show(corridor.id); same(true, 'back on the level, camera inside');
      expect(op(s.rail)).toBe(1);
      await move(s.outside, s.target); same(true, 'back on the level, camera outside');
      expect(op(s.rail)).toBe(0);
      await show(null, otherLevel);
      await show(null); same(false, 'back on the level, deselected (the camera was re-framed)');
      await move(s.outside, s.target); same(false, 'back on the level, deselected, camera outside');
      expect(op(s.rail)).toBe(0);
      // No group of the scene (wall, lifted stretch, body, rail) is left with a stale state: a scene mounted afresh in the same state and
      // at the same camera shows every group exactly as the one that went through the whole sequence.
      for (const sel of [null, corridor.id, other.id]) {
        await show(sel);
        await move(s.outside, s.target);
        const fresh = document.createElement('div');
        document.body.appendChild(fresh);
        const freshRoot = createRoot(fresh);
        const before = ctl.props;
        await act(async () => { freshRoot.render(<HomeDollhouse home={hr} levelId={stairsRoom.levelId} levelMode="only" outerWalls="tall" openSelected selectedSpaceId={sel} onSelect={vi.fn()} />); });
        flush();
        await move(s.outside, s.target); // the new scene framed the shared camera on mount: back to the pose (its own onChange)
        ctl.props = before;
        for (const g of groups()) {
          const name = g.getAttribute('name')!;
          const twin = fresh.querySelector(`group[name="${name}"]`)!;
          expect(matOf(g).opacity, `${sel}: ${name}`).toBeCloseTo(matOf(twin).opacity, 9);
          expect(matOf(g).transparent, `${sel}: ${name} transparent`).toBe(matOf(twin).transparent);
        }
        expect(fresh.querySelectorAll('group[name^="rail-host-"]').length).toBeGreaterThan(0);
        act(() => freshRoot.unmount());
        fresh.remove();
      }
    });
  });

  describe('P3-6p: the open room fades with the camera on the neighbour\'s side', () => {
    const two = () => home([space('s-a', 'l1'), space('s-b', 'l1', { x: 4.2 })]);
    const mountOpen = async (hh: HomeDetail, selected: string) => {
      element = document.createElement('div');
      document.body.appendChild(element);
      root = createRoot(element);
      await act(async () => { root!.render(<HomeDollhouse home={hh} levelId="l1" selectedSpaceId={selected} onSelect={vi.fn()} openSelected />); });
      attachFakes();
      const lift = [...fakes.keys()].find((k) => k.endsWith(':lift') && k.startsWith('body:'))!;
      return { lift, band: lift.replace(/:lift$/, '') };
    };
    it('camera in the neighbour\'s room: the upper part fades by a ramp and the band stays; camera in the open room: it stays, even with the orbit target behind the body', async () => {
      const { lift, band } = await mountOpen(two(), 's-a');
      // The default iso camera looks from +x +z, beyond the open room's face on the neighbour's side: the upper part is hidden at once.
      expect(fakes.get(lift)!.opacity).toBe(0);
      await move([2, 1.6, 1.5], [2, 1, 1.5]);
      expect(fakes.get(lift)!.opacity).toBe(1);
      // Camera in s-b (x 4.2..8.2), looking at the middle of s-a: the body is between them and the camera is beyond the open room's face.
      await move([7, 1.6, 1.5], [2, 1, 1.5]);
      expect(fakes.get(lift)!.opacity).toBeCloseTo(engine.WALL_GHOST_ALPHA, 9);
      expect(fakes.get(band)!.opacity).toBe(1);
      // Camera in the open room, the orbit target in the neighbour (behind the body): the exemption keeps it.
      await move([2, 1.6, 1.5], [7, 1, 1.5]);
      expect(fakes.get(lift)!.opacity).toBe(1);
      expect(fakes.get(band)!.opacity).toBe(1);
      // The open room's own inner walls stay too (seen from inside, target beyond them).
      for (const [id, m] of fakes) if (id.startsWith('s-a:')) expect(m.opacity, id).toBe(1);
    });
    it('outerWalls="tall": the open room\'s OUTER walls are not exempt from the segment rule (only its inner walls and bodies are), so they fade like its neighbours\' coplanar ones', async () => {
      const hh = two();
      element = document.createElement('div');
      document.body.appendChild(element);
      root = createRoot(element);
      await act(async () => { root!.render(<HomeDollhouse home={hh} levelId="l1" selectedSpaceId="s-a" onSelect={vi.fn()} openSelected outerWalls="tall" />); });
      attachFakes();
      const room = vi.mocked(engine.homeDollhouseStairs).mock.results.at(-1)!.value.rooms.find((r: engine.DollhouseRoomGeometry) => r.spaceId === 's-a') as engine.DollhouseRoomGeometry;
      const north = engine.roomWallRects([room]).find((r) => Math.abs(r.az - r.bz) < 1e-6 && Math.abs(r.az - Math.min(...engine.roomWallRects([room]).map((q) => q.az))) < 1e-6)!;
      // The camera stands in the open room, the orbit target lies beyond its north (outer) wall: that wall is between them and fades.
      await move([2, 1.6, 1.5], [2, 1, -4]);
      expect(fakes.get(north.id)!.opacity).toBeCloseTo(engine.WALL_GHOST_ALPHA, 9);
      const exempt = vi.mocked(engine.wallOccluders).mock.calls.flatMap((c) => [...(c[0].segmentExempt ?? [])]);
      expect(exempt).not.toContain(north.id);
      // The wall towards the neighbour is an inner wall (a shared body): still exempt (see the test above).
      expect(exempt.some((id) => id.startsWith('body:'))).toBe(true);
    });
    it('selecting the neighbour flips the open side: the camera that was in the neighbour\'s room now stays, the one in the first room fades', async () => {
      const hh = two();
      const { lift } = await mountOpen(hh, 's-b');
      await move([7, 1.6, 1.5], [2, 1, 1.5]);
      expect(fakes.get(lift)!.opacity).toBe(1);
      await move([2, 1.6, 1.5], [7, 1, 1.5]);
      expect(fakes.get(lift)!.opacity).toBeCloseTo(engine.WALL_GHOST_ALPHA, 9);
    });
    it('a body that goes whole -> split -> whole keeps no ghost on its shared material (the unmounted group cannot be reached through the registry)', async () => {
      const hh = two();
      const hl = { highlightSpaceIds: { lower: 's-b' } };
      element = document.createElement('div');
      document.body.appendChild(element);
      root = createRoot(element);
      const show = (sel: string | null) => act(async () => { root!.render(<HomeDollhouse home={hh} levelId="l1" selectedSpaceId={sel} onSelect={vi.fn()} openSelected {...hl} />); });
      // The real shared material stands in for the whole body's group (the fake traverse of the other groups yields a material of their own).
      const visual = () => vi.mocked(cutWalls.buildBodies).mock.results.at(-1)!.value.values().next().value as { mat: FakeMat };
      proto.traverse = function (this: Element, fn: (o: unknown) => void) {
        const name = this.getAttribute('name') ?? '';
        const id = /^shared-wall-(.+)$/.exec(name)?.[1];
        const whole = id !== undefined && this.parentElement?.querySelector(`group[name="shared-lift-${id}"]`) == null;
        fn({ material: whole ? visual().mat : matOf(this) });
      };
      await show('s-a'); // s-b is a stair room, s-a opens: both tall, the body stays whole
      attachFakes();
      const body = vi.mocked(engine.wallsFacingOut).mock.calls.at(-1)![1].filter((w) => w.id.startsWith('body:'));
      expect(body.every((w) => !w.id.endsWith(':lift'))).toBe(true);
      await move([7, 1.6, 1.5], [2, 1, 1.5]); // the camera on the stair room's side: the whole body ghosts
      expect(visual().mat.opacity).toBeCloseTo(engine.WALL_GHOST_ALPHA, 9);
      await show(null); // s-a closes: the body splits, the whole group unmounts
      await move([2, 1.6, 1.5], [2, 1, 1.5]);
      await show('s-a'); // and opens again: the body mounts whole with the shared material
      attachFakes();
      expect(visual().mat.opacity).toBe(1);
      expect(visual().mat.transparent).toBe(false);
      expect(visual().mat.depthWrite).toBe(true);
    });
    it('a faded wall of the open room leaves no transparent mesh outside the 120 ms ramp (hidden at alpha 0, no sorting cost afterwards)', async () => {
      const { lift } = await mountOpen(two(), 's-a');
      await move([7, 1.6, 1.5], [2, 1, 1.5]);
      expect(fakes.get(lift)!.opacity).toBe(0);
      expect(frames).toHaveLength(0);
    });
  });
});

// P3-6q S3: the gallery guard (the engine's `voidGuards`) stands on the cut edge inside the upper room, shown while its level is.
describe('gallery void guard', () => {
  const GALLERY_LEVELS = [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 2.8, sortOrder: 1 }];
  const rectOf = (w: number, d: number) => [[0, 0], [w, 0], [w, d], [0, d]];
  const roomAt = (id: string, levelId: string, w: number, d: number, x: number, ceilingHeight = 2.6) => space(id, levelId, { x, room: { ...space(id, levelId).room, floorPolygon: rectOf(w, d), ceilingHeight } });
  // A 6 x 4 living room 5.6 m high; the upper room overlaps 40 % of it (x 0..2.4), and a room beside it.
  const gallery = (connections: unknown[] = []) => ({
    ...home([roomAt('s-r', 'l1', 6, 4, 0, 5.6), roomAt('s-u', 'l2', 5, 4, -2.6), roomAt('s-b', 'l2', 4, 4, -6.6)]),
    levels: GALLERY_LEVELS, connections,
  }) as unknown as HomeDetail;
  const guards = () => [...element.querySelectorAll('mesh[name^="void-guard-"]')].map((m) => m.getAttribute('name'));

  it('draws one guard mesh on the upper level, only while that level is shown', async () => {
    await modeRender(gallery(), 'l1');
    expect(guards()).toEqual([]);
    await act(async () => { root!.render(<HomeDollhouse home={gallery()} levelId="l2" selectedSpaceId={null} onSelect={vi.fn()} />); });
    expect(guards()).toEqual(['void-guard-SPACE:s-r:l2-s-u']);
    await act(async () => { root!.render(<HomeDollhouse home={gallery()} levelId="l1" selectedSpaceId={null} onSelect={vi.fn()} />); });
    expect(guards()).toEqual([]);
  });

  it('levelMode only: the guard of the shown upper level, none while the lower level alone is shown', async () => {
    await modeRender(gallery(), 'l1', { levelMode: 'only' });
    expect(guards()).toEqual([]);
    await act(async () => { root!.render(<HomeDollhouse home={gallery()} levelId="l2" selectedSpaceId={null} onSelect={vi.fn()} levelMode="only" />); });
    expect(guards()).toEqual(['void-guard-SPACE:s-r:l2-s-u']);
  });

  it('takes no pointer handlers: a click on it selects nothing', async () => {
    const onSelect = vi.fn();
    await modeRender(gallery(), 'l2', { onSelect });
    const mesh = element.querySelector('mesh[name^="void-guard-"]')!;
    await act(async () => { mesh.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('Evim and a home without a gallery void draw none', async () => {
    await modeRender(evimFixture as unknown as HomeDetail, 'l2');
    expect(guards()).toEqual([]);
    await act(async () => { root!.render(<HomeDollhouse home={home()} levelId="l2" selectedSpaceId={null} onSelect={vi.fn()} />); });
    expect(guards()).toEqual([]);
  });

  it('a stair draft that makes the tall room the lower end of a stair removes the guard, on the draft revision only', async () => {
    const draft = gallery([{ id: 'c9', kind: 'STAIR', spaceAId: 's-r', spaceBId: 's-u', openingAId: null, openingBId: null, stale: false, params }]);
    await modeRender(gallery(), 'l2', { draft: { rev: 0 } });
    expect(guards()).toHaveLength(1);
    // Same rev: nothing is recomputed, the guard stays.
    await act(async () => { root!.render(<HomeDollhouse home={draft} levelId="l2" selectedSpaceId={null} onSelect={vi.fn()} draft={{ rev: 0 }} />); });
    expect(guards()).toHaveLength(1);
    await act(async () => { root!.render(<HomeDollhouse home={draft} levelId="l2" selectedSpaceId={null} onSelect={vi.fn()} draft={{ rev: 1 }} />); });
    expect(guards()).toEqual([]);
  });

  it('computes the space voids once per version and hands them to the engine', async () => {
    vi.mocked(engine.homeDollhouseStairs).mockClear();
    await modeRender(gallery(), 'l2');
    const call = vi.mocked(engine.homeDollhouseStairs).mock.calls.at(-1)!;
    expect((call[2] as { voids?: unknown[] }).voids).toHaveLength(1);
  });
});

// -- P3-3e-3 S3: furniture boxes ------------------------------------------------------------------------------------------------------

describe('furniture boxes (contents prop)', () => {
  const sets = () => boxSets.built as BoxSet[];
  const boxEl = (spaceId: string) => element.querySelector(`primitive[name="home-boxes-${spaceId}"]`);
  const reactProps = (el: Element) => (el as unknown as Record<string, Record<string, unknown>>)[Object.keys(el).find((k) => k.startsWith('__reactProps'))!]!;
  const allBoxEls = () => [...element.querySelectorAll('primitive[name^="home-boxes-"]')].map((e) => e.getAttribute('name'));
  async function mount(h: HomeDetail, props: Partial<HomeDollhouseProps> & { levelId: string }, onSelect = vi.fn()) {
    element = document.createElement('div');
    document.body.appendChild(element);
    root = createRoot(element);
    const ui = (p: Partial<HomeDollhouseProps>) => <HomeDollhouse home={h} selectedSpaceId={null} onSelect={onSelect} {...props} {...p} />;
    await act(async () => { root!.render(ui({})); });
    return { onSelect, again: (p: Partial<HomeDollhouseProps>) => act(async () => { root!.render(ui(p)); }) };
  }

  it('mounts one instanced mesh per shown room of the chosen level beside the room mesh, outside every wall group, count = the engine\'s', async () => {
    const h = home();
    await mount(h, { levelId: 'l1', contents: contentsL1() });
    const expected = engine.homeBoxes(engine.homeDollhouseRooms(h), contentsL1()).rooms;
    expect(allBoxEls()).toEqual(['home-boxes-s-a', 'home-boxes-s-b']);
    expect(sets()).toHaveLength(1);
    for (const r of expected) expect(sets()[0]!.rooms.get(r.spaceId)!.mesh.count).toBe(r.count);
    expect(boxEl('s-a')!.closest('group[name^="wall-"]')).toBeNull(); // never faded, never clipped with a wall
    expect(boxEl('s-a')!.parentElement!.querySelector('mesh[name="floor-s-a"]')).not.toBeNull(); // a sibling of the room's own group
  });

  it('only the chosen level has boxes: with the level above chosen, the lower levels drawn under it get none', async () => {
    const h = home();
    await mount(h, { levelId: 'l2', contents: contentsL2() });
    expect(roomFloors()).toEqual(['floor-s-a', 'floor-s-b', 'floor-s-c']);
    expect(allBoxEls()).toEqual(['home-boxes-s-c']);
  });

  it.each([
    ['no contents', undefined],
    ['a 404 (null)', null],
    ['contents of another level than the chosen one', contentsL2()],
  ])('draws no boxes for %s, and no alert', async (_name, contents) => {
    await mount(home(), { levelId: 'l1', ...(contents !== undefined ? { contents } : {}) });
    expect(allBoxEls()).toEqual([]);
    expect(sets()).toHaveLength(0);
    expect(element.querySelector('[role="alert"]')).toBeNull();
  });

  it('a selection change, a re-render and a camera change rebuild nothing: the same set and buffers', async () => {
    const h = home();
    const contents = contentsL1();
    const view = await mount(h, { levelId: 'l1', contents });
    const set = sets()[0]!;
    const mesh = set.rooms.get('s-a')!.mesh;
    const [matrices, version] = [mesh.instanceMatrix.array, mesh.instanceMatrix.version];
    await view.again({ selectedSpaceId: 's-b', openSelected: true });
    await act(async () => { (ctl.props.onChange as () => void)(); });
    await view.again({ selectedSpaceId: null });
    expect(sets()).toHaveLength(1);
    expect(sets()[0]).toBe(set);
    expect(set.rooms.get('s-a')!.mesh).toBe(mesh);
    expect(mesh.instanceMatrix.array).toBe(matrices);
    expect(mesh.instanceMatrix.version).toBe(version);
    expect(allBoxEls()).toEqual(['home-boxes-s-a', 'home-boxes-s-b']);
  });

  it('boxes take no pointer: a click on one selects nothing, a click on the floor still selects the room', async () => {
    const view = await mount(home(), { levelId: 'l1', contents: contentsL1() });
    expect(Object.keys(reactProps(boxEl('s-a')!)).filter((k) => /^on[A-Z]/.test(k))).toEqual([]); // no pointer handler of any kind
    await act(async () => { boxEl('s-a')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(view.onSelect).not.toHaveBeenCalled();
    await act(async () => { element.querySelector('mesh[name="floor-s-a"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(view.onSelect).toHaveBeenCalledExactlyOnceWith('s-a');
    const { mesh } = sets()[0]!.rooms.get('s-a')!;
    expect(new Raycaster(new Vector3(2, 10, 1), new Vector3(0, -1, 0)).intersectObject(mesh, true)).toEqual([]);
  });

  it('disposes meshes, materials and the shared box when the contents change and on unmount', async () => {
    const h = home();
    const view = await mount(h, { levelId: 'l1', contents: contentsL1() });
    const spiesOf = (set: BoxSet) => [...[...set.rooms.values()].flatMap((r) => [vi.spyOn(r.mesh, 'dispose'), vi.spyOn(r.material, 'dispose')]), vi.spyOn(set.geometry, 'dispose')];
    const first = spiesOf(sets()[0]!);
    await view.again({ contents: contentsL1() });
    expect(sets()).toHaveLength(2);
    for (const spy of first) expect(spy).toHaveBeenCalledTimes(1);
    const second = spiesOf(sets()[1]!);
    act(() => root!.unmount());
    root = undefined;
    for (const spy of second) expect(spy).toHaveBeenCalledTimes(1);
  });
});

// Review: a floor cut that failed (`Dollhouse.floorCutFailures`, the floor is drawn closed) is said under the 3D view, for the shown rooms only.
describe('a failed floor cut', () => {
  const failing = (failures: { spaceId: string; reason: string }[]) => {
    const spy = vi.mocked(engine.homeDollhouseStairs);
    const real = spy.getMockImplementation()!;
    spy.mockImplementation((...a: Parameters<typeof engine.homeDollhouseStairs>) => ({ ...real(...a), floorCutFailures: failures }));
    return () => spy.mockImplementation(real);
  };
  const note = () => element.querySelectorAll('[data-testid="dollhouse-floor-cut-note"]');

  it('is said once, naming the shown room', async () => {
    const restore = failing([{ spaceId: 's-c', reason: 'clipping failed' }]);
    try {
      await render(home(), 'l2');
      expect(note()).toHaveLength(1);
      expect(note()[0]!.textContent).toBe('homes.overview.floorCutFailed:s-c');
    } finally { restore(); }
  });

  it('says nothing about a room on a level that is not shown', async () => {
    const restore = failing([{ spaceId: 's-c', reason: 'clipping failed' }]);
    try {
      await render(home(), 'l1');
      expect(note()).toHaveLength(0);
    } finally { restore(); }
  });

  it('says nothing when every cut worked', async () => {
    await render(home(), 'l2');
    expect(note()).toHaveLength(0);
  });
});

it('buildGeos makes one geometry per raised wall cap (none without a raised area on a wall)', () => {
  const area = { id: 'ra', x: 0, z: 0, width: 2, depth: 4, elevation: 0.3 };
  const room = (raisedAreas: unknown[]) => ({
    id: 'r', name: 'r', floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]], ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas, invalid: false,
  });
  const home = (raisedAreas: unknown[]) => ({
    levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }],
    spaces: [{ id: 's', levelId: 'L0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, room: room(raisedAreas) }],
    connections: [],
  });
  const withCaps = engine.homeDollhouse(home([area]) as never).rooms[0]!;
  expect(withCaps.parts.raisedWallCaps!.length).toBeGreaterThan(0);
  expect(buildGeos(withCaps).raisedWallCaps).toHaveLength(withCaps.parts.raisedWallCaps!.length);
  expect(buildGeos(engine.homeDollhouse(home([]) as never).rooms[0]!).raisedWallCaps).toEqual([]);
});
