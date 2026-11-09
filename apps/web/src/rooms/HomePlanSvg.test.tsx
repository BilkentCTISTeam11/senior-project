// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createInstance } from 'i18next';
import { afterEach, expect, it, vi } from 'vitest';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { HomePlanSvg } from './HomePlanSvg';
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
