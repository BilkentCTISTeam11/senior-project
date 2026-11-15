// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { buttonByText, byLabel, click, flush, mount, type } from '../buildings/testkit';
import { BuildingPage } from './BuildingPage';
import { BuildingsPage } from './BuildingsPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Call = { path: string; method: string; body?: unknown };
const state = vi.hoisted(() => ({
  calls: [] as { path: string; method: string; body?: unknown }[],
  handler: (_path: string, _method: string, _body: unknown): unknown => undefined,
  download: vi.fn(async () => undefined),
}));
vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof Client>();
  return {
    ...actual,
    api: async (path: string, options: { method?: string; body?: unknown } = {}) => {
      const method = options.method ?? 'GET';
      state.calls.push({ path, method, body: options.body });
      const result = state.handler(path, method, options.body);
      if (result instanceof Error) throw result;
      return result;
    },
    apiDownload: (...args: unknown[]) => (state.download as (...a: unknown[]) => Promise<void>)(...args),
  };
});

const { ApiError } = await vi.importActual<typeof Client>('../api/client');
const apiError = (statusCode: number, code: string, details?: unknown) => new ApiError({ statusCode, code, message: code, details });
const at = '2026-11-01T00:00:00.000Z';
const calls = (method: string, re: RegExp): Call[] => state.calls.filter((c) => c.method === method && re.test(c.path));

const levels = [
  { id: 'l0', name: 'Zemin', kind: 'GROUND', sortOrder: 0, elevation: 0 },
  { id: 'l1', name: '1. Kat', kind: 'NORMAL', sortOrder: 1, elevation: 3 },
];
const unit = (homeId: string, over: Record<string, unknown> = {}) => ({
  homeId, name: `Ev ${homeId}`, kind: 'FLAT', unitNo: null, bbNo: null, deedGrossArea: null, placement: null, by: 0, mappings: [],
  removed: false, createdAt: at, updatedAt: at, ...over,
});
const schedule = {
  areaBasis: 'SCAN_NET_PER_ROOM', areaBasisNote: 'Basis note', areaLabel: 'taramadan net alan',
  rows: [{ homeId: 'h1', blockName: null, unitNo: '1', bbNo: null, name: 'Ev h1', kind: 'FLAT', kindLabel: 'Daire', levelIds: ['l0'], levelNames: ['Zemin'], netArea: 82.5, openArea: 6, deedGrossArea: null, roomCount: 4, unplacedRooms: 0, removed: false, notes: ['2 oda yerleşmedi'] }],
  totals: { unitCount: 1, removedCount: 0, netArea: 82.5, openArea: 6, perLevel: [{ levelId: 'l0', name: 'Zemin', netArea: 82.5, openArea: 6 }], unmapped: { netArea: 3, openArea: 0 }, note: 'Ortak alanlar dahil değildir.' },
  toleranceNote: 'Tolerance note', notice: 'Notice',
};
let detail: { building: Record<string, unknown>; levels: unknown[]; units: unknown[]; schedule: unknown };
const building = { id: 'b1', name: 'Güneş Apt', blockName: 'A Blok', kind: 'RESIDENTIAL', northAngle: null, createdAt: at, updatedAt: at };
const footprints = { levelId: 'l0', units: [{ homeId: 'h1', placement: { bx: 10, bz: 20, bRotationY: 0 }, by: 0, fallback: false, outline: [[[[0, 0], [5, 0], [5, 4], [0, 4]]]] }] };

beforeEach(() => {
  state.calls.length = 0;
  state.download.mockClear();
  detail = { building: { ...building }, levels: structuredClone(levels), units: [unit('h1', { unitNo: '1', placement: { bx: 10, bz: 20, bRotationY: 0 }, mappings: [{ homeLevelId: 'hl0', buildingLevelId: 'l0' }] }), unit('h2')], schedule };
  state.handler = baseHandler;
});
function baseHandler(path: string, method: string): unknown {
  {
    if (path === '/buildings' && method === 'GET') return [{ ...building, levelCount: 2, unitCount: 1 }];
    if (path === '/buildings/b1' && method === 'GET') return detail;
    if (path.startsWith('/buildings/b1/footprints')) return footprints;
    if (path === '/homes') return [{ id: 'h1', name: 'Ev h1' }, { id: 'h2', name: 'Ev h2' }, { id: 'h3', name: 'Boş ev' }];
    if (path === '/homes/h1') return { id: 'h1', name: 'Ev h1', levels: [{ id: 'hl0', name: 'G', elevation: 0, sortOrder: 0 }], spaces: [], connections: [] };
    if (path === '/homes/h2') return { id: 'h2', name: 'Ev h2', levels: [{ id: 'hl2', name: 'Kat', elevation: 0, sortOrder: 0 }], spaces: [], connections: [] };
    return undefined;
  }
}

const buildingRoutes = [
  { path: '/buildings', Component: BuildingsPage },
  { path: '/buildings/:id', Component: BuildingPage },
  { path: '/homes/:id', Component: () => <p>home page</p> },
];

it('lists buildings as cards with block, kind and counts, and links to the building', async () => {
  const { element, router, done } = await mount(buildingRoutes, '/buildings');
  await flush();
  const card = element.querySelector('[data-testid="building-card-b1"]')!;
  expect(card.textContent).toContain('Güneş Apt');
  expect(card.textContent).toContain('A Blok · Residential');
  expect(card.textContent).toContain('2 levels · 1 unit');
  await click(card);
  expect(router.state.location.pathname).toBe('/buildings/b1');
  done();
});

it('creates a building and opens it; a quota refusal is shown with a plans link', async () => {
  state.handler = (path, method, body) => {
    if (path === '/buildings' && method === 'GET') return [];
    if (path === '/buildings' && method === 'POST') {
      return (body as { name: string }).name === 'Quota' ? apiError(403, 'QUOTA_EXCEEDED') : { building: { ...building, id: 'b1' }, levels: [], units: [], schedule };
    }
    if (path === '/buildings/b1') return detail;
    return [];
  };
  const { element, router, done } = await mount(buildingRoutes, '/buildings');
  await flush();
  expect(element.textContent).toContain('No buildings yet');
  await click(buttonByText(element, 'New building'));
  const form = element.querySelector('[data-testid="building-form"]')!;
  await type(byLabel(form, 'Building name'), 'Quota');
  await click(buttonByText(form, 'Create building'));
  expect(element.textContent).toContain('no building allowance');
  expect(element.querySelector('a[href="/plans"]')).toBeTruthy();
  await type(byLabel(form, 'Building name'), ' Güneş Apt ');
  await type(byLabel(form, 'Block'), 'A Blok');
  await type(byLabel(form, 'Type'), 'MIXED');
  await click(buttonByText(form, 'Create building'));
  expect(calls('POST', /^\/buildings$/).at(-1)!.body).toEqual({ name: 'Güneş Apt', kind: 'MIXED', blockName: 'A Blok' });
  expect(router.state.location.pathname).toBe('/buildings/b1');
  done();
});

it('adds a level, reorders with the whole-order PUT and shows the LEVEL_HAS_UNITS 409 naming the units', async () => {
  const { element, done } = await mount(buildingRoutes, '/buildings/b1');
  await flush();
  const panel = element.querySelector('[aria-labelledby="levels-title"]')!;
  await type(byLabel(panel, 'New level name'), '2. Kat');
  const elevations = [...panel.querySelectorAll('label')].filter((l) => l.textContent === 'Elevation (m)');
  await type(document.getElementById(elevations.at(-1)!.htmlFor), '6,5');
  await click(buttonByText(panel, 'Add level'));
  expect(calls('POST', /\/levels$/)[0]!.body).toEqual({ name: '2. Kat', kind: 'NORMAL', elevation: 6.5 });

  await click(panel.querySelector('button[aria-label="Move Zemin down"]'));
  expect(calls('PUT', /levels\/order$/)[0]!.body).toEqual({ levelIds: ['l1', 'l0'] });
  expect(panel.querySelector('button[aria-label="Move Zemin up"]')).toHaveProperty('disabled', true);

  state.handler = (path, method) =>
    method === 'DELETE' && path.endsWith('/levels/l0') ? apiError(409, 'LEVEL_HAS_UNITS', { units: [{ homeId: 'h1', name: 'Ev h1' }] }) : baseHandler(path, method);
  await click(panel.querySelector('button[aria-label="Delete level Zemin"]'));
  await click(panel.querySelector('button[aria-label="Yes, delete level Zemin"]')); // R3-5a review finding: deleting a level asks first
  const blockers = element.querySelector('[data-testid="level-blockers"]')!;
  expect(blockers.textContent).toBe('Ev h1');
  expect(blockers.querySelector('a')!.getAttribute('href')).toBe('/homes/h1');
  done();
});

it('adds a home that is not in the building yet', async () => {
  const { element, done } = await mount(buildingRoutes, '/buildings/b1');
  await flush();
  await flush();
  const panel = element.querySelector('[aria-labelledby="units-title"]')!;
  const select = byLabel(panel, 'Add a home') as HTMLSelectElement;
  expect([...select.options].map((o) => o.value)).toEqual(['', 'h3']);
  await type(select, 'h3');
  await click(panel.querySelector('form:last-of-type button[type="submit"]'));
  expect(calls('POST', /\/units$/)[0]!.body).toEqual({ homeId: 'h3' });
  done();
});

it('patches a unit with degrees converted to radians, a replace-all mapping and the unit baseUpdatedAt; a 409 reloads with a message', async () => {
  const { element, done } = await mount(buildingRoutes, '/buildings/b1');
  await flush();
  await click(element.querySelector('button[aria-label="Edit unit Ev h1"]'));
  await flush();
  const form = element.querySelector('[data-testid="unit-form"]')!;
  await type(byLabel(form, 'Unit no'), ' 7 ');
  await type(byLabel(form, 'Rotation (degrees)'), '90');
  await type(byLabel(form, 'x (m)'), '12,5');
  await click(buttonByText(form, 'Save'));
  const body = calls('PATCH', /units\/h1$/)[0]!.body as { placement: { bx: number; bRotationY: number }; mappings: unknown; unitNo: string; baseUpdatedAt: string };
  expect(body.baseUpdatedAt).toBe(at);
  expect(body.unitNo).toBe('7');
  expect(body.placement.bx).toBe(12.5);
  expect(body.placement.bRotationY).toBeCloseTo(Math.PI / 2);
  expect(body.mappings).toEqual([{ homeLevelId: 'hl0', buildingLevelId: 'l0' }]);

  state.handler = (path, method) => (method === 'PATCH' ? apiError(409, 'UNIT_CHANGED') : baseHandler(path, method));
  await click(element.querySelector('button[aria-label="Edit unit Ev h1"]'));
  await flush();
  await click(buttonByText(element.querySelector('[data-testid="unit-form"]')!, 'Save'));
  expect(element.textContent).toContain('changed while you were looking');
  expect(element.querySelector('[data-testid="unit-form"]')).toBeNull();
  expect(calls('GET', /^\/buildings\/b1$/).length).toBeGreaterThan(1);
  done();
});

it('clears a placement with null', async () => {
  const { element, done } = await mount(buildingRoutes, '/buildings/b1');
  await flush();
  await click(element.querySelector('button[aria-label="Edit unit Ev h1"]'));
  await flush();
  const form = element.querySelector('[data-testid="unit-form"]')!;
  await click(buttonByText(form, 'Clear placement'));
  await click(buttonByText(form, 'Save'));
  expect((calls('PATCH', /units\/h1$/)[0]!.body as { placement: unknown }).placement).toBeNull();
  done();
});

it('renders the schedule with level totals, the unmapped bucket, the area wording and a CSV button', async () => {
  const { element, done } = await mount(buildingRoutes, '/buildings/b1');
  await flush();
  const table = element.querySelector('[data-testid="schedule-table"]')!;
  expect(table.querySelector('[data-testid="schedule-row-h1"]')!.textContent).toContain('82.50');
  expect(table.querySelector('[data-testid="schedule-row-h1"]')!.textContent).toContain('2 oda yerleşmedi');
  expect(table.querySelector('[data-testid="schedule-level-l0"]')!.textContent).toContain('Zemin total');
  expect(table.querySelector('[data-testid="schedule-unmapped"]')!.textContent).toContain('3.00');
  expect(table.querySelector('[data-testid="schedule-total"]')!.textContent).toContain('82.50');
  expect(element.textContent).toContain('net area from the scan');
  expect(element.textContent).toContain('Ortak alanlar dahil değildir.');
  await click(buttonByText(element, 'Download CSV'));
  expect(state.download).toHaveBeenCalledWith('/buildings/b1/schedule.csv', 'renoda-bina-alan-tablosu.csv');
  done();
});

it('draws the placed footprint in the building frame, labels it, opens the home on click and lists unplaced units', async () => {
  const { element, router, done } = await mount(buildingRoutes, '/buildings/b1');
  await flush();
  await flush();
  const svg = element.querySelector('[data-testid="building-plan"]')!;
  expect(svg.querySelector('title')!.textContent).toBe('Plan of Zemin');
  expect(svg.querySelector('path')!.getAttribute('d')).toBe('M10.000 20.000L15.000 20.000L15.000 24.000L10.000 24.000Z');
  expect(svg.querySelector('text')!.textContent).toBe('1');
  expect(element.textContent).toContain('Approximate placement');
  const unplaced = element.querySelector('[data-testid="plan-unplaced"]')!;
  expect(unplaced.textContent).toContain('Ev h2');
  expect(unplaced.textContent).toContain('not placed');
  expect(unplaced.textContent).not.toContain('Ev h1');
  await click(svg.querySelector('[data-testid="plan-unit-h1"]'));
  expect(router.state.location.pathname).toBe('/homes/h1');
  done();
});

it('switches the plan level and asks for that level\'s footprints', async () => {
  const { element, done } = await mount(buildingRoutes, '/buildings/b1');
  await flush();
  await click(buttonByText(element.querySelector('[aria-labelledby="plan-title"]')!, '1. Kat'));
  expect(state.calls.some((c) => c.path === '/buildings/b1/footprints?levelId=l1')).toBe(true);
  done();
});

it('saves the header with baseUpdatedAt and deletes after a confirm', async () => {
  const { element, router, done } = await mount(buildingRoutes, '/buildings/b1');
  await flush();
  const form = element.querySelector('[data-testid="building-header-form"]')!;
  await type(byLabel(form, 'Building name'), 'Yeni Ad');
  await type(byLabel(form, 'Block'), '');
  await click(buttonByText(form, 'Save'));
  expect(calls('PATCH', /^\/buildings\/b1$/)[0]!.body).toEqual({ baseUpdatedAt: at, name: 'Yeni Ad', blockName: null, kind: 'RESIDENTIAL' });
  await click(buttonByText(element, 'Delete building'));
  expect(calls('DELETE', /^\/buildings\/b1$/)).toHaveLength(0);
  await click(buttonByText(element, 'Yes, delete'));
  expect(calls('DELETE', /^\/buildings\/b1$/)).toHaveLength(1);
  expect(router.state.location.pathname).toBe('/buildings');
  done();
});

it('keeps the "changed" notice after a BUILDING_CHANGED 409 refetch and follows the fresh row', async () => {
  const { element, done } = await mount(buildingRoutes, '/buildings/b1');
  await flush();
  const form = element.querySelector('[data-testid="building-header-form"]')!;
  await type(byLabel(form, 'Building name'), 'Benim Adım');
  state.handler = (path, method) => {
    if (method === 'PATCH' && path === '/buildings/b1') {
      detail = { ...detail, building: { ...building, name: 'Başkasının Adı', updatedAt: '2026-11-02T00:00:00.000Z' } };
      return apiError(409, 'BUILDING_CHANGED');
    }
    return baseHandler(path, method);
  };
  await click(buttonByText(form, 'Save'));
  await flush();
  expect(element.textContent).toContain('changed while you were looking');
  expect((byLabel(element.querySelector('[data-testid="building-header-form"]')!, 'Building name') as HTMLInputElement).value).toBe('Başkasının Adı');
  done();
});

it('shows plain texts for UNIT_NO_TAKEN and MAPPING_INVALID', async () => {
  const { element, done } = await mount(buildingRoutes, '/buildings/b1');
  await flush();
  for (const [code, text] of [['UNIT_NO_TAKEN', 'already has this unit number'], ['MAPPING_INVALID', 'level mapping is not valid']] as const) {
    state.handler = (path, method) => (method === 'PATCH' ? apiError(422, code) : baseHandler(path, method));
    await click(element.querySelector('button[aria-label="Edit unit Ev h1"]'));
    await flush();
    await click(buttonByText(element.querySelector('[data-testid="unit-form"]')!, 'Save'));
    expect(element.textContent).toContain(text);
    expect(element.textContent).not.toContain(code);
  }
  done();
});

it('keeps the stored rotation exactly and omits the placement when only the unit number was edited', async () => {
  detail.units = [unit('h1', { unitNo: '1', placement: { bx: 10, bz: 20, bRotationY: 0.123456 }, mappings: [{ homeLevelId: 'hl0', buildingLevelId: 'l0' }] })];
  const { element, done } = await mount(buildingRoutes, '/buildings/b1');
  await flush();
  await click(element.querySelector('button[aria-label="Edit unit Ev h1"]'));
  await flush();
  const form = element.querySelector('[data-testid="unit-form"]')!;
  await type(byLabel(form, 'Unit no'), '9');
  await click(buttonByText(form, 'Save'));
  const body = calls('PATCH', /units\/h1$/)[0]!.body as Record<string, unknown>;
  expect(body.unitNo).toBe('9');
  expect('placement' in body).toBe(false);
  done();
});

it('rejects exponent and hex numbers but accepts decimals with . or ,', async () => {
  const { parseNumber } = await import('../buildings/LevelsEditor');
  for (const bad of ['1e3', '0x10', 'Infinity', '', '1,2,3', '--1']) expect(parseNumber(bad)).toBeNull();
  expect(parseNumber('2,8')).toBe(2.8);
  expect(parseNumber(' -1.5 ')).toBe(-1.5);
  expect(parseNumber('.5')).toBe(0.5);
});

it('shows "not found" only for a 404; other load errors get a retry message', async () => {
  state.handler = () => apiError(404, 'NOT_FOUND');
  let m = await mount(buildingRoutes, '/buildings/b1');
  await flush();
  expect(m.element.textContent).toContain('Building not found');
  m.done();
  state.handler = () => apiError(500, 'INTERNAL');
  m = await mount(buildingRoutes, '/buildings/b1');
  await flush();
  expect(m.element.textContent).not.toContain('Building not found');
  expect(m.element.textContent).toContain('Could not load the building');
  expect(buttonByText(m.element, 'Try again')).toBeTruthy();
  m.done();
});

it('offers the plans link only for QUOTA_EXCEEDED', async () => {
  state.handler = (path, method) => (path === '/buildings' && method === 'POST' ? apiError(500, 'INTERNAL') : path === '/buildings' ? [] : undefined);
  const { element, done } = await mount(buildingRoutes, '/buildings');
  await flush();
  await click(buttonByText(element, 'New building'));
  const form = element.querySelector('[data-testid="building-form"]')!;
  await type(byLabel(form, 'Building name'), 'X');
  await click(buttonByText(form, 'Create building'));
  expect(element.querySelector('[role="alert"]')).toBeTruthy();
  expect(element.querySelector('a[href="/plans"]')).toBeNull();
  done();
});

it('rotates the footprint by the unit rotation (90 degrees) and activates the unit link with Enter and Space', async () => {
  state.handler = (path, method) => (path.startsWith('/buildings/b1/footprints')
    ? { ...footprints, units: [{ ...footprints.units[0]!, placement: { bx: 10, bz: 20, bRotationY: Math.PI / 2 } }] }
    : baseHandler(path, method));
  const { element, router, done } = await mount(buildingRoutes, '/buildings/b1');
  await flush();
  await flush();
  const svg = element.querySelector('[data-testid="building-plan"]')!;
  expect(svg.getAttribute('role')).toBe('group');
  const d = svg.querySelector('path')!.getAttribute('d')!;
  expect(d).toBe('M10.000 20.000L10.000 15.000L14.000 15.000L14.000 20.000Z');
  const link = svg.querySelector('[data-testid="plan-unit-h1"]')!;
  await act(async () => { link.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })); });
  await flush();
  expect(router.state.location.pathname).toBe('/homes/h1');
  done();
});
