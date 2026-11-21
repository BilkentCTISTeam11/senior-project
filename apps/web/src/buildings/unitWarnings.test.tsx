// @vitest-environment jsdom
// P3-8a Rev 3 R3-5b: the unit warnings and the "3+1" summary in the units table, the unit form and the schedule.
import { beforeEach, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { BuildingPage } from '../pages/BuildingPage';
import { click, flush, mount } from './testkit';
import { mergePlacementUnits } from './buildings.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ handler: (_path: string, _method: string): unknown => undefined }));
vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof Client>();
  return {
    ...actual,
    api: async (path: string, options: { method?: string } = {}) => {
      const result = state.handler(path, options.method ?? 'GET');
      if (result instanceof Error) throw result;
      return result;
    },
    apiDownload: async () => undefined,
  };
});

const at = '2026-11-01T00:00:00.000Z';
const levels = [
  { id: 'l0', name: 'Zemin', kind: 'GROUND', sortOrder: 0, elevation: 0 },
  { id: 'l1', name: '1. Kat', kind: 'NORMAL', sortOrder: 1, elevation: 3 },
];
const unit = (homeId: string, over: Record<string, unknown> = {}) => ({
  homeId, name: `Ev ${homeId}`, kind: 'FLAT', unitNo: homeId.toUpperCase(), bbNo: null, deedGrossArea: null, placement: null, by: 0, mappings: [],
  removed: false, createdAt: at, updatedAt: at, warnings: [], roomSummary: null, ...over,
});
const row = (homeId: string, over: Record<string, unknown> = {}) => ({
  homeId, blockName: null, unitNo: homeId.toUpperCase(), bbNo: null, name: `Ev ${homeId}`, kind: 'FLAT', kindLabel: 'Daire', levelIds: ['l0'], levelNames: ['Zemin'],
  netArea: 90, openArea: 0, deedGrossArea: null, roomCount: 5, unplacedRooms: 0, roomSummary: null, removed: false, notes: [], ...over,
});
let detail: { building: Record<string, unknown>; levels: unknown[]; units: unknown[]; schedule: Record<string, unknown> };
const schedule = (rows: unknown[]) => ({
  areaBasis: 'HOME_AREA_TABLE', areaBasisNote: 'Basis', areaLabel: 'taramadan net alan', rows,
  totals: { unitCount: rows.length, removedCount: 0, netArea: 0, openArea: 0, perLevel: [], unmapped: { netArea: 0, openArea: 0 }, note: 'Ortak alanlar dahil değildir.' },
  toleranceNote: 'T', notice: 'N',
});
beforeEach(() => {
  detail = { building: { id: 'b1', name: 'Güneş', blockName: null, kind: 'RESIDENTIAL', northAngle: null, createdAt: at, updatedAt: at }, levels, units: [], schedule: schedule([]) };
  state.handler = (path) => {
    if (path === '/buildings/b1') return detail;
    if (path === '/homes') return [];
    if (path.startsWith('/homes/')) return { id: path.slice(7), name: 'Ev', levels: [], spaces: [], connections: [] };
    return undefined;
  };
});
const routes = [{ path: '/buildings/:id', Component: BuildingPage }];
const settle = async () => { for (let i = 0; i < 4; i++) await flush(); };
const cell = (root: Element, homeId: string) => root.querySelector(`[data-testid="unit-${homeId}"]`)!;

it('shows each warning code in Turkish with the numbers the API gives and "kontrol edin" for the clear height', async () => {
  detail.units = [
    unit('a', { warnings: [{ code: 'ELEVATION_MISMATCH', levelId: 'l1', value: 0.125, limit: 0.1 }] }),
    unit('b', { warnings: [{ code: 'ELEVATION_MISMATCH', levelId: 'l0', value: -0.3, limit: 0.1 }] }),
    unit('c', { warnings: [{ code: 'CLEAR_HEIGHT', levelId: 'l0', value: 3.1, limit: 2.8 }] }),
    unit('d', { warnings: [{ code: 'UNMAPPED_LEVEL', homeLevelId: 'hl-x' }] }),
    unit('e', { warnings: [{ code: 'UNMAPPED_LEVEL', levelId: 'gone' }] }),
    unit('f', { warnings: [{ code: 'OVERLAP', levelId: 'l0', value: 2.345, otherHomeId: 'a' }] }),
    unit('g', { warnings: [{ code: 'OVERLAP', levelId: 'l0', value: 1, otherHomeId: 'unknown' }] }),
  ];
  const { element, done } = await mount(routes, '/buildings/b1', 'tr');
  await settle();
  const text = (id: string) => cell(element, id).querySelector('[data-testid="unit-warnings"]')!.textContent!;
  expect(text('a')).toBe('Kat yüksekliği uyuşmuyor (1. Kat): evin zemini kat kotundan 12,5 cm yüksekte (izin verilen en çok 10 cm).');
  expect(text('b')).toBe('Kat yüksekliği uyuşmuyor (Zemin): evin zemini kat kotundan 30 cm alçakta (izin verilen en çok 10 cm).');
  expect(text('c')).toBe('Zemin: tavan yüksekliği 3,1 m, kat yüksekliğinden büyük, kontrol edin (en çok 2,8 m).');
  expect(text('d')).toBe('Evin yerleştirilmiş odaları olan bir katı bina katına eşlenmemiş; kat eşlemesini kontrol edin.');
  expect(text('e')).toBe('Kat eşlemesi artık var olmayan bir bina katına gidiyor, kontrol edin.');
  expect(text('f')).toBe('Zemin: A ile 2,35 m² üst üste biniyor (uyarı; kaydı engellemez).');
  expect(text('g')).toBe('Zemin: başka bir daire ile 1 m² üst üste biniyor (uyarı; kaydı engellemez).');
  done();
});

it('the English texts carry the same numbers', async () => {
  detail.units = [unit('c', { warnings: [{ code: 'CLEAR_HEIGHT', levelId: 'l0', value: 3.1, limit: 2.8 }, { code: 'ELEVATION_MISMATCH', levelId: 'l1', value: 0.2, limit: 0.1 }] })];
  const { element, done } = await mount(routes, '/buildings/b1', 'en');
  await settle();
  const text = cell(element, 'c').querySelector('[data-testid="unit-warnings"]')!.textContent!;
  expect(text).toContain('3.1 m');
  expect(text).toContain('2.8 m');
  expect(text).toContain('check');
  expect(text).toContain('20 cm');
  done();
});

it('a unit without warnings shows none, and a removed unit never does', async () => {
  detail.units = [unit('a'), unit('r', { removed: true, name: '', warnings: [] })];
  const { element, done } = await mount(routes, '/buildings/b1', 'tr');
  await settle();
  expect(cell(element, 'a').querySelector('[data-testid="unit-warnings"]')).toBeNull();
  expect(cell(element, 'r').querySelector('[data-testid="unit-warnings"]')).toBeNull();
  done();
});

it('the units table shows "3+1 (tahmini)" next to the kind; no summary, no text', async () => {
  detail.units = [unit('a', { roomSummary: { rooms: 3, salons: 1, label: '3+1' } }), unit('b', { roomSummary: null })];
  const { element, done } = await mount(routes, '/buildings/b1', 'tr');
  await settle();
  expect(cell(element, 'a').textContent).toContain('3+1 (tahmini)');
  expect(cell(element, 'b').textContent).not.toContain('tahmini');
  done();
});

it('the unit form repeats the warnings and the summary of the unit', async () => {
  detail.units = [unit('a', { roomSummary: { rooms: 2, salons: 1, label: '2+1' }, warnings: [{ code: 'CLEAR_HEIGHT', levelId: 'l0', value: 3.1, limit: 2.8 }] })];
  const { element, done } = await mount(routes, '/buildings/b1', 'tr');
  await settle();
  await click(element.querySelector('[data-testid="unit-a"] button'));
  await settle();
  const form = element.querySelector('[data-testid="unit-form"]')!;
  expect(form.querySelector('[data-testid="unit-warnings"]')!.textContent).toContain('kontrol edin');
  expect(form.textContent).toContain('2+1 (tahmini)');
  done();
});

it('the schedule shows the summary after the kind in the "Tür" column', async () => {
  detail.units = [unit('a'), unit('b')];
  detail.schedule = schedule([row('a', { roomSummary: { rooms: 3, salons: 1, label: '3+1' } }), row('b')]);
  const { element, done } = await mount(routes, '/buildings/b1', 'tr');
  await settle();
  const typeCell = (id: string) => element.querySelector(`[data-testid="schedule-row-${id}"]`)!.children[3]!.textContent;
  expect(typeCell('a')).toBe('Daire 3+1 (tahmini)');
  expect(typeCell('b')).toBe('Daire');
  done();
});

it('mergePlacementUnits keeps the warnings and the summary the batch response does not carry', () => {
  const old = [unit('a', { warnings: [{ code: 'OVERLAP' }], roomSummary: { rooms: 1, salons: 1, label: '1+1' } }), unit('b')];
  const { warnings: _w, roomSummary: _r, ...response } = unit('a', { placement: { bx: 1, bz: 2, bRotationY: 0 }, updatedAt: '2026-11-03T00:00:00.000Z' }); // the PATCH answers without them
  const merged = mergePlacementUnits(old as never, [response as never]);
  expect(merged[0]).toMatchObject({ homeId: 'a', placement: { bx: 1, bz: 2, bRotationY: 0 }, updatedAt: '2026-11-03T00:00:00.000Z', warnings: [{ code: 'OVERLAP' }], roomSummary: { label: '1+1' } });
  expect(merged[1]).toBe(old[1]);
});
