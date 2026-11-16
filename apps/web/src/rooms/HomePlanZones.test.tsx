// @vitest-environment jsdom
import type * as I18next from 'i18next';
import type * as ReactI18next from 'react-i18next';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as engine from '@keyif/scene-engine';
import { homePlan } from '@keyif/scene-engine';
import { AreaTableCard } from './AreaTableCard';
import { HomePlanSvg } from './HomePlanSvg';
import type { HomeDetail } from './homes.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The real Turkish and English strings (the zone label is "12,4 m²" / "12.4 m²"), one instance per file.
const lang = vi.hoisted(() => ({ current: 'tr' }));
vi.mock('react-i18next', async (importOriginal) => {
  const original = await importOriginal<typeof ReactI18next>();
  const { createInstance } = await vi.importActual<typeof I18next>('i18next');
  const tr = (await import('../i18n/locales/tr.json')).default;
  const en = (await import('../i18n/locales/en.json')).default;
  const instance = createInstance();
  await instance.init({ lng: 'tr', resources: { tr: { translation: tr }, en: { translation: en } }, interpolation: { escapeValue: false } });
  return {
    ...original,
    useTranslation: () => {
      if (instance.resolvedLanguage !== lang.current) void instance.changeLanguage(lang.current);
      return { t: instance.getFixedT(lang.current), i18n: instance };
    },
  };
});
// The engine functions are spied (calls pass through) to see which voids the plan and the area table are given.
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof engine>();
  return { ...actual, homePlan: vi.fn(actual.homePlan), homeSpaceVoids: vi.fn(actual.homeSpaceVoids), homeAreaTable: vi.fn(actual.homeAreaTable) };
});
const spies = { plan: vi.mocked(engine.homePlan), voids: vi.mocked(engine.homeSpaceVoids), table: vi.mocked(engine.homeAreaTable) };

const rect = (w: number, d: number): [number, number][] => [[0, 0], [w, 0], [w, d], [0, d]];
const ZONE = { id: 'z1', name: 'Mutfak', roomType: 'KITCHEN' as const, polygon: [[0, 0], [3.1, 0], [3.1, 4], [0, 4]] as [number, number][], source: 'USER' as const };
const space = (id: string, levelId: string, w: number, d: number, ceilingHeight: number, zones?: (typeof ZONE)[]): HomeDetail['spaces'][number] => ({
  id, levelId, kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name: id, ceilingHeight, floorPolygon: rect(w, d), invalid: false, openings: [], structureOpenings: [], structures: [], ...(zones ? { zones } : {}) },
});
// A 6 x 4 salon of 5.4 m ceiling under the first floor's 10 x 6 room: a gallery void on level l1 (ring "SPACE:a:l1:0"); its left 3.1 m is the kitchen zone (12,4 m²).
const home = (extra: Partial<HomeDetail> = {}): HomeDetail => ({
  id: 'h1', name: 'Home', customName: null, createdAt: '', updatedAt: '2026-11-15T10:00:00Z',
  levels: [{ id: 'l0', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l1', name: 'First', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('a', 'l0', 6, 4, 5.4, [ZONE]), space('b', 'l1', 10, 6, 2.6)],
  connections: [],
  ...extra,
});

let root: ReturnType<typeof createRoot> | undefined;
let el: HTMLElement;
async function mount(node: React.ReactNode) {
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => { root!.render(node); });
}
const q = (id: string) => el.querySelector(`[data-testid="${id}"]`);
beforeEach(() => { lang.current = 'tr'; vi.clearAllMocks(); });
afterEach(() => { act(() => root?.unmount()); root = undefined; el?.remove(); });

describe('zones reach the engine (P3-4 S6)', () => {
  it('a home whose room has a zone yields one plan zone', () => {
    const plan = homePlan(home(), 'l0');
    expect(plan.rooms[0]!.zones).toHaveLength(1);
    expect(plan.rooms[0]!.zones[0]).toMatchObject({ id: 'z1', name: 'Mutfak', area: 12.4 });
  });
});

describe('zones on the plan', () => {
  it('draws a dashed tint of the zone colour at about 12 % and its name with the area in Turkish formatting', async () => {
    await mount(<HomePlanSvg home={home()} levelId="l0" />);
    const zone = q('home-plan-zone-z1')!;
    expect(zone).not.toBeNull();
    expect(zone.tagName.toLowerCase()).toBe('polygon');
    expect(zone.getAttribute('stroke-dasharray')).toBeTruthy();
    expect(zone.getAttribute('class')).toContain('/12');
    expect(q('home-plan-zone-name-z1')!.textContent).toBe('Mutfak');
    expect(q('home-plan-zone-area-z1')!.textContent).toBe('12,4 m²');
    // The room label stays; the zone sits inside the room's button (a tap still selects the room).
    expect(q('home-plan-room-a')!.contains(zone)).toBe(true);
    expect(q('home-plan-label-a')).not.toBeNull();
  });

  it('uses the English number format in English', async () => {
    lang.current = 'en';
    await mount(<HomePlanSvg home={home()} levelId="l0" />);
    expect(q('home-plan-zone-area-z1')!.textContent).toBe('12.4 m²');
  });

  it('draws nothing extra for a room without zones', async () => {
    await mount(<HomePlanSvg home={home({ spaces: [space('a', 'l0', 6, 4, 2.6), space('b', 'l1', 10, 6, 2.6)] })} levelId="l0" />);
    expect(el.querySelector('[data-testid^="home-plan-zone-"]')).toBeNull();
  });

  it('carries the zone with a room that is being moved: the outline rides the move matrix, the label follows the room', async () => {
    const h = home();
    const plan = homePlan(h, 'l0');
    const placement = (to: { x: number; z: number; rotationY: number } | null): ComponentProps<typeof HomePlanSvg>['placement'] => ({
      plan, shared: undefined, onGesture: () => {}, snapLines: [], crossings: [], doorChips: [], ghost: [], activeBodyId: null, manualIds: new Set(), manualText: '', readout: null,
      moving: to ? { spaceId: 'a', from: { x: 0, z: 0, rotationY: 0 }, to, stairIds: [] } : null,
    });
    await mount(<HomePlanSvg home={h} levelId="l0" placement={placement(null)} />);
    const x0 = Number(q('home-plan-zone-name-z1')!.getAttribute('x'));
    expect(q('home-plan-zone-z1')!.closest('[data-testid="home-plan-moving"]')).toBeNull();
    act(() => root?.unmount()); el.remove();
    await mount(<HomePlanSvg home={h} levelId="l0" placement={placement({ x: 1, z: 0, rotationY: 0 })} />);
    expect(Number(q('home-plan-zone-name-z1')!.getAttribute('x'))).toBeGreaterThan(x0 + 20);
    expect(q('home-plan-zone-z1')!.closest('[data-testid="home-plan-moving"]')).not.toBeNull();
  });
});

describe('voids on the plan', () => {
  it('draws the gallery void of the upper level like the stairwell outline, with the BOŞLUK / VOID text', async () => {
    await mount(<HomePlanSvg home={home()} levelId="l1" />);
    const outline = q('home-plan-void-SPACE:a:l1:0')!;
    expect(outline).not.toBeNull();
    expect(outline.tagName.toLowerCase()).toBe('polygon');
    expect(q('home-plan-void-label-SPACE:a:l1:0')!.textContent).toBe('BOŞLUK');
    act(() => root?.unmount()); el.remove();
    lang.current = 'en';
    await mount(<HomePlanSvg home={home()} levelId="l1" />);
    expect(q('home-plan-void-label-SPACE:a:l1:0')!.textContent).toBe('VOID');
  });

  it('draws no void on the lower level', async () => {
    await mount(<HomePlanSvg home={home()} levelId="l0" />);
    expect(el.querySelector('[data-testid^="home-plan-void-"]')).toBeNull();
  });
});

describe('the space voids are derived once per home version', () => {
  it('re-renders and stair draft frames (same spaces and levels, new connections) do not derive again; every homePlan call gets the voids', async () => {
    const h = home();
    await mount(<HomePlanSvg home={h} levelId="l1" />);
    expect(spies.voids).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 4; i += 1) {
      await act(async () => { root!.render(<HomePlanSvg home={{ ...h, connections: [] }} levelId="l1" />); });
    }
    expect(spies.voids).toHaveBeenCalledTimes(1);
    expect(spies.plan.mock.calls.length).toBeGreaterThanOrEqual(5);
    for (const call of spies.plan.mock.calls) expect(call[2]).toEqual({ voids: spies.voids.mock.results[0]!.value });
    // A new saved version of the spaces derives again.
    await act(async () => { root!.render(<HomePlanSvg home={{ ...h, spaces: [...h.spaces] }} levelId="l1" />); });
    expect(spies.voids).toHaveBeenCalledTimes(2);
  });

  it('a drag frame in layout mode does not derive: the plan comes from the layer', async () => {
    const h = home();
    const plan = homePlan(h, 'l0', { voids: [] });
    spies.voids.mockClear();
    const placement = (x: number): ComponentProps<typeof HomePlanSvg>['placement'] => ({
      plan, shared: undefined, onGesture: () => {}, snapLines: [], crossings: [], doorChips: [], ghost: [], activeBodyId: null, manualIds: new Set(), manualText: '', readout: null,
      moving: { spaceId: 'a', from: { x: 0, z: 0, rotationY: 0 }, to: { x, z: 0, rotationY: 0 }, stairIds: [] },
    });
    await mount(<HomePlanSvg home={h} levelId="l0" placement={placement(0)} />);
    for (const x of [0.1, 0.2, 0.3]) await act(async () => { root!.render(<HomePlanSvg home={h} levelId="l0" placement={placement(x)} />); });
    expect(spies.voids).not.toHaveBeenCalled();
  });

  it('a given voids list is used as is (the page derives once and passes it)', async () => {
    const h = home();
    const voids = engine.homeSpaceVoids(h);
    spies.voids.mockClear();
    await mount(<HomePlanSvg home={h} levelId="l1" voids={voids} />);
    expect(spies.voids).not.toHaveBeenCalled();
    expect(q('home-plan-void-SPACE:a:l1:0')).not.toBeNull();
  });
});

describe('zone sub-rows in the area table', () => {
  it('lists the zone rows under their room, lighter, with an en dash, type and area; the totals are unchanged', async () => {
    await mount(<AreaTableCard home={home()} zeroLevelId={null} />);
    const rows = el.querySelectorAll('[data-testid="area-row"]');
    expect(rows).toHaveLength(2);
    const z0 = q('area-zone-a-0')!, z1 = q('area-zone-a-1')!;
    expect(z0.textContent).toContain('– Mutfak');
    expect(z0.textContent).toContain('12,40');
    expect(z1.textContent).toContain('– a');
    expect(z1.textContent).toContain('11,60');
    expect(z0.getAttribute('class')).toContain('text-ink-500');
    expect(q('area-zone-b-0')).toBeNull();
    // The sub-rows follow their room's row and come before the next row.
    const trs = [...el.querySelectorAll('tbody tr')].map((tr) => tr.getAttribute('data-testid'));
    expect(trs.indexOf('area-zone-a-0')).toBe(trs.indexOf('area-row') + 1);
    // Not counted: the same total as without the zone.
    const total = el.querySelector('[data-testid="area-total"]')!.textContent;
    const without = home({ spaces: [space('a', 'l0', 6, 4, 5.4), space('b', 'l1', 10, 6, 2.6)] });
    act(() => root?.unmount()); el.remove();
    await mount(<AreaTableCard home={without} zeroLevelId={null} />);
    expect(el.querySelector('[data-testid="area-total"]')!.textContent).toBe(total);
    expect(el.querySelector('[data-testid^="area-zone-"]')).toBeNull();
  });

  it('computes the table with the memoised voids once per version', async () => {
    const h = home();
    await mount(<AreaTableCard home={h} zeroLevelId={null} />);
    await act(async () => { root!.render(<AreaTableCard home={{ ...h, connections: [] }} zeroLevelId={null} />); });
    expect(spies.voids).toHaveBeenCalledTimes(1);
    for (const call of spies.table.mock.calls) expect(call[1]).toMatchObject({ voids: spies.voids.mock.results[0]!.value });
  });
});
