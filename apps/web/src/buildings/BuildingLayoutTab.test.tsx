// @vitest-environment jsdom
// P3-8a Rev 3 R3-7: the "Yerleştir" tab of the building page opens the layout mode and keeps its draft while another tab shows.
import { beforeEach, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { BuildingPage } from '../pages/BuildingPage';
import { click, flush, mount } from './testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ handler: (_path: string, _method: string): unknown => undefined }));
vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof Client>();
  return { ...actual, api: async (path: string, o: { method?: string } = {}) => state.handler(path, o.method ?? 'GET'), apiDownload: async () => undefined };
});

const at = '2026-11-01T00:00:00.000Z';
const detail = {
  building: { id: 'b1', name: 'Güneş', blockName: null, kind: 'RESIDENTIAL', northAngle: null, createdAt: at, updatedAt: at },
  levels: [{ id: 'l0', name: 'Zemin', kind: 'GROUND', sortOrder: 0, elevation: 0 }],
  units: [{ homeId: 'hA', name: 'Ev A', kind: 'FLAT', unitNo: '1', bbNo: null, deedGrossArea: null, placement: { bx: 0, bz: 0, bRotationY: 0 }, by: 0, mappings: [{ homeLevelId: 'hl', buildingLevelId: 'l0' }], removed: false, createdAt: at, updatedAt: at, warnings: [], roomSummary: null }],
  schedule: { areaBasis: 'HOME_AREA_TABLE', areaBasisNote: '', areaLabel: '', rows: [], totals: { unitCount: 0, removedCount: 0, netArea: 0, openArea: 0, perLevel: [], unmapped: { netArea: 0, openArea: 0 }, note: '' }, toleranceNote: '', notice: '' },
};
beforeEach(() => {
  state.handler = (path) => {
    if (path === '/buildings/b1') return detail;
    if (path.startsWith('/buildings/b1/footprints')) return { levelId: 'l0', units: [{ homeId: 'hA', placement: detail.units[0]!.placement, by: 0, fallback: false, outline: [[[[0, 0], [10, 0], [10, 8], [0, 8]]]] }] };
    if (path === '/homes') return [];
    return undefined;
  };
});
const routes = [{ path: '/buildings/:id', Component: BuildingPage }];
const settle = async () => { for (let i = 0; i < 4; i++) await flush(); };
const tabButton = (root: Element, id: string) => root.querySelector<HTMLButtonElement>(`#building-tab-${id}`)!;

it('the layout tab is enabled, opens the layout on a click and keeps it (hidden) while the plan shows', async () => {
  const { element, done } = await mount(routes, '/buildings/b1', 'en');
  await settle();
  expect(tabButton(element, 'layout').disabled).toBe(false);
  expect(element.querySelector('#building-panel-layout')).toBeNull(); // nothing is loaded before the tab is opened
  await click(tabButton(element, 'layout'));
  await settle();
  const panel = element.querySelector<HTMLElement>('#building-panel-layout')!;
  expect(panel.hidden).toBe(false);
  expect(panel.getAttribute('role')).toBe('tabpanel');
  expect(tabButton(element, 'layout').getAttribute('aria-selected')).toBe('true');
  expect(element.querySelector('[data-testid="layout-unit-hA"]')).not.toBeNull();
  await click(tabButton(element, 'plan'));
  expect(element.querySelector<HTMLElement>('#building-panel-layout')!.hidden).toBe(true); // mounted, not shown
  expect(element.querySelector('#building-panel-plan')).not.toBeNull();
  await click(tabButton(element, 'layout'));
  expect(element.querySelector<HTMLElement>('#building-panel-layout')!.hidden).toBe(false);
  done();
});

it('an unsaved draft survives a tab switch', async () => {
  const { element, done } = await mount(routes, '/buildings/b1', 'en');
  await settle();
  await click(tabButton(element, 'layout'));
  await settle();
  const unit = element.querySelector('[data-testid="layout-unit-hA"]')!;
  const { act } = await import('react');
  await act(async () => { unit.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 5, clientY: 5 })); });
  await act(async () => { element.querySelector('[data-testid="layout-plan"]')!.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 })); });
  await act(async () => { unit.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })); });
  expect(element.querySelector('[data-testid="layout-changed"]')!.textContent).toBe('1 unit changed');
  await click(tabButton(element, 'plan'));
  await click(tabButton(element, 'layout'));
  expect(element.querySelector('[data-testid="layout-changed"]')!.textContent).toBe('1 unit changed');
  done();
});
