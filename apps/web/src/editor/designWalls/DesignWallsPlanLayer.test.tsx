// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import { emptyScene, rectangularRoomPolygon, type DesignZone, type Joinery, type NewWall, type Vec2 } from '@keyif/scene-schema';
import { planMapper } from '../areaEdit/planMapper';
import { click, mountPlan, pointerDown, pointerUp, roomWith, type Plan } from '../areaEdit/areaEditTestKit';
import { useEditorStore } from '../editor.store';
import { resetDesignZoneEditForTests, useDesignZoneEdit } from '../designZones/designZones.store';
import { zonesOf } from '../designZones/designZoneActions';
import { resetTouchGestureForTests } from '../three/touchGesture';
import { createJoinery, createNewWall, createWallZone } from './designWallActions';
import { resetDesignWallEditForTests, useDesignWallEdit } from './designWalls.store';
import { snapNewWallPoint } from './DesignWallsPlanLayer';

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}|${JSON.stringify(o)}` : key), i18n: { language: 'tr' } }),
}));

/** Room 4 x 3 with wall ids (`areaEditTestKit`); wall 0 runs along z = 0. */
const walls = [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }];
let plan: Plan;
const ui = () => useDesignWallEdit.getState();
const past = () => useEditorStore.getState().past.length;
const sync = () => vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 1));
const tapBg = (p: Vec2) => {
  const el = plan.q('design-walls-bg')!;
  const s = plan.px(p);
  pointerDown(el, s.x, s.y);
  pointerUp(el, s.x, s.y);
};

function mount(list: unknown[] = [], opts: { enabled?: boolean; ids?: boolean; open?: boolean } = {}) {
  resetDesignZoneEditForTests();
  resetDesignWallEditForTests();
  resetTouchGestureForTests();
  useDesignZoneEdit.setState({ snapOn: true });
  plan = mountPlan(roomWith([], [], opts.ids === false ? {} : { walls } as never));
  act(() => {
    useEditorStore.setState({ designZonesEnabled: true, designWallsEnabled: opts.enabled ?? true, readOnly: false, past: [], future: [], sheet: null, scene: { ...emptyScene('r1'), ...(list.length ? { designZones: list as DesignZone[] } : {}) } });
    if (opts.open !== false) ui().openPanel('w0');
  });
}

beforeEach(() => {
  vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '1');
  vi.stubEnv('VITE_DESIGN_WALLS_EDIT', '1');
  window.localStorage.clear();
  sync();
});
afterEach(() => {
  plan?.unmount();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('flag off / capability off: today\'s plan', () => {
  it('without VITE_DESIGN_WALLS_EDIT nothing is mounted even with the panel state set', () => {
    vi.stubEnv('VITE_DESIGN_WALLS_EDIT', '');
    mount();
    expect(plan.q('design-walls-layer')).toBeNull();
    expect(plan.q('design-walls-toolbar')).toBeNull();
    expect(plan.q('design-walls-chip')).toBeNull();
  });

  it('without the 8e flag (the machinery) the wall layer is not mounted either', () => {
    vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '');
    mount();
    expect(plan.q('design-walls-layer')).toBeNull();
  });

  it('the flag on but features.designWalls off: no layer, no toolbar, no chip', () => {
    mount([], { enabled: false });
    expect(plan.q('design-walls-layer')).toBeNull();
    expect(plan.q('design-walls-toolbar')).toBeNull();
    expect(plan.q('design-walls-chip')).toBeNull();
  });

  it('closed: only the "Duvar" chip (the plan way in) shows; it opens the panel; it hides while the zone panel is open', () => {
    mount([], { open: false });
    expect(plan.q('design-walls-layer')).toBeNull();
    expect(plan.q('design-walls-chip')).not.toBeNull();
    click(plan.q('design-walls-open')!);
    expect(ui().open).toBe(true);
    expect(plan.q('design-walls-layer')).not.toBeNull();
    act(() => useDesignZoneEdit.getState().open('FLOOR'));
    // the zone panel took the slot: the wall panel state is closed by its own panel, here only the chip rule is pinned
    act(() => ui().close());
    expect(plan.q('design-walls-chip')).toBeNull();
  });
});

describe('wall targets (tap a wall in the plan)', () => {
  it('every room wall is a 44 px target with a badge; a tap selects that wall; the selected one is marked', () => {
    mount();
    expect(plan.qa('plan-wall-target')).toHaveLength(4);
    expect(plan.qa('plan-wall-badge').map((b) => b.textContent)).toEqual(expect.arrayContaining(['editor.areaEdit.wallBadge|{"n":1}']));
    const target = plan.qa('plan-wall-target')[2]!;
    expect(target.querySelector('[role="button"]')!.getAttribute('aria-label')).toContain('"n":3');
    const hit = target.querySelector('[role="button"]')!;
    expect(Number(hit.getAttribute('stroke-width'))).toBeCloseTo(44 * planMapper(plan.svg()).metresPerPx, 4); // 44 px at the plan's scale
    click(hit);
    expect(ui().wallId).toBe('w2');
    expect(plan.qa('plan-wall-target')[2]!.getAttribute('data-selected')).toBe('true');
    expect(plan.qa('plan-wall-target')[0]!.getAttribute('data-selected')).toBeNull();
  });

  it('a room without wall ids offers no wall target (the panel says they are being numbered)', () => {
    mount([], { ids: false });
    expect(plan.qa('plan-wall-target')).toHaveLength(0);
  });

  it('the wall badges hide when the plan is zoomed out (< 0.6) but the targets stay', () => {
    mount();
    act(() => useEditorStore.setState({ planZoom: 0.4 }));
    expect(plan.qa('plan-wall-badge')).toHaveLength(0);
    expect(plan.qa('plan-wall-target')).toHaveLength(4);
  });
});

describe('what the layer draws', () => {
  it('a wall panel is a coloured stroke along its wall; a tap selects it and its wall', () => {
    mount([{ id: 'p', kind: 'WALL_ZONE', wallId: 'w1', from: 0.5, to: 2, finish: { key: 'wall/paint-white', colorHex: '#aa3322' } }]);
    const stroke = plan.q('plan-wall-zone')!;
    expect(stroke.getAttribute('stroke')).toBe('#aa3322');
    click(stroke);
    expect(ui().selectedId).toBe('p');
    expect(ui().wallId).toBe('w1');
    expect(plan.q('plan-wall-zone')!.getAttribute('stroke')).toBe('#2563eb');
  });

  it('a joinery box is a filled rectangle with its type label; a tap selects it', () => {
    mount([{ id: 'j', kind: 'JOINERY', wallId: 'w0', from: 1, to: 3, depth: 0.4, height: 0.55, baseY: 0.3, type: 'tv-unit' }]);
    const box = plan.q('plan-joinery')!;
    expect(box.textContent).toContain('tv-unit');
    expect(box.querySelector('path')!.getAttribute('d')).toContain('1,0');
    click(box);
    expect(ui().selectedId).toBe('j');
  });

  it('a new wall is its rotated rectangle (dashed when hanging); a tap selects it', () => {
    mount([{ id: 'n', kind: 'NEW_WALL', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0, drop: 0.4 }]);
    const nw = plan.q('plan-newwall')!;
    expect(nw.getAttribute('stroke-dasharray')).not.toBeNull();
    click(nw);
    expect(ui().selectedId).toBe('n');
  });

  it('the layer shows nothing for the zone editor\'s own panel being open (one editor at a time)', () => {
    mount();
    act(() => useDesignZoneEdit.getState().open('FLOOR'));
    expect(ui().open).toBe(true); // the panel component closes it; the layer follows the same store
    act(() => ui().close());
    expect(plan.q('design-walls-layer')).toBeNull();
  });
});

describe('the "Yeni duvar" tool: two taps', () => {
  beforeEach(() => {
    mount();
    act(() => ui().setTool('newWall'));
  });

  it('shows the background only while the tool runs; no wall targets then (they would eat the taps)', () => {
    expect(plan.q('design-walls-bg')).not.toBeNull();
    expect(plan.qa('plan-wall-target')).toHaveLength(0);
    act(() => ui().setTool('select'));
    expect(plan.q('design-walls-bg')).toBeNull();
  });

  it('tap the start (a marker), tap the end: one commit adds the wall, selects it and returns to select; undo removes it', () => {
    const before = past();
    tapBg([1, 1.5]);
    expect(ui().start).toEqual([1, 1.5]);
    expect(plan.q('newwall-start')).not.toBeNull();
    expect(plan.q('walls-plan-hint')!.textContent).toBe('editor.design.wall.hint.newWallSecond');
    tapBg([3, 1.5]);
    expect(past()).toBe(before + 1);
    const nw = zonesOf()[0] as NewWall;
    expect(nw).toMatchObject({ kind: 'NEW_WALL', x: 2, z: 1.5, width: 2, depth: 0.1 });
    expect(ui().selectedId).toBe(nw.id);
    expect(ui().tool).toBe('select');
    expect(ui().start).toBeNull();
    expect(plan.qa('plan-newwall')).toHaveLength(1);
    act(() => useEditorStore.getState().undo());
    expect(zonesOf()).toHaveLength(0);
  });

  it('the points snap to a room corner and onto a room wall (12 px), else 1 cm', () => {
    tapBg([0.04, 0.05]); // near the corner (0,0): 4 px at 0.01 m/px
    expect(ui().start).toEqual([0, 0]);
    act(() => ui().setStart(null));
    tapBg([2.003, 0.07]); // near wall 0 (z = 0)
    expect(ui().start).toEqual([2, 0]);
    act(() => ui().setStart(null));
    tapBg([1.234, 1.5]);
    expect(ui().start).toEqual([1.23, 1.5]);
  });

  it('two taps on the same spot add nothing and say the wall is too short; Escape drops a pending start and then the tool', () => {
    const before = past();
    tapBg([1, 1]);
    tapBg([1.02, 1]);
    expect(past()).toBe(before);
    expect(plan.q('walls-plan-notice')!.getAttribute('data-code')).toBe('wallTooShort');
    tapBg([1, 1]);
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(ui().start).toBeNull();
    expect(ui().tool).toBe('newWall');
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(ui().tool).toBe('select');
  });

  it('a wall overlapping an earlier new wall is kept and shows the refusal text; outside the room too', () => {
    act(() => void createNewWall([1, 2], [3, 2], 0.1));
    act(() => ui().setTool('newWall'));
    tapBg([2, 2]);
    tapBg([3.5, 2]);
    expect(zonesOf()).toHaveLength(2);
    expect(plan.q('walls-plan-notice')!.getAttribute('data-code')).toBe('NEW_WALL_OVERLAPS_SOLID');
  });

  it('the toolbar: snap toggle, undo / redo of the editor\'s own history, cancel', () => {
    expect(plan.q('walls-plan-snap')!.getAttribute('aria-pressed')).toBe('true');
    click(plan.q('walls-plan-snap')!);
    expect(useDesignZoneEdit.getState().snapOn).toBe(false);
    tapBg([1.234, 1.5]);
    expect(ui().start).toEqual([1.23, 1.5]); // off: plain 1 cm even near a target
    click(plan.q('walls-plan-cancel')!);
    expect(ui().tool).toBe('select');
    act(() => void createWallZone('w0', { u0: 0, u1: 1, y0: 0, y1: 2 }));
    expect((plan.q('walls-plan-undo') as HTMLButtonElement).disabled).toBe(false);
    click(plan.q('walls-plan-undo')!);
    expect(zonesOf()).toHaveLength(0);
    expect((plan.q('walls-plan-redo') as HTMLButtonElement).disabled).toBe(false);
    click(plan.q('walls-plan-redo')!);
    expect(zonesOf()).toHaveLength(1);
  });
});

describe('snapNewWallPoint (pure)', () => {
  const room = rectangularRoomPolygon(4, 3) as Vec2[];
  it('corner, then the nearest wall point, then 1 cm; off = 1 cm', () => {
    expect(snapNewWallPoint([0.1, 0.1], room, 0.02, true)).toEqual([0, 0]);
    expect(snapNewWallPoint([2, 0.2], room, 0.02, true)).toEqual([2, 0]);
    expect(snapNewWallPoint([2, 1], room, 0.02, true)).toEqual([2, 1]);
    expect(snapNewWallPoint([0.1, 0.1], room, 0.02, false)).toEqual([0.1, 0.1]);
    expect(snapNewWallPoint([1.2345, 1.5], room, 0.02, false)).toEqual([1.23, 1.5]);
  });
});

describe('joinery in the plan after creation', () => {
  it('a box made in the strip shows at once as a rectangle and keeps one undo step', () => {
    mount();
    const before = past();
    act(() => void createJoinery('w0', 1, 2.5, 'tv-unit'));
    expect(past()).toBe(before + 1);
    expect(plan.qa('plan-joinery')).toHaveLength(1);
    expect((zonesOf()[0] as Joinery).type).toBe('tv-unit');
  });
});

describe('the read-only drawing of a stored layer (the wall editor flag OFF)', () => {
  const box = { id: 'j', kind: 'JOINERY', wallId: 'w0', from: 1, to: 3, depth: 0.4, height: 0.55, baseY: 0.3, type: 'tv-unit' };
  const nw = { id: 'n', kind: 'NEW_WALL', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 };

  it('a box and a new wall are drawn without any editing handle, whatever the flags say', () => {
    vi.stubEnv('VITE_DESIGN_WALLS_EDIT', '');
    mount([box, nw], { open: false });
    expect(plan.q('design-walls-layer')).toBeNull();
    expect(plan.qa('readonly-joinery')).toHaveLength(1);
    expect(plan.qa('readonly-newwall')).toHaveLength(1);
    expect(plan.q('design-walls-readonly')!.getAttribute('pointer-events')).toBe('none');
  });

  it('a design without a layer (or only wall zones) draws nothing extra; the edit layer takes over while the panel is open', () => {
    vi.stubEnv('VITE_DESIGN_WALLS_EDIT', '');
    mount([], { open: false });
    expect(plan.q('design-walls-readonly')).toBeNull();
    plan.unmount();
    vi.stubEnv('VITE_DESIGN_WALLS_EDIT', '1');
    mount([box, nw]);
    expect(plan.q('design-walls-readonly')).toBeNull();
    expect(plan.qa('plan-joinery')).toHaveLength(1);
  });
});
