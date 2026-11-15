// @vitest-environment jsdom
// P3-8a Rev 3 R3-8: `/embed/building/:id`, the read-only 3D building view in the phone's WebView. The view itself is tested in
// buildings/BuildingView3D.test.tsx (R3F is the same DOM stand-in here); this file tests the host bridge around it: the token wait, ready,
// auth loss, errors, "Evi aç" as `buildingUnit/open` instead of an in-WebView navigation, and that nothing editable is on the page.
import type { ReactNode } from 'react';
import { act } from 'react';
import { PerspectiveCamera } from 'three';
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest';
import type * as Client from '../api/client';
import { ApiError } from '../api/client';
import { useAuthStore } from '../auth/auth.store';
import { smallBody } from '../buildings/buildingView3dKit';
import { buttonByText, click, flush, mount, type } from '../buildings/testkit';
import { EmbedBuildingView } from './EmbedBuildingView';
import { resetEmbedForTests } from './host';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({ calls: [] as string[], fail: {} as Record<string, unknown> }));
const three = vi.hoisted(() => ({ camera: undefined as unknown as PerspectiveCamera, frameloop: '' }));
vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof Client>();
  const at = '2026-11-01T00:00:00.000Z';
  return {
    ...actual,
    api: async (path: string) => {
      api.calls.push(path);
      const failure = api.fail[path];
      if (failure) throw failure;
      if (path === '/buildings/b1') {
        return {
          building: { id: 'b1', name: 'Güneş Apt', blockName: null, kind: 'RESIDENTIAL', northAngle: null, createdAt: at, updatedAt: at },
          levels: [
            { id: 'L0', name: 'Zemin', kind: 'GROUND', sortOrder: 0, elevation: 0 },
            { id: 'L1', name: '1. Kat', kind: 'NORMAL', sortOrder: 1, elevation: 3 },
            { id: 'L2', name: '2. Kat', kind: 'NORMAL', sortOrder: 2, elevation: 6 },
          ],
          units: [],
          schedule: { areaBasis: 'HOME_AREA_TABLE', areaBasisNote: '', areaLabel: '', rows: [], totals: { unitCount: 0, removedCount: 0, netArea: 0, openArea: 0, perLevel: [], unmapped: { netArea: 0, openArea: 0 }, note: '' }, toleranceNote: '', notice: '' },
        };
      }
      if (path === '/buildings/b1/massing') return structuredClone(smallBody());
      throw new Error(`unexpected request ${path}`);
    },
    apiDownload: async () => undefined,
  };
});
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, frameloop }: { children: ReactNode; frameloop?: string }) => {
    three.frameloop = frameloop ?? '';
    return <div data-testid="canvas" data-frameloop={frameloop}>{children}</div>;
  },
  useThree: (select: (s: unknown) => unknown) => select({ camera: three.camera, invalidate() {}, gl: { info: { render: { calls: 0, triangles: 0 } } }, size: { width: 800, height: 600 } }),
  useFrame: () => {},
}));
vi.mock('@react-three/drei', () => ({ OrbitControls: () => null }));

const token = () => `h.${btoa(JSON.stringify({ sub: 'u1', email: 'u@test.local', role: 'USER', exp: Date.now() / 1000 + 600 }))}.s`;
const messages = (spy: Mock<(message: string) => void>) => spy.mock.calls.map(([raw]) => JSON.parse(raw as string) as { type: string; [key: string]: unknown });
const until = async (cond: () => boolean, ms = 8000) => {
  for (const start = Date.now(); !cond() && Date.now() - start < ms; ) await new Promise((r) => setTimeout(r, 25)).then(flush);
};
const receive = (raw: unknown) => act(async () => { window.__keyifHostReceive?.(raw); });
const routes = [
  { path: '/embed/building/:id', Component: EmbedBuildingView },
  { path: '/buildings/:id', Component: () => <p data-testid="web-building">web building</p> },
  { path: '/homes/:id', Component: () => <p data-testid="web-home">web home</p> },
  { path: '*', Component: () => <p>outside</p> },
];
const view3d = (el: Element) => el.querySelector('[data-testid="building-3d"]');
let postMessage: Mock<(message: string) => void>;

beforeEach(() => {
  resetEmbedForTests();
  api.calls.length = 0;
  api.fail = {};
  three.camera = new PerspectiveCamera();
  useAuthStore.getState().setTokens({ accessToken: token() });
  postMessage = vi.fn<(message: string) => void>();
  window.ReactNativeWebView = { postMessage };
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  delete window.ReactNativeWebView;
  useAuthStore.getState().clear?.();
  resetEmbedForTests();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

it('renders the 3D building view with the building\'s level names, posts ready once and asks for the detail and the massing once each', async () => {
  const { element, done } = await mount(routes, '/embed/building/b1', 'tr');
  await until(() => view3d(element) !== null);
  expect(view3d(element)).not.toBeNull();
  expect(element.textContent).toContain('1. Kat'); // the level chips use the names of GET /buildings/:id
  expect(messages(postMessage)).toEqual([{ type: 'ready' }]);
  expect(api.calls.filter((p) => p === '/buildings/b1')).toHaveLength(1);
  expect(api.calls.filter((p) => p === '/buildings/b1/massing')).toHaveLength(1);
  done();
});

it('read only: no tabs, plan, schedule, CSV, footprints, home read or share, and the only page to host messages are ready (and perf under ?perf=1)', async () => {
  const { element, done } = await mount(routes, '/embed/building/b1', 'tr');
  await until(() => view3d(element) !== null);
  expect(element.querySelector('[role="tab"]')).toBeNull();
  expect(element.querySelector('[data-testid="building-plan"]')).toBeNull();
  expect(api.calls.every((p) => p === '/buildings/b1' || p === '/buildings/b1/massing')).toBe(true);
  expect(buttonByText(element, 'Yerleştir')).toBeNull();
  expect(element.textContent).not.toMatch(/CSV|Tapu|BB no|Kaydet|Sil/);
  expect(messages(postMessage).map((m) => m.type)).toEqual(['ready']);
  done();
});

it('without a principal it waits for the host token: nothing is requested, then the view loads once the token arrives', async () => {
  useAuthStore.getState().clear?.();
  const { element, done } = await mount(routes, '/embed/building/b1', 'tr');
  await flush();
  expect(element.textContent).toContain('Yükleniyor');
  expect(api.calls).toEqual([]);
  expect(messages(postMessage).map((m) => m.type)).toEqual(['ready']); // the host sends the token after ready
  await act(async () => { useAuthStore.getState().setTokens({ accessToken: token() }); });
  await until(() => view3d(element) !== null);
  expect(api.calls.filter((p) => p === '/buildings/b1')).toHaveLength(1);
  done();
});

it('outside the app (no host) the page is the normal building page', async () => {
  delete window.ReactNativeWebView;
  resetEmbedForTests();
  const { element, router, done } = await mount(routes, '/embed/building/b1', 'tr');
  await flush();
  expect(router.state.location.pathname).toBe('/buildings/b1');
  expect(element.querySelector('[data-testid="web-building"]')).not.toBeNull();
  expect(api.calls).toEqual([]);
  done();
});

it('"Evi aç" posts buildingUnit/open once with the unit\'s home id and does not navigate inside the WebView', async () => {
  const { element, router, done } = await mount(routes, '/embed/building/b1', 'tr');
  await until(() => view3d(element) !== null);
  await type(element.querySelector('select'), 'H3');
  const card = element.querySelector('[data-testid="unit-card"]')!;
  expect(card.textContent).toContain('Daire 3');
  await click(buttonByText(card, 'Evi aç'));
  await flush();
  expect(messages(postMessage).filter((m) => m.type === 'buildingUnit/open')).toEqual([{ type: 'buildingUnit/open', homeId: 'H3' }]);
  expect(messages(postMessage).filter((m) => m.type === 'nav')).toEqual([]); // not the plain nav message: it would close the screen
  expect(router.state.location.pathname).toBe('/embed/building/b1');
  expect(element.querySelector('[data-testid="web-home"]')).toBeNull();
  expect(element.querySelector('[data-testid="unit-card"]')).not.toBeNull(); // the building is still there when the user comes back
  done();
});

it('a second tap on "Evi aç" is a second message (the host owns de-duplication); another unit posts its own id', async () => {
  const { element, done } = await mount(routes, '/embed/building/b1', 'tr');
  await until(() => view3d(element) !== null);
  await type(element.querySelector('select'), 'H1');
  await click(buttonByText(element.querySelector('[data-testid="unit-card"]')!, 'Evi aç'));
  await type(element.querySelector('select'), 'H4');
  await click(buttonByText(element.querySelector('[data-testid="unit-card"]')!, 'Evi aç'));
  expect(messages(postMessage).filter((m) => m.type === 'buildingUnit/open').map((m) => m.homeId)).toEqual(['H1', 'H4']);
  done();
});

it('any other navigation is handed to the host as nav (the page never leaves)', async () => {
  const { element, router, done } = await mount(routes, '/embed/building/b1', 'tr');
  await until(() => view3d(element) !== null);
  await act(async () => { void router.navigate('/rooms'); });
  await flush();
  expect(messages(postMessage)).toContainEqual({ type: 'nav', path: '/rooms' });
  expect(router.state.location.pathname).toBe('/embed/building/b1');
  done();
});

it('host/back asks the host to close the screen (no in-page history)', async () => {
  const { element, done } = await mount(routes, '/embed/building/b1', 'tr');
  await until(() => view3d(element) !== null);
  await receive({ type: 'host/back' });
  expect(messages(postMessage)).toContainEqual({ type: 'nav', path: '/' });
  done();
});

it('a 401 posts nav /login once and keeps the loading state', async () => {
  api.fail['/buildings/b1'] = new ApiError({ statusCode: 401, code: 'UNAUTHORIZED', message: 'no' });
  const { element, done } = await mount(routes, '/embed/building/b1', 'tr');
  await until(() => messages(postMessage).some((m) => m.type === 'nav'));
  await flush();
  expect(messages(postMessage).filter((m) => m.type === 'nav' && m.path === '/login')).toHaveLength(1);
  expect(element.textContent).toContain('Yükleniyor');
  done();
});

it('a 401 of the massing request (the building read was fine) posts nav /login once and keeps the loading state, not the retry alert', async () => {
  api.fail['/buildings/b1/massing'] = new ApiError({ statusCode: 401, code: 'UNAUTHORIZED', message: 'no' });
  const { element, done } = await mount(routes, '/embed/building/b1', 'tr');
  await until(() => messages(postMessage).some((m) => m.type === 'nav'));
  await flush();
  expect(messages(postMessage).filter((m) => m.type === 'nav' && m.path === '/login')).toHaveLength(1);
  expect(element.textContent).toContain('Yükleniyor');
  expect(element.querySelector('[role="alert"]')).toBeNull();
  done();
});

it('a 403 of the massing request says the building is not available (like the building read), without a retry', async () => {
  api.fail['/buildings/b1/massing'] = new ApiError({ statusCode: 403, code: 'FORBIDDEN', message: 'no' });
  const { element, done } = await mount(routes, '/embed/building/b1', 'tr');
  await until(() => element.querySelector('[role="alert"]') !== null);
  expect(element.querySelector('[role="alert"]')!.textContent).toContain('Bina bulunamadı');
  expect(element.querySelector('button')).toBeNull();
  done();
});

it('losing the principal after a good load asks the host to sign in again', async () => {
  const { element, done } = await mount(routes, '/embed/building/b1', 'tr');
  await until(() => view3d(element) !== null);
  await act(async () => { useAuthStore.getState().clear?.(); });
  expect(messages(postMessage).filter((m) => m.type === 'nav' && m.path === '/login')).toHaveLength(1);
  done();
});

it('a failed load shows the error with a retry that asks again', async () => {
  api.fail['/buildings/b1'] = new ApiError({ statusCode: 500, code: 'INTERNAL', message: 'boom' });
  const { element, done } = await mount(routes, '/embed/building/b1', 'tr');
  await until(() => element.querySelector('[role="alert"]') !== null);
  expect(element.querySelector('[role="alert"]')!.textContent).toContain('Bina yüklenemedi');
  const callsBefore = api.calls.length;
  api.fail = {};
  await click(buttonByText(element, 'Tekrar dene'));
  await until(() => view3d(element) !== null);
  expect(api.calls.length).toBeGreaterThan(callsBefore);
  done();
});

it('a missing building (404) says so and has no retry', async () => {
  api.fail['/buildings/b1'] = new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'gone' });
  const { element, done } = await mount(routes, '/embed/building/b1', 'tr');
  await until(() => element.querySelector('[role="alert"]') !== null);
  expect(element.querySelector('[role="alert"]')!.textContent).toContain('Bina bulunamadı');
  expect(element.querySelector('button')).toBeNull();
  done();
});

it('?perf=1 turns on continuous rendering (the R3.7 gate), without it the canvas renders on demand', async () => {
  const first = await mount(routes, '/embed/building/b1', 'tr');
  await until(() => view3d(first.element) !== null);
  expect(three.frameloop).toBe('demand');
  first.done();
  const second = await mount(routes, '/embed/building/b1?perf=1', 'tr');
  await until(() => view3d(second.element) !== null);
  expect(three.frameloop).toBe('always');
  second.done();
});
