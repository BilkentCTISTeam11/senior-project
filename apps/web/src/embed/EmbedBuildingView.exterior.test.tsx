// @vitest-environment jsdom
// P3-8e S6: the phone's building embed draws the exterior skin and surroundings behind `?exterior=1` and the capability `building-exterior@1`
// (same gate as the web page), read-only: no "Dış görünüm" card. Flag off = today's embed, no /health read and no facade request.
import type { ReactNode } from 'react';
import { PerspectiveCamera, BufferGeometry } from 'three';
import { syntheticBuildingRooms } from '@keyif/scene-engine';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { useAuthStore } from '../auth/auth.store';
import { smallBody } from '../buildings/buildingView3dKit';
import { flush, mount } from '../buildings/testkit';
import { EmbedBuildingView } from './EmbedBuildingView';
import { resetEmbedForTests } from './host';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ calls: [] as string[], capabilities: ['building-exterior@1'] as string[], healthCalls: 0 }));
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
      if (path === '/buildings/b1/massing') return structuredClone(smallBody());
      if (path === '/buildings/b1/facade') return structuredClone(syntheticBuildingRooms({ levels: 3, unitsPerLevel: 2, roomsPerUnit: 2, seed: 1 }));
      throw new Error(`unexpected request ${path}`);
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

const token = () => `h.${btoa(JSON.stringify({ sub: 'u1', email: 'u@test.local', role: 'USER', exp: Date.now() / 1000 + 600 }))}.s`;
const until = async (cond: () => boolean, ms = 8000) => {
  for (const start = Date.now(); !cond() && Date.now() - start < ms; ) await new Promise((r) => setTimeout(r, 25)).then(flush);
};
const routes = [{ path: '/embed/building/:id', Component: EmbedBuildingView }, { path: '*', Component: () => <p>outside</p> }];
const view = (el: Element) => el.querySelector<HTMLElement>('[data-testid="building-3d"]');
const skinMeshes = (el: Element) => el.querySelectorAll('[name^="building-skin-"]');

beforeEach(() => {
  resetEmbedForTests();
  three.camera = new PerspectiveCamera();
  state.calls.length = 0;
  state.capabilities = ['building-exterior@1'];
  state.healthCalls = 0;
  useAuthStore.getState().setTokens({ accessToken: token() });
  window.ReactNativeWebView = { postMessage: vi.fn() };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async () => { state.healthCalls++; return new Response(JSON.stringify({ capabilities: state.capabilities }), { status: 200 }); }));
});
afterEach(() => {
  delete window.ReactNativeWebView;
  useAuthStore.getState().clear?.();
  resetEmbedForTests();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('flag off: today\'s embed, no exterior attributes, no /health read and no facade request', async () => {
  const { element, done } = await mount(routes, '/embed/building/b1', 'tr');
  await until(() => view(element) !== null);
  expect(view(element)!.getAttribute('data-exterior')).toBeNull();
  expect(skinMeshes(element)).toHaveLength(0);
  expect(state.healthCalls).toBe(0);
  expect(state.calls.some((p) => p.endsWith('/facade'))).toBe(false);
  done();
}, 20_000);

it('?exterior=0 is off like no flag', async () => {
  const { element, done } = await mount(routes, '/embed/building/b1?exterior=0', 'tr');
  await until(() => view(element) !== null);
  await flush();
  expect(view(element)!.getAttribute('data-exterior')).toBeNull();
  expect(state.calls.some((p) => p.endsWith('/facade'))).toBe(false);
  done();
}, 20_000);

it('flag on + capability: the skin draws (at most six meshes), read-only: no exterior card, no entrance marking', async () => {
  const { element, done } = await mount(routes, '/embed/building/b1?exterior=1', 'tr');
  await until(() => view(element)?.getAttribute('data-exterior') === 'on');
  const v = view(element)!;
  expect(v.getAttribute('data-exterior')).toBe('on');
  expect(v.getAttribute('data-exterior-shown')).toBe('1');
  expect(Number(v.getAttribute('data-exterior-triangles'))).toBeGreaterThan(0);
  expect(skinMeshes(element).length).toBeGreaterThan(0);
  expect(skinMeshes(element).length).toBeLessThanOrEqual(6);
  expect(v.getAttribute('data-marking')).toBe('0');
  expect(element.querySelector('[data-testid="building-exterior-card"]')).toBeNull();
  expect(state.calls.filter((p) => p === '/buildings/b1/facade')).toHaveLength(1);
  done();
}, 20_000);

it('flag on but no capability: today\'s embed and no facade request', async () => {
  state.capabilities = ['building-massing@1'];
  const { element, done } = await mount(routes, '/embed/building/b1?exterior=1', 'tr');
  await until(() => view(element) !== null);
  for (let i = 0; i < 6; i++) await flush();
  expect(view(element)!.getAttribute('data-exterior')).toBeNull();
  expect(skinMeshes(element)).toHaveLength(0);
  expect(state.calls.some((p) => p.endsWith('/facade'))).toBe(false);
  done();
}, 20_000);

it('disposes the skin geometry on unmount', async () => {
  const { element, done } = await mount(routes, '/embed/building/b1?exterior=1', 'tr');
  await until(() => view(element)?.getAttribute('data-exterior') === 'on');
  expect(skinMeshes(element).length).toBeGreaterThan(0);
  const dispose = vi.spyOn(BufferGeometry.prototype, 'dispose');
  dispose.mockClear();
  done();
  expect(dispose).toHaveBeenCalled();
}, 20_000);
