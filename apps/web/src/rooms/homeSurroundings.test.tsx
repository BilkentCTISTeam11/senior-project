// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { AmbientLight, Color, DataTexture, DirectionalLight, Fog, Mesh, PerspectiveCamera, Raycaster, Scene, Vector3, type BufferGeometry, type InstancedMesh, type Material } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Engine from '@keyif/scene-engine';
import { surroundingsGroundOf, surroundingsInputFor, surroundingsLayout as realLayout, surroundingsStats, SURROUNDINGS_BUDGET, sunFromNorth } from '@keyif/scene-engine';
import type { HomeExterior } from '@keyif/scene-schema';
import HomeOverview from './HomeOverview';
import { applySurroundings, buildSurroundingsView, KEY_LIGHT_NAME, SurroundingsDress } from './homeSurroundings';
import type { HomeDetail } from './homes.api';
import type { OverviewState } from './overviewStage';
import evimFixture from '../../../../packages/scene-engine/src/__fixtures__/evimStairHome.json';

/**
 * P3-9 surroundings v1 on the web: the plot, neighbours, trees, sky, fog and sun at the OUTSIDE stage of the home overview, behind the same
 * `?exterior=1` flag as the skin. The canvas is the DOM mock of HomeOverview.skin.test.tsx (meshes are plain elements whose React props carry the
 * three objects); unlike there, `useThree` also hands out a real three.js Scene with the overview's three lights, so the scene state is observable.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const gl = vi.hoisted(() => ({ invalidate: vi.fn(), camera: undefined as unknown as PerspectiveCamera, scene: undefined as unknown as Scene, size: { width: 800, height: 600 } }));
const ctl = vi.hoisted(() => ({ api: undefined as undefined | { target: { x: number; y: number; z: number; set: (x: number, y: number, z: number) => void }; update: () => void }, props: {} as Record<string, unknown> }));
const eng = vi.hoisted(() => ({ envelopes: 0, layouts: 0, groundOf: 0 }));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof Engine>();
  return {
    ...actual,
    buildEnvelope: (...a: Parameters<typeof actual.buildEnvelope>) => { eng.envelopes++; return actual.buildEnvelope(...a); },
    surroundingsLayout: (...a: Parameters<typeof actual.surroundingsLayout>) => { eng.layouts++; return actual.surroundingsLayout(...a); },
    surroundingsGroundOf: (...a: Parameters<typeof actual.surroundingsGroundOf>) => { eng.groundOf++; return actual.surroundingsGroundOf(...a); },
  };
});
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}:${Object.values(o).join(',')}` : key), i18n: { resolvedLanguage: 'en' } }),
}));
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, frameloop }: { children: ReactNode; frameloop?: string }) => <div data-testid="canvas" data-frameloop={frameloop}>{children}</div>,
  useThree: (select: (s: unknown) => unknown) => select({ camera: gl.camera, invalidate: gl.invalidate, size: gl.size, scene: gl.scene }),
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
const home = (extra: Record<string, unknown> = {}) => ({
  id: 'h1', name: 'Home', customName: null, createdAt: '', updatedAt: '2026-11-10T00:00:00Z',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 3, sortOrder: 1 }],
  spaces: [space('s-a', 'l1'), space('s-b', 'l1', { x: 6 }), space('s-c', 'l2')], connections: [],
  ...extra,
}) as unknown as HomeDetail;
const EVIM = { ...(evimFixture as unknown as HomeDetail), id: 'h-evim', name: 'Evim', customName: null, createdAt: '', updatedAt: '2026-11-15T00:00:00Z' } as HomeDetail;

const OUT: OverviewState = { stage: 'out', levelId: null, spaceId: null };
const LEVEL1: OverviewState = { stage: 'level', levelId: 'l1', spaceId: null };
const ROOM: OverviewState = { stage: 'room', levelId: 'l1', spaceId: 's-a' };

let root: ReturnType<typeof createRoot> | undefined;
let element: HTMLElement;
const onStateChange = vi.fn();
let latest: { state: OverviewState; home: HomeDetail; extra: Record<string, unknown> };
const ui = () => <HomeOverview home={latest.home} state={latest.state} onStateChange={onStateChange} {...latest.extra} />;
async function render(state: OverviewState, h: HomeDetail = home(), extra: Record<string, unknown> = { skin: true }) {
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  latest = { state, home: h, extra };
  await act(async () => { root!.render(ui()); });
}
const rerender = async (patch: Partial<typeof latest>) => { latest = { ...latest, ...patch }; await act(async () => { root!.render(ui()); }); };
const propsOf = (el: Element) => (el as unknown as Record<string, Record<string, unknown> & { onClick?: (e: unknown) => void }>)[Object.keys(el).find((k) => k.startsWith('__reactProps'))!]!;
const group = () => element.querySelector('group[name="surroundings"]');
const meshes = () => [...element.querySelectorAll('group[name="surroundings"] > primitive')].map((el) => propsOf(el).object as Mesh | InstancedMesh);
const byName = (n: string) => meshes().find((m) => m.name === n);
const touch = (on: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: on && q.includes('hover: none'), addEventListener: () => {}, removeEventListener: () => {} }));
const keyLight = () => gl.scene.getObjectByName(KEY_LIGHT_NAME)!;
const KEY_AT = [6, 10, 4] as const;
const geos = () => meshes().map((m) => m.geometry as BufferGeometry);
const mats = () => meshes().map((m) => m.material as Material);

beforeEach(() => {
  ctl.api = undefined;
  gl.camera = new PerspectiveCamera();
  gl.scene = new Scene();
  const key = new DirectionalLight(0xffffff, 1.6);
  key.name = KEY_LIGHT_NAME;
  key.position.set(...KEY_AT);
  const fill = new DirectionalLight(0xffffff, 0.6);
  fill.name = 'fill';
  fill.position.set(-5, 6, -6);
  gl.scene.add(new AmbientLight(0xffffff, 0.9), key, fill);
  onStateChange.mockClear();
  eng.envelopes = 0; eng.layouts = 0; eng.groundOf = 0;
  window.history.replaceState({}, '', '/');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { act(() => root?.unmount()); root = undefined; element?.remove(); vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); window.history.replaceState({}, '', '/'); });

/** What the engine makes for a home, for comparison with what the view mounts. */
const engineLayout = (h: HomeDetail, lod: 'HIGH' | 'LOW', plot: HomeExterior['plot'] = undefined) => {
  const calls = eng.layouts; // the comparison layouts are not the view's: keep the counters honest
  const ground = surroundingsGroundOf(h as never, { wallThickness: h.outerWallThickness ?? null, northAngle: h.northAngle ?? null, floorAboveGround: 0 });
  const layout = realLayout(surroundingsInputFor(ground!, { homeId: h.id, plot: plot ?? null, floorAboveGround: 0, northAngle: h.northAngle ?? null, lod }));
  eng.layouts = calls;
  return layout;
};

describe('behind the ?exterior=1 flag, mounted only at the outside stage', () => {
  it('flag off: nothing is mounted, the scene is untouched and the engine is not asked for a layout or a ground', async () => {
    await render(OUT, home(), {});
    expect(group()).toBeNull();
    expect(gl.scene.background).toBeNull();
    expect(gl.scene.fog).toBeNull();
    expect([eng.layouts, eng.groundOf]).toEqual([0, 0]);
  });

  it('the flag in the page address turns it on without a prop', async () => {
    window.history.replaceState({}, '', '/?exterior=1');
    await render(OUT, home(), {});
    expect(group()).not.toBeNull();
    window.history.replaceState({}, '', '/?exterior=0');
    act(() => root!.unmount());
    gl.scene.background = null;
    await render(OUT, home(), {});
    expect(group()).toBeNull();
  });

  it('with the flag, at the outside stage: ground, boxes, roofs, trunks and crowns are mounted as instanced meshes; the layout is the engine\'s', async () => {
    await render(OUT);
    const layout = engineLayout(home(), 'HIGH');
    expect(layout.neighbours.length).toBeGreaterThan(0);
    expect(layout.trees.length).toBeGreaterThan(0);
    expect(byName('surroundings-ground')).toBeInstanceOf(Mesh);
    const inst = (n: string) => (byName(n) as InstancedMesh | undefined)?.count ?? 0;
    expect(inst('surroundings-neighbours')).toBe(layout.instances.neighbourBodies.length);
    expect(inst('surroundings-roofs')).toBe(layout.instances.neighbourRoofs.length);
    expect(inst('surroundings-trunks')).toBe(layout.instances.trunks.length);
    expect(inst('surroundings-crowns-conifer')).toBe(layout.instances.crowns[0].length);
    expect(inst('surroundings-crowns-broadleaf')).toBe(layout.instances.crowns[1].length);
    expect(inst('surroundings-trunks')).toBe(layout.trees.length);
    // the instance matrix of the first neighbour carries the engine's position
    const m = (byName('surroundings-neighbours') as InstancedMesh).instanceMatrix.array;
    expect([m[12], m[13], m[14]]).toEqual([...[layout.instances.neighbourBodies[0]!].map((i) => [Math.fround(i.x), Math.fround(i.y), Math.fround(i.z)])[0]!]);
    expect([eng.layouts, eng.envelopes]).toEqual([1, 1]); // one layout; the envelope is the skin's, not built a second time
  });

  it('is not mounted at the level stage or the room stage, with the flag', async () => {
    await render(LEVEL1);
    expect(group()).toBeNull();
    expect([gl.scene.background, gl.scene.fog]).toEqual([null, null]);
    act(() => root!.unmount());
    await render(ROOM);
    expect(group()).toBeNull();
    expect([gl.scene.background, gl.scene.fog]).toEqual([null, null]);
  });

  it('style NONE draws nothing and touches nothing', async () => {
    await render(OUT, home({ exterior: { v: 1, plot: { style: 'NONE', seed: 1 } } satisfies HomeExterior }));
    expect(group()).toBeNull();
    expect([gl.scene.background, gl.scene.fog]).toEqual([null, null]);
  });

  it('a home with no drawable room has no surroundings and no error', async () => {
    await render(OUT, home({ spaces: [] }));
    expect(group()).toBeNull();
  });
});

describe('sky, fog and the sun are set on the scene while the outside stage shows and put back after', () => {
  it('sets a gradient background, a fog clear of the home and leaves the ambient and fill lights and the key light\'s intensity alone; no north angle: the key light stays where it was', async () => {
    await render(OUT);
    expect(gl.scene.background).toBeInstanceOf(DataTexture);
    expect(gl.scene.fog).toBeInstanceOf(Fog);
    const layout = engineLayout(home(), 'HIGH');
    expect((gl.scene.fog as Fog).near).toBe(layout.fog.near);
    expect((gl.scene.fog as Fog).far).toBe(layout.fog.far);
    expect((gl.scene.fog as Fog).near).toBeGreaterThanOrEqual(60);
    expect(keyLight().position.toArray()).toEqual([...KEY_AT]);
    expect((keyLight() as DirectionalLight).intensity).toBe(1.6);
    expect((gl.scene.getObjectByName('fill') as DirectionalLight).intensity).toBe(0.6);
    expect(gl.scene.children.filter((c) => c.type.endsWith('Light'))).toHaveLength(3); // no light was added
    // the sky is a top-to-horizon gradient: the first (bottom) row is the horizon colour, the last (top) the zenith
    const d = (gl.scene.background as DataTexture).image.data as Uint8Array;
    expect([d[0], d[1], d[2]]).toEqual(layout.sky.horizon.map((c) => Math.round(c * 255)));
    expect([d[d.length - 4], d[d.length - 3], d[d.length - 2]]).toEqual(layout.sky.top.map((c) => Math.round(c * 255)));
  });

  it('with a north angle the key light points along the generic sun at its old distance; the worked example (north +90 degrees) puts the light on +x', async () => {
    await render(OUT, home({ northAngle: Math.PI / 2 }));
    const sun = sunFromNorth(Math.PI / 2)!;
    const reach = new Vector3(...KEY_AT).length();
    const p = keyLight().position;
    expect(p.length()).toBeCloseTo(reach, 6);
    expect(p.x).toBeCloseTo(sun.direction[0] * reach, 6);
    expect(p.y).toBeCloseTo(sun.direction[1] * reach, 6);
    expect(Math.abs(p.z)).toBeLessThan(1e-6);
    expect(p.x).toBeGreaterThan(0);
  });

  it('leaving the outside stage fades the city away, then removes it and restores the scene exactly', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    const before = { background: new Color('#abcdef'), fog: new Fog('#123456', 5, 50) };
    gl.scene.background = before.background;
    gl.scene.fog = before.fog;
    await render(OUT, home({ northAngle: 0.7 }));
    expect(gl.scene.background).not.toBe(before.background);
    expect(group()).not.toBeNull();
    await rerender({ state: LEVEL1 });
    expect(group()).not.toBeNull(); // still fading: the city does not pop out
    await act(async () => { vi.advanceTimersByTime(80); });
    expect(group()).not.toBeNull();
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(group()).toBeNull();
    expect(gl.scene.background).toBe(before.background);
    expect(gl.scene.fog).toBe(before.fog);
    expect(keyLight().position.toArray()).toEqual([...KEY_AT]);
  });

  it('the way back from the level stage mounts it again without rebuilding the layout or the meshes', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    await render(OUT);
    const first = meshes();
    await rerender({ state: LEVEL1 });
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(group()).toBeNull();
    await rerender({ state: OUT });
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(group()).not.toBeNull();
    expect(meshes()).toEqual(first); // the very same objects
    expect(eng.layouts).toBe(1);
    expect(gl.scene.fog).toBeInstanceOf(Fog);
  });

  it('unmounting the overview at the outside stage restores the scene too', async () => {
    gl.scene.background = null;
    await render(OUT);
    expect(gl.scene.fog).not.toBeNull();
    act(() => root!.unmount());
    root = undefined;
    expect([gl.scene.background, gl.scene.fog]).toEqual([null, null]);
  });

  it('SurroundingsDress: closing 0 puts everything back, closing 0.5 mixes the page colour and the sky, the key light is the only light it moves; no scene is a no-op', () => {
    const layout = engineLayout(home({ northAngle: 1 }), 'HIGH');
    const key = new DirectionalLight();
    key.name = KEY_LIGHT_NAME;
    key.position.set(...KEY_AT);
    const scene = new Scene();
    scene.add(key);
    const dress = new SurroundingsDress(scene, layout);
    dress.apply(0);
    expect([scene.background, scene.fog]).toEqual([null, null]);
    dress.apply(0.5);
    const half = Uint8Array.from((scene.background as DataTexture).image.data as Uint8Array);
    dress.apply(1);
    const full = Uint8Array.from((scene.background as DataTexture).image.data as Uint8Array);
    const page = [0xf7, 0xf4, 0xef];
    const sky = layout.sky.top.map((c) => Math.round(c * 255));
    // top row: halfway between the page colour and the zenith
    for (let k = 0; k < 3; k++) expect(half[half.length - 4 + k]).toBeCloseTo((page[k]! + sky[k]!) / 2, -0.5);
    expect([full[full.length - 4], full[full.length - 3], full[full.length - 2]]).toEqual(sky);
    expect(key.position.toArray()).not.toEqual([...KEY_AT]);
    dress.apply(0);
    expect([scene.background, scene.fog]).toEqual([null, null]);
    expect(key.position.toArray()).toEqual([...KEY_AT]);
    dress.dispose();
    expect(() => { const none = new SurroundingsDress(undefined, layout); none.apply(1); none.apply(0); none.dispose(); }).not.toThrow();
  });
});

describe('no pointer handlers: taps and drags go through to the home', () => {
  it('no surroundings element has a handler, no object can be hit by a ray, and a tap on the skin still enters the level', async () => {
    await render(OUT);
    const els = [group(), ...element.querySelectorAll('group[name="surroundings"] > primitive')];
    expect(els.length).toBeGreaterThan(3);
    for (const el of els) expect(Object.keys(propsOf(el!)).filter((k) => /^on[A-Z]/.test(k))).toEqual([]);
    const ray = new Raycaster(new Vector3(0, 100, 0), new Vector3(0, -1, 0));
    for (const m of meshes()) {
      m.updateMatrixWorld();
      expect(ray.intersectObject(m, false), m.name).toEqual([]);
    }
    const skin = element.querySelector('mesh[name^="level-skin-"]')!;
    const stopPropagation = vi.fn();
    await act(async () => { propsOf(skin).onClick!({ delta: 0, stopPropagation }); });
    expect(onStateChange).toHaveBeenLastCalledWith({ stage: 'level', levelId: expect.any(String), spaceId: null });
    expect(stopPropagation).toHaveBeenCalled();
  });
});

describe('built once, never on a camera move, disposed', () => {
  it('a camera move, a re-render with a new copy of the home and a roof change rebuild nothing; a plot seed or style does', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    await render(OUT);
    const first = meshes();
    expect(eng.layouts).toBe(1);
    for (let i = 0; i < 5; i++) await act(async () => { (ctl.props.onChange as () => void)(); });
    await rerender({ home: { ...home(), updatedAt: '2026-11-11T00:00:00Z' } as HomeDetail });
    await rerender({ extra: { skin: true, exterior: { v: 1, roof: { type: 'FLAT', scope: 'TOP' } } satisfies HomeExterior } });
    expect(eng.layouts).toBe(1);
    expect(meshes()).toEqual(first);
    await rerender({ extra: { skin: true, exterior: { v: 1, plot: { style: 'SUBURB', seed: 99 } } satisfies HomeExterior } });
    expect(eng.layouts).toBe(2);
    expect(meshes()).not.toEqual(first);
    await rerender({ extra: { skin: true, exterior: { v: 1, plot: { style: 'CITY', seed: 99 } } satisfies HomeExterior } });
    expect(eng.layouts).toBe(3);
    // the same plot as a new object is the same key
    await rerender({ extra: { skin: true, exterior: { v: 1, plot: { style: 'CITY', seed: 99 } } satisfies HomeExterior } });
    expect(eng.layouts).toBe(3);
  });

  it('a new north angle rebuilds the layout (only the sun changes) but a floor height moves the ground', async () => {
    await render(OUT);
    await rerender({ home: home({ northAngle: 0.4, updatedAt: '2026-11-12T00:00:00Z' }) });
    expect(eng.layouts).toBe(2);
    expect(keyLight().position.toArray()).not.toEqual([...KEY_AT]);
    await rerender({ extra: { skin: true, exterior: { v: 1, ground: { floorAboveGround: 6 } } satisfies HomeExterior } });
    expect(eng.layouts).toBe(3);
  });

  it('disposes the geometries and materials when the view is replaced and when the overview unmounts', async () => {
    await render(OUT);
    const g1 = geos(), m1 = mats();
    const gs = g1.map((g) => vi.spyOn(g, 'dispose')), ms = m1.map((m) => vi.spyOn(m, 'dispose'));
    expect(gs.length).toBeGreaterThan(3);
    await rerender({ extra: { skin: true, exterior: { v: 1, plot: { style: 'VILLAGE', seed: 5 } } satisfies HomeExterior } });
    expect(gs.every((s) => s.mock.calls.length >= 1)).toBe(true);
    expect(ms.every((s) => s.mock.calls.length >= 1)).toBe(true);
    const g2 = geos(), m2 = mats();
    const gs2 = g2.map((g) => vi.spyOn(g, 'dispose')), ms2 = m2.map((m) => vi.spyOn(m, 'dispose'));
    act(() => root!.unmount());
    root = undefined;
    expect(gs2.every((s) => s.mock.calls.length >= 1)).toBe(true);
    expect(ms2.every((s) => s.mock.calls.length >= 1)).toBe(true);
  });
});

describe('LOW on touch and in the embed, HIGH on the desktop; budgets', () => {
  const layoutOf = () => ({ trees: byName('surroundings-trunks') ? (byName('surroundings-trunks') as InstancedMesh).count : 0, neighbours: byName('surroundings-neighbours') ? (byName('surroundings-neighbours') as InstancedMesh).count : 0 });

  it('desktop is HIGH, a touch device and the embed prop are LOW, and LOW draws fewer triangles and stays inside the touch budget', async () => {
    touch(false);
    await render(OUT, EVIM);
    const high = layoutOf();
    const hi = engineLayout(EVIM, 'HIGH');
    expect(high).toEqual({ trees: hi.trees.length, neighbours: hi.neighbours.length });
    act(() => root!.unmount());
    gl.scene = new Scene();
    touch(true);
    await render(OUT, EVIM);
    const low = layoutOf();
    const lo = engineLayout(EVIM, 'LOW');
    expect(low).toEqual({ trees: lo.trees.length, neighbours: lo.neighbours.length });
    expect(low.trees).toBeLessThanOrEqual(SURROUNDINGS_BUDGET.LOW.trees);
    expect(low.neighbours).toBeLessThanOrEqual(SURROUNDINGS_BUDGET.LOW.neighbours);
    expect(surroundingsStats(lo).triangles).toBeLessThan(surroundingsStats(hi).triangles);
    act(() => root!.unmount());
    gl.scene = new Scene();
    touch(false);
    await render(OUT, EVIM, { skin: true, lowDetail: true });
    expect(layoutOf()).toEqual(low);
  });

  it('the triangles and draw calls of the mounted meshes equal the engine\'s statistics, inside the budget (Evim, both LODs)', () => {
    for (const lod of ['LOW', 'HIGH'] as const) {
      const layout = engineLayout(EVIM, lod);
      const view = buildSurroundingsView(layout)!;
      const triangles = view.parts.reduce((n, p) => n + ((p.object.geometry.index?.count ?? 0) / 3) * ((p.object as InstancedMesh).count ?? 1), 0);
      expect(triangles + 2).toBe(view.stats.triangles); // + the sky background quad
      expect(view.parts.length + 1).toBe(view.stats.drawCalls); // + the sky background
      expect(view.stats.drawCalls).toBeLessThanOrEqual(SURROUNDINGS_BUDGET[lod].drawCalls);
      expect(view.stats.triangles).toBeLessThanOrEqual(SURROUNDINGS_BUDGET[lod].triangles);
      view.dispose();
    }
    expect(buildSurroundingsView(realLayout({ homeId: 'x', outline: [], groundY: 0, homeHeight: 5, lod: 'LOW' }))).toBeNull();
  });
});

describe('fading with the stage', () => {
  it('applySurroundings does nothing on anything that is not a mounted layer', () => {
    expect(() => applySurroundings(undefined, 0.5)).not.toThrow();
    expect(() => applySurroundings(null, 0.5)).not.toThrow();
    expect(() => applySurroundings({}, 0.5)).not.toThrow();
  });

  it('the view\'s materials are translucent and not depth-writing while fading, opaque at 1', () => {
    const view = buildSurroundingsView(engineLayout(home(), 'LOW'))!;
    view.setOpacity(0.4);
    for (const m of view.materials) { expect(m.transparent).toBe(true); expect(m.opacity).toBeCloseTo(0.4); expect(m.depthWrite).toBe(false); }
    view.setOpacity(1);
    for (const m of view.materials) { expect(m.transparent).toBe(false); expect(m.opacity).toBe(1); expect(m.depthWrite).toBe(true); }
    view.dispose();
  });

  it('a stage move to the outside fades the city in: translucent in the middle, opaque and depth-writing when it has settled', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    await render(LEVEL1);
    expect(group()).toBeNull();
    await rerender({ state: OUT });
    expect(group()).not.toBeNull();
    await act(async () => { vi.advanceTimersByTime(60); });
    expect(mats().some((m) => m.transparent && m.opacity < 1 && !m.depthWrite)).toBe(true);
    await act(async () => { vi.advanceTimersByTime(1500); });
    for (const m of mats()) { expect(m.transparent).toBe(false); expect(m.opacity).toBe(1); expect(m.depthWrite).toBe(true); }
  });
});
