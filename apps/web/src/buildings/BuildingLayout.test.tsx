// @vitest-environment jsdom
// P3-8a Rev 3 R3-7: the building layout mode (drag with snap, turn, place, unplace, overlap marks, undo / redo, one batch save).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as Engine from '@keyif/scene-engine';
import { closeFootprint, placementSnapRadius, placementToHome, rotatePlanPoint, snapUnit, unitPivot, unitTurn, type MultiPoly2 } from '@keyif/scene-engine';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { testI18n } from '../test-i18n';
import { useBuilding } from './buildings.api';
import { BuildingLayout } from './BuildingLayout';
import { defaultUnitRotation } from './unitPlacement';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Call = { path: string; method: string; body?: unknown };
const state = vi.hoisted(() => ({
  calls: [] as { path: string; method: string; body?: unknown }[],
  handler: (_path: string, _method: string, _body: unknown): unknown => undefined,
}));
const engine = vi.hoisted(() => ({ overlapCalls: 0 }));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof Engine>();
  return { ...actual, unitOverlapMarks: (...args: Parameters<typeof actual.unitOverlapMarks>) => { engine.overlapCalls += 1; return actual.unitOverlapMarks(...args); } };
});
vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof Client>();
  return {
    ...actual,
    api: async (path: string, options: { method?: string; body?: unknown } = {}) => {
      const method = options.method ?? 'GET';
      state.calls.push({ path, method, body: options.body });
      const result = await state.handler(path, method, options.body);
      if (result instanceof Error) throw result;
      return result;
    },
    apiDownload: async () => undefined,
  };
});
const { ApiError } = await vi.importActual<typeof Client>('../api/client');
const apiError = (statusCode: number, code: string, details?: unknown) => new ApiError({ statusCode, code, message: code, details });

// ───────────────────────────── fixtures ─────────────────────────────

const at = '2026-11-01T00:00:00.000Z';
const T2 = '2026-11-02T00:00:00.000Z';
const T3 = '2026-11-03T00:00:00.000Z';
type P = [number, number];
const RECT = { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
const ring = (w: number, d: number): P[] => [[0, 0], [w, 0], [w, d], [0, d]];
const outlineOf = (w: number, d: number): MultiPoly2 => [[ring(w, d)]];
const levels = [
  { id: 'l0', name: 'Zemin', kind: 'GROUND', sortOrder: 0, elevation: 0 },
  { id: 'l1', name: '1. Kat', kind: 'NORMAL', sortOrder: 1, elevation: 3 },
];
const unit = (homeId: string, unitNo: string, placement: { bx: number; bz: number; bRotationY: number } | null, level = 'l0', over: Record<string, unknown> = {}) => ({
  homeId, name: `Ev ${unitNo}`, kind: 'FLAT', unitNo, bbNo: null, deedGrossArea: null, placement, by: 0,
  mappings: [{ homeLevelId: `hl-${homeId}`, buildingLevelId: level }], removed: false, createdAt: at, updatedAt: at, warnings: [], roomSummary: null, ...over,
});
type Server = { building: Record<string, unknown>; levels: unknown[]; units: Record<string, unknown>[]; schedule: unknown };
let server: Server;
const deg = (d: number) => (d * Math.PI) / 180;
const skewedRect = (['0', '1', '2', '3'] as const).map((_, i) => rotatePlanPoint(ring(6, 4)[i]!, deg(30)));
const homeC = {
  id: 'hC', name: 'Ev 3', levels: [{ id: 'hl-hC', name: 'G', elevation: 0, sortOrder: 0 }], connections: [],
  spaces: [{ id: 's-hC', levelId: 'hl-hC', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: 'r-hC', name: 'Salon', ceilingHeight: 2.6, floorPolygon: skewedRect, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [] } }],
};
const fixture = (): Server => ({
  building: { id: 'b1', name: 'Güneş Apt', blockName: null, kind: 'RESIDENTIAL', northAngle: null, createdAt: at, updatedAt: at },
  levels: structuredClone(levels),
  units: [
    unit('hA', '1', { bx: 0, bz: 0, bRotationY: 0 }),
    unit('hB', '2', { bx: 14, bz: 0, bRotationY: 0 }),
    unit('hC', '3', null),
    unit('hD', '4', { bx: 0, bz: 0, bRotationY: 0 }, 'l1'),
  ],
  schedule: { areaBasis: 'HOME_AREA_TABLE', areaBasisNote: '', areaLabel: '', rows: [], totals: { unitCount: 0, removedCount: 0, netArea: 0, openArea: 0, perLevel: [], unmapped: { netArea: 0, openArea: 0 }, note: '' }, toleranceNote: '', notice: '' },
});
/** What the real API does with a batch: writes the placements, bumps the unit rows, answers with the written units. */
function applyBatch(body: { units: { homeId: string; placement: { bx: number; bz: number; bRotationY: number } | null }[] }, stamp = T2) {
  const written = body.units.map((item) => {
    const u = server.units.find((x) => x.homeId === item.homeId)!;
    u.placement = item.placement;
    u.updatedAt = stamp;
    const { warnings: _w, roomSummary: _r, ...plain } = u;
    return plain;
  });
  return { units: written };
}
function baseHandler(path: string, method: string, body: unknown): unknown {
  if (path === '/buildings/b1' && method === 'GET') return structuredClone(server);
  if (path === '/buildings/b1/placements' && method === 'PATCH') return applyBatch(body as never);
  const fp = /^\/buildings\/b1\/footprints\?levelId=(\w+)$/.exec(path);
  if (fp) {
    const lvl = fp[1]!;
    return {
      levelId: lvl,
      units: server.units
        .filter((u) => u.placement !== null && (u.mappings as { buildingLevelId: string }[]).some((m) => m.buildingLevelId === lvl))
        .map((u) => ({ homeId: u.homeId, placement: u.placement, by: 0, fallback: false, outline: outlineOf(10, 8) })),
    };
  }
  if (path === '/homes/hC') return homeC;
  if (path === '/homes') return [];
  return undefined;
}

// ───────────────────────────── harness ─────────────────────────────

let host: HTMLElement | undefined;
let root: ReturnType<typeof createRoot> | undefined;
let queryClient: QueryClient;
let router: ReturnType<typeof createMemoryRouter>;
let spyRect: ReturnType<typeof vi.spyOn> | undefined;
let nowMs = 1_000_000;

function Harness() {
  const q = useBuilding('b1');
  if (!q.data) return null;
  return <BuildingLayout buildingId="b1" levels={q.data.levels} units={q.data.units} northAngle={null} active />;
}
async function mountLayout() {
  const i18n = await testI18n('en');
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  router = createMemoryRouter([{ path: '/buildings/b1', Component: Harness }, { path: '/away', element: <p data-testid="away">away</p> }], { initialEntries: ['/buildings/b1'] });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<QueryClientProvider client={queryClient}><I18nextProvider i18n={i18n}><RouterProvider router={router} /></I18nextProvider></QueryClientProvider>);
  });
  await settle();
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const settle = async (n = 5) => { for (let i = 0; i < n; i++) await flush(); };
const q = (id: string) => host!.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const qa = (selector: string) => [...host!.querySelectorAll<HTMLElement>(selector)];
const svg = () => host!.querySelector<SVGSVGElement>('[data-testid="layout-plan"]')!;
const calls = (method: string, re: RegExp): Call[] => state.calls.filter((c) => c.method === method && re.test(c.path));
const patches = () => calls('PATCH', /\/placements$/);
const click = async (el: Element | null | undefined) => { if (!el) throw new Error('element not found'); await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); await flush(); };

/** view -> client pixels, the way an SVG with `preserveAspectRatio="xMidYMid meet"` in an 800 x 600 box maps. */
const view = () => svg().getAttribute('viewBox')!.split(/\s+/).map(Number) as [number, number, number, number];
const scale = () => { const [, , w, h] = view(); return Math.min(RECT.width / w, RECT.height / h); };
const px = ([x, z]: P): P => {
  const [vx, vz, w, h] = view();
  const s = scale();
  return [Math.round((RECT.width - w * s) / 2 + (x - vx) * s), Math.round((RECT.height - h * s) / 2 + (z - vz) * s)];
};
const ptr = (type: string, c: P, buttons = 1) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: c[0], clientY: c[1], button: 0, buttons });
const unitEl = (id: string) => q(`layout-unit-${id}`)!;
/** The pixels per metre the plan had when the last drag started (the view is frozen for the gesture, then refits). */
let gestureScale = 1;
async function drag(id: string, from: P, to: P) {
  const a = px(from), b = px(to);
  gestureScale = scale();
  const mid: P = [Math.round((a[0] + b[0]) / 2), Math.round((a[1] + b[1]) / 2)];
  await act(async () => { unitEl(id).dispatchEvent(ptr('pointerdown', a)); });
  await act(async () => { svg().dispatchEvent(ptr('pointermove', mid)); });
  await act(async () => { svg().dispatchEvent(ptr('pointermove', b)); });
  await act(async () => { svg().dispatchEvent(ptr('pointerup', b, 0)); });
  await flush();
  return [(b[0] - a[0]) / gestureScale, (b[1] - a[1]) / gestureScale] as P;
}
async function select(id: string, at: P) {
  const a = px(at);
  await act(async () => { unitEl(id).dispatchEvent(ptr('pointerdown', a)); });
  await act(async () => { svg().dispatchEvent(ptr('pointerup', a, 0)); });
}
const press = async (key: string, o: { shift?: boolean; ctrl?: boolean; meta?: boolean; alt?: boolean } = {}, target?: Element) => {
  await act(async () => { (target ?? unitEl('hB')).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, shiftKey: o.shift, ctrlKey: o.ctrl, metaKey: o.meta, altKey: o.alt })); });
};
const pose = () => { const p = q('layout-pose')!; return { x: Number(p.dataset.x), z: Number(p.dataset.z), rot: Number(p.dataset.rot) }; };
const saveBody = () => patches().at(-1)?.body as { units: { homeId: string; baseUpdatedAt: string; placement: { bx: number; bz: number; bRotationY: number } | null }[] };
const rectOutline = outlineOf(10, 8);
const poseOf = (x: number, z: number, rotationY = 0) => ({ x, z, rotationY });

beforeEach(async () => {
  state.calls.length = 0;
  server = fixture();
  state.handler = baseHandler;
  nowMs = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
  spyRect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
  await mountLayout();
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  spyRect?.mockRestore();
  vi.restoreAllMocks();
});

// ───────────────────────────── what is drawn ─────────────────────────────

it('draws the placed units of the chosen level, lists the unplaced ones of that level in the tray, and follows the level chips', async () => {
  expect(unitEl('hA')).toBeTruthy();
  expect(unitEl('hB')).toBeTruthy();
  expect(q('layout-unit-hD')).toBeNull(); // another level
  expect(q('layout-tray-hC')).not.toBeNull();
  expect(q('layout-tray-hA')).toBeNull();
  const chip = [...host!.querySelectorAll('button')].find((b) => b.textContent === '1. Kat')!;
  await click(chip);
  await settle();
  expect(q('layout-unit-hD')).not.toBeNull();
  expect(q('layout-unit-hA')).toBeNull();
  expect(q('layout-tray-hC')).toBeNull(); // hC maps to the ground level only
});

it('nothing is saved or asked while nothing changed: Save is disabled and a visit leaves silently', async () => {
  expect(q('layout-save')).toHaveProperty('disabled', true);
  await act(async () => { await router.navigate('/away'); });
  expect(q('away')).not.toBeNull();
});

// ───────────────────────────── drag and snap ─────────────────────────────

it('a drag with snapping on lands the unit 0.20 m from its neighbour (the engine decides), one move in the batch body', async () => {
  const to: P = [19 - 3.9, 4]; // B's left edge ends 0.1 m from A's right wall
  const d = await drag('hB', [19, 4], to);
  const raw = poseOf(14 + d[0], 0 + d[1]);
  const expected = snapUnit(
    { id: 'hB', outline: rectOutline, start: poseOf(14, 0), pose: raw, others: [{ id: 'hA', outline: rectOutline, pose: poseOf(0, 0) }] },
    { radius: placementSnapRadius(gestureScale) },
  );
  expect(expected.pose.x).toBeCloseTo(10.2, 6); // the party band: a gap under 0.15 m goes to 0.20 m
  await click(q('layout-save'));
  expect(patches()).toHaveLength(1);
  const body = saveBody();
  expect(body.units).toHaveLength(1);
  expect(body.units[0]).toMatchObject({ homeId: 'hB', baseUpdatedAt: at });
  expect(body.units[0]!.placement!.bx).toBeCloseTo(expected.pose.x, 6);
  expect(body.units[0]!.placement!.bz).toBeCloseTo(expected.pose.z, 6);
  expect(body.units[0]!.placement!.bRotationY).toBeCloseTo(expected.pose.rotationY, 9);
  expect(body.units[0]!.placement!.bx).toBeCloseTo(10.2, 6);
});

it('draws the snap line while the pointer is down and removes it after the drop', async () => {
  const a = px([19, 4]), b = px([19 - 3.9, 4]);
  await act(async () => { unitEl('hB').dispatchEvent(ptr('pointerdown', a)); });
  await act(async () => { svg().dispatchEvent(ptr('pointermove', b)); });
  expect(qa('[data-testid="layout-snapline"]').length).toBeGreaterThan(0);
  await act(async () => { svg().dispatchEvent(ptr('pointerup', b, 0)); });
  expect(qa('[data-testid="layout-snapline"]')).toHaveLength(0);
});

it('with snapping off the unit goes where the pointer is', async () => {
  await click(q('layout-snap'));
  expect((q('layout-snap') as HTMLInputElement).checked).toBe(false);
  const d = await drag('hB', [19, 4], [19 - 3.9, 4]);
  await click(q('layout-save'));
  const p = saveBody().units[0]!.placement!;
  expect(p.bx).toBeCloseTo(14 + d[0], 6);
  expect(p.bx).not.toBeCloseTo(10.2, 3);
  expect(p.bz).toBeCloseTo(d[1], 6);
  expect(p.bRotationY).toBe(0);
});

it('a tap only selects: no move, no step, nothing to save', async () => {
  await select('hB', [19, 4]);
  expect(q('layout-pose')).not.toBeNull();
  expect(q('layout-save')).toHaveProperty('disabled', true);
  expect(q('layout-undo')).toHaveProperty('disabled', true);
});

// ───────────────────────────── turning and keys ─────────────────────────────

it('turns by 90 degrees and 1 degree about the unit pivot (counter-clockwise for +)', async () => {
  await select('hB', [19, 4]);
  await click(q('layout-rot-plus90'));
  const expected = unitTurn(poseOf(14, 0), rectOutline, Math.PI / 2);
  const p = pose();
  expect(p.x).toBeCloseTo(expected.x, 2);
  expect(p.z).toBeCloseTo(expected.z, 2);
  expect(p.rot).toBeCloseTo(90, 2);
  // the pivot keeps its building position
  const pivot = unitPivot(rectOutline);
  const before = placementToHome(poseOf(14, 0), pivot);
  const after = placementToHome(poseOf(p.x, p.z, deg(p.rot)), pivot);
  expect(after[0]).toBeCloseTo(before[0], 2);
  expect(after[1]).toBeCloseTo(before[1], 2);
  nowMs += 5000;
  await click(q('layout-rot-minus1'));
  expect(pose().rot).toBeCloseTo(89, 2);
  await click(q('layout-save'));
  expect(saveBody().units[0]!.placement!.bRotationY).toBeCloseTo(deg(89), 6);
});

it('keyboard: arrows nudge 1 cm (10 cm with Shift), [ and ] turn 1 degree, { and } turn 90 degrees, and the keys do nothing without a selection', async () => {
  await press('ArrowRight'); // nothing selected yet
  expect(q('layout-pose')).toBeNull();
  await select('hB', [19, 4]);
  await press('ArrowRight');
  expect(pose().x).toBeCloseTo(14.01, 6);
  nowMs += 5000;
  await press('ArrowDown', { shift: true });
  expect(pose().z).toBeCloseTo(0.1, 6);
  nowMs += 5000;
  await press(']');
  expect(pose().rot).toBeCloseTo(1, 4);
  nowMs += 5000;
  await press('[');
  expect(pose().rot).toBeCloseTo(0, 4);
  nowMs += 5000;
  await press('}');
  expect(pose().rot).toBeCloseTo(90, 4);
  await press('{');
  expect(pose().rot).toBeCloseTo(0, 4);
  const e = new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true });
  await act(async () => { unitEl('hB').dispatchEvent(e); });
  expect(e.defaultPrevented).toBe(true); // the page does not scroll
});

it('W1: [ and ] turn the unit when typed with AltGr (Ctrl+Alt) or Option (Alt), as on a Turkish keyboard; Cmd+[ stays the browser\'s', async () => {
  await select('hB', [19, 4]);
  await press(']', { alt: true });
  expect(pose().rot).toBeCloseTo(1, 4); // Option on a Mac
  nowMs += 5000;
  await press(']', { ctrl: true, alt: true });
  expect(pose().rot).toBeCloseTo(2, 4); // AltGr on Windows
  nowMs += 5000;
  await press('[', { ctrl: true, alt: true });
  await press('[', { alt: true });
  expect(pose().rot).toBeCloseTo(0, 4);
  await press('}', { ctrl: true, alt: true });
  expect(pose().rot).toBeCloseTo(90, 4); // { and } are AltGr keys on the same layout
  await press('{', { alt: true });
  expect(pose().rot).toBeCloseTo(0, 4);
  const cmd = new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true, metaKey: true });
  await act(async () => { unitEl('hB').dispatchEvent(cmd); });
  expect(pose().rot).toBeCloseTo(0, 4);
  expect(cmd.defaultPrevented).toBe(false); // Cmd+[ is "back" and is left alone
  await press('ArrowRight', { alt: true }); // other keys with Alt stay unhandled
  expect(pose().x).toBeCloseTo(14, 6);
});

it('W1: Ctrl/Cmd+Z and Ctrl+Y still undo and redo next to the bracket keys', async () => {
  await select('hB', [19, 4]);
  await press(']', { ctrl: true, alt: true });
  expect(pose().rot).toBeCloseTo(1, 4);
  await press('z', { ctrl: true });
  expect(pose().rot).toBeCloseTo(0, 4);
  await press('y', { ctrl: true });
  expect(pose().rot).toBeCloseTo(1, 4);
});

it('nudges within half a second are one undo step; a later one is another', async () => {
  await select('hB', [19, 4]);
  await press('ArrowRight');
  nowMs += 200;
  await press('ArrowRight');
  expect(pose().x).toBeCloseTo(14.02, 6);
  await click(q('layout-undo'));
  expect(pose().x).toBeCloseTo(14, 6); // both nudges in one step
  await click(q('layout-redo'));
  expect(pose().x).toBeCloseTo(14.02, 6);
  nowMs += 3000;
  await press('ArrowRight');
  await click(q('layout-undo'));
  expect(pose().x).toBeCloseTo(14.02, 6);
});

it('Ctrl+Z / Ctrl+Shift+Z (and Cmd) undo and redo', async () => {
  await select('hB', [19, 4]);
  await press('ArrowRight');
  await press('z', { ctrl: true });
  expect(pose().x).toBeCloseTo(14, 6);
  await press('z', { ctrl: true, shift: true });
  expect(pose().x).toBeCloseTo(14.01, 6);
  await press('z', { meta: true });
  expect(pose().x).toBeCloseTo(14, 6);
});

// ───────────────────────────── history ─────────────────────────────

it('undo and redo move one gesture at a time: a drag, then a turn', async () => {
  await click(q('layout-snap')); // off: the drag lands where the pointer is
  const d = await drag('hB', [19, 4], [19 - 3, 4]);
  const afterDrag = 14 + d[0];
  expect(pose().x).toBeCloseTo(afterDrag, 6);
  await click(q('layout-rot-plus90'));
  expect(pose().rot).toBeCloseTo(90, 4);
  await click(q('layout-undo')); // the turn
  expect(pose().rot).toBeCloseTo(0, 4);
  expect(pose().x).toBeCloseTo(afterDrag, 6);
  await click(q('layout-undo')); // the drag
  expect(pose().x).toBeCloseTo(14, 6);
  expect(q('layout-undo')).toHaveProperty('disabled', true);
  expect(q('layout-save')).toHaveProperty('disabled', true); // back to the stored state: nothing to save
  await click(q('layout-redo'));
  expect(pose().x).toBeCloseTo(afterDrag, 6);
  await click(q('layout-redo'));
  expect(pose().rot).toBeCloseTo(90, 4);
  expect(q('layout-redo')).toHaveProperty('disabled', true);
});

// ───────────────────────────── place and unplace ─────────────────────────────

it('unplacing a unit moves it to the tray and the batch carries a null placement for it', async () => {
  await select('hA', [5, 4]);
  await click(q('layout-unplace'));
  expect(q('layout-unit-hA')).toBeNull();
  expect(q('layout-tray-hA')).not.toBeNull();
  await click(q('layout-save'));
  expect(saveBody().units).toEqual([{ homeId: 'hA', baseUpdatedAt: at, placement: null }]);
});

it('places an unplaced unit at the start pose: the home\'s default rotation, 2 m right of the level footprints, tops aligned', async () => {
  await click(q('layout-place-hC'));
  await settle();
  expect(calls('GET', /^\/homes\/hC$/)).toHaveLength(1);
  expect(q('layout-tray-hC')).toBeNull();
  expect(unitEl('hC')).not.toBeNull();
  await click(q('layout-save'));
  const item = saveBody().units[0]!;
  expect(item).toMatchObject({ homeId: 'hC', baseUpdatedAt: at });
  const rot = defaultUnitRotation(homeC as never);
  expect(Math.abs(rot)).toBeGreaterThan(0.4); // the skewed home is turned square to the building grid
  expect(item.placement!.bRotationY).toBeCloseTo(rot, 9);
  const outline = closeFootprint([skewedRect as P[]]).outline[0]![0]!;
  const placed = outline.map((p) => placementToHome({ x: item.placement!.bx, z: item.placement!.bz, rotationY: item.placement!.bRotationY }, p as P));
  expect(Math.min(...placed.map((p) => p[0]))).toBeCloseTo(24 + 2, 1); // B's right edge is 24
  expect(Math.min(...placed.map((p) => p[1]))).toBeCloseTo(0, 1); // the level's top is z = 0
  expect(item.placement!.bx).toBe(Math.round(item.placement!.bx * 1000) / 1000);
});

it('a double click on Place fetches the home once and places the unit once', async () => {
  const button = q('layout-place-hC')!;
  await act(async () => { button.click(); button.click(); });
  await settle();
  expect(calls('GET', /^\/homes\/hC$/)).toHaveLength(1);
  await click(q('layout-save'));
  expect(saveBody().units).toHaveLength(1);
});

it('an unreadable home leaves the unit in the tray and says so', async () => {
  state.handler = (path, method, body) => (path === '/homes/hC' ? apiError(500, 'INTERNAL') : baseHandler(path, method, body));
  await click(q('layout-place-hC'));
  await settle();
  expect(q('layout-tray-hC')).not.toBeNull();
  expect(q('layout-error')!.textContent).toMatch(/could not/i);
  expect(q('layout-save')).toHaveProperty('disabled', true);
});

// ───────────────────────────── overlaps ─────────────────────────────

it('two units that overlap get a mark and a warning text, and saving is still possible', async () => {
  expect(q('layout-overlaps')).toBeNull();
  await click(q('layout-snap'));
  await drag('hB', [19, 4], [9, 4]); // B's left edge lands at about x = 4: it overlaps A
  const marks = qa('[data-testid^="layout-overlap-hA-hB"]');
  expect(marks.length).toBeGreaterThan(0);
  expect(q('layout-overlaps')!.textContent).toMatch(/overlap/i);
  expect(q('layout-save')).toHaveProperty('disabled', false);
  await click(q('layout-save'));
  expect(patches()).toHaveLength(1);
});

// ───────────────────────────── save ─────────────────────────────

it('sends only the changed units, each with its own base, and updates the cache from the response', async () => {
  server.units.find((u) => u.homeId === 'hA')!.updatedAt = T2; // the unit rows were saved at different times
  await act(async () => { await queryClient.invalidateQueries({ queryKey: ['buildings', 'b1'] }); });
  await settle();
  await click(q('layout-snap'));
  await drag('hA', [5, 4], [5, 7]);
  await drag('hB', [19, 4], [19, 1]);
  await click(q('layout-place-hC'));
  await settle();
  expect(q('layout-changed')!.textContent).toMatch(/3/);
  await click(q('layout-save'));
  const body = saveBody();
  expect(body.units.map((u) => u.homeId).sort()).toEqual(['hA', 'hB', 'hC']);
  expect(body.units.find((u) => u.homeId === 'hA')!.baseUpdatedAt).toBe(T2);
  expect(body.units.find((u) => u.homeId === 'hB')!.baseUpdatedAt).toBe(at);
  expect(body.units.find((u) => u.homeId === 'hC')!.baseUpdatedAt).toBe(at);
  expect(body.units.every((u) => !('by' in u))).toBe(true);
  // the cache carries the response (new updatedAt, new placement) and the layout is clean again
  const cached = queryClient.getQueryData<{ units: { homeId: string; updatedAt: string; placement: unknown }[] }>(['buildings', 'b1'])!;
  expect(cached.units.find((u) => u.homeId === 'hB')).toMatchObject({ updatedAt: T2, placement: body.units.find((u) => u.homeId === 'hB')!.placement });
  expect(q('layout-save')).toHaveProperty('disabled', true);
  expect(calls('GET', /^\/buildings\/b1$/).length).toBeGreaterThan(1); // the detail was invalidated and read again
  expect(calls('GET', /footprints/).length).toBeGreaterThan(2);
});

it('a double click on Save sends one request', async () => {
  let release!: (v: unknown) => void;
  state.handler = (path, method, body) => (path === '/buildings/b1/placements' ? new Promise((r) => { release = () => r(applyBatch(body as never)); }) : baseHandler(path, method, body));
  await drag('hB', [19, 4], [19, 2]);
  const save = q('layout-save')!;
  await act(async () => { save.click(); save.click(); });
  await act(async () => { save.click(); });
  expect(patches()).toHaveLength(1);
  await act(async () => { release(undefined); });
  await settle();
  expect(patches()).toHaveLength(1);
  expect(q('layout-save')).toHaveProperty('disabled', true);
});

it('the layout is inert while a save is in flight: an edit made meanwhile is refused, not silently lost', async () => {
  let release!: (v: unknown) => void;
  state.handler = (path, method, body) => (path === '/buildings/b1/placements' ? new Promise((r) => { release = () => r(applyBatch(body as never)); }) : baseHandler(path, method, body));
  await drag('hB', [19, 4], [19, 2]);
  const saved = pose();
  await click(q('layout-save'));
  expect(patches()).toHaveLength(1);
  // while the request is open: keys, turn buttons, tray, undo and discard do nothing
  await press('ArrowRight');
  await press(']');
  expect(pose()).toEqual(saved);
  for (const id of ['layout-rot-plus90', 'layout-unplace', 'layout-undo', 'layout-discard', 'layout-place-hC']) expect(q(id), id).toHaveProperty('disabled', true);
  await click(q('layout-place-hC'));
  expect(calls('GET', /^\/homes\/hC$/)).toHaveLength(0);
  const a = px([5, 4]);
  await act(async () => { unitEl('hA').dispatchEvent(ptr('pointerdown', a)); });
  await act(async () => { svg().dispatchEvent(ptr('pointermove', [a[0] + 80, a[1]])); });
  await act(async () => { svg().dispatchEvent(ptr('pointerup', [a[0] + 80, a[1]], 0)); });
  await act(async () => { release(undefined); });
  await settle();
  expect(q('layout-changed')!.textContent).toBe('No changes'); // nothing was added to a draft that the answer then threw away
  expect(patches()).toHaveLength(1);
  const cached = queryClient.getQueryData<{ units: { homeId: string; placement: { bx: number } }[] }>(['buildings', 'b1'])!;
  expect(cached.units.find((u) => u.homeId === 'hA')!.placement.bx).toBe(0); // A was not dragged meanwhile
  expect(cached.units.find((u) => u.homeId === 'hB')!.placement.bx).toBeCloseTo(saved.x, 6);
});

it('a pointer press focuses the unit, so the keys reach it right after a click', async () => {
  await select('hB', [19, 4]);
  expect(document.activeElement).toBe(unitEl('hB'));
});

it('W2: selecting a unit does not move or re-insert any focusable unit node, and the selected one is still painted last', async () => {
  const order0 = qa('[data-testid^="layout-unit-"]').map((e) => e.dataset.testid);
  expect(order0).toEqual(['layout-unit-hA', 'layout-unit-hB']);
  expect(q('layout-selected-overlay')).toBeNull();
  const removed: Node[] = [];
  const observer = new MutationObserver((records) => { for (const r of records) r.removedNodes.forEach((n) => removed.push(n)); });
  observer.observe(svg(), { childList: true, subtree: true });
  await select('hA', [5, 4]); // the first drawn unit: the old sort moved it to the end
  await select('hB', [19, 4]);
  await select('hA', [5, 4]);
  observer.disconnect();
  expect(qa('[data-testid^="layout-unit-"]').map((e) => e.dataset.testid)).toEqual(order0);
  expect(removed).not.toContain(unitEl('hA')); // a re-inserted node is blurred by a real browser
  expect(removed).not.toContain(unitEl('hB'));
  expect(document.activeElement).toBe(unitEl('hA'));
  // painted last: a non-focusable copy of the selected outline after every focusable unit, inert for the pointer and the reader
  const overlay = q('layout-selected-overlay')!;
  expect(overlay).not.toBeNull();
  expect(overlay.getAttribute('aria-hidden')).toBe('true');
  expect(overlay.getAttribute('tabindex')).toBeNull();
  expect(overlay.querySelector('[tabindex]')).toBeNull();
  expect(overlay.getAttribute('class')).toMatch(/pointer-events-none/);
  for (const id of ['hA', 'hB']) expect(unitEl(id).compareDocumentPosition(overlay) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(overlay.querySelector('path')!.getAttribute('d')).toBe(unitEl('hA').querySelector('path')!.getAttribute('d'));
  await click(q('layout-unplace'));
  expect(q('layout-selected-overlay')).toBeNull(); // nothing selected: no overlay
});

it('W2: a Tab-style focus selects the unit without re-ordering it either', async () => {
  const el = unitEl('hA');
  const order0 = qa('[data-testid^="layout-unit-"]').map((e) => e.dataset.testid);
  await act(async () => { el.focus(); });
  expect(q('layout-selected-overlay')).not.toBeNull();
  expect(qa('[data-testid^="layout-unit-"]').map((e) => e.dataset.testid)).toEqual(order0);
  expect(document.activeElement).toBe(el);
  await press('ArrowRight', {}, el);
  expect(pose().x).toBeCloseTo(0.01, 6);
  expect(document.activeElement).toBe(el); // the arrows keep reaching the same node
});

it('maps the pointer with getScreenCTM().inverse() when the SVG has one, else with the box maths', async () => {
  // a mapping that differs from the fallback one: 20 px per metre, origin at (100, 50)
  const inv = { a: 1 / 20, b: 0, c: 0, d: 1 / 20, e: -100 / 20, f: -50 / 20 };
  Object.defineProperty(svg(), 'getScreenCTM', { configurable: true, value: () => ({ inverse: () => inv }) });
  await click(q('layout-snap')); // off: the unit goes where the pointer is
  await act(async () => { unitEl('hB').dispatchEvent(ptr('pointerdown', [500, 150])); });
  await act(async () => { svg().dispatchEvent(ptr('pointermove', [700, 150])); });
  await act(async () => { svg().dispatchEvent(ptr('pointermove', [700, 250])); });
  await act(async () => { svg().dispatchEvent(ptr('pointerup', [700, 250], 0)); });
  await flush();
  expect(pose().x).toBeCloseTo(14 + 10, 4); // 200 px / 20 px per metre
  expect(pose().z).toBeCloseTo(5, 4); // 100 px / 20
});

it('overlap marks are computed at most once per animation frame during a drag and once more when the gesture ends', async () => {
  const frames: (() => void)[] = [];
  const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(() => cb(0)); return frames.length; });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
  await click(q('layout-snap'));
  const a = px([19, 4]);
  const before = engine.overlapCalls;
  await act(async () => { unitEl('hB').dispatchEvent(ptr('pointerdown', a)); });
  for (let i = 1; i <= 6; i++) await act(async () => { svg().dispatchEvent(ptr('pointermove', [a[0] - 10 * i * 3, a[1]])); });
  expect(engine.overlapCalls - before).toBeLessThanOrEqual(0); // six moves, no frame yet: nothing recomputed
  expect(raf.mock.calls.length).toBeGreaterThan(0);
  expect(raf.mock.calls.length).toBeLessThanOrEqual(1); // one pending frame serves all six moves
  await act(async () => { frames.splice(0).forEach((f) => f()); });
  expect(engine.overlapCalls - before).toBe(1); // the frame reads the latest pose once
  await act(async () => { svg().dispatchEvent(ptr('pointerup', [a[0] - 180, a[1]], 0)); });
  await flush();
  expect(engine.overlapCalls - before).toBe(2); // gesture end: the final pose
  expect(qa('[data-testid^="layout-overlap-hA-hB"]').length).toBeGreaterThan(0);
});

it('a 409 UNIT_CHANGED reloads, names the changed unit, drops its draft and keeps the drafts of the others', async () => {
  await click(q('layout-snap'));
  await drag('hA', [5, 4], [5, 6]);
  await drag('hB', [19, 4], [19, 2]);
  const bUnit = server.units.find((u) => u.homeId === 'hB')!; // somebody else moved B meanwhile
  bUnit.placement = { bx: 50, bz: 5, bRotationY: 0 };
  bUnit.updatedAt = T3;
  state.handler = (path, method, body) => (path === '/buildings/b1/placements' && state.calls.filter((c) => c.method === 'PATCH').length === 1 ? apiError(409, 'UNIT_CHANGED', { homeId: 'hB', homeIds: ['hB'] }) : baseHandler(path, method, body));
  await click(q('layout-save'));
  await settle();
  expect(patches()).toHaveLength(1);
  expect(q('layout-notice')!.textContent).toContain('2'); // unit no of B
  expect(q('layout-changed')!.textContent).toMatch(/1/);
  await select('hB', [50 + 5, 5 + 4]); // B shows the server's placement now
  expect(pose().x).toBeCloseTo(50, 6);
  await click(q('layout-save'));
  const body = saveBody();
  expect(patches()).toHaveLength(2);
  expect(body.units).toHaveLength(1);
  expect(body.units[0]).toMatchObject({ homeId: 'hA', baseUpdatedAt: at });
  expect(body.units[0]!.placement!.bz).toBeCloseTo(2, 1);
  expect(q('layout-notice')).toBeNull();
});

it('a 404 that names units drops their drafts and says they are no longer in the building', async () => {
  await click(q('layout-snap'));
  await drag('hB', [19, 4], [19, 2]);
  server.units = server.units.filter((u) => u.homeId !== 'hB');
  state.handler = (path, method, body) => (path === '/buildings/b1/placements' ? apiError(404, 'NOT_FOUND', { homeIds: ['hB'] }) : baseHandler(path, method, body));
  await click(q('layout-save'));
  await settle();
  expect(q('layout-notice')!.textContent).toMatch(/no longer/i);
  expect(q('layout-unit-hB')).toBeNull();
  expect(q('layout-save')).toHaveProperty('disabled', true);
});

it('another failure keeps the whole draft and shows an error', async () => {
  state.handler = (path, method, body) => (path === '/buildings/b1/placements' ? apiError(500, 'INTERNAL') : baseHandler(path, method, body));
  await drag('hB', [19, 4], [19, 2]);
  await click(q('layout-save'));
  await settle();
  expect(q('layout-error')).not.toBeNull();
  expect(q('layout-save')).toHaveProperty('disabled', false);
  expect(q('layout-changed')!.textContent).toMatch(/1/);
});

// ───────────────────────────── leaving ─────────────────────────────

it('leaving with unsaved changes asks in the page; Stay keeps the draft, Leave goes', async () => {
  await drag('hB', [19, 4], [19, 2]);
  const confirm = vi.spyOn(window, 'confirm');
  await act(async () => { await router.navigate('/away'); });
  expect(q('away')).toBeNull();
  const dialog = q('layout-dialog')!;
  expect(dialog.getAttribute('role')).toBe('alertdialog');
  expect(dialog.textContent).toMatch(/unsaved/i);
  await click(q('layout-dialog-stay'));
  expect(q('layout-dialog')).toBeNull();
  expect(q('layout-changed')!.textContent).toMatch(/1/);
  await act(async () => { await router.navigate('/away'); });
  await click(q('layout-dialog-leave'));
  await settle();
  expect(q('away')).not.toBeNull();
  expect(confirm).not.toHaveBeenCalled();
});

it('beforeunload is armed while there are unsaved changes and not otherwise', async () => {
  const fire = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
  expect(fire()).toBe(false);
  await drag('hB', [19, 4], [19, 2]);
  expect(fire()).toBe(true);
  await click(q('layout-save'));
  expect(fire()).toBe(false);
});
