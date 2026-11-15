// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import { emptyScene, type CeilingOpening, type DesignZone, type Vec2 } from '@keyif/scene-schema';
import { planMapper } from '../areaEdit/planMapper';
import { click, mountPlan, pointerDown, pointerMove, pointerUp, roomWith, type Plan } from '../areaEdit/areaEditTestKit';
import { useEditorStore } from '../editor.store';
import { resetDesignZoneEditForTests, useDesignZoneEdit } from '../designZones/designZones.store';
import { resetDesignWallEditForTests } from '../designWalls/designWalls.store';
import { zonesOf } from '../designZones/designZoneActions';
import { resetTouchGestureForTests } from '../three/touchGesture';
import { openingsOf } from './designOpeningActions';
import { resetDesignOpeningEditForTests, useDesignOpeningEdit } from './designOpenings.store';
import { candidateRect } from './DesignOpeningsPlanLayer';

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}|${JSON.stringify(o)}` : key), i18n: { language: 'tr' } }),
}));

/** Room 4 x 3 (`areaEditTestKit`); a skylight needs 0.50 m to the walls, so it lives in [0.5, 3.5] x [0.5, 2.5]. */
let plan: Plan;
const ui = () => useDesignOpeningEdit.getState();
const past = () => useEditorStore.getState().past.length;
const sync = () => vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 1));
const sky = (over: Partial<CeilingOpening> = {}): DesignZone => ({ id: 's', kind: 'CEILING_OPENING', x: 2, z: 1.5, width: 1, depth: 1, rotationY: 0, wellDepth: 0.3, host: 'ROOF', ...over }) as DesignZone;
const sceneWith = (list: DesignZone[]) => ({ ...emptyScene('r1'), ...(list.length ? { designZones: list } : {}) });

function mount(list: DesignZone[] = [], opts: { enabled?: boolean; open?: boolean; select?: boolean } = {}) {
  resetDesignZoneEditForTests();
  resetDesignWallEditForTests();
  resetDesignOpeningEditForTests();
  resetTouchGestureForTests();
  useDesignZoneEdit.setState({ snapOn: true });
  plan = mountPlan(roomWith());
  act(() => {
    useEditorStore.setState({ designZonesEnabled: true, designOpeningsEnabled: opts.enabled ?? true, ceilingExposure: 'TOP', readOnly: false, past: [], future: [], sheet: null, scene: sceneWith(list) });
    if (opts.open !== false) ui().openPanel();
    if (opts.select && list[0]) ui().select(list[0].id);
  });
}
const handleCircle = (testid: string, n = 0) => plan.qa(testid)[n]!.querySelector<SVGCircleElement>('circle[role="button"]')!;
const center = (el: Element): Vec2 => [Number(el.getAttribute('cx')), Number(el.getAttribute('cy'))];
const dragTo = (el: Element, to: Vec2[], release = true, from?: Vec2) => {
  const s = plan.px(from ?? center(el));
  pointerDown(el, s.x, s.y);
  for (const p of to) {
    const q = plan.px(p);
    pointerMove(el, q.x, q.y);
  }
  if (release) {
    const last = plan.px(to[to.length - 1]!);
    pointerUp(el, last.x, last.y);
  }
};

beforeEach(() => {
  vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '1');
  vi.stubEnv('VITE_DESIGN_OPENINGS_EDIT', '1');
  vi.stubEnv('VITE_DECLARE_DESIGN_OPENINGS', '1'); // the gate also needs a build that declares design-openings-v1
  window.localStorage.clear();
  sync();
});
afterEach(() => {
  plan?.unmount();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('flag off / capability off: today\'s plan', () => {
  it('without VITE_DESIGN_OPENINGS_EDIT nothing editable is mounted even with the panel state set; a stored opening is only the read-only symbol', () => {
    vi.stubEnv('VITE_DESIGN_OPENINGS_EDIT', '');
    mount([sky()]);
    expect(plan.q('design-openings-layer')).toBeNull();
    expect(plan.q('design-openings-toolbar')).toBeNull();
    expect(plan.q('design-openings-chip')).toBeNull();
    expect(plan.qa('readonly-opening')).toHaveLength(1);
    expect(plan.qa('opening-corner')).toHaveLength(0);
  });
  it('without the 8e machinery (VITE_DESIGN_ZONES_EDIT) the skylight layer is not mounted either', () => {
    vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '');
    mount();
    expect(plan.q('design-openings-layer')).toBeNull();
  });
  it('the flag on but features.designOpenings off: no layer, no toolbar, no chip', () => {
    mount([], { enabled: false });
    expect(plan.q('design-openings-layer')).toBeNull();
    expect(plan.q('design-openings-toolbar')).toBeNull();
    expect(plan.q('design-openings-chip')).toBeNull();
  });
  it('a design without an opening draws no symbol at all', () => {
    vi.stubEnv('VITE_DESIGN_OPENINGS_EDIT', '');
    mount();
    expect(plan.q('design-openings-readonly')).toBeNull();
  });
});

describe('capability gate', () => {
  it('a build that does not declare design-openings-v1 hides the editor even with both flags on (read-only symbol stays)', async () => {
    const { designOpeningsEditEnabled } = await import('./designOpeningsGate');
    expect(designOpeningsEditEnabled('1', '1', false)).toBe(false);
    expect(designOpeningsEditEnabled('1', '1', true)).toBe(true);
    vi.stubEnv('VITE_DECLARE_DESIGN_OPENINGS', '');
    expect(designOpeningsEditEnabled('1', '1')).toBe(false);
  });
});

describe('read-only symbol and the chip', () => {
  it('draws the rectangle with its two diagonals, marks a dropped opening dashed grey, and hides while the edit layer draws', () => {
    vi.stubEnv('VITE_DESIGN_OPENINGS_EDIT', '');
    mount([sky(), sky({ id: 'bad', x: 0.4, z: 1.5 })]);
    const [ok, dropped] = plan.qa('readonly-opening');
    expect(ok!.getAttribute('data-applied')).toBe('true');
    expect(ok!.querySelectorAll('line')).toHaveLength(2);
    expect(dropped!.getAttribute('data-applied')).toBe('false');
    expect(dropped!.querySelector('path')!.getAttribute('stroke-dasharray')).not.toBeNull();
  });
  it('closed: the chip opens the panel and the edit layer replaces the read-only drawing', () => {
    mount([sky()], { open: false });
    expect(plan.q('design-openings-layer')).toBeNull();
    expect(plan.q('design-openings-readonly')).not.toBeNull();
    click(plan.q('design-openings-open')!);
    expect(ui().open).toBe(true);
    expect(plan.q('design-openings-layer')).not.toBeNull();
    expect(plan.q('design-openings-readonly')).toBeNull();
  });
});

describe('selection and handles', () => {
  it('a tap selects; the selected opening shows 4 corner handles and the rotate knob, 44 px targets, and its size', () => {
    mount([sky()]);
    expect(plan.qa('opening-corner')).toHaveLength(0);
    const body = plan.q('plan-opening')!.querySelector('path[role="button"]')!;
    const s = plan.px([2, 1.5]);
    pointerDown(body, s.x, s.y);
    pointerUp(body, s.x, s.y);
    expect(ui().selectedId).toBe('s');
    expect(plan.qa('opening-corner')).toHaveLength(4);
    expect(plan.qa('opening-rotate')).toHaveLength(1);
    expect(plan.q('opening-size')!.textContent).toBe('100×100');
    expect(Number(handleCircle('opening-corner').getAttribute('r'))).toBeCloseTo(22 * planMapper(plan.svg()).metresPerPx, 4);
    expect(handleCircle('opening-corner').getAttribute('aria-label')).toContain('editor.design.skylight.corner');
  });
});

describe('drag (preview per frame, one commit on release)', () => {
  it('resizing a corner shows the preview with named-wall labels, then commits ONCE; undo restores', () => {
    mount([sky()], { select: true });
    const before = past();
    dragTo(handleCircle('opening-corner', 2), [[3.1, 2.1], [3.3, 2.2]], false);
    expect(plan.q('opening-drag')).not.toBeNull();
    expect(plan.qa('opening-label').length).toBeGreaterThan(0);
    expect(past()).toBe(before); // nothing is committed while dragging
    const q = plan.px([3.3, 2.2]);
    pointerUp(handleCircle('opening-corner', 2), q.x, q.y);
    expect(past()).toBe(before + 1);
    expect(openingsOf(zonesOf())[0]).toMatchObject({ width: 1.8, depth: 1.2, x: 2.4, z: 1.6 });
    expect(plan.q('opening-drag')).toBeNull();
    act(() => useEditorStore.getState().undo());
    expect(openingsOf(zonesOf())[0]).toMatchObject({ width: 1, depth: 1 });
  });

  it('dragging into the wall clearance shows the engine\'s refusal live and the release reverts with the same code', () => {
    mount([sky()], { select: true });
    const before = past();
    const body = plan.q('plan-opening')!.querySelector('path[role="button"]')!;
    dragTo(body, [[1.2, 1.5], [0.6, 1.5]], false, [2, 1.5]);
    expect(plan.q('opening-drag')!.getAttribute('data-refused')).toBe('true');
    expect(plan.q('opening-refusal')!.textContent).toContain('CEILING_OPENING_CLEARANCE');
    expect(plan.q('openings-plan-notice')!.getAttribute('data-code')).toBe('CEILING_OPENING_CLEARANCE');
    const q = plan.px([0.6, 1.5]);
    pointerUp(body, q.x, q.y);
    expect(past()).toBe(before);
    expect(openingsOf(zonesOf())[0]).toMatchObject({ x: 2, z: 1.5 });
    expect(plan.q('openings-plan-notice')!.getAttribute('data-code')).toBe('CEILING_OPENING_CLEARANCE');
  });

  it('moving the body with snap snaps to the 0.50 m clearance line (pure helper), without snap it only rounds to 1 cm', () => {
    const base = { x: 2, z: 1.5, width: 1, depth: 1, rotationY: 0 };
    const snapped = candidateRect(base, { type: 'body' }, [2, 1.5], [1.03, 1.5], [[0, 0], [4, 0], [4, 3], [0, 3]], true, 0.01);
    expect(snapped.x).toBeCloseTo(1, 9);
    const free = candidateRect(base, { type: 'body' }, [2, 1.5], [1.03, 1.5], [[0, 0], [4, 0], [4, 3], [0, 3]], false, 0.01);
    expect(free.x).toBe(1.03);
  });

  it('Escape cancels a running drag: nothing is committed', () => {
    mount([sky()], { select: true });
    const before = past();
    const body = plan.q('plan-opening')!.querySelector('path[role="button"]')!;
    dragTo(body, [[2.6, 1.5]], false, [2, 1.5]);
    expect(ui().gesture).not.toBeNull();
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(ui().gesture).toBeNull();
    const q = plan.px([2.6, 1.5]);
    pointerUp(body, q.x, q.y);
    expect(past()).toBe(before);
  });

  it('the rotate knob turns the opening in 15 degree steps (one commit)', () => {
    mount([sky()], { select: true });
    const knob = handleCircle('opening-rotate');
    const [kx, kz] = center(knob);
    const radius = Math.hypot(kx - 2, kz - 1.5);
    const a = (32 * Math.PI) / 180;
    dragTo(knob, [[2 + radius * Math.cos(a), 1.5 - radius * Math.sin(a)]]);
    expect(past()).toBe(1);
    expect(openingsOf(zonesOf())[0]!.rotationY).toBeCloseTo((30 * Math.PI) / 180, 2);
  });

  it('keyboard: arrows nudge the focused opening 1 cm, Shift 10 cm', () => {
    mount([sky()], { select: true });
    const body = plan.q('plan-opening')!.querySelector('path[role="button"]')!;
    act(() => void body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    act(() => void body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true })));
    expect(openingsOf(zonesOf())[0]).toMatchObject({ x: 2.01, z: 1.6 });
  });
});

describe('the "Işıklık ekle" tool', () => {
  const bg = () => plan.q('design-openings-bg')!;
  it('shows its background only while it runs; press-drag draws a rectangle, one commit, back to select', () => {
    mount();
    expect(plan.q('design-openings-bg')).toBeNull();
    act(() => ui().setTool('add'));
    const a = plan.px([1, 0.8]);
    const b = plan.px([2.5, 2.2]);
    pointerDown(bg(), a.x, a.y);
    pointerMove(bg(), b.x, b.y);
    pointerUp(bg(), b.x, b.y);
    expect(past()).toBe(1);
    expect(openingsOf(zonesOf())[0]).toMatchObject({ x: 1.75, z: 1.5, width: 1.5, depth: 1.4 });
    expect(ui().tool).toBe('select');
    expect(ui().selectedId).toBe(openingsOf(zonesOf())[0]!.id);
  });
  it('a tap places a 1 x 1 m skylight; a refused one (too near a wall) shows the code and stores nothing', () => {
    mount();
    act(() => ui().setTool('add'));
    const ok = plan.px([2, 1.5]);
    pointerDown(bg(), ok.x, ok.y);
    pointerUp(bg(), ok.x, ok.y);
    expect(openingsOf(zonesOf())[0]).toMatchObject({ x: 2, z: 1.5, width: 1, depth: 1 });
    act(() => ui().setTool('add'));
    const bad = plan.px([3.8, 1.5]);
    pointerDown(bg(), bad.x, bad.y);
    pointerUp(bg(), bad.x, bad.y);
    expect(openingsOf(zonesOf())).toHaveLength(1);
    expect(ui().notice?.code).toBe('DESIGN_ZONE_OUTSIDE_ROOM');
    expect(ui().tool).toBe('add');
  });
});
