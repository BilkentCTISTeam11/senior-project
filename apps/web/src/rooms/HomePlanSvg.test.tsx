// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createInstance } from 'i18next';
import { afterEach, expect, it, vi } from 'vitest';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { homePlan } from '@keyif/scene-engine';
import { HomePlanSvg, pointNearPolygon } from './HomePlanSvg';
import type { HomeDetail } from './homes.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, o?: { count?: number }) => (o?.count === undefined ? key : `${key}:${o.count}`),
    i18n: { resolvedLanguage: 'en' },
  }),
}));

const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
const space = (id: string, levelId: string, elevation = 0) => ({
  id, levelId, kind: 'STAIR_HALL', roomType: null, x: 0, z: 0, rotationY: 0, elevation, placed: true,
  room: { id: `room-${id}`, name: id, ceilingHeight: 2.6, floorPolygon: square, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [] },
});
const params = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 };
const stair = (p: unknown = params, kind = 'STAIR') => ({ id: 'c1', kind, spaceAId: 'a', spaceBId: 'b', openingAId: null, openingBId: null, stale: false, params: p });
const home = (connections: unknown[]) => ({
  id: 'h1', name: 'Home', customName: null, createdAt: '', updatedAt: '',
  levels: [{ id: 'l0', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l1', name: 'First', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('a', 'l0'), space('b', 'l1')], connections,
}) as unknown as HomeDetail;

let root: ReturnType<typeof createRoot> | undefined;
let el: HTMLElement;
async function render(h: HomeDetail, levelId: string) {
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => { root!.render(<HomePlanSvg home={h} levelId={levelId} />); });
}
afterEach(() => { act(() => root?.unmount()); el.remove(); });

it('draws the up stair on the lower level with treads, break line and the Up label', async () => {
  await render(home([stair()]), 'l0');
  const g = el.querySelector('[data-testid="home-plan-stair-c1"]')!;
  expect(g.getAttribute('data-role')).toBe('up');
  expect(g.querySelectorAll('line')).toHaveLength(13);
  expect(g.querySelectorAll('polyline')).toHaveLength(2); // break line + arrow
  expect(g.querySelector('polygon')!.getAttribute('stroke-dasharray')).toBeNull();
  expect(el.querySelector('[data-testid="home-plan-stair-label-c1"]')!.textContent).toBe('homes.plan.stairUp');
  expect(el.querySelector('svg')!.getAttribute('aria-label')).toContain('homes.plan.labelStairs:1');
});

it('draws the down stair on the upper level, dashed, with the Down label', async () => {
  await render(home([stair()]), 'l1');
  const g = el.querySelector('[data-testid="home-plan-stair-c1"]')!;
  expect(g.getAttribute('data-role')).toBe('down');
  expect(g.querySelector('polygon')!.getAttribute('stroke-dasharray')).not.toBeNull();
  expect(g.querySelectorAll('line')).toHaveLength(1); // solid top edge
  expect(el.querySelector('[data-testid="home-plan-stair-label-c1"]')!.textContent).toBe('homes.plan.stairDown');
});

it('is not focusable or clickable', async () => {
  await render(home([stair()]), 'l0');
  const g = el.querySelector('[data-testid="home-plan-stair-c1"]')!;
  expect(g.getAttribute('tabindex')).toBeNull();
  expect(g.getAttribute('role')).toBeNull();
  expect(g.getAttribute('class')).toContain('pointer-events-none');
});

it('draws nothing for malformed params, and no link dot for a STAIR', async () => {
  await render(home([stair({ version: 1, type: 'SPIRAL' })]), 'l0');
  expect(el.querySelector('[data-testid^="home-plan-stair-"]')).toBeNull();
  expect(el.querySelector('svg')!.getAttribute('aria-label')).not.toContain('labelStairs');
  expect(el.querySelectorAll('circle')).toHaveLength(0);
});

it('no link dot even when the stair draws', async () => {
  await render(home([stair()]), 'l0');
  expect(el.querySelectorAll('circle')).toHaveLength(0);
  expect(el.querySelector('[data-testid^="home-plan-entrance-"]')).toBeNull();
});

it('draws the stairwell outline solid on the upper level and none on the lower', async () => {
  await render(home([stair()]), 'l1');
  const rings = el.querySelectorAll('[data-testid^="home-plan-stairwell-c1-"]');
  expect(rings.length).toBeGreaterThan(0);
  expect(rings[0]!.getAttribute('stroke-width')).toBe('1.5');
  expect(rings[0]!.getAttribute('class')).toContain('stroke-ink-700');
  expect(rings[0]!.getAttribute('stroke-dasharray')).toBeNull();
  act(() => root?.unmount()); el.remove();
  await render(home([stair()]), 'l0');
  expect(el.querySelectorAll('[data-testid^="home-plan-stairwell-"]')).toHaveLength(0);
});

it('has the STAIRWELL_UNDER_WALL warning text in en and tr', () => {
  expect(en.homes.stairs.warnings.STAIRWELL_UNDER_WALL).toBe('The stairwell opening lies under an upper-floor wall; consult a structural engineer.');
  expect(tr.homes.stairs.warnings.STAIRWELL_UNDER_WALL).toBe('Merdiven boşluğu üst kattaki bir duvarın altına denk geliyor; statik mühendis görüşü gerekir.');
});

it('resolves the stair count label in en and tr', async () => {
  const make = async (lng: string, translation: Record<string, unknown>) => {
    const i18n = createInstance();
    await i18n.init({ lng, resources: { [lng]: { translation } }, interpolation: { escapeValue: false } });
    return i18n;
  };
  const e = await make('en', en);
  expect(e.t('homes.plan.labelStairs', { count: 1 })).toBe(', 1 staircase');
  expect(e.t('homes.plan.labelStairs', { count: 2 })).toBe(', 2 staircases');
  const t = await make('tr', tr);
  expect(t.t('homes.plan.labelStairs', { count: 1 })).toBe(', 1 merdiven');
});

it('onPlanPoint maps a click through the camera back to home metres and does not break room clicks', async () => {
  const onPlanPoint = vi.fn();
  const onSelect = vi.fn();
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  const rect = { left: 10, top: 20, width: 400, height: 260, right: 410, bottom: 280, x: 10, y: 20, toJSON: () => ({}) };
  const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rect);
  await act(async () => { root!.render(<HomePlanSvg home={home([])} levelId="l0" onPlanPoint={onPlanPoint} onSelect={onSelect} />); });
  const svg = el.querySelector('svg')!;
  // The square is 4 x 3 m, centred; the plan centre (viewBox 400,260 -> client 210,150) is its centre (2, 1.5).
  await act(async () => { svg.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 210, clientY: 150 })); });
  const [x, z] = onPlanPoint.mock.calls[0]![0] as [number, number];
  expect(x).toBeCloseTo(2, 6);
  expect(z).toBeCloseTo(1.5, 6);
  // The 3 m height limits the fit: 416 / 3 viewBox units per metre, half that in client px: +208/3 px = +1 m.
  await act(async () => { svg.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 210 + 208 / 3, clientY: 150 })); });
  expect((onPlanPoint.mock.calls[1]![0] as [number, number])[0]).toBeCloseTo(3, 1);
  // A room click still selects and also reports the point.
  await act(async () => { el.querySelector('[data-space-id="a"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 210, clientY: 150 })); });
  expect(onSelect).toHaveBeenCalledWith('a');
  // Zoom in (button): the same client point maps to the same metres only at the centre; off-centre it changes.
  const before = (onPlanPoint.mock.calls[1]![0] as [number, number])[0];
  await act(async () => { el.querySelector<HTMLButtonElement>('button[aria-label="homes.plan.zoomIn"]')!.click(); });
  await act(async () => { svg.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 210 + 208 / 3, clientY: 150 })); });
  const after = (onPlanPoint.mock.calls.at(-1)![0] as [number, number])[0];
  expect(after).toBeCloseTo(2 + (before - 2) / 1.25, 1);
  spy.mockRestore();
});

it('without onPlanPoint a click does nothing', async () => {
  await render(home([]), 'l0');
  expect(() => el.querySelector('svg')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))).not.toThrow();
});

it('draws the stair well outline (solid) and the railing lines', async () => {
  const u = { version: 2, type: 'U', origin: [1, 1], direction: 0, width: 0.9, riserCount: 14, flightSplit: 7, treadDepth: 0.27, flightGap: 0.3, turn: 'LEFT', landingDepth: 0.9,
    well: { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.9, handrailOnTop: true } },
    railings: { inner: { kind: 'BALUSTER', height: 0.9, spacing: 0.12 }, outer: { kind: 'BALUSTER', height: 0.9, spacing: 0.12 } } };
  await render(home([stair(u)]), 'l0');
  const well = el.querySelector('[data-testid="home-plan-stair-well-c1-0"]')!;
  expect(well.getAttribute('stroke-width')).toBe('1.5');
  expect(well.getAttribute('class')).toContain('stroke-ink-700');
  expect(well.getAttribute('stroke-dasharray')).toBeNull();
  const rail = el.querySelector('[data-testid="home-plan-stair-railing-c1-0"]')!;
  expect(rail.getAttribute('stroke-width')).toBe('1');
  expect(rail.getAttribute('class')).toContain('stroke-ink-500');
});

// ---- P3-6h-b: fitExtent and the stair drag ----
const RECT = { left: 10, top: 20, width: 400, height: 260, right: 410, bottom: 280, x: 10, y: 20, toJSON: () => ({}) };
const BOUNDS = { minX: -1, maxX: 5, minZ: -1, maxZ: 4 };
/** Home metres -> client px for the mocked rect with the plan fitted to `b` (10 % padding, camera at rest). */
const toClient = (m: [number, number], b: { minX: number; maxX: number; minZ: number; maxZ: number }): [number, number] => {
  const ppm = Math.min(640 / (b.maxX - b.minX), 416 / (b.maxZ - b.minZ));
  const vx = 400 + (m[0] - (b.minX + b.maxX) / 2) * ppm, vy = 260 + (m[1] - (b.minZ + b.maxZ) / 2) * ppm;
  return [RECT.left + vx / 2, RECT.top + vy / 2];
};
// MouseEvent client coordinates are integers, so the mapped metres are exact only to about 1 cm.
const ptr = (type: string, c: [number, number], buttons = 1) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: c[0], clientY: c[1], button: 0, buttons });
const centroid = (poly: readonly (readonly number[])[]): [number, number] => [poly.reduce((a, p) => a + p[0]!, 0) / poly.length, poly.reduce((a, p) => a + p[1]!, 0) / poly.length];

async function renderWith(h: HomeDetail, levelId: string, props: Partial<Parameters<typeof HomePlanSvg>[0]>) {
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => { root!.render(<HomePlanSvg home={h} levelId={levelId} {...props} />); });
}
const cameraTransformOf = () => el.querySelector('[data-testid="home-plan-camera"]')!.getAttribute('transform');

it('fitExtent keeps the projection fixed when the stair changes, and the plan extent alone does not', async () => {
  const wide = { ...params, origin: [1, 1] };
  const moved = { ...params, origin: [3, 1] };
  const first = home([stair(wide)]);
  await renderWith(first, 'l0', { fitExtent: BOUNDS });
  const before = el.querySelector('[data-testid="home-plan-room-a"] polygon')!.getAttribute('points');
  expect(before).toBeTruthy();
  const withExtent = (h: HomeDetail) => act(async () => { root!.render(<HomePlanSvg home={h} levelId="l0" fitExtent={BOUNDS} />); });
  await withExtent(home([stair(moved)]));
  expect(el.querySelector('[data-testid="home-plan-room-a"] polygon')!.getAttribute('points')).toBe(before);
  expect(cameraTransformOf()).toContain('scale(1)');
  // Without fitExtent the same move rescales the room polygon (the extent includes the stair).
  act(() => root?.unmount()); el.remove();
  await renderWith(first, 'l0', {});
  const auto = el.querySelector('[data-testid="home-plan-room-a"] polygon')!.getAttribute('points');
  await act(async () => { root!.render(<HomePlanSvg home={home([stair({ ...params, origin: [3.5, 1], direction: Math.PI / 2 })])} levelId="l0" />); });
  expect(el.querySelector('[data-testid="home-plan-room-a"] polygon')!.getAttribute('points')).not.toBe(auto);
});

it('pointNearPolygon: inside, outside, and within the margin', () => {
  const sq: [number, number][] = [[0, 0], [2, 0], [2, 2], [0, 2]];
  expect(pointNearPolygon([1, 1], sq)).toBe(true);
  expect(pointNearPolygon([2.05, 1], sq)).toBe(false);
  expect(pointNearPolygon([2.05, 1], sq, 0.1)).toBe(true);
  expect(pointNearPolygon([2.3, 1], sq, 0.1)).toBe(false);
});

it('stair drag reports start, throttled move and end with home-metre points, and no plan point', async () => {
  const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
  const frames: (() => void)[] = [];
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const h = home([stair()]);
  const stairPoly = homePlan(h, 'l0').stairs[0]!.footprint;
  const extent = homePlan(h, 'l0').extent!;
  const onStairDrag = vi.fn();
  const onPlanPoint = vi.fn();
  await renderWith(h, 'l0', { dragStairId: 'c1', onStairDrag, onPlanPoint, fitExtent: extent });
  const svg = el.querySelector('svg')!;
  const c = centroid(stairPoly);
  const down = toClient(c, extent);
  await act(async () => { svg.dispatchEvent(ptr('pointerdown', down)); });
  expect(onStairDrag).toHaveBeenCalledTimes(1);
  const [p0, phase0] = onStairDrag.mock.calls[0]!;
  expect(phase0).toBe('start');
  expect(p0[0]).toBeCloseTo(c[0], 1);
  expect(p0[1]).toBeCloseTo(c[1], 1);
  expect(svg.style.cursor).toBe('grabbing');
  // Several moves within one frame report only the last one.
  const target = toClient([c[0] + 0.5, c[1] + 0.25], extent);
  await act(async () => {
    svg.dispatchEvent(ptr('pointermove', toClient([c[0] + 0.2, c[1]], extent)));
    svg.dispatchEvent(ptr('pointermove', target));
  });
  expect(onStairDrag).toHaveBeenCalledTimes(1);
  expect(frames).toHaveLength(1);
  await act(async () => { frames.shift()!(); });
  expect(onStairDrag).toHaveBeenCalledTimes(2);
  const [p1, phase1] = onStairDrag.mock.calls[1]!;
  expect(phase1).toBe('move');
  expect(p1[0]).toBeCloseTo(c[0] + 0.5, 1);
  expect(p1[1]).toBeCloseTo(c[1] + 0.25, 1);
  // A pending move is flushed before the end.
  await act(async () => { svg.dispatchEvent(ptr('pointermove', toClient([c[0] + 0.6, c[1]], extent))); });
  await act(async () => { svg.dispatchEvent(ptr('pointerup', toClient([c[0] + 0.6, c[1]], extent), 0)); });
  const phases = onStairDrag.mock.calls.map((x) => x[1]);
  expect(phases).toEqual(['start', 'move', 'move', 'end']);
  expect((onStairDrag.mock.calls[3]![0] as [number, number])[0]).toBeCloseTo(c[0] + 0.6, 1);
  expect(svg.style.cursor).toBe('');
  // The click after the drag is swallowed; the camera did not pan.
  await act(async () => { svg.dispatchEvent(ptr('click', toClient([c[0] + 0.6, c[1]], extent), 0)); });
  expect(onPlanPoint).not.toHaveBeenCalled();
  expect(cameraTransformOf()).toContain('translate(0 0)');
  vi.unstubAllGlobals();
  spy.mockRestore();
});

it('a footprint click without movement does not fire onPlanPoint, a click outside still does', async () => {
  const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
  const h = home([stair()]);
  const plan = homePlan(h, 'l0');
  const extent = plan.extent!;
  const onStairDrag = vi.fn();
  const onPlanPoint = vi.fn();
  await renderWith(h, 'l0', { dragStairId: 'c1', onStairDrag, onPlanPoint, fitExtent: extent });
  const svg = el.querySelector('svg')!;
  const inside = toClient(centroid(plan.stairs[0]!.footprint), extent);
  await act(async () => {
    svg.dispatchEvent(ptr('pointerdown', inside));
    svg.dispatchEvent(ptr('pointerup', inside, 0));
    svg.dispatchEvent(ptr('click', inside, 0));
  });
  expect(onPlanPoint).not.toHaveBeenCalled();
  expect(onStairDrag.mock.calls.map((x) => x[1])).toEqual(['start', 'end']);
  // A point of the room well away from the footprint is a plain plan click.
  const outsideM: [number, number] = [3.8, 0.2];
  expect(pointNearPolygon(outsideM, plan.stairs[0]!.footprint, 0.2)).toBe(false);
  const outside = toClient(outsideM, extent);
  onStairDrag.mockClear();
  await act(async () => {
    svg.dispatchEvent(ptr('pointerdown', outside));
    svg.dispatchEvent(ptr('pointerup', outside, 0));
    svg.dispatchEvent(ptr('click', outside, 0));
  });
  expect(onStairDrag).not.toHaveBeenCalled();
  expect(onPlanPoint).toHaveBeenCalledTimes(1);
  expect((onPlanPoint.mock.calls[0]![0] as [number, number])[0]).toBeCloseTo(3.8, 1);
  spy.mockRestore();
});

it('without dragStairId a press on the stair is no stair drag and the camera pans as before', async () => {
  const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
  const h = home([stair()]);
  const plan = homePlan(h, 'l0');
  const onStairDrag = vi.fn();
  await renderWith(h, 'l0', { onStairDrag });
  const svg = el.querySelector('svg')!;
  const inside = toClient(centroid(plan.stairs[0]!.footprint), plan.extent!);
  await act(async () => {
    svg.dispatchEvent(ptr('pointerdown', inside));
    svg.dispatchEvent(ptr('pointermove', [inside[0] + 20, inside[1]]));
    svg.dispatchEvent(ptr('pointerup', [inside[0] + 20, inside[1]], 0));
  });
  expect(onStairDrag).not.toHaveBeenCalled();
  expect(cameraTransformOf()).not.toContain('translate(0 0)');
  expect(el.querySelector('[data-testid^="home-plan-stair-drag-"]')).toBeNull();
  spy.mockRestore();
});

it('the draggable footprint has a grab cursor', async () => {
  await renderWith(home([stair()]), 'l0', { dragStairId: 'c1', onStairDrag: vi.fn() });
  expect((el.querySelector('[data-testid="home-plan-stair-drag-c1"]') as SVGElement).style.cursor).toBe('grab');
});

it('R rotates by 1 and Shift+R by -1 only when a stair is draggable', async () => {
  const onStairRotate = vi.fn();
  await renderWith(home([stair()]), 'l0', { dragStairId: 'c1', onStairDrag: vi.fn(), onStairRotate });
  const svg = el.querySelector('svg')!;
  expect(svg.getAttribute('tabindex')).toBe('0');
  await act(async () => { svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true })); });
  await act(async () => { svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'R', shiftKey: true, bubbles: true })); });
  await act(async () => { svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, bubbles: true })); });
  expect(onStairRotate.mock.calls).toEqual([[1], [-1]]);
  act(() => root?.unmount()); el.remove();
  const none = vi.fn();
  await renderWith(home([stair()]), 'l0', { onStairRotate: none });
  await act(async () => { el.querySelector('svg')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true })); });
  expect(none).not.toHaveBeenCalled();
});

const rooms = (a: object, b: object, connections: unknown[] = []) => ({
  ...home(connections),
  spaces: [{ ...space('a', 'l0'), ...a }, { ...space('b', 'l0'), ...b }],
}) as unknown as HomeDetail;

it('P3-3f: two rooms 0.20 m apart share one poche body between their inner lines', async () => {
  await render(rooms({}, { x: 4.2 }), 'l0');
  const bodies = el.querySelectorAll('[data-testid="home-plan-shared-wall"]');
  expect(bodies).toHaveLength(1);
  expect(bodies[0]!.getAttribute('data-low')).toBeNull();
  expect(bodies[0]!.getAttribute('class')).toContain('fill-ink-950');
  expect(bodies[0]!.getAttribute('class')).not.toContain('/35');
});

/** The extent of a drawn polygon's points along its longer side (pixels). */
const longSide = (poly: Element) => {
  const pts = poly.getAttribute('points')!.trim().split(/\s+/).map((p) => p.split(',').map(Number) as [number, number]);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
  return { w, h, lo: w > h ? Math.min(...xs) : Math.min(...ys), hi: w > h ? Math.max(...xs) : Math.max(...ys) };
};

it('P3-3f: a door on the shared wall cuts the plan body: two solid spans with the doorway clear, a high window leaves it solid', async () => {
  const withOpening = (o: object) => rooms({ room: { ...space('a', 'l0').room, openings: [{ id: 'o1', wallIndex: 1, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE', ...o }] } }, { x: 4.2 });
  await render(withOpening({}), 'l0');
  const spans = [...el.querySelectorAll('[data-testid="home-plan-shared-wall"]')];
  expect(spans).toHaveLength(2);
  const [first, second] = spans.map(longSide).sort((p, q) => p.lo - q.lo) as [ReturnType<typeof longSide>, ReturnType<typeof longSide>];
  const scale = (first.hi - first.lo) / 1; // 1 m of wall before the door
  expect((second.lo - first.hi) / scale).toBeCloseTo(0.9, 1); // the doorway
  expect((second.hi - second.lo) / scale).toBeCloseTo(1.1, 1); // 1.9 .. 3 m
  act(() => root?.unmount()); el.remove();
  await render(withOpening({ type: 'WINDOW', sillHeight: 1.5, height: 0.6 }), 'l0'); // its sill is above the plan's cut: solid
  expect(el.querySelectorAll('[data-testid="home-plan-shared-wall"]')).toHaveLength(1);
});

it('P3-3f: a placement-flagged body (inner lines 0.07 m apart) is drawn lighter', async () => {
  await render(rooms({}, { x: 4.07 }), 'l0');
  const body = el.querySelector('[data-testid="home-plan-shared-wall"]')!;
  expect(body.getAttribute('data-low')).toBe('true');
  expect(body.getAttribute('class')).toContain('fill-ink-950/35');
});

it('P3-3f: rooms further apart than 0.30 m get no body', async () => {
  await render(rooms({}, { x: 4.6 }), 'l0');
  expect(el.querySelector('[data-testid="home-plan-shared-wall"]')).toBeNull();
});

it('P3-3f: a tall stair hall gets its inferred opening dashed on the stair\'s upper level only', async () => {
  const tall = { ...home([stair()]), spaces: [{ ...space('a', 'l0'), room: { ...space('a', 'l0').room, floorPolygon: [[0, 0], [4.6, 0], [4.6, 3], [0, 3]], ceilingHeight: 5 } }, { ...space('b', 'l1'), room: { ...space('b', 'l1').room, floorPolygon: [[0, 0], [6, 0], [6, 3], [0, 3]] } }] } as unknown as HomeDetail;
  await render(tall, 'l1');
  const open = el.querySelector('[data-testid="home-plan-inferred-opening-c1"]')!;
  expect(open).not.toBeNull();
  expect(open.querySelectorAll('line')).toHaveLength(2);
  expect(open.querySelectorAll('line')[1]!.getAttribute('stroke-dasharray')).not.toBeNull();
  act(() => root?.unmount()); el.remove();
  await render(tall, 'l0');
  expect(el.querySelector('[data-testid="home-plan-inferred-opening-c1"]')).toBeNull();
});
