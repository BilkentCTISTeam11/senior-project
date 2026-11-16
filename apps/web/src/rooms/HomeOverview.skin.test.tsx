// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Group, Mesh, PerspectiveCamera, type BufferGeometry, type MeshStandardMaterial } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Engine from '@keyif/scene-engine';
import type { HomeExterior } from '@keyif/scene-schema';
import HomeOverview, { look, shellLookOf } from './HomeOverview';
import { exteriorSkinWanted, pickDetail, SKIN_OPENINGS_LOW, skinMaterials } from './homeEnvelopeMeshes';
import type { HomeDetail } from './homes.api';
import { overviewHomeFrom, stageTarget, type OverviewState } from './overviewStage';
import { homeDollhouseRooms } from '@keyif/scene-engine';
import evimFixture from '../../../../packages/scene-engine/src/__fixtures__/evimStairHome.json';

/**
 * P3-9 web slice: the exterior skin of the home overview (the envelope meshes at the outside stage). The canvas is the DOM mock of
 * HomeOverview.test.tsx (meshes are plain elements, their React props carry the three geometries and materials).
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const gl = vi.hoisted(() => ({ invalidate: vi.fn(), camera: undefined as unknown as PerspectiveCamera, size: { width: 800, height: 600 } }));
const ctl = vi.hoisted(() => ({ api: undefined as undefined | { target: { x: number; y: number; z: number; set: (x: number, y: number, z: number) => void }; update: () => void }, props: {} as Record<string, unknown> }));
// What the view hands the engine, and a switch that makes the engine fail or report an approximate level.
const eng = vi.hoisted(() => ({
  mode: 'real' as 'real' | 'throw' | 'approximate' | 'empty',
  envelopes: 0,
  balconies: 0,
  meshes: [] as { detail: string; roofs: unknown[] }[],
}));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof Engine>();
  return {
    ...actual,
    buildEnvelope: (...a: Parameters<typeof actual.buildEnvelope>) => {
      eng.envelopes++;
      if (eng.mode === 'throw') throw new Error('envelope failed');
      const env = actual.buildEnvelope(...a);
      return eng.mode === 'approximate' ? { ...env, levels: env.levels.map((l, i) => (i === 0 ? { ...l, approximate: true } : l)) } : env;
    },
    balconies: (...a: Parameters<typeof actual.balconies>) => { eng.balconies++; return actual.balconies(...a); },
    envelopeMeshes: (...a: Parameters<typeof actual.envelopeMeshes>) => {
      const m = actual.envelopeMeshes(...a);
      eng.meshes.push({ detail: a[4], roofs: [...a[2]] });
      return eng.mode === 'empty' ? { ...m, levels: m.levels.map((l) => ({ levelId: l.levelId, slots: {} })) } : m;
    },
  };
});
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}:${Object.values(o).join(',')}` : key), i18n: { resolvedLanguage: 'en' } }),
}));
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
const home = (extra: Record<string, unknown> = {}) => ({
  id: 'h1', name: 'Home', customName: null, createdAt: '', updatedAt: '2026-11-10T00:00:00Z',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 3, sortOrder: 1 }],
  spaces: [space('s-a', 'l1'), space('s-b', 'l1', { x: 6 }), space('s-c', 'l2')], connections: [],
  ...extra,
}) as unknown as HomeDetail;
const EVIM = { ...(evimFixture as unknown as HomeDetail), id: 'h-evim', name: 'Evim', customName: null, createdAt: '', updatedAt: '2026-11-15T00:00:00Z' } as HomeDetail;

const OUT: OverviewState = { stage: 'out', levelId: null, spaceId: null };
const LEVEL1: OverviewState = { stage: 'level', levelId: 'l1', spaceId: null };

let root: ReturnType<typeof createRoot> | undefined;
let element: HTMLElement;
const onStateChange = vi.fn();
let latest: { state: OverviewState; home: HomeDetail; extra: Record<string, unknown> };
const ui = () => <HomeOverview home={latest.home} state={latest.state} onStateChange={onStateChange} {...latest.extra} />;
async function render(state: OverviewState, h: HomeDetail = home(), extra: Record<string, unknown> = {}) {
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  latest = { state, home: h, extra };
  await act(async () => { root!.render(ui()); });
}
/** Re-renders with the SAME home object unless a new one is given (a new object is a new saved version of the page's data). */
const rerender = async (patch: Partial<typeof latest>) => { latest = { ...latest, ...patch }; await act(async () => { root!.render(ui()); }); };
const propsOf = (el: Element) => (el as unknown as Record<string, Record<string, unknown> & { onClick?: (e: unknown) => void }>)[Object.keys(el).find((k) => k.startsWith('__reactProps'))!]!;
const names = (prefix: string) => [...element.querySelectorAll(`mesh[name^="${prefix}"]`)].map((m) => m.getAttribute('name'));
const skinMeshes = () => [...element.querySelectorAll('mesh[name^="level-skin-"]')];
const geometries = () => skinMeshes().map((m) => propsOf(m).geometry as BufferGeometry);
/** The roof types the engine was handed for the n-th mesh build (a lower level's terrace is always FLAT). */
const roofTypes = (n: number) => new Set((eng.meshes[n]!.roofs as { type: string }[]).map((r) => r.type));
const SHELL_PARTS = ['level-cap-', 'level-facade-', 'level-window-', 'level-door-'];
const touch = (on: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: on && q.includes('hover: none'), addEventListener: () => {}, removeEventListener: () => {} }));

beforeEach(() => {
  ctl.api = undefined;
  gl.camera = new PerspectiveCamera();
  onStateChange.mockClear();
  eng.mode = 'real'; eng.envelopes = 0; eng.balconies = 0; eng.meshes.length = 0;
  window.history.replaceState({}, '', '/');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { act(() => root?.unmount()); root = undefined; element?.remove(); vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); window.history.replaceState({}, '', '/'); });

describe('the skin is behind the ?exterior=1 flag (spec S6): off, today\'s output is unchanged', () => {
  it('reads the flag from the page address; only exterior=1 turns it on', () => {
    expect(exteriorSkinWanted('')).toBe(false);
    expect(exteriorSkinWanted('?exterior=0')).toBe(false);
    expect(exteriorSkinWanted('?exterior=true')).toBe(false);
    expect(exteriorSkinWanted('?stage=out&exterior=1')).toBe(true);
  });

  it('flag off: the closing shell, no skin, the engine is not asked for an envelope', async () => {
    await render(OUT);
    expect(skinMeshes()).toHaveLength(0);
    expect(names('level-cap-').length).toBeGreaterThanOrEqual(2);
    expect(eng.envelopes).toBe(0);
    expect(element.querySelector('[data-testid="overview-roof"]')?.textContent).toBe('homes.overview.roofSchematic');
    expect(element.querySelector('[data-testid="overview-wall-estimate"]')).toBeNull();
  });

  it('flag in the address turns the skin on without a prop', async () => {
    window.history.replaceState({}, '', '/?exterior=1');
    await render(OUT);
    expect(skinMeshes().length).toBeGreaterThan(0);
  });
});

describe('at the outside stage the home is drawn with the envelope skin instead of the closing shell', () => {
  it('mounts the skin of every level (facade, roof ...) and none of the shell\'s closing parts; the baked walls, slabs and ground stay', async () => {
    await render(OUT, home(), { skin: true });
    const skin = names('level-skin-');
    expect(skin.some((n) => n!.endsWith('-l1'))).toBe(true);
    expect(skin.some((n) => n!.endsWith('-l2'))).toBe(true);
    expect(skin.some((n) => n!.startsWith('level-skin-skin-'))).toBe(true); // the facade skin
    expect(skin.some((n) => n!.startsWith('level-skin-roof-'))).toBe(true); // a roof (the default gable) on the top level
    for (const prefix of SHELL_PARTS) expect(names(prefix), prefix).toEqual([]); // no z-fighting twin of the skin
    expect(names('level-walls-')).toEqual(['level-walls-l1', 'level-walls-l2']);
    expect(names('level-slabs-')).toEqual(['level-slabs-l1', 'level-slabs-l2']);
    expect(element.querySelector('mesh[name="home-ground"]')).not.toBeNull();
    expect(eng.envelopes).toBe(1);
  });

  it('every skin mesh carries userData.closing (it fades with the stage exactly like the shell) and a pickless material set of its own per level', async () => {
    await render(OUT, home(), { skin: true });
    const byLevel = new Map<string, Set<unknown>>();
    for (const m of skinMeshes()) {
      expect(propsOf(m).userData).toEqual({ closing: true });
      const mat = propsOf(m).material as MeshStandardMaterial;
      expect(mat.userData.noClip).toBe(true); // never clipped to the level band, like the shell's parts
      const level = m.getAttribute('name')!.split('-').pop()!;
      byLevel.set(level, (byLevel.get(level) ?? new Set()).add(mat));
    }
    // one material per group and level: the hover preview of one level never tints another
    const all = [...byLevel.values()].flatMap((s) => [...s]);
    expect(new Set(all).size).toBe(all.length);
  });

  it('a tap on the skin at the outside stage still enters the level stage; a drag does not', async () => {
    await render(OUT, home(), { skin: true });
    const skinOf = (level: string) => skinMeshes().find((m) => m.getAttribute('name')!.endsWith(`-${level}`))!;
    const stopPropagation = vi.fn();
    await act(async () => { propsOf(skinOf('l2')).onClick!({ delta: 0, stopPropagation }); });
    expect(onStateChange).toHaveBeenLastCalledWith({ stage: 'level', levelId: 'l2', spaceId: null });
    expect(stopPropagation).toHaveBeenCalled();
    onStateChange.mockClear();
    await act(async () => { propsOf(skinOf('l1')).onClick!({ delta: 9, stopPropagation }); });
    expect(onStateChange).not.toHaveBeenCalled();
    // the skin has the same pointer handlers as the shell it replaces and no others
    const keys = Object.keys(propsOf(skinOf('l1'))).filter((k) => /^on[A-Z]/.test(k)).sort();
    expect(keys).toEqual(['onClick', 'onPointerMove', 'onPointerOut']);
  });

  it('the schematic note becomes the exterior note and the default wall thickness is captioned "tahmini"; a thickness the user set is not', async () => {
    await render(OUT, home(), { skin: true });
    expect(element.querySelector('[data-testid="overview-roof"]')?.textContent).toBe('homes.exterior.approx');
    expect(element.querySelector('[data-testid="overview-wall-estimate"]')?.textContent).toBe('homes.exterior.wallEstimate:0.30');
    await rerender({ home: home({ outerWallThickness: 0.35, updatedAt: '2026-11-11T00:00:00Z' }) });
    expect(element.querySelector('[data-testid="overview-wall-estimate"]')).toBeNull();
    expect(element.querySelector('[data-testid="overview-roof"]')?.textContent).toBe('homes.exterior.approx');
  });

  it('the notes belong to the outside stage', async () => {
    await render(LEVEL1, home(), { skin: true });
    expect(element.querySelector('[data-testid="overview-roof"]')).toBeNull();
    expect(element.querySelector('[data-testid="overview-wall-estimate"]')).toBeNull();
  });
});

describe('what the stage does to the skin and to the shell\'s balcony slabs', () => {
  it('shellLookOf: the skin is on only outside; the old outdoor slabs then show only for the chosen level; without a skin nothing changed', () => {
    const home0 = overviewHomeFrom(homeDollhouseRooms(home()).rooms, home().levels);
    const out = stageTarget('out', home0), level = stageTarget('level', home0, 'l1');
    expect(shellLookOf(out)).toEqual({ closing: 1, outdoor: { l1: 1, l2: 1 }, rails: 1 }); // today
    expect(shellLookOf(level)).toEqual({ closing: 0, outdoor: { l1: 1, l2: 0 }, rails: 0 });
    expect(shellLookOf(out, true)).toEqual({ closing: 1, outdoor: { l1: 0, l2: 0 }, rails: 1 }); // the skin draws the balconies outside
    expect(shellLookOf(level, true)).toEqual({ closing: 0, outdoor: { l1: 1, l2: 0 }, rails: 0 });
  });

  it('look(): the skin materials are hidden at closing 0, translucent while fading and opaque at 1, never clipped', () => {
    const group = new Group();
    const mats = skinMaterials();
    const meshes = Object.values(mats).map((m) => { const mesh = new Mesh(undefined, m); mesh.userData = { closing: true }; group.add(mesh); return mesh; });
    look(group, { dim: 0, alpha: 1, planes: null, order: 1, closing: 0 });
    expect(meshes.every((m) => !m.visible)).toBe(true);
    look(group, { dim: 0, alpha: 1, planes: null, order: 1, closing: 0.4 });
    for (const m of meshes) {
      expect(m.visible).toBe(true);
      expect((m.material as MeshStandardMaterial).opacity).toBeCloseTo(0.4);
      expect((m.material as MeshStandardMaterial).transparent).toBe(true);
    }
    look(group, { dim: 0, alpha: 1, planes: null, order: 1, closing: 1 });
    for (const m of meshes) {
      expect((m.material as MeshStandardMaterial).transparent).toBe(false);
      expect((m.material as MeshStandardMaterial).clippingPlanes).toBeNull();
    }
    expect(Object.keys(mats).sort()).toEqual(['band', 'frame', 'glass', 'plinth', 'roof', 'skin']);
  });

  it('at the level stage the shell keeps only the chosen level\'s balcony slab and no closing part is mounted (the skin stays hidden, kept for the way back)', async () => {
    const withBalcony = home({ spaces: [space('s-a', 'l1'), space('s-c', 'l2'), space('s-bal', 'l1', { kind: 'OUTDOOR', roomType: 'OUTDOOR', x: 4, z: 0 })] });
    await render(LEVEL1, withBalcony, { skin: true });
    for (const prefix of SHELL_PARTS) expect(names(prefix), prefix).toEqual([]);
    expect(names('level-outdoor-')).toEqual(['level-outdoor-l1']);
  });
});

describe('detail: LOW on touch devices, in the embed and for a home with very many openings; HIGH on the desktop', () => {
  it('pickDetail', () => {
    expect(pickDetail({ touch: false, lowDetail: false, openings: 10 })).toBe('HIGH');
    expect(pickDetail({ touch: true, lowDetail: false, openings: 10 })).toBe('LOW');
    expect(pickDetail({ touch: false, lowDetail: true, openings: 10 })).toBe('LOW');
    expect(pickDetail({ touch: false, lowDetail: false, openings: SKIN_OPENINGS_LOW })).toBe('HIGH');
    expect(pickDetail({ touch: false, lowDetail: false, openings: SKIN_OPENINGS_LOW + 1 })).toBe('LOW');
    expect(SKIN_OPENINGS_LOW).toBe(150);
  });

  it('desktop asks the engine for HIGH, a touch device for LOW, the embed prop for LOW', async () => {
    touch(false);
    await render(OUT, home(), { skin: true });
    expect(eng.meshes.map((m) => m.detail)).toEqual(['HIGH']);
    act(() => root!.unmount());
    eng.meshes.length = 0;
    touch(true);
    await render(OUT, home(), { skin: true });
    expect(eng.meshes.map((m) => m.detail)).toEqual(['LOW']);
    act(() => root!.unmount());
    eng.meshes.length = 0;
    touch(false);
    await render(OUT, home(), { skin: true, lowDetail: true });
    expect(eng.meshes.map((m) => m.detail)).toEqual(['LOW']);
  });

  it('LOW draws fewer triangles than HIGH on the same home (no reveals, frames or soffits)', async () => {
    const tris = () => geometries().reduce((n, g) => n + (g.index ? g.index.count : 0) / 3, 0);
    touch(false);
    await render(OUT, EVIM, { skin: true });
    const high = tris();
    act(() => root!.unmount());
    await render(OUT, EVIM, { skin: true, lowDetail: true });
    expect(tris()).toBeLessThan(high);
    expect(tris()).toBeGreaterThan(0);
  });
});

describe('never a blank house: the old shell is shown when the skin cannot be trusted', () => {
  const expectShell = () => {
    expect(skinMeshes()).toHaveLength(0);
    expect(names('level-cap-').length).toBeGreaterThanOrEqual(2);
    expect(element.querySelector('[data-testid="overview-roof"]')?.textContent).toBe('homes.overview.roofSchematic');
    expect(element.querySelector('[data-testid="overview-wall-estimate"]')).toBeNull();
  };

  it('buildEnvelope throws', async () => {
    eng.mode = 'throw';
    await render(OUT, home(), { skin: true });
    expectShell();
    expect(eng.envelopes).toBe(1);
    expect(console.warn).toHaveBeenCalled();
  });

  it('a level comes back approximate', async () => {
    eng.mode = 'approximate';
    await render(OUT, home(), { skin: true });
    expectShell();
  });

  it('the meshes of a level come back empty (the engine leaves a failed part out silently)', async () => {
    eng.mode = 'empty';
    await render(OUT, home(), { skin: true });
    expectShell();
  });

  it('the surroundings are not drawn around the old shell: they belong to the skin (a throw, an approximate level, empty meshes)', async () => {
    const group = () => element.querySelector('group[name="surroundings"]');
    await render(OUT, home(), { skin: true });
    expect(group()).not.toBeNull(); // the control: with a skin they are there
    act(() => root!.unmount());
    element.remove();
    for (const mode of ['throw', 'approximate', 'empty'] as const) {
      eng.mode = mode;
      await render(OUT, home(), { skin: true });
      expect(skinMeshes(), mode).toHaveLength(0);
      expect(group(), mode).toBeNull();
      act(() => root!.unmount());
      element.remove();
    }
  });

  it('a throw in the middle of the way (a new exterior) falls back and recovers', async () => {
    await render(OUT, home(), { skin: true });
    expect(skinMeshes().length).toBeGreaterThan(0);
    eng.mode = 'throw';
    await rerender({ extra: { skin: true, exterior: { v: 1, doors: { x: 'BALCONY' } } satisfies HomeExterior } });
    expectShell();
    eng.mode = 'real';
    await rerender({ extra: { skin: true, exterior: { v: 1 } satisfies HomeExterior } });
    expect(skinMeshes().length).toBeGreaterThan(0);
  });
});

describe('geometry is built once per version of the home and its settings, and disposed', () => {
  it('a camera move, a stage change and a re-render with the same home rebuild nothing', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    await render(OUT, home(), { skin: true });
    expect([eng.envelopes, eng.meshes.length]).toEqual([1, 1]);
    const first = geometries();
    for (let i = 0; i < 5; i++) await act(async () => { (ctl.props.onChange as () => void)(); });
    await rerender({ state: LEVEL1 });
    await act(async () => { vi.advanceTimersByTime(1500); });
    await rerender({ state: OUT });
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect([eng.envelopes, eng.balconies, eng.meshes.length]).toEqual([1, 1, 1]);
    expect(geometries()).toEqual(first); // the very same BufferGeometry objects
  });

  it('a roof setting rebuilds the roofs and the meshes but not the envelope; a door answer rebuilds the envelope', async () => {
    await render(OUT, home(), { skin: true });
    await rerender({ extra: { skin: true, exterior: { v: 1, roof: { type: 'FLAT', scope: 'TOP' } } satisfies HomeExterior } });
    expect([eng.envelopes, eng.balconies, eng.meshes.length]).toEqual([1, 1, 2]);
    expect(roofTypes(0).has('GABLE')).toBe(true);
    expect(roofTypes(1).has('GABLE')).toBe(false); // the top level's roof is flat now (the lower level's terrace was always flat)
    await rerender({ extra: { skin: true, exterior: { v: 1, roof: { type: 'FLAT', scope: 'TOP' }, doors: { nothing: 'BALCONY' } } satisfies HomeExterior } });
    expect(eng.envelopes).toBe(2);
  });

  it('the settings come from the home unless the page passes a draft', async () => {
    const saved: HomeExterior = { v: 1, roof: { type: 'SHED', scope: 'TOP' } };
    await render(OUT, home({ exterior: saved }), { skin: true });
    expect(roofTypes(0).has('SHED')).toBe(true);
    await rerender({ extra: { skin: true, exterior: { v: 1, roof: { type: 'HIP', scope: 'TOP' } } satisfies HomeExterior } });
    expect(roofTypes(1).has('HIP')).toBe(true);
    expect(roofTypes(1).has('SHED')).toBe(false);
    await rerender({ extra: { skin: true, exterior: null } }); // an explicit "no settings" draft is the derived default, not the saved object
    expect(roofTypes(2).has('GABLE')).toBe(true);
  });

  it('disposes the geometries it made when the settings change and on unmount, and the materials with them', async () => {
    await render(OUT, home(), { skin: true });
    const before = geometries();
    const materials = skinMeshes().map((m) => propsOf(m).material as MeshStandardMaterial);
    const geoSpies = before.map((g) => vi.spyOn(g, 'dispose'));
    const matSpies = materials.map((m) => vi.spyOn(m, 'dispose'));
    await rerender({ extra: { skin: true, exterior: { v: 1, roof: { type: 'FLAT', scope: 'TOP' } } satisfies HomeExterior } });
    expect(geoSpies.every((s) => s.mock.calls.length >= 1)).toBe(true); // the old skin is released
    expect(matSpies.every((s) => s.mock.calls.length === 0)).toBe(true); // the materials live as long as the levels do
    const after = geometries();
    const afterSpies = after.map((g) => vi.spyOn(g, 'dispose'));
    const afterMats = skinMeshes().map((m) => propsOf(m).material as MeshStandardMaterial);
    const afterMatSpies = afterMats.map((m) => vi.spyOn(m, 'dispose'));
    act(() => root!.unmount());
    root = undefined;
    expect(afterSpies.every((s) => s.mock.calls.length >= 1)).toBe(true);
    expect(afterMatSpies.every((s) => s.mock.calls.length >= 1)).toBe(true);
  });
});

describe('the skin on the Evim fixture (real engine)', () => {
  it('draws every level with the budget numbers of the engine and keeps the shell out', async () => {
    await render(OUT, EVIM, { skin: true });
    const levels = new Set(skinMeshes().map((m) => m.getAttribute('name')!.split('-').pop()));
    expect(levels.size).toBe(2);
    for (const prefix of SHELL_PARTS) expect(names(prefix), prefix).toEqual([]);
    const triangles = geometries().reduce((n, g) => n + (g.index ? g.index.count : 0) / 3, 0);
    expect(triangles).toBeGreaterThan(300);
    expect(triangles).toBeLessThan(25_000); // the spec's HIGH budget for a 4-level home
    expect(skinMeshes().length).toBeLessThanOrEqual(12); // <= 6 draw calls per level
  });
});
