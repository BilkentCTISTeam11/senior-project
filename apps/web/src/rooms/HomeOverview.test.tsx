// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Mesh, MeshStandardMaterial, PerspectiveCamera, BoxGeometry, Group, Plane, Raycaster, Vector3 } from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as engine from '@keyif/scene-engine';
import { bakeHomeLevels as bakeLevels, homeBoxes, homeDollhouseRooms } from '@keyif/scene-engine';
import HomeOverview, { bodyCutY, levelClipPlanes, look, roomCutPlane, setTranslucent } from './HomeOverview';
import type * as BoxMeshes from './homeBoxMeshes';
import { buildBoxSet, type BoxSet } from './homeBoxMeshes';
import { contentsL1, contentsL2 } from './homeBoxesTestKit';
import type { HomeDetail } from './homes.api';
import { overviewRooms, pageOverviewHome } from './overviewHome';
import { overviewHomeFrom, stageTarget, type OverviewState } from './overviewStage';
import evimFixture from '../../../../packages/scene-engine/src/__fixtures__/evimStairHome.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const gl = vi.hoisted(() => ({ invalidate: vi.fn(), camera: undefined as unknown as PerspectiveCamera, size: { width: 800, height: 600 } }));
const ctl = vi.hoisted(() => ({
  api: undefined as undefined | { target: { x: number; y: number; z: number; set: (x: number, y: number, z: number) => void }; update: () => void },
  props: {} as Record<string, unknown>,
}));
// A stair with a stairwell guard: `meshUpper` (the engine's split) is the stair mesh again, when a test asks for it.
const stairs = vi.hoisted(() => ({ withUpper: false, failures: undefined as undefined | { spaceId: string; reason: string }[] }));
// What the view hands the engine: the rooms it draws (after the stairs) and every bake of the levels with its options and result.
const seen = vi.hoisted(() => ({ options: [] as unknown[], rooms: [] as unknown[], baked: [] as { args: unknown[]; result: unknown }[] }));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof engine>();
  return {
    ...actual,
    homeDollhouseStairs: (...a: Parameters<typeof actual.homeDollhouseStairs>) => {
      const d = actual.homeDollhouseStairs(...a);
      seen.rooms.push(d.rooms);
      seen.options.push(a[2]);
      const e = stairs.failures ? { ...d, floorCutFailures: stairs.failures } : d;
      return stairs.withUpper ? { ...e, stairs: e.stairs.map((x) => ({ ...x, meshUpper: x.mesh })) } : e;
    },
    bakeHomeLevels: (...a: Parameters<typeof actual.bakeHomeLevels>) => {
      const result = actual.bakeHomeLevels(...a);
      seen.baked.push({ args: a, result });
      return result;
    },
  };
});
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}:${Object.values(o).join(',')}` : key), i18n: { resolvedLanguage: 'en' } }),
}));
// P3-3e-3 S3: the furniture boxes are real three objects mounted with `<primitive>` (a DOM element here); the harness keeps every set the
// view builds, so the tests read the real InstancedMesh, its material and its buffers.
const boxSets = vi.hoisted(() => ({ built: [] as unknown[] }));
vi.mock('./homeBoxMeshes', async (importOriginal) => {
  const actual = await importOriginal<typeof BoxMeshes>();
  return { ...actual, buildBoxSet: (...a: Parameters<typeof actual.buildBoxSet>) => { const set = actual.buildBoxSet(...a); boxSets.built.push(set); return set; } };
});
// Canvas renders its children as plain DOM elements (`mesh`, `group`, ...): enough to find and click them.
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, frameloop }: { children: ReactNode; frameloop?: string }) => <div data-testid="canvas" data-frameloop={frameloop}>{children}</div>,
  useThree: (select: (s: unknown) => unknown) => select({ camera: gl.camera, invalidate: gl.invalidate, size: gl.size }),
}));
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
  extras = extra;
  await act(async () => { root!.render(ui(state, h, extra)); });
}
let extras: Record<string, unknown> = {};
const rerender = async (state: OverviewState, h = home()) => { await act(async () => { root!.render(ui(state, h, extras)); }); };
const click = async (selector: string) => { await act(async () => { element.querySelector(selector)!.dispatchEvent(new MouseEvent('click', { bubbles: true })); }); };

/** The pose the stage model gives for a state of `home()`. */
const targetOf = (state: OverviewState) => {
  const h = home();
  return stageTarget(state.stage, overviewHomeFrom(homeDollhouseRooms(h).rooms, h.levels), state.levelId, state.spaceId);
};

beforeEach(() => {
  ctl.api = undefined;
  gl.size = { width: 800, height: 600 };
  gl.camera = new PerspectiveCamera();
  onStateChange.mockClear();
  seen.rooms.length = 0;
  seen.options.length = 0;
  seen.baked.length = 0;
  boxSets.built.length = 0;
  stairs.failures = undefined;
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
  expect(labels[0]!.textContent).toContain('homes.areaNet:12.0');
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

// -- Review fixes ---------------------------------------------------------------------------------------------------------------

/** The React props of a rendered element: the DOM mock of the canvas cannot carry r3f's pick event (`delta`), so handlers are called directly. */
const propsOf = (el: Element) => (el as unknown as Record<string, { onClick?: (e: unknown) => void }>)[Object.keys(el).find((k) => k.startsWith('__reactProps'))!]!;
const tap = async (selector: string, delta = 0) => {
  const stopPropagation = vi.fn();
  await act(async () => { propsOf(element.querySelector(selector)!).onClick!({ delta, stopPropagation }); });
  return stopPropagation;
};

it('a click that moved more than 4 px is a drag, not a pick; one that moved less is a tap', async () => {
  await render(LEVEL1);
  await tap('mesh[name="floor-s-a"]', 5);
  await tap('mesh[name="level-walls-l2"]', 9);
  expect(onStateChange).not.toHaveBeenCalled();
  await tap('mesh[name="floor-s-a"]', 4);
  expect(onStateChange).toHaveBeenCalledExactlyOnceWith({ stage: 'room', levelId: 'l1', spaceId: 's-a' });
});

it('the click that follows a press which stopped a move does not pick (once, and not for long)', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout'] });
  await render(OUT);
  await rerender(LEVEL1);
  await act(async () => { vi.advanceTimersByTime(300); });
  // The press (OrbitControls `start`) settles the move at once ...
  await act(async () => { (ctl.props.onStart as () => void)(); });
  // ... and the click of that same press is swallowed, also on a level mesh (and it stops the ones behind it).
  const stop = await tap('mesh[name="level-walls-l2"]');
  expect(stop).toHaveBeenCalled();
  await tap('mesh[name="floor-s-a"]');
  expect(onStateChange).toHaveBeenCalledExactlyOnceWith({ stage: 'room', levelId: 'l1', spaceId: 's-a' }); // the next tap picks again
  onStateChange.mockClear();
  // A press that settles a move whose click never comes: the flag clears itself.
  await rerender({ stage: 'level', levelId: 'l2', spaceId: null });
  await act(async () => { vi.advanceTimersByTime(100); });
  await act(async () => { (ctl.props.onStart as () => void)(); });
  await act(async () => { vi.advanceTimersByTime(400); });
  await tap('mesh[name="floor-s-c"]');
  expect(onStateChange).toHaveBeenCalledExactlyOnceWith({ stage: 'room', levelId: 'l2', spaceId: 's-c' });
});

it('a press with no move running does not arm the swallow', async () => {
  await render(LEVEL1);
  await act(async () => { (ctl.props.onStart as () => void)(); });
  await tap('mesh[name="floor-s-a"]');
  expect(onStateChange).toHaveBeenCalledTimes(1);
});

it('a reload of the same stage during a move retargets it: no jump of the camera, and it still ends on the target', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  await render(OUT);
  await rerender(LEVEL1);
  await act(async () => { vi.advanceTimersByTime(300); });
  const mid = gl.camera.position.clone();
  await rerender(LEVEL1); // a fresh home object, same stage
  expect(gl.camera.position.distanceTo(mid)).toBeLessThan(1e-6);
  await act(async () => { vi.advanceTimersByTime(16); });
  const t = targetOf(LEVEL1);
  expect(gl.camera.position.distanceTo(mid)).toBeLessThan(1);
  expect(gl.camera.position.toArray()).not.toEqual(t.frame.position.map((v) => expect.closeTo(v, 4)));
  await act(async () => { vi.advanceTimersByTime(1000); });
  expect(gl.camera.position.toArray()).toEqual(t.frame.position.map((v) => expect.closeTo(v, 4)));
});

it('keeps the level materials across stage changes (no rebuild per target)', async () => {
  const dispose = vi.spyOn(MeshStandardMaterial.prototype, 'dispose');
  await render(OUT);
  await rerender(LEVEL1);
  await rerender({ stage: 'level', levelId: 'l2', spaceId: null });
  await rerender({ stage: 'room', levelId: 'l2', spaceId: 's-c' });
  // Only the wall caps (one material per drawn room, freed when the drawn level changes) go; no level material is ever disposed.
  for (const m of dispose.mock.contexts as MeshStandardMaterial[]) expect(m.userData.wallCap).toBe(true);
});

it('places the labels again when the canvas is resized', async () => {
  await render(LEVEL1);
  const label = element.querySelector<HTMLElement>('[data-testid="overview-label"]')!;
  gl.size = { width: 500, height: 500 };
  await rerender(LEVEL1);
  const before = label.style.transform;
  expect(before).not.toBe('');
  gl.size = { width: 400, height: 700 };
  await rerender(LEVEL1);
  expect(label.style.transform).not.toBe(before);
});

it('the page model and the canvas agree on which rooms are drawn', async () => {
  const h = home([
    space('s-a', 'l1'), space('s-b', 'l1', { x: 6 }), space('s-c', 'l2'),
    space('s-free', 'l1', { placed: false }),
    space('s-bow', 'l1', { x: 12 }, ),
    space('s-nan', 'l1', { x: Number.NaN }),
  ]);
  (h.spaces.find((s) => s.id === 's-bow')!.room as { floorPolygon: number[][] }).floorPolygon = [[0, 0], [4, 3], [4, 0], [0, 3]]; // a bow-tie
  const page = pageOverviewHome(h, 0).rooms.filter((r) => r.levelId === 'l1').map((r) => r.spaceId).sort();
  await render(LEVEL1, h);
  const drawn = [...element.querySelectorAll('mesh[name^="floor-"]')].map((m) => m.getAttribute('name')!.replace('floor-', '')).sort();
  expect(drawn).toEqual(page);
  expect(page).toContain('s-a');
  expect(page).not.toContain('s-free');
  expect(page).not.toContain('s-nan');
});

// -- look() and the material helpers --------------------------------------------------------------------------------------------

const meshOf = () => {
  const material = new MeshStandardMaterial();
  const mesh = new Mesh(new BoxGeometry(), material);
  const root = new Group();
  root.add(mesh);
  return { root, mesh, material };
};
const opaqueLook = { dim: 0, alpha: 1, planes: null, order: 1, closing: 1 };

it('look() recompiles a material (needsUpdate) when it turns translucent or opaque, and only then', () => {
  const { root, material } = meshOf();
  const version = () => (material as unknown as { version: number }).version;
  const v0 = version();
  look(root, opaqueLook);
  expect(version()).toBe(v0); // opaque stays opaque: no recompile
  look(root, { ...opaqueLook, alpha: 0.5 });
  expect([material.transparent, material.opacity, material.depthWrite]).toEqual([true, 0.5, false]);
  expect(version()).toBe(v0 + 1);
  look(root, { ...opaqueLook, alpha: 0.3 }); // still translucent, a new opacity: no recompile
  expect(material.opacity).toBe(0.3);
  expect(version()).toBe(v0 + 1);
  look(root, opaqueLook);
  expect([material.transparent, material.opacity, material.depthWrite]).toEqual([false, 1, true]);
  expect(version()).toBe(v0 + 2);
});

it('setTranslucent leaves a material that already has the value alone', () => {
  const m = new MeshStandardMaterial({ transparent: true, depthWrite: false });
  const v = (m as unknown as { version: number }).version;
  setTranslucent(m, true);
  expect((m as unknown as { version: number }).version).toBe(v);
  setTranslucent(m, false);
  expect((m as unknown as { version: number }).version).toBe(v + 1);
});

it('levelClipPlanes shifts the band by the level offset and mutates one pair per level', () => {
  const cache = new Map<string, [Plane, Plane]>();
  const a = levelClipPlanes(cache, 'l1', [0, 3], 0);
  // Keeps 0 <= y <= 3: a point at y=1 is inside both, y=4 outside the upper one.
  expect(a[0].distanceToPoint({ x: 0, y: 1, z: 0 } as never)).toBeCloseTo(1);
  expect(a[1].distanceToPoint({ x: 0, y: 4, z: 0 } as never)).toBeCloseTo(-1);
  const b = levelClipPlanes(cache, 'l1', [0, 3], 2);
  expect(b).toBe(a); // not reallocated
  expect(b[0].distanceToPoint({ x: 0, y: 2, z: 0 } as never)).toBeCloseTo(0); // the floor moved up by 2
  expect(b[1].distanceToPoint({ x: 0, y: 5, z: 0 } as never)).toBeCloseTo(0);
  expect(levelClipPlanes(cache, 'l2', [0, 3], 0)).not.toBe(a);
});

// -- Rev 3: low walls, no ghost hall, one navigation bar, free orbit -------------------------------------------------------------

const ROOM_A: OverviewState = { stage: 'room', levelId: 'l1', spaceId: 's-a' };
const q = (testid: string) => element.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
const text = (testid: string) => q(testid)?.textContent;
const crumbs = () => [...element.querySelectorAll('[data-testid="overview-crumbs"] li')].map((li) => li.textContent);
const clickEl = async (el: Element | null) => { await act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true })); }); };

it('roomCutPlane keeps y <= the cut (floors stay), shifts with the level offset, and is null while the walls stand at full height', () => {
  const cache = new Map<string, Plane>();
  const plane = roomCutPlane(cache, 'a', 0.65, 2.6, 0)!;
  expect(plane.distanceToPoint(new Vector3(0, 0, 0))).toBeCloseTo(0.65); // the floor: inside
  expect(plane.distanceToPoint(new Vector3(0, 0.65, 0))).toBeCloseTo(0);
  expect(plane.distanceToPoint(new Vector3(0, 2.6, 0))).toBeLessThan(0); // the upper wall: clipped
  expect(roomCutPlane(cache, 'a', 0.65, 2.6, 3)).toBe(plane); // one plane per room, mutated
  expect(plane.distanceToPoint(new Vector3(0, 3.65, 0))).toBeCloseTo(0);
  expect(roomCutPlane(cache, 'a', 2.6, 2.6, 0)).toBeNull(); // full height: nothing to clip
  expect(roomCutPlane(cache, 'a', undefined, 2.6, 0)).toBeNull();
  expect(cache.size).toBe(1);
});

it('look() adds the room cut plane to the room\'s materials only, next to the level band, and leaves other roots unclipped', () => {
  const room = meshOf();
  const other = meshOf();
  const cut = new Plane(new Vector3(0, -1, 0), 0.65);
  look(room.root, { ...opaqueLook, cut });
  expect(room.material.clippingPlanes).toEqual([cut]);
  const band = [new Plane(new Vector3(0, 1, 0), 0), new Plane(new Vector3(0, -1, 0), 3)] as [Plane, Plane];
  look(room.root, { ...opaqueLook, planes: band, cut });
  expect(room.material.clippingPlanes).toEqual([...band, cut]);
  look(other.root, opaqueLook); // another level's or the stairs' materials: no cut
  expect(other.material.clippingPlanes).toBeNull();
  look(room.root, { ...opaqueLook, cut: null }); // back to full walls
  expect(room.material.clippingPlanes).toBeNull();
  // The closing shell parts keep their own rule: never clipped.
  const closing = meshOf();
  closing.material.userData.noClip = true;
  look(closing.root, { ...opaqueLook, planes: band, cut });
  expect(closing.material.clippingPlanes).toBeNull();
});

it('the stage target cuts the chosen level low and leaves the other levels at full height (what the scene reads per room)', () => {
  const t = targetOf(LEVEL1);
  const h = home();
  const rooms = homeDollhouseRooms(h).rooms;
  const a = rooms.find((r) => r.spaceId === 's-a')!;
  const c = rooms.find((r) => r.spaceId === 's-c')!;
  expect(t.wallCut['s-a']).toBeCloseTo(a.transform.y + 0.65); // 2.6 m ceiling: a quarter
  expect(t.wallCut['s-c']).toBeCloseTo(c.transform.y + c.height);
  expect(targetOf(OUT).wallCut['s-a']).toBeCloseTo(a.transform.y + a.height);
});

it('lays a solid cap on the cut walls of the chosen level\'s rooms only (level and room stages), none outside', async () => {
  await render(OUT);
  expect(names('wall-cap-')).toEqual([]);
  act(() => root?.unmount());
  element.remove();
  await render(LEVEL1); // mounted on the stage: no move, the cut is applied at once
  expect(names('wall-cap-')).toEqual(['wall-cap-s-a', 'wall-cap-s-b']); // not the other level's s-c, not the unplaced room
  const cap = element.querySelector('mesh[name="wall-cap-s-a"]') as unknown as { visible: boolean };
  expect(cap.visible).toBe(true); // the walls are cut: the cap shows
  await rerender({ stage: 'room', levelId: 'l1', spaceId: 's-a' });
  expect(names('wall-cap-')).toEqual(['wall-cap-s-a', 'wall-cap-s-b']);
  expect((element.querySelector('mesh[name="wall-cap-s-b"]') as unknown as { visible: boolean }).visible).toBe(true);
  act(() => root?.unmount());
  element.remove();
  await render({ stage: 'level', levelId: 'l2', spaceId: null });
  expect(names('wall-cap-')).toEqual(['wall-cap-s-c']);
});

it('E22b: a lower storey\'s wall that the chosen floor\'s band passes through gets its own cap; a wall under the floor does not; none outside or on the chosen level', async () => {
  const tallRoom = (h: number) => ({ ...space('s-a', 'l1').room, ceilingHeight: h });
  const tall = home([space('s-a', 'l1', { room: tallRoom(5) }), space('s-c', 'l2')]); // a 5 m hall under a floor 3 m up: its wall reaches into the band
  const low = home([space('s-a', 'l1'), space('s-c', 'l2')]); // 2.6 m rooms end under the upper floor
  const ctxNames = () => names('context-cap-');
  await render({ stage: 'level', levelId: 'l2', spaceId: null }, tall);
  expect(ctxNames()).toEqual(['context-cap-s-a']);
  expect((element.querySelector('mesh[name="context-cap-s-a"]') as unknown as { visible: boolean }).visible).toBe(true);
  act(() => root?.unmount());
  element.remove();
  await render({ stage: 'level', levelId: 'l2', spaceId: null }, low);
  expect(ctxNames()).toEqual([]);
  act(() => root?.unmount());
  element.remove();
  await render({ stage: 'level', levelId: 'l1', spaceId: null }, tall); // the tall room is the chosen one: its own cap, no context cap
  expect(ctxNames()).toEqual([]);
  act(() => root?.unmount());
  element.remove();
  await render(OUT, tall);
  expect(ctxNames()).toEqual([]);
});

it('the cap is lifted to the cut: its y follows the stage\'s wall cut in the room\'s frame (none where the cut is not applied)', () => {
  const t = targetOf(LEVEL1);
  const a = homeDollhouseRooms(home()).rooms.find((r) => r.spaceId === 's-a')!;
  expect(t.wallCut['s-a']! - a.transform.y).toBeCloseTo(0.65);
});

it('draws no ghost hall: a stair shows only its own mesh, at the level stage too', async () => {
  const h = home();
  (h as unknown as { connections: unknown[] }).connections = [{
    id: 'c1', kind: 'STAIR', spaceAId: 's-a', spaceBId: 's-c', openingAId: null, openingBId: null, stale: false, source: 'USER',
    params: { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 17, treadDepth: 0.27 },
  }];
  await render(LEVEL1, h);
  expect(element.querySelector('[name^="stair-ghost"]')).toBeNull();
  expect(element.querySelector('[name^="stair-c1"]')).not.toBeNull(); // the stair itself is there
  await rerender(OUT, h);
  expect(element.querySelector('[name^="stair-ghost"]')).toBeNull();
});

const withStair = () => {
  const h = home();
  (h as unknown as { connections: unknown[] }).connections = [{
    id: 'c1', kind: 'STAIR', spaceAId: 's-a', spaceBId: 's-c', openingAId: null, openingBId: null, stale: false, source: 'USER',
    params: { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 17, treadDepth: 0.27 },
  }];
  return h;
};
type Placed = { visible: boolean; position?: { y: number } };
const part = (name: 'main' | 'upper') => element.querySelector(`[name="stair-c1"] > :has(> mesh[name="stair-${name}-c1"])`) as unknown as Placed;

it('the stair\'s upper part (the stairwell guard) is drawn only while its level shows, and slides with it; the stair itself stays on its lower level', async () => {
  stairs.withUpper = true;
  try {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener: () => {}, removeEventListener: () => {} }));
    const h = withStair();
    await render(OUT, h);
    expect(part('main').visible).toBe(true);
    expect(part('upper').visible).toBe(true); // the whole home: both levels show
    // The groups are DOM stand-ins here; give them the position a three.js group has, to see the slide.
    part('main').position = { y: -1 };
    part('upper').position = { y: -1 };
    for (const state of [LEVEL1, ROOM_A]) {
      await rerender(state, h);
      expect(part('main').visible).toBe(true); // the steps stand on the ground floor, which is shown
      expect(part('upper').visible).toBe(false); // the first floor slid away: no guard hanging in the air
      expect(part('main').position!.y).toBe(0);
      expect(part('upper').position!.y).toBeCloseTo(targetOf(state).levels.l2!.offsetY);
      expect(part('upper').position!.y).toBeGreaterThan(0); // it rides the level that left
    }
    await rerender({ stage: 'level', levelId: 'l2', spaceId: null }, h);
    expect(part('upper').visible).toBe(true); // its own level is the chosen one
    expect(part('upper').position!.y).toBe(0);
    // E31: the flight is drawn on the level it arrives on too (it shows through the stairwell hole of the raised ground plate).
    expect(part('main').visible).toBe(true);
    expect(part('main').position!.y).toBe(0); // it still stands on the ground floor
  } finally {
    stairs.withUpper = false;
  }
});

it('E31: a chosen upper level stands on the ground: its plate (with the stairwell hole) and the depth-only plane ride up to it; outside and on the lowest level they are not drawn', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener: () => {}, removeEventListener: () => {} }));
  const h = withStair();
  const group = () => element.querySelector('group[name="home-level-ground"]') as unknown as Placed;
  await render(OUT, h);
  group().position = { y: -1 };
  expect(element.querySelector('mesh[name="home-ground"]')).not.toBeNull();
  // Outside: nothing chosen, no level ground at all.
  expect(element.querySelector('mesh[name="home-level-plate"]')).toBeNull();
  await rerender(LEVEL1, h);
  expect(element.querySelector('mesh[name="home-level-plate"]')).toBeNull(); // the lowest level sits on the base ground already
  expect(group().visible).toBe(false);
  const upper: OverviewState = { stage: 'level', levelId: 'l2', spaceId: null };
  await rerender(upper, h);
  expect(element.querySelector('mesh[name="home-level-plate"]')).not.toBeNull();
  const occluder = element.querySelector('mesh[name="home-ground-occluder"]')!;
  expect(occluder.getAttribute('renderorder')).toBe('-1'); // before everything else: what is under the ground is hidden beside the plate
  expect(group().visible).toBe(true);
  expect(group().position!.y).toBeCloseTo(3); // the first floor's elevation above the ground floor
  expect(element.querySelector('mesh[name="home-ground"]')).not.toBeNull(); // the base ground stays: the stair stands on it, seen through the hole
  // The room stage of that level keeps it; back outside it sinks (and is hidden once it lies in the base ground).
  await rerender({ stage: 'room', levelId: 'l2', spaceId: 's-c' }, h);
  expect(group().visible).toBe(true);
  expect(group().position!.y).toBeCloseTo(3);
  await rerender(OUT, h);
  expect(group().visible).toBe(false);
  expect(group().position!.y).toBe(0);
});

it('the room stage removes centered labels; the level stage keeps every label', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener: () => {}, removeEventListener: () => {} }));
  const visibility = () => Object.fromEntries([...element.querySelectorAll<HTMLElement>('[data-testid="overview-label"]')].map((l) => [l.getAttribute('data-space-id'), l.style.visibility]));
  await render(LEVEL1);
  await rerender(LEVEL1); // the labels are placed from the settled camera
  expect(visibility()).toEqual({ 's-a': 'visible', 's-b': 'visible' });
  await rerender(ROOM_A);
  expect(visibility()).toEqual({});
  await rerender({ stage: 'room', levelId: 'l1', spaceId: 's-b' });
  expect(visibility()).toEqual({});
  await rerender(LEVEL1);
  expect(visibility()).toEqual({ 's-a': 'visible', 's-b': 'visible' });
});

it('frees the orbit around the vertical axis in every stage (no azimuth limit)', async () => {
  const controls = () => ctl.props as { minAzimuthAngle?: number; maxAzimuthAngle?: number };
  const limits = () => { const c = ctl.api as unknown as { minAzimuthAngle?: number; maxAzimuthAngle?: number }; return [c.minAzimuthAngle, c.maxAzimuthAngle]; };
  await render(LEVEL1);
  expect(limits()).toEqual([-Infinity, Infinity]);
  await rerender(ROOM_A);
  expect(limits()).toEqual([-Infinity, Infinity]);
  await rerender(OUT);
  expect(limits()).toEqual([-Infinity, Infinity]);
  expect(controls().minAzimuthAngle).toBeUndefined(); // not passed as a prop that could clamp it
});

it('navigation bar, outside: the stage word, the one-crumb breadcrumb, the hint, no out button, the levels as buttons (top level first)', async () => {
  await render(OUT);
  const nav = q('overview-nav')!;
  expect(nav.tagName).toBe('NAV');
  expect(text('overview-stage')).toBe('homes.overview.stageOut');
  expect(crumbs()).toEqual(['homes.overview.home']);
  expect(element.querySelector('[data-testid="overview-crumb-home"] [aria-current="step"]')).not.toBeNull();
  expect(text('overview-hint')).toBe('homes.overview.hintOut');
  expect(q('overview-back')).toBeNull();
  const levels = [...element.querySelectorAll('[data-testid="overview-levels"] button')];
  expect(levels.map((b) => b.textContent)).toEqual(['First', 'Ground']);
  await clickEl(q('overview-level-l2'));
  expect(onStateChange).toHaveBeenLastCalledWith({ stage: 'level', levelId: 'l2', spaceId: null });
  expect(q('overview-neighbours')).toBeNull();
});

it('navigation bar, level: stage word, crumbs Ev > level, the out button, the hint and the neighbour level buttons', async () => {
  await render(LEVEL1);
  expect(text('overview-stage')).toBe('homes.overview.stageLevel');
  expect(crumbs()).toEqual(['homes.overview.home', '›Ground']);
  expect(element.querySelector('[data-testid="overview-crumb-level"] [aria-current="step"]')?.textContent).toBe('Ground');
  expect(element.querySelector('[data-testid="overview-crumb-home"] button')).not.toBeNull(); // an earlier crumb is a button
  expect(text('overview-hint')).toBe('homes.overview.hintLevel');
  const back = q('overview-back')!;
  expect(back.textContent).toBe('homes.overview.back:homes.overview.home');
  expect(back.getAttribute('aria-label')).toBe('homes.overview.backLabel:homes.overview.home');
  expect(q('overview-levels')).toBeNull();
  // Ground is the lowest level: only the way up.
  expect(text('overview-level-up')).toBe('homes.overview.levelUp:First');
  expect(q('overview-level-up')!.getAttribute('aria-label')).toBe('homes.overview.levelUpLabel:First');
  expect(q('overview-level-down')).toBeNull();
  await clickEl(q('overview-level-up'));
  expect(onStateChange).toHaveBeenLastCalledWith({ stage: 'level', levelId: 'l2', spaceId: null });
  await clickEl(back);
  expect(onStateChange).toHaveBeenLastCalledWith(OUT);
  await clickEl(element.querySelector('[data-testid="overview-crumb-home"] button'));
  expect(onStateChange).toHaveBeenLastCalledWith(OUT);
  // The upper level has the way down only.
  await rerender({ stage: 'level', levelId: 'l2', spaceId: null });
  expect(q('overview-level-up')).toBeNull();
  expect(text('overview-level-down')).toBe('homes.overview.levelDown:Ground');
  await clickEl(q('overview-level-down'));
  expect(onStateChange).toHaveBeenLastCalledWith({ stage: 'level', levelId: 'l1', spaceId: null });
});

it('navigation bar, room: crumbs Ev > level > room with earlier crumbs as buttons, the out button goes to the level, the hint names Tasarla', async () => {
  await render(ROOM_A);
  expect(text('overview-stage')).toBe('homes.overview.stageRoom');
  expect(crumbs()).toEqual(['homes.overview.home', '›Ground', '›s-a']);
  expect(element.querySelector('[data-testid="overview-crumb-room"] button')).toBeNull();
  expect(element.querySelector('[data-testid="overview-crumb-room"] [aria-current="step"]')?.textContent).toBe('s-a');
  expect(text('overview-hint')).toBe('homes.overview.hintRoom');
  expect(q('overview-back')!.textContent).toBe('homes.overview.back:Ground'); // one step out: the level
  expect(q('overview-levels')).toBeNull();
  expect(q('overview-neighbours')).toBeNull();
  await clickEl(q('overview-back'));
  expect(onStateChange).toHaveBeenLastCalledWith(LEVEL1);
  await clickEl(element.querySelector('[data-testid="overview-crumb-level"] button'));
  expect(onStateChange).toHaveBeenLastCalledWith(LEVEL1);
  await clickEl(element.querySelector('[data-testid="overview-crumb-home"] button'));
  expect(onStateChange).toHaveBeenLastCalledWith(OUT);
});

it('navigation bar: nothing above the starting stage of a one-level home (no out button, plain crumbs); the same bar in the embed (fill)', async () => {
  const oneLevel = { ...home([space('s-a', 'l1'), space('s-b', 'l1', { x: 6 })]), levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }] } as HomeDetail;
  await render(LEVEL1, oneLevel, { fill: true });
  expect(q('overview-back')).toBeNull();
  expect(element.querySelector('[data-testid="overview-crumbs"] button')).toBeNull();
  expect(crumbs()).toEqual(['homes.overview.home', '›Ground']);
  expect(q('overview-level-up')).toBeNull();
  expect(q('overview-nav')).not.toBeNull();
  // A room of that home: the level crumb and the out button still lead to the level.
  await rerender(ROOM_A, oneLevel);
  expect(q('overview-back')!.textContent).toBe('homes.overview.back:Ground');
  expect(element.querySelector('[data-testid="overview-crumb-home"] button')).toBeNull();
  expect(element.querySelector('[data-testid="overview-crumb-level"] button')).not.toBeNull();
});

it('navigation bar sits at the top of the canvas container, away from the room bar at the bottom, wraps, and its buttons are at least 44 px', async () => {
  await render(ROOM_A, home(), { onDesign: vi.fn(), onMenu: vi.fn() });
  const container = q('home-overview')!;
  const top = q('overview-top')!;
  expect(container.contains(top)).toBe(true);
  expect(top.className).toContain('top-0');
  expect(top.className).toContain('pointer-events-none'); // the canvas stays draggable around the bar
  expect(q('overview-nav')!.className).toContain('pointer-events-auto');
  expect(top.contains(q('overview-nav'))).toBe(true);
  expect(top.contains(q('overview-room-bar'))).toBe(false);
  expect(q('overview-room-bar')!.className).toContain('bottom-3');
  expect(element.querySelector('[data-testid="canvas"]')!.contains(q('overview-nav'))).toBe(false); // HTML over the canvas, not in the scene
  expect(q('overview-crumbs')!.className).toContain('flex-wrap');
  for (const b of q('overview-nav')!.querySelectorAll('button')) expect(b.className).toContain('min-h-11');
  await rerender(OUT);
  for (const b of q('overview-nav')!.querySelectorAll('button')) expect(b.className).toContain('min-h-11');
  await rerender(LEVEL1);
  for (const b of q('overview-nav')!.querySelectorAll('button')) expect(b.className).toContain('min-h-11');
});

it('with focusNav a change to the outside or a level focuses the bar (not the first render, not the room stage)', async () => {
  await render(OUT, home(), { focusNav: true });
  expect(document.activeElement).toBe(document.body);
  await rerender(LEVEL1);
  expect(document.activeElement).toBe(q('overview-nav'));
  (document.activeElement as HTMLElement).blur();
  await rerender(ROOM_A);
  expect(document.activeElement).toBe(document.body);
  await rerender(OUT);
  expect(document.activeElement).toBe(q('overview-nav'));
});

it('without focusNav (the embed) the bar never takes the focus', async () => {
  await render(OUT);
  await rerender(LEVEL1);
  expect(document.activeElement).toBe(document.body);
});

const hallSpace = (openings: unknown[] = []) => ({ ...space('s-hall', 'l1', { kind: 'STAIR_HALL', roomType: null }), room: { ...space('s-hall', 'l1').room, openings } });

it('P3-3f: a stair hall without any opening says so on its level and when it is the focused room, not outside or elsewhere', async () => {
  const h = home([hallSpace(), space('s-b', 'l1', { x: 6 })]);
  await render(OUT, h);
  expect(element.querySelector('[data-testid="overview-hall-note"]')).toBeNull();
  await rerender(LEVEL1, h);
  expect(element.querySelector('[data-testid="overview-hall-note"]')!.textContent).toBe('homes.overview.stairHallNoOpenings');
  await rerender({ stage: 'room', levelId: 'l1', spaceId: 's-hall' }, h);
  expect(element.querySelector('[data-testid="overview-hall-note"]')).not.toBeNull();
  await rerender({ stage: 'room', levelId: 'l1', spaceId: 's-b' }, h);
  expect(element.querySelector('[data-testid="overview-hall-note"]')).toBeNull();
});

it('P3-3f: a stair hall with an opening gets no note', async () => {
  const door = { id: 'o1', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5, swing: 'NONE' };
  await render(LEVEL1, home([hallSpace([door])]));
  expect(element.querySelector('[data-testid="overview-hall-note"]')).toBeNull();
});

type DrawnRoom = ReturnType<typeof homeDollhouseRooms>['rooms'][number];
const lastDrawn = () => seen.rooms[seen.rooms.length - 1] as DrawnRoom[];

it('P3-3f: two rooms 0.20 m apart draw one shared wall body with its own cap on the drawn level; the rooms skip their outer faces there', async () => {
  const h = home([space('s-a', 'l1'), space('s-b', 'l1', { x: 4.2 })]);
  await render(LEVEL1, h);
  const groups = () => [...element.querySelectorAll('group[name^="shared-wall-"]')].map((g) => g.getAttribute('name'));
  expect(groups()).toEqual(['shared-wall-s-a:1|s-b:3']);
  expect(names('shared-cap-')).toEqual(['shared-cap-s-a:1|s-b:3']);
  expect((element.querySelector('mesh[name="shared-cap-s-a:1|s-b:3"]') as unknown as { visible: boolean }).visible).toBe(true);
  // The rooms the view draws have no outer face and no cap over the shared interval (east wall of a, west wall of b), but their
  // other walls keep theirs; the same home without the shared walls has all of them.
  const [a, b] = lastDrawn();
  expect(a!.spaceId).toBe('s-a');
  expect(a!.parts.walls[1]!.outer.indices.length).toBe(0);
  expect(a!.parts.walls[1]!.cap.indices.length).toBe(0);
  expect(b!.parts.walls[3]!.outer.indices.length).toBe(0);
  expect(a!.parts.walls[0]!.outer.indices.length).toBeGreaterThan(0);
  expect(a!.parts.walls[0]!.cap.indices.length).toBeGreaterThan(0);
  const legacy = homeDollhouseRooms(h).rooms;
  expect(legacy[0]!.parts.walls[1]!.outer.indices.length).toBeGreaterThan(0);
  expect(legacy[1]!.parts.walls[3]!.outer.indices.length).toBeGreaterThan(0);
});

it('P3-3f: outside, the bodies are baked into the level\'s walls (no separate body meshes, more wall geometry than without them)', async () => {
  const h = home([space('s-a', 'l1'), space('s-b', 'l1', { x: 4.2 })]);
  await render(OUT, h);
  expect(element.querySelectorAll('group[name^="shared-wall-"]')).toHaveLength(0);
  const bake = seen.baked[seen.baked.length - 1]!;
  const [rooms, options] = bake.args as [DrawnRoom[], { bodies?: { id: string; levelId: string }[] }];
  expect(options.bodies!.map((b) => b.id)).toEqual(['s-a:1|s-b:3']);
  const levelWalls = (levels: unknown) => (levels as { levelId: string; walls: { indices: ArrayLike<number> } }[]).find((l) => l.levelId === 'l1')!.walls.indices.length;
  const without = levelWalls(bakeLevels(rooms));
  expect(levelWalls(bake.result)).toBeGreaterThan(without);
});

it('P3-3f: a shared body is cut at the taller of its two rooms\' cuts (the taller inner face must not stand above it)', () => {
  expect(bodyCutY(0.65, 1.2)).toBe(1.2);
  expect(bodyCutY(1.2, 0.65)).toBe(1.2);
  expect(bodyCutY(0.65, 2.6)).toBe(2.6); // the neighbour is uncut: so is the body
  expect(bodyCutY(0.65, undefined)).toBe(0.65);
  expect(bodyCutY(undefined, 1.2)).toBe(1.2);
  expect(bodyCutY(undefined, undefined)).toBeUndefined();
});

it('a stair draft does not invent a wall opening', async () => {
  const params = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 };
  const connection = { id: 'c1', kind: 'STAIR', spaceAId: 's-hall', spaceBId: 's-up', openingAId: null, openingBId: null, stale: false, params };
  const hall = { ...space('s-hall', 'l1', { kind: 'STAIR_HALL', roomType: null }), room: { ...space('s-hall', 'l1').room, floorPolygon: [[0, 0], [4.6, 0], [4.6, 3], [0, 3]], ceilingHeight: 5 } };
  const up = { ...space('s-up', 'l2'), room: { ...space('s-up', 'l2').room, floorPolygon: [[0, 0], [6, 0], [6, 3], [0, 3]] } };
  const saved = { ...home([hall, up]), connections: [] as unknown[] } as unknown as HomeDetail;
  const draft = { ...saved, connections: [connection] } as unknown as HomeDetail; // same id, updatedAt, spaces and levels
  const inferredOf = (rooms: DrawnRoom[]) => rooms.find((r) => r.spaceId === 's-hall')!.shared?.inferred ?? [];
  await render(LEVEL1, saved);
  expect(inferredOf(lastDrawn())).toEqual([]);
  await rerender(LEVEL1, draft);
  expect(inferredOf(lastDrawn())).toEqual([]);
  await rerender(LEVEL1, saved);
  expect(inferredOf(lastDrawn())).toEqual([]);
});

it('previews the named exterior level from walls, caps and keyboard focus, and clears it', async () => {
  await render(OUT);
  const move = async (selector: string) => act(async () => { element.querySelector(selector)!.dispatchEvent(new MouseEvent('pointermove', { bubbles: true })); });
  await move('mesh[name="level-walls-l2"]');
  expect(element.querySelector('[data-testid="overview-preview"]')?.textContent).toBe('First');
  expect(element.querySelector('[data-testid="overview-level-l2"]')?.getAttribute('data-preview')).toBe('true');
  await move('mesh[name="level-cap-l1"]');
  expect(element.querySelector('[data-testid="overview-preview"]')?.textContent).toBe('Ground');
  const button = element.querySelector<HTMLButtonElement>('[data-testid="overview-level-l2"]')!;
  await act(async () => { button.focus(); });
  expect(element.querySelector('[data-testid="overview-preview"]')?.textContent).toBe('First');
  await act(async () => { button.blur(); });
  expect(element.querySelector('[data-testid="overview-preview"]')).toBeNull();
  await move('mesh[name="level-walls-l1"]');
  await rerender(LEVEL1);
  expect(element.querySelector('[data-testid="overview-preview"]')).toBeNull();
});

it('composes exterior preview with dim and restores the material look', () => {
  const material = new MeshStandardMaterial({ color: '#dcdad5' });
  const mesh = new Mesh(new BoxGeometry(), material);
  const base = { dim: 0.25, alpha: 1, planes: null, order: 0, closing: 1 };
  look(mesh, base);
  const color = material.color.clone(), emissive = material.emissive.clone();
  look(mesh, { ...base, preview: true });
  expect(material.color.equals(color)).toBe(true);
  expect(material.emissive.equals(emissive)).toBe(false);
  look(mesh, base);
  expect(material.color.equals(color)).toBe(true);
  expect(material.emissive.equals(emissive)).toBe(true);
  mesh.geometry.dispose(); material.dispose();
});

it('clears the preview on ground, orbit start, and replacement home', async () => {
  await render(OUT);
  const move = async (selector: string) => act(async () => { element.querySelector(selector)!.dispatchEvent(new MouseEvent('pointermove', { bubbles: true })); });
  await move('mesh[name="level-walls-l1"]');
  await move('mesh[name="home-ground"]');
  expect(element.querySelector('[data-testid="overview-preview"]')).toBeNull();
  await move('mesh[name="level-walls-l1"]');
  await act(async () => { (ctl.props.onStart as () => void)(); });
  expect(element.querySelector('[data-testid="overview-preview"]')).toBeNull();
  await move('mesh[name="level-walls-l1"]');
  await rerender(OUT, home());
  expect(element.querySelector('[data-testid="overview-preview"]')).toBeNull();
});

it('does not preview touch movement and still selects a level on tap', async () => {
  await render(OUT);
  const wall = element.querySelector('mesh[name="level-walls-l2"]')!;
  const event = new MouseEvent('pointermove', { bubbles: true });
  Object.defineProperty(event, 'pointerType', { value: 'touch' });
  await act(async () => { wall.dispatchEvent(event); });
  expect(element.querySelector('[data-testid="overview-preview"]')).toBeNull();
  await click('mesh[name="level-walls-l2"]');
  expect(onStateChange).toHaveBeenCalledWith({ stage: 'level', levelId: 'l2', spaceId: null });
});

it('retains departing and arriving level rooms through an interrupted move', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  const h = home();
  await render(LEVEL1, h);
  await rerender({ stage: 'level', levelId: 'l2', spaceId: null }, h);
  expect(element.querySelector('mesh[name="floor-s-a"]')).not.toBeNull();
  expect(element.querySelector('mesh[name="floor-s-c"]')).not.toBeNull();
  await act(async () => { vi.advanceTimersByTime(150); });
  await rerender(LEVEL1, h);
  expect(element.querySelector('mesh[name="floor-s-a"]')).not.toBeNull();
  expect(element.querySelector('mesh[name="floor-s-c"]')).not.toBeNull();
  await act(async () => { vi.advanceTimersByTime(1000); });
  expect(element.querySelector('mesh[name="floor-s-a"]')).not.toBeNull();
  expect(element.querySelector('mesh[name="floor-s-c"]')).toBeNull();
});


it('suppresses exterior preview for the whole orbit gesture', async () => {
  await render(OUT);
  const move = async () => act(async () => { element.querySelector('mesh[name="level-walls-l1"]')!.dispatchEvent(new MouseEvent('pointermove', { bubbles: true })); });
  await act(async () => { (ctl.props.onStart as () => void)(); });
  await move();
  expect(element.querySelector('[data-testid="overview-preview"]')).toBeNull();
  await act(async () => { (ctl.props.onEnd as () => void)(); });
  await move();
  expect(element.querySelector('[data-testid="overview-preview"]')?.textContent).toBe('Ground');
});

// -- E22b: isolated selected level, cross-sections of lower storeys, fades ----------------------------------------------------------

/** True when any triangle of the mesh reaches into the y band (a wall that physically crosses the band). */
const crossesBand = (m: { positions: ArrayLike<number>; indices: ArrayLike<number> }, lo: number, hi: number): boolean => {
  for (let i = 0; i < m.indices.length; i += 3) {
    const ys = [0, 1, 2].map((k) => m.positions[m.indices[i + k]! * 3 + 1]!);
    if (Math.min(...ys) < hi - 1e-6 && Math.max(...ys) > lo + 1e-6) return true;
  }
  return false;
};

it('E22b: a lower storey is clipped to its cross-section at the chosen floor: a short room vanishes, a tall hall wall stays', () => {
  const tallHome = (hallHeight: number) => {
    const h = home([
      space('lo', 'l1', { x: 0 }, ), space('hall', 'l1', { x: 6 }), space('up', 'l2'),
    ]);
    (h.spaces.find((s) => s.id === 'hall')!.room as { ceilingHeight: number }).ceilingHeight = hallHeight;
    return h;
  };
  const probe = (h: HomeDetail) => {
    const rooms = homeDollhouseRooms(h).rooms;
    const t = stageTarget('level', overviewHomeFrom(rooms, h.levels), 'l2');
    const [lo, hi] = t.levels.l1!.clipBand!;
    const baked = bakeLevels(rooms).find((b) => b.levelId === 'l1')!;
    return { lo, hi, walls: baked.walls, slabs: baked.slabs };
  };
  const short = probe(tallHome(2.6));
  expect(short.lo).toBeCloseTo(3); // the chosen floor
  expect(short.hi).toBeCloseTo(3.65);
  expect(crossesBand(short.walls, short.lo, short.hi)).toBe(false); // nothing of the lower storey reaches the chosen floor
  expect(crossesBand(short.slabs, short.lo, short.hi)).toBe(false); // its floors are below the band
  const tall = probe(tallHome(4.97)); // 4.97 m stair hall
  expect(crossesBand(tall.walls, tall.lo, tall.hi)).toBe(true); // the hall wall physically crosses the chosen floor
  // ...and the same low cut applies there: the clip planes keep exactly [floor, floor + 0.65] of it.
  const planes = levelClipPlanes(new Map(), 'l1', [tall.lo, tall.hi], 0);
  const keep = (y: number) => planes.every((p) => p.distanceToPoint(new Vector3(0, y, 0)) >= 0);
  expect([keep(2.9), keep(3.0), keep(3.5), keep(3.7), keep(4.9)]).toEqual([false, true, true, false, false]);
});

it('E22b: outdoor slabs and closing parts follow their own fractions in look()', () => {
  const closing = meshOf();
  closing.mesh.userData.closing = true;
  const outdoor = meshOf();
  outdoor.mesh.userData.outdoor = true;
  look(closing.root, { ...opaqueLook, closing: 0, outdoor: 1 });
  look(outdoor.root, { ...opaqueLook, closing: 0, outdoor: 1 });
  expect(closing.mesh.visible).toBe(false);
  expect(outdoor.mesh.visible).toBe(true); // a balcony of the chosen storey stays while the roof shell goes
  look(outdoor.root, { ...opaqueLook, outdoor: 0.4 });
  expect(outdoor.material.opacity).toBeCloseTo(0.4);
  look(outdoor.root, { ...opaqueLook, outdoor: 0 });
  expect(outdoor.mesh.visible).toBe(false);
});

it('E22b: shell fractions mix per level and rails; a cap outside the band is not shown', async () => {
  const { shellLookOf, mixShell, inBand } = await import('./HomeOverview');
  const out = shellLookOf(targetOf(OUT)), level = shellLookOf(targetOf(LEVEL1));
  expect(out).toMatchObject({ closing: 1, rails: 1, outdoor: { l1: 1, l2: 1 } });
  expect(level).toMatchObject({ closing: 0, rails: 0, outdoor: { l1: 1, l2: 0 } });
  expect(mixShell(out, level, 0.25)).toMatchObject({ closing: 0.75, rails: 0.75, outdoor: { l1: 1, l2: 0.75 } });
  expect(inBand(3.3, [3, 3.65])).toBe(true);
  expect(inBand(0.65, [3, 3.65])).toBe(false);
  expect(inBand(0.65, undefined)).toBe(true);
});

it('E22b: the exterior preview does not resume while the orbit still coasts (damping tail), and does once the camera is still', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  await render(OUT);
  const move = async () => act(async () => { element.querySelector('mesh[name="level-walls-l1"]')!.dispatchEvent(new MouseEvent('pointermove', { bubbles: true })); });
  await act(async () => { (ctl.props.onStart as () => void)(); });
  await act(async () => { (ctl.props.onEnd as () => void)(); });
  await act(async () => { vi.advanceTimersByTime(40); (ctl.props.onChange as () => void)(); }); // inertia still emits change
  await move();
  expect(element.querySelector('[data-testid="overview-preview"]')).toBeNull();
  await act(async () => { vi.advanceTimersByTime(40); (ctl.props.onChange as () => void)(); });
  await move();
  expect(element.querySelector('[data-testid="overview-preview"]')).toBeNull();
  await act(async () => { vi.advanceTimersByTime(300); });
  await move();
  expect(element.querySelector('[data-testid="overview-preview"]')?.textContent).toBe('Ground');
});

it('E22b: the scene asks the engine for separated wall handrails and draws no room of another storey at the level stage', async () => {
  await render(LEVEL1);
  expect(seen.options.length).toBeGreaterThan(0);
  expect(seen.options.every((o) => (o as { separateWallHandrails?: boolean } | undefined)?.separateWallHandrails === true)).toBe(true);
  expect(element.querySelector('mesh[name="floor-s-c"]')).toBeNull(); // the upper storey's rooms are not drawn (nor pickable)
});

// P3-6q S3: the gallery guard follows its level's visibility like the stair's upper part.
{
  const rectOf = (w: number, d: number) => [[0, 0], [w, 0], [w, d], [0, d]];
  const roomAt = (id: string, levelId: string, w: number, d: number, x: number, ceilingHeight = 2.6) => space(id, levelId, { x, room: { ...space(id, levelId).room, floorPolygon: rectOf(w, d), ceilingHeight } });
  const gallery = () => ({
    ...home([roomAt('s-r', 'l1', 6, 4, 0, 5.6), roomAt('s-u', 'l2', 5, 4, -2.6), roomAt('s-b', 'l2', 4, 4, -6.6)]),
    levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 2.8, sortOrder: 1 }],
  }) as unknown as HomeDetail;
  const guardPart = () => element.querySelector('[name^="void-guard-"]')?.parentElement as unknown as { visible: boolean; position?: { y: number } } | null;
  const LEVEL2: OverviewState = { stage: 'level', levelId: 'l2', spaceId: null };

  it('P3-6q S3: a gallery void draws a guard mesh that shows with its (upper) level only and slides with it', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener: () => {}, removeEventListener: () => {} }));
    const h = gallery();
    await render(OUT, h);
    expect(element.querySelectorAll('[name^="void-guard-"]')).toHaveLength(1);
    expect(guardPart()!.visible).toBe(true); // the whole home: both levels show
    guardPart()!.position = { y: -1 };
    await rerender(LEVEL1, h);
    expect(guardPart()!.visible).toBe(false); // the upper floor slid away: no guard hanging in the air
    await rerender(LEVEL2, h);
    expect(guardPart()!.visible).toBe(true);
    expect(guardPart()!.position!.y).toBe(0);
  });

  it('P3-6q S3: leaving the upper level, the guard stays while its floor is still shown during the move and goes with it at the end', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    const h = gallery();
    await render(OUT, h);
    await rerender(LEVEL2, h);
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(guardPart()!.visible).toBe(true);
    await rerender(LEVEL1, h);
    await act(async () => { vi.advanceTimersByTime(16); }); // the first frame starts the clock
    await act(async () => { vi.advanceTimersByTime(100); });
    expect(guardPart()!.visible).toBe(true); // the move has begun: l2 is still shown, so is its guard (`tg.state` is already the target)
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(guardPart()!.visible).toBe(false);
  });

  it('P3-6q S3: Evim and a home without a gallery void draw no guard mesh', async () => {
    await render(OUT, evimFixture as unknown as HomeDetail);
    expect(element.querySelectorAll('[name^="void-guard-"]')).toHaveLength(0);
    await rerender(OUT, home());
    expect(element.querySelectorAll('[name^="void-guard-"]')).toHaveLength(0);
  });

  it('P3-6q S3: the view hands the engine the space voids it derived', async () => {
    await render(OUT, gallery());
    const last = seen.options.at(-1) as { voids?: { id: string }[] };
    expect(last.voids?.map((v) => v.id)).toEqual(['SPACE:s-r:l2']);
  });
}

// -- P3-3e-3 S3: furniture boxes ------------------------------------------------------------------------------------------------------

const sets = () => boxSets.built as BoxSet[];
const boxEl = (spaceId: string) => element.querySelector(`group[name="room-${spaceId}"] > primitive[name="home-boxes-${spaceId}"]`);
const allBoxEls = () => element.querySelectorAll('primitive[name^="home-boxes-"]');
const LEVEL2_S: OverviewState = { stage: 'level', levelId: 'l2', spaceId: null };
const reducedMotion = () => vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener: () => {}, removeEventListener: () => {} }));

it('S3: the level stage mounts one instanced mesh per room inside that room\'s group and the level group, count = the engine\'s', async () => {
  const h = home();
  await render(LEVEL1, h, { contents: contentsL1() });
  const expected = homeBoxes(overviewRooms(h), contentsL1()).rooms;
  expect(expected.map((r) => r.spaceId)).toEqual(['s-a', 's-b']);
  expect(sets()).toHaveLength(1);
  expect([...sets()[0]!.rooms.keys()]).toEqual(['s-a', 's-b']);
  for (const r of expected) {
    expect(boxEl(r.spaceId)).not.toBeNull();
    expect(sets()[0]!.rooms.get(r.spaceId)!.mesh.count).toBe(r.count);
  }
  expect(allBoxEls()).toHaveLength(2);
  expect(boxEl('s-a')!.closest('group[name="level-l1"]')).not.toBeNull(); // rides the level's slide and visibility
  expect(element.querySelector('primitive[name="home-boxes-s-c"]')).toBeNull(); // the other level is baked: no room group, no boxes
});

it('S3: the room stage mounts the same boxes (the other rooms dim, see below)', async () => {
  await render(ROOM_A, home(), { contents: contentsL1() });
  expect(allBoxEls()).toHaveLength(2);
});

it.each([
  ['the outside stage', OUT, contentsL1()],
  ['no contents yet', LEVEL1, undefined],
  ['a 404 (older API): null', LEVEL1, null],
  ['contents of a level that is not the chosen one', LEVEL1, contentsL2()],
  ['contents of a baked level', LEVEL2_S, contentsL1()],
])('S3: no boxes for %s, nothing is built and no alert is drawn', async (_name, state, contents) => {
  await render(state, home(), { contents });
  expect(allBoxEls()).toHaveLength(0);
  expect(sets()).toHaveLength(0);
  expect(element.querySelector('[role="alert"]')).toBeNull();
});

it('S3: a home without contents renders as before (the very same elements, no instanced mesh)', async () => {
  await render(LEVEL1);
  expect(allBoxEls()).toHaveLength(0);
  expect([...element.querySelectorAll('mesh[name^="floor-"]')].map((m) => m.getAttribute('name'))).toEqual(['floor-s-a', 'floor-s-b']);
});

it('S3: the boxes take no pointer: a click on one does nothing, a click on the floor still picks the room, raycast finds nothing', async () => {
  await render(LEVEL1, home(), { contents: contentsL1() });
  const el = boxEl('s-a')!;
  expect(Object.keys(propsOf(el)).filter((k) => /^on[A-Z]/.test(k))).toEqual([]); // no pointer handler of any kind
  await click('primitive[name="home-boxes-s-a"]');
  expect(onStateChange).not.toHaveBeenCalled();
  await click('mesh[name="floor-s-a"]');
  expect(onStateChange).toHaveBeenCalledExactlyOnceWith({ stage: 'room', levelId: 'l1', spaceId: 's-a' });
  const { mesh } = sets()[0]!.rooms.get('s-a')!;
  const hits = new Raycaster(new Vector3(2, 10, 1), new Vector3(0, -1, 0)).intersectObject(mesh, true);
  expect(hits).toEqual([]);
});

it('S3: the boxes follow the stage look: full at the level stage, the other rooms dim in the room stage, the stage fraction fades them out and removes them', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  const h = home();
  await render(LEVEL1, h, { contents: contentsL1() });
  const a = sets()[0]!.rooms.get('s-a')!, b = sets()[0]!.rooms.get('s-b')!;
  expect(a.mesh.visible).toBe(true);
  expect(a.material.opacity).toBe(1);
  expect(a.material.transparent).toBe(false);
  expect(a.material.color.r).toBeCloseTo(1);
  await rerender(ROOM_A, h);
  await act(async () => { vi.advanceTimersByTime(16); });
  await act(async () => { vi.advanceTimersByTime(1000); });
  expect(a.material.color.r).toBeCloseTo(1, 3); // the focused room keeps its colours
  expect(b.material.color.r).toBeCloseTo(0.55, 2); // OTHER_ROOM_DIM 0.45: the colour towards the background, as the walls
  expect(b.material.emissive.r).toBeGreaterThan(0);
  expect(sets()).toHaveLength(1); // a stage change within the level builds nothing
  // Leaving for the outside: halfway the boxes are translucent, still there; at the end the rooms are released and the boxes go.
  await rerender(OUT, h);
  await act(async () => { vi.advanceTimersByTime(16); });
  await act(async () => { vi.advanceTimersByTime(350); });
  expect(a.mesh.visible).toBe(true);
  expect(a.material.opacity).toBeGreaterThan(0.05);
  expect(a.material.opacity).toBeLessThan(0.95);
  expect(a.material.transparent).toBe(true);
  await act(async () => { vi.advanceTimersByTime(1500); });
  expect(allBoxEls()).toHaveLength(0);
});

it('S3: a level that slides away takes its boxes with it: they fade with the level mid-move and are gone once it is released', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  const h = home();
  await render(LEVEL2_S, h, { contents: contentsL2() }); // l2 chosen: its boxes are shown in full
  const c = sets()[0]!.rooms.get('s-c')!;
  expect(c.mesh.visible).toBe(true);
  expect(c.material.opacity).toBe(1);
  await rerender(LEVEL1, h); // l1 chosen: l2 slides up and fades out (the contents of l2 are still handed on)
  await act(async () => { vi.advanceTimersByTime(16); });
  await act(async () => { vi.advanceTimersByTime(350); });
  expect(allBoxEls()).toHaveLength(1);
  expect(c.material.opacity).toBeGreaterThan(0.02);
  expect(c.material.opacity).toBeLessThan(0.98);
  expect(c.material.transparent).toBe(true);
  await act(async () => { vi.advanceTimersByTime(1500); });
  expect(allBoxEls()).toHaveLength(0); // the level is released: no room group, no boxes (the set is disposed)
});

it('S3: a camera move, a stage change inside the level and back rebuild no instance buffer (same set, same arrays, same versions)', async () => {
  reducedMotion();
  const h = home();
  const contents = contentsL1();
  await render(LEVEL1, h, { contents });
  const set = sets()[0]!;
  const mesh = set.rooms.get('s-a')!.mesh;
  const [matrices, colours, mv, cv] = [mesh.instanceMatrix.array, mesh.instanceColor!.array, mesh.instanceMatrix.version, mesh.instanceColor!.version];
  await act(async () => { (ctl.props.onChange as () => void)(); });
  await rerender(ROOM_A, h);
  await act(async () => { (ctl.props.onChange as () => void)(); });
  await rerender(LEVEL1, h);
  expect(sets()).toHaveLength(1);
  expect(sets()[0]).toBe(set);
  expect(set.rooms.get('s-a')!.mesh).toBe(mesh);
  expect(mesh.instanceMatrix.array).toBe(matrices);
  expect(mesh.instanceColor!.array).toBe(colours);
  expect(mesh.instanceMatrix.version).toBe(mv);
  expect(mesh.instanceColor!.version).toBe(cv);
});

it('S3: meshes, materials and the shared unit box are disposed when the contents change and on unmount', async () => {
  const h = home();
  await render(LEVEL1, h, { contents: contentsL1() });
  const spiesOf = (set: BoxSet) => [...[...set.rooms.values()].flatMap((r) => [vi.spyOn(r.mesh, 'dispose'), vi.spyOn(r.material, 'dispose')]), vi.spyOn(set.geometry, 'dispose')];
  const first = spiesOf(sets()[0]!);
  extras = { contents: contentsL1() }; // equal data in a new object: the views rebuild (react-query keeps the identity on an unchanged answer)
  await rerender(LEVEL1, h);
  expect(sets()).toHaveLength(2);
  for (const spy of first) expect(spy).toHaveBeenCalledTimes(1);
  const second = spiesOf(sets()[1]!);
  for (const spy of second) expect(spy).not.toHaveBeenCalled();
  act(() => root!.unmount());
  root = undefined;
  for (const spy of second) expect(spy).toHaveBeenCalledTimes(1);
});

it('S3 look(): the `contents` fraction fades and hides the boxes, a room cut never slices them, a look without the fraction leaves them alone', () => {
  const h = home();
  const set = buildBoxSet(homeBoxes(overviewRooms(h), contentsL1()));
  const { mesh, material } = set.rooms.get('s-a')!;
  const wall = new MeshStandardMaterial();
  const root = new Group();
  root.add(mesh, new Mesh(new BoxGeometry(), wall));
  const band = [new Plane(new Vector3(0, 1, 0), 0), new Plane(new Vector3(0, -1, 0), 5)];
  const cut = new Plane(new Vector3(0, -1, 0), 0.65);
  look(root, { ...opaqueLook, planes: band, cut, contents: 1 });
  expect(material.clippingPlanes).toEqual(band); // the level band stays, the room's wall cut does not apply
  expect(wall.clippingPlanes).toEqual([...band, cut]); // a wall gets both
  look(root, { ...opaqueLook, alpha: 0.8, contents: 0.5 });
  expect(material.opacity).toBeCloseTo(0.4);
  expect(material.transparent).toBe(true);
  expect(mesh.visible).toBe(true);
  look(root, { ...opaqueLook, contents: 0 });
  expect(mesh.visible).toBe(false);
  look(root, { ...opaqueLook, contents: 1 });
  expect(mesh.visible).toBe(true);
  expect(material.opacity).toBe(1);
  // A look that carries no fraction (the baked levels, the shell) never touches them.
  look(root, { ...opaqueLook, alpha: 0.2, dim: 0.5 });
  expect(material.opacity).toBe(1);
  expect(wall.opacity).toBeCloseTo(0.2);
  look(root, { ...opaqueLook, dim: 0.45, contents: 1 });
  expect(material.color.r).toBeCloseTo(0.55);
  disposeAll(set);
  wall.dispose();
});
const disposeAll = (set: BoxSet) => { for (const r of set.rooms.values()) { r.mesh.dispose(); r.material.dispose(); } set.geometry.dispose(); };

// Review: the engine reports a floor cut that failed (`Dollhouse.floorCutFailures`: the floor is drawn closed); the view must say so.
it('a failed floor cut is said on the page, naming the room, at every stage', async () => {
  stairs.failures = [{ spaceId: 's-c', reason: 'clipping failed' }];
  await render(OUT);
  const note = () => element.querySelectorAll('[data-testid="overview-floor-cut-note"]');
  expect(note()).toHaveLength(1);
  expect(note()[0]!.textContent).toBe('homes.overview.floorCutFailed:s-c');
  await rerender(LEVEL1);
  expect(note()).toHaveLength(1);
  expect(console.warn).not.toHaveBeenCalled();
});

it('several failed rooms make ONE notice that names them', async () => {
  stairs.failures = [{ spaceId: 's-c', reason: 'x' }, { spaceId: 's-a', reason: 'y' }];
  await render(OUT);
  const notes = element.querySelectorAll('[data-testid="overview-floor-cut-note"]');
  expect(notes).toHaveLength(1);
  expect(notes[0]!.textContent).toBe('homes.overview.floorCutFailed:s-c, s-a');
});

it('no failed floor cut, no notice', async () => {
  await render(OUT);
  expect(element.querySelector('[data-testid="overview-floor-cut-note"]')).toBeNull();
  stairs.failures = [];
  await render(LEVEL1);
  expect(element.querySelector('[data-testid="overview-floor-cut-note"]')).toBeNull();
});
