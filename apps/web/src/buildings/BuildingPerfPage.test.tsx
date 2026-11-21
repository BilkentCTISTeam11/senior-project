// @vitest-environment jsdom
// P3-8a Rev 3 slice R3-9: the dev-only perf page, in the DOM stand-in harness of BuildingView3D.test.tsx (the R3F Canvas renders its
// children as plain DOM; the real engine, geometries and view run unmocked). No API: any call to it fails the test.
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { PerspectiveCamera, Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as engine from '@keyif/scene-engine';
import { rendererStats } from '../embed/rendererStats';
import { testI18n } from '../test-i18n';
import * as geometry from './buildingGeometry';
import type * as Client from '../api/client';
import { measureProxies, ORBIT_SECONDS, parsePerfQuery, perfBody, type OrbitHandle } from './buildingPerf';
import BuildingPerfPage from './BuildingPerfPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof Client>();
  return { ...actual, api: async (path: string) => { api.calls.push(path); throw new Error(`the perf page must not call the API: ${path}`); } };
});

const three = vi.hoisted(() => ({ frameloop: undefined as string | undefined }));
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, frameloop }: { children: ReactNode; frameloop?: string }) => {
    three.frameloop = frameloop;
    return <div data-testid="canvas" data-frameloop={frameloop}><canvas />{children}</div>;
  },
  useThree: (select: (s: unknown) => unknown) => select({ camera: new PerspectiveCamera(), invalidate: () => {}, gl: { info: { render: { calls: 0, triangles: 0 } } }, size: { width: 800, height: 600 } }),
  useFrame: () => {},
  _roots: new Map(),
}));
vi.mock('@react-three/drei', async () => {
  const React = await import('react');
  return { OrbitControls: React.forwardRef(() => null) };
});
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof engine>();
  return { ...actual, buildingMassing: vi.fn(actual.buildingMassing), buildingMeshes: vi.fn(actual.buildingMeshes) };
});
vi.mock('./buildingGeometry', async (importOriginal) => {
  const actual = await importOriginal<typeof geometry>();
  return { ...actual, levelGeometries: vi.fn(actual.levelGeometries), disposeLevelGeometries: vi.fn(actual.disposeLevelGeometries) };
});

const rig = (): OrbitHandle & { camera: PerspectiveCamera; target: Vector3; updates: number } => {
  const camera = new PerspectiveCamera();
  camera.position.set(30, 25, 30);
  const h = { camera, target: new Vector3(5, 4, 5), updates: 0, update() { h.updates += 1; }, invalidate() {} };
  return h;
};

let root: ReturnType<typeof createRoot> | undefined;
let element: HTMLElement;
let router: ReturnType<typeof createMemoryRouter>;
let camera: ReturnType<typeof rig> | null;
async function render(search: string, opts: { resolve?: () => OrbitHandle | null } = {}) {
  const i18n = await testI18n('tr');
  router = createMemoryRouter([{ path: '/dev/building-perf', element: <BuildingPerfPage resolveCamera={opts.resolve ?? (() => camera)} /> }], { initialEntries: [`/dev/building-perf${search}`] });
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await act(async () => { root!.render(<I18nextProvider i18n={i18n}><RouterProvider router={router} /></I18nextProvider>); });
  await act(async () => { await Promise.resolve(); });
}

const q = (sel: string) => element.querySelector(sel);
const qa = (sel: string) => [...element.querySelectorAll(sel)];
const text = (id: string) => q(`[data-testid="${id}"]`)?.textContent ?? '';
const button = (name: RegExp) => qa('button').find((b) => name.test(b.textContent ?? b.getAttribute('aria-label') ?? ''))! as HTMLButtonElement;
const advance = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };
const run = async (ms = ORBIT_SECONDS * 1000 + 500) => {
  await act(async () => { button(/Otomatik döndür/).click(); });
  await advance(ms);
};

beforeEach(() => {
  api.calls.length = 0;
  camera = rig();
  rendererStats.current = null;
  vi.mocked(engine.buildingMassing).mockClear();
  vi.mocked(engine.buildingMeshes).mockClear();
  vi.mocked(geometry.levelGeometries).mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  element?.remove();
  rendererStats.current = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the profile from the query', () => {
  it('builds the requested number of units and levels and feeds them to the view (no API)', async () => {
    await render('?units=12&levels=3&vertices=32&stacked=0&seed=2&perf=1');
    expect(text('perf-profile')).toContain('12 units x 3 levels, vertices 32, stacked 0, seed 2');
    const geos = vi.mocked(geometry.levelGeometries).mock.results.at(-1)!.value as ReturnType<typeof geometry.levelGeometries>;
    expect(geos).toHaveLength(3);
    expect(qa('mesh[name^="level-units-"]')).toHaveLength(3);
    expect(qa('select option')).toHaveLength(12 + 1); // the unit picker: "none" + 12 units
    expect(api.calls).toEqual([]);
  });

  it('defaults to 50 units over 8 levels (R3.7)', async () => {
    await render('?perf=1');
    expect(qa('select option')).toHaveLength(50 + 1);
    expect(qa('mesh[name^="level-units-"]')).toHaveLength(8);
  });

  it('adds perf=1 when it is missing, so the frame loop is continuous (a demand loop makes every reading invalid)', async () => {
    await render('?units=6&levels=2');
    expect(router.state.location.search).toContain('perf=1');
    expect(router.state.location.search).toContain('units=6');
    expect(q('[data-testid="canvas"]')!.getAttribute('data-frameloop')).toBe('always');
    expect(q('[data-testid="perf-meter"]')).not.toBeNull();
  });
});

describe('the hard proxies beside the canvas', () => {
  it('shows triangles, draws, mesh count, build time, JSON size and pick time of the profile, with the engine as the source', async () => {
    await render('?units=20&levels=4&vertices=32&perf=1');
    const expected = measureProxies(perfBody(parsePerfQuery(new URLSearchParams('units=20&levels=4&vertices=32'))));
    expect(text('proxy-triangles')).toContain(String(expected.triangles));
    expect(text('proxy-draws')).toContain(String(expected.draws));
    expect(text('proxy-draws')).toContain('motor');
    expect(text('proxy-build')).toMatch(/\d+(\.\d+)? ms/);
    expect(text('proxy-json')).toContain(`${(expected.jsonBytes / 1000).toFixed(1)} kB`);
    expect(text('proxy-pick')).toMatch(/\d+(\.\d+)? ms/);
    expect(text('proxy-unitlevels')).toContain(String(expected.unitLevels));
  });

  it('shows the live renderer numbers when the view exposes them, and says so', async () => {
    await render('?units=20&levels=4&perf=1');
    await act(async () => { rendererStats.current = { calls: 27, triangles: 12345 }; });
    await advance(1100);
    expect(text('proxy-draws')).toContain('27');
    expect(text('proxy-draws')).toContain('renderer');
    expect(text('proxy-triangles')).toContain('12345');
  });

  it('marks a proxy over its limit', async () => {
    await render('?units=50&levels=8&vertices=32&stacked=1&perf=1');
    expect(text('proxy-draws')).toMatch(/≤ 30/);
  });
});

describe('Otomatik döndür', () => {
  it('moves the camera, counts down from 60 s and stops after the window', async () => {
    await render('?units=20&levels=4&perf=1');
    const start = camera!.camera.position.clone();
    expect(button(/Otomatik döndür/).disabled).toBe(false);
    await act(async () => { button(/Otomatik döndür/).click(); });
    expect(text('perf-countdown')).toContain('60');
    await advance(5200);
    expect(camera!.camera.position.distanceTo(start)).toBeGreaterThan(1);
    expect(camera!.updates).toBeGreaterThan(100);
    const left = Number(/\d+/.exec(text('perf-countdown'))![0]);
    expect(left).toBeGreaterThanOrEqual(54);
    expect(left).toBeLessThanOrEqual(55);
    expect(button(/Otomatik döndür/).disabled).toBe(true);
    await advance(56_000);
    expect(q('[data-testid="perf-result"]')).not.toBeNull();
    expect(text('perf-countdown')).not.toMatch(/\d+ s/);
    const after = camera!.camera.position.clone();
    const updates = camera!.updates;
    await advance(5000);
    expect(camera!.camera.position.distanceTo(after)).toBe(0); // stopped
    expect(camera!.updates).toBe(updates);
    expect(button(/Otomatik döndür/).disabled).toBe(false);
  });

  it('reports 60 one-second buckets for a full run (p50 and p10 over the whole window, not the meter\'s rolling 20 s)', async () => {
    await render('?units=20&levels=4&perf=1');
    await run();
    expect(text('perf-seconds')).toContain('60');
    const p50 = Number(/p50 ([\d.]+)/.exec(text('perf-fps'))![1]);
    expect(p50).toBeGreaterThan(55);
    expect(p50).toBeLessThan(70);
  });

  it('builds no geometry during the orbit and never calls the API', async () => {
    await render('?units=20&levels=4&perf=1');
    const before = {
      massing: vi.mocked(engine.buildingMassing).mock.calls.length,
      meshes: vi.mocked(engine.buildingMeshes).mock.calls.length,
      geos: vi.mocked(geometry.levelGeometries).mock.calls.length,
    };
    expect(before.massing).toBeGreaterThan(0);
    await run();
    expect(vi.mocked(engine.buildingMassing).mock.calls.length).toBe(before.massing);
    expect(vi.mocked(engine.buildingMeshes).mock.calls.length).toBe(before.meshes);
    expect(vi.mocked(geometry.levelGeometries).mock.calls.length).toBe(before.geos);
    expect(api.calls).toEqual([]);
  });

  it('still counts the window when no camera can be found, and says to orbit by hand', async () => {
    await render('?units=6&levels=2&perf=1', { resolve: () => null });
    await act(async () => { button(/Otomatik döndür/).click(); });
    expect(text('perf-note')).toMatch(/elle/);
    await advance(ORBIT_SECONDS * 1000 + 500);
    expect(q('[data-testid="perf-result"]')).not.toBeNull();
  });

  it('Durdur ends the run early with a PARTIAL line; stopping before the first second leaves no result', async () => {
    await render('?units=6&levels=2&perf=1');
    await act(async () => { button(/Otomatik döndür/).click(); });
    await advance(300);
    await act(async () => { button(/Durdur/).click(); });
    expect(q('[data-testid="perf-result"]')).toBeNull();
    await act(async () => { button(/Otomatik döndür/).click(); });
    await advance(10_500);
    await act(async () => { button(/Durdur/).click(); });
    expect(text('perf-line')).toContain('PARTIAL 10 s');
  });

  it('puts the camera back where it started when the run ends', async () => {
    await render('?units=6&levels=2&perf=1');
    const start = camera!.camera.position.clone();
    await run();
    expect(camera!.camera.position.distanceTo(start)).toBeLessThan(1e-9);
  });
});

describe('Sonucu kopyala', () => {
  const lineOf = () => (q('[data-testid="perf-line"]') as HTMLTextAreaElement).value;

  it('is disabled until a run has finished', async () => {
    await render('?units=6&levels=2&perf=1');
    expect(button(/Sonucu kopyala/).disabled).toBe(true);
  });

  it('writes one line to the clipboard inside the click, with every field', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText }, userAgent: 'TestAgent/1.0 (iPhone)' });
    await render('?units=50&levels=8&vertices=32&perf=1');
    const note = q('input[aria-label="Cihaz notu"]') as HTMLInputElement;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(note, 'iPhone Low Power');
      note.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await run();
    await act(async () => { button(/Sonucu kopyala/).click(); });
    expect(writeText).toHaveBeenCalledTimes(1);
    const line = writeText.mock.calls[0]![0] as string;
    expect(line).toBe(lineOf());
    expect(line).not.toMatch(/\n/);
    for (const part of ['50 units x 8 levels, vertices 32, stacked 0, seed 1', 'p50 ', 'p10 ', 'avg ', '60 s', 'draws ', 'tris ', 'build ', 'json ', 'pick ', 'note iPhone Low Power', 'TestAgent/1.0 (iPhone)']) {
      expect(line).toContain(part);
    }
    expect(text('perf-copy-status')).toMatch(/Kopyalandı/);
  });

  it('without a clipboard (Safari over http) selects the text in the visible field and says to copy by hand', async () => {
    vi.stubGlobal('navigator', { userAgent: 'NoClipboard/1.0' });
    await render('?units=6&levels=2&perf=1');
    await run();
    await act(async () => { button(/Sonucu kopyala/).click(); });
    const field = q('[data-testid="perf-line"]') as HTMLTextAreaElement;
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(field.value.length);
    expect(field.value.length).toBeGreaterThan(40);
    expect(text('perf-copy-status')).toMatch(/seçildi/);
  });

  it('falls back to the same selection when the clipboard write is refused', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    vi.stubGlobal('navigator', { clipboard: { writeText }, userAgent: 'Denied/1.0' });
    await render('?units=6&levels=2&perf=1');
    await run();
    await act(async () => { button(/Sonucu kopyala/).click(); });
    await act(async () => { await Promise.resolve(); });
    const field = q('[data-testid="perf-line"]') as HTMLTextAreaElement;
    expect(field.selectionEnd).toBe(field.value.length);
    expect(text('perf-copy-status')).toMatch(/seçildi/);
  });
});
