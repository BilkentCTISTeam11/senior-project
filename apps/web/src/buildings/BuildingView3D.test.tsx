// @vitest-environment jsdom
// P3-8a Rev 3 slice R3-6: the 3D building view in the DOM stand-in harness of HomeDollhouse.test.tsx (the R3F Canvas renders its
// children as plain DOM elements; the real three geometries, ranges and highlight run unmocked).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { useEffect, useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { BufferGeometry, Material, PerspectiveCamera, Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as engine from '@keyif/scene-engine';
import type * as Client from '../api/client';
import { testI18n } from '../test-i18n';
import * as geometry from './buildingGeometry';
import { massingToEngine, massingBounds, unitFlyFrame } from './buildingScene';
import { bodyOfSynthetic, smallBody, unitRow } from './buildingView3dKit';
import BuildingView3D from './BuildingView3D';
import type { BuildingLevel, MassingBody } from './buildings.api';
import type { BuildingExteriorScene } from './buildingExteriorModel';
import type * as Skin from './buildingSkin';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({ calls: [] as string[], handler: (_path: string): unknown => undefined }));
vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof Client>();
  return {
    ...actual,
    api: async (path: string) => {
      api.calls.push(path);
      const r = await api.handler(path);
      if (r instanceof Error) throw r;
      return structuredClone(r); // a fresh object per call, like a real response body
    },
  };
});

const three = vi.hoisted(() => ({
  fail: false,
  invalidate: vi.fn(),
  camera: undefined as unknown as PerspectiveCamera,
  canvas: {} as { frameloop?: string; onPointerMissed?: (e: unknown) => void; onCreated?: (s: unknown) => void; camera?: unknown },
}));
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, ...props }: { children: ReactNode; frameloop?: string; onPointerMissed?: (e: unknown) => void; onCreated?: (s: unknown) => void; camera?: unknown }) => {
    three.canvas = props;
    if (three.fail) throw new Error('WebGL unavailable');
    return <div data-testid="canvas" data-frameloop={props.frameloop}>{children}</div>;
  },
  useThree: (select: (s: unknown) => unknown) => select({ camera: three.camera, invalidate: three.invalidate, gl: { info: { render: { calls: 0, triangles: 0 } } }, size: { width: 800, height: 600 } }),
  useFrame: () => {},
}));
const ctl = vi.hoisted(() => ({ props: {} as Record<string, unknown>, api: undefined as undefined | { target: Vector3; update: () => void } }));
vi.mock('@react-three/drei', async () => {
  const React = await import('react');
  const { Vector3: V3 } = await import('three');
  return {
    OrbitControls: React.forwardRef((props: Record<string, unknown>, ref) => {
      // The test mock records the latest props and keeps one controls api across renders on purpose.
      // eslint-disable-next-line react-hooks/immutability
      ctl.props = props;
      ctl.api ??= { target: new V3(), update: () => {} };
      React.useImperativeHandle(ref, () => ctl.api!);
      return null;
    }),
  };
});
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof engine>();
  return { ...actual, buildingMassing: vi.fn(actual.buildingMassing), buildingMeshes: vi.fn(actual.buildingMeshes) };
});
const skinForce = vi.hoisted(() => ({ on: false }));
vi.mock('./buildingSkin', async (importOriginal) => {
  const actual = await importOriginal<typeof Skin>();
  // The exterior skin needs a facade body; the marking tests only need the view to count as "outside" (status on, no skin parts to draw).
  return { ...actual, useBuildingSkin: (...a: Parameters<typeof actual.useBuildingSkin>) => (skinForce.on ? { skin: null, status: 'on' as const } : actual.useBuildingSkin(...a)) };
});
vi.mock('./buildingGeometry', async (importOriginal) => {
  const actual = await importOriginal<typeof geometry>();
  return { ...actual, levelGeometries: vi.fn(actual.levelGeometries), disposeLevelGeometries: vi.fn(actual.disposeLevelGeometries) };
});

const levels: BuildingLevel[] = [
  { id: 'L0', name: 'Zemin', kind: 'GROUND', sortOrder: 0, elevation: 0 },
  { id: 'L1', name: '1. Kat', kind: 'NORMAL', sortOrder: 1, elevation: 3 },
  { id: 'L2', name: '2. Kat', kind: 'NORMAL', sortOrder: 2, elevation: 6 },
];

let setExterior: ((e: BuildingExteriorScene | undefined) => void) | undefined;
/** The host of the view: its state stands in for the card's marking flag (a state change re-renders the view and its canvas children). */
function ExteriorHarness({ base, north }: { base: BuildingExteriorScene | undefined; north: number | null }) {
  const [exterior, set] = useState(base);
  useEffect(() => { setExterior = set; }, [set]);
  return <BuildingView3D buildingId="b1" levels={levels} northAngle={north} exterior={exterior} />;
}
let root: ReturnType<typeof createRoot> | undefined;
let element: HTMLElement;
let client: QueryClient;
let router: ReturnType<typeof createMemoryRouter>;
async function render(body: MassingBody | Error | (() => unknown), opts: { north?: number | null; entry?: string; exterior?: BuildingExteriorScene } = {}) {
  api.handler = (path) => (path === '/buildings/b1/massing' ? (typeof body === 'function' ? body() : body) : undefined);
  const i18n = await testI18n('tr');
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  router = createMemoryRouter(
    [
      { path: '/', element: <ExteriorHarness base={opts.exterior} north={opts.north ?? null} /> },
      { path: '/homes/:id', element: <p data-testid="home-page">home</p> },
    ],
    { initialEntries: [opts.entry ?? '/'] },
  );
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await act(async () => { root!.render(<QueryClientProvider client={client}><I18nextProvider i18n={i18n}><RouterProvider router={router} /></I18nextProvider></QueryClientProvider>); });
  await settle();
}
const settle = async (n = 4) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

beforeEach(() => {
  api.calls.length = 0;
  three.fail = false;
  three.camera = new PerspectiveCamera();
  three.camera.position.set(30, 25, 30);
  three.canvas = {};
  ctl.api = undefined;
  ctl.props = {};
  vi.mocked(engine.buildingMeshes).mockClear();
  vi.mocked(engine.buildingMassing).mockClear();
  vi.mocked(geometry.levelGeometries).mockClear();
  vi.mocked(geometry.disposeLevelGeometries).mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  element?.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const q = (sel: string) => element.querySelector(sel);
const qa = (sel: string) => [...element.querySelectorAll(sel)];
const unitMeshes = () => qa('mesh[name^="level-units-"]').map((m) => m.getAttribute('name'));
/** Calls the React handler of a stand-in element with an R3F-shaped event (the synthetic DOM click has no faceIndex). */
async function fire(el: Element, handler: string, event: Record<string, unknown>) {
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps$'))!;
  const props = (el as unknown as Record<string, Record<string, (e: unknown) => void>>)[key]!;
  await act(async () => { props[handler]!({ delta: 0, stopPropagation() {}, ...event }); });
}
/** Face index of the first triangle of a unit on a level, from the real range table the view built. */
const faceOf = (levelIndex: number, homeId: string): number => {
  const geos = vi.mocked(geometry.levelGeometries).mock.results.at(-1)!.value as ReturnType<typeof geometry.levelGeometries>;
  const r = geos[levelIndex]!.ranges.find((x) => x.homeId === homeId)!;
  return r.triStart + 1;
};
const card = () => q('[data-testid="unit-card"]');
const clickChip = async (label: string) => {
  const b = qa('button').find((x) => x.textContent === label) as HTMLButtonElement;
  if (!b) throw new Error(`no button ${label}`);
  await act(async () => { b.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
};

describe('entrance marking', () => {
  const scene = (marking: boolean, onMark: BuildingExteriorScene['onMark']): BuildingExteriorScene => ({ buildingId: 'b1', model: null, loading: false, plot: null, marking, onMark });
  const reactProps = (el: Element) => (el as unknown as Record<string, Record<string, (e: unknown) => void>>)[Object.keys(el).find((k) => k.startsWith('__reactProps$'))!]!;
  beforeEach(() => { skinForce.on = true; });
  afterEach(() => { skinForce.on = false; });

  it('marking is only armed (attribute and hint) once R3F has built its root: before onCreated the canvas has no pointer handlers and a click is lost', async () => {
    await render(smallBody(), { exterior: scene(true, vi.fn()) });
    expect(q('[data-testid="building-3d"]')!.getAttribute('data-marking')).toBe('0');
    expect(q('[data-testid="building-exterior-marking"]')).toBeNull();
    act(() => { three.canvas.onCreated!({ gl: { domElement: document.createElement('canvas') } }); });
    expect(q('[data-testid="building-3d"]')!.getAttribute('data-marking')).toBe('1');
  });

  it('a click lands as the entrance when the click handlers still hold the previous render (the canvas tree commits after the page)', async () => {
    const onMark = vi.fn();
    await render(smallBody(), { exterior: scene(false, onMark) });
    // R3F renders its tree in its own root: a pointer-down right after "Girişi işaretle" is still served by the handlers of the render before the flag changed.
    const stale = reactProps(q('mesh[name="level-units-L0"]')!);
    const staleGround = reactProps(q('mesh[name="ground"]')!);
    act(() => { three.canvas.onCreated!({ gl: { domElement: document.createElement('canvas') } }); });
    await act(async () => { setExterior!(scene(true, onMark)); });
    expect(q('[data-testid="building-3d"]')!.getAttribute('data-marking')).toBe('1');
    await act(async () => { stale.onClick!({ delta: 0, stopPropagation() {}, faceIndex: faceOf(0, 'H1'), point: { x: 3, z: 4 } }); });
    expect(onMark).toHaveBeenCalledExactlyOnceWith({ x: 3, z: 4 });
    expect(card()).toBeNull();
    // The ground handler of the same stale render answers too (a click beside the building).
    onMark.mockClear();
    await act(async () => { staleGround.onClick?.({ delta: 0, stopPropagation() {}, point: { x: -2, z: 9 } }); });
    expect(onMark).toHaveBeenCalledExactlyOnceWith({ x: -2, z: 9 });
  });

  it('without marking a click still picks the unit, and a drag is no mark', async () => {
    const onMark = vi.fn();
    await render(smallBody(), { exterior: scene(false, onMark) });
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: faceOf(0, 'H1'), point: { x: 1, z: 1 } });
    expect(onMark).not.toHaveBeenCalled();
    expect(card()).not.toBeNull();
    await act(async () => { setExterior!(scene(true, onMark)); });
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: faceOf(0, 'H1'), point: { x: 1, z: 1 }, delta: 12 });
    expect(onMark).not.toHaveBeenCalled();
  });
});

describe('states', () => {
  it('loading, then the scene', async () => {
    await render(() => new Promise(() => {}));
    expect(element.textContent).toContain('Yükleniyor');
    expect(q('[data-testid="canvas"]')).toBeNull();
  });

  it('an error shows an alert with a retry that asks the API again', async () => {
    await render(new Error('boom'));
    const alert = q('[role="alert"]')!;
    expect(alert.textContent).toContain('3B görünüm yüklenemedi');
    expect(q('[data-testid="canvas"]')).toBeNull();
    api.handler = () => smallBody();
    const before = api.calls.length;
    await clickChip('Tekrar dene');
    await settle();
    expect(api.calls.length).toBeGreaterThan(before);
    expect(q('[data-testid="canvas"]')).not.toBeNull();
  });

  it('no placed unit: the empty state says so and no canvas is made', async () => {
    await render({ levels: smallBody().levels, units: [] });
    expect(element.textContent).toContain('Yerleşmiş bağımsız bölüm yok');
    expect(q('[data-testid="canvas"]')).toBeNull();
  });

  it('units without a drawable level count as empty too (zero prisms, not zero units)', async () => {
    await render({ levels: smallBody().levels, units: [unitRow('H9', { levels: [] })] });
    expect(element.textContent).toContain('Yerleşmiş bağımsız bölüm yok');
    expect(q('[data-testid="canvas"]')).toBeNull();
  });

  it('shows the unavailable message when WebGL cannot start, and when the context is lost', async () => {
    three.fail = true;
    await render(smallBody());
    expect(q('[data-testid="building-3d-unavailable"]')!.textContent).toContain('açılamadı');
    expect(q('[data-testid="canvas"]')).toBeNull();
    act(() => root!.unmount());
    element.remove();
    three.fail = false;
    await render(smallBody());
    const canvasEl = document.createElement('canvas');
    act(() => { three.canvas.onCreated!({ gl: { domElement: canvasEl } }); });
    await act(async () => { canvasEl.dispatchEvent(new Event('webglcontextlost')); });
    expect(q('[data-testid="building-3d-unavailable"]')).not.toBeNull();
  });
});

describe('the scene', () => {
  it('draws one units mesh, one slab and one edge line per level plus the ground, on a demand frame loop', async () => {
    await render(smallBody());
    expect(q('[data-testid="canvas"]')!.getAttribute('data-frameloop')).toBe('demand');
    for (const id of ['L0', 'L1', 'L2']) {
      expect(qa(`mesh[name="level-units-${id}"]`)).toHaveLength(1);
      expect(qa(`mesh[name="level-slab-${id}"]`)).toHaveLength(1);
      expect(qa(`lineSegments[name="level-edges-${id}"]`)).toHaveLength(1);
    }
    expect(qa('mesh[name="ground"]')).toHaveLength(1);
    expect(qa('mesh[name="north-arrow"]')).toHaveLength(0); // no north angle set
    expect(qa('mesh,lineSegments')).toHaveLength(3 * 3 + 1);
    expect(q('[data-testid="building-3d"]')!.getAttribute('aria-label')).toContain('4');
    expect(element.textContent).toContain('Yaklaşık yerleşim');
  });

  it('the synthetic 50 x 8 building stays within 3 draws per level + ground + north arrow = 26 draws', async () => {
    await render(bodyOfSynthetic(engine.syntheticBuilding(50, 8), 0.37), { north: 0.5 });
    expect(qa('mesh,lineSegments').length).toBeLessThanOrEqual(26);
    expect(qa('mesh[name="north-arrow"]')).toHaveLength(1);
    const perLevel = qa('mesh[name^="level-"],lineSegments[name^="level-"]').length;
    expect(perLevel).toBe(24);
    const meshes = vi.mocked(engine.buildingMeshes).mock.results[0]!.value as engine.BuildingMeshes;
    expect(meshes.stats.triangles).toBeLessThanOrEqual(90_000);
    expect(meshes.stats.meshes).toBeLessThanOrEqual(24);
  });

  it('the north arrow is drawn only when the building has a north angle', async () => {
    await render(smallBody(), { north: Math.PI / 2 });
    expect(qa('mesh[name="north-arrow"]')).toHaveLength(1);
    expect(element.textContent).toContain('kuzeyi gösterir');
  });

  it('frameloop is continuous only with ?perf=1, which also mounts the fps meter', async () => {
    await render(smallBody());
    expect(q('[data-testid="perf-meter"]')).toBeNull();
    act(() => root!.unmount());
    element.remove();
    await render(smallBody(), { entry: '/?perf=1' });
    expect(q('[data-testid="perf-meter"]')).not.toBeNull();
    expect(q('[data-testid="canvas"]')!.getAttribute('data-frameloop')).toBe('always');
  });

  it('labels the units of the top shown level with their numbers', async () => {
    await render(smallBody());
    expect(qa('[data-testid="unit-label"]').map((l) => l.textContent)).toEqual(['4']); // L2 holds H4
    await clickChip('Zemin');
    expect(qa('[data-testid="unit-label"]').map((l) => l.textContent)).toEqual(['1', '2']);
  });
});

describe('label placement', () => {
  it('a camera move puts the labels on screen by hand (no React render), and a label behind the camera is hidden', async () => {
    await render(smallBody());
    three.camera.aspect = 800 / 600;
    three.camera.position.set(30, 40, 40);
    three.camera.lookAt(8, 6, 3);
    three.camera.updateProjectionMatrix();
    await act(async () => { (ctl.props.onChange as () => void)(); });
    const label = q('[data-testid="unit-label"]') as HTMLElement;
    expect(label.style.display).toBe('');
    expect(label.style.transform).toMatch(/^translate\(-?[\d.]+px, -?[\d.]+px\)/);
    three.camera.lookAt(30, 40, 90); // turned away from the building
    three.camera.updateProjectionMatrix();
    await act(async () => { (ctl.props.onChange as () => void)(); });
    expect(label.style.display).toBe('none');
  });
});

describe('level isolation', () => {
  it('"up to" hides the levels above and keeps the ones below; "only" shows one level; "all" brings everything back', async () => {
    await render(smallBody());
    expect(unitMeshes()).toEqual(['level-units-L0', 'level-units-L1', 'level-units-L2']);
    await clickChip('1. Kat');
    expect(unitMeshes()).toEqual(['level-units-L0', 'level-units-L1']);
    expect(qa('mesh[name="level-slab-L2"]')).toHaveLength(0);
    expect(qa('lineSegments[name="level-edges-L2"]')).toHaveLength(0);
    await clickChip('Sadece bu kat');
    expect(unitMeshes()).toEqual(['level-units-L1']);
    expect(qa('mesh[name^="level-slab-"]').map((m) => m.getAttribute('name'))).toEqual(['level-slab-L1']);
    await clickChip('Tüm katlar');
    expect(unitMeshes()).toEqual(['level-units-L0', 'level-units-L1', 'level-units-L2']);
  });

  it('the mode buttons only exist while a level is chosen, and every chip says whether it is pressed', async () => {
    await render(smallBody());
    expect(qa('button').some((b) => b.textContent === 'Sadece bu kat')).toBe(false);
    expect(qa('button[aria-pressed="true"]').map((b) => b.textContent)).toEqual(['Tüm katlar']);
    await clickChip('Zemin');
    expect(qa('button[aria-pressed="true"]').map((b) => b.textContent)).toEqual(['Zemin', 'Bu kata kadar']);
  });

  it('a hidden level cannot be picked: it has no unit mesh and so no click handler', async () => {
    await render(smallBody());
    await clickChip('Zemin');
    await clickChip('Sadece bu kat');
    expect(qa('mesh[name="level-units-L1"]')).toHaveLength(0);
    expect(qa('mesh[name="level-units-L2"]')).toHaveLength(0);
  });

  it('isolating away the selected unit clears the card', async () => {
    await render(smallBody());
    await fire(q('mesh[name="level-units-L2"]')!, 'onClick', { faceIndex: faceOf(2, 'H4') });
    expect(card()).not.toBeNull();
    await clickChip('Zemin');
    expect(card()).toBeNull();
  });
});

describe('picking and the card', () => {
  it('a hit on a face selects that face\'s unit: the card shows its name, number, kind and warnings and "Evi aç"', async () => {
    await render(smallBody());
    expect(card()).toBeNull();
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: faceOf(0, 'H2') });
    const c = card()!;
    expect(c.textContent).toContain('Daire 2');
    expect(c.textContent).toContain('No 2');
    expect(c.textContent).toContain('Dükkan');
    expect(c.textContent).toContain('Uyarılar');
    expect(c.textContent).toContain('3 m'); // CLEAR_HEIGHT value
    expect(c.textContent).toContain('Daire 1'); // OVERLAP names the other unit
    expect(c.textContent).toContain('Zemin');
    expect([...c.querySelectorAll('button')].map((b) => b.textContent)).toContain('Evi aç');
  });

  it('the card writes its warning numbers like the units table does: one rounding, the locale\'s decimal comma', async () => {
    const body = smallBody();
    body.units.find((u) => u.homeId === 'H2')!.warnings = [
      { code: 'ELEVATION_MISMATCH', levelId: 'L0', value: 0.125, limit: 0.1 },
      { code: 'CLEAR_HEIGHT', levelId: 'L0', value: 2.855, limit: 2.8 },
      { code: 'OVERLAP', levelId: 'L0', value: 12.345, otherHomeId: 'H1' },
    ];
    await render(body);
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: faceOf(0, 'H2') });
    const text = card()!.textContent!;
    expect(text).toContain('12,5 cm'); // 12.5 cm, not rounded to 13
    expect(text).toContain('12,35 m²');
    expect(text).toContain('2,86 m');
    expect(text).not.toMatch(/\d\.\d/); // no English decimal point
  });

  it('a unit without warnings shows none, and the other unit on the same level maps to its own card', async () => {
    await render(smallBody());
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: faceOf(0, 'H1') });
    expect(card()!.textContent).toContain('Daire 1');
    expect(card()!.textContent).not.toContain('Uyarılar');
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: faceOf(0, 'H2') });
    expect(card()!.textContent).toContain('Daire 2');
  });

  it('a drag (delta above 4 px) is not a pick', async () => {
    await render(smallBody());
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: faceOf(0, 'H1'), delta: 12 });
    expect(card()).toBeNull();
  });

  it('a face outside every range selects nothing', async () => {
    await render(smallBody());
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: 99_999 });
    expect(card()).toBeNull();
  });

  it('"Evi aç" navigates to the home page', async () => {
    await render(smallBody());
    await fire(q('mesh[name="level-units-L1"]')!, 'onClick', { faceIndex: faceOf(1, 'H3') });
    const open = [...card()!.querySelectorAll('button')].find((b) => b.textContent === 'Evi aç')!;
    await act(async () => { open.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await settle();
    expect(router.state.location.pathname).toBe('/homes/H3');
    expect(q('[data-testid="home-page"]')).not.toBeNull();
  });

  it('Escape clears the selection', async () => {
    await render(smallBody());
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: faceOf(0, 'H1') });
    expect(card()).not.toBeNull();
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(card()).toBeNull();
  });

  it('a tap on empty space (the canvas\'s pointer-missed) clears the selection; so does the card\'s close button', async () => {
    await render(smallBody());
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: faceOf(0, 'H1') });
    await act(async () => { three.canvas.onPointerMissed!({}); });
    expect(card()).toBeNull();
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: faceOf(0, 'H1') });
    const close = [...card()!.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Kapat')!;
    await act(async () => { close.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(card()).toBeNull();
  });

  it('the selected unit\'s vertex colours change in place on every level it is drawn on, and go back when it is cleared', async () => {
    await render(smallBody());
    const geos = vi.mocked(geometry.levelGeometries).mock.results[0]!.value as ReturnType<typeof geometry.levelGeometries>;
    const color = geos[0]!.units!.getAttribute('color');
    const base = Float32Array.from(color.array);
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: faceOf(0, 'H1') });
    expect(Array.from(color.array)).not.toEqual(Array.from(base));
    await act(async () => { three.canvas.onPointerMissed!({}); });
    expect(Array.from(color.array)).toEqual(Array.from(base));
  });
});

describe('no rebuild', () => {
  it('selecting, clearing, isolating a level and moving the camera never rebuild the meshes or the geometries (same buffers)', async () => {
    await render(smallBody());
    const built = { massing: vi.mocked(engine.buildingMassing).mock.calls.length, meshes: vi.mocked(engine.buildingMeshes).mock.calls.length, geos: vi.mocked(geometry.levelGeometries).mock.calls.length };
    expect(built).toEqual({ massing: 1, meshes: 1, geos: 1 });
    const geos = vi.mocked(geometry.levelGeometries).mock.results[0]!.value as ReturnType<typeof geometry.levelGeometries>;
    const positions = geos.map((g) => g.units?.getAttribute('position').array);
    const indexes = geos.map((g) => g.units?.getIndex()?.array);
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: faceOf(0, 'H1') });
    await act(async () => { (ctl.props.onChange as () => void)?.(); });
    await clickChip('1. Kat');
    await clickChip('Sadece bu kat');
    await act(async () => { three.canvas.onPointerMissed!({}); });
    await clickChip('Tüm katlar');
    expect(vi.mocked(engine.buildingMassing).mock.calls).toHaveLength(built.massing);
    expect(vi.mocked(engine.buildingMeshes).mock.calls).toHaveLength(built.meshes);
    expect(vi.mocked(geometry.levelGeometries).mock.calls).toHaveLength(built.geos);
    expect(vi.mocked(geometry.disposeLevelGeometries)).not.toHaveBeenCalled();
    geos.forEach((g, i) => {
      expect(g.units?.getAttribute('position').array).toBe(positions[i]);
      expect(g.units?.getIndex()?.array).toBe(indexes[i]);
    });
  });

  it('a refetch with an identical body keeps the memo (same data reference through structural sharing); a changed body rebuilds once and disposes the old geometry', async () => {
    let body = smallBody();
    await render(() => body);
    const geos1 = vi.mocked(geometry.levelGeometries).mock.results[0]!.value;
    await act(async () => { await client.invalidateQueries({ queryKey: ['buildings', 'b1'] }); }); // what every write does
    await settle();
    expect(api.calls.filter((p) => p.endsWith('/massing'))).toHaveLength(2);
    expect(vi.mocked(geometry.levelGeometries)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(geometry.disposeLevelGeometries)).not.toHaveBeenCalled();
    body = smallBody();
    body.units[0]!.placement = { bx: 3, bz: 0, bRotationY: 0 };
    await act(async () => { await client.invalidateQueries({ queryKey: ['buildings', 'b1'] }); });
    await settle();
    expect(vi.mocked(geometry.levelGeometries)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(geometry.disposeLevelGeometries)).toHaveBeenCalledWith(geos1);
  });

  it('keeps the camera still across a selection change that does not fly (clearing) and across a refetch', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {} })); // a pick jumps at once, so no tween is left running
    await render(smallBody());
    const prop = three.canvas.camera;
    const set = vi.spyOn(three.camera.position, 'set');
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: faceOf(0, 'H1') });
    expect(set).toHaveBeenCalled(); // the pick itself flew
    set.mockClear();
    await act(async () => { three.canvas.onPointerMissed!({}); });
    await act(async () => { await client.invalidateQueries({ queryKey: ['buildings', 'b1'] }); });
    await settle();
    expect(set).not.toHaveBeenCalled();
    expect(three.canvas.camera).toBe(prop);
  });
});

describe('camera fly-to', () => {
  const expected = (homeId: string) => {
    const massing = engine.buildingMassing(massingToEngine(smallBody()));
    const b = massingBounds(massing, { homeId })!;
    return { b, frame: unitFlyFrame(b, { position: [30, 25, 30], target: [0, 0, 0] }) };
  };

  it('flies to the picked unit in about 0.4 s: not there at once, there after the tween', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    await render(smallBody());
    ctl.api!.target.set(0, 0, 0);
    three.camera.position.set(30, 25, 30);
    const { b, frame } = expected('H1');
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: faceOf(0, 'H1') });
    expect(ctl.api!.target.distanceTo(new Vector3(...frame.target))).toBeGreaterThan(0.5); // not at once
    await act(async () => { vi.advanceTimersByTime(150); });
    const mid = ctl.api!.target.distanceTo(new Vector3(...frame.target));
    expect(mid).toBeGreaterThan(0);
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(ctl.api!.target.toArray()).toEqual(frame.target.map((v) => expect.closeTo(v, 6)));
    expect(three.camera.position.distanceTo(ctl.api!.target)).toBeCloseTo(Math.hypot(...frame.position.map((v, i) => v - frame.target[i]!)), 5);
    expect(three.invalidate).toHaveBeenCalled();
    void b;
  });

  it('under prefers-reduced-motion the camera jumps at once', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {} }));
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    await render(smallBody());
    ctl.api!.target.set(0, 0, 0);
    three.camera.position.set(30, 25, 30);
    const { frame } = expected('H1');
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: faceOf(0, 'H1') });
    expect(ctl.api!.target.toArray()).toEqual(frame.target.map((v) => expect.closeTo(v, 6)));
  });

  it('the orbit controls stop a running fly when the user grabs the view', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    await render(smallBody());
    ctl.api!.target.set(0, 0, 0);
    await fire(q('mesh[name="level-units-L0"]')!, 'onClick', { faceIndex: faceOf(0, 'H1') });
    await act(async () => { vi.advanceTimersByTime(100); });
    const t = ctl.api!.target.clone();
    await act(async () => { (ctl.props.onStart as () => void)(); vi.advanceTimersByTime(600); });
    expect(ctl.api!.target.equals(t)).toBe(true);
  });
});

describe('disposal', () => {
  it('disposes every geometry and material on unmount', async () => {
    const geoDispose = vi.spyOn(BufferGeometry.prototype, 'dispose');
    const matDispose = vi.spyOn(Material.prototype, 'dispose');
    await render(smallBody());
    const made = (vi.mocked(geometry.levelGeometries).mock.results[0]!.value as ReturnType<typeof geometry.levelGeometries>).reduce((s, g) => s + [g.units, g.slab, g.edges].filter(Boolean).length, 0);
    expect(geoDispose).not.toHaveBeenCalled();
    act(() => root!.unmount());
    root = undefined;
    expect(vi.mocked(geometry.disposeLevelGeometries)).toHaveBeenCalledTimes(1);
    expect(geoDispose.mock.calls.length).toBeGreaterThanOrEqual(made); // the engine-owned ones plus the arrow
    expect(matDispose).toHaveBeenCalled();
  });
});
