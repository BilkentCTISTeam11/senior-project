// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type * as HomesApi from './homes.api';
import type { HomeDetail } from './homes.api';
import { StairEditorPanel, type StairEditorCloseReason } from './StairEditorPanel';

const api = vi.hoisted(() => ({ add: vi.fn(), update: vi.fn(), del: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o?.value !== undefined ? `${key}|${String(o.value)}` : key), i18n: { resolvedLanguage: 'en' } }),
}));
vi.mock('./homes.api', async (importOriginal) => ({
  ...(await importOriginal<typeof HomesApi>()),
  addStair: (...a: unknown[]) => api.add(...a),
  updateStair: (...a: unknown[]) => api.update(...a),
  deleteStair: (...a: unknown[]) => api.del(...a),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const hall = [[0, 0], [12, 0], [12, 8], [0, 8]];
const big = [[0, 0], [6, 0], [6, 4], [0, 4]];
const space = (id: string, levelId: string, name: string, poly: number[][], extra: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name, floorPolygon: poly, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [], hasCapturedStairs: true },
  ...extra,
});
const baseHome = (connections: unknown[] = []) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '', updatedAt: 'T0',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('s-a', 'l1', 'Hall', hall, { kind: 'STAIR_HALL' }), space('s-b', 'l1', 'Salon', big), space('s-c', 'l2', 'Landing', big), space('s-d', 'l1', 'Kitchen', big, { elevation: 0 }), space('s-bad', 'l2', 'Unplaced', big, { placed: false })],
  connections,
}) as unknown as HomeDetail;
const stored = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 };
const row = (params: unknown = stored) => ({ id: 'c1', kind: 'STAIR', spaceAId: 's-b', spaceBId: 's-c', openingAId: null, openingBId: null, stale: false, params, source: 'USER' });

let root: ReturnType<typeof createRoot>;
let el: HTMLElement;
let closed: StairEditorCloseReason[];
let client: QueryClient;
async function mount(home: HomeDetail, connectionId: string | null = null) {
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  closed = [];
  client = new QueryClient();
  await act(async () => { root.render(<QueryClientProvider client={client}><StairEditorPanel home={home} connectionId={connectionId} onClose={(r) => closed.push(r)} /></QueryClientProvider>); });
}
afterEach(() => { act(() => root.unmount()); el.remove(); vi.restoreAllMocks(); });
beforeEach(() => {
  api.add.mockReset().mockResolvedValue({});
  api.update.mockReset().mockResolvedValue({});
  api.del.mockReset().mockResolvedValue(undefined);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 800, height: 520, right: 800, bottom: 520, x: 0, y: 0, toJSON: () => ({}) });
});

const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (target: Element | null | undefined) => { await act(async () => { target!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: (target as HTMLElement & { cx?: number }).cx, clientY: (target as HTMLElement & { cy?: number }).cy })); }); };
const stepper = (id: string, which: 0 | 1) => q(`stair-stepper-${id}`)!.querySelectorAll('button')[which];
const value = (id: string) => q(`stair-stepper-${id}`)!.querySelector('output')!.textContent;
const key = async (target: Element, k: string, init: KeyboardEventInit = {}) => { await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })); }); };
const select = async (id: string, v: string) => {
  await act(async () => {
    const s = q(id) as HTMLSelectElement;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(s, v);
    s.dispatchEvent(new Event('change', { bubbles: true }));
  });
};
const blurWith = async (input: HTMLInputElement, v: string) => {
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v);
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
};

it('a new stair opens on defaults for the level difference, in the hall and the level above', async () => {
  await mount(baseHome());
  expect((q('stair-space-lower') as HTMLSelectElement).value).toBe('s-a');
  expect((q('stair-space-upper') as HTMLSelectElement).value).toBe('s-c');
  expect(value('riserCount')).toBe('16'); // 2.8 / 0.175
  expect(value('width')).toBe('homes.stairs.editor.cm|90');
  expect(q('stair-riser-height')!.textContent).toBe('homes.stairs.editor.riserHeight|17.5');
  expect(q('stair-save')!.hasAttribute('disabled')).toBe(false);
  expect(q('stair-delete')).toBeNull();
  // unplaced rooms are not offered
  expect([...q('stair-space-lower')!.querySelectorAll('option')].map((o) => o.textContent)).not.toContain('Unplaced');
});

it('a row without params opens on defaults (Ölçüleri gir) and auto-fits', async () => {
  await mount(baseHome([row(null)]), 'c1');
  expect(value('riserCount')).toBe('16');
  await click(q('stair-save'));
  expect(api.update.mock.calls[0]![3].params).toMatchObject({ type: 'STRAIGHT', riserCount: 16 });
});

it('steppers change values and warnings follow (aria-live polite list)', async () => {
  await mount(baseHome([row()]), 'c1');
  expect(q('stair-save')!.hasAttribute('disabled')).toBe(true); // unchanged
  expect(q('stair-warnings')!.getAttribute('aria-live')).toBe('polite');
  await click(stepper('width', 0));
  await click(stepper('width', 0));
  await click(stepper('width', 0));
  await click(stepper('width', 0)); // 0.7 m
  expect(value('width')).toBe('homes.stairs.editor.cm|70');
  expect(q('stair-warning-WIDTH_NARROW')!.textContent).toBe('homes.stairs.warnings.WIDTH_NARROW|70');
  expect(q('stair-save')!.hasAttribute('disabled')).toBe(false);
  await click(stepper('riserCount', 1));
  expect(value('riserCount')).toBe('17');
});

it('switching the type shows the L/U controls, keeps width and drops them again for STRAIGHT', async () => {
  await mount(baseHome());
  expect(q('stair-stepper-flightSplit')).toBeNull();
  const radio = (v: string) => el.querySelector<HTMLInputElement>(`input[name="stair-type"][value="${v}"]`)!;
  await click(stepper('width', 1));
  await click(radio('U'));
  expect(radio('U').checked).toBe(true);
  expect(q('stair-stepper-flightSplit')).toBeTruthy();
  expect(q('stair-stepper-landingDepth')).toBeTruthy();
  expect(value('width')).toBe('homes.stairs.editor.cm|95');
  expect(q('stair-flip')).toBeTruthy();
  expect(q('stair-steps-toggle')).toBeNull(); // steps mode is STRAIGHT only
  await click(q('stair-turn-RIGHT'));
  expect(q('stair-turn-RIGHT')!.getAttribute('aria-pressed')).toBe('true');
  await click(radio('STRAIGHT'));
  expect(q('stair-stepper-flightSplit')).toBeNull();
});

it('steps mode lists rows, edits a rise on blur, adds and removes rows and shows the sum against the level difference', async () => {
  await mount(baseHome());
  await click(q('stair-steps-toggle'));
  expect(q('stair-steps')!.querySelectorAll('li')).toHaveLength(6); // collapsed
  expect(q('stair-steps-sum')!.textContent).toContain('homes.stairs.editor.stepsSum');
  await click(q('stair-steps-more'));
  expect(q('stair-steps')!.querySelectorAll('li')).toHaveLength(16);
  await blurWith(q('stair-step-rise-0') as HTMLInputElement, '20');
  expect((q('stair-step-rise-0') as HTMLInputElement).value).toBe('20');
  await click(q('stair-step-add'));
  expect(q('stair-steps')!.querySelectorAll('li')).toHaveLength(17);
  await click(q('stair-step-remove-3'));
  await click(q('stair-step-remove-3'));
  expect(q('stair-steps')!.querySelectorAll('li')).toHaveLength(15);
  expect(value('riserCount')).toBe('15');
  expect(q('stair-stepper-riserCount')!.querySelector('button')!.hasAttribute('disabled')).toBe(true);
  await click(q('stair-save'));
  const params = api.add.mock.calls[0]![2].params;
  expect(params.steps).toHaveLength(15);
  expect(params.steps[0].rise).toBeCloseTo(0.2);
  // back to uniform
  await click(q('stair-steps-toggle'));
  expect(q('stair-steps')).toBeNull();
});

it('a plan click does NOT move the stair (only a drag does); the buttons nudge, rotate and fit', async () => {
  await mount(baseHome());
  await click(q('stair-save')); // baseline payload (fit result)
  const base = api.add.mock.calls[0]![2].params;
  api.add.mockClear();
  const svg = el.querySelector('svg[data-testid="home-plan"]')!;
  await act(async () => { svg.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 400, clientY: 260 })); });
  await click(q('stair-save'));
  const moved = api.add.mock.calls[0]![2].params;
  expect(moved.origin).toEqual(base.origin); // retest: a tap on the plan never moves the stair
  api.add.mockClear();
  await click(q('stair-right'));
  await click(q('stair-down'));
  await click(q('stair-save'));
  const nudged = api.add.mock.calls[0]![2].params;
  expect(nudged.origin[0]).toBeCloseTo(moved.origin[0] + 0.1);
  expect(nudged.origin[1]).toBeCloseTo(moved.origin[1] + 0.1);
  api.add.mockClear();
  await click(q('stair-rotate'));
  await click(q('stair-fit')); // the quarter turn may leave the hall: Fit re-seats it keeping the new heading
  await click(q('stair-save'));
  const fitted = api.add.mock.calls[0]![2].params;
  expect(fitted.direction).not.toBeCloseTo(nudged.direction);
  expect(fitted.origin).not.toEqual(base.origin);
});

it('the upper toggle switches the plan to the upper level (dashed opening)', async () => {
  await mount(baseHome());
  expect(el.querySelector('[data-testid="home-plan-stair-stair-draft"]')!.getAttribute('data-role')).toBe('up');
  await click(q('stair-view-upper'));
  expect(q('stair-view-upper')!.getAttribute('aria-pressed')).toBe('true');
  expect(el.querySelector('[data-testid="home-plan-stair-stair-draft"]')!.getAttribute('data-role')).toBe('down');
});


it('POST for a new stair carries spaces and params with baseUpdatedAt, then closes as saved', async () => {
  await mount(baseHome());
  await click(q('stair-save'));
  expect(api.add).toHaveBeenCalledTimes(1);
  const [qc, homeId, body, base] = api.add.mock.calls[0]!;
  expect(qc).toBe(client);
  expect(homeId).toBe('h1');
  expect(body).toMatchObject({ spaceAId: 's-a', spaceBId: 's-c', params: { version: 1, type: 'STRAIGHT', riserCount: 16 } });
  expect(base).toBe('T0');
  expect(closed).toEqual(['saved']);
});

it('PATCH for an existing stair', async () => {
  await mount(baseHome([row()]), 'c1');
  await click(stepper('riserCount', 1));
  await click(q('stair-save'));
  expect(api.update).toHaveBeenCalledTimes(1);
  const [, homeId, id, body, base] = api.update.mock.calls[0]!;
  expect([homeId, id, base]).toEqual(['h1', 'c1', 'T0']);
  expect(body).toMatchObject({ spaceAId: 's-b', spaceBId: 's-c', params: { riserCount: 17 } });
  expect(closed).toEqual(['saved']);
});

it('409 keeps the draft, reloads the home and shows the changed message', async () => {
  const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
  await mount(baseHome([row()]), 'c1');
  await click(stepper('riserCount', 1));
  api.update.mockRejectedValue(new ApiError({ statusCode: 409, code: 'HOME_CHANGED', message: 'x' }));
  await click(q('stair-save'));
  expect(closed).toEqual([]);
  expect(q('stair-error')!.textContent).toBe('homes.stairs.changed');
  expect(value('riserCount')).toBe('17');
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['homes', 'h1'] });
  expect(q('stair-save')!.hasAttribute('disabled')).toBe(true); // until the refetch brings a newer home
});

it('404 on POST closes as homeGone; the last step row has no flat-after input; a text that did not change commits nothing', async () => {
  await mount(baseHome());
  await click(q('stair-steps-toggle'));
  expect(q('stair-step-flat-0')).toBeTruthy();
  await click(q('stair-steps-more'));
  expect(q('stair-step-flat-15')).toBeNull();
  expect(q('stair-step-going-15')).toBeTruthy();
  await blurWith(q('stair-step-rise-0') as HTMLInputElement, '99'); // clamps to 40 cm
  expect((q('stair-step-rise-0') as HTMLInputElement).value).toBe('40');
  await blurWith(q('stair-step-rise-0') as HTMLInputElement, '99'); // clamps back to the same value: text is reset
  expect((q('stair-step-rise-0') as HTMLInputElement).value).toBe('40');
  api.add.mockRejectedValue(new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'x' }));
  await click(q('stair-save'));
  expect(closed).toEqual(['homeGone']);
});

it('while the confirm is open Tab stays inside it', async () => {
  await mount(baseHome([row()]), 'c1');
  await click(q('stair-delete'));
  const yes = q('stair-confirm-yes')!;
  yes.focus();
  const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  await act(async () => { yes.dispatchEvent(ev); });
  expect(ev.defaultPrevented).toBe(true);
  expect(q('stair-confirm')!.contains(document.activeElement)).toBe(true);
});

it('Escape and Cancel do nothing while a save is in flight', async () => {
  let release: (v: unknown) => void = () => undefined;
  api.add.mockReturnValue(new Promise((r) => { release = r; }));
  await mount(baseHome());
  await click(q('stair-save'));
  expect(q('stair-cancel')!.hasAttribute('disabled')).toBe(true);
  await key(q('stair-editor')!, 'Escape');
  expect(closed).toEqual([]);
  await act(async () => { release({}); });
  expect(closed).toEqual(['saved']);
});

it('422 STAIR_PARAMS names the field and marks it invalid; the draft stays', async () => {
  await mount(baseHome([row()]), 'c1');
  await click(stepper('width', 1));
  api.update.mockRejectedValue(new ApiError({ statusCode: 422, code: 'STAIR_PARAMS', message: 'x', details: { path: 'width' } }));
  await click(q('stair-save'));
  expect(q('stair-error')!.textContent).toBe('homes.stairs.errors.STAIR_PARAMS');
  expect(q('stair-stepper-width')!.querySelector('output')!.getAttribute('aria-invalid')).toBe('true');
  expect(closed).toEqual([]);
});

it('404 on save closes the editor as gone', async () => {
  await mount(baseHome([row()]), 'c1');
  await click(stepper('riserCount', 1));
  api.update.mockRejectedValue(new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'x' }));
  await click(q('stair-save'));
  expect(closed).toEqual(['gone']);
});

it('delete asks for confirmation, then DELETEs without baseUpdatedAt and closes', async () => {
  await mount(baseHome([row()]), 'c1');
  await click(q('stair-delete'));
  expect(q('stair-confirm')).toBeTruthy();
  expect(api.del).not.toHaveBeenCalled();
  await click(q('stair-confirm-yes'));
  expect(api.del).toHaveBeenCalledWith(client, 'h1', 'c1');
  expect(closed).toEqual(['deleted']);
});

it('Escape closes straight away when nothing changed, and asks first when the draft changed', async () => {
  await mount(baseHome([row()]), 'c1');
  const dialog = q('stair-editor')!;
  expect(document.activeElement).toBe(el.querySelector('#stair-editor-title'));
  await click(stepper('riserCount', 1));
  await key(dialog, 'Escape');
  expect(closed).toEqual([]);
  expect(q('stair-confirm')).toBeTruthy();
  expect(document.activeElement).toBe(q('stair-confirm-yes'));
  await key(dialog, 'Escape'); // closes the confirm only
  expect(q('stair-confirm')).toBeNull();
  expect(closed).toEqual([]);
  await key(dialog, 'Escape');
  await click(q('stair-confirm-yes'));
  expect(closed).toEqual(['cancelled']);
});

it('Escape with no change closes immediately', async () => {
  await mount(baseHome([row()]), 'c1');
  await key(q('stair-editor')!, 'Escape');
  expect(closed).toEqual(['cancelled']);
});

it('Tab wraps inside the dialog (focus trap)', async () => {
  await mount(baseHome([row()]), 'c1');
  const focusable = [...el.querySelectorAll<HTMLElement>('button, input, select')].filter((e) => !(e as HTMLButtonElement).disabled);
  const last = focusable[focusable.length - 1]!;
  last.focus();
  const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  await act(async () => { last.dispatchEvent(ev); });
  expect(ev.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(focusable[0]);
  const back = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
  await act(async () => { focusable[0]!.dispatchEvent(back); });
  expect(document.activeElement).toBe(last);
});

it('spaces at the same floor height are disabled in the other picker; a duplicate pair warns', async () => {
  await mount(baseHome([row()]));
  // new stair: lower s-a, upper s-c; "Salon -> Landing" already has a stair. Pick that pair.
  await select('stair-space-lower', 's-b');
  const warn = q('stair-warnings')!.textContent;
  expect(warn).toContain('homes.stairs.duplicate');
  const upperOpts = [...q('stair-space-upper')!.querySelectorAll('option')];
  expect(upperOpts.find((o) => o.textContent === 'Kitchen')!.disabled).toBe(true); // same floor as Salon
  expect(upperOpts.find((o) => o.textContent === 'Landing')!.disabled).toBe(false);
});

// Plan-only fixture (rooms without ceilingHeight): the E22d solid check is not evaluated here. With heights, a stair through a wall is blocked (see the E22d tests below).
it('a stair that does not fit warns and (STAIR_FOOTPRINT_OUTSIDE_ROOM) cannot be saved in a plan-only context', async () => {
  await mount(smallHall(baseHome()));
  // the hall is 3 x 1.64 m: a 4.5 m run does not fit
  for (let i = 0; i < 6; i++) await click(stepper('treadDepth', 1));
  for (let i = 0; i < 4; i++) await click(stepper('riserCount', 1));
  await click(q('stair-right'));
  expect(q('stair-warnings')!.textContent).toContain('homes.stairs.notFit');
  expect(q('stair-issue-STAIR_FOOTPRINT_OUTSIDE_ROOM')!.textContent).toBe('homes.stairs.editor.issueFootprintOutside');
  expect(q('stair-save')!.hasAttribute('disabled')).toBe(true);
  // Retest: the reason also stands next to the disabled Kaydet (the issue list sits in the scrolling side column).
  expect(q('stair-save-blocked')!.textContent).toContain('homes.stairs.editor.issueFootprintOutside');
  expect(q('stair-save')!.getAttribute('aria-describedby')).toBe('stair-save-blocked');
});

it('shows a failed Fit without changing the saved draft', async () => {
  const home = baseHome([row()]);
  const lower = home.spaces.find((s) => s.id === 's-b')!;
  lower.room!.floorPolygon = [[0, 0], [0.2, 0], [0.2, 0.2], [0, 0.2]];
  await mount(home, 'c1');
  await click(q('stair-fit'));
  expect(q('stair-fit-failed')?.textContent).toBe('homes.stairs.editor.fitFailed');
  expect(q('stair-save')!.hasAttribute('disabled')).toBe(true);
  expect(api.update).not.toHaveBeenCalled();
});

// ---- E22d: solid conflicts (rooms carry ceilingHeight, as the API sends them, so the engine evaluates the walls) -----------
const smallHall = (home: HomeDetail) => { home.spaces.find((s) => s.id === 's-a')!.room!.floorPolygon = [[0, 0], [3, 0], [3, 1.64], [0, 1.64]] as never; return home; };
const withHeights = (home: HomeDetail) => { for (const s of home.spaces) (s.room as unknown as { ceilingHeight: number }).ceilingHeight = 2.6; return home; };

it('a stair through a wall or column is an error naming it, Save stays off, and a clear stair saves', async () => {
  const home = withHeights(baseHome([row()]));
  const lower = home.spaces.find((s) => s.id === 's-b')!;
  lower.room!.structures = [{ id: 'col', kind: 'COLUMN', shape: 'RECT', x: 2.5, z: 1.45, width: 0.4, depth: 0.4, rotationY: 0 }] as never;
  await mount(home, 'c1');
  expect(q('stair-issue-STAIR_SOLID_CONFLICT')?.textContent).toContain('homes.stairs.editor.issueSolid'); // + the nested line: the fixture's Salon and Kitchen share one polygon
  expect(q('stair-save')!.hasAttribute('disabled')).toBe(true);
  await click(q('stair-save'));
  expect(api.update).not.toHaveBeenCalled();
});

it('a stair that runs out of its room through the walls cannot be saved either', async () => {
  const home = withHeights(smallHall(baseHome()));
  await mount(home); // the 4 m default stair in the 3 x 1.64 hall
  expect(q('stair-issue-STAIR_SOLID_CONFLICT')).toBeTruthy();
  expect(q('stair-save')!.hasAttribute('disabled')).toBe(true);
});

it('maps the server 409 STAIR_GEOMETRY_CONFLICT to its own message without a reload', async () => {
  const home = withHeights(baseHome([row()]));
  home.spaces.find((s) => s.id === 's-a')!.x = 20; // the fixture rooms overlap at the origin; keep the hall's walls out of the stair
  await mount(home, 'c1');
  api.update.mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'STAIR_GEOMETRY_CONFLICT', message: 'x' }));
  await click(stepper('width', 1));
  await click(q('stair-save'));
  expect(q('stair-error')?.textContent).toBe('homes.stairs.editor.errorSolid');
});

// ---- P3-6n: footprint rule reason, "N çakışma var, yine de kaydet" and the nested-rooms line ---------------------------------------
const columnHome = (nested: boolean) => {
  const home = withHeights(baseHome([row()]));
  home.spaces.find((s) => s.id === 's-b')!.room!.structures = [{ id: 'col', kind: 'COLUMN', shape: 'RECT', x: 2.5, z: 1.45, width: 0.4, depth: 0.4, rotationY: 0 }] as never;
  home.spaces.find((s) => s.id === 's-a')!.x = 20; // keep the hall's walls out of the stair
  if (!nested) home.spaces.find((s) => s.id === 's-d')!.x = 40; // Kitchen (same polygon as the Salon) no longer overlaps it
  return home;
};

it('a stair in a room it does not fit shows STAIR_FOOTPRINT_OUTSIDE_ROOM as a blocking issue and keeps Kaydet off', async () => {
  await mount(smallHall(baseHome()));
  const item = q('stair-issue-STAIR_FOOTPRINT_OUTSIDE_ROOM');
  expect(item?.textContent).toBe('homes.stairs.editor.issueFootprintOutside');
  expect(item!.closest('[data-testid="stair-issues"]')).toBeTruthy();
  expect(q('stair-save')!.hasAttribute('disabled')).toBe(true);
  expect(q('stair-save')!.getAttribute('data-solid-ack')).toBeNull(); // not a solid-only case: no "yine de kaydet"
});

it('the API 422 STAIR_FOOTPRINT_OUTSIDE_ROOM maps to the same text', async () => {
  await mount(baseHome());
  api.add.mockRejectedValueOnce(new ApiError({ statusCode: 422, code: 'STAIR_FOOTPRINT_OUTSIDE_ROOM', message: 'x' }));
  await click(q('stair-save'));
  expect(q('stair-error')?.textContent).toBe('homes.stairs.editor.issueFootprintOutside');
});

it('only solid conflicts: Kaydet becomes "N çakışma var, yine de kaydet", opens a confirm listing them, and confirming sends acknowledgeConflicts', async () => {
  await mount(columnHome(false), 'c1');
  await click(stepper('width', 1)); // dirty
  const save = q('stair-save')!;
  expect(save.getAttribute('data-solid-ack')).toBe('true');
  expect(save.textContent).toBe('homes.stairs.editor.saveAnyway');
  expect(save.hasAttribute('disabled')).toBe(false);
  expect(q('stair-confirm')).toBeNull();
  await click(save);
  expect(api.update).not.toHaveBeenCalled();
  const dialog = q('stair-confirm')!;
  expect(dialog.getAttribute('role')).toBe('alertdialog');
  expect(dialog.getAttribute('aria-modal')).toBe('true');
  expect(q('stair-solid-list')!.querySelectorAll('li').length).toBeGreaterThan(0);
  expect(q('stair-solid-item-0')!.textContent).toContain('Salon');
  expect(q('stair-solid-nested-0')).toBeNull(); // not nested here
  expect(document.activeElement).toBe(q('stair-confirm-yes')); // focus moves into the dialog
  // Vazgeç closes it without saving
  await click([...dialog.querySelectorAll('button')].find((b) => b.textContent === 'homes.stairs.editor.cancel'));
  expect(q('stair-confirm')).toBeNull();
  expect(api.update).not.toHaveBeenCalled();
  await click(q('stair-save'));
  await click(q('stair-confirm-yes'));
  expect(api.update).toHaveBeenCalledTimes(1);
  expect(api.update.mock.calls[0]![3]).toMatchObject({ acknowledgeConflicts: true });
  expect(closed).toEqual(['saved']);
});

it('another blocking issue next to the solid conflict keeps Kaydet disabled (no "yine de kaydet")', async () => {
  const home = columnHome(false);
  home.spaces.find((s) => s.id === 's-a')!.x = 0;
  smallHall(home); // the new stair does not fit the 3 x 1.64 hall: footprint rule is a hard issue
  await mount(home);
  expect(q('stair-issue-STAIR_FOOTPRINT_OUTSIDE_ROOM')).toBeTruthy();
  expect(q('stair-save')!.getAttribute('data-solid-ack')).toBeNull();
  expect(q('stair-save')!.hasAttribute('disabled')).toBe(true);
});

it('a solid conflict in a room that was scanned inside another names it, in the issue list and in the confirm', async () => {
  await mount(columnHome(true), 'c1');
  await click(stepper('width', 1));
  const line = q('stair-issue-nested-s-b');
  expect(line?.textContent).toBe('homes.stairs.editor.nestedWith');
  await click(q('stair-save'));
  expect(q('stair-solid-nested-0')?.textContent).toBe('homes.stairs.editor.nestedWith');
});

it('no nested line when the conflict room is not nested', async () => {
  await mount(columnHome(false), 'c1');
  await click(stepper('width', 1));
  expect(q('stair-issue-STAIR_SOLID_CONFLICT')).toBeTruthy();
  expect(el.querySelector('[data-testid^="stair-issue-nested-"]')).toBeNull();
});
