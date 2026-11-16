// @vitest-environment jsdom
// P3-8a Rev 3 R3-6: the "3D" tab of the building page is enabled, reachable with the keyboard, loads the lazy view only when opened,
// and asks for the massing only then. (The view itself is tested in BuildingView3D.test.tsx; R3F is the DOM stand-in here too.)
import type { ReactNode } from 'react';
import { PerspectiveCamera } from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { BuildingPage } from '../pages/BuildingPage';
import { click, flush, mount } from './testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ calls: [] as string[] }));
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
          building: { id: 'b1', name: 'Güneş Apt', blockName: null, kind: 'RESIDENTIAL', northAngle: null, createdAt: at, updatedAt: at },
          levels: [{ id: 'L0', name: 'Zemin', kind: 'GROUND', sortOrder: 0, elevation: 0 }],
          units: [],
          schedule: { areaBasis: 'HOME_AREA_TABLE', areaBasisNote: '', areaLabel: '', rows: [], totals: { unitCount: 0, removedCount: 0, netArea: 0, openArea: 0, perLevel: [], unmapped: { netArea: 0, openArea: 0 }, note: '' }, toleranceNote: '', notice: '' },
        };
      }
      if (path.startsWith('/buildings/b1/footprints')) return { levelId: 'L0', units: [] };
      if (path === '/buildings/b1/massing') return structuredClone((await import('./buildingView3dKit')).smallBody());
      if (path === '/homes') return [];
      return undefined;
    },
    apiDownload: async () => undefined,
  };
});
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children }: { children: ReactNode }) => <div data-testid="canvas">{children}</div>,
  useThree: (select: (s: unknown) => unknown) => select({ camera: three.camera, invalidate() {}, gl: {}, size: { width: 800, height: 600 } }),
  useFrame: () => {},
}));
vi.mock('@react-three/drei', () => ({ OrbitControls: () => null }));

beforeEach(() => { three.camera = new PerspectiveCamera(); state.calls.length = 0; vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

const settle = async (n = 6) => { for (let i = 0; i < n; i++) await flush(); };
/** The lazy chunk is transformed on first use, which takes real time: poll instead of counting ticks. */
const until = async (cond: () => boolean, ms = 8000) => {
  for (const start = Date.now(); !cond() && Date.now() - start < ms; ) await new Promise((r) => setTimeout(r, 25)).then(flush);
};
const routes = [{ path: '/buildings/:id', Component: BuildingPage }, { path: '/homes/:id', Component: () => <p>home page</p> }];
const tabsOf = (el: Element) => [...el.querySelectorAll<HTMLButtonElement>('[role="tab"]')];

it('the 3D tab is enabled and keyboard reachable; opening it loads the view and the massing, Plan brings the plan back', async () => {
  const { element, done } = await mount(routes, '/buildings/b1', 'tr');
  await settle();
  const [plan, view3d] = tabsOf(element);
  expect(view3d!.textContent).toBe('3B');
  expect(view3d!.disabled).toBe(false);
  expect(view3d!.tabIndex).toBe(0);
  view3d!.focus();
  expect(document.activeElement).toBe(view3d);
  expect(plan!.getAttribute('aria-selected')).toBe('true');
  expect(element.querySelector('[data-testid="building-plan"]') ?? element.querySelector('[aria-labelledby="plan-title"]')).not.toBeNull();
  expect(state.calls.some((p) => p.endsWith('/massing'))).toBe(false); // not asked for until the tab opens

  await click(view3d!);
  await until(() => element.querySelector('[data-testid="building-3d"]') !== null);
  expect(view3d!.getAttribute('aria-selected')).toBe('true');
  expect(plan!.getAttribute('aria-selected')).toBe('false');
  const panel = element.querySelector('[role="tabpanel"]')!;
  expect(panel.getAttribute('aria-labelledby')).toBe(view3d!.id);
  expect(view3d!.getAttribute('aria-controls')).toBe(panel.id);
  expect(state.calls.filter((p) => p.endsWith('/massing'))).toHaveLength(1);
  expect(panel.querySelector('[data-testid="building-3d"]')).not.toBeNull();
  expect(element.querySelector('[aria-labelledby="plan-title"]')).toBeNull();

  await click(plan!);
  expect(panel.isConnected).toBe(false); // the 3D panel (and its canvas) is gone
  expect(element.querySelector('[role="tabpanel"]')!.getAttribute('aria-labelledby')).toBe(plan!.id);
  expect(element.querySelector('[data-testid="building-3d"]')).toBeNull();
  done();
}, 20_000);
