// @vitest-environment jsdom
// P3-8a Rev 3 slice R3-5a (north angle, BB no, deed area, default rotation) and the web-buildings findings of P3-review-2026-11-15 §2.
import { rotatePlanPoint } from '@keyif/scene-engine';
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
    apiDownload: async () => undefined,
  };
});

const { ApiError } = await vi.importActual<typeof Client>('../api/client');
const apiError = (statusCode: number, code: string, details?: unknown) => new ApiError({ statusCode, code, message: code, details });
const at = '2026-11-01T00:00:00.000Z';
const calls = (method: string, re: RegExp): Call[] => state.calls.filter((c) => c.method === method && re.test(c.path));
const deg = (d: number) => (d * Math.PI) / 180;
type P = [number, number];

const levels = [
  { id: 'l0', name: 'Zemin', kind: 'GROUND', sortOrder: 0, elevation: 0 },
  { id: 'l1', name: '1. Kat', kind: 'NORMAL', sortOrder: 1, elevation: 3 },
  { id: 'l2', name: '2. Kat', kind: 'NORMAL', sortOrder: 2, elevation: 6 },
];
const unit = (homeId: string, over: Record<string, unknown> = {}) => ({
  homeId, name: `Ev ${homeId}`, kind: 'FLAT', unitNo: null, bbNo: null, deedGrossArea: null, placement: null, by: 0, mappings: [],
  removed: false, createdAt: at, updatedAt: at, ...over,
});
const schedule = {
  areaBasis: 'HOME_AREA_TABLE', areaBasisNote: 'Basis note', areaLabel: 'taramadan net alan', rows: [],
  totals: { unitCount: 0, removedCount: 0, netArea: 0, openArea: 0, perLevel: [], unmapped: { netArea: 0, openArea: 0 }, note: 'Ortak alanlar dahil değildir.' },
  toleranceNote: 'Tolerance note', notice: 'Notice',
};
const building = { id: 'b1', name: 'Güneş Apt', blockName: 'A Blok', kind: 'RESIDENTIAL', northAngle: null as number | null, createdAt: at, updatedAt: at };
const footprints = { levelId: 'l0', units: [{ homeId: 'h1', placement: { bx: 10, bz: 20, bRotationY: 0 }, by: 0, fallback: false, outline: [[[[0, 0], [5, 0], [5, 4], [0, 4]]]] }] };
let detail: { building: Record<string, unknown>; levels: unknown[]; units: unknown[]; schedule: unknown };

// h2 is a home scanned 30 degrees off axis: its walls run at +30 degrees in the home frame.
const rect: P[] = [[0, 0], [6, 0], [6, 4], [0, 4]];
const skewed = rect.map((p) => rotatePlanPoint(p, deg(30)));
const homeWith = (id: string, polygon: P[]) => ({
  id, name: `Ev ${id}`, levels: [{ id: `hl-${id}`, name: 'G', elevation: 0, sortOrder: 0 }], connections: [],
  spaces: [{ id: `s-${id}`, levelId: `hl-${id}`, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: 'Salon', ceilingHeight: 2.6, floorPolygon: polygon, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [] } }],
});

beforeEach(() => {
  state.calls.length = 0;
  detail = {
    building: { ...building },
    levels: structuredClone(levels),
    units: [unit('h1', { unitNo: '1', placement: { bx: 10, bz: 20, bRotationY: 0 }, mappings: [{ homeLevelId: 'hl0', buildingLevelId: 'l0' }] }), unit('h2')],
    schedule,
  };
  state.handler = baseHandler;
});
function baseHandler(path: string, method: string): unknown {
  if (path === '/buildings' && method === 'GET') return [{ ...building, levelCount: 3, unitCount: 1 }];
  if (path === '/buildings/b1' && method === 'GET') return detail;
  if (path.startsWith('/buildings/b1/footprints')) return footprints;
  if (path === '/homes') return [{ id: 'h1', name: 'Ev h1' }, { id: 'h2', name: 'Ev h2' }, { id: 'h3', name: 'Boş ev' }];
  if (path === '/homes/h1') return { id: 'h1', name: 'Ev h1', levels: [{ id: 'hl0', name: 'G', elevation: 0, sortOrder: 0 }], spaces: [], connections: [] };
  if (path === '/homes/h2') return homeWith('h2', skewed);
  return undefined;
}
const routes = [
  { path: '/buildings', Component: BuildingsPage },
  { path: '/buildings/:id', Component: BuildingPage },
  { path: '/homes/:id', Component: () => <p>home page</p> },
];
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};
const settle = async (n = 4) => { for (let i = 0; i < n; i++) await flush(); };
const fieldError = (root: Element, label: string) => {
  const input = byLabel(root, label);
  return input ? root.ownerDocument.getElementById(`${input.id}-error`)?.textContent ?? null : null;
};
const header = (el: Element) => el.querySelector('[data-testid="building-header-form"]')!;
async function openUnitForm(el: Element, name = 'Ev h1') {
  await click(el.querySelector(`button[aria-label="Edit unit ${name}"]`));
  await settle();
  return el.querySelector('[data-testid="unit-form"]')!;
}
const rotationOf = (call: Call | undefined) => (call!.body as { placement: { bRotationY: number } }).placement.bRotationY;

// ---------------------------------------------------------------------------------------------------------------- north angle

it('north: the stored radians show as degrees, the compass preview and the plan arrow turn counter-clockwise', async () => {
  detail.building = { ...building, northAngle: deg(30) };
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  expect((byLabel(header(element), 'North (°)') as HTMLInputElement).value).toBe('30');
  const preview = element.querySelector('[data-testid="north-preview"]')!;
  expect(preview.querySelector('[data-testid="north-arrow"]')!.getAttribute('transform')).toBe('rotate(-30)'); // SVG turns clockwise: minus
  expect(preview.getAttribute('aria-label')).toContain('30°');
  const plan = element.querySelector('[data-testid="plan-north"]')!;
  expect(plan.querySelector('[data-testid="north-arrow"]')!.getAttribute('transform')).toBe('rotate(-30)');
  expect(element.textContent).toContain('counter-clockwise'); // the convention is stated next to the field
  done();
});

it('north: no angle means an empty field, no plan arrow and a "not set" preview', async () => {
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  expect((byLabel(header(element), 'North (°)') as HTMLInputElement).value).toBe('');
  expect(element.querySelector('[data-testid="plan-north"]')).toBeNull();
  expect(element.querySelector('[data-testid="north-preview"]')!.getAttribute('aria-label')).toBe('North not set');
  expect(buttonByText(header(element), 'Clear north')).toHaveProperty('disabled', true);
  done();
});

it('north: typed degrees are saved as radians with baseUpdatedAt, "," decimals work, and the preview follows the typing', async () => {
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  const form = header(element);
  await type(byLabel(form, 'North (°)'), '90,5');
  expect(element.querySelector('[data-testid="north-preview"] [data-testid="north-arrow"]')!.getAttribute('transform')).toBe('rotate(-90.5)');
  await click(buttonByText(form, 'Save'));
  const body = calls('PATCH', /^\/buildings\/b1$/)[0]!.body as { northAngle: number; baseUpdatedAt: string; name: string };
  expect(body.northAngle).toBeCloseTo(deg(90.5), 12);
  expect(body.baseUpdatedAt).toBe(at);
  expect(body.name).toBe('Güneş Apt');
  done();
});

it('north: "Clear north" empties the field and saves null; an untouched angle is never sent', async () => {
  detail.building = { ...building, northAngle: 1.2345678 };
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  const form = header(element);
  await type(byLabel(form, 'Building name'), 'Yeni');
  await click(buttonByText(form, 'Save'));
  expect('northAngle' in (calls('PATCH', /^\/buildings\/b1$/)[0]!.body as object)).toBe(false); // its exact radians stay as stored
  await click(buttonByText(header(element), 'Clear north'));
  expect((byLabel(header(element), 'North (°)') as HTMLInputElement).value).toBe('');
  await click(buttonByText(header(element), 'Save'));
  expect((calls('PATCH', /^\/buildings\/b1$/)[1]!.body as { northAngle: unknown }).northAngle).toBeNull();
  done();
});

it('north: only 0 to 359.9 is accepted; the form says so and does not send', async () => {
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  for (const bad of ['360', '-5', 'abc', '1e2']) {
    await type(byLabel(header(element), 'North (°)'), bad);
    expect(fieldError(header(element), 'North (°)'), bad).toBe('Enter 0 to 359.9');
    expect(buttonByText(header(element), 'Save'), bad).toHaveProperty('disabled', true);
  }
  expect(calls('PATCH', /^\/buildings\/b1$/)).toHaveLength(0);
  done();
});

it('north: a BUILDING_CHANGED 409 keeps the header form, shows the notice and the form follows the fresh row', async () => {
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  await type(byLabel(header(element), 'North (°)'), '45');
  state.handler = (path, method) => {
    if (method === 'PATCH' && path === '/buildings/b1') {
      detail = { ...detail, building: { ...building, northAngle: deg(200), updatedAt: '2026-11-02T00:00:00.000Z' } };
      return apiError(409, 'BUILDING_CHANGED');
    }
    return baseHandler(path, method);
  };
  await click(buttonByText(header(element), 'Save'));
  await settle();
  expect(element.textContent).toContain('changed while you were looking');
  expect(element.querySelector('[data-testid="building-header-form"]')).toBeTruthy(); // not unmounted, not replaced by an error page
  expect((byLabel(header(element), 'North (°)') as HTMLInputElement).value).toBe('200'); // the fresh row
  done();
});

it('north: a 400 from the API is shown under the north field with the API message', async () => {
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  state.handler = (path, method) => (method === 'PATCH' ? apiError(400, 'VALIDATION_FAILED', ['northAngle must not be greater than 1000']) : baseHandler(path, method));
  await type(byLabel(header(element), 'North (°)'), '45');
  await click(buttonByText(header(element), 'Save'));
  expect(fieldError(header(element), 'North (°)')).toBe('northAngle must not be greater than 1000');
  expect(element.querySelector('[role="alert"]')).toBeNull(); // not repeated as a general error
  done();
});

// ---------------------------------------------------------------------------------------------------------------- BB no and deed area

it('unit form: BB no and deed area show stored values, are trimmed, parsed ("," decimal) and saved', async () => {
  detail.units = [unit('h1', { unitNo: '1', bbNo: '12/3', deedGrossArea: 85.25, mappings: [{ homeLevelId: 'hl0', buildingLevelId: 'l0' }] })];
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  const form = await openUnitForm(element);
  expect((byLabel(form, 'Independent section no (BB no)') as HTMLInputElement).value).toBe('12/3');
  expect((byLabel(form, 'Title-deed gross area (m²)') as HTMLInputElement).value).toBe('85.25');
  expect((byLabel(form, 'Independent section no (BB no)') as HTMLInputElement).maxLength).toBe(30);
  await type(byLabel(form, 'Independent section no (BB no)'), '  45/6 ');
  await type(byLabel(form, 'Title-deed gross area (m²)'), '110,5');
  await click(buttonByText(form, 'Save'));
  const body = calls('PATCH', /units\/h1$/)[0]!.body as { bbNo: unknown; deedGrossArea: unknown };
  expect(body.bbNo).toBe('45/6');
  expect(body.deedGrossArea).toBe(110.5);
  done();
});

it('unit form: emptied BB no and deed area are saved as null', async () => {
  detail.units = [unit('h1', { bbNo: '12/3', deedGrossArea: 85, mappings: [{ homeLevelId: 'hl0', buildingLevelId: 'l0' }] })];
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  const form = await openUnitForm(element);
  await type(byLabel(form, 'Independent section no (BB no)'), '   ');
  await type(byLabel(form, 'Title-deed gross area (m²)'), '');
  await click(buttonByText(form, 'Save'));
  const body = calls('PATCH', /units\/h1$/)[0]!.body as Record<string, unknown>;
  expect(body.bbNo).toBeNull();
  expect(body.deedGrossArea).toBeNull();
  done();
});

it('unit form: a deed area must be above 0 and at most 1 000 000 and a plain number; the form refuses before sending', async () => {
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  const form = await openUnitForm(element);
  for (const bad of ['0', '-5', '1000001', '1e3', 'abc', '1,2,3']) {
    await type(byLabel(form, 'Title-deed gross area (m²)'), bad);
    expect(fieldError(form, 'Title-deed gross area (m²)'), bad).toBe('Enter an area above 0 and up to 1,000,000');
    expect(buttonByText(form, 'Save'), bad).toHaveProperty('disabled', true);
  }
  await type(byLabel(form, 'Title-deed gross area (m²)'), '1000000');
  expect(buttonByText(form, 'Save')).toHaveProperty('disabled', false);
  expect(calls('PATCH', /units\/h1$/)).toHaveLength(0);
  done();
});

it('unit form: a stored deed area the form would not accept (0) does not block saving other fields and is sent back as stored', async () => {
  detail.units = [unit('h1', { deedGrossArea: 0, mappings: [{ homeLevelId: 'hl0', buildingLevelId: 'l0' }] })];
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  const form = await openUnitForm(element);
  await type(byLabel(form, 'Unit no'), '5');
  expect(buttonByText(form, 'Save')).toHaveProperty('disabled', false);
  await click(buttonByText(form, 'Save'));
  expect((calls('PATCH', /units\/h1$/)[0]!.body as { deedGrossArea: unknown }).deedGrossArea).toBe(0);
  done();
});

it('unit form: a 400 shows the API message under each field it names and keeps the form open', async () => {
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  const form = await openUnitForm(element);
  state.handler = (path, method) => (method === 'PATCH'
    ? apiError(400, 'VALIDATION_FAILED', ['bbNo must be shorter than or equal to 30 characters', 'deedGrossArea must not be greater than 1000000'])
    : baseHandler(path, method));
  await type(byLabel(form, 'Independent section no (BB no)'), 'x');
  await type(byLabel(form, 'Title-deed gross area (m²)'), '12');
  await click(buttonByText(form, 'Save'));
  const open = element.querySelector('[data-testid="unit-form"]')!;
  expect(fieldError(open, 'Independent section no (BB no)')).toBe('bbNo must be shorter than or equal to 30 characters');
  expect(fieldError(open, 'Title-deed gross area (m²)')).toBe('deedGrossArea must not be greater than 1000000');
  expect(element.querySelector('[role="alert"]')).toBeNull();
  // fixing a field removes its message
  await type(byLabel(open, 'Independent section no (BB no)'), 'y');
  expect(fieldError(open, 'Independent section no (BB no)')).toBeNull();
  expect(fieldError(open, 'Title-deed gross area (m²)')).toBe('deedGrossArea must not be greater than 1000000');
  done();
});

it('unit form: a 400 message that names no field of the form goes to the panel alert', async () => {
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  const form = await openUnitForm(element);
  state.handler = (path, method) => (method === 'PATCH' ? apiError(400, 'VALIDATION_FAILED', ['mappings.0.homeLevelId must be a UUID']) : baseHandler(path, method));
  await click(buttonByText(form, 'Save'));
  expect(element.querySelector('[role="alert"]')).toBeTruthy();
  done();
});

// ---------------------------------------------------------------------------------------------------------------- default rotation

it('a new placement starts at -homeViewAngle(home): walls square to the building grid; it can still be edited', async () => {
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  const form = await openUnitForm(element, 'Ev h2');
  await click(buttonByText(form, 'Place'));
  expect((byLabel(form, 'Rotation (degrees)') as HTMLInputElement).value).toBe('30'); // the home's walls run at +30: turn them back by 30
  await click(buttonByText(form, 'Save'));
  expect(rotationOf(calls('PATCH', /units\/h2$/)[0])).toBeCloseTo(deg(30), 9);
  done();
});

it('"Place" waits until the home is known (rotation 0 would be wrong before that)', async () => {
  const pending = deferred<unknown>();
  state.handler = (path, method) => (path === '/homes/h2' ? pending.promise : baseHandler(path, method));
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  const form = await openUnitForm(element, 'Ev h2');
  expect(buttonByText(form, 'Place')).toHaveProperty('disabled', true); // rotation 0 would be wrong: the home is not loaded yet
  pending.resolve(homeWith('h2', skewed));
  await settle();
  expect(buttonByText(element.querySelector('[data-testid="unit-form"]')!, 'Place')).toHaveProperty('disabled', false);
  done();
});

it('a home that cannot be read gets rotation 0 on "Place"', async () => {
  state.handler = (path, method) => (path === '/homes/h2' ? apiError(404, 'NOT_FOUND') : baseHandler(path, method));
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  const form = await openUnitForm(element, 'Ev h2');
  await click(buttonByText(form, 'Place'));
  expect((byLabel(form, 'Rotation (degrees)') as HTMLInputElement).value).toBe('0');
  done();
});

it('an already placed unit is not turned by opening its form', async () => {
  detail.units = [unit('h2', { placement: { bx: 1, bz: 2, bRotationY: 0.123456 }, mappings: [] })];
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  const form = await openUnitForm(element, 'Ev h2');
  expect((byLabel(form, 'Rotation (degrees)') as HTMLInputElement).value).toBe('7.07');
  done();
});

// ---------------------------------------------------------------------------------------------------------------- review findings

/** A stateful level server: a PUT is held until `release()`, the detail GET can be held until `releaseGet()`. */
function levelServer() {
  const server = { ids: ['l0', 'l1', 'l2'], holdGet: false, puts: 0, inFlight: 0, maxInFlight: 0 };
  const gets: (() => void)[] = [];
  const puts: (() => void)[] = [];
  const view = (id: string) => ({ ...levels.find((l) => l.id === id)!, sortOrder: server.ids.indexOf(id) });
  state.handler = (path, method, body) => {
    if (path === '/buildings/b1' && method === 'GET') {
      const snapshot = { ...detail, levels: server.ids.map(view) };
      return server.holdGet ? new Promise((resolve) => { gets.push(() => resolve(snapshot)); }) : snapshot;
    }
    if (path === '/buildings/b1/levels/order' && method === 'PUT') {
      server.puts += 1;
      server.inFlight += 1;
      server.maxInFlight = Math.max(server.maxInFlight, server.inFlight);
      return new Promise((resolve) => {
        puts.push(() => { server.ids = (body as { levelIds: string[] }).levelIds; server.inFlight -= 1; resolve(server.ids.map(view)); });
      });
    }
    return baseHandler(path, method);
  };
  return { server, release: () => puts.shift()!(), releaseGet: () => { server.holdGet = false; gets.splice(0).forEach((g) => g()); } };
}
const levelNames = (el: Element) => [...el.querySelectorAll('[aria-labelledby="levels-title"] li[data-testid^="level-"]')].map((li) => (byLabel(li, 'Level name') as HTMLInputElement).value);
const moveButtons = (el: Element) => [...el.querySelectorAll<HTMLButtonElement>('[aria-labelledby="levels-title"] button[aria-label^="Move "]')];

it('level reorder: the move buttons are disabled while the PUT is pending, two quick clicks send one request, the next order comes from the latest server order', async () => {
  const { server, release } = levelServer();
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  const up = () => element.querySelector('button[aria-label="Move 2. Kat up"]');
  await click(up());
  await click(up()); // a second click while the first PUT is still out
  expect(calls('PUT', /levels\/order$/)).toHaveLength(1);
  expect(moveButtons(element).every((b) => b.disabled)).toBe(true);
  release();
  await settle();
  expect(server.maxInFlight).toBe(1);
  expect(levelNames(element)).toEqual(['Zemin', '2. Kat', '1. Kat']);
  expect(moveButtons(element).some((b) => b.disabled)).toBe(true); // first row's up and last row's down only
  expect(moveButtons(element).filter((b) => b.disabled)).toHaveLength(2);
  await click(up()); // computed from the order the server has now
  expect(calls('PUT', /levels\/order$/)[1]!.body).toEqual({ levelIds: ['l2', 'l0', 'l1'] });
  release();
  await settle();
  expect(levelNames(element)).toEqual(['2. Kat', 'Zemin', '1. Kat']);
  done();
});

it('level reorder: the buttons stay disabled until the refetch after the PUT has landed, so a click never works from a stale order', async () => {
  const { server, release, releaseGet } = levelServer();
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  server.holdGet = true;
  await click(element.querySelector('button[aria-label="Move 2. Kat up"]'));
  release();
  await settle(); // the PUT answered; the detail refetch is still held
  expect(moveButtons(element).every((b) => b.disabled)).toBe(true);
  await click(element.querySelector('button[aria-label="Move Zemin down"]'));
  expect(calls('PUT', /levels\/order$/)).toHaveLength(1);
  releaseGet();
  await settle();
  expect(moveButtons(element).filter((b) => b.disabled)).toHaveLength(2);
  await click(element.querySelector('button[aria-label="Move Zemin down"]'));
  expect(calls('PUT', /levels\/order$/)[1]!.body).toEqual({ levelIds: ['l2', 'l0', 'l1'] });
  done();
});

it('level reorder: a failed PUT enables the buttons again and shows the error', async () => {
  state.handler = (path, method) => (method === 'PUT' ? apiError(409, 'LEVEL_ORDER_BREAKS_MAPPING') : baseHandler(path, method));
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  await click(element.querySelector('button[aria-label="Move 2. Kat up"]'));
  await settle();
  expect(element.textContent).toContain('would break a unit');
  expect(moveButtons(element).filter((b) => b.disabled)).toHaveLength(2);
  done();
});

async function deleteBuilding(element: Element) {
  await click(buttonByText(element, 'Delete building'));
  await click(buttonByText(element, 'Yes, delete'));
  await settle();
}

it('delete building: navigates without refetching the deleted building (no 404 storm), the list is refreshed when it opens', async () => {
  let deleted = false;
  state.handler = (path, method) => {
    if (method === 'DELETE' && path === '/buildings/b1') { deleted = true; return undefined; }
    if (deleted && path.startsWith('/buildings/b1')) return apiError(404, 'NOT_FOUND');
    if (deleted && path === '/buildings') return [];
    return baseHandler(path, method);
  };
  const { element, router, done } = await mount(routes, '/buildings/b1');
  await settle();
  state.calls.length = 0;
  await deleteBuilding(element);
  expect(router.state.location.pathname).toBe('/buildings');
  expect(calls('DELETE', /^\/buildings\/b1$/)).toHaveLength(1);
  expect(state.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/buildings/b1'))).toEqual([]);
  expect(calls('GET', /^\/buildings$/).length).toBeGreaterThan(0);
  expect(element.textContent).not.toContain('Building not found');
  done();
});

it('delete building: a double click on "Yes, delete" sends one DELETE and the button shows it is working', async () => {
  const gate = deferred<unknown>();
  state.handler = (path, method) => (method === 'DELETE' && path === '/buildings/b1' ? gate.promise : baseHandler(path, method));
  const { element, router, done } = await mount(routes, '/buildings/b1');
  await settle();
  await click(buttonByText(element, 'Delete building'));
  const yes = buttonByText(element, 'Yes, delete')!;
  await click(yes);
  await click(yes);
  expect(calls('DELETE', /^\/buildings\/b1$/)).toHaveLength(1);
  expect(yes.disabled).toBe(true);
  gate.resolve(undefined);
  await settle();
  expect(router.state.location.pathname).toBe('/buildings');
  done();
});

it('a failed background refetch keeps the editor (with a notice and a retry) when data is cached; a 404 does not', async () => {
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  await type(byLabel(header(element), 'Building name'), 'Benim');
  let failing = true;
  state.handler = (path, method) => {
    if (method === 'PATCH') return { ...building, name: 'Benim' };
    if (path === '/buildings/b1' && method === 'GET' && failing) return apiError(500, 'INTERNAL_ERROR');
    return baseHandler(path, method);
  };
  await click(buttonByText(header(element), 'Save'));
  await settle();
  expect(element.querySelector('[data-testid="building-header-form"]')).toBeTruthy(); // the editor, with the user's work, is still there
  expect(element.querySelector('[aria-labelledby="levels-title"]')).toBeTruthy();
  expect(element.textContent).toContain('Could not refresh');
  expect(element.textContent).not.toContain('Could not load the building');
  failing = false;
  await click(buttonByText(element, 'Try again'));
  await settle();
  expect(element.textContent).not.toContain('Could not refresh');
  expect(element.querySelector('[data-testid="building-header-form"]')).toBeTruthy();
  state.handler = (path, method) => (path === '/buildings/b1' && method === 'GET' ? apiError(404, 'NOT_FOUND') : baseHandler(path, method));
  await type(byLabel(header(element), 'Building name'), 'Başka');
  await click(buttonByText(header(element), 'Save'));
  await settle();
  expect(element.textContent).toContain('Building not found');
  expect(element.querySelector('[data-testid="building-header-form"]')).toBeNull();
  done();
});

it('level delete: asks first, can be cancelled, and a double click on the confirm sends one DELETE while it shows pending', async () => {
  const gate = deferred<unknown>();
  state.handler = (path, method) => (method === 'DELETE' && path.endsWith('/levels/l0') ? gate.promise : baseHandler(path, method));
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  const row = () => element.querySelector('[data-testid="level-l0"]')!;
  await click(row().querySelector('button[aria-label="Delete level Zemin"]'));
  expect(calls('DELETE', /levels/)).toHaveLength(0);
  expect(row().textContent).toContain('Delete level Zemin?');
  await click(buttonByText(row(), 'Cancel'));
  expect(row().textContent).not.toContain('Delete level Zemin?');
  await click(row().querySelector('button[aria-label="Delete level Zemin"]'));
  const yes = row().querySelector<HTMLButtonElement>('button[aria-label="Yes, delete level Zemin"]')!;
  await click(yes);
  await click(yes);
  expect(calls('DELETE', /levels/)).toHaveLength(1);
  expect(yes.disabled).toBe(true);
  expect(row().querySelector<HTMLButtonElement>('button[aria-label="Delete level Zemin"]')?.disabled ?? true).toBe(true);
  gate.resolve(undefined);
  await settle();
  expect(calls('DELETE', /levels/)).toHaveLength(1);
  done();
});

it('level delete: a refusal (units mapped) closes the confirm and names the units', async () => {
  state.handler = (path, method) => (method === 'DELETE' ? apiError(409, 'LEVEL_HAS_UNITS', { units: [{ homeId: 'h1', name: 'Ev h1' }] }) : baseHandler(path, method));
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  await click(element.querySelector('[data-testid="level-l0"] button[aria-label="Delete level Zemin"]'));
  await click(element.querySelector('[data-testid="level-l0"] button[aria-label="Yes, delete level Zemin"]'));
  await settle();
  expect(element.querySelector('[data-testid="level-blockers"]')!.textContent).toBe('Ev h1');
  expect(element.querySelector('button[aria-label="Yes, delete level Zemin"]')).toBeNull();
  done();
});

it('unit remove: asks first, can be cancelled, and a double click on the confirm sends one DELETE while it shows pending', async () => {
  const gate = deferred<unknown>();
  state.handler = (path, method) => (method === 'DELETE' && path.endsWith('/units/h2') ? gate.promise : baseHandler(path, method));
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  await click(element.querySelector('button[aria-label="Remove Ev h2 from the building"]'));
  expect(calls('DELETE', /units/)).toHaveLength(0);
  expect(element.textContent).toContain('Remove Ev h2 from the building?');
  await click(buttonByText(element.querySelector('[data-testid="unit-h2"]')!, 'Cancel'));
  expect(element.textContent).not.toContain('Remove Ev h2 from the building?');
  await click(element.querySelector('button[aria-label="Remove Ev h2 from the building"]'));
  const yes = element.querySelector<HTMLButtonElement>('button[aria-label="Yes, remove Ev h2"]')!;
  await click(yes);
  await click(yes);
  expect(calls('DELETE', /units/)).toHaveLength(1);
  expect(yes.disabled).toBe(true);
  gate.resolve(undefined);
  await settle();
  expect(calls('DELETE', /units/)).toHaveLength(1);
  done();
});

it('a stale error goes away after a later success (level delete refusal, then a level save)', async () => {
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  state.handler = (path, method) => (method === 'DELETE' ? apiError(409, 'LEVEL_HAS_UNITS', { units: [{ homeId: 'h1', name: 'Ev h1' }] }) : baseHandler(path, method));
  await click(element.querySelector('[data-testid="level-l0"] button[aria-label="Delete level Zemin"]'));
  await click(element.querySelector('[data-testid="level-l0"] button[aria-label="Yes, delete level Zemin"]'));
  await settle();
  expect(element.querySelector('[data-testid="level-blockers"]')).toBeTruthy();
  state.handler = baseHandler;
  const row = element.querySelector('[data-testid="level-l1"]')!;
  await type(byLabel(row, 'Level name'), '1. Kat (yeni)');
  await click(buttonByText(row, 'Save'));
  await settle();
  expect(calls('PATCH', /levels\/l1$/)).toHaveLength(1);
  expect(element.querySelector('[data-testid="level-blockers"]')).toBeNull();
  done();
});

it('a stale error goes away after a later success (add-home refusal, then a unit save)', async () => {
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  await settle();
  const panel = element.querySelector('[aria-labelledby="units-title"]')!;
  state.handler = (path, method) => (method === 'POST' && path.endsWith('/units') ? apiError(409, 'HOME_IN_OTHER_BUILDING') : baseHandler(path, method));
  await type(byLabel(panel, 'Add a home'), 'h3');
  await click(panel.querySelector('form:last-of-type button[type="submit"]'));
  expect(panel.textContent).toContain('already in another building');
  state.handler = baseHandler;
  const form = await openUnitForm(element);
  await type(byLabel(form, 'Unit no'), '3');
  await click(buttonByText(form, 'Save'));
  await settle();
  expect(calls('PATCH', /units\/h1$/)).toHaveLength(1);
  expect(element.querySelector('[aria-labelledby="units-title"]')!.textContent).not.toContain('already in another building');
  done();
});

it('view tabs: Plan is selected and holds the plan; 3D (R3-6, tests in BuildingView3D.test.tsx) and Arrange (R3-7, tests in BuildingLayout.test.tsx) are enabled', async () => {
  const { element, done } = await mount(routes, '/buildings/b1');
  await settle();
  await settle();
  const list = element.querySelector('[role="tablist"]')!;
  expect(list.getAttribute('aria-label')).toBe('Building views');
  const tabs = [...list.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  expect(tabs.map((b) => b.textContent)).toEqual(['Plan', '3D', 'Arrange']);
  expect(tabs.map((b) => b.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
  expect(tabs.map((b) => b.disabled)).toEqual([false, false, false]); // R3-7: the Arrange tab is enabled now (it was a disabled placeholder)
  const panel = element.querySelector('[role="tabpanel"]')!;
  expect(panel.getAttribute('aria-labelledby')).toBe(tabs[0]!.id);
  expect(tabs[0]!.getAttribute('aria-controls')).toBe(panel.id);
  expect(panel.querySelector('[data-testid="building-plan"]')).toBeTruthy();
  done();
});
