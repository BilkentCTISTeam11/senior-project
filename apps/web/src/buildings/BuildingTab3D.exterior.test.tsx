// @vitest-environment jsdom
// P3-8e S5: the exterior behind `?exterior=1` on the building page's 3D tab, in the DOM stand-in harness of BuildingTab3D.test.tsx (R3F renders its
// children as plain DOM elements): flag off = today's page and nothing is requested; flag on + capability = the skin group, the surroundings, the card;
// isolating a level shows today's prisms again; a missing capability or a failing facade leaves today's view.
import type { ReactNode } from 'react';
import { PerspectiveCamera } from 'three';
import { syntheticBuildingRooms } from '@keyif/scene-engine';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { BuildingPage } from '../pages/BuildingPage';
import { click, flush, mount } from './testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ calls: [] as string[], capabilities: ['building-exterior@1'] as string[], facadeFails: false, healthCalls: 0 }));
const three = vi.hoisted(() => ({ camera: undefined as unknown as PerspectiveCamera }));
vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof Client>();
  const at = '2026-11-01T00:00:00.000Z';
  return {
    ...actual,
    api: async (path: string) => {
      state.calls.push(path);
      if (path === '/buildings/b1') {
        return {
          building: { id: 'b1', name: 'Güneş Apt', blockName: null, kind: 'RESIDENTIAL', northAngle: null, exterior: null, createdAt: at, updatedAt: at },
          levels: [{ id: 'L0', name: 'Zemin', kind: 'GROUND', sortOrder: 0, elevation: 0 }],
          units: [],
          schedule: { areaBasis: 'HOME_AREA_TABLE', areaBasisNote: '', areaLabel: '', rows: [], totals: { unitCount: 0, removedCount: 0, netArea: 0, openArea: 0, perLevel: [], unmapped: { netArea: 0, openArea: 0 }, note: '' }, toleranceNote: '', notice: '' },
        };
      }
      if (path.startsWith('/buildings/b1/footprints')) return { levelId: 'L0', units: [] };
      if (path === '/buildings/b1/massing') return structuredClone((await import('./buildingView3dKit')).smallBody());
      if (path === '/buildings/b1/facade') {
        if (state.facadeFails) throw new Error('facade down');
        return structuredClone(syntheticBuildingRooms({ levels: 3, unitsPerLevel: 2, roomsPerUnit: 2, seed: 1 }));
      }
      if (path === '/homes') return [];
      return undefined;
    },
    apiDownload: async () => undefined,
  };
});
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children }: { children: ReactNode }) => <div data-testid="canvas">{children}</div>,
  useThree: (select: (s: unknown) => unknown) => select({ camera: three.camera, invalidate() {}, gl: {}, scene: undefined, size: { width: 800, height: 600 } }),
  useFrame: () => {},
}));
vi.mock('@react-three/drei', () => ({ OrbitControls: () => null }));

beforeEach(() => {
  three.camera = new PerspectiveCamera();
  state.calls.length = 0;
  state.capabilities = ['building-exterior@1'];
  state.facadeFails = false;
  state.healthCalls = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async () => { state.healthCalls++; return new Response(JSON.stringify({ capabilities: state.capabilities }), { status: 200 }); }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const settle = async (n = 6) => { for (let i = 0; i < n; i++) await flush(); };
const until = async (cond: () => boolean, ms = 8000) => {
  for (const start = Date.now(); !cond() && Date.now() - start < ms; ) await new Promise((r) => setTimeout(r, 25)).then(flush);
};
const routes = [{ path: '/buildings/:id', Component: BuildingPage }, { path: '/homes/:id', Component: () => <p>home page</p> }];
const open3d = async (entry: string) => {
  const m = await mount(routes, entry, 'tr');
  await settle();
  await click([...m.element.querySelectorAll<HTMLButtonElement>('[role="tab"]')][1]!);
  await until(() => m.element.querySelector('[data-testid="building-3d"]') !== null);
  return m;
};
const view = (el: Element) => el.querySelector<HTMLElement>('[data-testid="building-3d"]')!;
const skinMeshes = (el: Element) => el.querySelectorAll('[name^="building-skin-"]');

it('flag off: today\'s view, no exterior attributes, no card, no /health read and no facade request', async () => {
  const { element, done } = await open3d('/buildings/b1');
  expect(view(element).getAttribute('data-exterior')).toBeNull();
  expect(skinMeshes(element)).toHaveLength(0);
  expect(element.querySelector('[data-testid="building-exterior-card"]')).toBeNull();
  expect(state.healthCalls).toBe(0);
  expect(state.calls.some((p) => p.endsWith('/facade'))).toBe(false);
  done();
}, 20_000);

it('flag on + capability: the skin draws (at most six meshes), the card shows, the approximate label shows; the card is the 3D tab\'s only', async () => {
  const { element, done } = await open3d('/buildings/b1?exterior=1');
  await until(() => view(element).getAttribute('data-exterior') === 'on');
  expect(view(element).getAttribute('data-exterior')).toBe('on');
  expect(view(element).getAttribute('data-exterior-shown')).toBe('1');
  expect(Number(view(element).getAttribute('data-exterior-triangles'))).toBeGreaterThan(0);
  const meshes = skinMeshes(element);
  expect(meshes.length).toBeGreaterThan(0);
  expect(meshes.length).toBeLessThanOrEqual(6);
  expect(view(element).getAttribute('data-road')).toBe('0'); // no entrance marked: no road
  expect(view(element).getAttribute('data-entrance')).toBe('0');
  expect(element.querySelector('[data-testid="building-exterior-card"]')).not.toBeNull();
  expect(element.querySelector('[data-testid="building-exterior-approx"]')).not.toBeNull();
  // The unit prisms are still there as pick proxies (tap-to-fly keeps working); the slab and edge meshes are not drawn under the skin.
  expect(element.querySelector('[name^="level-units-"]')).not.toBeNull();
  expect(element.querySelector('[name^="level-slab-"]')).toBeNull();
  // Back to the plan tab: the card is gone with the view.
  await click(element.querySelector<HTMLButtonElement>('#building-tab-plan'));
  expect(element.querySelector('[data-testid="building-exterior-card"]')).toBeNull();
  done();
}, 20_000);

it('isolating a level hides the skin and shows that level as today; "all levels" brings the skin back', async () => {
  const { element, done } = await open3d('/buildings/b1?exterior=1');
  await until(() => view(element).getAttribute('data-exterior') === 'on');
  const chips = [...element.querySelectorAll<HTMLButtonElement>('[role="group"] button')];
  const zemin = chips.find((b) => b.textContent === 'Zemin');
  expect(zemin).toBeDefined();
  await click(zemin!);
  expect(view(element).getAttribute('data-exterior-shown')).toBe('0');
  expect(skinMeshes(element)).toHaveLength(0);
  expect(element.querySelector('[name^="level-slab-"]')).not.toBeNull();
  await click(chips.find((b) => b.textContent === 'Tüm katlar')!);
  expect(view(element).getAttribute('data-exterior-shown')).toBe('1');
  expect(skinMeshes(element).length).toBeGreaterThan(0);
  done();
}, 20_000);

it('flag on but no capability: today\'s view, no card, no facade request', async () => {
  state.capabilities = ['building-massing@1'];
  const { element, done } = await open3d('/buildings/b1?exterior=1');
  await settle();
  expect(view(element).getAttribute('data-exterior')).toBeNull();
  expect(skinMeshes(element)).toHaveLength(0);
  expect(element.querySelector('[data-testid="building-exterior-card"]')).toBeNull();
  expect(state.calls.some((p) => p.endsWith('/facade'))).toBe(false);
  done();
}, 20_000);

it('a failing facade read leaves today\'s view (fallback) and offers a retry in the card', async () => {
  state.facadeFails = true;
  const { element, done } = await open3d('/buildings/b1?exterior=1');
  await until(() => view(element).getAttribute('data-exterior') === 'fallback');
  expect(view(element).getAttribute('data-exterior')).toBe('fallback');
  expect(skinMeshes(element)).toHaveLength(0);
  expect(element.querySelector('[name^="level-slab-"]')).not.toBeNull();
  expect(element.querySelector('[data-testid="building-exterior-card"]')!.textContent).toContain('Cephe verisi yüklenemedi');
  done();
}, 20_000);
