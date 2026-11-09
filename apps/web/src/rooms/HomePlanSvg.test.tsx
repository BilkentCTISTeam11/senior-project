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
