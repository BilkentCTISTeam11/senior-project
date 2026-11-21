// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { PerspectiveCamera, Vector3 } from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as engine from '@keyif/scene-engine';
import { useAuthStore } from '../auth/auth.store';
import { EmbedHomeView } from './EmbedHomeView';
import { resetEmbedForTests } from './host';
import evimFixture from '../../../../packages/scene-engine/src/__fixtures__/evimStairHome.json';

/**
 * P3-7 S11e: walking in the phone's embed (`/embed/home/:id`). The REAL HomeOverview is mounted (R3F mocked as in HomeOverview.walk.test): Gez for a
 * villa only, the touch joystick drives `stepHomeWalk`, Çık and the host's Back leave the walk, and no new bridge message exists.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const gl = vi.hoisted(() => ({ invalidate: vi.fn(), camera: undefined as unknown as PerspectiveCamera, canvas: undefined as unknown as HTMLCanvasElement }));
const frame = vi.hoisted(() => ({ cb: undefined as undefined | ((state: unknown, delta: number) => void) }));
const mocks = vi.hoisted(() => ({ home: undefined as unknown, steps: 0 }));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof engine>();
  return { ...actual, stepHomeWalk: (...a: Parameters<typeof actual.stepHomeWalk>) => { mocks.steps++; return actual.stepHomeWalk(...a); } };
});
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}:${Object.values(o).join(',')}` : key), i18n: { resolvedLanguage: 'en' } }),
}));
vi.mock('../rooms/homes.api', () => ({
  useHome: () => ({ data: mocks.home, error: undefined, isPending: false, refetch: vi.fn() }),
  useHomeContents: () => ({ data: undefined }),
}));
vi.mock('../rooms/overviewContents', () => ({ useOverviewContents: () => undefined }));
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children }: { children: ReactNode }) => <div data-testid="canvas">{children}</div>,
  useThree: (select: (s: unknown) => unknown) => select({ camera: gl.camera, invalidate: gl.invalidate, size: { width: 390, height: 700 }, gl: { domElement: gl.canvas } }),
  useFrame: (cb: (state: unknown, delta: number) => void) => { frame.cb = cb; },
}));
vi.mock('@react-three/drei', async () => {
  const React = await import('react');
  return {
    OrbitControls: React.forwardRef((_props: Record<string, unknown>, ref) => {
      React.useImperativeHandle(ref, () => ({ target: new Vector3(), update: () => {} }));
      return <div data-testid="orbit-controls" />;
    }),
  };
});

const villa = (extra: Record<string, unknown> = {}) => ({ id: 'villa', name: 'Villa', updatedAt: 'v1', ...structuredClone(evimFixture), ...extra });
let root: Root;
let container: HTMLElement;
const sent = vi.fn();
const messages = () => sent.mock.calls.map(([raw]) => JSON.parse(raw as string) as { type: string; path?: string });
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const receive = (raw: unknown) => act(async () => { window.__keyifHostReceive?.(raw); });
const tick = async (delta = 0.05, times = 1) => { for (let i = 0; i < times; i++) await act(async () => { frame.cb?.({ camera: gl.camera, invalidate: gl.invalidate }, delta); }); };
const token = () => `h.${btoa(JSON.stringify({ sub: 'u1', email: 'u@test.local', role: 'USER', exp: Date.now() / 1000 + 600 }))}.s`;
async function render(home: unknown = villa()) {
  mocks.home = home;
  const router = createMemoryRouter([{ path: '/embed/home/:id', element: <EmbedHomeView /> }], { initialEntries: ['/embed/home/villa?v=2'] });
  container = document.createElement('div');
  document.body.appendChild(container);
  await act(async () => { root = createRoot(container); root.render(<RouterProvider router={router} />); });
  // the lazy overview chunk (the first import is cold)
  for (let i = 0; i < 100 && !q('home-overview'); i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}
const enter = () => act(async () => { q('overview-walk-enter')!.click(); });

beforeEach(() => {
  resetEmbedForTests();
  useAuthStore.getState().setTokens({ accessToken: token() });
  window.ReactNativeWebView = { postMessage: sent };
  sent.mockClear();
  gl.camera = new PerspectiveCamera();
  gl.canvas = document.createElement('canvas');
  gl.invalidate.mockClear();
  frame.cb = undefined;
  mocks.steps = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { act(() => root?.unmount()); delete window.ReactNativeWebView; resetEmbedForTests(); document.body.innerHTML = ''; vi.restoreAllMocks(); });

it('shows Gez for a villa in the phone embed', async () => {
  await render();
  expect(q('overview-walk-enter')).not.toBeNull();
});

it('hides Gez for a flat (unit of a building with 2+ units) and for a single-level home', async () => {
  await render(villa({ buildingUnit: { buildingId: 'b', unitCount: 2 } }));
  expect(q('overview-walk-enter')).toBeNull();
  act(() => root.unmount());
  container.remove();
  const one = villa() as { levels: { id: string }[]; spaces: { levelId: string }[]; connections: unknown[] };
  const L1 = one.levels[0]!.id;
  one.levels = one.levels.filter((l) => l.id === L1);
  one.spaces = one.spaces.filter((s) => s.levelId === L1);
  one.connections = [];
  await render(one);
  expect(q('overview-walk-enter')).toBeNull();
});

it('Gez enters the walk inside the embed (full-viewport layer, no new bridge message)', async () => {
  await render();
  await enter();
  expect(q('walk-overlay')).not.toBeNull();
  expect(q('home-overview')!.className).toContain('h-dvh');
  expect(q('home-overview')!.className).toContain('touch-none'); // the WebView's own scroll / pull gestures never take the joystick
  expect(q('orbit-controls')).toBeNull();
  expect(messages().map((m) => m.type)).toEqual(['ready']); // entering the walk tells the host nothing
});

it('the touch joystick drives stepHomeWalk and moves the camera', async () => {
  await render();
  await enter();
  const stick = container.querySelector<HTMLElement>('[aria-label="editor.walkthrough.joystick"]')!;
  stick.getBoundingClientRect = () => ({ left: 0, top: 0, width: 88, height: 88, right: 88, bottom: 88, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  const x0 = gl.camera.position.x, z0 = gl.camera.position.z;
  expect(mocks.steps).toBe(0);
  await act(async () => { stick.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 44, clientY: 2 })); }); // pushed to the top = forward
  await tick(0.05, 12);
  expect(mocks.steps).toBeGreaterThan(0);
  expect(Math.hypot(gl.camera.position.x - x0, gl.camera.position.z - z0)).toBeGreaterThan(0.05);
  await act(async () => { stick.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true })); });
});

it('Çık leaves the walk onto the room the walker stood in', async () => {
  await render();
  await enter();
  await act(async () => { q('walk-exit')!.click(); });
  expect(q('walk-overlay')).toBeNull();
  expect(q('home-overview')!.dataset.stage).toBe('room');
});

it('the host Back (Android back / iOS swipe-back) leaves the walk first and keeps the screen; the next Back goes up as before', async () => {
  await render();
  await act(async () => { q('overview-walk-enter')!.click(); });
  expect(q('walk-overlay')).not.toBeNull();
  sent.mockClear();
  await receive({ type: 'host/back' });
  expect(q('walk-overlay')).toBeNull();
  expect(q('orbit-controls')).not.toBeNull(); // back on the overview
  const out = messages();
  expect(out).toHaveLength(1);
  expect(out[0]!.type).toBe('nav');
  expect(out[0]!.path).toBe('/embed/home/villa?v=2'); // its own path: the host cancels its close timer, the screen stays
  // Not walking any more: Back is the overview's (at the top stage it asks the host to close the screen).
  sent.mockClear();
  await receive({ type: 'host/back' });
  expect(messages().at(-1)).toMatchObject({ type: 'nav' });
});
